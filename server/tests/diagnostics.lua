local fio = require("fio")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
require("core.store").initialize()
local workspace = require("core.workspace")
workspace.initialize()
local apps = require("apps")
local json = require("json")
local clock = require("clock")

local a = assert(apps.handle({
    op = "create",
    name = "Diagnostics A",
    -- 本套件只等一次 verify 帧，短间隔避免按默认间隔空等 5–10 秒。
    settings = {
        description = "",
        free_mode = false,
        verify_interval = 1,
        session_timeout = 5,
    },
}))
local b = assert(apps.handle({ op = "create", name = "Diagnostics B" }))
local root = "/resources/" .. a.id .. "/"
local function request(app, op, args)
    args = args or {}
    args.op, args.id, args.revision = op, app.id, app.revision
    return args
end
local function call(app, op, args)
    local result, status = apps.handle(request(app, op, args), app.id)
    assert(result, op .. " " .. tostring(status))
    return result
end
local function denied(code, req, scope)
    local result, status, reason = apps.handle(req, scope)
    assert(not result and status == code)
    return reason
end
local function items(app)
    return call(app, "diagnostics_list", { input = {} }).items
end
local function read(path)
    return call(a, "read_resource", { path = root .. path }).text
end
local function stamp(path)
    return call(a, "runtime_config", { index_only = true }).stamps[root .. path]
end
local function save(path, expected, source)
    local result =
        call(a, "save_source", { path = root .. path, expected = expected, source = source })
    if result.app then
        a = result.app
    end
end
local function fails(action, input, code, message)
    local result, status, reason = apps.public(a.id, action, input, {})
    assert(not result and status == (code or 500))
    if message or not code then
        assert(reason == (message or "软件处理失败"))
    end
end

