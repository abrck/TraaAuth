-- 软件脚本执行引擎：按软件版本复用编译后的 scope 环境、惰性事务、声明式权限缓存与零闭包运行诊断。
local utf8 = require("utf8")
local fiber = require("fiber")
local digest = require("digest")
local json = require("json")
local clock = require("clock")
local crypto = require("infra.crypto")
local env_util = require("infra.env")
local schema = require("infra.schema")
local app_kv = require("storage.app_kv")
local sandbox = require("engine.sandbox")
local diagnostics = require("engine.diagnostics")
local session_bus = require("realtime.session_bus")
local gateway = require("realtime.gateway")

local runtime = {}
local limited, limited_with, compile, reject =
    sandbox.limited, sandbox.limited_with, sandbox.compile, sandbox.reject
local templates, resources, permissions_cache, scope_cache, app_helpers = {}, {}, {}, {}, {}

local public_input_limit = 16 * 1024
local manage_input_limit = 256 * 1024
local manage_instructions = 6000000
local manage_slice = { warn = 2, err = 4 }

local function public_reason(value)
    return (tostring(value):gsub("/[%w_./%-]+%.lua:%d+: ", ""))
end

local function cached(app)
    local files = resources[app.id]
    local main = files and files["backend/main.lua"]
    if not main then
        error("找不到 backend/main.lua")
    end
    if not main.chunk then
        main.chunk = assert(compile(main.text, "backend/main.lua"))
    end
    return main.chunk
end

local function environment(id, files, scope)
    return sandbox.environment(files or resources[id] or (not id and templates) or {}, scope, id)
end

function runtime.index(id, files)
    local previous = resources[id]
    resources[id] = files
    permissions_cache[id] = nil
    scope_cache[id] = nil
    app_helpers[id] = nil
    if previous and previous["config.lua"] ~= files["config.lua"] then
        session_bus.wake(id)
    end
end

local function policy(env)
    local rules = env.require("config")
    assert(
        type(rules) == "table"
            and type(rules.defaults) == "table"
            and type(rules.settings) == "function"
            and type(rules.before_manage) == "function",
        "config.lua 需要提供 defaults、settings 和 before_manage"
    )
    return rules
end

function runtime.defaults(id, files)
    local ok, values = pcall(limited, function()
        local result = policy(environment(id, files)).defaults
        assert(
            type(result) == "table" and #json.encode(result) <= 16384,
            "请检查项目的默认选项"
        )
        return result
    end)
    if not ok then
        return nil, 422, tostring(values)
    end
    return values
end

function runtime.settings(id, value, previous, files)
    local ok, result = pcall(limited, function()
        local options, reason, reset = policy(environment(id, files)).settings(value, previous)
        if options == nil then
            assert(
                type(reason) == "string" and #reason <= 1024,
                "请提供选项校验失败的原因"
            )
            return { reason = reason }
        end
        assert(
            type(options) == "table" and #json.encode(options) <= 16384,
            "软件选项需要 16 KiB 以内的对象"
        )
        return { options = options, reset = reset == true }
    end)
    if not ok then
        return nil, tostring(result)
    end
    return result.options, result.reason, result.reset
end

local function sha256(value)
    return crypto.sha256_hex(value)
end

