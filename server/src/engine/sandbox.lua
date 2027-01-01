-- 业务 Lua 沙箱边界：默认保持 LuaJIT 全局 JIT + 环境白名单 + Tarantool C 级 fiber.set_slice；
-- 试装校验或设置 TRAAUTH_STRICT_SANDBOX=1 时启用严格指令计数与单次 16 MiB 堆上限。
local utf8 = require("utf8")
local fiber = require("fiber")

local strict = os.getenv("TRAAUTH_STRICT_SANDBOX") == "1"
local memory_limit = 16 * 1024 -- KiB
local ceiling
local default_slice = { warn = 0.5, err = 1.0 }

local function abort(message)
    debug.sethook()
    error(message, 0)
end

local function reserve(bytes)
    if ceiling and collectgarbage("count") + bytes / 1024 > ceiling then
        abort("main.lua 超出内存上限")
    end
end

local function text_size(value)
    local kind = type(value)
    if kind == "string" then
        return #value
    end
    if kind == "number" then
        return 24
    end
end

local stdlib = { string = string, table = table }
local raw_rep, raw_concat = stdlib.string.rep, stdlib.table.concat
local raw_gsub = stdlib.string.gsub
local raw_find, raw_match, raw_gmatch =
    stdlib.string.find, stdlib.string.match, stdlib.string.gmatch

local function to_integer(value)
    local number = tonumber(value)
    if number then
        return math.floor(number)
    end
end

local function guarded_rep(value, count, sep)
    if not ceiling then
        return raw_rep(value, count, sep)
    end
    local unit = text_size(value)
    local n = to_integer(count)
    if unit and n and n > 0 then
        local total = unit * n
        if sep ~= nil then
            local part = text_size(sep)
            if not part then
                return raw_rep(value, count, sep)
            end
            total = total + part * (n - 1)
        end
        reserve(total)
    end
    return raw_rep(value, count, sep)
end

local function guarded_concat(list, sep, first, last)
    if not ceiling then
        return raw_concat(list, sep, first, last)
    end
    if type(list) == "table" then
        local count = #list
        local from = first == nil and 1 or to_integer(first)
        local to = last == nil and count or to_integer(last)
        if from and to then
            local gap = 0
            local valid = sep == nil
            if not valid then
                gap = text_size(sep)
                valid = gap ~= nil
            end
            local total = 0
            for index = from, to do
                local part = text_size(rawget(list, index))
                if not part then
                    valid = false
                    break
                end
                total = total + part
            end
            if valid then
                reserve(total + gap * math.max(to - from, 0))
            end
        end
    end
    return raw_concat(list, sep, first, last)
end

local function gsub_string_fits(value, pattern, replacement)
    local stripped, matches = raw_gsub(value, pattern, "")
    local budget = (ceiling - collectgarbage("count")) * 1024
    local pairs = select(2, raw_gsub(replacement, "%%%%", ""))
    local scrubbed = raw_gsub(replacement, "%%%%", "")
    local refs = {}
    local digits = 0
    for index = 0, 9 do
        local count = select(2, raw_gsub(scrubbed, "%%" .. index, ""))
        if count > 0 then
            refs[index] = count
            digits = digits + count
        end
    end
    local percents = select(2, raw_gsub(scrubbed, "%%", ""))
    local trailing = scrubbed:sub(-1) == "%" and 1 or 0
    local literal = #scrubbed - 2 * digits - (percents - digits - trailing) + pairs
    local removed = #value - #stripped
    local total = #stripped + matches * literal
    if refs[0] then
        total = total + refs[0] * removed
    end
    if total > budget then
        return false
    end
    local needed, any = {}, false
    for index = 1, 9 do
        if refs[index] then
            needed[index] = refs[index]
            any = true
        end
    end
    if not any or matches == 0 then
        return true
    end
    local captures = select("#", string.find(value, pattern)) - 2
    local sums = {}
    raw_gsub(value, pattern, function(...)
        local count = select("#", ...)
        for index = 1, count do
            local captured = select(index, ...)
            local kind = type(captured)
            if kind == "string" then
                sums[index] = (sums[index] or 0) + #captured
            elseif kind == "number" then
                sums[index] = (sums[index] or 0) + #tostring(captured)
            end
        end
        return nil
    end)
    for index = 1, 9 do
        if needed[index] then
            if index > captures then
                return true
            end
            total = total + needed[index] * (sums[index] or 0)
            if total > budget then
                return false
            end
        end
    end
    return true
