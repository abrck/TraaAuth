local ffi = require("ffi")
local digest = require("digest")
local json = require("json")
local clock = require("clock")

local lib = ffi.load("libcrypto.so.3")
ffi.cdef([[
void *EVP_PKEY_new_raw_private_key_ex(void*, const char*, const char*, const void*, size_t);
void *EVP_PKEY_new_raw_public_key_ex(void*, const char*, const char*, const void*, size_t);
int EVP_PKEY_get_raw_public_key(const void*, void*, size_t*);
void EVP_PKEY_free(void*);
void *EVP_PKEY_CTX_new_from_pkey(void*, void*, const char*);
void EVP_PKEY_CTX_free(void*);
int EVP_PKEY_derive_init(void*);
int EVP_PKEY_derive_set_peer(void*, void*);
int EVP_PKEY_derive(void*, void*, size_t*);
void *EVP_MD_CTX_new(void);
void EVP_MD_CTX_free(void*);
int EVP_DigestSignInit(void*, void*, const void*, void*, void*);
int EVP_DigestSign(void*, void*, size_t*, const void*, size_t);
int EVP_DigestVerifyInit(void*, void*, const void*, void*, void*);
int EVP_DigestVerify(void*, const void*, size_t, const void*, size_t);
const void *EVP_sha256(void);
int EVP_Digest(const void*, size_t, void*, unsigned int*, const void*, void*);
int RAND_priv_bytes(void*, int);
void *HMAC(const void*, const void*, int, const void*, size_t, void*, unsigned int*);
int PKCS5_PBKDF2_HMAC(const char*, int, const unsigned char*, int, int, const void*, int, unsigned char*);
const void *EVP_chacha20_poly1305(void);
void *EVP_CIPHER_CTX_new(void);
void EVP_CIPHER_CTX_free(void*);
int EVP_CipherInit_ex(void*, const void*, void*, const void*, const void*, int);
int EVP_CipherUpdate(void*, void*, int*, const void*, int);
int EVP_CipherFinal_ex(void*, void*, int*);
int EVP_CIPHER_CTX_ctrl(void*, int, int, void*);
]])

local crypto = {}
local function owned(ptr, free)
    assert(ptr ~= nil, "OpenSSL allocation failed")
    return ffi.gc(ptr, free)
end
local function release(ptr, free)
    free(ffi.gc(ptr, nil))
end
local function check(result)
    assert(result == 1, "Cryptographic operation failed")
