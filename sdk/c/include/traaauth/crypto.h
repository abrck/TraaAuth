#ifndef TRAAAUTH_CRYPTO_H
#define TRAAAUTH_CRYPTO_H

#include "json.h"
#include "state.h"
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/hpke.h>
#include <stdint.h>
#include <stdio.h>

static inline unsigned char* traa_detail_unbase64(const char* s, size_t* n) {
    size_t len= s ? strlen(s) : 0;
    if (!len || len % 4 || len > 96 * 1024)
        return NULL;
    unsigned char *raw= (unsigned char*)malloc(len),
                  *canonical= (unsigned char*)malloc(len + 1);
    int count= raw && canonical
                   ? EVP_DecodeBlock(raw, (const unsigned char*)s, (int)len)
                   : -1;
    if (count >= 3) {
        count-= (s[len - 1] == '=') + (s[len - 2] == '=');
        if (EVP_EncodeBlock(canonical, raw, count) == (int)len &&
            memcmp(canonical, s, len) == 0) {
            free(canonical);
            *n= (size_t)count;
            return raw;
        }
    }
    free(raw);
    free(canonical);
    return NULL;
}

static inline int traa_detail_decode_key(const char* s, unsigned char key[32]) {
    size_t n= 0;
    unsigned char* raw= traa_detail_unbase64(s, &n);
    if (n == 32)
        memcpy(key, raw, n);
    free(raw);
    return n == 32;
}

static inline int traa_detail_verify_offer(traa_detail_wire* wire,
                                           json_object* offer) {
    unsigned char pub[32];
    json_object* expires= traa_detail_field(offer, "expires");
    int64_t end= json_object_get_int64(expires);
    if (!json_object_is_type(expires, json_type_int) || end <= time(NULL) ||
        !traa_detail_decode_key(traa_detail_text_field(offer, "key"), pub))
        return 0;
    /* 签名原文中的分隔符是一个零字节。 */
    unsigned char msg[sizeof("TraaAuth/3 signing") + 32 + 24]=
        "TraaAuth/3 signing";
    size_t off= sizeof("TraaAuth/3 signing");
    memcpy(msg + off, pub, 32);
    off+= 32;
    int digits= snprintf((char*)msg + off, 24, "%lld", (long long)end);
    size_t n= 0;
    unsigned char* sig=
        traa_detail_unbase64(traa_detail_text_field(offer, "signature"), &n);
    EVP_PKEY* pin=
        EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, NULL, wire->pin, 32);
    EVP_MD_CTX* ctx= EVP_MD_CTX_new();
    int ok= ctx && pin && n == 64 && digits > 0 &&
            EVP_DigestVerifyInit(ctx, NULL, NULL, NULL, pin) == 1 &&
            EVP_DigestVerify(ctx, sig, n, msg, off + (size_t)digits) == 1;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(pin);
    free(sig);
    if (ok) {
        memcpy(wire->receiver, pub, 32);
    }
    return ok;
}

static inline json_object* traa_detail_encoded(const unsigned char* raw,
                                               size_t len) {
    unsigned char* s= (unsigned char*)malloc(4 * ((len + 2) / 3) + 1);
    if (!s)
        return NULL;
    int n= EVP_EncodeBlock(s, raw, (int)len);
    json_object* v= json_object_new_string_len((char*)s, n);
    free(s);
    return v;
}

static inline OSSL_HPKE_CTX* traa_detail_seal_login(const unsigned char key[32],
                                                    const char* text,
                                                    json_object* envelope) {
    const OSSL_HPKE_SUITE suite= {OSSL_HPKE_KEM_ID_X25519,
                                  OSSL_HPKE_KDF_ID_HKDF_SHA256,
                                  OSSL_HPKE_AEAD_ID_CHACHA_POLY1305};
    static const unsigned char info[]= "TraaAuth/3 login";
    OSSL_HPKE_CTX* ctx= OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite,
                                          OSSL_HPKE_ROLE_SENDER, NULL, NULL);
    unsigned char enc[32];
    size_t enclen= sizeof(enc), len= strlen(text), size= len + 16;
    unsigned char* cipher= (unsigned char*)malloc(size);
    int ok= ctx && cipher &&
            OSSL_HPKE_encap(ctx, enc, &enclen, key, 32, info,
                            sizeof(info) - 1) == 1 &&
            OSSL_HPKE_seal(ctx, cipher, &size, NULL, 0,
                           (const unsigned char*)text, len) == 1;
    if (ok) {
        json_object_object_add(envelope, "key", traa_detail_encoded(key, 32));
        json_object_object_add(envelope, "enc",
                               traa_detail_encoded(enc, enclen));
        json_object_object_add(envelope, "body",
                               traa_detail_encoded(cipher, size));
        ok= traa_detail_field(envelope, "key") &&
            traa_detail_field(envelope, "enc") &&
            traa_detail_field(envelope, "body");
    }
    free(cipher);
    if (ok)
        return ctx;
    OSSL_HPKE_CTX_free(ctx);
    return NULL;
}

static const unsigned char traa_detail_c2s[]= "TraaAuth/3 c2s",
                           traa_detail_s2c[]= "TraaAuth/3 s2c";

static inline int traa_detail_keys(traa_detail_wire* wire, OSSL_HPKE_CTX* ctx) {
    wire->tx= wire->rx= 0;
    return ctx &&
           OSSL_HPKE_export(ctx, wire->tx_key, 32, traa_detail_c2s,
                            sizeof(traa_detail_c2s) - 1) == 1 &&
           OSSL_HPKE_export(ctx, wire->rx_key, 32, traa_detail_s2c,
                            sizeof(traa_detail_s2c) - 1) == 1;
}

/* direction 0 为 c2s、1 为 s2c，对应密钥槽 tx/rx；encrypt 决定封帧还是开帧。
 * 长度不含标签。方向各自计数，失败后整条连接必须丢弃。 */
static inline int traa_detail_cipher(traa_detail_wire* wire, int direction,
                                     int encrypt, unsigned char* buf, int len) {
    uint64_t* counter= direction ? &wire->rx : &wire->tx;
    if (*counter == UINT64_MAX)
        return 0;
    uint64_t seq= (*counter)++;
    unsigned char nonce[12]= {0};
    for (int i= 11; i >= 4; i--, seq>>= 8)
        nonce[i]= (unsigned char)seq;
    const unsigned char* key= direction ? wire->rx_key : wire->tx_key;
    const unsigned char* aad= direction ? traa_detail_s2c : traa_detail_c2s;
    EVP_CIPHER_CTX* ctx= EVP_CIPHER_CTX_new();
    int n= 0, tail= 0;
    int ok=
        ctx &&
        EVP_CipherInit_ex(ctx, EVP_chacha20_poly1305(), NULL, key, nonce,
                          encrypt) == 1 &&
        (encrypt ||
         EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_TAG, 16, buf + len) == 1) &&
        EVP_CipherUpdate(ctx, NULL, &n, aad, (int)strlen((const char*)aad)) ==
            1 &&
        EVP_CipherUpdate(ctx, buf, &n, buf, len) == 1 &&
        EVP_CipherFinal_ex(ctx, buf + n, &tail) == 1 && n + tail == len &&
        (!encrypt ||
         EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_GET_TAG, 16, buf + len) == 1);
    EVP_CIPHER_CTX_free(ctx);
    return ok;
}

#endif
