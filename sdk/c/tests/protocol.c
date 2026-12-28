/* 宿主可跑的协议级测试：进程内假服务端（HPKE/Ed25519 +
 * 同一帧加密）驱动真实客户端。 不依赖 tarantool 或容器，CI 的 ctest 直接运行。
 */
#include "traaauth.h"
#include <arpa/inet.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#define CHECK(v)                                                               \
    do {                                                                       \
        if (!(v)) {                                                            \
            fprintf(stderr, "protocol failed at line %d\n", __LINE__);         \
            exit(1);                                                           \
        }                                                                      \
    } while (0)

enum { THREADS= 8, ROUNDS= 16 };
static atomic_int stop_server, saw_confirm, saw_reply, connections;
static int listen_fd;
static EVP_PKEY* signer;
static EVP_PKEY* receiver;
static unsigned char receiver_pub[32];
static traa_client* client;
static pthread_barrier_t barrier;
static atomic_int stops, stop_reason;
static int notices, failures;

static void sleep_ms(long ms) {
    struct timespec wait= {ms / 1000, (ms % 1000) * 1000000L};
    nanosleep(&wait, NULL);
}

static int read_all(int fd, unsigned char* p, size_t n) {
    while (n) {
        ssize_t got= read(fd, p, n);
        if (got <= 0)
            return 0;
        p+= got;
        n-= (size_t)got;
    }
    return 1;
}

static int write_all(int fd, const void* data, size_t n) {
    const unsigned char* p= (const unsigned char*)data;
    while (n) {
        ssize_t sent= send(fd, p, n, MSG_NOSIGNAL);
        if (sent <= 0)
            return 0;
        p+= sent;
        n-= (size_t)sent;
    }
    return 1;
}

static int read_frame(int fd, unsigned char** out, size_t* len) {
    unsigned char header[4];
    if (!read_all(fd, header, 4))
        return 0;
    size_t n= ((size_t)header[0] << 24) | ((size_t)header[1] << 16) |
              ((size_t)header[2] << 8) | header[3];
    if (!n || n > 98304)
        return 0;
    unsigned char* buf= (unsigned char*)malloc(n);
    if (!buf)
        return 0;
    if (!read_all(fd, buf, n)) {
        free(buf);
        return 0;
    }
    *out= buf;
    *len= n;
    return 1;
}

static json_object* base64_value(const unsigned char* raw, size_t n) {
    unsigned char* text= (unsigned char*)malloc(4 * ((n + 2) / 3) + 1);
    CHECK(text);
    int len= EVP_EncodeBlock(text, raw, (int)n);
    json_object* value= json_object_new_string_len((char*)text, len);
    free(text);
    CHECK(value);
    return value;
}

static json_object* reply_base(int id, int status) {
    json_object* reply= json_object_new_object();
    json_object* data= json_object_new_object();
    CHECK(reply && data);
    CHECK(json_object_object_add(reply, "id", json_object_new_int(id)) == 0);
    CHECK(json_object_object_add(reply, "status",
                                 json_object_new_int(status)) == 0);
    CHECK(json_object_object_add(reply, "data", data) == 0);
    return reply;
}

static json_object* make_offer(void) {
    unsigned char signature[64];
    size_t siglen= sizeof(signature);
    unsigned char msg[sizeof("TraaAuth/3 signing") + 32 + 24]=
        "TraaAuth/3 signing";
    size_t off= sizeof("TraaAuth/3 signing");
    memcpy(msg + off, receiver_pub, 32);
    off+= 32;
    long long expires= (long long)time(NULL) + 60;
    int digits= snprintf((char*)msg + off, 24, "%lld", expires);
    EVP_MD_CTX* ctx= EVP_MD_CTX_new();
    CHECK(ctx && digits > 0 &&
          EVP_DigestSignInit(ctx, NULL, NULL, NULL, signer) == 1 &&
          EVP_DigestSign(ctx, signature, &siglen, msg, off + (size_t)digits) ==
              1 &&
          siglen == 64);
    EVP_MD_CTX_free(ctx);
    json_object* offer= json_object_new_object();
    CHECK(offer);
    CHECK(json_object_object_add(offer, "key",
                                 base64_value(receiver_pub, 32)) == 0);
    CHECK(json_object_object_add(offer, "signature",
                                 base64_value(signature, 64)) == 0);
    CHECK(json_object_object_add(offer, "expires",
                                 json_object_new_int64(expires)) == 0);
    return offer;
}