end

local function gsub_guarded(value, pattern, replacement, limit)
    local budget = (ceiling - collectgarbage("count")) * 1024
    local kind = type(replacement)
    if kind == "string" then
        if not gsub_string_fits(value, pattern, replacement) then
            abort("main.lua 超出内存上限")
        end
        return raw_gsub(value, pattern, replacement, limit)
    end
    local used = #value
    local function count_piece(kind_name, item)
        if kind_name == "string" then
            used = used + #item
        elseif kind_name == "number" then
            used = used + 24
        end
        if used > budget then
            abort("main.lua 超出内存上限")
        end
    end
    if kind == "table" then
        local proxy = setmetatable({}, {
            __index = function(_, key)
                local item = replacement[key]
                count_piece(type(item), item)
                return item
            end,
        })
        return raw_gsub(value, pattern, proxy, limit)
    end
    local wrapper = function(...)
        local item = replacement(...)
        count_piece(type(item), item)
        return item
    end
    return raw_gsub(value, pattern, wrapper, limit)
end

local max_pattern_length, max_unbounded, max_optional = 256, 6, 8
local function check_pattern(pattern)
    if type(pattern) ~= "string" then
        return
    end
    if #pattern > max_pattern_length then
        error("模式过长", 0)
    end
    local unbounded, optional, i = 0, 0, 1
    while i <= #pattern do
        local c = pattern:sub(i, i)
        if c == "%" then
            i = i + 2
        elseif c == "[" then
            i = i + 1
            if pattern:sub(i, i) == "^" then
                i = i + 1
            end
            if pattern:sub(i, i) == "]" then
                i = i + 1
            end
            while i <= #pattern and pattern:sub(i, i) ~= "]" do
                if pattern:sub(i, i) == "%" then
                    i = i + 1
                end
                i = i + 1
            end
            i = i + 1
        else
            if c == "*" or c == "+" or c == "-" then
                unbounded = unbounded + 1
            elseif c == "?" then
                optional = optional + 1
            end
            i = i + 1
        end
    end
    if unbounded > max_unbounded then
        error("模式包含过多无界重复", 0)
    end
    if optional > max_optional then
        error("模式包含过多可选分支", 0)
    end
end

local function guarded_gsub_fn(value, pattern, replacement, limit)
    if not ceiling then
        return raw_gsub(value, pattern, replacement, limit)
    end
    if type(value) == "number" then
        value = tostring(value)
    end
    if type(pattern) == "number" then
        pattern = tostring(pattern)
    end
    if type(replacement) == "number" then
        replacement = tostring(replacement)
    end
    if type(value) ~= "string" or type(pattern) ~= "string" then
        return raw_gsub(value, pattern, replacement, limit)
    end
    local kind = type(replacement)
    if kind ~= "string" and kind ~= "table" and kind ~= "function" then
        return raw_gsub(value, pattern, replacement, limit)
    end
    check_pattern(pattern)
    return gsub_guarded(value, pattern, replacement, limit)
end

local function guarded_find(value, pattern, init, plain)
    if ceiling and plain ~= true then
        check_pattern(pattern)
    end
    return raw_find(value, pattern, init, plain)
end

local function guarded_match(value, pattern, init)
    if ceiling then
        check_pattern(pattern)
    end
    return raw_match(value, pattern, init)
