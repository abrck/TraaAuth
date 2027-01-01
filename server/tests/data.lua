local fio = require("fio")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
local app_store = require("storage.apps_store")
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
    local bad_idx = box.schema.space.create("application_index", {
        format = {
            { name = "app_id", type = "string" },
            { name = "index_name", type = "string" },
            { name = "index_key", type = "string" },
            { name = "doc_key", type = "string" },
        },
    })
    bad_idx:create_index("primary", { parts = { "app_id", "index_name", "index_key", "doc_key" } })
    local idx_ok, idx_reason = pcall(app_store.initialize)
    assert(
        not idx_ok and tostring(idx_reason):find("不支持此 application_index 格式", 1, true),
        tostring(idx_reason)
    )
    assert(not box.space.application_data and not box.space.application_live)
    bad_idx:drop()
    print("Incompatible data spaces rejected at startup without creating siblings")
end
app_store.initialize()
assert(#box.space.applications:format() == 5)
local projects = require("engine.workspace")
projects.initialize()
local apps = require("admin.apps_service")
local json = require("json")

local function call(app, op, input, action)
    if op == "invoke" then
        local result, code, reason =
            apps.invoke(app.id, action, input or {}, { revision = app.revision })
        assert(result, op .. " " .. tostring(code) .. " " .. tostring(reason))
        return result
    end
    error("unsupported " .. tostring(op))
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
manage.hmac_check = function(ctx)
    return { hex = ctx.hmac_sha256(ctx.input.key, ctx.input.message) }
end
manage.idx_put = function(ctx)
    ctx.data.index_put(ctx.input.name, ctx.input.key, ctx.input.doc)
    return { ok = true }
end
manage.idx_query = function(ctx)
    local items, after = ctx.data.index_query(ctx.input.name, ctx.input.prefix, ctx.input.after, ctx.input.exact)
    return { items = items, after = after }
end
manage.idx_clear = function(ctx)
    ctx.data.index_clear_doc(ctx.input.doc)
    return { ok = true }
end
]]

local function create(name, points)
    local app = assert(apps.create(name, { description = "", verify_interval = 1 }))
    local path = "/resources/" .. app.id .. "/backend/main.lua"
    local source = assert(projects.read_file(app.id, path)).text
    local updated = source:gsub("manage%.devices =", function()
        return sample .. "manage.devices ="
    end)
    app = assert(projects.save_file(app.id, path, updated, source)).app
    assert(call(app, "invoke", { points = points }, "write_points").saved)
    return app
end

local a, b = create("Data A", 100), create("Data B", 900)
local function check_points(want)
    local first = call(a, "invoke", {}, "read_points")
    local second = call(b, "invoke", {}, "read_points")
    assert(first.points == want and second.points == 900)
    assert(first.label == "测试会员" and second.label == first.label)
end
check_points(100)
call(a, "invoke", {}, "seed")
local card = call(a, "invoke", { card_type_id = "permanent" }, "issue")
assert(apps.public(a.id, "login", { key = card.key, device = "data-test" }, {}).session)
assert(call(a, "invoke", {}, "read_plain").value == false)
call(a, "invoke", { points = 120 }, "write_points")
check_points(120)
call(a, "invoke", {}, "remove_points")
local _, code_empty = apps.invoke(a.id, "empty_page", {}, { revision = a.revision })
assert(code_empty == 422)

do
    local data = require("storage.app_kv")
    local now = require("clock").time()
    local records, live, prev_a = data.acquire(a.id, now)
    for i = 1, 20 do
        local batch_key = ("批:%02d"):format(i)
        live.set(batch_key, i, 60)
        records.set(batch_key, i)
    end
    live.set("批:20a", 21, 60)
    records.set("批:20a", 21)
    live.set("批:00", 0, 1)
    live.set("批;00", 0, 60)
    data.release(prev_a)

    local _, other, prev_b = data.acquire(b.id, now)
    other.set("批:10", 0, 60)
    data.release(prev_b)

    local _, current, prev_cur = data.acquire(a.id, now + 1)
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
    data.release(prev_cur)
    print("Scoped prefix reads, deadline boundary, cursor and delete rollback OK")
end

