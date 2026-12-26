local utf8 = require("utf8")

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

local function environment(files, scope, project)
    local read_resource = reader(project and files)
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

local function reject(status, reason)
    assert(type(status) == "number" and status >= 400 and status < 500 and status % 1 == 0)
    assert(type(reason) == "string" and #reason <= 1024 and utf8.len(reason))
    error({ status = status, reason = reason, reject = reject }, 0)
end

local function load_handlers(chunk, env, requested)
    setfenv(chunk, env)
    local handlers = chunk()
    assert(type(handlers) == "table", "backend/main.lua 需要返回操作表")
    assert(type(handlers.run) == "function", "backend/main.lua 需要定义 run 函数")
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

return {
    compile = compile,
    limited = limited,
    reader = reader,
    environment = environment,
    reject = reject,
    handlers = load_handlers,
}