end

local function guarded_gmatch(value, pattern)
    if ceiling then
        check_pattern(pattern)
    end
    return raw_gmatch(value, pattern)
end

local guarded_string = table.copy(stdlib.string)
guarded_string.rep = guarded_rep
guarded_string.gsub = guarded_gsub_fn
guarded_string.find = guarded_find
guarded_string.match = guarded_match
guarded_string.gmatch = guarded_gmatch

local guarded_table = table.copy(stdlib.table)
guarded_table.concat = guarded_concat

local function compile(source, filename, force_strict)
    if type(source) ~= "string" or #source > 65536 or not utf8.len(source) then
        return nil, (filename or "main.lua") .. " 必须是 64 KiB 以内的 UTF-8 文本"
    end
    local chunk, reason = load(source, "@" .. (filename or "main.lua"), "t", {})
    if not chunk then
        return nil, reason
    end
    if strict or force_strict then
        jit.off(chunk, true)
    end
    return chunk
end

local default_instructions = 200000
local hook_step = 32

local function limited_strict(max_instructions, fn, ...)
    local running = jit.status()
    if running then
        jit.off()
    end
    local previous, mask, count = debug.gethook()
    local outer = ceiling
    local limit = collectgarbage("count") + memory_limit
    ceiling = outer and math.min(outer, limit) or limit
    local string_mt = getmetatable("")
    local prev_index = string_mt.__index
    if not outer then
        string_mt.__index = guarded_string
        stdlib.string.rep = guarded_rep
        stdlib.string.gsub = guarded_gsub_fn
        stdlib.string.find = guarded_find
        stdlib.string.match = guarded_match
        stdlib.string.gmatch = guarded_gmatch
        stdlib.table.concat = guarded_concat
    end
    local instructions = 0
    debug.sethook(function()
        if collectgarbage("count") > ceiling then
            collectgarbage("collect")
            if collectgarbage("count") > ceiling then
                abort("main.lua 超出内存上限")
            end
        end
        instructions = instructions + hook_step
        if instructions > max_instructions then
            abort("main.lua 超出执行指令上限")
        end
    end, "", hook_step)
    local ok, result = pcall(fn, ...)
    debug.sethook(previous, mask, count)
    if not outer then
        string_mt.__index = prev_index
        stdlib.string.rep = raw_rep
        stdlib.string.gsub = raw_gsub
        stdlib.string.find = raw_find
        stdlib.string.match = raw_match
        stdlib.string.gmatch = raw_gmatch
        stdlib.table.concat = raw_concat
    end
    ceiling = outer
    if running then
        jit.on()
    end
    if not ok then
        error(result, 0)
    end
    return result
end

local function limited_with(max_instructions, fn, ...)
    if strict then
        return limited_strict(max_instructions, fn, ...)
    end
    return fn(...)
end

local function limited(fn, ...)
    if strict then
        return limited_strict(default_instructions, fn, ...)
    end
    return fn(...)
end

local function set_strict(enabled)
    strict = enabled == true
end

local function is_strict()
    return strict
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
        string = table.copy(strict and guarded_string or stdlib.string),
        math = table.copy(math),
        table = table.copy(strict and guarded_table or stdlib.table),
    }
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

local valid_permissions = {
    public = true,
    owner = true,
    licenses = true,
    sessions = true,
    settings = true,
    resources = true,
    software_manage = true,
    licenses_or_sessions = true,
}

local valid_capabilities = {
    licenses = true,
    sessions = true,
    settings = true,
    resources = true,
    software_manage = true,
}

