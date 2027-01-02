-- 默认高性能模式（保持 LuaJIT 全局 JIT 与原生标准库）与可选严格沙箱模式（内存/指令上限）双向验证。
local reference_gsub = string.gsub
local sandbox = require("engine.sandbox")

-- 默认模式：不禁用 JIT、不猴补全局标准库/字符串元表。
assert(not sandbox.is_strict(), "默认应为高性能 JIT 模式")
do
    local native_rep = string.rep
    local native_mt_index = getmetatable("").__index
    local jit_was_on = jit.status()
    local res = sandbox.limited(function()
        assert(jit.status() == jit_was_on, "默认模式不应关闭 JIT")
        assert(string.rep == native_rep, "默认模式不应猴补 string.rep")
        assert(
            getmetatable("").__index == native_mt_index,
            "默认模式不应替换字符串元表"
        )
        return ("a"):rep(8)
    end)
    assert(res == "aaaaaaaa")
end

-- 启用严格沙箱模式，验证全部指令、内存与病态模式红线。
sandbox.set_strict(true)
assert(sandbox.is_strict())

local function limited_error(fn)
    local ok, reason = pcall(sandbox.limited, fn)
    assert(not ok, "应拒绝超限调用")
    return tostring(reason)
end

assert(
    limited_error(function()
        while true do
        end
    end):find("指令上限", 1, true),
    "指令上限仍然生效"
)

-- 单条指令内的大块分配在预留阶段就被拒绝，不依赖分配完成后的钩子检查。
assert(
    limited_error(function()
        return string.rep("x", 64 * 1024 * 1024)
    end):find("内存上限", 1, true),
    "string.rep 应被预留检查拒绝"
)

-- 字符串倍增在逐指令检查时停止，不会继续增长到耗尽内存。
do
    local ok, reason = pcall(sandbox.limited, function()
        local text = string.rep("x", 4096)
        while #text < 64 * 1024 * 1024 do
            text = text .. text
        end
        return #text
    end)
    assert(not ok and tostring(reason):find("内存上限", 1, true), "拼接倍增应被拒绝")
end

-- table.concat 同样按输出长度预留。
assert(
    limited_error(function()
        local part = string.rep("y", 256 * 1024)
        local parts = {}
        for i = 1, 80 do
            parts[i] = part
        end
        return table.concat(parts)
    end):find("内存上限", 1, true),
    "table.concat 应被预留检查拒绝"
)

-- 业务运行环境中的函数库和字符串方法走同一套检查。
do
    local source = [[
        return {
            run = function()
                local direct = string.rep("z", 64 * 1024 * 1024)
                return direct
            end,
            method = function()
                return ("z"):rep(64 * 1024 * 1024)
            end,
        }
    ]]
    local chunk = assert(sandbox.compile(source, "main.lua"))
    local handlers = assert(sandbox.handlers(chunk, sandbox.environment({}, "public")))
    assert(
        limited_error(function()
            return handlers.run()
        end):find("内存上限", 1, true),
        "环境内 string.rep 应被拒绝"
    )
    assert(
        limited_error(function()
            return handlers.method()
        end):find("内存上限", 1, true),
        "字符串方法应被拒绝"
    )
end

-- 标准库接受数字字符串并截断小数；预留按实际生效的整数计算，结果随即被丢弃也不能绕过。
assert(
    limited_error(function()
        local _ = ("x"):rep("67108864")
        _ = nil
    end):find("内存上限", 1, true),
    "字符串计数的 string.rep 应在预留阶段拒绝"
)
assert(
    limited_error(function()
        local part = string.rep("y", 1024 * 1024)
        local parts = {}
        for i = 1, 80 do
            parts[i] = part
        end
        local _ = table.concat(parts, "", "1", "80")
        _ = nil
    end):find("内存上限", 1, true),
    "字符串边界的 table.concat 应在预留阶段拒绝"
)
assert(
    limited_error(function()
        local _ = string.rep("x", "67108864.9")
        _ = nil
    end):find("内存上限", 1, true),
    "小数计数应按截断后的实际长度预留"
)