do
    local hmac_res = call(a, "invoke", {
        key = "key",
        message = "The quick brown fox jumps over the lazy dog",
    }, "hmac_check")
    assert(
        hmac_res.hex == "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8",
        "hmac_sha256 mismatch: " .. tostring(hmac_res.hex)
    )

    local data = require("storage.app_kv")
    local now = require("clock").time()
    local rec_a, _, prev_ra = data.acquire(a.id, now)
    data.release(prev_ra)
    local rec_b, _, prev_rb = data.acquire(b.id, now)
    data.release(prev_rb)

    for _, bad_name in ipairs({ "", "bad:name", "bad space", string.rep("a", 65), "中文" }) do
        assert(not pcall(rec_a.index_put, bad_name, "k", "d"))
    end
    for _, bad_key in ipairs({ "", string.rep("k", 257), string.char(255) }) do
        assert(not pcall(rec_a.index_put, "by_status", bad_key, "d"))
        assert(not pcall(rec_a.index_put, "by_status", "k", bad_key))
    end
    assert(not pcall(rec_a.index_query, "by_status", "", nil, true))

    for i = 1, 25 do
        local doc = string.format("lic:%02d", i)
        rec_a.index_put("by_status", "active", doc)
        rec_a.index_put("by_tag", "tag:" .. string.format("%02d", i), doc)
    end
    rec_a.index_put("by_status", "active_vip", "lic:vip")
    rec_a.index_put("by_status", "banned", "lic:ban")
    rec_a.index_put("by_tag", "tag;other", "lic:other")
    rec_b.index_put("by_status", "active", "lic:01")
    rec_b.index_put("by_status", "active", "lic:b2")

    local p1 =
        call(a, "invoke", { name = "by_status", prefix = "active", exact = true }, "idx_query")
    assert(#p1.items == 20 and p1.items[1].doc_key == "lic:01" and p1.items[20].doc_key == "lic:20")
    assert(p1.after and p1.after.index_key == "active" and p1.after.doc_key == "lic:20")
    local p2 = call(
        a,
        "invoke",
        { name = "by_status", prefix = "active", after = p1.after, exact = true },
        "idx_query"
    )
    assert(
        #p2.items == 5
            and p2.items[1].doc_key == "lic:21"
            and p2.items[5].doc_key == "lic:25"
            and not p2.after
    )

    local pref1, pref_cur = rec_a.index_query("by_status", "active")
    assert(#pref1 == 20 and pref_cur)
    local pref2, pref_stop = rec_a.index_query("by_status", "active", pref_cur)
    assert(
        #pref2 == 6
            and pref2[6].index_key == "active_vip"
            and pref2[6].doc_key == "lic:vip"
            and not pref_stop
    )

    local t1, tc = rec_a.index_query("by_tag", "tag:")
    local t2, ts = rec_a.index_query("by_tag", "tag:", tc)
    assert(#t1 == 20 and #t2 == 5 and not ts)
    assert(
        not pcall(
            rec_a.index_query,
            "by_tag",
            "tag:",
            { index_key = "other:1", doc_key = "lic:01" }
        )
    )

    rec_a.index_delete("by_status", "active_vip", "lic:vip")
    local exact_vip = rec_a.index_query("by_status", "active_vip", nil, true)
    assert(#exact_vip == 0)

    assert(not pcall(box.atomic, function()
        rec_a.index_clear_doc("lic:01")
        error("rollback_idx")
    end))
    assert(rec_a.index_query("by_status", "active", nil, true)[1].doc_key == "lic:01")
    call(a, "invoke", { doc = "lic:01" }, "idx_clear")
    assert(rec_a.index_query("by_status", "active", nil, true)[1].doc_key == "lic:02")
    assert(#rec_a.index_query("by_tag", "tag:01", nil, true) == 0)
    assert(#rec_b.index_query("by_status", "active", nil, true) == 2)
    print("Secondary index CRUD, exact/prefix pagination, clear_doc, rollback and hmac_sha256 OK")
end

assert(apps.delete(a.id, a.revision))
assert(
    box.space.application_index:count({ a.id }) == 0,
    "删除软件应同步清理 application_index"
)
assert(
    box.space.application_index:count({ b.id }) == 2,
    "删除软件 A 不应影响软件 B 的二级索引"
)
assert(call(b, "invoke", {}, "read_points").points == 900)
assert(apps.delete(b.id, b.revision))
assert(box.space.application_index:count({ b.id }) == 0)

do
    local app = assert(apps.create("Finite data"))
    local data = require("storage.app_kv")
    local records, live, prev_f = data.acquire(app.id, require("clock").time())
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
    data.release(prev_f)
    local main = "/resources/" .. app.id .. "/backend/main.lua"
    local source = assert(projects.read_file(app.id, main)).text
    local nan_source = source:gsub(
        "    public = {",
        "    public = {\n        nanval = function() return { v = 0 / 0 } end,\n"
            .. "        infval = function() return { v = 1 / 0 } end,"
    )
    assert(nan_source ~= source)
    app = assert(projects.save_file(app.id, main, nan_source, source)).app
    local r1, s1 = apps.public(app.id, "nanval", {}, {})
    assert(not r1 and s1 == 500)
    local r2, s2 = apps.public(app.id, "infval", {}, {})
    assert(not r2 and s2 == 500)
    local _, s3, r3 = apps.public(app.id, "logout", { v = 1 / 0 }, {})
    assert(s3 == 400 and tostring(r3):find("有效的 JSON 参数", 1, true), tostring(r3))
    local _, s4, r4 = apps.invoke(app.id, "dashboard", { v = 0 / 0 }, { revision = app.revision })
    assert(s4 == 400 and tostring(r4):find("有效的 JSON 参数", 1, true), tostring(r4))
    require("storage.apps_store").delete(app.id)
    print("NaN/Inf and non-UTF-8 data rejected at storage and response boundaries")
end

do
    local app = assert(apps.create("Bulk clear"))
    local space = box.space.application_data
    for i = 1, 150000 do
        space:insert({ app.id, string.format("bulk:%06d", i), "[1]" })
    end
    assert(space:count({ app.id }) == 150000)
    local started = require("clock").monotonic()
    local result, code, reason = apps.delete(app.id, app.revision)
    assert(result, tostring(code) .. " " .. tostring(reason))
    assert(space:count({ app.id }) == 0, "批量清理后不应残留记录")
    assert(require("clock").monotonic() - started < 4, "批量清理超出管理预算")
    print("150000 records cleared through the storage engine without slice failure")
end

do
    local channel = require("realtime.gateway")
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

print("ctx.data, ctx.live, secondary index, isolation and deletion verified")
os.exit(0)