static int send_sealed(int fd, traa_detail_wire* wire, json_object* msg) {
    const char* text= traa_detail_json_text(msg);
    size_t n= strlen(text), len= n + 16;
    unsigned char* buf= (unsigned char*)malloc(4 + len);
    if (!buf)
        return 0;
    for (int i= 0; i < 4; i++)
        buf[i]= (unsigned char)(len >> (24 - i * 8));
    memcpy(buf + 4, text, n);
    int ok= traa_detail_cipher(wire, 1, 1, buf + 4, (int)n) &&
            write_all(fd, buf, 4 + len);
    free(buf);
    return ok;
}

static json_object* recv_sealed(int fd, traa_detail_wire* wire) {
    unsigned char* payload= NULL;
    size_t len= 0;
    if (!read_frame(fd, &payload, &len) || len <= 16) {
        free(payload);
        return NULL;
    }
    size_t n= len - 16;
    int ok= traa_detail_cipher(wire, 0, 0, payload, (int)n);
    json_object* msg=
        ok ? traa_detail_parse_object((const char*)payload, n) : NULL;
    free(payload);
    return msg;
}

static void serve(int fd) {
    traa_detail_wire wire;
    memset(&wire, 0, sizeof(wire));
    char headers[1024];
    size_t size= 0;
    while (size + 1 < sizeof(headers)) {
        unsigned char ch;
        if (!read_all(fd, &ch, 1))
            return;
        headers[size++]= (char)ch;
        if (size >= 4 && !memcmp(headers + size - 4, "\r\n\r\n", 4))
            break;
    }
    static const char upgrade[]=
        "HTTP/1.1 101 Switching Protocols\r\nConnection: "
        "Upgrade\r\nUpgrade: traaauth/3\r\n\r\n";
    CHECK(write_all(fd, upgrade, sizeof(upgrade) - 1));
    json_object* offer= make_offer();
    const char* offer_text= traa_detail_json_text(offer);
    size_t offer_len= strlen(offer_text);
    unsigned char* frame= (unsigned char*)malloc(4 + offer_len);
    CHECK(frame);
    for (int i= 0; i < 4; i++)
        frame[i]= (unsigned char)(offer_len >> (24 - i * 8));
    memcpy(frame + 4, offer_text, offer_len);
    int ok= write_all(fd, frame, 4 + offer_len);
    free(frame);
    json_object_put(offer);
    if (!ok)
        return;
    unsigned char* envelope= NULL;
    size_t envelope_len= 0;
    if (!read_frame(fd, &envelope, &envelope_len))
        return;
    json_object* msg=
        traa_detail_parse_object((const char*)envelope, envelope_len);
    free(envelope);
    CHECK(msg);
    size_t enc_len= 0, body_len= 0;
    unsigned char* enc=
        traa_detail_unbase64(traa_detail_text_field(msg, "enc"), &enc_len);
    unsigned char* body=
        traa_detail_unbase64(traa_detail_text_field(msg, "body"), &body_len);
    CHECK(enc && body && enc_len == 32 && body_len > 16);
    static const unsigned char info[]= "TraaAuth/3 login";
    const OSSL_HPKE_SUITE suite= {OSSL_HPKE_KEM_ID_X25519,
                                  OSSL_HPKE_KDF_ID_HKDF_SHA256,
                                  OSSL_HPKE_AEAD_ID_CHACHA_POLY1305};
    OSSL_HPKE_CTX* ctx= OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite,
                                          OSSL_HPKE_ROLE_RECEIVER, NULL, NULL);
    unsigned char* opened= (unsigned char*)malloc(body_len);
    size_t open_len= body_len;
    CHECK(ctx && opened &&
          OSSL_HPKE_decap(ctx, enc, enc_len, receiver, info,
                          sizeof(info) - 1) == 1 &&
          OSSL_HPKE_open(ctx, opened, &open_len, NULL, 0, body, body_len) == 1);
    json_object* login= traa_detail_parse_object((const char*)opened, open_len);
    CHECK(login && traa_detail_text_field(login, "action") &&
          !strcmp(traa_detail_text_field(login, "action"), "login") &&
          json_object_get_int(traa_detail_field(login, "version")) == 3 &&
          traa_detail_text_field(login, "id") &&
          strlen(traa_detail_text_field(login, "id")) == 36);
    json_object_put(login);
    static const unsigned char c2s[]= "TraaAuth/3 c2s", s2c[]= "TraaAuth/3 s2c";
    CHECK(OSSL_HPKE_export(ctx, wire.tx_key, 32, c2s, sizeof(c2s) - 1) == 1 &&
          OSSL_HPKE_export(ctx, wire.rx_key, 32, s2c, sizeof(s2c) - 1) == 1);
    OSSL_HPKE_CTX_free(ctx);
    free(opened);
    free(enc);
    free(body);
    json_object_put(msg);
    /* 登录应答、挑战与一批通知加调用。 */
    json_object* reply= reply_base(0, 200);
    CHECK(json_object_object_add(traa_detail_field(reply, "data"), "valid_for",
                                 json_object_new_int(30)) == 0);
    CHECK(send_sealed(fd, &wire, reply));
    json_object_put(reply);
    /* 只有首个连接下发挑战和调用；重登后立即退出的连接不注入需回执的调用。 */
    if (atomic_fetch_add(&connections, 1) != 0)
        goto read_loop;
    json_object* verify= json_object_new_object();
    CHECK(verify);
    CHECK(json_object_object_add(verify, "type",
                                 json_object_new_string("verify")) == 0);
    CHECK(json_object_object_add(
              verify, "challenge",
              json_object_new_string("00000000000000000000000000000000000000000"
                                     "00000000000000000000001")) == 0);
    CHECK(send_sealed(fd, &wire, verify));
    json_object_put(verify);
    json_object* batch= json_object_new_object();
    json_object* items= json_object_new_array();
    json_object* notice= json_object_new_object();
    json_object* call= json_object_new_object();
    json_object* params= json_object_new_object();
    CHECK(batch && items && notice && call && params);
    CHECK(json_object_object_add(batch, "type",
                                 json_object_new_string("batch")) == 0);
    CHECK(json_object_object_add(batch, "items", items) == 0);
    CHECK(json_object_object_add(notice, "type",
                                 json_object_new_string("notify")) == 0);
    CHECK(json_object_object_add(notice, "method",
                                 json_object_new_string("notice")) == 0);
    CHECK(json_object_object_add(notice, "params", json_object_new_object()) ==
          0);
    CHECK(json_object_array_add(items, notice) == 0);
    CHECK(json_object_object_add(call, "type",
                                 json_object_new_string("call")) == 0);
    CHECK(json_object_object_add(
              call, "id",
              json_object_new_string("00000000000000000000000000000000000000000"
                                     "00000000000000000000002")) == 0);
    CHECK(json_object_object_add(call, "method",
                                 json_object_new_string("app_version")) == 0);
    CHECK(json_object_object_add(params, "seq", json_object_new_int(1)) == 0);
    CHECK(json_object_object_add(call, "params", params) == 0);
    CHECK(json_object_array_add(items, call) == 0);
    CHECK(send_sealed(fd, &wire, batch));
    json_object_put(batch);
