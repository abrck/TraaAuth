local http = require("http.client")
local json = require("json")
local uuid = require("uuid")
local fiber = require("fiber")
local rt = require("tests.realtime")
local private = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080")
local public = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PUBLIC_PORT") or "8081")

local function urlencode(value)
    return (tostring(value):gsub("([^%w%-_.~])", function(c)
        return string.format("%%%02X", c:byte())
    end))
end

local login_res = http.post(
    private .. "/api/auth/login",
    json.encode({
        username = assert(os.getenv("TRAAUTH_ADMIN_USER")),
        password = assert(os.getenv("TRAAUTH_ADMIN_PASS")),
    }),
    { timeout = 5, headers = { ["Content-Type"] = "application/json" } }
)
assert(login_res.status == 200, "login failed")
local token = assert(json.decode(login_res.body).data.token)

local function req(base, method, path, payload, timeout)
    local headers = {}
    if base == private then
        headers.Authorization = "Bearer " .. token
    end
    local body
    if payload ~= nil then
        headers["Content-Type"] = "application/json"
        body = next(payload) and json.encode(payload) or "{}"
    end
    local reply = http.request(method, base .. path, body, { timeout = timeout or 5, headers = headers })
    return reply.status, json.decode(reply.body)
end

local function check(expected, status, body)
    assert(
        status == expected,
        ("expected %d, got %d"):format(expected, status) .. " " .. tostring(body.error)
    )
    if status == 200 then
        assert(body.protocol == "traaauth/2")
        return body.data
    end
    assert(type(body.error) == "string")
    return body.error
end

local function api(method, path, payload, status)
    return check(status or 200, req(private, method, path, payload))
end

local function invoke(app, action, input, status)
    return api(
        "POST",
        "/api/apps/" .. app.id .. "/invoke/" .. action .. "?revision=" .. app.revision,
        input or {},
        status
    )
end

local pin = api("GET", "/api/system/signing-key").public_key
local function login(app, input, status)
    return rt.login(app.id, pin, input, status)
end

local function logout(link)
    assert(rt.request(link, "logout").logged_out)
    rt.closed(link)
end

local app = api("POST", "/api/apps", { name = uuid.str() })
local other = api("POST", "/api/apps", { name = uuid.str() })
local function change(path, pattern, replacement)
    path = "/resources/" .. app.id .. "/" .. path
    local original = api("GET", "/api/apps/" .. app.id .. "/files/content?path=" .. urlencode(path)).text
    local updated, count = original:gsub(pattern, replacement)
    assert(count == 1)
    app = api("PUT", "/api/apps/" .. app.id .. "/files/content", {
        path = path,
        expected = original,
        source = updated,
    }).app or app
