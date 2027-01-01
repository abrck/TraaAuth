#ifndef TRAAAUTH_CRYPTO_H
#define TRAAAUTH_CRYPTO_H

static uint32_t traa_detail_be32(const unsigned char* p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
static void traa_detail_put_be32(unsigned char* p, uint32_t v) {
    p[0]= (unsigned char)(v >> 24);
    p[1]= (unsigned char)(v >> 16);
    p[2]= (unsigned char)(v >> 8);
    p[3]= (unsigned char)v;
}
static void traa_detail_put_be64(unsigned char* p, uint64_t v) {
    traa_detail_put_be32(p, (uint32_t)(v >> 32));
    traa_detail_put_be32(p + 4, (uint32_t)v);
}
static uint32_t traa_detail_rotr32(uint32_t x, unsigned n) {
    return (x >> n) | (x << (32 - n));
}

typedef struct {
    uint32_t h[8];
    uint64_t total;
    unsigned char buf[64];
    size_t len;
} traa_detail_sha256_ctx;

static void traa_detail_sha256_block(uint32_t h[8],
                                     const unsigned char block[64]) {
    static const uint32_t k[64]= {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu,
        0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u, 0xd807aa98u, 0x12835b01u,
        0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u,
        0xc19bf174u, 0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
        0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau, 0x983e5152u,
        0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u,
        0x06ca6351u, 0x14292967u, 0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu,
        0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u,
        0xd6990624u, 0xf40e3585u, 0x106aa070u, 0x19a4c116u, 0x1e376c08u,
        0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu,
        0x682e6ff3u, 0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
        0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u};
    uint32_t w[64];
    for (int i= 0; i < 16; i++)
        w[i]= traa_detail_be32(block + (size_t)i * 4);
    for (int i= 16; i < 64; i++) {
        uint32_t s0= traa_detail_rotr32(w[i - 15], 7) ^
                     traa_detail_rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1= traa_detail_rotr32(w[i - 2], 17) ^
                     traa_detail_rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i]= w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a= h[0], b= h[1], c= h[2], d= h[3];
    uint32_t e= h[4], f= h[5], g= h[6], hh= h[7];
    for (int i= 0; i < 64; i++) {
        uint32_t S1= traa_detail_rotr32(e, 6) ^ traa_detail_rotr32(e, 11) ^
                     traa_detail_rotr32(e, 25);
        uint32_t t1= hh + S1 + ((e & f) ^ ((~e) & g)) + k[i] + w[i];
        uint32_t S0= traa_detail_rotr32(a, 2) ^ traa_detail_rotr32(a, 13) ^
                     traa_detail_rotr32(a, 22);
        uint32_t t2= S0 + ((a & b) ^ (a & c) ^ (b & c));
        hh= g;
        g= f;
        f= e;
        e= d + t1;
        d= c;
        c= b;
        b= a;
        a= t1 + t2;
    }
    h[0]+= a;
    h[1]+= b;
    h[2]+= c;
    h[3]+= d;
    h[4]+= e;
    h[5]+= f;
    h[6]+= g;
    h[7]+= hh;
}

static void traa_detail_sha256_init(traa_detail_sha256_ctx* ctx) {
    static const uint32_t iv[8]= {0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u,
                                  0xa54ff53au, 0x510e527fu, 0x9b05688cu,
                                  0x1f83d9abu, 0x5be0cd19u};
    memcpy(ctx->h, iv, sizeof(iv));
    ctx->total= 0;
    ctx->len= 0;
}

static void traa_detail_sha256_update(traa_detail_sha256_ctx* ctx,
                                      const void* data, size_t len) {
    const unsigned char* p= (const unsigned char*)data;
    ctx->total+= (uint64_t)len;
    if (ctx->len) {
        size_t take= 64 - ctx->len < len ? 64 - ctx->len : len;
        memcpy(ctx->buf + ctx->len, p, take);
        ctx->len+= take;
        p+= take;
        len-= take;
        if (ctx->len == 64) {
            traa_detail_sha256_block(ctx->h, ctx->buf);
            ctx->len= 0;
        }
    }
    while (len >= 64) {
        traa_detail_sha256_block(ctx->h, p);
        p+= 64;
        len-= 64;
    }
    if (len) {
        memcpy(ctx->buf, p, len);
        ctx->len= len;
    }
}

static void traa_detail_sha256_final(traa_detail_sha256_ctx* ctx,
                                     unsigned char out[32]) {
    uint64_t bits= ctx->total * 8u;
    ctx->buf[ctx->len++]= 0x80;
    if (ctx->len > 56) {
        memset(ctx->buf + ctx->len, 0, 64 - ctx->len);
        traa_detail_sha256_block(ctx->h, ctx->buf);
        ctx->len= 0;
    }
    memset(ctx->buf + ctx->len, 0, 56 - ctx->len);
    traa_detail_put_be64(ctx->buf + 56, bits);
    traa_detail_sha256_block(ctx->h, ctx->buf);
    for (int i= 0; i < 8; i++)
        traa_detail_put_be32(out + (size_t)i * 4, ctx->h[i]);
    crypto_wipe(ctx, sizeof(*ctx));
}

static void traa_detail_sha256(const void* data, size_t len,
                               unsigned char out[32]) {
    traa_detail_sha256_ctx ctx;
    traa_detail_sha256_init(&ctx);
    if (len)
        traa_detail_sha256_update(&ctx, data, len);
    traa_detail_sha256_final(&ctx, out);
}

typedef struct {
    unsigned char ipad[64];
    unsigned char opad[64];
} traa_detail_hmac_ctx;

static void traa_detail_hmac_init(traa_detail_hmac_ctx* hm, const void* key,
                                  size_t key_len) {
    unsigned char kbuf[64];
    memset(kbuf, 0, sizeof(kbuf));
    if (key_len > 64)
        traa_detail_sha256(key, key_len, kbuf);
    else if (key_len)
        memcpy(kbuf, key, key_len);
    for (int i= 0; i < 64; i++) {
        hm->ipad[i]= (unsigned char)(kbuf[i] ^ 0x36u);
        hm->opad[i]= (unsigned char)(kbuf[i] ^ 0x5cu);
    }
    crypto_wipe(kbuf, sizeof(kbuf));
}

static void traa_detail_hmac_finish(const traa_detail_hmac_ctx* hm,
                                    traa_detail_sha256_ctx* inner_ctx,
                                    unsigned char out[32]) {
    unsigned char inner[32];
    traa_detail_sha256_final(inner_ctx, inner);
    traa_detail_sha256_ctx outer;
    traa_detail_sha256_init(&outer);
    traa_detail_sha256_update(&outer, hm->opad, 64);
    traa_detail_sha256_update(&outer, inner, 32);
    traa_detail_sha256_final(&outer, out);
    crypto_wipe(inner, sizeof(inner));
}

static void traa_detail_hmac_sha256(const void* key, size_t key_len,
                                    const void* msg, size_t msg_len,
                                    unsigned char out[32]) {
    traa_detail_hmac_ctx hm;
    traa_detail_hmac_init(&hm, key, key_len);
    traa_detail_sha256_ctx ctx;
    traa_detail_sha256_init(&ctx);
    traa_detail_sha256_update(&ctx, hm.ipad, 64);
    if (msg_len)
        traa_detail_sha256_update(&ctx, msg, msg_len);
    traa_detail_hmac_finish(&hm, &ctx, out);
    crypto_wipe(&hm, sizeof(hm));
}

static void traa_detail_hkdf_extract(const void* salt, size_t salt_len,
                                     const void* ikm, size_t ikm_len,
                                     unsigned char prk[32]) {
    static const unsigned char zero[32]= {0};
    traa_detail_hmac_sha256(salt && salt_len ? salt : zero,
                            salt && salt_len ? salt_len : 32, ikm, ikm_len,
                            prk);
}

static int traa_detail_hkdf_expand(const unsigned char prk[32],
                                   const void* info, size_t info_len,
                                   unsigned char* okm, size_t okm_len) {
    if (okm_len > 255u * 32u)
        return 0;
    traa_detail_hmac_ctx hm;
    traa_detail_hmac_init(&hm, prk, 32);
    unsigned char t[32];
    size_t tlen= 0, off= 0;
    for (unsigned char ctr= 1; off < okm_len; ctr++) {
        traa_detail_sha256_ctx ctx;
        traa_detail_sha256_init(&ctx);
        traa_detail_sha256_update(&ctx, hm.ipad, 64);
        if (tlen)
            traa_detail_sha256_update(&ctx, t, tlen);
        if (info_len)
            traa_detail_sha256_update(&ctx, info, info_len);
        traa_detail_sha256_update(&ctx, &ctr, 1);
        traa_detail_hmac_finish(&hm, &ctx, t);
        size_t take= okm_len - off > 32 ? 32 : okm_len - off;
        memcpy(okm + off, t, take);
        off+= take;
        tlen= 32;
    }
    crypto_wipe(t, sizeof(t));
    crypto_wipe(&hm, sizeof(hm));
    return 1;
}

static int traa_detail_b64_val(unsigned char c) {
    if (c >= 'A' && c <= 'Z')
        return c - 'A';
    if (c >= 'a' && c <= 'z')
        return c - 'a' + 26;
    if (c >= '0' && c <= '9')
        return c - '0' + 52;
    return c == '+' ? 62 : (c == '/' ? 63 : -1);
}

static size_t traa_detail_b64_encode(char* out, const unsigned char* raw,
                                     size_t len) {
    static const char tbl[]=
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t j= 0;
    for (size_t i= 0; i < len; i+= 3) {
        uint32_t v= (uint32_t)raw[i] << 16;
        if (i + 1 < len)
            v|= (uint32_t)raw[i + 1] << 8;
        if (i + 2 < len)
            v|= (uint32_t)raw[i + 2];
        out[j++]= tbl[(v >> 18) & 63];
        out[j++]= tbl[(v >> 12) & 63];
        out[j++]= (i + 1 < len) ? tbl[(v >> 6) & 63] : '=';
        out[j++]= (i + 2 < len) ? tbl[v & 63] : '=';
    }
    out[j]= '\0';
    return j;
}

static int traa_detail_b64_decode_into(const char* s, size_t len,
                                       unsigned char* out, size_t cap,
                                       size_t* outn) {
    if (!s || !len || (len & 3) || len > 96 * 1024)
        return 0;
    size_t pad= (size_t)(s[len - 1] == '=') + (size_t)(s[len - 2] == '=');
    size_t n= (len / 4) * 3 - pad;
    if (n > cap)
        return 0;
    size_t j= 0;
    for (size_t i= 0; i < len; i+= 4) {
        int last= (i + 4 == len);
        int a= traa_detail_b64_val((unsigned char)s[i]);
        int b= traa_detail_b64_val((unsigned char)s[i + 1]);
        int c= (last && pad >= 2 && s[i + 2] == '=')
                   ? 0
                   : traa_detail_b64_val((unsigned char)s[i + 2]);
        int d= (last && pad >= 1 && s[i + 3] == '=')
                   ? 0
                   : traa_detail_b64_val((unsigned char)s[i + 3]);
        if (a < 0 || b < 0 || c < 0 || d < 0 ||
            (last && pad == 2 && (b & 0x0f)) ||
            (last && pad == 1 && (c & 0x03)))
            return 0;
        uint32_t v= ((uint32_t)a << 18) | ((uint32_t)b << 12) |
                    ((uint32_t)c << 6) | (uint32_t)d;
        out[j++]= (unsigned char)(v >> 16);
        if (j < n)
            out[j++]= (unsigned char)(v >> 8);
        if (j < n)
            out[j++]= (unsigned char)v;
    }
    if (outn)
        *outn= n;
    return 1;
}

static unsigned char* traa_detail_b64_decode(const char* s, size_t len,
                                             size_t* outn) {
    if (!s || !len || (len & 3) || len > 96 * 1024)
        return NULL;
    size_t pad= (size_t)(s[len - 1] == '=') + (size_t)(s[len - 2] == '=');
    size_t n= (len / 4) * 3 - pad;
    unsigned char* raw= (unsigned char*)TRAA_MALLOC(n ? n : 1);
    if (!raw)
        return NULL;
    if (!traa_detail_b64_decode_into(s, len, raw, n, outn)) {
        TRAA_FREE(raw);
        return NULL;
    }
    return raw;
}

static int traa_detail_decode_fixed(const char* s, size_t len,
                                    unsigned char* out, size_t want) {
    size_t n= 0;
    return traa_detail_b64_decode_into(s, len, out, want, &n) && n == want;
}

static int traa_detail_decode_key32(const char* s, size_t len,
                                    unsigned char key[32]) {
    return traa_detail_decode_fixed(s, len, key, 32);
}

typedef struct {
    unsigned char key[32];
    unsigned char base_nonce[12];
    unsigned char exporter_secret[32];
    uint64_t seq;
} traa_detail_hpke_ctx;

static int traa_detail_hpke_extract(const unsigned char* suite, size_t slen,
                                    const unsigned char* salt, size_t salt_len,
                                    const char* label, const unsigned char* ikm,
                                    size_t ikm_len, unsigned char prk[32]) {
    size_t llen= strlen(label), total= 7 + slen + llen + ikm_len;
    unsigned char stack[256];
    unsigned char* buf=
        total <= sizeof(stack) ? stack : (unsigned char*)TRAA_MALLOC(total);
    if (!buf)
        return 0;
    memcpy(buf, "HPKE-v1", 7);
    memcpy(buf + 7, suite, slen);
    memcpy(buf + 7 + slen, label, llen);
    if (ikm_len)
        memcpy(buf + 7 + slen + llen, ikm, ikm_len);
    traa_detail_hkdf_extract(salt, salt_len, buf, total, prk);
    crypto_wipe(buf, total);
    if (buf != stack)
        TRAA_FREE(buf);
    return 1;
}

static int traa_detail_hpke_expand(const unsigned char* suite, size_t slen,
                                   const unsigned char prk[32],
                                   const char* label, const unsigned char* info,
                                   size_t info_len, unsigned char* out,
                                   size_t L) {
    size_t llen= strlen(label), total= 2 + 7 + slen + llen + info_len;
    unsigned char stack[256];
    unsigned char* buf=
        total <= sizeof(stack) ? stack : (unsigned char*)TRAA_MALLOC(total);
    if (!buf)
        return 0;
    buf[0]= (unsigned char)(L >> 8);
    buf[1]= (unsigned char)(L & 0xff);
    memcpy(buf + 2, "HPKE-v1", 7);
    memcpy(buf + 9, suite, slen);
    memcpy(buf + 9 + slen, label, llen);
    if (info_len)
        memcpy(buf + 9 + slen + llen, info, info_len);
    int ok= traa_detail_hkdf_expand(prk, buf, total, out, L);
    crypto_wipe(buf, total);
    if (buf != stack)
        TRAA_FREE(buf);
    return ok;
}

static int traa_detail_hpke_schedule(traa_detail_hpke_ctx* ctx,
                                     const unsigned char ss[32],
                                     const unsigned char* info,
                                     size_t info_len) {
    static const unsigned char suite[10]= {'H',  'P',  'K',  'E',  0x00,
                                           0x20, 0x00, 0x01, 0x00, 0x03};
    unsigned char ks[65], secret[32];
    ks[0]= 0x00;
    int ok= traa_detail_hpke_extract(suite, 10, NULL, 0, "psk_id_hash", NULL, 0,
                                     ks + 1) &&
            traa_detail_hpke_extract(suite, 10, NULL, 0, "info_hash", info,
                                     info_len, ks + 33) &&
            traa_detail_hpke_extract(suite, 10, ss, 32, "secret", NULL, 0,
                                     secret) &&
            traa_detail_hpke_expand(suite, 10, secret, "key", ks, 65, ctx->key,
                                    32) &&
            traa_detail_hpke_expand(suite, 10, secret, "base_nonce", ks, 65,
                                    ctx->base_nonce, 12) &&
            traa_detail_hpke_expand(suite, 10, secret, "exp", ks, 65,
                                    ctx->exporter_secret, 32);
    ctx->seq= 0;
    crypto_wipe(ks, sizeof(ks));
    crypto_wipe(secret, sizeof(secret));
    return ok;
}

static int traa_detail_hpke_setup_sender(traa_detail_hpke_ctx* ctx,
                                         unsigned char enc[32],
                                         const unsigned char pkR[32],
                                         const unsigned char* info,
                                         size_t info_len) {
    static const unsigned char kem[5]= {'K', 'E', 'M', 0x00, 0x20};
    static const unsigned char zero[32]= {0};
    unsigned char ikm[32], prk[32], skE[32], dh[32], kctx[64], ss[32];
    int ok=
        traa_detail_random_bytes(ikm, 32) &&
        traa_detail_hpke_extract(kem, 5, NULL, 0, "dkp_prk", ikm, 32, prk) &&
        traa_detail_hpke_expand(kem, 5, prk, "sk", NULL, 0, skE, 32);
    if (ok) {
        crypto_x25519_public_key(enc, skE);
        crypto_x25519(dh, skE, pkR);
        ok= crypto_verify32(enc, zero) != 0 && crypto_verify32(dh, zero) != 0;
    }
    if (ok) {
        memcpy(kctx, enc, 32);
        memcpy(kctx + 32, pkR, 32);
        ok= traa_detail_hpke_extract(kem, 5, NULL, 0, "eae_prk", dh, 32, prk) &&
            traa_detail_hpke_expand(kem, 5, prk, "shared_secret", kctx, 64, ss,
                                    32) &&
            traa_detail_hpke_schedule(ctx, ss, info, info_len);
    }
    crypto_wipe(ikm, sizeof(ikm));
    crypto_wipe(prk, sizeof(prk));
    crypto_wipe(skE, sizeof(skE));
    crypto_wipe(dh, sizeof(dh));
    crypto_wipe(kctx, sizeof(kctx));
    crypto_wipe(ss, sizeof(ss));
    return ok;
}

static int traa_detail_hpke_seal(traa_detail_hpke_ctx* ctx,
                                 const unsigned char* pt, size_t len,
                                 unsigned char* ct) {
    if (ctx->seq == UINT64_MAX)
        return 0;
    unsigned char nonce[12];
    memcpy(nonce, ctx->base_nonce, 12);
    uint64_t seq= ctx->seq++;
    for (int i= 11; i >= 4; i--, seq>>= 8)
        nonce[i]^= (unsigned char)(seq & 0xff);
    crypto_aead_ctx aead;
    crypto_aead_init_ietf(&aead, ctx->key, nonce);
    crypto_aead_write(&aead, ct, ct + len, NULL, 0, pt, len);
    crypto_wipe(&aead, sizeof(aead));
    crypto_wipe(nonce, sizeof(nonce));
    return 1;
}

static int traa_detail_hpke_export(const traa_detail_hpke_ctx* ctx,
                                   const unsigned char* ec, size_t ec_len,
                                   unsigned char* out, size_t L) {
    static const unsigned char suite[10]= {'H',  'P',  'K',  'E',  0x00,
                                           0x20, 0x00, 0x01, 0x00, 0x03};
    return traa_detail_hpke_expand(suite, 10, ctx->exporter_secret, "sec", ec,
                                   ec_len, out, L);
}

static void traa_detail_hex_encode(const unsigned char* raw, size_t len,
                                   char* out) {
    static const char hex[]= "0123456789abcdef";
    for (size_t i= 0; i < len; i++) {
        out[i * 2]= hex[raw[i] >> 4];
        out[i * 2 + 1]= hex[raw[i] & 0x0f];
    }
    out[len * 2]= '\0';
}

TRAA_API void traa_cleanse(void* ptr, size_t len) {
    if (ptr && len)
        crypto_wipe(ptr, len);
}

TRAA_API int traa_hash_region(const void* addr, size_t len, char out[65]) {
    if (!addr || !len || !out)
        return 0;
    unsigned char d[32];
    traa_detail_sha256(addr, len, d);
    traa_detail_hex_encode(d, 32, out);
    crypto_wipe(d, sizeof(d));
    return 1;
}

#endif
