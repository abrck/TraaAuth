local http = require("http.client")
local json = require("json")
local apps = require("apps")
local threads = require("threads")
local sdk = require("sdk.lua.traaauth")
local wire = require("sdk.lua.transport")
local rt = require("tests.realtime")
local app = assert(apps.handle({ op = "create", name = "Encrypted API" }))
local pin = apps.handle({ op = "signing_key" }, app.id).public_key
local card = assert(
    apps.handle(
        { op = "invoke", id = app.id, revision = app.revision, action = "issue", input = {} },
        app.id
    )
)
local base = "http://127.0.0.1:" .. rt.port
local health = http.get(base .. "/health", { timeout = 5 })
assert(health.status == 200 and json.decode(health.body).ok)
assert(http.post(base .. "/api/manage", "{}", { timeout = 5 }).status == 404)
assert(http.get(base .. "/api/realtime", { timeout = 5 }).status == 400)

local offer = threads.eval("app", [[return require('core.channel').offer()]])[1][1]
assert(wire.verify(pin, offer) and offer.seed == nil and offer.secret == nil)
local bad = table.copy(offer)
bad.expires = bad.expires + 1
assert(not pcall(wire.verify, pin, bad))
local credentials = { key = card.key, device = "encrypted-test" }
local envelope, codec = wire.login(pin, offer, app.id, credentials)
assert(not json.encode(envelope):find(card.key, 1, true))
local broken = table.copy(envelope)
broken.body = (broken.body:sub(1, 1) == "A" and "B" or "A") .. broken.body:sub(2)
-- 每个网络线程拒绝超过登录并发上限的无效信封后，仍能受理有效登录。
local rejected = threads.eval(
    "app",
    [[
    local channel = require('core.channel')
    local envelope = ...
    for _ = 1, 64 do
        local reply, status = channel.login(envelope, {})
        assert(not reply and status == 400)
    end
    return true
]],
    { broken }
)
for _, result in ipairs(rejected) do
    assert(result[1])
end
print("Invalid envelopes release the admission slot on every worker")

-- 同一封装只有一个线程可以受理。测试只跨线程返回密文。
local seen = threads.eval(
    "app",
    [[
    local envelope = ...
    local reply, status, codec, id = require('core.channel').login(envelope, {})
    if not reply then return status end
    assert(status == 200)
    require('threads').call('tx', 'traaauth.close', {id, reply.data.session, {}})
    reply.data.session = nil
    return status, codec.seal(reply)
]],
    { envelope }
)
assert(#seen > 1)
local response
for _, result in ipairs(seen) do
    if result[1] == 200 then
        assert(not response)
        response = assert(result[2])
    else
        assert(result[1] == 409 and not result[2])
    end
end
local accepted = codec.open(assert(response))
assert(accepted.id == 0 and accepted.status == 200 and accepted.data.valid_for == 30)
local _, other = wire.login(pin, offer, app.id, credentials)
assert(not pcall(other.open, response))
print("All public workers share one login admission, mismatched response rejected")

local link, data = rt.login(app.id, pin, credentials)
assert(not data.session and data.valid_for == 30)
assert(rt.request(link, "logout").logged_out)
rt.closed(link)
local client = sdk.new(app.id, { host = "127.0.0.1", port = rt.port, public_key = pin })
assert(client.login(card.key, credentials.device))
assert(client.authorized() and client.logout())
assert(not client.login("wrong", credentials.device) and not client.authorized())
print("Realtime SDK: signed offer, encrypted login and rejection, no client session, logout OK")
