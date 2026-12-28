local fio = require("fio")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
local app_store = require("core.store")
do
    local incompatible = box.schema.space.create("applications", {
        format = {
            { name = "id", type = "string" },
            { name = "name", type = "string" },
            { name = "enabled", type = "boolean" },
            { name = "revision", type = "unsigned" },
            { name = "source", type = "string" },
            { name = "settings", type = "map" },
        },
    })
    incompatible:create_index("primary", { parts = { "id" } })
    incompatible:insert({ "sample", "Test", true, 1, "", { verify_interval = 10 } })
    local lsn = box.info.lsn
    local ok, reason = pcall(app_store.initialize)
    assert(not ok and tostring(reason):find("不支持此 applications 格式", 1, true))
    assert(box.info.lsn == lsn and incompatible:get("sample").settings.verify_interval == 10)
    assert(#incompatible:format() == 6 and not box.space.application_data)
    incompatible:drop()
    print("Six-field applications rejected without schema or row changes")
end
do
    -- 数据空间沿用旧库或异构备份时在启动阶段明确拒绝，而不是运行期抛错。
    local bad = box.schema.space.create("application_data", {
        format = {
            { name = "app_id", type = "string" },
            { name = "key", type = "string" },
            { name = "value", type = "map" },
        },
    })
    bad:create_index("primary", { parts = { "app_id", "key" } })
    local ok, reason = pcall(app_store.initialize)
    assert(not ok and tostring(reason):find("不支持此 application_data 格式", 1, true))
    assert(not box.space.application_live, "校验失败不应继续创建其他数据空间")
    bad:drop()
    local live = box.schema.space.create("application_live", {
        format = {
            { name = "app_id", type = "string" },
            { name = "key", type = "string" },
            { name = "value", type = "string" },
            { name = "deadline", type = "number" },
        },
    })
    live:create_index("primary", { parts = { "app_id", "key" } })
    local live_ok, live_reason = pcall(app_store.initialize)
    assert(
        not live_ok and tostring(live_reason):find("不支持此 application_live 格式", 1, true),
        tostring(live_reason)
    )
    assert(not box.space.application_data, "校验失败不应创建 application_data")
    live:drop()
    print("Incompatible data spaces rejected at startup without creating siblings")
end
app_store.initialize()
assert(#box.space.applications:format() == 5)
require("core.workspace").initialize()
local apps = require("apps")
local json = require("json")

local function request(app, op, input, action)
    return { id = app.id, revision = app.revision, op = op, input = input or {}, action = action }
end

local function call(app, op, input, action)
    local result, code, reason = apps.handle(request(app, op, input, action), app.id)
    assert(result, op .. " " .. tostring(code) .. " " .. tostring(reason))
    return result
end

local function denied(status, req, scope)
    local result, code, reason = apps.handle(req, scope)
    assert(
        not result and code == status,
        req.op .. " " .. tostring(code) .. " " .. tostring(reason)
    )
    return reason
end

local sample = [[
manage.write_points = function(ctx)
    local points = assert(tonumber(ctx.input.points))
    ctx.data.set('points:member-001', { points = points, label = '测试会员' })
    return { saved = true }
end
manage.read_points = function(ctx)
    local member = ctx.data.get('points:member-001')
    return { points = member.points, label = member.label }
end
manage.seed = function(ctx)
    ctx.data.set('plain', false)
    ctx.data.set('big', string.rep('x', 65534))
    for i = 1, 21 do ctx.data.set('z/' .. i, i) end
    ctx.live.set('transient', 1, 60)
    return {}
end
manage.read_plain = function(ctx) return { value = ctx.data.get('plain') } end
manage.remove_points = function(ctx) ctx.data.delete('points:member-001') return {} end
manage.empty_page = function(ctx) return { rows = ctx.data.page('') } end
]]

local function create(name, points)
    -- 套件只在结尾等一次 verify 帧，短间隔避免按默认 10 秒间隔空等。
    local app = assert(apps.handle({
        op = "create",
        name = name,
        settings = { description = "", free_mode = false, verify_interval = 1 },
    }))
    local path = "/resources/" .. app.id .. "/backend/main.lua"
    local source = assert(apps.handle({ op = "read_resource", path = path }, app.id)).text
    local updated = source:gsub("manage%.devices =", function()
        return sample .. "manage.devices ="
    end)
    app = assert(apps.handle({
        op = "save_source",
        path = path,
        expected = source,
        source = updated,
    }, app.id)).app
    assert(call(app, "invoke", { points = points }, "write_points").saved)
    return app
end

local a, b = create("Data A", 100), create("Data B", 900)
local key = "points:member-001"
local function check_points(want)
    local first = call(a, "invoke", {}, "read_points")
    local second = call(b, "invoke", {}, "read_points")
    assert(first.points == want and second.points == 900)
    assert(first.label == "测试会员" and second.label == first.label)
    print("Lua points", first.points, second.points, first.label)
end
check_points(100)
call(a, "invoke", {}, "seed")
local card = call(a, "invoke", {}, "issue")
local session =
    assert(apps.public(a.id, "login", { key = card.key, device = "data-test" }, {})).session

local function browse(prefix, total)
    local seen, count, cursor = {}, 0, nil
    repeat
        local page = call(a, "data_list", { prefix = prefix, after = cursor })
        assert(#page.rows == math.min(20, total - count))
        for _, row in ipairs(page.rows) do
            assert(
                not seen[row.key] and row.source == nil and row.value == nil and #row.preview < 1024
            )
            seen[row.key], count = row.type, count + 1
        end
        cursor = page.after
        if cursor then
            assert(cursor == page.rows[20].key)
        end
    until not cursor
    assert(count == total)
    return seen
end
local all, filtered = browse(nil, 24), browse("z/", 21)
assert(all.plain == "boolean" and all.big == "string" and all[key] == "object")
for i = 1, 21 do
    assert(all["z/" .. i] == "number" and filtered["z/" .. i] == "number")
end
assert(browse("", 24)[key] and #call(b, "data_list").rows == 1)
browse("absent", 0)
denied(422, request(a, "invoke", {}, "empty_page"), a.id)
-- 游标必须来自同一前缀，前缀必须是 256 字节以内的 UTF-8 文本。
denied(400, request(a, "data_list", { prefix = "z/", after = "a/1" }), a.id)
for _, prefix in ipairs({ string.char(255), string.rep("a", 257) }) do
    denied(400, request(a, "data_list", { prefix = prefix }), a.id)
end
print("24 records, 21 filtered, no duplicates or omissions")

local function read(k)
    return call(a, "data_read", { key = k }).source
end
local function save(k, expected, source)
    local result = call(a, "data_save", { key = k, expected = expected, source = source })
    assert(result.key == k and result.source == read(k))
    return result.source
end
local function insert(k, source)
    local result = call(a, "data_create", { key = k, source = source })
    assert(result.key == k and result.source == source and read(k) == source)
end
local function remove(k, expected)
    local result = call(a, "data_delete", { key = k, expected = expected })
    assert(result.key == k and result.deleted == true)
    denied(404, request(a, "data_read", { key = k }), a.id)
end

local first = call(a, "data_list", { prefix = "z/" })
local last_page = { prefix = "z/", after = first.after }
local last = call(a, "data_list", last_page).rows[1].key
remove(last, read(last))
assert(#call(a, "data_list", last_page).rows == 0)
assert(not browse("z/", 20)[last] and browse("", 23)[key])

local original = read(key)
local draft = { key = key, expected = original, source = (original:gsub("100", "125")) }
call(a, "invoke", { points = 120 }, "write_points")
denied(409, request(a, "data_save", draft), a.id)
check_points(120)
call(a, "invoke", { points = 100 }, "write_points")
save(key, read(key), draft.source)
check_points(125)

assert(read("plain") == "false")
for _, text in ipairs({
    "0",
    '""',
    '"中文"',
    "true",
    "false",
    '[0,false,"",{"a":1}]',
    '{"a":[0,false,""]}',
}) do
    assert(save("plain", read("plain"), text) == text)
    local value = call(a, "invoke", {}, "read_plain").value
    if text:sub(1, 1) == "[" then
        assert(value[1] == 0 and value[2] == false and value[3] == "" and value[4].a == 1)
    elseif text:sub(1, 1) == "{" then
        assert(value.a[1] == 0 and value.a[2] == false and value.a[3] == "")
    else
        assert(value == json.decode(text))
    end
end
local big = read("big")
assert(#big == 65536)
local changed = '"y' .. big:sub(3)
assert(save("big", big, changed) == changed)
for _, source in ipairs({
    "{",
    "null",
    "01",
    "9007199254740992",
    '{"a":1,"a":2}',
    '"y' .. changed:sub(2),
}) do
    denied(400, request(a, "data_create", { key = "invalid", source = source }), a.id)
    denied(400, request(a, "data_save", { key = "big", expected = changed, source = source }), a.id)
    assert(read("big") == changed)
end
print("JSON types, full 64 KiB read/write, invalid input and size limit verified")

local long = string.rep("键", 85) .. " "
assert(#long == 256)
insert(long, big)
denied(409, request(a, "data_delete", { key = long, expected = big:sub(1, 120) }), a.id)
remove(long, big)
for _, bad in ipairs({ "", long .. "a", string.char(255) }) do
    denied(400, request(a, "data_create", { key = bad, source = "1" }), a.id)
    denied(400, request(a, "data_delete", { key = bad, expected = "1" }), a.id)
end
denied(400, request(a, "data_create", { key = "invalid" }), a.id)
denied(400, request(a, "data_delete", { key = key }), a.id)
denied(400, request(a, "data_save", { key = key, source = "1" }), a.id)
for _, value in ipairs({ "false", "0", '""', '{"a": [0,false,{"b":"中文"}]}' }) do
    insert(" 会员 ", value)
    denied(409, request(a, "data_create", { key = " 会员 ", source = "777" }), a.id)
    assert(read(" 会员 ") == value)
    remove(" 会员 ", value)
end
print("Create-only keys, 256-byte key, 65536-byte source and deletion on last page verified")

for _, protected in ipairs({ "license:" .. card.id, "audit:1", "audit_serial" }) do
    browse(protected, 0)
    denied(403, request(a, "data_read", { key = protected }), a.id)
    denied(403, request(a, "data_create", { key = protected, source = "1" }), a.id)
    denied(403, request(a, "data_delete", { key = protected, expected = "1" }), a.id)
    denied(403, request(a, "data_save", { key = protected, expected = "1", source = "2" }), a.id)
end
denied(404, request(a, "data_read", { key = "transient" }), a.id)
assert(apps.next_event(a.id, session, {}).type == "verify")
assert(apps.public(a.id, "logout", {}, {}, session).logged_out)

local operations = {
    data_list = {},
    data_read = { key = key },
    data_save = draft,
    data_create = { key = "new", source = "1" },
    data_delete = { key = key, expected = read(key) },
}
for op, input in pairs(operations) do
    local req = request(a, op, input)
    denied(403, req, b.id)
    denied(403, req, nil)
    req.revision = a.revision - 1
    denied(409, req, a.id)
    local result, status = apps.public(a.id, op, input, {})
    assert(not result and status == 404)
end

local policy = "/resources/" .. a.id .. "/config/policy.lua"
local old = assert(apps.handle({ op = "read_resource", path = policy }, a.id)).text
local blocked = old:gsub(
    "local action = ctx.action",
    [[local action = ctx.action
    if action:sub(1, 5) == 'data_' then ctx.reject(403, '策略拒绝 ' .. action) end]]
)
assert(apps.handle({ op = "save_source", path = policy, expected = old, source = blocked }, a.id))
for op, input in pairs(operations) do
    assert(denied(403, request(a, op, input), a.id) == "策略拒绝 " .. op)
end
local no_delete = blocked:gsub("action:sub%(1, 5%) == 'data_'", "action == 'data_delete'")
assert(
    apps.handle({ op = "save_source", path = policy, expected = blocked, source = no_delete }, a.id)
)
insert("new", "1")
denied(403, request(a, "data_delete", { key = "new", expected = "1" }), a.id)
local no_create = no_delete:gsub("data_delete", "data_create")
assert(
    apps.handle(
        { op = "save_source", path = policy, expected = no_delete, source = no_create },
        a.id
    )
)
remove("new", "1")
denied(403, request(a, "data_create", operations.data_create), a.id)
assert(apps.handle({ op = "save_source", path = policy, expected = no_create, source = old }, a.id))
check_points(125)
draft.expected = read(key)
call(a, "invoke", {}, "remove_points")
denied(409, request(a, "data_save", draft), a.id)
denied(404, request(a, "data_read", { key = key }), a.id)
local stale = { key = key, expected = draft.expected }
local missing = denied(409, request(a, "data_delete", stale), a.id)
insert(key, draft.expected .. " ")
local updated = denied(409, request(a, "data_delete", stale), a.id)
assert(missing ~= updated and read(key) == draft.expected .. " ")
check_points(125)
local latest = save(key, read(key), (draft.expected:gsub("125", "130")))
denied(409, request(a, "data_delete", stale), a.id)
check_points(130)
remove(key, latest)
denied(409, request(a, "data_save", { key = key, expected = latest, source = draft.source }), a.id)
denied(404, request(a, "data_read", { key = key }), a.id)
assert(call(b, "invoke", {}, "read_points").points == 900)
print("Separate permissions, exact JSON text, stale deletion and stale save verified")
-- 同一前缀跨页，有过期记录、相邻前缀及另一款软件的同名记录。
do
    local data = require("core.data")
    local now = require("clock").time()
    local records, live = data.open(a.id, now)
    local _, other = data.open(b.id, now)
    for i = 1, 20 do
        local batch_key = ("批:%02d"):format(i)
        live.set(batch_key, i, 60)
        records.set(batch_key, i)
    end
    live.set("批:20a", 21, 60)
    records.set("批:20a", 21)
    live.set("批:00", 0, 1)
    live.set("批;00", 0, 60)
    other.set("批:10", 0, 60)
    local _, current = data.open(a.id, now + 1)
    for _, store in ipairs({ records, current }) do
        local rows, after = store.page("批:")
        assert(#rows == 20 and rows[1].value == 1 and after == "批:20")
        local rest, stop = store.page("批:", after)
        assert(#rest == 1 and rest[1].key == "批:20a" and not stop)
    end
    local keys = { "批:10", "批:00", "批:10", "批:20a", "批:缺失" }
    local batch = current.get_many(keys)
    assert(
        batch["批:10"] == 10
            and batch["批:20a"] == 21
            and not batch["批:00"]
            and not batch["批:缺失"]
    )
    assert(other.get_many(keys)["批:10"] == 0 and not other.get_many(keys)["批:20a"])
    assert(records.get_many(keys)["批:10"] == 10 and not next(records.get_many({})))
    -- 空结果仍按映射对象编码，与有结果时的 JSON 形态一致。
    assert(json.encode(records.get_many({})) == "{}")
    assert(json.encode(current.get_many({ "批:缺失" })) == "{}")
    assert(json.encode(current.counts("批:9", "批:9")) == "{}")
    assert(not pcall(current.get_many, { "批:10", "" }))
    local many = {}
    for i = 1, 21 do
        many[i] = "批:10"
    end
    assert(not pcall(current.get_many, many))
    local groups = current.counts("批:0", "批:2")
    assert(groups["批:0"] == 9 and groups["批:1"] == 10 and groups["批:2"] == 2)
    assert(current.count("批:") == 21)
    assert(not pcall(box.atomic, function()
        current.delete_prefix("批:")
        error("undo")
    end))
    assert(current.count("批:") == 21)
    current.delete_prefix("批:")
    assert(current.count("批:") == 0 and current.get("批;00") == 0 and other.count("批:") == 1)
    print("Scoped prefix reads, deadline boundary, cursor and delete rollback OK")
end
call(a, "delete")
assert(call(b, "invoke", {}, "read_points").points == 900)
call(b, "delete")
-- NaN/Inf 与非 UTF-8 键/值在业务存储与返回边界被拒绝，不会生成非法 JSON。
do
    local app = assert(apps.handle({ op = "create", name = "Finite data" }))
    local data = require("core.data")
    local records, live = data.open(app.id, require("clock").time())
    assert(not pcall(records.set, "nanv", 0 / 0))
    assert(not pcall(records.set, "infv", 1 / 0))
    assert(not pcall(records.set, "ninf", -1 / 0))
    assert(not pcall(live.set, "nanlive", 0 / 0, 60))
    assert(records.get("nanv") == nil and records.get("infv") == nil and live.get("nanlive") == nil)
    assert(not pcall(records.set, string.char(255), 1))
    assert(not pcall(records.set, "badvalue", string.char(255)))
    assert(not pcall(records.get, string.char(255)))
    assert(not pcall(live.set, string.char(254), 1, 60))
    records.set("ok", { 1, "x" })
    assert(records.get("ok")[1] == 1)
    local main = "/resources/" .. app.id .. "/backend/main.lua"
    local source = assert(apps.handle({ op = "read_resource", path = main }, app.id)).text
    local nan_source = source:gsub(
        "    public = {",
        "    public = {\n        nanval = function() return { v = 0 / 0 } end,\n"
            .. "        infval = function() return { v = 1 / 0 } end,"
    )
    assert(nan_source ~= source)
    app = assert(apps.handle({
        op = "save_source",
        path = main,
        expected = source,
        source = nan_source,
    }, app.id)).app
    local r1, s1 = apps.public(app.id, "nanval", {}, {})
    assert(not r1 and s1 == 500)
    local r2, s2 = apps.public(app.id, "infval", {}, {})
    assert(not r2 and s2 == 500)
    local _, s3, r3 = apps.public(app.id, "logout", { v = 1 / 0 }, {})
    assert(s3 == 400 and tostring(r3):find("有效的 JSON 参数", 1, true), tostring(r3))
    local _, s4, r4 = apps.handle({
        op = "invoke",
        id = app.id,
        revision = app.revision,
        action = "activity",
        input = { v = 0 / 0 },
    }, app.id)
    assert(s4 == 400 and tostring(r4):find("有效的 JSON 参数", 1, true), tostring(r4))
    require("core.store").delete(app.id)
    print("NaN/Inf and non-UTF-8 data rejected at storage and response boundaries")
end
-- 大记录量删除走存储引擎批量清理，不能在 fiber slice 或逐条 Lua 循环上失败。
do
    local app = assert(apps.handle({ op = "create", name = "Bulk clear" }))
    local space = box.space.application_data
    for i = 1, 150000 do
        space:insert({ app.id, string.format("bulk:%06d", i), "[1]" })
    end
    assert(space:count({ app.id }) == 150000)
    local started = require("clock").monotonic()
    local result, code, reason =
        apps.handle({ op = "delete", id = app.id, revision = app.revision }, app.id)
    assert(result, tostring(code) .. " " .. tostring(reason))
    assert(space:count({ app.id }) == 0, "批量清理后不应残留记录")
    assert(require("clock").monotonic() - started < 4, "批量清理超出管理预算")
    print("150000 records cleared through the storage engine without slice failure")
end
do
    local channel = require("core.channel")
    local bad = box.schema.space.create("service_identity", {
        format = {
            { name = "name", type = "string" },
            { name = "secret", type = "number" },
        },
    })
    bad:create_index("primary", { parts = { "name" } })
    bad:insert({ "ed25519", 123 })
    local ok, reason = pcall(channel.initialize)
    assert(
        not ok and tostring(reason):find("不支持此 service_identity 格式", 1, true),
        tostring(reason)
    )
    bad:drop()
    channel.initialize()
    local saved = box.space.service_identity:format()
    assert(#saved == 2 and saved[1].name == "kind" and saved[2].name == "secret")
    local row = box.space.service_identity:get("ed25519")
    assert(row and #row[2] == 32 and channel.pin and #channel.pin > 0)
    channel.initialize()
    assert(
        box.space.service_identity:get("ed25519")[2] == row[2],
        "重启应复用同一签名身份"
    )
    -- 旧版没有显式格式、行字段类型不符时同样在启动阶段拒绝。
    box.space.service_identity:drop()
    local legacy = box.schema.space.create("service_identity")
    legacy:create_index("primary", { parts = { 1, "string" } })
    legacy:insert({ "ed25519", 123 })
    local bad_ok, bad_reason = pcall(channel.initialize)
    assert(
        not bad_ok and tostring(bad_reason):find("不支持此 service_identity 格式", 1, true),
        tostring(bad_reason)
    )
    legacy:drop()
    print("Incompatible service_identity rejected; fresh identity persisted and reused")
end

print(
    "Protected records, live session, scoped policy, public actions and deletion isolation verified"
)
os.exit(0)
