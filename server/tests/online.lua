local http = require("http.client")
local json = require("json")
local uuid = require("uuid")
local fiber = require("fiber")
local sdk = require("sdk.traaauth")
local token = assert(os.getenv("TRAAUTH_TOKEN"))
local private = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080")
local public = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PUBLIC_PORT") or "8081")

local function post(base, path, input, timeout)
    local headers = { ["Content-Type"] = "application/json" }
    if base == private then headers.Authorization = "Bearer " .. token end
    local body = next(input) and json.encode(input) or "{}"
    local reply = http.post(base .. path, body, { timeout = timeout or 5, headers = headers })
    return reply.status, json.decode(reply.body)
end

local function check(expected, status, body)
    assert(status == expected, ("expected %d, got %d"):format(expected, status) .. " " .. tostring(body.error))
    if status == 200 then
        assert(body.protocol == "traaauth/1")
        return body.data
    end
    assert(type(body.error) == "string")
    return body.error
end

local function manage(app, op, fields, status)
    fields = fields or {}
    fields.op = op
    if app then fields.id, fields.revision = app.id, app.revision end
    return check(status or 200, post(private, "/api/manage", fields))
end

local function invoke(app, action, input, status)
    return manage(app, "invoke", { action = action, input = input or {} }, status)
end

local pin = manage(nil, 'signing_key').public_key
local exchange = require('sdk.transport').client(pin, function(path, body, timeout)
    return post(public, path, body, timeout)
end)

local function call(app, action, input, status)
    return check(status or 200, exchange(app.id, action, input))
end

local app = manage(nil, "create", { name = uuid.str() })
local other = manage(nil, "create", { name = uuid.str() })
local function change(path, pattern, replacement)
    path = '/resources/' .. app.id .. '/' .. path
    local original = manage(app, 'read_resource', { path = path }).text
    local updated, count = original:gsub(pattern, replacement)
    assert(count == 1)
    manage(app, 'save_source', { path = path, expected = original, source = updated })
