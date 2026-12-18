local http = require('http.client')
local json = require('json')
local apps = require('apps')
local sdk = require('sdk.traaauth')
local wire = require('sdk.transport')
local app = assert(apps.handle({op='create',name='Encrypted API'}))
local pin = apps.handle({op='signing_key'},app.id).public_key
local card = assert(apps.handle({op='invoke',id=app.id,revision=app.revision,action='issue',input={}}))
local base = 'http://127.0.0.1:' .. (os.getenv('TRAAUTH_PUBLIC_PORT') or '8081')
local function post(path, data, timeout)
    local input = next(data) and json.encode(data) or '{}'
    assert(not input:find(card.key,1,true))
    local response = http.post(base..path, input, {timeout=timeout or 5,headers={['Content-Type']='application/json'}})
    assert(not response.body:find('"session"',1,true))
    return response.status, json.decode(response.body)
end
assert(post('/v1/apps/'..app.id..'/login',{}) == 404)
assert(post('/api/manage',{}) == 404)
local _, offer = post('/api/key',{})
local receiver = wire.verify(pin,offer.data)
assert(offer.data.seed == nil and offer.data.secret == nil)
local bad = table.copy(offer.data)
bad.expires = bad.expires + 1
assert(not pcall(wire.verify,pin,bad))
local message = {version=2,id=app.id,action='login',input={key=card.key,device='encrypted-test'}}
local old = table.copy(message)
old.version = 1
local retired = wire.request(receiver, old)
assert(post('/api/call', retired) == 400)
local envelope, open = wire.request(receiver,message)
local broken = table.copy(envelope)
broken.body = (broken.body:sub(1,1)=='A' and 'B' or 'A') .. broken.body:sub(2)
assert(post('/api/call',broken)==400)
-- 在每个网络线程连续拒绝超过登录并发上限的信封，验证错误分支会归还名额。
local rejected = require('threads').eval('app', [[
    local channel = require('core.channel')
    local envelope = ...
    for _ = 1, 64 do
        local _, status = channel.call(envelope, {})
        assert(status == 400)
    end
    return true
]], {broken})
for _, result in ipairs(rejected) do assert(result[1]) end
print('Invalid envelopes release the admission slot on every worker')
local status, response = post('/api/call',envelope)
assert(status==200)
local accepted = open(response.data)
assert(accepted.status==200 and accepted.data.valid_for==30)
assert(post('/api/call',envelope)==409)
-- 每个网络线程都应识别同一份已受理的信封。
local seen = require('threads').eval('app', [[
    local envelope = ...
    local _, status = require('core.channel').call(envelope, {})
    return status
]], {envelope})
assert(#seen > 1)
for _, result in ipairs(seen) do assert(result[1] == 409) end
print('All public workers share replay protection')
local _, other = wire.request(receiver,message)
assert(not pcall(other,response.data))
local exchange = wire.client(pin,post)
assert(exchange(app.id,'logout',{session=accepted.data.session}) == 200)
local client = sdk.new(app.id,post,{public_key=pin})
assert(client.login(card.key,message.input.device))
assert(client.authorized() and client.logout())
assert(not client.login('wrong') and not client.authorized())
print('HTTP SDK: signed key, encrypted login/lease/logout, encrypted rejection OK')
print('Invalid signature, retired protocol, changed ciphertext, replay, mismatched response and plaintext route rejected')
