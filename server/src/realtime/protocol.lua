-- traaauth/3 实时加密协议编解码：RFC 9180 HPKE 握手、长度前缀二进制帧与复用 AEAD 双向编解码器。
local ffi = require("ffi")
local bit = require("bit")
local digest = require("digest")
local json = require("json")
local clock = require("clock")
local crypto = require("infra.crypto")

local rshift, band = bit.rshift, bit.band
local u32_buf = ffi.new("uint8_t[4]")

local function extract(id, salt, label, input)
    return crypto.hmac(salt, "HPKE-v1" .. id .. label .. input)
end

local function expand(id, secret, label, info, length)
    assert(length > 0 and length <= 32)
    local input = string.char(0, length) .. "HPKE-v1" .. id .. label .. info .. "\1"
    return crypto.hmac(secret, input):sub(1, length)
end

local kem = "KEM\0\32"
local suite = "HPKE\0\32\0\1\0\3"
local info_label = "TraaAuth/3 login"
local psk_id_hash = extract(suite, "", "psk_id_hash", "")

local function hpke_setup(dh, enc, receiver_public, info)
    local eae = extract(kem, "", "eae_prk", dh)
    local shared = expand(kem, eae, "shared_secret", enc .. receiver_public, 32)
    local context = "\0" .. psk_id_hash .. extract(suite, "", "info_hash", info)
    local secret = extract(suite, shared, "secret", "")
    return {
        key = expand(suite, secret, "key", context, 32),
        nonce = expand(suite, secret, "base_nonce", context, 12),
        exporter = expand(suite, secret, "exp", context, 32),
    }
end

local function hpke_export(context, label, length)
    return expand(suite, context.exporter, "sec", label, length)
end

local protocol = {
    crypto = crypto,
    hpke = { setup = hpke_setup, export = hpke_export },
}

local max_frame = 96 * 1024
local function base64(bytes)
    return digest.base64_encode(bytes, { nowrap = true })
end

function protocol.decode(encoded, length)
    assert(type(encoded) == "string" and #encoded <= max_frame)
    local raw = digest.base64_decode(encoded)
    assert(raw ~= nil)
    if length then
        assert(#raw == length and base64(raw) == encoded)
    end
    return raw
end

local function advertisement(key, expires)
    assert(type(expires) == "number" and expires % 1 == 0 and expires > clock.time())
    return "TraaAuth/3 signing\0" .. key .. string.format("%.0f", expires)
end

function protocol.publish(signer, receiver, expires)
    local message = advertisement(receiver.public, expires)
    return {
        key = base64(receiver.public),
        expires = expires,
        signature = base64(crypto.sign(signer, message)),
    }
end

function protocol.pack(payload)
    local n = #payload
    assert(n > 0 and n <= max_frame)
    u32_buf[0] = band(rshift(n, 24), 0xff)
    u32_buf[1] = band(rshift(n, 16), 0xff)
    u32_buf[2] = band(rshift(n, 8), 0xff)
    u32_buf[3] = band(n, 0xff)
    return ffi.string(u32_buf, 4) .. payload
end

function protocol.length(header, limit)
    assert(#header == 4)
    local a, b, c, d = header:byte(1, 4)
    local n = ((a * 256 + b) * 256 + c) * 256 + d
    assert(n > 0 and n <= (limit or max_frame))
    return n
end

local function codec(ctx, client)
    local c2s = crypto.aead_stream(client, hpke_export(ctx, "TraaAuth/3 c2s", 32), "TraaAuth/3 c2s")
    local s2c =
        crypto.aead_stream(not client, hpke_export(ctx, "TraaAuth/3 s2c", 32), "TraaAuth/3 s2c")
    local seal, open = client and c2s or s2c, client and s2c or c2s
    return {
        seal = function(message)
            return seal(json.encode(message))
        end,
        seal_raw = seal,
        open = function(payload)
            local message = json.decode(open(payload))
            assert(type(message) == "table")
            return message
        end,
    }
end

function protocol.receive(receiver, envelope)
    local enc = protocol.decode(envelope.enc, 32)
    local ctx = hpke_setup(crypto.dh(receiver, enc), enc, receiver.public, info_label)
    local text = crypto.aead(false, ctx.key, ctx.nonce, "", protocol.decode(envelope.body))
    assert(#text <= 18 * 1024)
    local message = json.decode(text)
    assert(
        type(message) == "table"
            and message.version == 3
            and type(message.id) == "string"
            and #message.id == 36
            and type(message.action) == "string"
            and message.action:match("^[%a_][%w_]*$") ~= nil
            and type(message.input) == "table"
            and message.input.session == nil
    )
    return message, codec(ctx, false)
end

return protocol
