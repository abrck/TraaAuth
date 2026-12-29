local http = require("http.client")
local json = require("json")
local uuid = require("uuid")
local fiber = require("fiber")
local sdk = require("sdk.lua.traaauth")
local rt = require("tests.realtime")
local private = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080")
local public = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PUBLIC_PORT") or "8081")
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

local function post(base, path, input, timeout)
    local headers = { ["Content-Type"] = "application/json" }
    if base == private then
        headers.Authorization = "Bearer " .. token
        headers["X-Traaauth-Software"] = input.id
    end
    local body = next(input) and json.encode(input) or "{}"
    local reply = http.post(base .. path, body, { timeout = timeout or 5, headers = headers })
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

local function manage(app, op, fields, status)
    fields = fields or {}
    fields.op = op
    if app then
        fields.id, fields.revision = app.id, app.revision
    end
    return check(status or 200, post(private, "/api/manage", fields))
end

local function invoke(app, action, input, status)
    return manage(app, "invoke", { action = action, input = input or {} }, status)
end

local pin = manage(nil, "signing_key").public_key
local function login(app, input, status)
    return rt.login(app.id, pin, input, status)
end

local function logout(link)
    assert(rt.request(link, "logout").logged_out)
    rt.closed(link)
end

local app = manage(nil, "create", { name = uuid.str() })
local other = manage(nil, "create", { name = uuid.str() })
local function change(path, pattern, replacement)
    path = "/resources/" .. app.id .. "/" .. path
    local original = manage(app, "read_resource", { path = path }).text
    local updated, count = original:gsub(pattern, replacement)
    assert(count == 1)
    app = manage(app, "save_source", { path = path, expected = original, source = updated }).app
        or app