local function hmac_sha256(key, message)
    assert(type(key) == "string" and #key <= 1024, "HMAC 密钥格式无效")
    assert(type(message) == "string" and #message <= 65536, "HMAC 消息格式无效")
    return crypto.hmac_hex(key, message)
end

local function random()
    return digest.urandom(32):hex()
end

local function json_size(value)
    return #json.encode(value)
end

local json_object = schema.map

local function random_bytes()
    return digest.urandom(80)
end

local function hash_password(password, salt)
    assert(type(password) == "string" and #password <= 256, "密码格式无效")
    assert(type(salt) == "string" and #salt >= 16 and #salt <= 128, "盐值格式无效")
    if box.is_in_txn() then
        return crypto.pbkdf2_sync(password, salt, crypto.PBKDF2_ITERATIONS):hex()
    end
    return crypto.pbkdf2(password, salt, crypto.PBKDF2_ITERATIONS):hex()
end

local function verify_password(password, salt, expected)
    if type(password) ~= "string" or type(salt) ~= "string" or type(expected) ~= "string" then
        return false
    end
    return crypto.equal(hash_password(password, salt), expected)
end

local function validate_project(chunk, id, files)
    local env = environment(id, files)
    policy(env)
    sandbox.handlers(chunk, env)
    return true
end

local function evaluate_project(chunk, id, files)
    local ok, result = pcall(
        sandbox.limited_strict,
        sandbox.default_instructions,
        validate_project,
        chunk,
        id,
        files
    )
    if not ok then
        return nil, public_reason(result)
    end
    return result
end

local function candidate(current, changes)
    local files = table.copy(current)
    for path, source in pairs(changes) do
        if source == false then
            files[path] = nil
        else
            local chunk, reason = compile(source, path, true)
            if not chunk then
                return nil, reason
            end
            files[path] = { text = source, chunk = chunk }
        end
    end
    return files
end

function runtime.check_change(app, changes, current)
    local files, issue = candidate(current, changes)
    if not files then
        return nil, issue
    end
    return runtime.check_project(app, files, changes["config.lua"] ~= nil)
end

function runtime.check_project(app, files, config)
    local main = files["backend/main.lua"]
    if not main then
        return nil, "找不到 backend/main.lua"
    end
    local chunk, reason = compile(main.text, "backend/main.lua", true)
    if not chunk then
        return nil, reason
    end
    local valid, error_message = evaluate_project(chunk, app.id, files)
    if not valid then
        return nil, error_message
    end
    if config then
        local defaults, _, problem = runtime.defaults(app.id, files)
        if not defaults then
            return nil, problem
        end
        local options, options_issue = runtime.settings(app.id, app.settings, app.settings, files)
        if not options then
            return nil, options_issue
        end
    end
    return true
end

function runtime.prepare(changes, initial)
    local relative = {}
    for path, source in pairs(changes) do
        relative[path:sub(#"/templates/" + 1)] = source
    end
    local files, reason = candidate(initial and {} or templates, relative)
    if not files then
        return nil, reason
    end
    local main = files["backend/main.lua"]
    if not main then
        return nil, "找不到 templates/backend/main.lua"
    end
    local valid, issue = evaluate_project(main.chunk, nil, files)
    if not valid then
        return nil, issue
    end
    local defaults, _, problem = runtime.defaults(nil, files)
    if not defaults then
        return nil, problem
    end
    local options, error_message = runtime.settings(nil, nil, nil, files)
    if not options then
        return nil, error_message
    end
    return function()
        templates = files
    end
end

local function load_scope(app, scope)
    local per_app = scope_cache[app.id]
    local entry = per_app and per_app[scope]
    if entry then
        return entry
    end
    local env = environment(app.id, nil, scope)
    local rules = scope == "manage" and policy(env) or nil
    local actions, scope_hooks = sandbox.handlers(cached(app), env, scope)
    entry = { env = env, rules = rules, actions = actions, hooks = scope_hooks }
    if not per_app then
        per_app = {}
        scope_cache[app.id] = per_app
    end
    per_app[scope] = entry
    return entry
end

function runtime.action_permission(app, action)
    if type(action) ~= "string" or not resources[app.id] then
        return nil
    end
    local cached_perms = permissions_cache[app.id]
    if cached_perms == nil then
        local ok, chunk = pcall(cached, app)
        if not ok then
            return nil
        end
        local valid, declared = pcall(
            limited,
            sandbox.handlers,
            chunk,
            environment(app.id, nil, "manage"),
            "permissions"
        )
        cached_perms = {}
        if valid and type(declared) == "table" then
            for name, rule in pairs(declared) do
                cached_perms[name] = type(rule) == "table" and table.copy(rule) or rule
            end
        end
        permissions_cache[app.id] = cached_perms
    end
    return cached_perms[action]
end

function runtime.diagnostics(app, input)
    local ok, issue = pcall(limited, function()
        local entry = load_scope(app, "manage")
        entry.rules.before_manage({
            action = "diagnostics_list",
            input = input,
            settings = app.settings,
            enabled = app.enabled,
            reject = reject,
        })
    end)
    if not ok then
        if type(issue) == "table" and issue.reject == reject then
            return nil, issue.status, issue.reason
        end
        return nil, 422, "无法检查运行诊断权限"
    end
    return diagnostics.list(app.id)
end

function runtime.clear_diagnostics(app)
    diagnostics.clear(app.id)
    return { cleared = true }
end

local function invoke_fn(fn, holder, env, app_id, ...)
    if holder then
        return diagnostics.call(fn, env, resources[app_id], holder, ...)
    end
    return fn(...)
end

local function step_before(fn, ctx, holder, env, app_id)
    assert(type(fn) == "function", "before 钩子必须是函数")
    local replaced = invoke_fn(fn, holder, env, app_id, ctx)
    if replaced ~= nil then
        assert(type(replaced) == "table", "before 钩子若返回值必须是输入参数对象")
        ctx.input = replaced
    end
end

local function run_before_entry(entry, ctx, holder, env, app_id)
    if not entry then
        return
    end
    if type(entry) == "function" then
        step_before(entry, ctx, holder, env, app_id)
    else
        for i = 1, #entry do
            step_before(entry[i], ctx, holder, env, app_id)
        end
    end
end

local function step_after(fn, ctx, result, holder, env, app_id)
    assert(type(fn) == "function", "after 钩子必须是函数")
    local replaced = invoke_fn(fn, holder, env, app_id, ctx, result)
    if replaced ~= nil then
        assert(type(replaced) == "table", "after 钩子若返回值必须是 JSON 对象")
        return replaced
    end
    return result
end

local function run_after_entry(entry, ctx, result, holder, env, app_id)
    if not entry then
        return result
    end
    if type(entry) == "function" then
        return step_after(entry, ctx, result, holder, env, app_id)
    end
    for i = 1, #entry do
        result = step_after(entry[i], ctx, result, holder, env, app_id)
    end
    return result
end

local function get_app_helpers(app_id, records)
    local cached_helpers = app_helpers[app_id]
    if cached_helpers then
        return cached_helpers
    end
    local read_resource = sandbox.reader(resources[app_id])
    local function read_var(key)
        if type(key) ~= "string" or #key < 1 or #key > 64 or not key:match("^[%w_%-%.]+$") then
            return nil
        end
        local entry = records.get("var:" .. key)
        if type(entry) == "table" and entry.enabled ~= false and type(entry.value) == "string" then
            return entry.value
        end
        return nil
    end
    local function read_vars()
        local result = json_object()
        local after, count = nil, 0
        for _ = 1, 10 do
            local rows, cursor = records.page("var:", after)
            for _, row in ipairs(rows) do
                local entry = row.value
                if
                    type(entry) == "table"
                    and entry.enabled ~= false
                    and type(entry.value) == "string"
                then
                    local name = type(entry.key) == "string" and entry.key or row.key:sub(5)
                    result[name] = entry.value
                    count = count + 1
                    if count >= 100 then
                        return result
                    end
                end
            end
            if not cursor then
                break
            end
            after = cursor
        end
        return result
    end
    cached_helpers = { read_resource = read_resource, var = read_var, vars = read_vars }
    app_helpers[app_id] = cached_helpers
    return cached_helpers
end

local function dispatch(app, scope, action, ctx, holder, return_json)
    local entry = load_scope(app, scope)
    local env = entry.env
    if scope == "manage" then
        entry.rules.before_manage({
            action = action,
            input = ctx.input,
            settings = app.settings,
            enabled = app.enabled,
            reject = reject,
        })
    end
    local actions, scope_hooks = entry.actions, entry.hooks
    local handler = actions and actions[action]
    if type(handler) ~= "function" or not env_util.valid_identifier(action) then
        reject(404, "接口不存在")
    end
    local before_hooks = scope_hooks and scope_hooks.before
    if type(before_hooks) == "table" then
        run_before_entry(before_hooks["*"], ctx, holder, env, app.id)
        run_before_entry(before_hooks[action], ctx, holder, env, app.id)
    end
    local result = invoke_fn(handler, holder, env, app.id, ctx)
    assert(type(result) == "table", "操作必须返回 JSON 对象")
    local after_hooks = scope_hooks and scope_hooks.after
    if type(after_hooks) == "table" then
        result = run_after_entry(after_hooks[action], ctx, result, holder, env, app.id)
        result = run_after_entry(after_hooks["*"], ctx, result, holder, env, app.id)
    end
    assert(type(result) == "table", "操作必须返回 JSON 对象")
    local encoded = app_kv.encode_strict(result)
    assert(
        encoded and #encoded <= 65536 and utf8.len(encoded),
        "操作结果超过 64 KiB、编码无效或包含非有限数值"
    )
    if return_json then
        return encoded
    end
    return result
end

local lazy_tx_fibers = {}
local function lazy_tx_hook()
    if lazy_tx_fibers[fiber.id()] and not box.is_in_txn() then
        box.begin()
    end
end
app_kv.set_write_hook(lazy_tx_hook)

local active_notify_by_fiber = {}
local function ctx_notify(id, wait)
    if type(id) ~= "string" then
        return
    end
    local fid = fiber.id()
    local map = active_notify_by_fiber[fid]
    if map == false then
        map = {}
        active_notify_by_fiber[fid] = map
    end
    if map then
        map[id] = type(wait) == "number" and wait or true
    end
end

local function run_with_lazy_tx(scope, fn, ...)
    local fid = fiber.id()
    local outer = lazy_tx_fibers[fid]
    lazy_tx_fibers[fid] = true
    local ok, result = pcall(fn, ...)
    lazy_tx_fibers[fid] = outer
    if ok then
        if not outer and box.is_in_txn() then
            local commit_ok, commit_err = pcall(box.commit)
            if not commit_ok then
                if box.is_in_txn() then
                    pcall(box.rollback)
                end
                if scope == "manage" then
                    return nil, 422, public_reason(commit_err)
                end
                return nil, 500, "软件处理失败"
            end
        end
        return result
    end
    if not outer and box.is_in_txn() then
        pcall(box.rollback)
    end
    if type(result) == "table" and result.reject == reject then
        return nil, result.status, result.reason
    end
    if scope == "manage" then
        return nil, 422, public_reason(result)
    end
    return nil, 500, "软件处理失败"
end

local function is_object(input)
    if type(input) ~= "table" then
        return false
    end
    for key in pairs(input) do
        if type(key) ~= "string" then
            return false
        end
    end
    return true
end

function runtime.invoke(app, scope, action, input, client, session, operator, opts)
    if type(action) ~= "string" or not is_object(input) then
        return nil, 400, "请提供操作名和 JSON 对象参数"
    end
    local trusted_input = opts and opts.trusted_input == true
    local return_json = opts and opts.return_json == true
    if not trusted_input then
        local limited_bytes = scope == "manage" and manage_input_limit or public_input_limit
        local encoded_input = app_kv.encode_strict(input)
        if not encoded_input then
            return nil, 400, "请提供操作名和有效的 JSON 参数"
        end
        if #encoded_input > limited_bytes then
            return nil,
                400,
                "请提供操作名和 "
                    .. (scope == "manage" and "256 KiB" or "16 KiB")
                    .. " 以内的 JSON 参数"
        end
    end
    local holder = scope ~= "manage" and {} or nil
    local now = clock.time()
    local records, live, prev_live = app_kv.acquire(app.id, now, true)
    local helpers = get_app_helpers(app.id, records)
    local fid = fiber.id()
    local prev_notify = active_notify_by_fiber[fid]
    active_notify_by_fiber[fid] = false
    local ctx = {
        id = app.id,
        name = app.name,
        scope = scope,
        action = action,
        settings = app.settings,
        input = input,
        session = session,
        operator = scope == "manage" and operator or nil,
        now = now,
        public_key = gateway.pin,
        json_size = json_size,
        json_object = json_object,
        notify = ctx_notify,
        data = records,
        live = live,
        var = helpers.var,
        vars = helpers.vars,
        client = client or {},
        read_resource = helpers.read_resource,
        reject = reject,
        sha256 = sha256,
        hmac_sha256 = hmac_sha256,
        random_bytes = random_bytes,
        random = random,
        hash_password = hash_password,
        verify_password = verify_password,
    }
    local result, status, reason
    if scope == "manage" then
        fiber.set_slice(manage_slice)
        result, status, reason = run_with_lazy_tx(
            scope,
            limited_with,
            manage_instructions,
            dispatch,
            app,
            scope,
            action,
            ctx,
            holder,
            return_json
        )
        sandbox.reset_slice()
    else
        result, status, reason =
            run_with_lazy_tx(scope, limited, dispatch, app, scope, action, ctx, holder, return_json)
    end
    local notifications = active_notify_by_fiber[fid]
    active_notify_by_fiber[fid] = prev_notify
    local reject_live = app_kv.release(prev_live)
    if result then
        if notifications then
            for id, wait in pairs(notifications) do
                session_bus.wake(app.id, id, type(wait) == "number" and wait or nil)
            end
        end
    elseif status and status >= 400 and status < 500 and reject_live and #reject_live > 0 then
        local _, fresh_live, replay_prev = app_kv.acquire(app.id, now, false)
        for i = 1, #reject_live do
            local item = reject_live[i]
            if item.op == "delete" then
                pcall(fresh_live.delete, item.key)
            else
                pcall(fresh_live.set, item.key, item.value, item.ttl)
            end
        end
        app_kv.release(replay_prev)
    end
    if status == 500 and holder and holder.issue then
        local issue = holder.issue
        issue.action = #action <= 128 and action or "自定义操作"
        issue.revision = app.revision
        pcall(diagnostics.remember, app.id, issue)
    end
    return result, status, reason
end

function runtime.remove(id)
    resources[id] = nil
    permissions_cache[id] = nil
    scope_cache[id] = nil
    app_helpers[id] = nil
    diagnostics.clear(id)
end

return runtime
