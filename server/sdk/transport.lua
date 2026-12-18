-- 应用协议只在授权 SDK 与 Tarantool 进程内解密，HTTP 层只传递信封。
local crypto = require('sdk.openssl')
local hpke = require('sdk.hpke')
local digest = require('digest')
local json = require('json')
local clock = require('clock')
local wire = {}
local info = 'TraaAuth/2 request'
local function encode(bytes) return digest.base64_encode(bytes, {nowrap=true}) end
local function decode(encoded, length)
    assert(type(encoded) == 'string' and #encoded <= 96 * 1024)
    local raw = digest.base64_decode(encoded)
    assert((not length or #raw == length) and encode(raw) == encoded)
    return raw
end

local function advertisement(key, expires)
    assert(type(expires) == 'number' and expires % 1 == 0 and expires > clock.time())
    return 'TraaAuth/2 signing\0' .. key .. string.format('%.0f', expires)
end

function wire.publish(signer, receiver, expires)
    local message = advertisement(receiver.public, expires)
    return { key = encode(receiver.public), expires = expires, signature = encode(crypto.sign(signer, message)) }
end

function wire.verify(pin, offer)
    local public = decode(offer.key, 32)
    local message = advertisement(public, offer.expires)
    assert(crypto.verify(decode(pin, 32), message, decode(offer.signature, 64)))
    return public
end

local function response(ctx, encrypt, body)
    local key = hpke.export(ctx, 'TraaAuth/2 response key', 32)
    local nonce = hpke.export(ctx, 'TraaAuth/2 response nonce', 12)
    return crypto.aead(encrypt, key, nonce, 'TraaAuth/2 response', body)
end

function wire.request(receiver, message)
    local secret = crypto.secret('X25519', digest.urandom(32))
    local ctx = hpke.setup(crypto.dh(secret, receiver), secret.public, receiver, info)
    local ciphertext = crypto.aead(true, ctx.key, ctx.nonce, '', json.encode(message))
    local function open(reply)
        return json.decode(response(ctx, false, decode(reply.body)))
    end
    return { key = encode(receiver), enc = encode(secret.public), body = encode(ciphertext) }, open
end

function wire.receive(receiver, envelope)
    local enc = decode(envelope.enc, 32)
    local ctx = hpke.setup(crypto.dh(receiver, enc), enc, receiver.public, info)
    local text = crypto.aead(false, ctx.key, ctx.nonce, '', decode(envelope.body))
    local message = json.decode(text)
    assert(type(message) == 'table' and message.version == 2 and type(message.id) == 'string' and #message.id == 36
        and type(message.action) == 'string' and message.action:match('^[%a_][%w_]*$')
        and type(message.input) == 'table' and #text <= 18 * 1024)
    local function seal(reply)
        return { body = encode(response(ctx, true, json.encode(reply))) }
    end
    return message, seal
end

function wire.client(pin, post)
    decode(pin, 32)
    local receiver, expires
    return function(id, action, input, timeout)
        if not receiver or clock.time() >= expires - 5 then
            local status, reply = post('/api/key', {}, math.min(5, timeout or 5))
            assert(status == 200 and reply.protocol == 'traaauth/1')
            receiver = wire.verify(pin, reply.data)
            expires = reply.data.expires
        end
        local request, open = wire.request(receiver, { version = 2, id = id, action = action, input = input })
        local status, reply = post('/api/call', request, timeout or (action == 'poll' and 25 or 5))
        if status ~= 200 or reply.protocol ~= 'traaauth/1' then
            receiver = nil
            error('无法验证响应')
        end
        local authenticated = open(reply.data)
        return authenticated.status, authenticated
    end
end

return wire
