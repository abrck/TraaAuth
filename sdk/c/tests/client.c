#define TRAAAUTH_IMPLEMENTATION
#include "traaauth.h"
#include <stdio.h>
#include <string.h>

#define CHECK(v)                                                               \
    do {                                                                       \
        if (!(v)) {                                                            \
            fprintf(stderr, "failed at line %d\n", __LINE__);                  \
            return 1;                                                          \
        }                                                                      \
    } while (0)

int register_version(traa_client* client, traa_handler_fn fn);

static const char* echo_cb(const char* params, void* user) {
    (void)user;
    return params;
}
static const char* notice_cb(const char* params, void* user) {
    if (!strcmp(params, "{}"))
        (*(int*)user)++;
    return "{}";
}
static const char* version_cb(const char* params, void* user) {
    (void)params;
    return (const char*)user;
}

static int hex_decode(const char* hex, unsigned char* out, size_t out_len) {
    if (strlen(hex) != out_len * 2)
        return 0;
    for (size_t i= 0; i < out_len; i++) {
        unsigned hi= 0, lo= 0;
        char c1= hex[i * 2], c2= hex[i * 2 + 1];
        if (c1 >= '0' && c1 <= '9')
            hi= (unsigned)(c1 - '0');
        else if (c1 >= 'a' && c1 <= 'f')
            hi= (unsigned)(c1 - 'a' + 10);
        else
            return 0;
        if (c2 >= '0' && c2 <= '9')
            lo= (unsigned)(c2 - '0');
        else if (c2 >= 'a' && c2 <= 'f')
            lo= (unsigned)(c2 - 'a' + 10);
        else
            return 0;
        out[i]= (unsigned char)((hi << 4) | lo);
    }
    return 1;
}

static int hpke_open_test(const unsigned char enc[32],
                          const unsigned char skR[32],
                          const unsigned char pkR[32],
                          const unsigned char* info, size_t info_len,
                          const unsigned char* ct, size_t ct_len,
                          unsigned char* pt, traa_hpke_ctx* out_ctx) {
    static const unsigned char kem[5]= {'K', 'E', 'M', 0x00, 0x20};
    unsigned char dh[32], prk[32], kctx[64], ss[32];
    crypto_x25519(dh, skR, enc);
    memcpy(kctx, enc, 32);
    memcpy(kctx + 32, pkR, 32);
    if (!traa_hpke_extract(kem, 5, NULL, 0, "eae_prk", dh, 32, prk) ||
        !traa_hpke_expand(kem, 5, prk, "shared_secret", kctx, 64, ss, 32) ||
        !traa_hpke_schedule(out_ctx, ss, info, info_len))
        return 0;
    crypto_aead_ctx aead;
    crypto_aead_init_ietf(&aead, out_ctx->key, out_ctx->base_nonce);
    return crypto_aead_read(&aead, pt, ct + ct_len - 16, NULL, 0, ct,
                            ct_len - 16) == 0;
}

static int make_signed_offer(const unsigned char sk[64],
                             const unsigned char pub[32], long long expires,
                             char* out, size_t cap) {
    unsigned char msg[sizeof("TraaAuth/3 signing") + 32 + 24]=
        "TraaAuth/3 signing";
    size_t off= sizeof("TraaAuth/3 signing");
    memcpy(msg + off, pub, 32);
    off+= 32;
    int digits= snprintf((char*)msg + off, 24, "%lld", expires);
    if (digits <= 0)
        return 0;
    unsigned char sig[64];
    crypto_ed25519_sign(sig, sk, msg, off + (size_t)digits);
    char k64[64], s64[128], exp_s[32];
    traa_b64_encode(k64, pub, 32);
    traa_b64_encode(s64, sig, 64);
    snprintf(exp_s, sizeof(exp_s), "%lld", expires);
    int n=
        mjson_snprintf(out, cap, "{\"key\":%Q,\"signature\":%Q,\"expires\":%s}",
                       k64, s64, exp_s);
    return n > 0 && (size_t)n < cap;
}

