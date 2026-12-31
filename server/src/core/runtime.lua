local utf8 = require("utf8")
local fiber = require("fiber")
local wire = require("core.wire")
local crypto = wire.crypto
local tarantool_crypto = require("crypto")
local json = require("json")
local clock = require("clock")
local data = require("core.data")
local runtime = {}
local sandbox = require("core.sandbox")
local report = require("core.diagnostics")
local signals = require("core.signals")
local channel = require("core.channel")
local limited, limited_with, compile, reject =
    sandbox.limited, sandbox.limited_with, sandbox.compile, sandbox.reject
local templates, resources, permissions_cache, scope_cache = {}, {}, {}, {}
-- 终端业务输入 16 KiB；管理 invoke 最多 256 KiB JSON 信封。管理侧批量动作（概览、批量会话失效）
-- 在同类 16 MiB 堆限制下允许最多 600 万条指令，并把 Tarantool 默认 1 秒的 fiber slice 错误时限
-- 设为单次请求固定 4 秒（set_slice 重置而非 extend 累积）；两者都是有界预算，结果仍在 64 KiB 以内。
local public_input_limit = 16 * 1024
local manage_input_limit = 256 * 1024
local manage_instructions = 6000000
local manage_slice = 4

-- 返回给管理端/软件的文本不携带内部源码绝对路径与行号；诊断与日志保留原文。
local function public_reason(value)
    return (tostring(value):gsub("/[%w_./%-]+%.lua:%d+: ", ""))
end

-- 编译结果与文件版本共存。每次请求仍然使用独立的环境和模块实例。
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

-- 由工作区在事务外同步，只允许按当前软件的相对路径读取文本。
function runtime.index(id, files)
    local previous = resources[id]
    resources[id] = files
    permissions_cache[id] = nil
    scope_cache[id] = nil
    if previous and previous["config.lua"] ~= files["config.lua"] then
        signals.wake(id)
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

-- 指令钩子下逐字节跨 FFI 转换开销很大，统一在 Lua 中展开十六进制。
local hex = {}
for byte = 0, 255 do
    hex[string.char(byte)] = string.format("%02x", byte)
end
local function sha256(value)
    return (crypto.sha256(value):gsub(".", hex))
