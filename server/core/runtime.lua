local utf8 = require("utf8")
local crypto = require("sdk.openssl")
local json = require("json")
local clock = require("clock")
local data = require("core.data")
local runtime = {}
local fiber = require("fiber")
local waiters = {}

-- 每次等待都在事务结束后开始。唤醒只提示重新读取，不携带业务数据。
function runtime.wait(app, id, seconds)
    local pending = waiters[app] or {}
    if pending[id] then
        return false
    end
    waiters[app] = pending
    local ready = fiber.cond()
    pending[id] = ready
    local ok, reason = pcall(ready.wait, ready, seconds)
    pending[id] = nil
    if not next(pending) then
        waiters[app] = nil
    end
    if not ok then
        error(reason, 0)
    end
    return true
end

function runtime.wake(app, id)
    local pending = waiters[app]
    if not pending then
        return
    end
    if not id then
        for _, ready in pairs(pending) do
            ready:signal()
        end
    elseif pending[id] then
        pending[id]:signal()
    end
end
local loaded = {}
local templates = {}
local resources = {}
local diagnostics = {}
local events = require("core.events")
local diagnostic_limit = 50

local function compile(source, filename)
    if type(source) ~= "string" or #source > 65536 or not utf8.len(source) then
        return nil, (filename or "main.lua") .. " 必须是 64 KiB 以内的 UTF-8 文本"
    end
    local chunk, reason = load(source, "@" .. (filename or "main.lua"), "t", {})
    if not chunk then
        return nil, reason
    end
    -- 计数钩子需要解释执行，避免错误的死循环卡住同一事件循环。
    jit.off(chunk, true)
    return chunk
end

local function cached(app)
    local entry = loaded[app.id]
    local files = resources[app.id]
    local main = files and files["backend/main.lua"]
    if not main then
        error("找不到 backend/main.lua")
    end
    if not entry or entry.source ~= main.text then
        local chunk, reason = compile(main.text, "backend/main.lua")
        if not chunk then
            error(reason)
        end
        entry = { source = main.text, chunk = chunk }
        loaded[app.id] = entry
    end
    return entry.chunk
end

local function limited(fn, ...)
    -- 指令钩子开启期间反复录制短 trace。仅在这段不让出执行权的业务调用内暂停编译。
    local running = jit.status()
    if running then
        jit.off()
    end
    local previous, mask, count = debug.gethook()
    debug.sethook(function()
        error("main.lua 超出执行指令上限", 0)
    end, "", 200000)
    local ok, result = pcall(fn, ...)
    debug.sethook(previous, mask, count)
    if running then
        jit.on()
    end
    if not ok then
        error(result, 0)
    end
    return result
end

-- 由工作区在事务外同步，只允许按当前软件的相对路径读取文本。
function runtime.index(id, files)
    local previous = resources[id]
    resources[id] = files
    if previous and previous["config/settings.lua"] ~= files["config/settings.lua"] then
        runtime.wake(id)
    end
end

function runtime.source(id)
    local files = resources[id]
    local main = files and files["backend/main.lua"]
    return main and main.text
end

local function reader(files)
    return function(path)
        local item = files and files[path]
        if not item then
            return nil, "找不到软件资源"
        end
        if not item.text then
            return nil, "资源不是可读文本或超过 512 KiB"
        end
        return item.text
    end
end

local function environment(id, files, scope)
    files = files or resources[id] or (not id and templates) or {}
    local read_resource = reader(id and files)
    -- 只缓存编译结果，每次调用重新创建环境，避免请求间共享变量。
    local env = {
        assert = assert,
        error = error,
        type = type,
        tonumber = tonumber,
        tostring = tostring,
        pairs = pairs,
        ipairs = ipairs,
        select = select,
        utf8 = { len = utf8.len },
        string = table.copy(string),
        math = table.copy(math),
        table = table.copy(table),
    }
    -- require 只能访问工作区 Lua 模块，实例缓存随请求释放。
    local instances, loading = { traaauth = { read_resource = read_resource, scope = scope } }, {}
    function env.require(name)
        assert(type(name) == "string", "模块名无效")
        if instances[name] ~= nil then
            return instances[name]
        end
        if loading[name] then
            error("模块循环依赖 " .. name)
        end
        local relative = name:gsub("%.", "/") .. ".lua"
        if not files[relative] then
            relative = "backend/" .. relative
        end
        local item = files[relative]
        if not item then
            error("找不到 Lua 模块 " .. name)
        end
        if not item.chunk then
            item.chunk = assert(compile(item.text, relative))
        end
        local module = item.chunk
        loading[name] = true
        setfenv(module, env)
        local result = module()
        instances[name] = result == nil and true or result
        loading[name] = nil
        return instances[name]
    end
    return env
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

