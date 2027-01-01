local fio = require("fio")
local fiber = require("fiber")
local clock = require("clock")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
require("storage.apps_store").initialize()
require("engine.workspace").initialize()
local apps = require("admin.apps_service")

local function create(name)
    return assert(apps.create(name, {
        description = "",
        verify_interval = 1,
        session_timeout = 15,
    }))
end

local function invoke(app, action, input)
    return apps.invoke(app.id, action, input or {}, { revision = app.revision })
end

local client = { ip = "192.0.2.1" }
local function login(app, card, device)
    local result = assert(apps.public(app.id, "login", { key = card.key, device = device }, client))
    return result.session
end

local function sessions(app, expected)
    local rows = assert(invoke(app, "sessions", {})).items
    assert(#rows == expected)
    local by_id = {}
    for _, row in ipairs(rows) do
        assert(row.id and not by_id[row.id] and not row.slot and not row.digest and not row.session)
        by_id[row.id] = row
    end
    return by_id
end

-- 同一批 16 个会话的首次确认按展示 ID 错开：全部落在 [5,10] 且存在明显早于 10 秒的等待。
do
    local app = assert(apps.create("Stagger"))
    local ct16 =
        assert(invoke(app, "save_card_type", { name = "16设备卡", max_devices = 16 })).item
    local card = assert(invoke(app, "issue", { card_type_id = ct16.id }))
    local runtime = require("engine.runtime")
    local started, waits, lowest = {}, {}, math.huge
    for i = 1, 16 do
        started[i] = { session = login(app, card, "client-" .. i), at = clock.time() }
    end
    for i, item in ipairs(started) do
        local first = assert(runtime.invoke(app, "internal", "push", {}, client, item.session))
        assert(first.wait >= 5 - (clock.time() - item.at) and first.wait <= 10)
        waits[i], lowest = first, math.min(lowest, first.wait)
    end
    assert(lowest < 9)
    local again = assert(runtime.invoke(app, "internal", "push", {}, client, started[1].session))
    assert(again.wait <= waits[1].wait and waits[1].watch == again.watch)
    for _, item in ipairs(started) do
        assert(apps.public(app.id, "logout", {}, client, item.session))
    end
end

do
    local app = create("Devices")
    local single = assert(invoke(app, "issue", { card_type_id = "permanent" }))
    local ct3 = assert(invoke(app, "save_card_type", { name = "3设备卡", max_devices = 3 })).item
    local multi = assert(invoke(app, "issue", { card_type_id = ct3.id }))
    login(app, single, "first")
    login(app, multi, "first")
    for _, name in ipairs({ "second", "third" }) do
        local session = login(app, multi, name)
        assert(apps.public(app.id, "logout", {}, client, session))
    end
    local rows = assert(invoke(app, "devices")).items
    assert(#rows == 4)
    local online = {}
    for _, row in ipairs(rows) do
        if row.online then
            online[row.license] = row.device
        end
    end
    assert(online[single.id] and online[single.id] == online[multi.id])
    local bound = assert(invoke(app, "devices", { license = multi.id }))
    assert(bound.license == multi.id and not bound.after and #bound.items == 3)
    for _, target in ipairs({ single.id, multi.id }) do
        local result = assert(invoke(app, "sessions", { license = target }))
        assert(result.license == target and #result.items > 0)
        for _, item in ipairs(result.items) do
            assert(item.license == target)
        end
    end
    local _, invalid = invoke(app, "devices", { license = false })
    assert(invalid == 400)
    print("One-card devices and sessions with shared device: OK")
end

local a, b = create("Session A"), create("Session B")
local ct_a = assert(invoke(a, "save_card_type", {
    name = "双设备天卡",
    hours = 24,
    max_devices = 2,
})).item
local card = assert(invoke(a, "issue", { card_type_id = ct_a.id, unbinds = 3 }))
local other = login(b, assert(invoke(b, "issue", { card_type_id = "permanent" })), "first")
local first = login(a, card, "first")
local first_id, initial = next(sessions(a, 1))
assert(
    initial.online
        and initial.status == "online"
        and initial.timeout == 15
        and initial.verify_interval == 1
)
assert(
    initial.started == initial.touched and initial.key == card.key and initial.license == card.id
)
local session_bus = require("realtime.session_bus")

local function wait_bus(app_id, watch, wait_sec, cursor)
    local deadline = clock.monotonic() + wait_sec
    while true do
        local left = deadline - clock.monotonic()
        if left <= 0 then
            return cursor
        end
        local batch = session_bus.poll(cursor, left)
        cursor = batch.seq
        if batch.reset then
            return cursor
        end
        for _, ev in ipairs(batch.events or {}) do
            if ev.app == app_id and (ev.id == nil or ev.id == watch) then
                if type(ev.hint) == "number" then
                    deadline = clock.monotonic() + ev.hint
                else
                    return cursor
                end
            end
        end
    end
end

local function next_event(id, session, info, follow)
    if follow then
        wait_bus(id, follow.watch, follow.wait, session_bus.seq())
    end
    while true do
        local start_seq = session_bus.seq()
        local result, status, reason = apps.push(id, session, info)
        if not result or not result.wait then
            return result, status, reason
        end
        wait_bus(id, result.watch, result.wait, start_seq)
    end
end

local verify = assert(next_event(a.id, first, client))
assert(verify.type == "verify")
local proof = { challenge = verify.challenge }
assert(apps.public(a.id, "confirm", proof, client, first).valid_for == 15)
local repeated, conflict = apps.public(a.id, "confirm", proof, client, first)
assert(not repeated and conflict == 409)
local renewed = sessions(a, 1)[first_id]
assert(renewed.started == initial.started and renewed.touched > initial.touched)
assert(
    renewed.deadline > initial.deadline and math.abs(renewed.deadline - renewed.touched - 15) < 0.01
)
assert(math.abs(renewed.retained_until - renewed.deadline - 300) < 0.01)

local second = login(a, card, "second")
local both = sessions(a, 2)
both[first_id] = nil
local second_id = next(both)
assert(invoke(a, "dashboard").sessions == 2)
assert(apps.public(a.id, "logout", {}, client, first).logged_out)
local exited = sessions(a, 2)[first_id]
assert(not exited.online and exited.status == "logout" and exited.ended >= renewed.touched)
assert(exited.touched == renewed.touched and exited.retained_until == renewed.retained_until)
assert(invoke(a, "dashboard").sessions == 1)

local again = login(a, card, "first")
local function already_ended(id)
    local result, code = invoke(a, "disconnect", { id = id })
    assert(not result and code == 409)
end
already_ended(first_id)
assert(invoke(a, "disconnect", { id = second_id }).closed)
already_ended(second_id)
local result, code = apps.push(a.id, second, client)
assert(not result and code == 401)
assert(apps.push(a.id, again, client))
assert(apps.push(b.id, other, client))
assert(invoke(a, "dashboard").sessions == 1 and invoke(b, "dashboard").sessions == 1)
local state = sessions(a, 3)
assert(state[first_id].status == "logout" and state[first_id].ended == exited.ended)
assert(state[second_id].status == "disconnected" and not state[second_id].online)
local license = invoke(a, "licenses").items[1]
assert(license.bound == 2 and license.sessions == 1 and license.unbinds == 3)
assert(license.expires == renewed.license_expires)
local devices = invoke(a, "devices").items
assert(#devices == 2 and devices[1].online and not devices[2].online)
print("Dual devices, targeted verify renewal, logout, disconnect, isolation verified")

-- 稳态验证的频率优化：verify 帧带回等待计划，确认的唤醒携带下一次间隔。
do
    local runtime = require("engine.runtime")
    local app = create("Pacing")
    local pacing_card = assert(invoke(app, "issue", { card_type_id = "permanent" }))
    local session = login(app, pacing_card, "pacing")
    local original, pushes = runtime.invoke, 0
    runtime.invoke = function(target, scope, action, ...)
        if scope == "internal" and action == "push" then
            pushes = pushes + 1
        end
        return original(target, scope, action, ...)
    end
    local challenge = assert(next_event(app.id, session, client))
    assert(challenge.type == "verify" and type(challenge.follow) == "table")
    assert(challenge.follow.watch and challenge.follow.wait > 1 and challenge.follow.wait <= 15)
    assert(pushes == 2, pushes)
    local done = fiber.channel(1)
    fiber.create(function()
        done:put(next_event(app.id, session, client, challenge.follow))
    end)
    fiber.sleep(0.2)
    assert(pushes == 2, pushes)
    local confirmed =
        apps.public(app.id, "confirm", { challenge = challenge.challenge }, client, session)
    assert(confirmed.valid_for == 15 and pushes == 2, pushes)
    local next_verify = done:get(5)
    assert(
        next_verify
            and next_verify.type == "verify"
            and next_verify.challenge ~= challenge.challenge
    )
    assert(pushes == 3 and next_verify.follow, pushes)
    runtime.invoke = original
    assert(apps.public(app.id, "logout", {}, client, session).logged_out)
    print("Steady-state confirmation reuses the wake-up interval without redundant push calls")
end

-- 卡密先到期后，概览、卡密、会话、设备与终端结果一致。
local c = create("Session C")
local short = assert(invoke(c, "issue", { card_type_id = "month" }))
local app_kv = require("storage.app_kv")
local records, _, kv_prev = app_kv.acquire(c.id, clock.time())
local record = assert(records.get("license:" .. short.id))
record.activated = math.floor(clock.time())
record.expires = record.activated + 2
records.set("license:" .. short.id, record)
app_kv.release(kv_prev)
local current = login(c, short, "third")
local id, before = next(sessions(c, 1))
assert(before.online and before.license_expires < before.deadline)
fiber.sleep(math.max(0, before.license_expires - clock.time()) + 0.05)
local expired = sessions(c, 1)[id]
assert(
    not expired.online and expired.status == "expired" and expired.ended == before.license_expires
)
assert(invoke(c, "dashboard").sessions == 0 and invoke(c, "licenses").items[1].sessions == 0)
assert(not invoke(c, "devices").items[1].online)
local ok, status, reason = apps.push(c.id, current, client)
assert(not ok and status == 403 and reason == "授权已到期")
print("Expired license consistency across dashboard, license, session, device and push OK")
os.exit(0)