end
check(404, post(public, "/api/manage", { op = "list" }))
assert(#manage(app, "actions").public == 5)
invoke(app, "issue", { days = 0 }, 400)
local card = invoke(app, "issue", { days = 30 })
local credentials = { key = card.key, device = "online-test" }
local list = invoke(app, "licenses").items
assert(#card.key == 16)
assert(#list == 1 and list[1].id == card.id and list[1].key == card.key and not list[1].activated)
login(other, credentials, 403)
assert(#invoke(other, "licenses").items == 0)
print("private routes, readable key and software isolation: OK")

local replies = fiber.channel(2)
for _ = 1, 2 do
    fiber.create(function()
        local ok, link, reply = pcall(rt.connect, app.id, pin, credentials)
        replies:put({ ok = ok, link = link, reply = reply })
    end)
end
local first, second = replies:get(5), replies:get(5)
assert(first.ok, first.link)
assert(second.ok, second.link)
if first.reply.status ~= 200 then
    first, second = second, first
end
assert(first.reply.status == 200 and second.reply.status == 409)
local link = first.link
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
change("config/settings.lua", "verify_interval = 10", "verify_interval = 1")
assert(confirmed:get(3) == 30, "已登录连接没有采用新的验证间隔")
local main_path = "/resources/" .. app.id .. "/backend/main.lua"
local rejected = manage(app, "save_source", {
    path = main_path,
    expected = manage(app, "read_resource", { path = main_path }).text,
    source = "return { run = function() return '' end, public = { login = function() end } }",
}, 422)
assert(rejected:find("internal.push", 1, true) and rejected:find("internal.close", 1, true))
assert(verify().valid_for == 30)
logout(link)
print("simultaneous login: 200 + 409; live edit: 10 -> 1; invalid save: unchanged; logout: OK")

local bound = invoke(app, "issue", { max_devices = 1 })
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

local transport, stopped
local client = sdk.new(app.id, {
    host = "127.0.0.1",
    port = rt.port,
    public_key = pin,
    on_stop = function(reason)
        stopped = reason
    end,
    connect = function(host, port, timeout)
        transport = assert(require("socket").tcp_connect(host, port, timeout))
        return transport
    end,
})
assert(client.login(card.key, credentials.device))
transport:shutdown()
fiber.sleep(0.1)
assert(stopped and not client.authorized())
app = manage(app, "enable", { enabled = false })
login(app, credentials, 403)
app = manage(app, "enable", { enabled = true })
assert(client.login(card.key, credentials.device) and client.logout())
assert(invoke(app, "licenses").items[1].expires == row.expires)
assert(client.login(card.key, credentials.device))
invoke(app, "revoke", { id = card.id })
fiber.sleep(0.15)
assert(not client.authorized())
login(app, credentials, 403)
print("SDK disconnect, disable, re-enable, expiration preserved and revocation: OK")

change("config/settings.lua", "session_timeout = 30", "session_timeout = 5")
local permanent = invoke(app, "issue")
local input = { key = permanent.key, device = credentials.device }
local session, info = login(app, input)
assert(not info.expires and info.valid_for == 5)
assert(rt.event(session).type == "verify")
rt.closed(session, 5)
local resumed = login(app, input)
change("backend/auth.lua", "card.days %* 86400", "0")
local short = invoke(app, "issue", { days = 1 })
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
manage(app, "delete")
rt.closed(resumed)
manage(other, "delete")
login(app, input, 404)
print("live custom routes, transactional rollback, error isolation and deletion: OK")

local settings =
    { description = "测试说明", free_mode = false, verify_device = false, verify_interval = 1 }
local software = manage(nil, "create", { name = uuid.str(), settings = settings })
assert(manage(software, "list").apps[1].settings.description == settings.description)
invoke(software, "issue_many", { count = 101 }, 400)
local batch = invoke(software, "issue_many", { count = 100, hours = 1, note = "试用" }).items
assert(#batch == 100)
-- 保留跨页覆盖，首批 400 张以外还有一张卡。
for _ = 1, 3 do
    assert(#invoke(software, "issue_many", { count = 100 }).items == 100)
end
local weekly = invoke(software, "issue", { days = 7, max_sessions = 2 })
local login_a = login(software, { key = weekly.key, device = "A" })
local login_b = login(software, { key = weekly.key, device = "B" })
local stats = invoke(software, "overview", { offset = 480 })
assert(stats.after)
while stats.after do
    local page = invoke(software, "overview", { offset = 480, after = stats.after })
    stats.created[7] = stats.created[7] + page.created[7]
    stats.activated[7] = stats.activated[7] + page.activated[7]
    stats.status.unused = stats.status.unused + page.status.unused
    stats.status.active = stats.status.active + page.status.active
    stats.sessions = stats.sessions + page.sessions
    stats.after = page.after
end
assert(stats.created[7] == 401 and stats.activated[7] == 1)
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

local function edit(device_check, free)
    settings.verify_device, settings.free_mode = device_check, free
    software = manage(software, "edit", { name = software.name, settings = settings })
end
edit(true, false)
local locked = login(software, { key = weekly.key, device = "A" })
logout(locked)
login(software, { key = weekly.key, device = "B" }, 403)
invoke(software, "unbind", { ids = { weekly.id } })
locked = login(software, { key = weekly.key, device = "B" })
edit(true, true)
rt.closed(locked)
local free = login(software, { key = "任意输入" })
assert(rt.event(free).type == "verify")
assert(invoke(software, "overview").sessions == 1)
edit(false, false)
rt.closed(free)
login(software, { key = "任意输入" }, 403)
local concurrent = invoke(software, "issue", { max_sessions = 2 })
local concurrent_a = login(software, { key = concurrent.key, device = "S1" })
local concurrent_b = login(software, { key = concurrent.key, device = "S2" })
login(software, { key = concurrent.key, device = "S3" }, 409)
logout(concurrent_a)
local concurrent_c = login(software, { key = concurrent.key, device = "S3" })
assert(find(concurrent).session_limit == 2)
logout(concurrent_b)
logout(concurrent_c)
print("max_sessions caps concurrent sessions independently of device verification: OK")
manage(software, "delete")
print("single-device binding, free online login, policy changes invalidate sessions: OK")
