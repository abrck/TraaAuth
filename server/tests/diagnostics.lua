local fio = require("fio")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
require("storage.apps_store").initialize()
local projects = require("engine.workspace")
projects.initialize()
local apps = require("admin.apps_service")
local json = require("json")
local clock = require("clock")

local a = assert(apps.create("Diagnostics A", {
    description = "",
    verify_interval = 1,
    session_timeout = 5,
}))
local b = assert(apps.create("Diagnostics B"))
local root = "/resources/" .. a.id .. "/"

local function items(app)
    return assert(apps.diagnostics(app.id, {}, app.revision)).items
end
local function read(path)
    return assert(projects.read_file(a.id, root .. path)).text
end
local function stamp(path)
    return assert(projects.snapshot(a.id, { index_only = true })).stamps[root .. path]
end
local function save(path, expected, source)
    local result = assert(projects.save_file(a.id, root .. path, source, expected))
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
local r_stale, st_stale = apps.diagnostics(a.id, {}, a.revision - 1)
assert(not r_stale and st_stale == 409)
fails("diagnostics_list", {}, 404)
fails("login", {}, 403, "请输入卡密")
fails("login", "invalid", 400)
local auth = "backend/auth.lua"
local original = read(auth)
local syn_res, syn_code, syntax = projects.save_file(a.id, root .. auth, "return (", original)
assert(not syn_res and syn_code == 422 and syntax:find(auth, 1, true))
local broken, edits = original:gsub(
    "    local reply = sessions%.start%(ctx, id, bound_device, card%.expires, owner%)",
    [[    local member = {}
    local next_points = member.points + 1
    local reply = sessions.start(ctx, id, bound_device, card.expires, owner)]]
)
assert(edits == 1)
local _, lines = broken:sub(1, assert(broken:find("local next_points", 1, true))):gsub("\n", "")
local card =
    assert(apps.invoke(a.id, "issue", { card_type_id = "permanent" }, { revision = a.revision }))
local input = { key = card.key, device = "diagnostics-fixture" }
local app_kv = require("storage.app_kv")
local records, _, prev_kv = app_kv.acquire(a.id, clock.time())
app_kv.release(prev_kv)
local key = "license:" .. require("digest").sha256_hex(card.key)
save(auth, original, broken)
local version = assert(stamp(auth))
assert(#items(a) == 0)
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
local first_push = assert(apps.push(a.id, session, {}))
if first_push.wait then
    require("fiber").sleep(first_push.wait + 0.05)
    first_push = assert(apps.push(a.id, session, {}))
end
assert(records.get(key).activated and first_push.type == "verify")
assert(apps.public(a.id, "logout", {}, {}, session).logged_out and #items(a) == 1)
print("One verified login frame, writes rolled back, original card recovered, B empty")

local config = "config.lua"
local previous = read(config)
local blocked = previous:gsub(
    "local action = ctx.action",
    [[local action = ctx.action
    if action == 'diagnostics_list' then
        if ctx.input.denied then ctx.reject(403, '禁止读取诊断') end
        error('policy-probe')
    end]]
)
save(config, previous, blocked)
local d1, c1, r1 = apps.diagnostics(a.id, { denied = true }, a.revision)
assert(not d1 and c1 == 403 and r1 == "禁止读取诊断")
local d2, c2, r2 = apps.diagnostics(a.id, {}, a.revision)
assert(not d2 and c2 == 422 and r2 == "无法检查运行诊断权限")
save(config, blocked, previous)
assert(#items(a) == 1)
print("Scope, revision, policy rejection and policy exception leave history unchanged")

local function module(dir)
    local folder = assert(projects.create_entry(a.id, root .. dir, "rules", true))
    assert(projects.create_entry(a.id, folder.path, "points.lua", false))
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
local inv_res, inv_code = apps.invoke(a.id, "manual", {}, { revision = a.revision })
assert(not inv_res and inv_code == 422)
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
local sandbox = require("engine.sandbox")
sandbox.set_strict(true)
local running = jit.status()
local function hook() end
debug.sethook(hook, "", 1000000)
fails("loop", {})
local restored, _, count = debug.gethook()
debug.sethook()
assert(restored == hook and count == 1000000 and jit.status() == running)
sandbox.set_strict(false)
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
local events = require("storage.audit")
local batch = events.read({})
assert(not json.encode(batch):find("frame-probe", 1, true))
local last = batch.items[#batch.items].serial
assert(json.encode(events.read({ started = batch.started, after = last }).items) == "[]")
assert(#events.read({ started = 0, after = last }).items == #batch.items)
local _, false_status = events.read({ after = false })
assert(false_status == 400)
local _, null_status = events.read({ after = box.NULL })
assert(null_status == 400)
print(
    "Repeated errors merged, other actions retained, versions split, 50 groups and process cursor verified"
)
assert(apps.clear_diagnostics(a.id).cleared == true and #items(a) == 0)
fails("manual", {})
assert(items(a)[1].serial == 1)
projects.unload(a.id)
projects.load(a.id)
assert(#items(a) == 0)
fails("manual", {})
assert(items(a)[1].serial == 1)
assert(apps.delete(a.id, a.revision))
local del_res, del_code = apps.diagnostics(a.id)
assert(not del_res and del_code == 404)
assert(#items(b) == 0)
assert(apps.delete(b.id, b.revision))
print("Clear, unload reset and deletion isolation verified")
os.exit(0)
