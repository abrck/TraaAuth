#define TRAAAUTH_IMPLEMENTATION
#define TRAA_TEST_MOCK_SERVER
/* clang-format off */
#include "traaauth.h"
#include "test_server.h"
/* clang-format on */
#include <stdio.h>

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
static traa_detail_a32 stop_server, saw_confirm;
static int connections;
static int listen_fd;
static unsigned char signer_sk[64], signer_pub[32];
static unsigned char receiver_sk[32], receiver_pub[32];
static traa_client* client;
static test_barrier barrier;
static traa_detail_a32 stops, stop_reason, failures;

static void serve(int fd) {
    traa_detail_wire wire;
    char* opened=
        test_server_handshake(fd, &wire, signer_sk, receiver_sk, receiver_pub);
    if (!opened)
        return;
    int64_t ver= 0;
    char act[32]= {0};
    CHECK(traa_json_int(opened, "$.version", &ver) && ver == 3 &&
          traa_json_str(opened, "$.action", act, sizeof(act)) > 0 &&
          !strcmp(act, "login"));
    free(opened);

    CHECK(test_send_frame(
        fd, &wire, 1, "{\"id\":0,\"status\":200,\"data\":{\"valid_for\":30}}"));
    if (connections++ == 0) {
        CHECK(test_send_frame(
            fd, &wire, 1,
            "{\"type\":\"verify\",\"challenge\":"
            "\"0000000000000000000000000000000000000000000000000000000000000001"
            "\"}"));
    }

    for (;;) {
        char* req= test_recv_frame(fd, &wire, 1);
        if (!req)
            break;
        char action[32]= {0};
        int64_t id= 0;
        traa_json_str(req, "$.action", action, sizeof(action));
        traa_json_int(req, "$.id", &id);
        int done= 0;
        char rep[512];
        if (!strcmp(action, "confirm")) {
            traa_detail_a32_store(&saw_confirm, 1);
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":200,\"data\":{\"valid_for\":30}}",
                     (long long)id);
            CHECK(test_send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(action, "echo")) {
            char val[64]= {0};
            traa_json_str(req, "$.input.value", val, sizeof(val));
            mjson_snprintf(rep, sizeof(rep),
                           "{\"id\":%d,\"status\":200,\"data\":{\"value\":%Q}}",
                           (int)id, val);
            CHECK(test_send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(action, "deny")) {
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":403,\"error\":\"denied\"}",
                     (long long)id);
            CHECK(test_send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(action, "closed_test")) {
            CHECK(test_send_frame(
                fd, &wire, 1,
                "{\"type\":\"closed\",\"status\":403,\"error\":\"已停用\"}"));
            done= 1;
        } else if (!strcmp(action, "logout")) {
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":200,\"data\":{\"logged_out\":"
                     "true}}",
                     (long long)id);
            CHECK(test_send_frame(fd, &wire, 1, rep));
            done= 1;
        } else {
            done= 1;
        }
        free(req);
        if (done)
            break;
    }
    shutdown(fd, SHUT_WR);
    test_sleep_ms(50);
}

static void* server_loop(void* arg) {
    (void)arg;
    while (!traa_detail_a32_load(&stop_server)) {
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
    traa_detail_a32_store(&stops, traa_detail_a32_load(&stops) + 1);
    traa_detail_a32_store(&stop_reason, reason);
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
            traa_detail_a32_store(&failures, 1);
        traa_free(out);
    }
    return NULL;
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    unsigned char seed[32];
    CHECK(traa_detail_random_bytes(seed, 32));
    crypto_ed25519_key_pair(signer_sk, signer_pub, seed);
    CHECK(traa_detail_random_bytes(receiver_sk, 32));
    crypto_x25519_public_key(receiver_pub, receiver_sk);
    char pin[64];
    traa_detail_b64_encode(pin, signer_pub, 32);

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
    CHECK(traa_login(client, &(traa_login_opts){.card= "card",
                                                .device= "protocol"}) == 0 &&
          traa_authorized(client));
    for (int i= 0; i < 300; i++) {
        if (traa_detail_a32_load(&saw_confirm))
            break;
        test_sleep_ms(10);
    }
    CHECK(traa_detail_a32_load(&saw_confirm) &&
          traa_detail_a32_load(&stops) == 0);

    pthread_t threads[THREADS];
    int ids[THREADS];
    barrier_init(&barrier, THREADS);
    for (int i= 0; i < THREADS; i++) {
        ids[i]= i;
        CHECK(pthread_create(&threads[i], NULL, worker, &ids[i]) == 0);
    }
    for (int i= 0; i < THREADS; i++)
        pthread_join(threads[i], NULL);
    barrier_destroy(&barrier);
    CHECK(traa_detail_a32_load(&failures) == 0 && traa_authorized(client) &&
          traa_detail_a32_load(&stops) == 0);

    char* out= NULL;
    CHECK(traa_call(client, "deny", NULL, &out) == 403 && !out &&
          !strcmp(traa_last_error(client), "denied") &&
          traa_authorized(client));
    CHECK(traa_call(client, "closed_test", NULL, &out) == 403 && !out);
    for (int i= 0; i < 200 && traa_detail_a32_load(&stops) < 1; i++)
        test_sleep_ms(10);
    CHECK(!traa_authorized(client) && traa_detail_a32_load(&stops) == 1 &&
          traa_detail_a32_load(&stop_reason) == 403);
    CHECK(traa_login(client, &(traa_login_opts){.card= "card2",
                                                .device= "protocol"}) == 0 &&
          traa_authorized(client));
    CHECK(traa_logout(client) == 0 && !traa_authorized(client));
    for (int i= 0; i < 200 && traa_detail_a32_load(&stops) < 2; i++)
        test_sleep_ms(10);
    CHECK(traa_detail_a32_load(&stops) == 2 &&
          traa_detail_a32_load(&stop_reason) == 0);
    traa_destroy(client);
    traa_detail_a32_store(&stop_server, 1);
    shutdown(listen_fd, SHUT_RDWR);
    pthread_join(srv, NULL);
    close(listen_fd);
    puts("C11 protocol: offer/HPKE login, confirm, concurrent calls, "
         "business reject, closed frame, relogin and logout OK");
    return 0;
}