static int crypto_cases(void) {
    unsigned char a_sk[32], a_pk[32], b_sk[32], b_pk[32], ss1[32], ss2[32],
        exp_apk[32], exp_bpk[32], exp_ss[32];
    CHECK(hex_decode("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51"
                     "db92c2a",
                     a_sk, 32));
    CHECK(hex_decode("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98ea"
                     "a9b4e6a",
                     exp_apk, 32));
    CHECK(hex_decode("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27f"
                     "f88e0eb",
                     b_sk, 32));
    CHECK(hex_decode("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146"
                     "f882b4f",
                     exp_bpk, 32));
    CHECK(hex_decode("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1"
                     "e161742",
                     exp_ss, 32));
    crypto_x25519_public_key(a_pk, a_sk);
    crypto_x25519_public_key(b_pk, b_sk);
    crypto_x25519(ss1, a_sk, b_pk);
    crypto_x25519(ss2, b_sk, a_pk);
    CHECK(!memcmp(a_pk, exp_apk, 32) && !memcmp(b_pk, exp_bpk, 32) &&
          !memcmp(ss1, exp_ss, 32) && !memcmp(ss2, exp_ss, 32));

    unsigned char seed[32], pk[32], sk[64], sig[64], exp_pk[32], exp_sig[64];
    CHECK(hex_decode("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031"
                     "cae7f60",
                     seed, 32));
    CHECK(hex_decode("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f"
                     "707511a",
                     exp_pk, 32));
    CHECK(hex_decode("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e0652"
                     "2490155"
                     "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438"
                     "e7a100b",
                     exp_sig, 64));
    crypto_ed25519_key_pair(sk, pk, seed);
    CHECK(!memcmp(pk, exp_pk, 32));
    crypto_ed25519_sign(sig, sk, (const unsigned char*)"", 0);
    CHECK(!memcmp(sig, exp_sig, 64));
    CHECK(crypto_ed25519_check(sig, pk, (const unsigned char*)"", 0) == 0);
    sig[0]^= 1;
    CHECK(crypto_ed25519_check(sig, pk, (const unsigned char*)"", 0) != 0);

    unsigned char key[32], nonce[12], aad[12], exp_tag[16], tag[16];
    CHECK(hex_decode("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9"
                     "c9d9e9f",
                     key, 32));
    CHECK(hex_decode("070000004041424344454647", nonce, 12));
    CHECK(hex_decode("50515253c0c1c2c3c4c5c6c7", aad, 12));
    CHECK(hex_decode("1ae10b594f09e26a7e902ecbd0600691", exp_tag, 16));
    const char* pt=
        "Ladies and Gentlemen of the class of '99: If I could offer you only "
        "one tip for the future, sunscreen would be it.";
    size_t plen= strlen(pt);
    unsigned char ct[128], dec[128];
    crypto_aead_ctx aead;
    crypto_aead_init_ietf(&aead, key, nonce);
    crypto_aead_write(&aead, ct, tag, aad, sizeof(aad),
                      (const unsigned char*)pt, plen);
    CHECK(!memcmp(tag, exp_tag, 16));
    crypto_aead_init_ietf(&aead, key, nonce);
    CHECK(crypto_aead_read(&aead, dec, tag, aad, sizeof(aad), ct, plen) == 0 &&
          !memcmp(dec, pt, plen));
    tag[0]^= 1;
    crypto_aead_init_ietf(&aead, key, nonce);
    CHECK(crypto_aead_read(&aead, dec, tag, aad, sizeof(aad), ct, plen) != 0);

    size_t n= 0;
    unsigned char* raw= traa_b64_decode("TQ==", 4, &n);
    CHECK(raw && n == 1 && raw[0] == 'M');
    TRAA_FREE(raw);
    CHECK(!traa_b64_decode("AB==", 4, &n) && !traa_b64_decode("A A=", 4, &n) &&
          !traa_b64_decode("AAA", 3, &n) && !traa_b64_decode("", 0, &n));

    unsigned char s2[32], pin[32], sk2[64];
    CHECK(traa_random_bytes(s2, 32));
    crypto_ed25519_key_pair(sk2, pin, s2);
    traa_wire w;
    memset(&w, 0, sizeof(w));
    memcpy(w.pin, pin, 32);
    char offer[512];
    CHECK(make_signed_offer(sk2, pin, (long long)time(NULL) + 60, offer,
                            sizeof(offer)));
    CHECK(traa_verify_offer(&w, offer, (int)strlen(offer)) &&
          !memcmp(w.receiver, pin, 32));
    CHECK(make_signed_offer(sk2, pin, (long long)time(NULL) - 1, offer,
                            sizeof(offer)));
    CHECK(!traa_verify_offer(&w, offer, (int)strlen(offer)));

    unsigned char rsk[32], rpk[32], enc[32];
    CHECK(traa_random_bytes(rsk, 32));
    crypto_x25519_public_key(rpk, rsk);
    const char* login= "{\"version\":3}";
    static const unsigned char info[]= "TraaAuth/3 login";
    traa_hpke_ctx snd, rcv;
    unsigned char sealed[64], opened[64];
    CHECK(traa_hpke_setup_sender(&snd, enc, rpk, info, sizeof(info) - 1));
    CHECK(traa_hpke_seal(&snd, (const unsigned char*)login, strlen(login),
                         sealed));
    CHECK(hpke_open_test(enc, rsk, rpk, info, sizeof(info) - 1, sealed,
                         strlen(login) + 16, opened, &rcv));
    CHECK(!memcmp(opened, login, strlen(login)));
    sealed[0]^= 1;
    traa_hpke_ctx rcv2;
    CHECK(!hpke_open_test(enc, rsk, rpk, info, sizeof(info) - 1, sealed,
                          strlen(login) + 16, opened, &rcv2));

    CHECK(traa_hpke_export(&snd, traa_aad_c2s, sizeof(traa_aad_c2s) - 1,
                           w.tx_key, 32));
    CHECK(traa_hpke_export(&snd, traa_aad_s2c, sizeof(traa_aad_s2c) - 1,
                           w.rx_key, 32));
    traa_wire peer;
    memset(&peer, 0, sizeof(peer));
    CHECK(traa_hpke_export(&rcv, traa_aad_c2s, sizeof(traa_aad_c2s) - 1,
                           peer.tx_key, 32));
    CHECK(traa_hpke_export(&rcv, traa_aad_s2c, sizeof(traa_aad_s2c) - 1,
                           peer.rx_key, 32));
    unsigned char frame[64];
    memcpy(frame, "hello aead", 10);
    CHECK(traa_wire_cipher(&w, 0, 1, frame, 10));
    CHECK(traa_wire_cipher(&peer, 0, 0, frame, 10) &&
          !memcmp(frame, "hello aead", 10));
    return 0;
}