end
local function hmac_sha256(key, message)
    assert(type(key) == "string" and #key <= 1024, "HMAC 密钥格式无效")
    assert(type(message) == "string" and #message <= 65536, "HMAC 消息格式无效")
    return tarantool_crypto.hmac.sha256_hex(key, message)
end
local function random()
    return (crypto.random(32):gsub(".", hex))
end

local function json_size(value)
    return #json.encode(value)
end
local function json_object()
    return setmetatable({}, { __serialize = "map" })
end
local function random_bytes()
    return crypto.random(80)
end

local PBKDF2_ITERATIONS = 100000
local function hash_password(password, salt)
    assert(type(password) == "string" and #password <= 256, "密码格式无效")
    assert(type(salt) == "string" and #salt >= 16 and #salt <= 128, "盐值格式无效")
    return (crypto.pbkdf2(password, salt, PBKDF2_ITERATIONS):gsub(".", hex))
end

local function verify_password(password, salt, expected)
    if type(password) ~= "string" or type(salt) ~= "string" or type(expected) ~= "string" then
        return false
    end
    local computed = hash_password(password, salt)
    local diff = 0
    local length = math.max(#computed, #expected)
    for i = 1, length do
        if (computed:byte(i) or 0) ~= (expected:byte(i) or 0) then
            diff = diff + 1
        end
    end
    return diff == 0 and #computed == #expected
end

local function validate_project(chunk, id, files)
    local env = environment(id, files)
    policy(env)
    sandbox.handlers(chunk, env)
    return true
end

local function evaluate_project(chunk, id, files)
    local ok, result = pcall(limited, validate_project, chunk, id, files)
    if not ok then
        return nil, public_reason(result)
    end
    return result
end

-- 在候选文件表中一次试装整个操作，目录改名不能留下半更新的依赖。
local function candidate(current, changes)
    local files = table.copy(current)
    for path, source in pairs(changes) do
        if source == false then
            files[path] = nil
        else
            local chunk, reason = compile(source, path)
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
    local config = changes["config.lua"] ~= nil
    return runtime.check_project(app, files, config)
end

-- 编辑和磁盘重扫走同一个试装入口，运行中的资源表不参与候选依赖解析。
function runtime.check_project(app, files, config)
    local main = files["backend/main.lua"]
    if not main then
        return nil, "找不到 backend/main.lua"
    end
    local chunk, reason = main.chunk
    if not chunk then
        chunk, reason = compile(main.text, "backend/main.lua")
        main.chunk = chunk
    end
    if not chunk then
        return nil, reason
    end
    local valid, error_message = evaluate_project(chunk, app.id, files)
    if not valid then
        return nil, error_message
    end
    -- 配置保存按部署路径试加载默认选项，与模板编辑使用同一套校验，避免错误配置直接上线。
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

-- 以新软件实际使用的目录解析依赖。磁盘操作成功后才发布整组模板。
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

local function before_manage(env, app, action, input)
    policy(env).before_manage({
        action = action,
        input = input,
        settings = app.settings,
        enabled = app.enabled,
        reject = reject,
    })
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
                if type(rule) == "table" then
                    local copy = {}
                    for i, cap in ipairs(rule) do
                        copy[i] = cap
                    end
                    cached_perms[name] = copy
                else
                    cached_perms[name] = rule
                end
            end
        end
        permissions_cache[app.id] = cached_perms
    end
    return cached_perms[action]
end

function runtime.diagnostics(app, input)
    local ok, issue =
        pcall(limited, before_manage, environment(app.id), app, "diagnostics_list", input)
    if not ok then
        if type(issue) == "table" and issue.reject == reject then
            return nil, issue.status, issue.reason
        end
        return nil, 422, "无法检查运行诊断权限"
    end
    return report.list(app.id)
end

function runtime.clear_diagnostics(app)
    report.clear(app.id)
    return { cleared = true }
end

local function invoke_fn(fn, issue, env, app_id, ...)
    if issue then
        return report.call(fn, ..., env, resources[app_id], issue)
    end
    return fn(...)
end

local function invoke_after_fn(fn, ctx, result, issue, env, app_id)
    if issue then
        return report.call(function(c)
            return fn(c, result)
        end, ctx, env, resources[app_id], issue)
    end
    return fn(ctx, result)
end

local function run_before_entry(entry, ctx, issue, env, app_id)
    if not entry then
        return
    end
    local function step(fn)
        assert(type(fn) == "function", "before 钩子必须是函数")
        local replaced = invoke_fn(fn, issue, env, app_id, ctx)
        if replaced ~= nil then
            assert(
                type(replaced) == "table",
                "before 钩子若返回值必须是输入参数对象"
            )
            ctx.input = replaced
        end
    end
    if type(entry) == "function" then
        step(entry)
    else
        for _, fn in ipairs(entry) do
            step(fn)
        end
    end
end

local function run_after_entry(entry, ctx, result, issue, env, app_id)
    if not entry then
        return result
    end
    local function step(fn)
        assert(type(fn) == "function", "after 钩子必须是函数")
        local replaced = invoke_after_fn(fn, ctx, result, issue, env, app_id)
        if replaced ~= nil then
            assert(type(replaced) == "table", "after 钩子若返回值必须是 JSON 对象")
            result = replaced
        end
    end
    if type(entry) == "function" then
        step(entry)
    else
        for _, fn in ipairs(entry) do
            step(fn)
        end
    end
    return result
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

local function dispatch(app, scope, action, ctx, issue)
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
    if type(handler) ~= "function" or not action:match("^[%a_][%w_]*$") then
        reject(404, "接口不存在")
    end
    local before_hooks = scope_hooks and scope_hooks.before
    if type(before_hooks) == "table" then
        run_before_entry(before_hooks["*"], ctx, issue, env, app.id)
        run_before_entry(before_hooks[action], ctx, issue, env, app.id)
    end
    local result = invoke_fn(handler, issue, env, app.id, ctx)
    assert(type(result) == "table", "操作必须返回 JSON 对象")
    local after_hooks = scope_hooks and scope_hooks.after
    if type(after_hooks) == "table" then
        result = run_after_entry(after_hooks[action], ctx, result, issue, env, app.id)
        result = run_after_entry(after_hooks["*"], ctx, result, issue, env, app.id)
    end
    assert(type(result) == "table", "操作必须返回 JSON 对象")
    local encoded = json.encode(result)
    assert(
        #encoded <= 65536 and utf8.len(encoded) and data.finite_json(encoded),
        "操作结果超过 64 KiB、编码无效或包含非有限数值"
    )
    return result
end

local function transaction(scope, fn, ...)
    -- 退出计数钩子后再提交事务。拒绝和执行异常都会撤销本次写入。
    local ok, result = pcall(box.atomic, fn, ...)
    if ok then
        return result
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
    -- JSON 数组解码后只有整数键；对象键都是字符串（空数组与空对象都为空表，按空对象处理）。
    for key in pairs(input) do
        if type(key) ~= "string" then
            return false
        end
    end
    return true
end

function runtime.invoke(app, scope, action, input, client, session, operator)
    if type(action) ~= "string" or not is_object(input) then
        return nil, 400, "请提供操作名和 JSON 对象参数"
    end
    local limited_bytes = scope == "manage" and manage_input_limit or public_input_limit
    local encoded_input = json.encode(input)
    if not data.finite_json(encoded_input) then
        return nil, 400, "请提供操作名和有效的 JSON 参数"
    end
    if #encoded_input > limited_bytes then
        return nil,
            400,
            "请提供操作名和 "
                .. (scope == "manage" and "256 KiB" or "16 KiB")
                .. " 以内的 JSON 参数"
    end
    local issue = scope ~= "manage" and {}
    local notifications = {}
    local reject_live = {}
    -- 这里只绑定本次请求的宿主能力。所有业务代码和数据访问仍在受限事务内执行。
    local now = clock.time()
    local records, live = data.open(app.id, now)
    local raw_live_set = live.set
    local raw_live_delete = live.delete
    live.set = function(key, value, ttl, on_reject)
        raw_live_set(key, value, ttl)
        if on_reject == true and #reject_live < 4 then
            reject_live[#reject_live + 1] = { op = "set", key = key, value = value, ttl = ttl }
        end
    end
    live.delete = function(key, on_reject)
        raw_live_delete(key)
        if on_reject == true and #reject_live < 4 then
            reject_live[#reject_live + 1] = { op = "delete", key = key }
        end
    end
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
        public_key = channel.pin,
        json_size = json_size,
        json_object = json_object,
        notify = function(id, wait)
            if type(id) == "string" then
                -- 可选 wait 为该会话下一次检查前的等待秒数，随唤醒交给等待方。
                notifications[id] = type(wait) == "number" and wait or true
            end
        end,
        data = records,
        live = live,
        -- 软件脚本直接读取已启用的环境变量（含 internal/auth/public 全部作用域，停用后返回 nil）。
        var = function(key)
            if type(key) ~= "string" or #key < 1 or #key > 64 or not key:match("^[%w_%-%.]+$") then
                return nil
            end
            local entry = records.get("var:" .. key)
            if
                type(entry) == "table"
                and entry.enabled ~= false
                and type(entry.value) == "string"
            then
                return entry.value
            end
            return nil
        end,
        vars = function()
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
        end,
        client = client or {},
        read_resource = sandbox.reader(resources[app.id]),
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
        -- 指令钩子只在 Lua 中逐条计数；存储与索引调用检查的是 fiber slice。每次请求显式设为固定上限，
        -- 不沿用 extend_slice（同一 fiber 连续不让出时会累积，跨请求叠加会放大单次阻塞）。
        fiber.set_slice({ warn = manage_slice, err = manage_slice })
        result, status, reason = transaction(
            scope,
            limited_with,
            manage_instructions,
            dispatch,
            app,
            scope,
            action,
            ctx,
            issue
        )
    else
        result, status, reason =
            transaction(scope, limited, dispatch, app, scope, action, ctx, issue)
    end
    if result then
        for id, wait in pairs(notifications) do
            signals.wake(app.id, id, type(wait) == "number" and wait or nil)
        end
    elseif status and status >= 400 and status < 500 and #reject_live > 0 then
        for _, item in ipairs(reject_live) do
            if item.op == "delete" then
                pcall(raw_live_delete, item.key)
            else
                pcall(raw_live_set, item.key, item.value, item.ttl)
            end
        end
    end
    if status == 500 and issue and issue.message then
        -- 已命中具名处理函数且事务已回滚。诊断写入失败不能影响公开响应。
        issue.action = #action <= 128 and action or "自定义操作"
        issue.revision = app.revision
        pcall(report.remember, app.id, issue)
    end
    return result, status, reason
end

function runtime.remove(id)
    resources[id] = nil
    permissions_cache[id] = nil
    scope_cache[id] = nil
    report.clear(id)
end

return runtime
