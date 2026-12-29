local apps = require("apps")
local rt = require("tests.realtime")
local json = require("json")
local fiber = require("fiber")
local digest = require("digest")
local app = assert(apps.handle({
    op = "create",
    name = "Duplex",
    settings = {
        description = "",
        free_mode = false,
        verify_interval = 1,
        session_timeout = 5,
    },
}))
local other = assert(apps.handle({ op = "create", name = "Other" }))
local function invoke(action, input, expected, target)
    target = target or app
    local result, code, reason = apps.handle({
        op = "invoke",
        id = target.id,
        revision = target.revision,
        action = action,
        input = input or {},
    }, target.id)
    assert((code or 200) == (expected or 200), reason or action)
    return result
end
local pin = require("core.channel").pin
local public = rt.request
local card = invoke("issue", { max_devices = 2, max_sessions = 2 })
local function login(device)
    return rt.login(app.id, pin, { key = card.key, device = device })
end
local function current(device)
    for _, row in ipairs(invoke("activity", { mode = "sessions" }).items) do
        if row.device == digest.sha256_hex(device) and row.online then
            return row
        end
    end
end
local a, b = login("A"), login("B")
local first, second = current("A"), current("B")
assert(first.id ~= second.id)
public(a, "heartbeat", {}, 404)
public(a, "login", {}, 400)
public(a, "confirm", { session = false }, 400)
local call = { session_id = first.id, method = "app_version", params = { channel = "stable" } }
invoke("client_call", call, 409, other)
local job = invoke("client_call", call)
local next_job = invoke("client_call", call)
assert(invoke("client_result", job, 200, other).status == "expired")
local messages = rt.items(a, 2)
assert(
    messages[1].type == "call"
        and messages[1].id == job.id
        and messages[1].params.channel == "stable"
)
assert(messages[2].type == "call" and messages[2].id == next_job.id)
assert(public(a, "reply", { items = { { id = next_job.id, error = "test" } } }).accepted)
assert(invoke("client_result", next_job).error == "test")
public(b, "reply", { items = { { id = job.id, result = { version = "B" } } } }, 409)
assert(invoke("client_result", job).status == "pending")
local answer = { items = { { id = job.id, result = { version = "A" } } } }
assert(public(a, "reply", answer).accepted)
public(a, "reply", answer, 409)
assert(invoke("client_result", job).result.version == "A")
assert(current("A").deadline == first.deadline)
print("Two devices and two apps: ordered delivery, independent replies, unchanged deadline OK")
local challenge = rt.event(a)
assert(challenge.type == "verify")
local waiting = current("A")
assert(waiting.deadline == first.deadline and not waiting.challenge)
public(a, "confirm", { challenge = "invalid" }, 409)
public(b, "confirm", { challenge = challenge.challenge }, 409)
local confirm = { challenge = challenge.challenge }
assert(public(a, "confirm", confirm).valid_for == 5)
public(a, "confirm", confirm, 409)
assert(current("A").deadline > first.deadline)
call.params = {}
local pending = invoke("client_call", call)
local empty = rt.items(a, 1)[1]
assert(empty.type == "call" and json.encode(empty.params) == "{}")
assert(public(a, "logout").logged_out)
rt.closed(a)
assert(invoke("client_result", pending).status == "expired")
local fresh = login("A")
invoke("client_call", call, 409)
public(fresh, "reply", { items = { { id = pending.id, result = {} } } }, 409)
assert(invoke("disconnect", { id = current("A").id }).closed)
local ended = rt.closed(fresh, 0.6)
assert(
    ended and ended.type == "closed" and ended.status == 401 and type(ended.error) == "string",
    "主动断开的会话应收到终态帧"
)
print(
    "One-use confirmation, previous login invalidated, pending call cleared, disconnect observed OK"
)
local abandoned = rt.event(b)
assert(abandoned.type == "verify")
rt.closed(b, 5)
assert(not current("B"))
print("No confirmation: expired on the original server deadline OK")

-- 挑战未确认时继续推送，确认后也无需等到下个确认周期。
local active = login("A")
local verify = rt.event(active)
assert(verify.type == "verify")
local request = { session_id = current("A").id, method = "app_version", params = {} }
local queued = invoke("client_call", request)
local message = rt.items(active, 1)[1]
assert(message.type == "call" and message.id == queued.id)
assert(public(active, "reply", { items = { { id = message.id, result = {} } } }).accepted)
assert(public(active, "confirm", { challenge = verify.challenge }).valid_for == 5)
local pushed = invoke("client_call", request)
local received = rt.event(active, 0.6)
assert(received.type == "batch" and received.items[1].id == pushed.id)
assert(public(active, "logout").logged_out)
rt.closed(active)
print("Callbacks before and after confirmation OK")