static int json_and_protocol_cases(traa_client* c) {
    const char* sample=
        "{\"msg\":\"卡密已停用\",\"count\":42,\"ok\":true,\"nested\":{\"k\":"
        "\"v\"}}";
    char sbuf[64];
    int64_t iv= 0;
    bool bv= false;
    CHECK(traa_json_str(sample, "$.msg", sbuf, sizeof(sbuf)) > 0 &&
          !strcmp(sbuf, "卡密已停用"));
    CHECK(traa_json_str(sample, "$.nested.k", sbuf, sizeof(sbuf)) == 1 &&
          !strcmp(sbuf, "v"));
    CHECK(traa_json_int(sample, "$.count", &iv) && iv == 42);
    CHECK(traa_json_bool(sample, "$.ok", &bv) && bv == true);
    CHECK(!traa_json_bool("{\"ok\":\"true\"}", "$.ok", &bv));
    CHECK(!traa_json_bool("{\"ok\":1}", "$.ok", &bv));

    const char bad1[]= "{\"a\":1} x";
    const char bad2[]= "{\"a\":1}\0x";
    const char bad3[]= "{\"a\":1}\0";
    const char bad4[]= "{\"a\":NaN}";
    const char bad5[]= "{\"a\":Infinity}";
    const char bad6[]= "{\"a\":1e999}";
    const char bad7[]= "{\"a\":\"\xff\"}";
    CHECK(!traa_json_valid_object(bad1, sizeof(bad1) - 1));
    CHECK(!traa_json_valid_object(bad2, sizeof(bad2) - 1));
    CHECK(!traa_json_valid_object(bad3, sizeof(bad3) - 1));
    CHECK(!traa_json_valid_object(bad4, sizeof(bad4) - 1));
    CHECK(!traa_json_valid_object(bad5, sizeof(bad5) - 1));
    CHECK(!traa_json_valid_object(bad6, sizeof(bad6) - 1));
    CHECK(!traa_json_valid_object(bad7, sizeof(bad7) - 1));
    CHECK(traa_json_valid_object("{\"a\":1} \t\r\n", 11));
    CHECK(traa_json_valid_object(sample, strlen(sample)));

    int64_t dup= 0;
    const char* dups= "{\"a\":1,\"a\":2}";
    CHECK(traa_json_obj_i64(dups, (int)strlen(dups), "a", &dup) && dup == 2);

    const char* closed= "{\"type\":\"closed\",\"status\":403,\"error\":\"x\"}";
    CHECK(traa_handle_message(c, closed, (int)strlen(closed)) == 403);
    const char* closed_bad= "{\"type\":\"closed\",\"status\":200}";
    CHECK(traa_handle_message(c, closed_bad, (int)strlen(closed_bad)) ==
          TRAA_VERIFY);
    const char* non_hex= "{\"type\":\"verify\",\"challenge\":\"zz\"}";
    CHECK(traa_handle_message(c, non_hex, (int)strlen(non_hex)) == TRAA_VERIFY);

    CHECK(traa_on(c, "9bad", echo_cb, NULL) == TRAA_INVALID);
    CHECK(traa_on(c, "version", echo_cb, NULL) == TRAA_OK);
    CHECK(register_version(c, NULL) == TRAA_INVALID);
    CHECK(!strcmp(traa_last_error(c), traa_strerror(TRAA_INVALID)));
    CHECK(register_version(c, version_cb) == TRAA_OK && !*traa_last_error(c));

    int notices= 0;
    CHECK(traa_on(c, "notice", notice_cb, &notices) == TRAA_OK);
    const char* batch=
        "{\"type\":\"batch\",\"items\":["
        "{\"type\":\"notify\",\"method\":\"notice\",\"params\":{}},"
        "{\"type\":\"notify\",\"method\":\"unknown\",\"params\":{}},"
        "{\"type\":\"notify\",\"method\":\"notice\",\"params\":{}}]}";
    traa_a64_store(&c->deadline, traa_now_ms() + 5000);
    CHECK(traa_handle_message(c, batch, (int)strlen(batch)) == TRAA_OK &&
          notices == 2);
    traa_a64_store(&c->deadline, 0);

    char* out= NULL;
    CHECK(traa_call(c, "test", "{}", &out) == TRAA_SESSION && !out);
    CHECK(traa_call(c, "test", "{\"session\":null}", &out) == TRAA_INVALID);
    CHECK(traa_call(c, "confirm", NULL, &out) == TRAA_INVALID);
    CHECK(traa_call(c, "test", "[]", &out) == TRAA_INVALID);
    char oversized[16386]= "{\"x\":\"";
    memset(oversized + 6, 'a', 16377);
    oversized[16383]= '"';
    oversized[16384]= '}';
    oversized[16385]= 0;
    traa_a64_store(&c->deadline, traa_now_ms() + 5000);
    CHECK(traa_call(c, "test", oversized, &out) == TRAA_INVALID && !out);
    traa_a64_store(&c->deadline, 0);
    return 0;
}

int main(void) {
    int err= 0;
    traa_config cfg= {
        .url= "http://example.test:8081",
        .app_id= "00000000-0000-0000-0000-000000000000",
        .public_key= "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    };
    traa_config bad_https= cfg;
    bad_https.url= "https://example.test";
    CHECK(traa_create(&bad_https, &err) == NULL && err == TRAA_INVALID);

    traa_client* c= traa_create(&cfg, &err);
    CHECK(c != NULL && err == TRAA_OK && !traa_authorized(c));
    CHECK(!*traa_last_error(c));
    CHECK(!strcmp(traa_last_error(NULL), traa_strerror(TRAA_INVALID)));

    if (json_and_protocol_cases(c))
        return 1;
    CHECK(traa_logout(c) == TRAA_OK);
    traa_destroy(c);

    cfg.public_key= "invalid";
    CHECK(traa_create(&cfg, &err) == NULL && err == TRAA_INVALID);
    if (crypto_cases())
        return 1;

    puts("C11 stb/sokol SDK: mjson, Monocypher RFC vectors, HPKE, multi-TU "
         "and lifecycle OK");
    return 0;
}