assert(json.encode(items(a)) == "[]" and #items(b) == 0)
local query = request(a, "diagnostics_list", { input = {} })
denied(403, query, nil)
denied(403, query, b.id)
query.revision = a.revision - 1
denied(409, query, a.id)
fails("diagnostics_list", {}, 404)
fails("login", {}, 403, "请输入卡密")
fails("login", "invalid", 400)
local auth = "backend/auth.lua"
local original = read(auth)
local syntax = denied(
    422,
    request(a, "save_source", { path = root .. auth, expected = original, source = "return (" }),
    a.id
)
assert(syntax:find(auth, 1, true))
local broken, edits = original:gsub(
    -- 只命中卡密登录分支的返回行；free_mode 分支缩进更深，参数也不同。
    "    return sessions%.start%(ctx, id, device, card%.expires%)",
    [[    local member = {}
    local next_points = member.points + 1
    return sessions.start(ctx, id, device, card.expires)]]
)
assert(edits == 1)
local _, lines = broken:sub(1, assert(broken:find("local next_points", 1, true))):gsub("\n", "")
local card = call(a, "invoke", { action = "issue", input = { max_devices = 1 } })
local input = { key = card.key, device = "diagnostics-fixture" }
local records = require("core.data").open(a.id, clock.time())
local key = "license:" .. require("digest").sha256_hex(card.key)
save(auth, original, broken)
local version = assert(stamp(auth))
assert(call(a, "run", { input = "" }).output and #items(a) == 0)
local before = math.floor(clock.time())
fails("login", input)
local list = items(a)
assert(#list == 1 and #items(b) == 0)
local first = list[1]
assert(first.serial == 1 and first.time >= before and first.time <= clock.time())
assert(first.action == "login" and first.message == "空值参与了算术运算")
assert(first.path == auth and first.line == lines + 1 and first.stamp == version)
local saved = records.get(key)
assert(not saved.activated and not saved.first and not saved.devices)
local encoded = json.encode(list)
assert(not encoded:find(card.key, 1, true) and not encoded:find(input.device, 1, true))
save(auth, broken, original)
assert(stamp(auth) ~= version and items(a)[1].stamp == version)
local session = assert(apps.public(a.id, "login", input, {})).session
assert(records.get(key).activated and apps.next_event(a.id, session, {}).type == "verify")
assert(apps.public(a.id, "logout", {}, {}, session).logged_out and #items(a) == 1)
print("One verified login frame, writes rolled back, original card recovered, B empty")

local policy = "config/policy.lua"
local previous = read(policy)
local blocked = previous:gsub(
    "local action = ctx.action",
    [[local action = ctx.action
    if action == 'diagnostics_list' then
        if ctx.input.denied then ctx.reject(403, '禁止读取诊断') end
        error('policy-probe')
    end]]
)
save(policy, previous, blocked)
assert(
    denied(403, request(a, "diagnostics_list", { input = { denied = true } }), a.id)
        == "禁止读取诊断"
)
assert(denied(422, request(a, "diagnostics_list"), a.id) == "无法检查运行诊断权限")
save(policy, blocked, previous)
assert(#items(a) == 1)
print("Scope, revision, policy rejection and policy exception leave history unchanged")

local function module(dir)
    local folder = call(a, "create_source", { parent = root .. dir, name = "rules", folder = true })
    call(a, "create_source", { parent = folder.path, name = "points.lua", folder = false })
    save(
        dir .. "rules/points.lua",
        "",
        [[return function(ctx)
    error(ctx.input.note, 0)
end]]
    )
end
module("backend/")
local main = "backend/main.lua"
local source = [[return {
    public = {
        points = function(ctx) return require('backend.rules.points')(ctx) end,
        invalid = function() return false end,
        loop = function() while true do end end,
        manual = function() error('test') end,
    },
    run = function() return "test" end,
    manage = { manual = function() error('test') end },
}]]
local revision = a.revision
save(main, read(main), source)
assert(a.revision == revision + 1)
fails("invalid", {})
denied(422, request(a, "invoke", { action = "manual", input = {} }), a.id)
assert(#items(a) == 1)
local note = { note = "frame-probe/auth.lua:999: attempt to perform arithmetic on a nil value" }
fails("points", note)
assert(items(a)[1].path == "backend/rules/points.lua")
module("")
local explicit = source:gsub("backend%.rules%.points", "rules.points")
save(main, source, explicit)
source = explicit
fails("points", note)
local nested = items(a)[1]
assert(nested.serial == 3 and nested.path == "rules/points.lua" and nested.line == 2)
assert(nested.stamp == stamp(nested.path) and nested.message == "Lua 业务执行失败")
assert(not json.encode(items(a)):find("frame-probe", 1, true))
fails("manual", {})
local entry = items(a)[1]
assert(entry.serial == 4 and entry.path == main and entry.line == 6)
local running = jit.status()
local function hook() end
debug.sethook(hook, "", 1000000)
fails("loop", {})
local restored, _, count = debug.gethook()
debug.sethook()
assert(restored == hook and count == 1000000 and jit.status() == running)
jit.off()
fails("absent", {}, 404)
assert(not jit.status())
if running then
    jit.on()
end
assert(items(a) and jit.status() == running)
print("Nested lookup, main entry, custom error redaction and instruction hook verified")

for _ = items(a)[1].serial + 1, 51 do
    fails("points", note)
end
local latest = items(a)
assert(#items(b) == 0 and latest[1].serial == 51)
assert(latest[1].action == "points" and latest[1].first == nested.time and latest[1].count > 45)
assert(latest[#latest].action == "login" and latest[#latest].count == 1)
local old = latest[1]
save(main, source, source .. "\n-- new revision")
fails("points", note)
assert(items(a)[1].count == 1 and items(a)[2] == old and items(a)[1].revision ~= old.revision)
for n = 1, 51 do
    local changed = source .. "\n-- revision " .. n
    save(main, read(main), changed)
    fails("manual", {})
end
assert(#items(a) == 50 and items(a)[50].serial == 54)
local events = require("core.events")
local batch = events.read({})
assert(not json.encode(batch):find("frame-probe", 1, true))
local last = batch.items[#batch.items].serial
assert(json.encode(events.read({ started = batch.started, after = last }).items) == "[]")
assert(#events.read({ started = 0, after = last }).items == #batch.items)
-- 缺失 after 从头读取（上方 batch 已覆盖），false 与 null 与非法序号一样拒绝。
local _, false_status = events.read({ after = false })
assert(false_status == 400)
local _, null_status = events.read({ after = box.NULL })
assert(null_status == 400)
print(
    "Repeated errors merged, other actions retained, versions split, 50 groups and process cursor verified"
)
workspace.unload(a.id)
workspace.load(a.id)
assert(#items(a) == 0)
fails("manual", {})
assert(items(a)[1].serial == 1)
call(a, "delete")
denied(404, request(a, "diagnostics_list"), a.id)
assert(#items(b) == 0)
call(b, "delete")
print("Unload reset and deletion isolation verified")
os.exit(0)
