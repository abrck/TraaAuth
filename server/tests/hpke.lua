-- RFC 9180 A.2.1 公开测试向量。
local crypto = require("sdk.lua.openssl")
local hpke = require("sdk.lua.hpke")
local function hex(value)
    return string.fromhex(value)
end
local sk =
    crypto.secret("X25519", hex("f4ec9b33b792c372c1d2c2063507b684ef925b8c75a42dbcbf57d63ccd381600"))
local pk = hex("4310ee97d88cc1f088a5576c77ab0cf5c3ac797f3d95139c6c84b5429c59662a")
local ctx = hpke.setup(crypto.dh(sk, pk), sk.public, pk, "Ode on a Grecian Urn")
assert(string.hex(ctx.key) == "ad2744de8e17f4ebba575b3f5f5a8fa1f69c2a07f6e7500bc60ca6e3e3ec1c91")
assert(string.hex(ctx.nonce) == "5c4d98150661b848853b547f")
assert(
    string.hex(hpke.export(ctx, "", 32))
        == "4bbd6243b8bb54cec311fac9df81841b6fd61f56538a775e7c80a9f40160606e"
)
local pt = hex("4265617574792069732074727574682c20747275746820626561757479")
local ct = crypto.aead(true, ctx.key, ctx.nonce, "Count-0", pt)
assert(
    string.hex(ct)
        == "1c5250d8034ec2b784ba2cfd69dbdb8af406cfe3ff938e131f0def8c8b60b4db21993c62ce81883d2dd1b51a28"
)
assert(crypto.aead(false, ctx.key, ctx.nonce, "Count-0", ct) == pt)
assert(not pcall(crypto.aead, false, ctx.key, ctx.nonce, "Count-1", ct))
print("RFC 9180 A.2.1 X25519 + HKDF-SHA256 + ChaCha20-Poly1305 and exporter OK")

-- 卡密和会话摘要要与已保存的记录一致，输入按字节处理。
local digest = require("digest")
for _, value in ipairs({ "", "abc", "a" .. string.char(0) .. "b", "中文", string.rep("x", 4097) }) do
    assert(crypto.sha256(value) == digest.sha256(value))
end
for _, length in ipairs({ 32, 80 }) do
    local bytes = crypto.random(length)
    assert(#bytes == length and bytes ~= crypto.random(length))
end
print("SHA-256 compatibility and random byte lengths OK")