do
    local link = login("A")
    request.session_id = current("A").id
    -- 单条调用超过 16 KiB 上限直接拒绝，不占用队列名额。
    invoke("client_call", {
        session_id = request.session_id,
        method = "refresh",
        params = { blob = string.rep("x", 16384) },
    }, 413)
    local first_job = invoke("client_call", request)
    assert(invoke("client_send", request).accepted)
    local last_job = invoke("client_call", request)
    local items = rt.items(link, 3)
    assert(items[1].id == first_job.id and items[3].id == last_job.id)
    assert(items[2].type == "notify" and not items[2].id)
    assert(json.encode(items[2].params) == "{}")
    local replies =
        { { id = last_job.id, result = { version = 2 } }, { id = first_job.id, error = "failed" } }
    public(link, "reply", { items = {} }, 400)
    public(link, "reply", { items = { replies[1], { error = "no id" } } }, 400)
    public(link, "reply", { items = { replies[1], replies[1] } }, 409)
    public(link, "reply", { items = { replies[2], { id = job.id, error = "stale" } } }, 409)
    assert(invoke("client_result", first_job).status == "pending")
    assert(invoke("client_result", last_job).status == "pending")
    assert(public(link, "reply", { items = replies }).accepted)
    public(link, "reply", { items = replies }, 409)
    assert(invoke("client_result", first_job).error == "failed")
    assert(invoke("client_result", last_job).result.version == 2)
    assert(invoke("client_result", job).result.version == "A")
    local jobs = {}
    for i = 1, 16 do
        jobs[i] = invoke("client_call", request)
    end
    invoke("client_call", request, 409)
    invoke("client_send", request, 409)
    for i, item in ipairs(rt.items(link, 16)) do
        assert(item.id == jobs[i].id)
    end
    assert(
        public(link, "reply", { items = { { id = jobs[7].id, result = { ok = true } } } }).accepted
    )
    assert(invoke("client_send", request).accepted)
    assert(rt.items(link, 1)[1].type == "notify")
    assert(public(link, "logout").logged_out)
    rt.closed(link)
    for i, item in ipairs(jobs) do
        local result = invoke("client_result", item)
        if i == 7 then
            assert(result.result.ok)
        else
            assert(result.status == "expired")
        end
    end
    print("Atomic batch replies, notify, 16 slots, partial completion and logout cleanup OK")
end

-- 同卡的并发登录只能产生一个名额，失败的事务不能重复写审查记录。
local single = invoke("issue", { days = 1, max_devices = 1 })
local done = fiber.channel(16)
for _ = 1, 16 do
    fiber.create(function()
        local link, reply = rt.connect(app.id, pin, { key = single.key, device = "one" })
        done:put({ status = reply.status, link = link })
    end)
end
local winner
for _ = 1, 16 do
    local result = assert(done:get(5))
    if result.status == 200 then
        assert(not winner)
        winner = result.link
    else
        assert(result.status == 409)
    end
end
assert(winner)
local logins = 0
for _, item in ipairs(invoke("activity", { mode = "audit" }).items) do
    if item.key == single.key and item.action == "登录" then
        logins = logins + 1
    end
end
assert(logins == 1)
assert(public(winner, "logout").logged_out)
rt.closed(winner)
print("Concurrent single-card login: one session, one audit record, 15 expected conflicts OK")

