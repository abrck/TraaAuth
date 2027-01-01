-- traaauth/3 实时加密协议编解码：RFC 9180 HPKE 握手、bswap 二进制帧与零二次拷贝 AEAD 双向编解码器。
local ffi = require("ffi")
local bit = require("bit")
local digest = require("digest")
local json = require("json")
local clock = require("clock")
local crypto = require("infra.crypto")
local env = require("infra.env")

local bswap = bit.bswap
local is_le = ffi.abi("le")
local u32_box = ffi.new("uint32_t[1]")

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
    local raw = length and env.strict_b64_decode(encoded, max_frame)
        or digest.base64_decode(encoded)
    assert(raw ~= nil)
    if length then
        assert(#raw == length)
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
    u32_box[0] = is_le and bswap(n) or n
    return ffi.string(u32_box, 4) .. payload
end

function protocol.length(header, limit)
    assert(#header == 4)
    ffi.copy(u32_box, header, 4)
    local n = is_le and bswap(u32_box[0]) or u32_box[0]
    assert(n > 0 and n <= (limit or max_frame))
    return n
end

local function codec(ctx, client)
    local tx_aad = client and "TraaAuth/3 c2s" or "TraaAuth/3 s2c"
    local rx_aad = client and "TraaAuth/3 s2c" or "TraaAuth/3 c2s"
    local seal_framed = crypto.aead_stream(true, hpke_export(ctx, tx_aad, 32), tx_aad, true)
    local open = crypto.aead_stream(false, hpke_export(ctx, rx_aad, 32), rx_aad, false)
    return {
        -- 返回已前置 4 字节大端帧长的完整密文帧（零二次拼接拷贝）。
        seal = function(message)
            return seal_framed(json.encode(message))
        end,
        seal_raw = seal_framed,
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
            and env.valid_identifier(message.action)
            and type(message.input) == "table"
            and message.input.session == nil
    )
    return message, codec(ctx, false)
end

return protocol
