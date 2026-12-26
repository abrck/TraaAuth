-- HTTP 升级后先交换签名公钥和登录信封，再在同一条连接上传输加密帧。
local crypto = require("sdk.lua.openssl")
local hpke = require("sdk.lua.hpke")
local digest = require("digest")
local json = require("json")
local clock = require("clock")
local wire = {}
local info = "TraaAuth/3 login"
local max_frame = 96 * 1024
local function encode(bytes)
    return digest.base64_encode(bytes, { nowrap = true })
end
function wire.decode(encoded, length)
    assert(type(encoded) == "string" and #encoded <= 96 * 1024)
    local raw = digest.base64_decode(encoded)
    assert((not length or #raw == length) and encode(raw) == encoded)
    return raw
end

local function advertisement(key, expires)
    assert(type(expires) == "number" and expires % 1 == 0 and expires > clock.time())
    return "TraaAuth/3 signing\0" .. key .. string.format("%.0f", expires)
end

function wire.publish(signer, receiver, expires)
    local message = advertisement(receiver.public, expires)
    return {
        key = encode(receiver.public),
        expires = expires,
        signature = encode(crypto.sign(signer, message)),
    }
end

function wire.verify(pin, offer)
    local public = wire.decode(offer.key, 32)
    local message = advertisement(public, offer.expires)
    assert(crypto.verify(wire.decode(pin, 32), message, wire.decode(offer.signature, 64)))
    return public
end

local function u32(n)
    return string.char(
        math.floor(n / 16777216),
        math.floor(n / 65536) % 256,
        math.floor(n / 256) % 256,
        n % 256
    )
end

function wire.pack(payload)
    assert(#payload > 0 and #payload <= max_frame)
    return u32(#payload) .. payload
end

function wire.length(header, limit)
    assert(#header == 4)
    local a, b, c, d = header:byte(1, 4)
    local n = ((a * 256 + b) * 256 + c) * 256 + d
    assert(n > 0 and n <= (limit or max_frame))
    return n
end

-- 两个方向分别导出密钥并从 0 计数。保持两个精确的 32 位整数，避免 Lua 数值舍入。
local function direction(ctx, label, encrypt)
    local key = hpke.export(ctx, label, 32)
    local high, low = 0, 0
    return function(body)
        assert(high < 4294967296)
        local nonce = "\0\0\0\0" .. u32(high) .. u32(low)
        low = low + 1
        if low == 4294967296 then
            high, low = high + 1, 0
        end
        return crypto.aead(encrypt, key, nonce, label, body)
    end
end

local function codec(ctx, client)
    local c2s = direction(ctx, "TraaAuth/3 c2s", client)
    local s2c = direction(ctx, "TraaAuth/3 s2c", not client)
    local seal, open = client and c2s or s2c, client and s2c or c2s
    return {
        seal = function(message)
            return seal(json.encode(message))
        end,
        open = function(payload)
            local message = json.decode(open(payload))
            assert(type(message) == "table")
            return message
        end,
    }
end

function wire.login(pin, offer, id, input)
    local receiver = wire.verify(pin, offer)
    local secret = crypto.secret("X25519", digest.urandom(32))
    local ctx = hpke.setup(crypto.dh(secret, receiver), secret.public, receiver, info)
    local message = { version = 3, id = id, action = "login", input = input }
    local ciphertext = crypto.aead(true, ctx.key, ctx.nonce, "", json.encode(message))
    return { key = offer.key, enc = encode(secret.public), body = encode(ciphertext) },
        codec(ctx, true)
end

function wire.receive(receiver, envelope)
    local enc = wire.decode(envelope.enc, 32)
    local ctx = hpke.setup(crypto.dh(receiver, enc), enc, receiver.public, info)
    local text = crypto.aead(false, ctx.key, ctx.nonce, "", wire.decode(envelope.body))
    local message = json.decode(text)
    assert(
        type(message) == "table"
            and message.version == 3
            and type(message.id) == "string"
            and #message.id == 36
            and message.action == "login"
            and type(message.input) == "table"
            and message.input.session == nil
            and #text <= 18 * 1024
    )
    return message, codec(ctx, false)
end

return wire