-- 队列边界：只接受已投递调用的回执，未知调用 ID 与到期的消息/结果按失效处理。
do
    local client = { ip = "192.0.2.9" }
    local extra = invoke("issue", { days = 1 })
    local session = assert(
        apps.public(app.id, "login", { key = extra.key, device = "queue" }, client)
    ).session
    local row
    for _, item in ipairs(invoke("activity", { mode = "sessions" }).items) do
        if item.online and item.device == digest.sha256_hex("queue") then
            row = item
        end
    end
    assert(row)
    local call = { session_id = row.id, method = "refresh", params = {} }
    local job = invoke("client_call", call)
    -- 尚未经 push 投递给终端的调用不能回执。
    local rejected, status = apps.public(
        app.id,
        "reply",
        { items = { { id = job.id, result = {} } } },
        client,
        session
    )
    assert(not rejected and status == 409, tostring(status))
    assert(invoke("client_result", { id = string.rep("ab", 32) }).status == "expired")
    invoke("client_result", { id = "short" }, 400)
    local batch = assert(apps.push(app.id, session, client))
    assert(batch.type == "batch" and batch.items[1].id == job.id)
    assert(
        apps.public(
            app.id,
            "reply",
            { items = { { id = job.id, result = { ok = true } } } },
            client,
            session
        ).accepted
    )
    assert(invoke("client_result", job).result.ok)
    -- 回执结果记录到期后按失效处理。
    assert(box.space.application_live:get({ app.id, "result:" .. job.id }))
    box.space.application_live:update({ app.id, "result:" .. job.id }, { { "=", 4, 0 } })
    assert(invoke("client_result", job).status == "expired")
    -- 未投递消息的队列记录到期后，下一次投递跳过该项，结果保持待定直至自身到期。
    local stale = invoke("client_call", call)
    assert(box.space.application_live:get({ app.id, "message:" .. stale.id }))
    box.space.application_live:update({ app.id, "message:" .. stale.id }, { { "=", 4, 0 } })
    local waiting = assert(apps.push(app.id, session, client))
    assert(waiting.type ~= "batch", "到期消息不应再投递")
    assert(invoke("client_result", stale).status == "pending")
    box.space.application_live:update({ app.id, "result:" .. stale.id }, { { "=", 4, 0 } })
    assert(invoke("client_result", stale).status == "expired")
    assert(apps.public(app.id, "logout", {}, client, session).logged_out)
    print("Undelivered replies, unknown call IDs and expired queue records OK")
end

-- 在软件自己的 Lua 业务里按卡密查会话，验证可选通知失败不会撤销业务写入。
app = other
local main = "/resources/" .. app.id .. "/backend/main.lua"
local source = assert(apps.handle({ op = "read_resource", path = main }, app.id)).text
local extra = [[
    manage.targets = function(ctx)
        local rows, after = sessions.for_license(ctx, ctx.input.id, ctx.input.after)
        return {items=rows, after=after}
    end
    manage.update = function(ctx)
        ctx.data.set('revision', {value=ctx.input.value})
        local call = calls[ctx.input.action]
        local result, reason = call(ctx, ctx.input.id, 'refresh', {})
        return {result=result, reason=reason}
    end
    manage.read = function(ctx) return ctx.data.get('revision') end
]]
local updated, changes = source:gsub("    manage.activity = activity.list\n", "%0" .. extra)
assert(changes == 1)
app = assert(
    apps.handle({ op = "save_source", path = main, expected = source, source = updated }, app.id).app
)
local shared = invoke("issue", { max_devices = 21, max_sessions = 21 })
local sessions_by_device = {}
for i = 1, 21 do
    local device = "device-" .. i
    sessions_by_device[digest.sha256_hex(device)] =
        rt.login(app.id, pin, { key = shared.key, device = device })
end
local page = invoke("targets", { id = shared.id })
assert(#page.items == 20 and page.after)
local last = invoke("targets", { id = shared.id, after = page.after })
assert(#last.items == 1 and not last.after)
local row = last.items[1]
for _, item in ipairs(page.items) do
    assert(
        item.id ~= row.id and sessions_by_device[item.device] and not item.slot and not item.digest
    )
end
invoke("targets", { id = shared.id, after = "invalid" }, 400)
public(sessions_by_device[row.device], "targets", { id = shared.id }, 404)
local function update(action, value, status)
    return invoke("update", { id = row.id, action = action, value = value }, status)
end
local data = { session_id = row.id, method = "refresh", params = {} }
assert(update("try_request", 1).result)
for _ = 2, 16 do
    assert(invoke("client_call", data).id)
end
assert(update("try_request", 2).reason == "busy" and invoke("read").value == 2)
assert(update("send", 3).reason == "busy" and invoke("read").value == 3)
update("request", 4, 409)
assert(invoke("read").value == 3)
assert(invoke("disconnect", { id = row.id }).closed)
assert(update("send", 5).reason == "offline" and invoke("read").value == 5)
assert(update("try_request", 6).reason == "offline" and invoke("read").value == 6)
assert(not invoke("targets", { id = shared.id }).after)
for _, link in pairs(sessions_by_device) do
    link.socket:close()
end
print("Account paging, private action, optional vs required calls, offline and full queue OK")
