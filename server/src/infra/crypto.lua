-- 底层统一密码原语：优先复用 Tarantool C 内置 digest / crypto，
-- OpenSSL 3 FFI 仅保留 Tarantool 未内置的 X25519、Ed25519、ChaCha20-Poly1305 AEAD 与 CRYPTO_memcmp，
-- 并复用线程内缓冲与原生大端封帧以消除每帧二次拷贝。
local ffi = require("ffi")
local bit = require("bit")
local digest = require("digest")
local tarantool_crypto = require("crypto")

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
int PKCS5_PBKDF2_HMAC(const char*, int, const unsigned char*, int, int, const void*, int, unsigned char*);
const void *EVP_chacha20_poly1305(void);
void *EVP_CIPHER_CTX_new(void);
void EVP_CIPHER_CTX_free(void*);
int EVP_CIPHER_CTX_reset(void*);
int EVP_CipherInit_ex(void*, const void*, void*, const void*, const void*, int);
int EVP_CipherUpdate(void*, void*, int*, const void*, int);
int EVP_CipherFinal_ex(void*, void*, int*);
int EVP_CIPHER_CTX_ctrl(void*, int, int, void*);
int CRYPTO_memcmp(const void*, const void*, size_t);
]])

local crypto = {
    PBKDF2_ITERATIONS = 100000,
}

local sha256_md = lib.EVP_sha256()
local chacha20_poly1305 = lib.EVP_chacha20_poly1305()
local GET_TAG, SET_TAG = 0x10, 0x11
local bswap = bit.bswap
local is_le = ffi.abi("le")

-- 线程内复用 C 缓冲区与上下文（全部为纯同步 C 调用，不让出协程，零每调用 ffi.new/free）。
local scratch_cap = 4096
local scratch_buf = ffi.new("uint8_t[?]", scratch_cap)
local out_len_box = ffi.new("int[1]")
local tag_buf = ffi.new("uint8_t[16]")
local size_box = ffi.new("size_t[1]")
local key_buf = ffi.new("uint8_t[64]")
local oneshot_ctx = ffi.gc(lib.EVP_CIPHER_CTX_new(), lib.EVP_CIPHER_CTX_free)
local shared_md_ctx = ffi.gc(lib.EVP_MD_CTX_new(), lib.EVP_MD_CTX_free)

local function ensure_scratch(size)
    if size > scratch_cap then
        local next_cap = scratch_cap
        while next_cap < size do
            next_cap = next_cap * 2
        end
        scratch_buf = ffi.new("uint8_t[?]", next_cap)
        scratch_cap = next_cap
    end
    return scratch_buf
end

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
    size_box[0] = 32
    check(lib.EVP_PKEY_get_raw_public_key(key, key_buf, size_box))
    assert(size_box[0] == 32)
    return { key = key, public = ffi.string(key_buf, 32) }
end

function crypto.dh(secret, peer)
    local public = keypair("X25519", peer, false)
    local ctx = owned(lib.EVP_PKEY_CTX_new_from_pkey(nil, secret.key, nil), lib.EVP_PKEY_CTX_free)
    check(lib.EVP_PKEY_derive_init(ctx))
    check(lib.EVP_PKEY_derive_set_peer(ctx, public))
    size_box[0] = 32
    check(lib.EVP_PKEY_derive(ctx, key_buf, size_box))
    release(ctx, lib.EVP_PKEY_CTX_free)
    release(public, lib.EVP_PKEY_free)
    assert(size_box[0] == 32)
    return ffi.string(key_buf, 32)
end

