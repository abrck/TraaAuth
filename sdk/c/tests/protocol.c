#define TRAAAUTH_IMPLEMENTATION
#include "traaauth.h"
#include <arpa/inet.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

#define CHECK(v)                                                               \
    do {                                                                       \
        if (!(v)) {                                                            \
            fprintf(stderr, "protocol failed at line %d\n", __LINE__);         \
            exit(1);                                                           \
        }                                                                      \
    } while (0)

typedef struct {
    pthread_mutex_t m;
    pthread_cond_t cv;
    int count, trip, gen;
} test_barrier;

static void barrier_init(test_barrier* b, int trip) {
    pthread_mutex_init(&b->m, NULL);
    pthread_cond_init(&b->cv, NULL);
    b->count= 0;
    b->trip= trip;
    b->gen= 0;
}
static void barrier_wait(test_barrier* b) {
    pthread_mutex_lock(&b->m);
    int g= b->gen;
    if (++b->count == b->trip) {
        b->count= 0;
        b->gen++;
        pthread_cond_broadcast(&b->cv);
    } else {
        while (b->gen == g)
            pthread_cond_wait(&b->cv, &b->m);
    }
    pthread_mutex_unlock(&b->m);
}
static void barrier_destroy(test_barrier* b) {
    pthread_mutex_destroy(&b->m);
    pthread_cond_destroy(&b->cv);
}

enum { THREADS= 8, ROUNDS= 16 };
static traa_a32 stop_server, saw_confirm, saw_reply, connections;
static int listen_fd;
static unsigned char signer_sk[64], signer_pub[32];
static unsigned char receiver_sk[32], receiver_pub[32];
static traa_client* client;
static test_barrier barrier;
static traa_a32 stops, stop_reason;
static int notices, failures;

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
static char* recv_frame(int fd, traa_wire* w, int sealed) {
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
    return (char*)buf;
}