read_loop:
    for (;;) {
        json_object* request= recv_sealed(fd, &wire);
        if (!request)
            break;
        const char* action= traa_detail_text_field(request, "action");
        int id= json_object_get_int(traa_detail_field(request, "id"));
        int done= 0;
        if (action && !strcmp(action, "confirm")) {
            atomic_store(&saw_confirm, 1);
            json_object* r= reply_base(id, 200);
            CHECK(json_object_object_add(traa_detail_field(r, "data"),
                                         "valid_for",
                                         json_object_new_int(30)) == 0);
            CHECK(send_sealed(fd, &wire, r));
            json_object_put(r);
        } else if (action && !strcmp(action, "reply")) {
            json_object* list=
                traa_detail_field(traa_detail_field(request, "input"), "items");
            json_object* item= json_object_is_type(list, json_type_array) &&
                                       json_object_array_length(list) == 1
                                   ? json_object_array_get_idx(list, 0)
                                   : NULL;
            json_object* result=
                item ? traa_detail_field(item, "result") : NULL;
            const char* got=
                result ? traa_detail_text_field(result, "version") : NULL;
            if (item && got && !strcmp(got, "1.2.3"))
                atomic_store(&saw_reply, 1);
            json_object* r= reply_base(id, 200);
            CHECK(json_object_object_add(traa_detail_field(r, "data"),
                                         "accepted",
                                         json_object_new_boolean(1)) == 0);
            CHECK(send_sealed(fd, &wire, r));
            json_object_put(r);
        } else if (action && !strcmp(action, "echo")) {
            const char* value= traa_detail_text_field(
                traa_detail_field(request, "input"), "value");
            json_object* r= reply_base(id, 200);
            CHECK(json_object_object_add(
                      traa_detail_field(r, "data"), "value",
                      json_object_new_string(value ? value : "")) == 0);
            CHECK(send_sealed(fd, &wire, r));
            json_object_put(r);
        } else if (action && !strcmp(action, "deny")) {
            json_object* r= json_object_new_object();
            CHECK(r);
            CHECK(json_object_object_add(r, "id", json_object_new_int(id)) ==
                  0);
            CHECK(json_object_object_add(r, "status",
                                         json_object_new_int(403)) == 0);
            CHECK(json_object_object_add(
                      r, "error", json_object_new_string("denied")) == 0);
            CHECK(send_sealed(fd, &wire, r));
            json_object_put(r);
        } else if (action && !strcmp(action, "closed_test")) {
            json_object* closed= json_object_new_object();
            CHECK(closed);
            CHECK(json_object_object_add(
                      closed, "type", json_object_new_string("closed")) == 0);
            CHECK(json_object_object_add(closed, "status",
                                         json_object_new_int(403)) == 0);
            CHECK(json_object_object_add(
                      closed, "error", json_object_new_string("已停用")) == 0);
            CHECK(send_sealed(fd, &wire, closed));
            json_object_put(closed);
            done= 1;
        } else if (action &&
                   (!strcmp(action, "logout") || !strcmp(action, "unbind"))) {
            json_object* r= reply_base(id, 200);
            json_object* data= traa_detail_field(r, "data");
            if (action[0] == 'l')
                CHECK(json_object_object_add(data, "logged_out",
                                             json_object_new_boolean(1)) == 0);
            else
                CHECK(json_object_object_add(data, "unbound",
                                             json_object_new_boolean(1)) == 0 &&
                      json_object_object_add(data, "remaining",
                                             json_object_new_int(0)) == 0);
            CHECK(send_sealed(fd, &wire, r));
            json_object_put(r);
            done= 1;
        } else {
            done= 1;
        }
        json_object_put(request);
        if (done)
            break;
    }
    /* 先半关闭写出 FIN，稍候再 close，避免服务端仍有未读字节时以 RST
     * 丢弃终态帧。 */
    shutdown(fd, SHUT_WR);
    sleep_ms(50);
}

