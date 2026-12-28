-- OpenSSL 3 EVP。密钥对象只由 FFI 指针持有；但 X25519 共享密钥、HPKE 派生的帧密钥、
-- AEAD 明文与签名字节会作为 Lua 字符串返回并留在 Lua 堆，无法清零，只能随 GC 回收。
local ffi = require("ffi")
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

return crypto