end
local function keypair(kind, bytes, secret)
    assert(type(bytes) == "string" and #bytes == 32)
    local create = secret and lib.EVP_PKEY_new_raw_private_key_ex
        or lib.EVP_PKEY_new_raw_public_key_ex
    return owned(create(nil, kind, nil, bytes, 32), lib.EVP_PKEY_free)
end

function crypto.secret(kind, seed)
    local key = keypair(kind, seed, true)
    local size, bytes = ffi.new("size_t[1]", 32), ffi.new("uint8_t[32]")
    check(lib.EVP_PKEY_get_raw_public_key(key, bytes, size))
    assert(size[0] == 32)
    return { key = key, public = ffi.string(bytes, 32) }
end

function crypto.dh(secret, peer)
    local public = keypair("X25519", peer, false)
    local ctx = owned(lib.EVP_PKEY_CTX_new_from_pkey(nil, secret.key, nil), lib.EVP_PKEY_CTX_free)
    check(lib.EVP_PKEY_derive_init(ctx))
    check(lib.EVP_PKEY_derive_set_peer(ctx, public))
    local size, bytes = ffi.new("size_t[1]", 32), ffi.new("uint8_t[32]")
    check(lib.EVP_PKEY_derive(ctx, bytes, size))
    release(ctx, lib.EVP_PKEY_CTX_free)
    release(public, lib.EVP_PKEY_free)
    assert(size[0] == 32)
    return ffi.string(bytes, 32)
end

function crypto.sign(secret, message)
    local ctx = owned(lib.EVP_MD_CTX_new(), lib.EVP_MD_CTX_free)
    local size, bytes = ffi.new("size_t[1]", 64), ffi.new("uint8_t[64]")
    check(lib.EVP_DigestSignInit(ctx, nil, nil, nil, secret.key))
    check(lib.EVP_DigestSign(ctx, bytes, size, message, #message))
    release(ctx, lib.EVP_MD_CTX_free)
    assert(size[0] == 64)
    return ffi.string(bytes, 64)
end

function crypto.verify(pin, message, signature)
    assert(#signature == 64)
    local key = keypair("ED25519", pin, false)
    local ctx = owned(lib.EVP_MD_CTX_new(), lib.EVP_MD_CTX_free)
    check(lib.EVP_DigestVerifyInit(ctx, nil, nil, nil, key))
    local result = lib.EVP_DigestVerify(ctx, signature, 64, message, #message)
    release(ctx, lib.EVP_MD_CTX_free)
    release(key, lib.EVP_PKEY_free)
    return result == 1
end

local sha256 = lib.EVP_sha256()
function crypto.sha256(value)
    assert(type(value) == "string")
    local out = ffi.new("uint8_t[32]")
    check(lib.EVP_Digest(value, #value, out, nil, sha256, nil))
    return ffi.string(out, 32)
end

function crypto.random(size)
    assert(size == 32 or size == 80)
    local out = ffi.new("uint8_t[?]", size)
    check(lib.RAND_priv_bytes(out, size))
    return ffi.string(out, size)
end

function crypto.hmac(key, input)
    local out = ffi.new("uint8_t[32]")
    assert(lib.HMAC(sha256, key, #key, input, #input, out, nil) ~= nil)
    return ffi.string(out, 32)
end

function crypto.pbkdf2(password, salt, iterations)
    assert(type(password) == "string" and type(salt) == "string")
    local out = ffi.new("uint8_t[32]")
    check(lib.PKCS5_PBKDF2_HMAC(password, #password, salt, #salt, iterations, sha256, 32, out))
    return ffi.string(out, 32)
end

local GET_TAG, SET_TAG = 0x10, 0x11
function crypto.aead(encrypt, key, nonce, aad, input)
    assert(#key == 32 and #nonce == 12 and (encrypt or #input >= 16))
    local ctx = owned(lib.EVP_CIPHER_CTX_new(), lib.EVP_CIPHER_CTX_free)
    check(
        lib.EVP_CipherInit_ex(ctx, lib.EVP_chacha20_poly1305(), nil, key, nonce, encrypt and 1 or 0)
    )
    local size = ffi.new("int[1]")
    local n = encrypt and #input or #input - 16
    local bytes = ffi.new("uint8_t[?]", n + 16)
    if not encrypt then
        ffi.copy(bytes + n, input:sub(-16), 16)
        check(lib.EVP_CIPHER_CTX_ctrl(ctx, SET_TAG, 16, bytes + n))
    end
    check(lib.EVP_CipherUpdate(ctx, nil, size, aad, #aad))
    check(lib.EVP_CipherUpdate(ctx, bytes, size, input, n))
    assert(size[0] == n)
    local result = lib.EVP_CipherFinal_ex(ctx, bytes + n, size)
    if encrypt then
        check(lib.EVP_CIPHER_CTX_ctrl(ctx, GET_TAG, 16, bytes + n))
    end
    release(ctx, lib.EVP_CIPHER_CTX_free)
    check(result)
    return ffi.string(bytes, encrypt and n + 16 or n)
end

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

local wire = { crypto = crypto, hpke = { setup = hpke_setup, export = hpke_export } }

local max_frame = 96 * 1024
local function base64(bytes)
    return digest.base64_encode(bytes, { nowrap = true })
end

function wire.decode(encoded, length)
    assert(type(encoded) == "string" and #encoded <= 96 * 1024)
    local raw = digest.base64_decode(encoded)
    assert((not length or #raw == length) and base64(raw) == encoded)
    return raw
end

local function advertisement(key, expires)
    assert(type(expires) == "number" and expires % 1 == 0 and expires > clock.time())
    return "TraaAuth/3 signing\0" .. key .. string.format("%.0f", expires)
end

function wire.publish(signer, receiver, expires)
    local message = advertisement(receiver.public, expires)
    return {
        key = base64(receiver.public),
        expires = expires,
        signature = base64(crypto.sign(signer, message)),
    }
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

local function direction(ctx, label, encrypt)
    local key = hpke_export(ctx, label, 32)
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

local preauth_actions = {
    login = true,
    authenticate = true,
    register = true,
    claim_license = true,
    renew_license = true,
    unbind = true,
    change_password = true,
    vars = true,
}

function wire.receive(receiver, envelope)
    local enc = wire.decode(envelope.enc, 32)
    local ctx = hpke_setup(crypto.dh(receiver, enc), enc, receiver.public, info_label)
    local text = crypto.aead(false, ctx.key, ctx.nonce, "", wire.decode(envelope.body))
    local message = json.decode(text)
    assert(
        type(message) == "table"
            and message.version == 3
            and type(message.id) == "string"
            and #message.id == 36
            and preauth_actions[message.action]
            and type(message.input) == "table"
            and message.input.session == nil
            and #text <= 18 * 1024
    )
    return message, codec(ctx, false)
end

return wire
