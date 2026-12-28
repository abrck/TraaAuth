-- 核心范围限额：public 输入 16 KiB、管理 invoke 输入 256 KiB，管理动作有更大的有界指令预算。
local fio = require("fio")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
require("core.store").initialize()
local workspace = require("core.workspace")
workspace.initialize()
local apps = require("apps")
local json = require("json")

local app = assert(apps.handle({ op = "create", name = "Limits" }))
local root = "/resources/" .. app.id .. "/"
local main = root .. "backend/main.lua"
local source = assert(apps.handle({ op = "read_resource", path = main }, app.id)).text
local function replace_once(text, needle, insert)
    local at = assert(text:find(needle, 1, true), needle)
    return text:sub(1, at - 1) .. insert .. text:sub(at)
end
local spin = [[
        local n = tonumber(ctx.input.n)
        local total = 0
        for i = 1, n do
            total = total + i
        end
        return { total = total }
]]
local updated = replace_once(source, "    manage.client_result = function(ctx)\n", [[
    manage.spin = function(ctx)
]] .. spin .. [[
    end
]])
updated = replace_once(updated, "        login = auth.login,\n", [[
        spin = function(ctx)
]] .. spin .. [[
        end,
]])
local saved, saved_status, saved_reason =
    apps.handle({ op = "save_source", path = main, expected = source, source = updated }, app.id)
assert(saved and saved.app, tostring(saved_status) .. " " .. tostring(saved_reason))
assert(saved.app.revision == app.revision + 1)
app = saved.app

local function manage(action, input)
    return apps.handle({
        op = "invoke",
        id = app.id,
        revision = app.revision,
        action = action,
        input = input,
    }, app.id)
end
local function public(action, input)
    return apps.public(app.id, action, input, {})
end
local function input_of(size, fields)
    local result = { pad = "" }
    for key, value in pairs(fields or {}) do
        result[key] = value
    end
    local result_base = #json.encode(result)
    result.pad = string.rep("x", size - result_base)
    assert(#json.encode(result) == size)
    return result
end

-- public：恰好 16 KiB 进入业务，多 1 字节在核心拒绝。
local exact = input_of(16 * 1024)
local _, public_status, public_reason = public("logout", exact)
assert(
    public_status == 401 and public_reason == "请重新登录",
    tostring(public_status) .. " " .. tostring(public_reason)
)
local _, over_status, over_reason = public("logout", input_of(16 * 1024 + 1))
assert(over_status == 400 and over_reason:find("16 KiB", 1, true), tostring(over_reason))
-- 管理动作仍可超过 public 的 16 KiB，并恰好接受到 256 KiB。
local fine = assert(manage("activity", input_of(16 * 1024 + 1, { mode = "audit" })))
assert(type(fine.items) == "table")
local limit = assert(manage("activity", input_of(256 * 1024, { mode = "audit" })))
assert(type(limit.items) == "table")
local _, manage_status, manage_reason =
    manage("activity", input_of(256 * 1024 + 1, { mode = "audit" }))
assert(manage_status == 400 and manage_reason:find("256 KiB", 1, true), tostring(manage_reason))

-- JSON 数组不是对象参数：public 与管理动作都拒绝。
local _, array_status, array_reason = public("logout", { "a", "b" })
assert(
    array_status == 400 and array_reason:find("JSON 对象参数", 1, true),
    tostring(array_status) .. " " .. tostring(array_reason)
)
local _, manage_array, manage_array_reason = manage("activity", { "a", "b" })
assert(
    manage_array == 400 and manage_array_reason:find("JSON 对象参数", 1, true),
    tostring(manage_array) .. " " .. tostring(manage_array_reason)
)
-- 指令预算：同一段循环在 public 用默认 20 万条拒绝，在管理动作可用更大预算完成。
local sum = function(n)
    return (n * (n + 1)) / 2
end
local ok_public = public("spin", { n = 50000 })
assert(ok_public and ok_public.total == sum(50000))
local small, small_status, small_reason = public("spin", { n = 200000 })
assert(not small and small_status == 500 and small_reason == "软件处理失败")
local big = assert(manage("spin", { n = 200000 }))
assert(big.total == sum(200000))
local over, over_code, over_limit = manage("spin", { n = 4000000 })
assert(not over and over_code == 422 and tostring(over_limit):find("指令上限", 1, true))
-- 超限回滚并恢复钩子：同一软件后续调用仍正常。
assert(public("spin", { n = 10 }) and public("spin", { n = 10 }).total == 55)
assert(apps.handle({ op = "delete", id = app.id, revision = app.revision }, app.id))
print("Public 16 KiB / manage 256 KiB input limits and 200k / 6M instruction budgets verified")
os.exit(0)
