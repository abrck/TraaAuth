#define TRAAAUTH_IMPLEMENTATION
#include "traaauth.h"
#include <stdio.h>
#include <string.h>
#ifndef _WIN32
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
#endif

#define CHECK(v)                                                               \
    do {                                                                       \
        if (!(v)) {                                                            \
            fprintf(stderr, "shield test failed at line %d\n", __LINE__);      \
            exit(1);                                                           \
        }                                                                      \
    } while (0)

static int is_hex64(const char* s) {
    if (!s || strlen(s) != 64)
        return 0;
    for (size_t i= 0; i < 64; i++)
        if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f')))
            return 0;
    return 1;
}

static void test_primitives(void) {
    const char* plain= "TraaAuth-Key-Split-2026";
    size_t len= strlen(plain);
    unsigned char sa[32], sb[32];
    for (size_t i= 0; i < len; i++) {
        sa[i]= (unsigned char)(0x5au ^ (unsigned char)(i * 17u));
        sb[i]= (unsigned char)((unsigned char)plain[i] ^ sa[i]);
    }
    char out[32];
    CHECK(traa_unmask_key(sa, sb, len, out, sizeof(out)) &&
          !strcmp(out, plain));
    CHECK(!traa_unmask_key(sa, sb, len, out, len));
    traa_cleanse(out, sizeof(out));
    for (size_t i= 0; i < sizeof(out); i++)
        CHECK(out[i] == 0);

    char mac[65];
    unsigned char key1[20];
    memset(key1, 0x0b, sizeof(key1));
    CHECK(traa_hmac_sha256_hex(key1, sizeof(key1), "Hi There", 8, mac));
    CHECK(!strcmp(
        mac,
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"));
    CHECK(traa_hmac_sha256_hex("Jefe", 4, "what do ya want for nothing?", 28,
                               mac));
    CHECK(!strcmp(
        mac,
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"));

    char digest[65];
    CHECK(traa_hash_region("abc", 3, digest) &&
          !strcmp(digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb41"
                          "0ff61f20015ad"));

    traa_device_profile p1, p2;
    CHECK(traa_collect_device_profile(&p1, NULL) && is_hex64(p1.device_id));
    CHECK(traa_collect_device_profile(&p2, "android-widevine-001") &&
          is_hex64(p2.machine_guid) && is_hex64(p2.device_id) &&
          strcmp(p1.device_id, p2.device_id) != 0);
    CHECK(!traa_collect_device_profile(&p2, "unknown"));
}

#ifndef _WIN32
static int listen_fd;
static unsigned char signer_sk[64], signer_pub[32];
static unsigned char receiver_sk[32], receiver_pub[32];
static traa_a32 saw_profile_login, saw_attest_proof, stop_server;
static const char test_secret[]= "shield-test-secret";
static const char test_digest[]= "digest-v1";
static const char test_nonce[]= "0123456789abcdef0123456789abcdef";

static void sleep_ms(long ms) {
    struct timespec w= {ms / 1000, (ms % 1000) * 1000000L};
    nanosleep(&w, NULL);
}
static int read_all(int fd, unsigned char* p, size_t n) {
    while (n) {
        ssize_t g= read(fd, p, n);
        if (g <= 0)
            return 0;
        p+= g;
        n-= (size_t)g;
    }
    return 1;
}
static int write_all(int fd, const void* d, size_t n) {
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
static int send_frame(int fd, traa_wire* w, int sealed, const char* json) {
    size_t n= strlen(json), len= n + (sealed ? 16 : 0);
    unsigned char* buf= (unsigned char*)malloc(4 + len);
    CHECK(buf);
    traa_put_be32(buf, (uint32_t)len);
    memcpy(buf + 4, json, n);
    int ok= (!sealed || traa_wire_cipher(w, 1, 1, buf + 4, n)) &&
            write_all(fd, buf, 4 + len);
    free(buf);
    return ok;
}
static char* recv_frame(int fd, traa_wire* w, int sealed, size_t* outn) {
    unsigned char h[4];
    if (!read_all(fd, h, 4))
        return NULL;
    size_t len= traa_be32(h);
    if (!len || len > TRAA_FRAME_MAX || (sealed && len <= 16))
        return NULL;
    unsigned char* buf= (unsigned char*)malloc(len + 1);
    if (!buf || !read_all(fd, buf, len)) {
        free(buf);
        return NULL;
    }
    if (sealed) {
        len-= 16;
        if (!traa_wire_cipher(w, 0, 0, buf, len)) {
            free(buf);
            return NULL;
        }
    }
    buf[len]= '\0';
    if (outn)
        *outn= len;
    return (char*)buf;
}

static int test_on_attest(const char* nonce, const char* tag, char* proof_out,
                          size_t proof_cap, void* user) {
    (void)user;
    CHECK(nonce && !strcmp(nonce, test_nonce) && tag &&
          !strcmp(tag, "code_integrity") && proof_cap >= 65);
    char msg[128];
    int n= snprintf(msg, sizeof(msg), "%s:%s", nonce, test_digest);
    return n > 0 && traa_hmac_sha256_hex(test_secret, strlen(test_secret), msg,
                                         (size_t)n, proof_out);
}

static void serve_shield(int fd) {
    traa_wire wire;
    memset(&wire, 0, sizeof(wire));
    char hdr[1024];
    size_t sz= 0;
    while (sz + 1 < sizeof(hdr)) {
        unsigned char c;
        if (!read_all(fd, &c, 1))
            return;
        hdr[sz++]= (char)c;
        if (sz >= 4 && !memcmp(hdr + sz - 4, "\r\n\r\n", 4))
            break;
    }
    static const char up[]=
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: "
        "traaauth/3\r\n\r\n";
    CHECK(write_all(fd, up, sizeof(up) - 1));

    long long exp= (long long)time(NULL) + 60;
    unsigned char smsg[sizeof("TraaAuth/3 signing") + 32 + 24]=
        "TraaAuth/3 signing";
    size_t off= sizeof("TraaAuth/3 signing");
    memcpy(smsg + off, receiver_pub, 32);
    off+= 32;
    int dig= snprintf((char*)smsg + off, 24, "%lld", exp);
    unsigned char sig[64];
    crypto_ed25519_sign(sig, signer_sk, smsg, off + (size_t)dig);
    char k64[64], s64[128], exp_s[32], offer[512];
    traa_b64_encode(k64, receiver_pub, 32);
    traa_b64_encode(s64, sig, 64);
    snprintf(exp_s, sizeof(exp_s), "%lld", exp);
    mjson_snprintf(offer, sizeof(offer),
                   "{\"key\":%Q,\"signature\":%Q,\"expires\":%s}", k64, s64,
                   exp_s);
    CHECK(send_frame(fd, &wire, 0, offer));

    size_t elen= 0;
    char* env= recv_frame(fd, &wire, 0, &elen);
    CHECK(env);
    char enc64[128], body64[8192];
    CHECK(traa_json_str(env, "$.enc", enc64, sizeof(enc64)) > 0 &&
          traa_json_str(env, "$.body", body64, sizeof(body64)) > 0);
    free(env);
    size_t encl= 0, bodyl= 0;
    unsigned char* enc= traa_b64_decode(enc64, strlen(enc64), &encl);
    unsigned char* body= traa_b64_decode(body64, strlen(body64), &bodyl);
    CHECK(enc && body && encl == 32 && bodyl > 16);

    static const unsigned char kem[5]= {'K', 'E', 'M', 0x00, 0x20};
    static const unsigned char info[]= "TraaAuth/3 login";
    unsigned char dh[32], prk[32], kctx[64], ss[32];
    traa_hpke_ctx hctx;
    crypto_x25519(dh, receiver_sk, enc);
    memcpy(kctx, enc, 32);
    memcpy(kctx + 32, receiver_pub, 32);
    CHECK(traa_hpke_extract(kem, 5, NULL, 0, "eae_prk", dh, 32, prk) &&
          traa_hpke_expand(kem, 5, prk, "shared_secret", kctx, 64, ss, 32) &&
          traa_hpke_schedule(&hctx, ss, info, sizeof(info) - 1));
    unsigned char* opened= (unsigned char*)malloc(bodyl);
    crypto_aead_ctx aead;
    crypto_aead_init_ietf(&aead, hctx.key, hctx.base_nonce);
    CHECK(opened && crypto_aead_read(&aead, opened, body + bodyl - 16, NULL, 0,
                                     body, bodyl - 16) == 0);
    opened[bodyl - 16]= '\0';
    char dev[128]= {0};
    bool vm= false, dbg= true;
    if (traa_json_str((const char*)opened, "$.input.device", dev, sizeof(dev)) >
            0 &&
        is_hex64(dev) &&
        traa_json_bool((const char*)opened, "$.input.env_signals.vm", &vm) &&
        vm &&
        traa_json_bool((const char*)opened, "$.input.env_signals.debugger",
                       &dbg) &&
        !dbg)
        traa_a32_store(&saw_profile_login, 1);
    CHECK(traa_hpke_export(&hctx, traa_aad_c2s, sizeof(traa_aad_c2s) - 1,
                           wire.tx_key, 32) &&
          traa_hpke_export(&hctx, traa_aad_s2c, sizeof(traa_aad_s2c) - 1,
                           wire.rx_key, 32));
    free(opened);
    free(enc);
    free(body);

    CHECK(send_frame(fd, &wire, 1,
                     "{\"id\":0,\"status\":200,\"data\":{\"valid_for\":30}}"));
    char vfy[512];
    mjson_snprintf(
        vfy, sizeof(vfy),
        "{\"type\":\"verify\",\"challenge\":"
        "\"0000000000000000000000000000000000000000000000000000000000000009\","
        "\"attest\":{\"nonce\":%Q,\"tag\":\"code_integrity\"}}",
        test_nonce);
    CHECK(send_frame(fd, &wire, 1, vfy));

    char emsg[128], eproof[65];
    int em= snprintf(emsg, sizeof(emsg), "%s:%s", test_nonce, test_digest);
    CHECK(em > 0 && traa_hmac_sha256_hex(test_secret, strlen(test_secret), emsg,
                                         (size_t)em, eproof));
    for (;;) {
        size_t rlen= 0;
        char* req= recv_frame(fd, &wire, 1, &rlen);
        if (!req)
            break;
        char act[32]= {0};
        int64_t id= 0;
        traa_json_str(req, "$.action", act, sizeof(act));
        traa_json_int(req, "$.id", &id);
        int done= 0;
        char rep[256];
        if (!strcmp(act, "confirm")) {
            char got[128]= {0};
            if (traa_json_str(req, "$.input.attest_proof", got, sizeof(got)) >
                    0 &&
                !strcmp(got, eproof))
                traa_a32_store(&saw_attest_proof, 1);
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":200,\"data\":{\"valid_for\":30}}",
                     (long long)id);
            CHECK(send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(act, "logout")) {
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":200,\"data\":{\"logged_out\":"
                     "true}}",
                     (long long)id);
            CHECK(send_frame(fd, &wire, 1, rep));
            done= 1;
        } else {
            done= 1;
        }
        free(req);
        if (done)
            break;
    }
    shutdown(fd, SHUT_WR);
    sleep_ms(30);
}

static void* srv_thread(void* arg) {
    (void)arg;
    while (!traa_a32_load(&stop_server)) {
        int fd= accept(listen_fd, NULL, NULL);
        if (fd < 0)
            break;
        serve_shield(fd);
        close(fd);
    }
    return NULL;
}

static void test_attest_protocol(void) {
    signal(SIGPIPE, SIG_IGN);
    unsigned char seed[32];
    CHECK(traa_random_bytes(seed, 32));
    crypto_ed25519_key_pair(signer_sk, signer_pub, seed);
    CHECK(traa_random_bytes(receiver_sk, 32));
    crypto_x25519_public_key(receiver_pub, receiver_sk);
    char pin[64];
    traa_b64_encode(pin, signer_pub, 32);

    listen_fd= socket(AF_INET, SOCK_STREAM, 0);
    int reuse= 1;
    setsockopt(listen_fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
    struct sockaddr_in addr= {0};
    addr.sin_family= AF_INET;
    addr.sin_addr.s_addr= htonl(INADDR_LOOPBACK);
    CHECK(bind(listen_fd, (struct sockaddr*)&addr, sizeof(addr)) == 0 &&
          listen(listen_fd, 4) == 0);
    socklen_t alen= sizeof(addr);
    CHECK(getsockname(listen_fd, (struct sockaddr*)&addr, &alen) == 0);
    pthread_t th;
    CHECK(pthread_create(&th, NULL, srv_thread, NULL) == 0);

    char url[64];
    snprintf(url, sizeof(url), "http://127.0.0.1:%d",
             (int)ntohs(addr.sin_port));
    int err= 0;
    traa_client* c= traa_create(
        &(traa_config){
            .url= url,
            .app_id= "00000000-0000-0000-0000-000000000000",
            .public_key= pin,
            .on_attest= test_on_attest,
        },
        &err);
    CHECK(c && !err);

    traa_device_profile prof;
    CHECK(traa_collect_device_profile(&prof, NULL));
    if (!prof.board[0])
        CHECK(traa_hash_region("test-board", 10, prof.board));
    prof.vm= 1;
    prof.debugger= 0;
    CHECK(traa_login(c, &(traa_login_opts){.card= "card-shield",
                                           .profile= &prof}) == 0 &&
          traa_authorized(c));
    for (int i= 0; i < 300; i++) {
        if (traa_a32_load(&saw_profile_login) &&
            traa_a32_load(&saw_attest_proof))
            break;
        sleep_ms(10);
    }
    CHECK(traa_a32_load(&saw_profile_login) &&
          traa_a32_load(&saw_attest_proof));
    CHECK(traa_logout(c) == 0);
    traa_destroy(c);

    traa_a32_store(&stop_server, 1);
    shutdown(listen_fd, SHUT_RDWR);
    pthread_join(th, NULL);
    close(listen_fd);
}
#endif

int main(void) {
    test_primitives();
#ifndef _WIN32
    test_attest_protocol();
#endif
    puts("C11 shield: unmask/cleanse, HMAC-SHA256 RFC4231, device profile, "
         "host_id and verify.attest -> confirm.attest_proof OK");
    return 0;
}
