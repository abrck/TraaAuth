-- RFC 9180 base mode，DHKEM(X25519, HKDF-SHA256)。登录后从同一上下文导出双向帧密钥。
local crypto = require("sdk.lua.openssl")
local hpke = {}
local kem = "KEM\0\32"
local suite = "HPKE\0\32\0\1\0\3"

local function extract(id, salt, label, input)
    return crypto.hmac(salt, "HPKE-v1" .. id .. label .. input)
end

-- 此套件只派生至多一个 SHA-256 块。
local function expand(id, secret, label, info, length)
    assert(length > 0 and length <= 32)
    local input = string.char(0, length) .. "HPKE-v1" .. id .. label .. info .. "\1"
    return crypto.hmac(secret, input):sub(1, length)
end

local psk_id_hash = extract(suite, "", "psk_id_hash", "")
function hpke.setup(dh, enc, receiver, info)
    local eae = extract(kem, "", "eae_prk", dh)
    local shared = expand(kem, eae, "shared_secret", enc .. receiver, 32)
    local context = "\0" .. psk_id_hash .. extract(suite, "", "info_hash", info)
    local secret = extract(suite, shared, "secret", "")
    return {
        key = expand(suite, secret, "key", context, 32),
        nonce = expand(suite, secret, "base_nonce", context, 12),
        exporter = expand(suite, secret, "exp", context, 32),
    }
end

function hpke.export(context, label, length)
    return expand(suite, context.exporter, "sec", label, length)
end

return hpke