local function reject(status, reason)
    assert(type(status) == "number" and status >= 400 and status < 500 and status % 1 == 0)
    assert(type(reason) == "string" and #reason <= 1024 and utf8.len(reason))
    error({ status = status, reason = reason, reject = reject }, 0)
end

local function load_handlers(chunk, env, requested)
    setfenv(chunk, env)
    local handlers = chunk()
    if type(handlers) == "function" then
        handlers = { run = handlers }
    end
    assert(type(handlers) == "table", "main.lua 需要返回函数或操作表")
    assert(handlers.run == nil or type(handlers.run) == "function", "run 必须是函数")
    assert(handlers.run or handlers.public or handlers.manage, "请定义 run、public 或 manage")
    if
        type(handlers.public) == "table"
        and handlers.public.login
        and (
            type(handlers.internal) ~= "table"
            or type(handlers.internal.push) ~= "function"
            or type(handlers.internal.close) ~= "function"
        )
    then
        local reason =
            "请更新 backend/main.lua 业务入口，登录需要 internal.push 和 internal.close"
        if not requested then
            error(reason, 0)
        end
        if requested == "public" then
            reject(422, reason)
        end
    end
    -- 保存和列出操作时检查整张表。单次请求只解析它实际调用的入口。
    if requested then
        local actions = handlers[requested]
        assert(actions == nil or type(actions) == "table", "请提供操作表")
        return actions
    end
    for _, scope in ipairs({ "public", "manage", "internal" }) do
        local actions = handlers[scope]
        if actions ~= nil then
            assert(type(actions) == "table", scope .. " 必须是操作表")
            for name, handler in pairs(actions) do
                assert(
                    type(name) == "string"
                        and name:match("^[%a_][%w_]*$")
                        and type(handler) == "function",
                    scope .. " 的操作必须是具名函数"
                )
            end
        end
    end
    return handlers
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
    local run = load_handlers(chunk, env).run
    if not run then
        return name .. " 已就绪"
    end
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
        read_resource = reader(id and (files or resources[id])),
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
        return nil, tostring(result)
    end
    return result
end

function runtime.validate(source, name, id)
    local chunk, reason = compile(source)
    if not chunk then
        return nil, reason
    end
    return evaluate(chunk, name, "", id)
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

function runtime.check_change(app, changes)
    local files, issue = candidate(resources[app.id], changes)
    if not files then
        return nil, issue
    end
    local main = files["backend/main.lua"]
    if not main then
        return nil, "找不到 backend/main.lua"
    end
    local chunk, reason = main.chunk
    if not chunk then
        chunk, reason = compile(main.text)
    end
    if not chunk then
        return nil, reason
    end
    local output, error_message = evaluate(chunk, app.name, "", app.id, files, app.settings)
    if not output then
        return nil, error_message
    end
    -- 配置保存按部署路径试加载默认选项，与模板编辑使用同一套校验，避免错误配置直接上线。
    if changes["config/settings.lua"] ~= nil or changes["config/policy.lua"] ~= nil then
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
        local name = path:sub(#"/templates/" + 1)
        if not name:match("^config/") then
            name = "backend/" .. name
        end
        relative[name] = source
    end
    local files, reason = candidate(initial and {} or templates, relative)
    if not files then
        return nil, reason
    end
    local main = files["backend/main.lua"]
    if not main then
        return nil, "找不到 templates/main.lua"
    end
    local valid, issue = evaluate(main.chunk, "TraaAuth", "", nil, files)
    if not valid then
        return nil, issue
    end
    -- 已有部署按原入口启动，编辑时另核对创建表单和空参数创建所用的默认配置。
    if not initial then
        local defaults, _, problem = runtime.defaults(nil, files)
        if not defaults then
            return nil, problem
        end
        local options, error_message = runtime.settings(nil, nil, nil, files)
        if not options then
            return nil, error_message
        end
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
    local valid, handlers = pcall(limited, load_handlers, chunk, environment(app.id))
    if not valid then
        return nil, 422, tostring(handlers)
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
    return {
        items = diagnostics[app.id] or setmetatable({}, { __serialize = "seq" }),
    }
end

local function remember(id, issue)
    local items = diagnostics[id] or {}
    issue.serial = items[1] and items[1].serial + 1 or 1
    issue.time = math.floor(clock.time())
    issue.first, issue.count = issue.time, 1
    for i, old in ipairs(items) do
        if
            old.action == issue.action
            and old.message == issue.message
            and old.revision == issue.revision
            and old.path == issue.path
            and old.line == issue.line
            and old.stamp == issue.stamp
        then
            issue.first, issue.count = old.first, old.count + 1
            table.remove(items, i)
            break
        end
    end
    table.insert(items, 1, issue)
    items[diagnostic_limit + 1] = nil
    diagnostics[id] = items
    events.add("错误", "业务", "Lua 业务执行失败，请在对应软件查看运行诊断")
end

local function call_public(handler, ctx, env, files, issue)
    local ok, result = xpcall(handler, function(err)
        if type(err) == "table" and err.reject == reject then
            return err
        end
        -- 只认本次环境的出错帧：从出错处向调用方向找第一个业务帧，不解释自定义异常文本。
        -- 计数钩子、require 和数据访问由运行时或核心抛出，跳过这些帧仍可定位业务调用处。
        local frame, direct
        for level = 2, 8 do
            local info = debug.getinfo(level, "Slf")
            if not info then
                break
            end
            if info.what ~= "C" and getfenv(info.func) == env then
                frame, direct = info, level == 2
                break
            end
        end
        if not frame then
            return err
        end
        local path = frame.source:match("^@(.+)$")
        local item = files[path]
        if not item then
            return err
        end
        issue.message = "Lua 业务执行失败"
        if
            direct
            and type(err) == "string"
            and err:find("attempt to perform arithmetic on ", 1, true)
            and err:match("a nil value%)?$")
        then
            issue.message = "空值参与了算术运算"
        end
        if #path <= 1024 and utf8.len(path) and not path:find("[%c:\\]") then
            issue.path, issue.stamp = path, item.stamp
            if frame.currentline > 0 then
                issue.line = frame.currentline
            end
        end
        return err
    end, ctx)
    if not ok then
        error(result, 0)
    end
    return result
end

local function dispatch(app, scope, action, ctx, issue, env)
    if scope == "manage" then
        before_manage(env, app, action, ctx.input)
    end
    local actions = load_handlers(cached(app), env, scope)
    local handler = actions and actions[action]
    if type(handler) ~= "function" or not action:match("^[%a_][%w_]*$") then
        reject(404, "接口不存在")
    end
    local result
    if issue then
        result = call_public(handler, ctx, env, resources[app.id], issue)
    else
        result = handler(ctx)
    end
    assert(type(result) == "table", "操作必须返回 JSON 对象")
    local encoded = json.encode(result)
    assert(#encoded <= 65536 and utf8.len(encoded), "操作结果超过 64 KiB 或编码无效")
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
        return nil, 422, tostring(result)
    end
    return nil, 500, "软件处理失败"
end

function runtime.invoke(app, scope, action, input, client, session)
    -- 调用封装自身的 16 KiB 上限由业务在队列入口校验（413），信封需留出封装余量。
    if type(action) ~= "string" or type(input) ~= "table" or #json.encode(input) > 32768 then
        return nil, 400, "请提供操作名和 32 KiB 以内的 JSON 参数"
    end
    local issue = scope ~= "manage" and {}
    local signals = {}
    local env = environment(app.id, nil, scope)
    -- 这里只绑定本次请求的宿主能力。所有业务代码和数据访问仍在受限事务内执行。
    local now = clock.time()
    local records, live = data.open(app.id, now)
    local ctx = {
        name = app.name,
        settings = app.settings,
        input = input,
        session = session,
        now = now,
        json_size = json_size,
        json_object = json_object,
        notify = function(id)
            if type(id) == "string" then
                signals[id] = true
            end
        end,
        data = records,
        live = live,
        client = client or {},
        read_resource = reader(resources[app.id]),
        reject = reject,
        sha256 = sha256,
        random_bytes = random_bytes,
        random = random,
    }
    local result, status, reason =
        transaction(scope, limited, dispatch, app, scope, action, ctx, issue, env)
    if result then
        for id in pairs(signals) do
            runtime.wake(app.id, id)
        end
    end
    if status == 500 and issue and issue.message then
        -- 已命中具名处理函数且事务已回滚。诊断写入失败不能影响公开响应。
        issue.action = #action <= 128 and action or "自定义操作"
        issue.revision = app.revision
        pcall(remember, app.id, issue)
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
    loaded[id] = nil
    resources[id] = nil
    diagnostics[id] = nil
end

return runtime