end
check(404, post(public, "/api/manage", { op = "list" }))
call(app, "issue", { op = "invoke", action = "issue" }, 404)
assert(#manage(app, "actions").public == 6)
invoke(app, "issue", { days = 0 }, 400)
local card = invoke(app, "issue", { days = 30 })
local credentials = { key = card.key, device = "online-test" }
local list = invoke(app, "licenses").items
assert(#card.key == 16)
assert(#list == 1 and list[1].id == card.id and list[1].key == card.key and not list[1].activated)
call(other, "login", credentials, 403)
assert(#invoke(other, "licenses").items == 0)
print("private routes, readable key and software isolation: OK")

local replies = fiber.channel(2)
for _ = 1, 2 do
    fiber.create(function()
        replies:put({ exchange(app.id, "login", credentials) })
    end)
end
local first, second = replies:get(5), replies:get(5)
if first[1] ~= 200 then first, second = second, first end
assert(first[1] == 200 and second[1] == 409)
local input = { session = first[2].data.session }
local row = invoke(app, "licenses").items[1]
assert(row.online and math.abs(row.expires - row.activated - 30 * 86400) < 0.1)
call(other, "poll", input, 401)
local function verify()
    local message = call(app, 'poll', input)
    assert(message.type == 'verify')
    return call(app, 'confirm', {session=input.session, challenge=message.challenge})
end
assert(verify().valid_for == 30)
local confirmed = fiber.channel(1)
fiber.create(function() confirmed:put(verify().valid_for) end)
fiber.sleep(0.1)
change('config/settings.lua', 'verify_interval = 10', 'verify_interval = 1')
assert(confirmed:get(3) == 30, '正在等待的请求没有采用新的验证间隔')
manage(app, "save", { source = "return { public = { login = true } }" }, 422)
assert(verify().valid_for == 30)
call(app, "logout", input)
call(app, "poll", input, 401)
print("simultaneous login: 200 + 409; live edit: 10 -> 1; invalid save: unchanged; logout: OK")

local bound = invoke(app, "issue", { max_devices = 1 })
call(app, "login", { key = bound.key }, 400)
local device = { key = bound.key, device = "test-device-a" }
local active = call(app, "login", device)
call(app, "logout", { session = active.session })
local different = { key = bound.key, device = "test-device-b" }
call(app, "login", different, 403)
local original = call(app, "login", device)
invoke(app, "unbind", { id = bound.id })
call(app, "poll", { session = original.session }, 401)
call(app, "login", different)
invoke(app, "revoke", { id = bound.id })
print("device binding is independent of online occupancy; unbinding clears session: OK")

local online, stopped = true, nil
local client = sdk.new(app.id, function(path, body, timeout)
    if not online then error('disconnected') end
    return post(public, path, body, timeout)
end, {public_key=pin, on_stop=function(reason) stopped=reason end})
assert(client.login(card.key, credentials.device))
online = false
fiber.sleep(0.1)
assert(stopped and not client.authorized())
online = true
app = manage(app, 'enable', {enabled=false})
call(app, 'login', credentials, 403)
app = manage(app, 'enable', {enabled=true})
assert(client.login(card.key, credentials.device) and client.logout())
assert(invoke(app,'licenses').items[1].expires == row.expires)
assert(client.login(card.key,credentials.device))
fiber.sleep(0.05)
invoke(app,'revoke',{id=card.id})
fiber.sleep(0.15)
assert(not client.authorized())
call(app, 'login', credentials, 403)
print('SDK disconnect, disable, re-enable, expiration preserved and revocation: OK')

change('config/settings.lua', 'session_timeout = 30', 'session_timeout = 0.15')
local permanent = invoke(app, "issue")
local session = call(app, "login", { key = permanent.key, device = credentials.device })
assert(not session.expires)
fiber.sleep(0.2)
call(app, "poll", { session = session.session }, 401)
call(app, "login", { key = permanent.key, device = credentials.device })
change('backend/auth.lua', 'card.days %* 86400', '0')
local short = invoke(app, "issue", { days = 1 })
local expiring = call(app, "login", { key = short.key, device = credentials.device })
call(app, "poll", { session = expiring.session }, 403)
print("expired session releases slot; expired license rejected: OK")

app = manage(app, "save", { source = [[
return { public = {
    write = function(c)
        c.data.set("test", 1)
        c.live.set("test", 1, 60)
        if c.input.reject then c.reject(403, "denied") end
        error("private diagnostic")
    end,
    read = function(c) return { clean = not c.data.get("test") and not c.live.get("test") } end,
} }
]] })
call(app, "write", { reject = true }, 403)
assert(call(app, "read", {}).clean)
assert(call(app, "write", {}, 500) == "软件处理失败")
assert(call(app, "read", {}).clean)
call(app, "login", credentials, 404)
manage(app, "delete")
manage(other, "delete")
call(app, "read", {}, 404)
print("custom routes, transactional rollback, error isolation and deletion: OK")

local settings = { description = "测试说明", free_mode = false, verify_device = false }
local software = manage(nil, "create", { name = uuid.str(), settings = settings })
assert(manage(software, "open").settings.description == settings.description)
invoke(software, "issue_many", { count = 101 }, 400)
local batch = invoke(software, "issue_many", { count = 100, hours = 1, note = "试用" }).items
assert(#batch == 100)
local card = invoke(software, "issue", { days = 7 })
local first = call(software, "login", { key = card.key, device = "A" })
local second = call(software, "login", { key = card.key, device = "B" })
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
assert(stats.created[7] == 101 and stats.activated[7] == 1)
assert(stats.status.unused == 100 and stats.status.active == 1 and stats.sessions == 2)
local function find(item, fields)
    fields = fields or {}
    fields.search = item.id:sub(1, 24)
    repeat
        local page = invoke(software, "licenses", fields)
        if page.items[1] then return page.items[1] end
        fields.after = page.after
    until not fields.after
end
assert(find(card).sessions == 2)
for _, item in ipairs({ batch[1], batch[2], batch[100], card }) do
    assert(find(item).key == item.key)
end
call(software, "logout", { session = first.session })
call(software, "logout", { session = second.session })
assert(find(card, { status = "active" }).sessions == 0)
assert(not find(card, { status = "unused" }) and not find(card, { duration = 24 }))
assert(find(batch[1], { duration = 1 }).note == "试用")
assert(not find(batch[1], { since = 9999999999 }))
local timed = call(software, "login", { key = batch[1].key })
assert(math.abs(timed.expires - find(batch[1]).activated - 3600) < 0.1)
local ids = { batch[1].id, batch[2].id }
invoke(software, "ban", { ids = { ids[1], "bad" } }, 404)
assert(find(batch[1]).online)
invoke(software, "ban", { ids = ids })
assert(find(batch[1]).status == "banned" and find(batch[2]).status == "banned")
assert(find(batch[1]).key == batch[1].key)
call(software, "poll", { session = timed.session }, 401)
call(software, "login", { key = batch[1].key }, 403)
invoke(software, "unban", { ids = ids })
assert(find(batch[1]).status == "active" and find(batch[2]).status == "unused")
invoke(software, "revoke", { ids = ids })
assert(not find(batch[1]) and not find(batch[2]))
print("101 cards, two sessions, hourly expiry, filters, atomic batch ban/unban/revoke: OK")

local function edit(verify, free)
    settings.verify_device, settings.free_mode = verify, free
    software = manage(software, "edit", { name = software.name, settings = settings })
end
edit(true, false)
local locked = call(software, "login", { key = card.key, device = "A" })
call(software, "logout", { session = locked.session })
call(software, "login", { key = card.key, device = "B" }, 403)
invoke(software, "unbind", { ids = { card.id } })
locked = call(software, "login", { key = card.key, device = "B" })
edit(true, true)
call(software, "poll", { session = locked.session }, 401)
local free = call(software, "login", { key = "任意输入" })
assert(call(software, "poll", { session = free.session }).type == 'verify')
assert(invoke(software, "overview").sessions == 1)
edit(false, false)
call(software, "poll", { session = free.session }, 401)
call(software, "login", { key = "任意输入" }, 403)
manage(software, "delete")
print("single-device binding, free online login, policy changes invalidate sessions: OK")