-- gsub：结果长度由匹配与替换共同决定，受限调用内必须与原生语义一致且受预算截停。
do
    local cases = {
        { "abc abc abc", "a", "X" },
        { "a-b-c", "-", "_" },
        { "hello world", "(%w+)", "[%1]" },
        { "hello world", "(%w+)%s*(%w+)", "%2 %1" },
        { "abc", "", "x" },
        { "abc^", "^", "-" },
        { "aab", "a*", "x" },
        { "aaab", "a*", "-" },
        { "xyx", "(x)%1", "dup" },
        { "aa bb", "(.)%1", "<%0:%1>" },
        { "one two three", "(%w+)", "%0!", 3 },
        { "one two three", "(%w+)", "%0!", 0 },
        { "abc", ".", "%%" },
        { "abc", "[a-c]", "%0%0" },
        { "path///", "/+$", "" },
        { "a1b2", "%d", "N" },
        { "hello", "()ll()", "%1-%2" },
        { "hello", "(h)(e)", "%2%1" },
        { "a.b", "%.", "%%" },
        { "12345", "(%d)(%d)", "%2%1", 1 },
        { "aaa", "a", "b", 2 },
        { "a b c", " ", "" },
        { "日本語テスト", "([%z\1-\127\194-\244][\128-\191]*)", "[%1]" },
        { "abc", "(a)(b)(c)", "%3%2%1" },
        { string.rep("ab", 4096), "b", "B" },
        { "x", "x", "100%%" },
        { "x", "x", "%a" },
        { "x", "x", "%z" },
        { "x", "x", "abc%" },
        { "xy", "(x)", "<%1>%" },
        { "abc", "c$", "%0!" },
        { "abc", "^a", "%0!" },
        { ("aa"):rep(2048), "(.)%1", "%0!" },
        { "abcabc", "([a-c])", {} },
    }
    for _, case in ipairs(cases) do
        local expected, expected_count = reference_gsub(case[1], case[2], case[3], case[4])
        -- limited 只返回业务调用的第一个返回值，计数通过表取回。
        local captured = sandbox.limited(function()
            return { string.gsub(case[1], case[2], case[3], case[4]) }
        end)
        local actual, actual_count = captured[1], captured[2]
        assert(
            actual == expected and actual_count == expected_count,
            "gsub 与原生结果不一致: " .. tostring(case[2])
        )
    end
    local function upper(text)
        return text:upper()
    end
    local map = { a = "1", b = "2", c = false }
    for _, repl in ipairs({
        upper,
        map,
        function(text)
            return #text == 1 and 42 or nil
        end,
    }) do
        local expected, expected_count = reference_gsub("abcabc", "([a-c])", repl)
        local captured = sandbox.limited(function()
            return { string.gsub("abcabc", "([a-c])", repl) }
        end)
        assert(
            captured[1] == expected and captured[2] == expected_count,
            "gsub 回调替换不一致"
        )
    end
    for _, invalid in ipairs({
        { "x", "x", "%2" },
        {
            "x",
            "x",
            function()
                return {}
            end,
        },
        { "x", "x", true },
        { "x", "(", "x" },
    }) do
        local reference_ok = pcall(reference_gsub, invalid[1], invalid[2], invalid[3])
        local guarded_ok = pcall(sandbox.limited, function()
            return string.gsub(invalid[1], invalid[2], invalid[3])
        end)
        assert(reference_ok == guarded_ok, "gsub 非法调用应与原生一致报错")
    end
    -- 8192 个匹配各自替换成 8192 字节：输出 64 MiB，必须在 16 MiB 预算内截停。
    local function hwm()
        local handle = assert(io.open("/proc/self/status", "rb"))
        local text = handle:read("*a")
        handle:close()
        return tonumber(text:match("VmHWM:%s*(%d+)"))
    end
    local before = hwm()
    local ok, reason = pcall(sandbox.limited, function()
        return string.gsub(string.rep("a", 8192), "a", string.rep("b", 8192))
    end)
    assert(not ok and tostring(reason):find("内存上限", 1, true), tostring(reason))
    local table_ok, table_reason = pcall(sandbox.limited, function()
        local values = { a = string.rep("b", 8192) }
        return string.gsub(string.rep("a", 8192), "a", values)
    end)
    assert(
        not table_ok and tostring(table_reason):find("内存上限", 1, true),
        tostring(table_reason)
    )
    local piece = string.rep("b", 8192)
    local function_ok, function_reason = pcall(sandbox.limited, function()
        return string.gsub(string.rep("a", 8192), "a", function()
            return piece
        end)
    end)
    assert(
        not function_ok and tostring(function_reason):find("内存上限", 1, true),
        tostring(function_reason)
    )
    -- 反向引用模式 + 上万个 %1 展开：按捕获总长度计算后拒绝，不能先分配。
    local backref_ok, backref_reason = pcall(sandbox.limited, function()
        return string.gsub(string.rep("a", 16000), "(a+)%1", string.rep("%1", 15000))
    end)
    assert(
        not backref_ok and tostring(backref_reason):find("内存上限", 1, true),
        tostring(backref_reason)
    )
    local grown = hwm() - before
    assert(grown < 96 * 1024, "gsub 峰值超出预算: " .. tostring(grown) .. " KiB")
