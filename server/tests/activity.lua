local fio = require("fio")
local fiber = require("fiber")
local clock = require("clock")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
require("core.store").initialize()
require("core.workspace").initialize()
local apps = require("apps")

local function create(name)
    return assert(apps.handle({
        op = "create",
        name = name,
        settings = {
            description = "",
            free_mode = false,
            verify_device = true,
            verify_interval = 1,
            session_timeout = 15,
        },
    }))
end

local function invoke(app, action, input)
    return apps.handle({
        op = "invoke",
        id = app.id,
        revision = app.revision,
        action = action,
        input = input or {},
    }, app.id)
end

local client = { ip = "192.0.2.1" }
local function login(app, card, device)
    local result = assert(apps.public(app.id, "login", { key = card.key, device = device }, client))
    return result.session
end

local function sessions(app, expected)
    local rows = assert(invoke(app, "activity", { mode = "sessions" })).items
    assert(#rows == expected)
    local by_id = {}
    for _, row in ipairs(rows) do
        assert(row.id and not by_id[row.id] and not row.slot and not row.digest and not row.session)
        by_id[row.id] = row
    end
    return by_id
end

-- 直接读业务返回的等待时长，避免把网络调度误差算进首次确认。
-- 同一批 16 个会话的首次确认按展示 ID 错开：全部落在 [5,10] 且存在明显早于 10 秒的等待。
do
    local app = assert(apps.handle({ op = "create", name = "Stagger" }))
    local card = assert(invoke(app, "issue", { max_devices = 16, max_sessions = 16 }))
    local runtime = require("core.runtime")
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
    local single = assert(invoke(app, "issue"))
    local multi = assert(invoke(app, "issue", { max_devices = 3, max_sessions = 3 }))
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
    for _, mode in ipairs({ "sessions", "audit" }) do
        local result = assert(invoke(app, "activity", { mode = mode, license = single.id }))
        assert(result.license == single.id and #result.items > 0)
        for _, item in ipairs(result.items) do
            assert(item.license == single.id)
        end
    end
    local _, invalid = invoke(app, "devices", { license = false })
    assert(invalid == 400)
    print("One-card devices, sessions and audit with shared device: OK")
end

-- 首次登录写入槽 1，在临时库把序号推进到环形边界，再让另一张卡覆盖同一个槽。
do
    local app = create("Audit rotation")
    local first = assert(invoke(app, "issue"))
    local next_card = assert(invoke(app, "issue"))
    login(app, first, "same")
    local records = require("core.data").open(app.id, clock.time())
    records.set("audit_serial", 500)
    login(app, next_card, "same")
    local function audit(id)
        return assert(invoke(app, "activity", { mode = "audit", license = id })).items
    end
    assert(#audit(first.id) == 0)
    local current, all = audit(next_card.id), audit()
    assert(#current == 1 and current[1].serial == 501)
    assert(#all == 1 and all[1].license == next_card.id)
    print("Audit slot reuse removed the old association and kept one visible event")
end

local a, b = create("Activity A"), create("Activity B")
local card =
    assert(invoke(a, "issue", { max_devices = 2, max_sessions = 2, days = 1, unbinds = 3 }))
local other = login(b, assert(invoke(b, "issue")), "first")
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
local verify = assert(apps.next_event(a.id, first, client))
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
assert(invoke(a, "overview").sessions == 2)
assert(apps.public(a.id, "logout", {}, client, first).logged_out)
local exited = sessions(a, 2)[first_id]
assert(not exited.online and exited.status == "logout" and exited.ended >= renewed.touched)
assert(exited.touched == renewed.touched and exited.retained_until == renewed.retained_until)
assert(invoke(a, "overview").sessions == 1)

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
assert(invoke(a, "overview").sessions == 1 and invoke(b, "overview").sessions == 1)
local state = sessions(a, 3)
assert(state[first_id].status == "logout" and state[first_id].ended == exited.ended)
assert(state[second_id].status == "disconnected" and not state[second_id].online)
local license = invoke(a, "licenses").items[1]
assert(license.bound == 2 and license.sessions == 1 and license.unbinds == 3)
assert(license.expires == renewed.license_expires)
local devices = invoke(a, "devices").items
assert(#devices == 2 and devices[1].online and not devices[2].online)
local events = invoke(a, "activity", { mode = "audit" }).items
local ends = { [first_id] = "退出", [second_id] = "结束会话" }
for _, event in ipairs(events) do
    if event.action ~= "登录" then
        assert(
            ends[event.session_id] == event.action and event.time == state[event.session_id].ended
        )
        ends[event.session_id] = nil
    end
end
assert(#events == 5 and not next(ends))
print(
    "同卡双设备、定向验证续期、退出重登、单次结束、审查关联与跨软件隔离通过"
)

-- 稳态验证的频率优化：verify 帧带回等待计划，确认的唤醒携带下一次间隔，
-- 两者都省去一次空转 push。用 verify_interval=1 统计完整两轮确认期间的 push 次数。
do
    local runtime = require("core.runtime")
    local app = create("Pacing")
    local card = assert(invoke(app, "issue"))
    local session = login(app, card, "pacing")
    local original, pushes = runtime.invoke, 0
    runtime.invoke = function(target, scope, action, ...)
        if scope == "internal" and action == "push" then
            pushes = pushes + 1
        end
        return original(target, scope, action, ...)
    end
    local verify = assert(apps.next_event(app.id, session, client))
    assert(verify.type == "verify" and type(verify.follow) == "table")
    assert(verify.follow.watch and verify.follow.wait > 1 and verify.follow.wait <= 15)
    -- 等待期满的 push 发出挑战，共 2 次 push。
    assert(pushes == 2, pushes)
    local done = fiber.channel(1)
    fiber.create(function()
        done:put(apps.next_event(app.id, session, client, verify.follow))
    end)
    fiber.sleep(0.2)
    -- 等待计划接管后续等待，确认前不触发额外 push。
    assert(pushes == 2, pushes)
    local confirmed = apps.public(app.id, "confirm", { challenge = verify.challenge }, client, session)
    assert(confirmed.valid_for == 15 and pushes == 2, pushes)
    local next_verify = done:get(5)
    assert(next_verify and next_verify.type == "verify" and next_verify.challenge ~= verify.challenge)
    -- 确认的唤醒携带下一次间隔，续等后仅一次 push 产生下一轮挑战。
    assert(pushes == 3 and next_verify.follow, pushes)
    runtime.invoke = original
    assert(apps.public(app.id, "logout", {}, client, session).logged_out)
    print("Steady-state confirmation reuses the wake-up interval without redundant push calls")
end

-- 导入即将到期的测试卡，不改服务器时钟或会话期限。余量留足避免慢机误判过期。
local c = create("Activity C")
local short = { key = require("uuid").str(), expires = clock.time() + 5 }
assert(invoke(c, "import_cards", { items = { short } }).count == 1)
local current = login(c, short, "third")
local id, before = next(sessions(c, 1))
assert(before.online and before.license_expires < before.deadline)
fiber.sleep(math.max(0, before.license_expires - clock.time()) + 0.05)
local expired = sessions(c, 1)[id]
assert(
    not expired.online and expired.status == "expired" and expired.ended == before.license_expires
)
assert(invoke(c, "overview").sessions == 0 and invoke(c, "licenses").items[1].sessions == 0)
assert(not invoke(c, "devices").items[1].online)
local ok, status, reason = apps.push(c.id, current, client)
assert(not ok and status == 403 and reason == "授权已到期")
print("卡密先到期后，概览、卡密、会话、设备与终端结果一致")
os.exit(0)