static void* server_loop(void* arg) {
    (void)arg;
    while (!atomic_load(&stop_server)) {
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
    stops++;
    stop_reason= reason;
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
        char value[32], input[64], expected[64], *out= NULL;
        snprintf(value, sizeof(value), "t%d_r%d", id, n);
        snprintf(input, sizeof(input), "{\"value\":\"%s\"}", value);
        snprintf(expected, sizeof(expected), "{\"value\":\"%s\"}", value);
        pthread_barrier_wait(&barrier);
        int rc= traa_call(client, "echo", input, &out);
        pthread_barrier_wait(&barrier);
        if (rc || !out || strcmp(out, expected) || *traa_last_error(client))
            failures++;
        traa_free(out);
    }
    return NULL;
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    EVP_PKEY_CTX* ctx= EVP_PKEY_CTX_new_from_name(NULL, "ED25519", NULL);
    CHECK(ctx && EVP_PKEY_keygen_init(ctx) > 0 &&
          EVP_PKEY_keygen(ctx, &signer) > 0);
    EVP_PKEY_CTX_free(ctx);
    ctx= EVP_PKEY_CTX_new_from_name(NULL, "X25519", NULL);
    CHECK(ctx && EVP_PKEY_keygen_init(ctx) > 0 &&
          EVP_PKEY_keygen(ctx, &receiver) > 0);
    EVP_PKEY_CTX_free(ctx);
    size_t publen= sizeof(receiver_pub);
    CHECK(EVP_PKEY_get_raw_public_key(receiver, receiver_pub, &publen) == 1 &&
          publen == sizeof(receiver_pub));
    unsigned char signer_pub[32];
    publen= sizeof(signer_pub);
    CHECK(EVP_PKEY_get_raw_public_key(signer, signer_pub, &publen) == 1 &&
          publen == sizeof(signer_pub));
    unsigned char pin_text[64];
    int pin_len= EVP_EncodeBlock(pin_text, signer_pub, 32);
    CHECK(pin_len > 0 && pin_len < (int)sizeof(pin_text));
    listen_fd= socket(AF_INET, SOCK_STREAM, 0);
    CHECK(listen_fd >= 0);
    int reuse= 1;
    CHECK(setsockopt(listen_fd, SOL_SOCKET, SO_REUSEADDR, &reuse,
                     sizeof(reuse)) == 0);
    struct sockaddr_in address;
    memset(&address, 0, sizeof(address));
    address.sin_family= AF_INET;
    address.sin_addr.s_addr= htonl(INADDR_LOOPBACK);
    address.sin_port= 0;
    CHECK(bind(listen_fd, (struct sockaddr*)&address, sizeof(address)) == 0 &&
          listen(listen_fd, 4) == 0);
    socklen_t addrlen= sizeof(address);
    CHECK(getsockname(listen_fd, (struct sockaddr*)&address, &addrlen) == 0);
    pthread_t server;
    CHECK(pthread_create(&server, NULL, server_loop, NULL) == 0);
    char url[64];
    snprintf(url, sizeof(url), "http://127.0.0.1:%d",
             (int)ntohs(address.sin_port));
    char pin[64];
    memcpy(pin, pin_text, (size_t)pin_len);
    pin[pin_len]= 0;
    traa_config cfg=
        TRAA_CONFIG_INIT(url, "00000000-0000-0000-0000-000000000000", pin);
    cfg.on_stop= on_stop;
    client= NULL;
    CHECK(traa_create(&cfg, &client) == 0);
    CHECK(traa_on(client, "app_version", app_version, NULL) == 0);
    CHECK(traa_on(client, "notice", notice, NULL) == 0);
    CHECK(traa_login(client, "card", "protocol") == 0 &&
          traa_authorized(client));
    for (int i= 0; i < 300; i++) {
        if (atomic_load(&saw_confirm) && atomic_load(&saw_reply) &&
            notices == 1)
            break;
        sleep_ms(10);
    }
    CHECK(atomic_load(&saw_confirm) && atomic_load(&saw_reply) && notices == 1);
    CHECK(stops == 0);
    pthread_t threads[THREADS];
    int ids[THREADS];
    CHECK(pthread_barrier_init(&barrier, NULL, THREADS) == 0);
    for (int i= 0; i < THREADS; i++) {
        ids[i]= i;
        CHECK(pthread_create(&threads[i], NULL, worker, &ids[i]) == 0);
    }
    for (int i= 0; i < THREADS; i++)
        pthread_join(threads[i], NULL);
    pthread_barrier_destroy(&barrier);
    CHECK(failures == 0 && traa_authorized(client) && stops == 0);
    char* out= NULL;
    CHECK(traa_call(client, "deny", NULL, &out) == 403 && !out &&
          !strcmp(traa_last_error(client), "denied") &&
          traa_authorized(client));
    int closed_rc= traa_call(client, "closed_test", NULL, &out);
    if (closed_rc != 403 || out)
        fprintf(stderr,
                "closed_test rc=%d out=%p err=%s auth=%d stops=%d reason=%d\n",
                closed_rc, (void*)out, traa_last_error(client),
                traa_authorized(client), atomic_load(&stops),
                atomic_load(&stop_reason));
    CHECK(closed_rc == 403 && !out);
    /* 停止原因与 on_stop
     * 由接收线程收尾，等到回调完成再断言，避免与调用返回竞态。 */
    for (int i= 0; i < 200 && atomic_load(&stops) < 1; i++)
        sleep_ms(10);
    CHECK(!traa_authorized(client) && stops == 1 && stop_reason == 403);
    CHECK(traa_login(client, "card2", "protocol") == 0 &&
          traa_authorized(client));
    CHECK(traa_logout(client) == 0 && !traa_authorized(client));
    for (int i= 0; i < 200 && atomic_load(&stops) < 2; i++)
        sleep_ms(10);
    CHECK(stops == 2 && stop_reason == 0);
    traa_destroy(client);
    atomic_store(&stop_server, 1);
    shutdown(listen_fd, SHUT_RDWR);
    pthread_join(server, NULL);
    close(listen_fd);
    EVP_PKEY_free(signer);
    EVP_PKEY_free(receiver);
    puts(
        "C11 protocol: offer/HPKE login, confirm, concurrent calls, notify and "
        "reply batch, business reject, closed frame, relogin and logout OK");
    return 0;
}
