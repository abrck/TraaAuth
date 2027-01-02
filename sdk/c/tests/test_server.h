#ifndef TRAAAUTH_TEST_SERVER_H
#define TRAAAUTH_TEST_SERVER_H

static unsigned char* test_b64_decode(const char* s, size_t len, size_t* outn) {
    if (!s || !len || (len & 3) || len > TRAA_DETAIL_FRAME_MAX)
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

static int test_make_signed_offer(const unsigned char sk[64],
                                  const unsigned char pub[32],
                                  long long expires, char* out, size_t cap) {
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
    traa_detail_b64_encode(k64, pub, 32);
    traa_detail_b64_encode(s64, sig, 64);
    snprintf(exp_s, sizeof(exp_s), "%lld", expires);
    int n=
        mjson_snprintf(out, cap, "{\"key\":%Q,\"signature\":%Q,\"expires\":%s}",
                       k64, s64, exp_s);
    return n > 0 && (size_t)n < cap;
}

static int test_hpke_open(const unsigned char enc[32],
                          const unsigned char skR[32],
                          const unsigned char pkR[32],
                          const unsigned char* info, size_t info_len,
                          const unsigned char* ct, size_t ct_len,
                          unsigned char* pt, traa_detail_hpke_ctx* out_ctx) {
    static const unsigned char kem[5]= {'K', 'E', 'M', 0x00, 0x20};
    unsigned char dh[32], prk[32], kctx[64], ss[32];
    crypto_x25519(dh, skR, enc);
    memcpy(kctx, enc, 32);
    memcpy(kctx + 32, pkR, 32);
    if (!traa_detail_hpke_extract(kem, 5, NULL, 0, "eae_prk", dh, 32, prk) ||
        !traa_detail_hpke_expand(kem, 5, prk, "shared_secret", kctx, 64, ss,
                                 32) ||
        !traa_detail_hpke_schedule(out_ctx, ss, info, info_len))
        return 0;
    crypto_aead_ctx aead;
    crypto_aead_init_ietf(&aead, out_ctx->key, out_ctx->base_nonce);
    return crypto_aead_read(&aead, pt, ct + ct_len - 16, NULL, 0, ct,
                            ct_len - 16) == 0;
}

#if defined(TRAA_TEST_MOCK_SERVER) && !defined(_WIN32)
#include <arpa/inet.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

static void test_sleep_ms(long ms) {
    struct timespec w= {ms / 1000, (ms % 1000) * 1000000L};
    nanosleep(&w, NULL);
}

static int test_read_all(int fd, unsigned char* p, size_t n) {
    while (n) {
        ssize_t g= read(fd, p, n);
        if (g <= 0)
            return 0;
        p+= g;
        n-= (size_t)g;
    }
    return 1;
}

static int test_write_all(int fd, const void* d, size_t n) {
    const unsigned char* p= (const unsigned char*)d;
    while (n) {
        ssize_t s= send(fd, p, n, MSG_NOSIGNAL);
        if (s <= 0)
            return 0;
        p+= s;
        n-= (size_t)s;
    }
    return 1;
}

static int test_send_frame(int fd, traa_detail_wire* w, int sealed,
                           const char* json) {
    size_t n= strlen(json), len= n + (sealed ? 16 : 0);
    unsigned char* buf= (unsigned char*)malloc(4 + len);
    if (!buf)
        return 0;
    traa_detail_put_be32(buf, (uint32_t)len);
    memcpy(buf + 4, json, n);
    int ok= (!sealed || traa_detail_wire_cipher(w, 1, 1, buf + 4, n)) &&
            test_write_all(fd, buf, 4 + len);
    free(buf);
    return ok;
}

static char* test_recv_frame(int fd, traa_detail_wire* w, int sealed) {
    unsigned char h[4];
    if (!test_read_all(fd, h, 4))
        return NULL;
    size_t len= traa_detail_be32(h);
    if (!len || len > TRAA_DETAIL_FRAME_MAX || (sealed && len <= 16))
        return NULL;
    unsigned char* buf= (unsigned char*)malloc(len + 1);
    if (!buf || !test_read_all(fd, buf, len)) {
        free(buf);
        return NULL;
    }
    if (sealed) {
        len-= 16;
        if (!traa_detail_wire_cipher(w, 0, 0, buf, len)) {
            free(buf);
            return NULL;
        }
    }
    buf[len]= '\0';
    return (char*)buf;
}

static char* test_server_handshake(int fd, traa_detail_wire* wire,
                                   const unsigned char signer_sk[64],
                                   const unsigned char receiver_sk[32],
                                   const unsigned char receiver_pub[32]) {
    memset(wire, 0, sizeof(*wire));
    char hdr[1024];
    size_t sz= 0;
    while (sz + 1 < sizeof(hdr)) {
        unsigned char c;
        if (!test_read_all(fd, &c, 1))
            return NULL;
        hdr[sz++]= (char)c;
        if (sz >= 4 && !memcmp(hdr + sz - 4, "\r\n\r\n", 4))
            break;
    }
    static const char up[]=
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: "
        "traaauth/3\r\n\r\n";
    char offer[512];
    if (!test_write_all(fd, up, sizeof(up) - 1) ||
        !test_make_signed_offer(signer_sk, receiver_pub,
                                (long long)time(NULL) + 60, offer,
                                sizeof(offer)) ||
        !test_send_frame(fd, wire, 0, offer))
        return NULL;

    char* env= test_recv_frame(fd, wire, 0);
    if (!env)
        return NULL;
    char enc64[128], body64[8192];
    int ok_env= traa_json_str(env, "$.enc", enc64, sizeof(enc64)) > 0 &&
                traa_json_str(env, "$.body", body64, sizeof(body64)) > 0;
    free(env);
    if (!ok_env)
        return NULL;
    size_t encl= 0, bodyl= 0;
    unsigned char* enc= test_b64_decode(enc64, strlen(enc64), &encl);
    unsigned char* body= test_b64_decode(body64, strlen(body64), &bodyl);
    if (!enc || !body || encl != 32 || bodyl <= 16) {
        free(enc);
        free(body);
        return NULL;
    }
    static const unsigned char info[]= "TraaAuth/3 login";
    traa_detail_hpke_ctx hctx;
    unsigned char* opened= (unsigned char*)malloc(bodyl);
    int ok= opened &&
            test_hpke_open(enc, receiver_sk, receiver_pub, info,
                           sizeof(info) - 1, body, bodyl, opened, &hctx) &&
            traa_detail_hpke_export(&hctx, traa_detail_aad_c2s,
                                    sizeof(traa_detail_aad_c2s) - 1,
                                    wire->tx_key, 32) &&
            traa_detail_hpke_export(&hctx, traa_detail_aad_s2c,
                                    sizeof(traa_detail_aad_s2c) - 1,
                                    wire->rx_key, 32);
    free(enc);
    free(body);
    if (!ok) {
        free(opened);
        return NULL;
    }
    opened[bodyl - 16]= '\0';
    return (char*)opened;
}
#endif

#endif
