#define TRAAAUTH_IMPLEMENTATION
#define TRAA_TEST_MOCK_SERVER
/* clang-format off */
#include "traaauth.h"
#include "test_server.h"
/* clang-format on */
#include <stdio.h>
#include <string.h>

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
    char buf[32]= "TraaAuth-Sensitive-Secret";
    traa_cleanse(buf, sizeof(buf));
    for (size_t i= 0; i < sizeof(buf); i++)
        CHECK(buf[i] == 0);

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
static traa_detail_a32 saw_profile_login, saw_confirm, stop_server;

static void serve_profile(int fd) {
    traa_detail_wire wire;
    char* opened=
        test_server_handshake(fd, &wire, signer_sk, receiver_sk, receiver_pub);
    if (!opened)
        return;
    char dev[128]= {0}, board[128]= {0};
    if (traa_json_str(opened, "$.input.device", dev, sizeof(dev)) > 0 &&
        is_hex64(dev) &&
        traa_json_str(opened, "$.input.device_factors.board", board,
                      sizeof(board)) > 0 &&
        is_hex64(board))
        traa_detail_a32_store(&saw_profile_login, 1);
    free(opened);

    CHECK(test_send_frame(
        fd, &wire, 1, "{\"id\":0,\"status\":200,\"data\":{\"valid_for\":30}}"));
    CHECK(test_send_frame(
        fd, &wire, 1,
        "{\"type\":\"verify\",\"challenge\":"
        "\"0000000000000000000000000000000000000000000000000000000000000009\""
        "}"));

    for (;;) {
        char* req= test_recv_frame(fd, &wire, 1);
        if (!req)
            break;
        char act[32]= {0};
        int64_t id= 0;
        traa_json_str(req, "$.action", act, sizeof(act));
        traa_json_int(req, "$.id", &id);
        int done= 0;
        char rep[256];
        if (!strcmp(act, "confirm")) {
            char ch[128]= {0};
            if (traa_json_str(req, "$.input.challenge", ch, sizeof(ch)) == 64)
                traa_detail_a32_store(&saw_confirm, 1);
            snprintf(rep, sizeof(rep),
                     "{\"id\":%lld,\"status\":200,\"data\":{\"valid_for\":30}}",
                     (long long)id);
            CHECK(test_send_frame(fd, &wire, 1, rep));
        } else if (!strcmp(act, "logout")) {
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
    test_sleep_ms(30);
}

static void* srv_thread(void* arg) {
    (void)arg;
    while (!traa_detail_a32_load(&stop_server)) {
        int fd= accept(listen_fd, NULL, NULL);
        if (fd < 0)
            break;
        serve_profile(fd);
        close(fd);
    }
    return NULL;
}

static void test_profile_protocol(void) {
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
        },
        &err);
    CHECK(c && !err);

    traa_device_profile prof;
    CHECK(traa_collect_device_profile(&prof, NULL));
    if (!prof.board[0])
        CHECK(traa_hash_region("test-board", 10, prof.board));
    CHECK(traa_login(c, &(traa_login_opts){.card= "card-shield",
                                           .profile= &prof}) == 0 &&
          traa_authorized(c));
    for (int i= 0; i < 300; i++) {
        if (traa_detail_a32_load(&saw_profile_login) &&
            traa_detail_a32_load(&saw_confirm))
            break;
        test_sleep_ms(10);
    }
    CHECK(traa_detail_a32_load(&saw_profile_login) &&
          traa_detail_a32_load(&saw_confirm));
    CHECK(traa_logout(c) == 0);
    traa_destroy(c);

    traa_detail_a32_store(&stop_server, 1);
    shutdown(listen_fd, SHUT_RDWR);
    pthread_join(th, NULL);
    close(listen_fd);
}
#endif

int main(void) {
    test_primitives();
#ifndef _WIN32
    test_profile_protocol();
#endif
    puts("C11 shield: cleanse, sha256, device profile, host_id and "
         "device_factors -> verify/confirm OK");
    return 0;
}