end
check(404, req(public, "GET", "/api/apps"))
assert(#api("GET", "/api/apps/" .. app.id).actions.public == 10)
invoke(app, "issue", {}, 400)
local card = invoke(app, "issue", { card_type_id = "month" })
local credentials = { key = card.key, device = "online-test" }
local list = invoke(app, "licenses").items
assert(#card.key == 16)
assert(#list == 1 and list[1].id == card.id and list[1].key == card.key and not list[1].activated)
login(other, credentials, 403)
assert(#invoke(other, "licenses").items == 0)
print("private routes, readable key and software isolation: OK")

-- 两台不同设备并发争抢 1 设备上限卡密：一成功一被拒；同设备重连则平滑顶号并断开旧连接。
local replies = fiber.channel(2)
for i = 1, 2 do
    fiber.create(function()
        local cred = { key = card.key, device = i == 1 and "test-device" or "race-device-2" }
        local ok, link, reply = pcall(rt.connect, app.id, pin, cred)
        replies:put({ ok = ok, link = link, reply = reply, cred = cred })
    end)
end
local first, second = replies:get(5), replies:get(5)
assert(first.ok, first.link)
assert(second.ok, second.link)
if first.reply.status ~= 200 then
    first, second = second, first
end
assert(first.reply.status == 200 and (second.reply.status == 409 or second.reply.status == 403))
credentials.device = first.cred.device
-- 同设备闪退/重连平滑顶掉旧会话（0 秒接管，旧连接收到 closed 终态帧）
local takeover_link, takeover_reply = rt.connect(app.id, pin, first.cred)
assert(takeover_reply.status == 200)
rt.closed(first.link)
local link = takeover_link
local row = invoke(app, "licenses").items[1]
assert(row.online and math.abs(row.expires - row.activated - 30 * 86400) < 0.1)
rt.request(link, "issue", { op = "invoke", action = "issue" }, 404)
local function verify()
    local message = rt.event(link, 11)
    assert(message.type == "verify")
    return rt.request(link, "confirm", { challenge = message.challenge })
end
assert(verify().valid_for == 30)
local confirmed = fiber.channel(1)
fiber.create(function()
    confirmed:put(verify().valid_for)
end)
fiber.sleep(0.1)
change("config.lua", "verify_interval = 10", "verify_interval = 1")
assert(confirmed:get(3) == 30, "已登录连接没有采用新的验证间隔")
local main_path = "/resources/" .. app.id .. "/backend/main.lua"
local rejected = api("PUT", "/api/apps/" .. app.id .. "/files/content", {
    path = main_path,
    expected = api("GET", "/api/apps/" .. app.id .. "/files/content?path=" .. urlencode(main_path)).text,
    source = "return { run = function() return '' end, public = { login = function() end } }",
}, 422)
assert(rejected:find("internal.push", 1, true) and rejected:find("internal.close", 1, true))
assert(verify().valid_for == 30)
logout(link)
print("simultaneous login: 200 + 409; live edit: 10 -> 1; invalid save: unchanged; logout: OK")

local bound = invoke(app, "issue", { card_type_id = "permanent" })
login(app, { key = bound.key }, 400)
local device = { key = bound.key, device = "test-device-a" }
logout(login(app, device))
local different = { key = bound.key, device = "test-device-b" }
login(app, different, 403)
local original = login(app, device)
invoke(app, "unbind", { id = bound.id })
rt.closed(original)
local rebound = login(app, different)
invoke(app, "revoke", { id = bound.id })
rt.closed(rebound)
print("device binding is independent of online occupancy; unbinding clears session: OK")

local transport_link = assert(login(app, credentials))
assert(rt.request(transport_link, "logout", {}, 200).logged_out)
rt.closed(transport_link)
app = api("PUT", "/api/apps/" .. app.id, { enabled = false, revision = app.revision })
login(app, credentials, 403)
app = api("PUT", "/api/apps/" .. app.id, { enabled = true, revision = app.revision })
local relog1 = assert(login(app, credentials))
assert(invoke(app, "licenses").items[1].expires == row.expires)
assert(rt.request(relog1, "logout", {}, 200).logged_out)
rt.closed(relog1)
local revoke_link = assert(login(app, credentials))
invoke(app, "revoke", { id = card.id })
rt.closed(revoke_link)
login(app, credentials, 403)
print("disconnect, disable, re-enable, expiration preserved and revocation: OK")

change("config.lua", "session_timeout = 30", "session_timeout = 5")
local permanent = invoke(app, "issue", { card_type_id = "permanent" })
local input = { key = permanent.key, device = credentials.device }
local session, info = login(app, input)
assert(not info.expires and info.valid_for == 5)
assert(rt.event(session).type == "verify")
rt.closed(session, 5)
local resumed = login(app, input)
change("backend/auth.lua", "card.hours %* 3600", "0")
local short = invoke(app, "issue", { card_type_id = "day" })
local expiring = login(app, { key = short.key, device = credentials.device })
rt.closed(expiring)
login(app, { key = short.key, device = credentials.device }, 403)
print("expired session releases slot; expired license rejected: OK")

rt.request(resumed, "read", {}, 404)
change(
    "backend/main.lua",
    "public = {",
    [[public = {
    write = function(c)
        c.data.set("test", 1)
        c.live.set("test", 1, 60)
        if c.input.reject then c.reject(403, "denied") end
        error("private diagnostic")
    end,
    read = function(c) return { clean = not c.data.get("test") and not c.live.get("test") } end,]]
)
rt.request(resumed, "write", { reject = true }, 403)
assert(rt.request(resumed, "read").clean)
assert(rt.request(resumed, "write", {}, 500) == "软件处理失败")
assert(rt.request(resumed, "read").clean)
api("DELETE", "/api/apps/" .. app.id .. "?revision=" .. app.revision)
rt.closed(resumed)
api("DELETE", "/api/apps/" .. other.id .. "?revision=" .. other.revision)
login(app, input, 404)
print("live custom routes, transactional rollback, error isolation and deletion: OK")

local settings = { description = "测试说明", auth_mode = "key", verify_interval = 1 }
local software = api("POST", "/api/apps", { name = uuid.str(), settings = settings })
assert(api("GET", "/api/apps/" .. software.id).settings.description == settings.description)
local ct_unlim = invoke(software, "save_card_type", {
    name = "小时不限设备",
    hours = 1,
    max_devices = 0,
    note = "试用",
}).item
local ct_week2 = invoke(software, "save_card_type", {
    name = "周卡2设备",
    hours = 168,
    max_devices = 2,
}).item
invoke(software, "issue_many", { card_type_id = ct_unlim.id, count = 101 }, 400)
local batch =
    invoke(software, "issue_many", { card_type_id = ct_unlim.id, count = 100, note = "试用" }).items
assert(#batch == 100)
for _ = 1, 3 do
    assert(#invoke(software, "issue_many", { card_type_id = ct_unlim.id, count = 100 }).items == 100)
end
local weekly = invoke(software, "issue", { card_type_id = ct_week2.id })
local login_a = login(software, { key = weekly.key, device = "A" })
local login_b = login(software, { key = weekly.key, device = "B" })
local stats = invoke(software, "dashboard")
assert(stats.total == 401 and stats.activated_count == 1)
assert(stats.status.unused == 400 and stats.status.active == 1 and stats.sessions == 2)
local function find(item, fields)
    fields = fields or {}
    fields.search = item.id:sub(1, 24)
    repeat
        local page = invoke(software, "licenses", fields)
        if page.items[1] then
            return page.items[1]
        end
        fields.after = page.after
    until not fields.after
end
assert(find(weekly).sessions == 2)
for _, item in ipairs({ batch[1], batch[2], batch[100], weekly }) do
    assert(find(item).key == item.key)
end
logout(login_a)
logout(login_b)
assert(find(weekly, { status = "active" }).sessions == 0)
assert(not find(weekly, { status = "unused" }) and not find(weekly, { duration = 24 }))
assert(find(batch[1], { duration = 1 }).note == "试用")
assert(not find(batch[1], { since = 9999999999 }))
-- max_devices = 0（不限设备）无需传 device 且允许任意设备登录
local timed, timed_info = login(software, { key = batch[1].key })
assert(math.abs(timed_info.expires - find(batch[1]).activated - 3600) < 0.1)
local ids = { batch[1].id, batch[2].id }
invoke(software, "ban", { ids = { ids[1], "bad" } }, 404)
assert(find(batch[1]).online)
invoke(software, "ban", { ids = ids })
assert(find(batch[1]).status == "banned" and find(batch[2]).status == "banned")
assert(find(batch[1]).key == batch[1].key)
rt.closed(timed)
login(software, { key = batch[1].key }, 403)
invoke(software, "unban", { ids = ids })
assert(find(batch[1]).status == "active" and find(batch[2]).status == "unused")
invoke(software, "revoke", { ids = ids })
assert(not find(batch[1]) and not find(batch[2]))
print("401 cards, two sessions, hourly expiry, filters, atomic batch ban/unban/revoke: OK")

local single_dev = invoke(software, "issue", { card_type_id = "week" })
local locked = login(software, { key = single_dev.key, device = "A" })
logout(locked)
login(software, { key = single_dev.key, device = "B" }, 403)
invoke(software, "unbind", { ids = { single_dev.id } })
locked = login(software, { key = single_dev.key, device = "B" })
settings.auth_mode = "mixed"
software = api(
    "PUT",
    "/api/apps/" .. software.id,
    { name = software.name, settings = settings, revision = software.revision }
)
rt.closed(locked)
login(software, { key = "任意输入" }, 403)
local dual = invoke(software, "issue", { card_type_id = ct_week2.id })
local dual_a = login(software, { key = dual.key, device = "S1" })
local dual_b = login(software, { key = dual.key, device = "S2" })
login(software, { key = dual.key, device = "S3" }, 409)
logout(dual_a)
login(software, { key = dual.key, device = "S3" }, 403)
logout(dual_b)
api("DELETE", "/api/apps/" .. software.id .. "?revision=" .. software.revision)
print("device limit = concurrent limit, unlimited devices (0), policy changes invalidate sessions: OK")