static void serve(int fd) {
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

    char* env= recv_frame(fd, &wire, 0);
    if (!env)
        return;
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
    int64_t ver= 0;
    char act[32]= {0};
    CHECK(traa_json_int((const char*)opened, "$.version", &ver) && ver == 3 &&
          traa_json_str((const char*)opened, "$.action", act, sizeof(act)) >
              0 &&
          !strcmp(act, "login"));
    CHECK(traa_hpke_export(&hctx, traa_aad_c2s, sizeof(traa_aad_c2s) - 1,
                           wire.tx_key, 32) &&
          traa_hpke_export(&hctx, traa_aad_s2c, sizeof(traa_aad_s2c) - 1,
                           wire.rx_key, 32));
    free(opened);
    free(enc);
    free(body);

    CHECK(send_frame(fd, &wire, 1,
                     "{\"id\":0,\"status\":200,\"data\":{\"valid_for\":30}}"));
    int ci= traa_a32_load(&connections);
    traa_a32_store(&connections, ci + 1);
    if (ci == 0) {
        CHECK(send_frame(
            fd, &wire, 1,
            "{\"type\":\"verify\",\"challenge\":"
            "\"0000000000000000000000000000000000000000000000000000000000000001"
            "\"}"));
        CHECK(send_frame(
            fd, &wire, 1,
            "{\"type\":\"batch\",\"items\":["
            "{\"type\":\"notify\",\"method\":\"notice\",\"params\":{}},"
            "{\"type\":\"call\",\"id\":"
            "\"0000000000000000000000000000000000000000000000000000000000000002"
            "\",\"method\":\"app_version\",\"params\":{\"seq\":1}}]}"));
    }

    for (;;) {
        char* req= recv_frame(fd, &wire, 1);
        if (!req)
            break;
        char action[32]= {0};
        int64_t id= 0;
        traa_json_str(req, "$.action", action, sizeof(action));
        traa_json_int(req, "$.id", &id);
        int done= 0;
        char rep[512];
        if (!strcmp(action, "confirm")) {
            traa_a32_store(&saw_confirm, 1);
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":200,\"data\":{\"valid_for\":30}}",
                     (long long)id);
            CHECK(send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(action, "reply")) {
            char v[32]= {0};
            if (traa_json_str(req, "$.input.items[0].result.version", v,
                              sizeof(v)) > 0 &&
                !strcmp(v, "1.2.3"))
                traa_a32_store(&saw_reply, 1);
            snprintf(
                rep, sizeof(rep),
                "{\"id\":%lld,\"status\":200,\"data\":{\"accepted\":true}}",
                (long long)id);
            CHECK(send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(action, "echo")) {
            char val[64]= {0};
            traa_json_str(req, "$.input.value", val, sizeof(val));
            mjson_snprintf(rep, sizeof(rep),
                           "{\"id\":%d,\"status\":200,\"data\":{\"value\":%Q}}",
                           (int)id, val);
            CHECK(send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(action, "deny")) {
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":403,\"error\":\"denied\"}",
                     (long long)id);
            CHECK(send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(action, "closed_test")) {
            CHECK(send_frame(
                fd, &wire, 1,
                "{\"type\":\"closed\",\"status\":403,\"error\":\"已停用\"}"));
            done= 1;
        } else if (!strcmp(action, "logout")) {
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
    sleep_ms(50);
}

static void* server_loop(void* arg) {
    (void)arg;
    while (!traa_a32_load(&stop_server)) {
        int fd= accept(listen_fd, NULL, NULL);
        if (fd < 0)
            break;
        serve(fd);
        close(fd);
    }
    return NULL;
}

static void on_stop(void* user, int reason) {
    (void)user;
    traa_a32_store(&stops, traa_a32_load(&stops) + 1);
    traa_a32_store(&stop_reason, reason);
}
static const char* app_version(const char* params, void* user) {
    (void)params;
    (void)user;
    return "{\"version\":\"1.2.3\"}";
}
static const char* notice(const char* params, void* user) {
    (void)params;
    (void)user;
    notices++;
    return NULL;
}
static void* worker(void* arg) {
    int id= *(int*)arg;
    for (int n= 0; n < ROUNDS; n++) {
        char val[32], in[64], exp[64], *out= NULL;
        snprintf(val, sizeof(val), "t%d_r%d", id, n);
        snprintf(in, sizeof(in), "{\"value\":\"%s\"}", val);
        snprintf(exp, sizeof(exp), "{\"value\":\"%s\"}", val);
        barrier_wait(&barrier);
        int rc= traa_call(client, "echo", in, &out);
        barrier_wait(&barrier);
        if (rc || !out || strcmp(out, exp) || *traa_last_error(client))
            failures++;
        traa_free(out);
    }
    return NULL;
}

int main(void) {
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
    pthread_t srv;
    CHECK(pthread_create(&srv, NULL, server_loop, NULL) == 0);

    char url[64];
    snprintf(url, sizeof(url), "http://127.0.0.1:%d",
             (int)ntohs(addr.sin_port));
    int err= 0;
    client= traa_create(
        &(traa_config){
            .url= url,
            .app_id= "00000000-0000-0000-0000-000000000000",
            .public_key= pin,
            .on_stop= on_stop,
        },
        &err);
    CHECK(client && !err);
    CHECK(traa_on(client, "app_version", app_version, NULL) == 0);
    CHECK(traa_on(client, "notice", notice, NULL) == 0);
    CHECK(traa_login(client, &(traa_login_opts){.card= "card",
                                                .device= "protocol"}) == 0 &&
          traa_authorized(client));
    for (int i= 0; i < 300; i++) {
        if (traa_a32_load(&saw_confirm) && traa_a32_load(&saw_reply) &&
            notices == 1)
            break;
        sleep_ms(10);
    }
    CHECK(traa_a32_load(&saw_confirm) && traa_a32_load(&saw_reply) &&
          notices == 1 && traa_a32_load(&stops) == 0);

    pthread_t ths[THREADS];
    int ids[THREADS];
    barrier_init(&barrier, THREADS);
    for (int i= 0; i < THREADS; i++) {
        ids[i]= i;
        CHECK(pthread_create(&ths[i], NULL, worker, &ids[i]) == 0);
    }
    for (int i= 0; i < THREADS; i++)
        pthread_join(ths[i], NULL);
    barrier_destroy(&barrier);
    CHECK(failures == 0 && traa_authorized(client) &&
          traa_a32_load(&stops) == 0);

    char* out= NULL;
    CHECK(traa_call(client, "deny", NULL, &out) == 403 && !out &&
          !strcmp(traa_last_error(client), "denied") &&
          traa_authorized(client));
    CHECK(traa_call(client, "closed_test", NULL, &out) == 403 && !out);
    for (int i= 0; i < 200 && traa_a32_load(&stops) < 1; i++)
        sleep_ms(10);
    CHECK(!traa_authorized(client) && traa_a32_load(&stops) == 1 &&
          traa_a32_load(&stop_reason) == 403);
    CHECK(traa_login(client, &(traa_login_opts){.card= "card2",
                                                .device= "protocol"}) == 0 &&
          traa_authorized(client));
    CHECK(traa_logout(client) == 0 && !traa_authorized(client));
    for (int i= 0; i < 200 && traa_a32_load(&stops) < 2; i++)
        sleep_ms(10);
    CHECK(traa_a32_load(&stops) == 2 && traa_a32_load(&stop_reason) == 0);
    traa_destroy(client);
    traa_a32_store(&stop_server, 1);
    shutdown(listen_fd, SHUT_RDWR);
    pthread_join(srv, NULL);
    close(listen_fd);
    puts("C11 protocol: offer/HPKE login, confirm, concurrent calls, notify "
         "and reply batch, business reject, closed frame, relogin and logout "
         "OK");
    return 0;
}