end

-- 病态模式在进入原生匹配器前被拒绝，不会在 C 回溯里长时间冻结事件循环。
do
    local clock = require("clock")
    local started = clock.monotonic()
    local ok, reason = pcall(sandbox.limited, function()
        return string.find(string.rep("a", 30) .. "b", string.rep("a*", 10) .. "c")
    end)
    assert(not ok and tostring(reason):find("无界重复", 1, true), tostring(reason))
    assert(clock.monotonic() - started < 1, "病态模式应立即拒绝")
    assert(sandbox.limited(function()
        return string.find("abc123", "%d+")
    end) == 4)
    assert(sandbox.limited(function()
        return string.match("key=value", "^([%w_]+)=(.*)$")
    end) == "key")
    assert(not pcall(sandbox.limited, function()
        return string.find("x", string.rep("x", 300))
    end))
end

-- 显式指令预算：默认仍是 20 万条，管理范围的批量动作可申请更大的有界预算。
do
    local function spin(count)
        local total = 0
        for i = 1, count do
            total = total + i
        end
        return total
    end
    assert(sandbox.default_instructions == 200000)
    assert(
        limited_error(function()
            return spin(200000)
        end):find("指令上限", 1, true),
        "默认预算应拒绝 20 万次循环"
    )
    assert(sandbox.limited_with(1000000, spin, 200000) == 20000100000)
    local ok, reason = pcall(sandbox.limited_with, 100000, spin, 200000)
    assert(not ok and tostring(reason):find("指令上限", 1, true), "显式预算也必须生效")
    -- 超限后恢复默认钩子与预算
    assert(sandbox.limited(function()
        return spin(1000)
    end) == 500500)
    assert(
        limited_error(function()
            return spin(200000)
        end):find("指令上限", 1, true),
        "恢复后默认预算仍然生效"
    )
end

-- 超限后钩子和预算恢复，正常分配仍可完成。
do
    local text = sandbox.limited(function()
        local parts = {}
        for i = 1, 500 do
            parts[i] = string.rep("a", 1024) .. i
        end
        return table.concat(parts, ",")
    end)
    assert(#text > 500 * 1024, "正常分配应成功")
    assert(#sandbox.limited(function()
        return string.rep("b", 1024)
    end) == 1024)
end

-- 沙箱外不保留全局猴补：标准库与字符串元表在受限调用前、正常返回后、异常中止后均保持原生实现。
do
    local native_rep = string.rep
    local native_concat = table.concat
    local native_mt_index = getmetatable("").__index
    assert(native_mt_index == string, "受限调用外字符串元表应为原生 string")
    sandbox.limited(function()
        assert(string.rep ~= native_rep, "受限调用内应启用受控 rep")
        assert(table.concat ~= native_concat, "受限调用内应启用受控 concat")
        assert(
            getmetatable("").__index ~= native_mt_index,
            "受限调用内字符串元表应隔离"
        )
        return ("x"):rep(4)
    end)
    assert(string.rep == native_rep and table.concat == native_concat)
    assert(getmetatable("").__index == native_mt_index)
    local ok = pcall(sandbox.limited, function()
        return string.rep("a", 64 * 1024 * 1024)
    end)
    assert(not ok)
    assert(string.rep == native_rep and table.concat == native_concat)
    assert(getmetatable("").__index == native_mt_index)
end
