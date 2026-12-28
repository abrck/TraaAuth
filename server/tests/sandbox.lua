-- 受控执行的内存与指令上限；正常业务调用不受影响。
local sandbox = require("core.sandbox")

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