function crypto.sign(secret, message)
    size_box[0] = 64
    check(lib.EVP_DigestSignInit(shared_md_ctx, nil, nil, nil, secret.key))
    check(lib.EVP_DigestSign(shared_md_ctx, key_buf, size_box, message, #message))
    assert(size_box[0] == 64)
    return ffi.string(key_buf, 64)
end

function crypto.verify(pin, message, signature)
    assert(#signature == 64)
    local key = keypair("ED25519", pin, false)
    check(lib.EVP_DigestVerifyInit(shared_md_ctx, nil, nil, nil, key))
    local result = lib.EVP_DigestVerify(shared_md_ctx, signature, 64, message, #message)
    release(key, lib.EVP_PKEY_free)
    return result == 1
end

function crypto.sha256(value)
    assert(type(value) == "string")
    return digest.sha256(value)
end

function crypto.sha256_hex(value)
    assert(type(value) == "string")
    return digest.sha256_hex(value)
end

function crypto.random(size)
    assert(size == 32 or size == 80)
    return digest.urandom(size)
end

function crypto.hmac(key, input)
    return tarantool_crypto.hmac.sha256(key, input)
end

function crypto.hmac_hex(key, input)
    return tarantool_crypto.hmac.sha256_hex(key, input)
end

function crypto.pbkdf2(password, salt, iterations)
    assert(type(password) == "string" and type(salt) == "string")
    return digest.pbkdf2(password, salt, iterations or crypto.PBKDF2_ITERATIONS, 32)
end

-- 仅用于已开启 Memtx 非 MVCC 事务时避免 yield 中止事务；非事务路径一律使用非阻塞 COIO digest.pbkdf2。
function crypto.pbkdf2_sync(password, salt, iterations)
    assert(type(password) == "string" and type(salt) == "string")
    check(
        lib.PKCS5_PBKDF2_HMAC(
            password,
            #password,
            salt,
            #salt,
            iterations or crypto.PBKDF2_ITERATIONS,
            sha256_md,
            32,
            key_buf
        )
    )
    return ffi.string(key_buf, 32)
end

function crypto.equal(left, right)
    if type(left) ~= "string" or type(right) ~= "string" or #left ~= #right then
        return false
    end
    return lib.CRYPTO_memcmp(left, right, #left) == 0
end

local function aead_run(ctx, encrypt, aad, input, frame_prefix)
    assert(encrypt or #input >= 16)
    local n = encrypt and #input or #input - 16
    local off = (encrypt and frame_prefix) and 4 or 0
    local buf = ensure_scratch(off + n + 16)
    local dst = buf + off
    if not encrypt then
        ffi.copy(tag_buf, ffi.cast("const uint8_t*", input) + n, 16)
        check(lib.EVP_CIPHER_CTX_ctrl(ctx, SET_TAG, 16, tag_buf))
    end
    check(lib.EVP_CipherUpdate(ctx, nil, out_len_box, aad, #aad))
    check(lib.EVP_CipherUpdate(ctx, dst, out_len_box, input, n))
    assert(out_len_box[0] == n)
    local result = lib.EVP_CipherFinal_ex(ctx, dst + n, out_len_box)
    if encrypt then
        check(lib.EVP_CIPHER_CTX_ctrl(ctx, GET_TAG, 16, dst + n))
        if frame_prefix then
            local frame_len = n + 16
            ffi.cast("uint32_t*", buf)[0] = is_le and bswap(frame_len) or frame_len
            return ffi.string(buf, frame_len + 4)
        end
        return ffi.string(dst, n + 16)
    end
    check(result)
    return ffi.string(dst, n)
end

function crypto.aead(encrypt, key, nonce, aad, input)
    assert(#key == 32 and #nonce == 12 and (encrypt or #input >= 16))
    check(lib.EVP_CIPHER_CTX_reset(oneshot_ctx))
    check(
        lib.EVP_CipherInit_ex(oneshot_ctx, chacha20_poly1305, nil, key, nonce, encrypt and 1 or 0)
    )
    return aead_run(oneshot_ctx, encrypt, aad, input, false)
end

-- 为持久化双向信道创建复用 EVP_CIPHER_CTX 与原生 bswap 递增 nonce 的加解密器。
-- framed=true 时在复用缓冲内原地前置 4 字节大端帧长，消除每帧整包二次拼接拷贝。
function crypto.aead_stream(encrypt, key, aad, framed)
    assert(#key == 32)
    local aead_ctx = owned(lib.EVP_CIPHER_CTX_new(), lib.EVP_CIPHER_CTX_free)
    check(lib.EVP_CipherInit_ex(aead_ctx, chacha20_poly1305, nil, key, nil, encrypt and 1 or 0))
    local nonce_u32 = ffi.new("uint32_t[3]")
    local nonce_ptr = ffi.cast("const uint8_t*", nonce_u32)
    local high, low = 0, 0
    local with_prefix = encrypt and framed == true
    return function(body)
        assert(high < 4294967296)
        nonce_u32[1] = is_le and bswap(high) or high
        nonce_u32[2] = is_le and bswap(low) or low
        low = low + 1
        if low == 4294967296 then
            high, low = high + 1, 0
        end
        check(lib.EVP_CipherInit_ex(aead_ctx, nil, nil, nil, nonce_ptr, -1))
        return aead_run(aead_ctx, encrypt, aad, body, with_prefix)
    end
end

return crypto
