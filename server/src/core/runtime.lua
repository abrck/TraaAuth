local utf8 = require("utf8")
local fiber = require("fiber")
local crypto = require("sdk.lua.openssl")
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
local templates, resources = {}, {}
-- 终端业务输入 16 KiB；管理 invoke 最多 256 KiB JSON 信封。管理侧批量动作（导入、概览、批量会话失效）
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
    if previous and previous["config/settings.lua"] ~= files["config/settings.lua"] then
        signals.wake(id)
    end
end

local function policy(env)
    local rules = env.require("config.policy")
    assert(
        type(rules) == "table"
            and type(rules.defaults) == "table"
            and type(rules.settings) == "function"
            and type(rules.before_manage) == "function",
        "config/policy.lua 需要提供 defaults、settings 和 before_manage"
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

local function preview(chunk, name, input, id, files, settings)
    local env = environment(id, files)
    policy(env)
    local run = sandbox.handlers(chunk, env).run
    -- 试运行提供与请求相同的纯计算能力，数据、会话和写入能力只在请求内提供。
    local output = run({
        name = name,
        settings = settings,
        input = input,
        now = clock.time(),
        json_size = json_size,
        json_object = json_object,
        sha256 = sha256,
        random = random,
        random_bytes = random_bytes,
        read_resource = sandbox.reader(id and (files or resources[id])),
    })
    assert(
        type(output) == "string" and #output <= 65536 and utf8.len(output),
        "运行结果必须是 64 KiB 以内的 UTF-8 文本"
    )
    return output
end

local function evaluate(chunk, name, input, id, files, settings)
    local ok, result = pcall(limited, preview, chunk, name, input, id, files, settings)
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
    local config = changes["config/settings.lua"] ~= nil or changes["config/policy.lua"] ~= nil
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
    local output, error_message = evaluate(chunk, app.name, "", app.id, files, app.settings)
    if not output then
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
    return output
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
    local valid, issue = evaluate(main.chunk, "TraaAuth", "", nil, files)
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

function runtime.run(app, input)
    local ok, chunk = pcall(cached, app)
    if not ok then
        return nil, tostring(chunk)
    end
    return evaluate(chunk, app.name, input, app.id, nil, app.settings)
end

function runtime.actions(app)
    local ok, chunk = pcall(cached, app)
    if not ok then
        return nil, 422, tostring(chunk)
    end
    local valid, handlers = pcall(limited, sandbox.handlers, chunk, environment(app.id))
    if not valid then
        return nil, 422, public_reason(handlers)
    end
    local result = {}
    for _, scope in ipairs({ "public", "manage" }) do
        local names = setmetatable({}, { __serialize = "seq" })
        for name in pairs(handlers[scope] or {}) do
            table.insert(names, name)
        end
        table.sort(names)
        result[scope] = names
    end
    return result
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

local function dispatch(app, scope, action, ctx, issue, env)
    if scope == "manage" then
        before_manage(env, app, action, ctx.input)
    end
    local actions = sandbox.handlers(cached(app), env, scope)
    local handler = actions and actions[action]
    if type(handler) ~= "function" or not action:match("^[%a_][%w_]*$") then
        reject(404, "接口不存在")
    end
    local result
    if issue then
        result = report.call(handler, ctx, env, resources[app.id], issue)
    else
        result = handler(ctx)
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

function runtime.invoke(app, scope, action, input, client, session)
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
    local env = environment(app.id, nil, scope)
    -- 这里只绑定本次请求的宿主能力。所有业务代码和数据访问仍在受限事务内执行。
    local now = clock.time()
    local records, live = data.open(app.id, now)
    local ctx = {
        id = app.id,
        name = app.name,
        settings = app.settings,
        input = input,
        session = session,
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
        client = client or {},
        read_resource = sandbox.reader(resources[app.id]),
        reject = reject,
        sha256 = sha256,
        random_bytes = random_bytes,
        random = random,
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
            issue,
            env
        )
    else
        result, status, reason =
            transaction(scope, limited, dispatch, app, scope, action, ctx, issue, env)
    end
    if result then
        for id, wait in pairs(notifications) do
            signals.wake(app.id, id, type(wait) == "number" and wait or nil)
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

-- 数据管理与业务共用软件策略。业务脚本的参数和结果限额不适用于完整记录原文。
local function dispatch_data(app, op, input)
    limited(before_manage, environment(app.id), app, op, input)
    return data.manage(app.id, op, input, reject)
end

function runtime.manage_data(app, op, input)
    return transaction("manage", dispatch_data, app, op, input)
end

function runtime.remove(id)
    resources[id] = nil
    report.clear(id)
end

return runtime
