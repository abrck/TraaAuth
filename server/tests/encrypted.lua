local http = require("http.client")
local json = require("json")
local apps = require("admin.apps_service")
local threads = require("threads")
local proto = require("tests.protocol")
local rt = require("tests.realtime")
local app = assert(apps.create("Encrypted API"))
local pin = require("realtime.gateway").pin
local card = assert(
    apps.invoke(app.id, "issue", { card_type_id = "permanent" }, { revision = app.revision })
)
local base = "http://127.0.0.1:" .. rt.port
local health = http.get(base .. "/health", { timeout = 5 })
assert(health.status == 200 and json.decode(health.body).ok)
assert(http.get(base .. "/api/apps", { timeout = 5 }).status == 404)
assert(http.get(base .. "/api/realtime", { timeout = 5 }).status == 400)

local offer = threads.eval("app", [[return require('realtime.gateway').offer()]])[1][1]
assert(proto.verify(pin, offer) and offer.seed == nil and offer.secret == nil)
local bad = table.copy(offer)
bad.expires = bad.expires + 1
assert(not pcall(proto.verify, pin, bad))
local credentials = { key = card.key, device = "encrypted-test" }
local envelope, codec = proto.login(pin, offer, app.id, credentials)
assert(not json.encode(envelope):find(card.key, 1, true))
local broken = table.copy(envelope)
broken.body = (broken.body:sub(1, 1) == "A" and "B" or "A") .. broken.body:sub(2)
-- 每个网络线程拒绝超过登录并发上限的无效信封后，仍能受理有效登录。
local rejected = threads.eval(
    "app",
    [[
    local channel = require('realtime.gateway')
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
    local reply, status, codec, id = require('realtime.gateway').login(envelope, {})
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
local payload = assert(response):sub(5)
assert(require("realtime.protocol").length(response:sub(1, 4)) == #payload)
local accepted = codec.open(payload)
assert(accepted.id == 0 and accepted.status == 200 and accepted.data.valid_for == 30)
local _, other = proto.login(pin, offer, app.id, credentials)
assert(not pcall(other.open, payload))
print("All public workers share one login admission, mismatched response rejected")

local link, data = rt.login(app.id, pin, credentials)
assert(not data.session and data.valid_for == 30)
assert(rt.request(link, "logout").logged_out)
rt.closed(link)
local relink, rdata = rt.login(app.id, pin, credentials)
assert(not rdata.session and rdata.valid_for == 30)
assert(rt.request(relink, "logout").logged_out)
rt.closed(relink)
rt.login(app.id, pin, { key = "wrong", device = credentials.device }, 403)
print("Realtime: signed offer, encrypted login and rejection, no client session, logout OK")