local function check_permissions(perms)
    if perms == nil then
        return
    end
    assert(type(perms) == "table", "permissions 必须是动作权限表")
    for name, rule in pairs(perms) do
        assert(
            type(name) == "string" and name:match("^[%a_][%w_]*$"),
            "permissions 的键必须是合法动作名"
        )
        if type(rule) == "string" then
            assert(valid_permissions[rule], "permissions 包含未知权限声明：" .. rule)
        elseif type(rule) == "table" then
            assert(#rule > 0, "permissions 权限列表不能为空")
            for _, cap in ipairs(rule) do
                assert(
                    type(cap) == "string" and valid_capabilities[cap],
                    "permissions 权限列表仅支持能力权限名"
                )
            end
        else
            error("permissions 的权限声明必须是字符串或能力列表", 0)
        end
    end
end

local valid_hook_scopes = {
    public = true,
    manage = true,
}

local valid_hook_phases = {
    before = true,
    after = true,
}

local MAX_HOOKS_PER_ACTION = 16

local function check_hook_entry(entry, label)
    if type(entry) == "function" then
        return
    end
    assert(type(entry) == "table", label .. " 必须是函数或函数列表")
    local count = #entry
    assert(
        count >= 1 and count <= MAX_HOOKS_PER_ACTION,
        label .. " 函数列表需包含 1–" .. MAX_HOOKS_PER_ACTION .. " 个函数"
    )
    local total = 0
    for k, fn in pairs(entry) do
        total = total + 1
        assert(
            type(k) == "number" and k >= 1 and k <= count and k % 1 == 0 and type(fn) == "function",
            label .. " 函数列表只能包含连续的函数项"
        )
    end
    assert(total == count, label .. " 函数列表只能包含连续的函数项")
end

local function check_hooks(hooks)
    if hooks == nil then
        return
    end
    assert(type(hooks) == "table", "hooks 必须是钩子配置表")
    for scope, phases in pairs(hooks) do
        assert(valid_hook_scopes[scope], "hooks 仅支持 public 与 manage 作用域")
        if phases ~= nil then
            assert(type(phases) == "table", "hooks." .. scope .. " 必须是表")
            for phase, map in pairs(phases) do
                assert(
                    valid_hook_phases[phase],
                    "hooks." .. scope .. " 仅支持 before 与 after 阶段"
                )
                if map ~= nil then
                    assert(
                        type(map) == "table",
                        "hooks." .. scope .. "." .. phase .. " 必须是表"
                    )
                    for action, entry in pairs(map) do
                        assert(
                            type(action) == "string"
                                and (action == "*" or action:match("^[%a_][%w_]*$")),
                            "hooks 动作名仅支持 * 或合法标识符"
                        )
                        check_hook_entry(entry, "hooks." .. scope .. "." .. phase .. "." .. action)
                    end
                end
            end
        end
    end
end

local function load_handlers(chunk, env, requested)
    setfenv(chunk, env)
    local handlers = chunk()
    assert(type(handlers) == "table", "backend/main.lua 需要返回操作表")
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
    if requested then
        if requested == "permissions" then
            check_permissions(handlers.permissions)
            return handlers.permissions
        end
        local actions = handlers[requested]
        assert(actions == nil or type(actions) == "table", "请提供操作表")
        local scope_hooks
        if valid_hook_scopes[requested] and handlers.hooks ~= nil then
            assert(type(handlers.hooks) == "table", "hooks 必须是钩子配置表")
            scope_hooks = handlers.hooks[requested]
            assert(
                scope_hooks == nil or type(scope_hooks) == "table",
                "hooks." .. requested .. " 必须是表"
            )
        end
        return actions, scope_hooks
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
    check_permissions(handlers.permissions)
    check_hooks(handlers.hooks)
    return handlers
end

local function reset_slice()
    fiber.set_slice(default_slice)
end

return {
    compile = compile,
    limited = limited,
    limited_with = limited_with,
    limited_strict = limited_strict,
    default_instructions = default_instructions,
    default_slice = default_slice,
    reset_slice = reset_slice,
    is_strict = is_strict,
    set_strict = set_strict,
    reader = reader,
    environment = environment,
    reject = reject,
    handlers = load_handlers,
}
