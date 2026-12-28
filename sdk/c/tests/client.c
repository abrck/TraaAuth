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

static const char* echo(const char* params, void* user) {
    (void)user;
    return params;
}
static const char* notice(const char* params, void* user) {
    if (!strcmp(params, "{}"))
        (*(int*)user)++;
    return "{}";
}
static const char* version(const char* params, void* user) {
    (void)params;
    return (const char*)user;
}
static json_object* dispatch(traa_client* c, json_object* msg) {
    json_object* reply= json_object_new_object();
    traa_detail_dispatch(c, msg, reply);
    return reply;
}
/* 字段缺失时 text_field 返回 NULL，先判空再比较，避免回归时直接崩溃。 */
static int text_is(json_object* obj, const char* key, const char* want) {
    const char* v= traa_detail_text_field(obj, key);
    return v && !strcmp(v, want);
}
/* 用临时 Ed25519 密钥按协议格式构造签名 offer。 */
static json_object* signed_offer(EVP_PKEY* key, const unsigned char pub[32],
                                 long long expires) {
    /* 签名原文：前缀、零字节分隔、接收方公钥、十进制到期时间。 */
    unsigned char msg[sizeof("TraaAuth/3 signing") + 32 + 24]=
        "TraaAuth/3 signing";
    size_t off= sizeof("TraaAuth/3 signing");
    memcpy(msg + off, pub, 32);
    off+= 32;
    int digits= snprintf((char*)msg + off, 24, "%lld", (long long)expires);
    unsigned char sig[64];
    size_t n= sizeof(sig);
    EVP_MD_CTX* ctx= EVP_MD_CTX_new();
    if (!ctx || digits <= 0 ||
        EVP_DigestSignInit(ctx, NULL, NULL, NULL, key) != 1 ||
        EVP_DigestSign(ctx, sig, &n, msg, off + (size_t)digits) != 1 ||
        n != sizeof(sig)) {
        EVP_MD_CTX_free(ctx);
        return NULL;
    }
    EVP_MD_CTX_free(ctx);
    char text[128];
    json_object* offer= json_object_new_object();
    int keylen= EVP_EncodeBlock((unsigned char*)text, pub, 32);
    json_object_object_add(offer, "key",
                           json_object_new_string_len(text, keylen));
    int siglen= EVP_EncodeBlock((unsigned char*)text, sig, 64);
    json_object_object_add(offer, "signature",
                           json_object_new_string_len(text, siglen));
    json_object_object_add(offer, "expires", json_object_new_int64(expires));
    return offer;
}
/* 无连接覆盖：Base64 规范校验、offer 验签、密封与 AEAD 防篡改。 */
static int crypto_cases(void) {
    size_t n= 0;
    unsigned char* raw= traa_detail_unbase64("TQ==", &n);
    CHECK(raw && n == 1 && raw[0] == 'M');
    free(raw);
    CHECK(!traa_detail_unbase64("AB==", &n) && /* 非规范填充位 */
          !traa_detail_unbase64("A A=", &n) && /* 带空白 */
          !traa_detail_unbase64("AAA", &n) &&  /* 长度非 4 的倍数 */
          !traa_detail_unbase64("", &n));      /* 空串 */
    EVP_PKEY_CTX* pctx= EVP_PKEY_CTX_new_from_name(NULL, "ED25519", NULL);
    EVP_PKEY* key= NULL;
    CHECK(pctx && EVP_PKEY_keygen_init(pctx) > 0 &&
          EVP_PKEY_keygen(pctx, &key) > 0);
    EVP_PKEY_CTX_free(pctx);
    unsigned char pin[32];
    size_t pinlen= sizeof(pin);
    CHECK(EVP_PKEY_get_raw_public_key(key, pin, &pinlen) == 1 &&
          pinlen == sizeof(pin));
    traa_detail_wire w;
    memset(&w, 0, sizeof(w));
    memcpy(w.pin, pin, sizeof(pin));
    json_object* offer= signed_offer(key, pin, time(NULL) + 60);
    CHECK(offer && traa_detail_verify_offer(&w, offer) &&
          !memcmp(w.receiver, pin, sizeof(pin)));
    json_object_put(offer);
    /* 篡改 key、签名或签名长度、到期时间都被拒绝。 */
    offer= signed_offer(key, pin, time(NULL) + 60);
    CHECK(offer);
    char* text= (char*)json_object_get_string(traa_detail_field(offer, "key"));
    text[0]= text[0] == 'A' ? 'B' : 'A';
    CHECK(!traa_detail_verify_offer(&w, offer));
    json_object_put(offer);
    offer= signed_offer(key, pin, time(NULL) + 60);
    CHECK(offer);
    text= (char*)json_object_get_string(traa_detail_field(offer, "signature"));
    text[0]= text[0] == 'A' ? 'B' : 'A';
    CHECK(!traa_detail_verify_offer(&w, offer));
    json_object_put(offer);
    offer= signed_offer(key, pin, time(NULL) + 60);
    CHECK(offer);
    json_object_object_del(offer, "signature");
    json_object_object_add(offer, "signature", json_object_new_string("TQ=="));
    CHECK(!traa_detail_verify_offer(&w, offer));
    json_object_put(offer);
    offer= signed_offer(key, pin, time(NULL) - 1);
    CHECK(offer && !traa_detail_verify_offer(&w, offer));
    json_object_put(offer);
    /* 密封登录可被对端解封，导出的会话密钥加密回读一致。 */
    EVP_PKEY_CTX* xctx= EVP_PKEY_CTX_new_from_name(NULL, "X25519", NULL);
    EVP_PKEY* recv= NULL;
    CHECK(xctx && EVP_PKEY_keygen_init(xctx) > 0 &&
          EVP_PKEY_keygen(xctx, &recv) > 0);
    EVP_PKEY_CTX_free(xctx);
    unsigned char recv_pub[32];
    size_t publen= sizeof(recv_pub);
    CHECK(EVP_PKEY_get_raw_public_key(recv, recv_pub, &publen) == 1 &&
          publen == sizeof(recv_pub));
    const char* login= "{\"version\":3}";
    json_object* envelope= json_object_new_object();
    OSSL_HPKE_CTX* snd= traa_detail_seal_login(recv_pub, login, envelope);
    CHECK(snd);
    static const OSSL_HPKE_SUITE suite= {OSSL_HPKE_KEM_ID_X25519,
                                         OSSL_HPKE_KDF_ID_HKDF_SHA256,
                                         OSSL_HPKE_AEAD_ID_CHACHA_POLY1305};
    size_t enclen= 0, bodylen= 0;
    unsigned char* enc=
        traa_detail_unbase64(traa_detail_text_field(envelope, "enc"), &enclen);
    unsigned char* body= traa_detail_unbase64(
        traa_detail_text_field(envelope, "body"), &bodylen);
    CHECK(enc && body);
    static const unsigned char info[]= "TraaAuth/3 login";
    OSSL_HPKE_CTX* rcv= OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite,
                                          OSSL_HPKE_ROLE_RECEIVER, NULL, NULL);
    CHECK(rcv &&
          OSSL_HPKE_decap(rcv, enc, enclen, recv, info, sizeof(info) - 1) == 1);
    OSSL_HPKE_CTX* rcv2= OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite,
                                           OSSL_HPKE_ROLE_RECEIVER, NULL, NULL);
    unsigned char* opened= (unsigned char*)malloc(bodylen ? bodylen : 1);
    size_t openlen= bodylen;
    CHECK(opened && rcv2 &&
          OSSL_HPKE_open(rcv, opened, &openlen, NULL, 0, body, bodylen) == 1 &&
          openlen == strlen(login) && !memcmp(opened, login, openlen));
    /* 篡改密文后解封失败。 */
    CHECK(OSSL_HPKE_decap(rcv2, enc, enclen, recv, info, sizeof(info) - 1) ==
          1);
    openlen= bodylen;
    body[0]^= 1;
    CHECK(OSSL_HPKE_open(rcv2, opened, &openlen, NULL, 0, body, bodylen) != 1);
    /* AEAD 帧：两个方向各自封帧后对端开帧一致，方向误用与篡改必须被拒绝。 */
    CHECK(traa_detail_keys(&w, snd));
    traa_detail_wire peer;
    memset(&peer, 0, sizeof(peer));
    CHECK(traa_detail_keys(&peer, rcv));
    char frame[96], saved[96];
    const char* payload= "payload for AEAD check";
    size_t plen= strlen(payload);
    memcpy(frame, payload, plen);
    CHECK(traa_detail_cipher(&w, 0, 1, (unsigned char*)frame, (int)plen) &&
          w.tx == 1);
    memcpy(saved, frame, plen + 16);
    CHECK(traa_detail_cipher(&peer, 0, 0, (unsigned char*)frame, (int)plen) &&
          peer.tx == 1 && !memcmp(frame, payload, plen));
    memcpy(frame, payload, plen);
    CHECK(traa_detail_cipher(&peer, 1, 1, (unsigned char*)frame, (int)plen) &&
          peer.rx == 1);
    CHECK(traa_detail_cipher(&w, 1, 0, (unsigned char*)frame, (int)plen) &&
          w.rx == 1 && !memcmp(frame, payload, plen));
    /* 失败的尝试同样消耗序号：协议要求失败后整条连接丢弃，序号不再复用。 */
    memcpy(frame, saved, plen + 16);
    CHECK(!traa_detail_cipher(&w, 1, 0, (unsigned char*)frame,
                              (int)plen)); /* s2c 槽开 c2s 帧必须失败 */
    memcpy(frame, saved, plen + 16);
    frame[0]^= 1;
    peer.tx= 0; /* 用原 nonce 重放篡改帧，必须失败。 */
    CHECK(!traa_detail_cipher(&peer, 0, 0, (unsigned char*)frame, (int)plen));
    OSSL_HPKE_CTX_free(snd);
    OSSL_HPKE_CTX_free(rcv);
    OSSL_HPKE_CTX_free(rcv2);
    EVP_PKEY_free(recv);
    EVP_PKEY_free(key);
    free(opened);
    free(enc);
    free(body);
    json_object_put(envelope);
    return 0;
}
/* 响应字段按 JSON 类型严格校验：json-c 的 get_boolean
 * 把非空字符串和非零数字当作 true。 */
static int response_cases(void) {
    const char* fields= "{\"a\":true,\"b\":\"false\",\"c\":1,\"d\":false}";
    json_object* obj= traa_detail_parse_object(fields, strlen(fields));
    CHECK(obj && traa_detail_true_field(obj, "a") &&
          !traa_detail_true_field(obj, "b") &&
          !traa_detail_true_field(obj, "c") &&
          !traa_detail_true_field(obj, "d") &&
          !traa_detail_true_field(obj, "missing"));
    json_object_put(obj);
    const char* ok_text= "{\"status\":200,\"data\":{\"x\":1}}";
    const char* array_text= "{\"status\":200,\"data\":[]}";
    const char* empty_text= "{\"status\":200}";
    const char* reject_text= "{\"status\":403,\"error\":\"denied\"}";
    char detail[TRAA_DETAIL_MAX + 1]= "stale";
    json_object* data= NULL;
    json_object* msg= traa_detail_parse_object(ok_text, strlen(ok_text));
    CHECK(msg && traa_detail_response(msg, &data, detail) == TRAA_OK && data);
    json_object_put(data);
    data= NULL;
    json_object_put(msg);
    msg= traa_detail_parse_object(array_text, strlen(array_text));
    CHECK(msg && traa_detail_response(msg, &data, detail) == TRAA_OK && data);
    json_object_put(data);
    data= NULL;
    json_object_put(msg);
    msg= traa_detail_parse_object(empty_text, strlen(empty_text));
    CHECK(msg && traa_detail_response(msg, &data, detail) == TRAA_VERIFY &&
          !data);
    json_object_put(msg);
    msg= traa_detail_parse_object(reject_text, strlen(reject_text));
    detail[0]= 0;
    CHECK(msg && traa_detail_response(msg, &data, detail) == 403 && !data &&
          !strcmp(detail, "denied"));
    json_object_put(msg);
    msg= json_object_new_object();
    json_object_object_add(msg, "valid_for", json_object_new_double(2.5));
    CHECK(traa_detail_expiry(msg, 1000) == 3500);
    json_object_object_del(msg, "valid_for");
    json_object_object_add(msg, "valid_for", json_object_new_int(86401));
    CHECK(traa_detail_expiry(msg, 1000) == 0);
    json_object_object_del(msg, "valid_for");
    json_object_object_add(msg, "valid_for", json_object_new_int(0));
    CHECK(traa_detail_expiry(msg, 1000) == 0);
    json_object_object_del(msg, "valid_for");
    json_object_object_add(msg, "valid_for", json_object_new_string("30"));
    CHECK(traa_detail_expiry(msg, 1000) == 0);
    json_object_put(msg);
    return 0;
}
/* 接收线程先拿到响应：200/403 只唤醒调用方，401 另外返回给接收循环按 401
 * 停止会话。 */
static int pending_cases(traa_client* c) {
    traa_detail_pending req;
    memset(&req, 0, sizeof(req));
#ifdef _WIN32
    InitializeConditionVariable(&req.ready);
#else
    CHECK(pthread_cond_init(&req.ready, NULL) == 0);
#endif
    int done= 0;
    req.id= 7;
    req.action= "test";
    req.next= c->pending;
    c->pending= &req;
    atomic_store(&c->deadline, traa_detail_now_ms() + 5000);
    const char* ok= "{\"id\":7,\"status\":200,\"data\":{\"x\":1}}";
    json_object* msg= traa_detail_parse_object(ok, strlen(ok));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_OK && !done &&
          req.status == TRAA_OK && req.id == 0 && req.result &&
          c->pending == &req);
    json_object_put(req.result);
    req.result= NULL;
    json_object_put(msg);
    req.id= 8;
    const char* reject= "{\"id\":8,\"status\":403,\"error\":\"denied\"}";
    msg= traa_detail_parse_object(reject, strlen(reject));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_OK &&
          req.status == 403 && !req.result && !strcmp(req.detail, "denied"));
    json_object_put(msg);
    req.id= 9;
    const char* unauth= "{\"id\":9,\"status\":401,\"error\":\"expired\"}";
    msg= traa_detail_parse_object(unauth, strlen(unauth));
    CHECK(msg && traa_detail_complete(c, msg, &done) == 401 && !done &&
          req.status == 401 && req.id == 0);
    json_object_put(msg);
    const char* unknown= "{\"id\":10,\"status\":200,\"data\":{}}";
    msg= traa_detail_parse_object(unknown, strlen(unknown));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_VERIFY);
    json_object_put(msg);
    req.id= 11;
    req.result= NULL;
    req.action= "logout";
    const char* logout_bad=
        "{\"id\":11,\"status\":200,\"data\":{\"logged_out\":\"yes\"}}";
    msg= traa_detail_parse_object(logout_bad, strlen(logout_bad));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_VERIFY && !done &&
          req.status == TRAA_VERIFY && !req.result);
    json_object_put(msg);
    req.id= 12;
    const char* logout_ok=
        "{\"id\":12,\"status\":200,\"data\":{\"logged_out\":true}}";
    msg= traa_detail_parse_object(logout_ok, strlen(logout_ok));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_OK && done &&
          req.status == TRAA_OK && req.result);
    json_object_put(req.result);
    req.result= NULL;
    json_object_put(msg);
    done= 0;
    req.id= 13;
    req.action= "unbind";
    const char* unbind_bad=
        "{\"id\":13,\"status\":200,\"data\":{\"unbound\":true,\"remaining\":"
        "\"2\"}}";
    msg= traa_detail_parse_object(unbind_bad, strlen(unbind_bad));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_VERIFY && !done &&
          req.status == TRAA_VERIFY && !req.result);
    json_object_put(msg);
    req.id= 14;
    const char* unbind_big=
        "{\"id\":14,\"status\":200,\"data\":{\"unbound\":true,\"remaining\":"
        "4294967296}}";
    msg= traa_detail_parse_object(unbind_big, strlen(unbind_big));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_VERIFY && !done &&
          req.status == TRAA_VERIFY && !req.result);
    json_object_put(msg);
    req.id= 15;
    const char* unbind_ok=
        "{\"id\":15,\"status\":200,\"data\":{\"unbound\":true,\"remaining\":"
        "2}}";
    msg= traa_detail_parse_object(unbind_ok, strlen(unbind_ok));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_OK && done &&
          req.status == TRAA_OK && req.result);
    json_object_put(req.result);
    req.result= NULL;
    json_object_put(msg);
    done= 0;
    /* confirm 的 200 结果缺少合法 valid_for 是验证失败而不是会话结束。 */
    traa_detail_control* job= (traa_detail_control*)malloc(sizeof(*job));
    CHECK(job);
    memset(job, 0, sizeof(*job));
    job->id= 21;
    job->confirm= 1;
    job->start= traa_detail_now_ms();
    job->next= c->controls;
    c->controls= job;
    const char* bad_confirm= "{\"id\":21,\"status\":200,\"data\":{}}";
    msg= traa_detail_parse_object(bad_confirm, strlen(bad_confirm));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_VERIFY &&
          !c->controls);
    json_object_put(msg);
    job= (traa_detail_control*)malloc(sizeof(*job));
    CHECK(job);
    memset(job, 0, sizeof(*job));
    job->id= 22;
    job->confirm= 1;
    job->start= traa_detail_now_ms();
    job->next= c->controls;
    c->controls= job;
    const char* good_confirm=
        "{\"id\":22,\"status\":200,\"data\":{\"valid_for\":30}}";
    msg= traa_detail_parse_object(good_confirm, strlen(good_confirm));
    CHECK(msg && traa_detail_complete(c, msg, &done) == TRAA_OK &&
          !c->controls &&
          atomic_load(&c->deadline) > traa_detail_now_ms() + 20000);
    json_object_put(msg);
    c->pending= req.next;
    atomic_store(&c->deadline, 0);
#ifndef _WIN32
    pthread_cond_destroy(&req.ready);
#endif
    return 0;
}
/* JSON 严格解析、结束动作字段、closed 终态帧与 verify 挑战校验。 */
static int strict_cases(traa_client* c) {
    const char bad1[]= "{\"a\":1} x";
    const char bad2[]= "{\"a\":1}\0x";
    const char bad3[]= "{\"a\":1}\0";
    const char bad4[]= "{\"a\":NaN}";
    const char bad5[]= "{\"a\":Infinity}";
    const char bad6[]= "{\"a\":-Infinity}";
    const char bad7[]= "{\"a\":1e999}";
    const char bad8[]= "{\"a\":[1,2e999]}";
    const char bad9[]= "{\"a\":{\"b\":NaN}}";
    const char* bad[]= {bad1, bad2, bad3, bad4, bad5, bad6, bad7, bad8, bad9};
    const size_t sizes[]= {
        sizeof(bad1) - 1, sizeof(bad2) - 1, sizeof(bad3) - 1,
        sizeof(bad4) - 1, sizeof(bad5) - 1, sizeof(bad6) - 1,
        sizeof(bad7) - 1, sizeof(bad8) - 1, sizeof(bad9) - 1};
    for (size_t i= 0; i < sizeof(bad) / sizeof(*bad); i++) {
        json_object* v= traa_detail_parse_object(bad[i], sizes[i]);
        CHECK(!v);
    }
    const char whitespace[]= "{\"a\":1}   \t\r\n";
    json_object* obj=
        traa_detail_parse_object(whitespace, sizeof(whitespace) - 1);
    CHECK(obj && json_object_get_int(traa_detail_field(obj, "a")) == 1);
    json_object_put(obj);
    const char dup[]= "{\"a\":1,\"a\":2}";
    obj= traa_detail_parse_object(dup, sizeof(dup) - 1);
    CHECK(obj && json_object_get_int(traa_detail_field(obj, "a")) == 2);
    json_object_put(obj);
    unsigned remaining= 9;
    const char yes[]= "{\"unbound\":true,\"remaining\":3}";
    obj= traa_detail_parse_object(yes, sizeof(yes) - 1);
    CHECK(obj && traa_detail_unbind_ok(obj, &remaining) && remaining == 3);
    json_object_put(obj);
    const char text_remaining[]= "{\"unbound\":true,\"remaining\":\"3\"}";
    obj= traa_detail_parse_object(text_remaining, sizeof(text_remaining) - 1);
    CHECK(obj && !traa_detail_unbind_ok(obj, &remaining) && remaining == 3);
    json_object_put(obj);
    const char max_remaining[]= "{\"unbound\":true,\"remaining\":4294967295}";
    obj= traa_detail_parse_object(max_remaining, sizeof(max_remaining) - 1);
    CHECK(obj && traa_detail_unbind_ok(obj, &remaining) &&
          remaining == 4294967295u);
    json_object_put(obj);
    const char logged_yes[]= "{\"logged_out\":\"yes\"}";
    obj= traa_detail_parse_object(logged_yes, sizeof(logged_yes) - 1);
    CHECK(obj && !traa_detail_logout_ok(obj));
    json_object_put(obj);
    const char logged_true[]= "{\"logged_out\":true}";
    obj= traa_detail_parse_object(logged_true, sizeof(logged_true) - 1);
    CHECK(obj && traa_detail_logout_ok(obj));
    json_object_put(obj);
    const char* closed= "{\"type\":\"closed\",\"status\":403,\"error\":\"x\"}";
    json_object* msg= traa_detail_parse_object(closed, strlen(closed));
    CHECK(msg && traa_detail_handle_message(c, msg) == 403);
    json_object_put(msg);
    const char* closed_bad= "{\"type\":\"closed\",\"status\":200}";
    msg= traa_detail_parse_object(closed_bad, strlen(closed_bad));
    CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_VERIFY);
    json_object_put(msg);
    const char* closed_none= "{\"type\":\"closed\"}";
    msg= traa_detail_parse_object(closed_none, strlen(closed_none));
    CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_VERIFY);
    json_object_put(msg);
    char verify[256];
    char challenge[80];
    memset(challenge, 'a', 65);
    challenge[65]= 0;
    sprintf(verify, "{\"type\":\"verify\",\"challenge\":\"%s\"}", challenge);
    msg= traa_detail_parse_object(verify, strlen(verify));
    CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_VERIFY);
    json_object_put(msg);
    const char* non_hex= "{\"type\":\"verify\",\"challenge\":\"zz\"}";
    msg= traa_detail_parse_object(non_hex, strlen(non_hex));
    CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_VERIFY);
    json_object_put(msg);
    const char* empty_challenge= "{\"type\":\"verify\",\"challenge\":\"\"}";
    msg= traa_detail_parse_object(empty_challenge, strlen(empty_challenge));
    CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_VERIFY);
    json_object_put(msg);
    return 0;
}
int main(void) {
    traa_config cfg= TRAA_CONFIG_INIT(
        "https://example.test", "00000000-0000-0000-0000-000000000000",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    CHECK(!cfg.on_stop && !cfg.user);
    CHECK(*traa_strerror(TRAA_OK) && *traa_strerror(403) &&
          *traa_strerror(-99));
    CHECK(!strcmp(traa_last_error(NULL), traa_strerror(TRAA_INVALID)));
    traa_client* c= NULL;
    CHECK(traa_create(&cfg, &c) == 0 && !traa_authorized(c));
    CHECK(!*traa_last_error(c));
    char name[66];
    memset(name, 'a', 65);
    name[65]= 0;
    CHECK(traa_on(c, name, echo, NULL) == TRAA_INVALID);
    name[64]= 0;
    CHECK(traa_on(c, name, echo, NULL) == TRAA_OK);
    CHECK(traa_on(c, "9version", echo, NULL) == TRAA_INVALID);
    const char* call= "{\"method\":\"version\",\"params\":{},\"id\":\"one\"}";
    json_object *req= traa_detail_parse_object(call, strlen(call)),
                *reply= NULL;
    CHECK(traa_on(c, "version", echo, NULL) == TRAA_OK);
    CHECK(register_version(c, NULL) == TRAA_INVALID);
    CHECK(!strcmp(traa_last_error(c), traa_strerror(TRAA_INVALID)));
    /* 失败的注册不得破坏同名 handler。 */
    reply= dispatch(c, req);
    CHECK(traa_detail_field(reply, "result"));
    json_object_put(reply);
    CHECK(register_version(c, version) == TRAA_OK && !*traa_last_error(c));
    reply= dispatch(c, req);
    CHECK(text_is(reply, "error", "no reply"));
    json_object_put(reply);
    char buffer[15 * 1024 + 2]= "{\"n\":1}";
    CHECK(traa_on(c, "version", version, buffer) == TRAA_OK);
    reply= dispatch(c, req);
    strcpy(buffer, "[]");
    CHECK(json_object_get_int(
              traa_detail_field(traa_detail_field(reply, "result"), "n")) == 1);
    CHECK(text_is(reply, "id", "one"));
    json_object_put(reply);
    reply= dispatch(c, req);
    CHECK(text_is(reply, "error", "invalid reply"));
    json_object_put(reply);
    memset(buffer, ' ', sizeof(buffer) - 1);
    buffer[0]= '{';
    buffer[1]= '}';
    buffer[sizeof(buffer) - 1]= 0;
    reply= dispatch(c, req);
    CHECK(text_is(reply, "error", "result too large"));
    json_object_put(reply);
    buffer[15 * 1024]= 0;
    reply= dispatch(c, req);
    CHECK(traa_detail_field(reply, "result"));
    json_object_put(reply);
    json_object_put(req);
    int notifications= 0;
    CHECK(traa_on(c, "notice", notice, &notifications) == TRAA_OK);
    const char* batch=
        "{\"type\":\"batch\",\"items\":["
        "{\"type\":\"notify\",\"method\":\"notice\",\"params\":{}},"
        "{\"type\":\"notify\",\"method\":\"unknown\",\"params\":{}},"
        "{\"type\":\"notify\",\"method\":\"notice\",\"params\":{}}]}";
    json_object* msg= traa_detail_parse_object(batch, strlen(batch));
    atomic_store(&c->deadline, traa_detail_now_ms() + 5000);
    CHECK(traa_detail_handle_message(c, msg) == TRAA_OK && notifications == 2 &&
          !c->wire.http && !c->controls);
    atomic_store(&c->deadline, 0);
    json_object_put(msg);
    /* 批次数、条目结构与未授权会话在本地校验，无需连接。 */
    const char* invalid_batches[]= {
        "{\"type\":\"batch\",\"items\":[]}",
        "{\"type\":\"batch\",\"items\":[{\"type\":\"wat\",\"method\":\"test\","
        "\"params\":{}}]}",
        "{\"type\":\"batch\",\"items\":[{\"type\":\"call\",\"method\":\"test\","
        "\"params\":{}}]}",
        "{\"type\":\"batch\",\"items\":[{\"type\":\"call\",\"id\":\"one\","
        "\"method\":\"9bad\",\"params\":{}}]}",
        "{\"type\":\"batch\",\"items\":[{\"type\":\"call\",\"id\":\"one\","
        "\"method\":\"test\",\"params\":[]}]}",
    };
    for (size_t i= 0; i < sizeof(invalid_batches) / sizeof(*invalid_batches);
         i++) {
        msg= traa_detail_parse_object(invalid_batches[i],
                                      strlen(invalid_batches[i]));
        CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_VERIFY);
        json_object_put(msg);
    }
    char many[2048];
    int off= sprintf(many, "{\"type\":\"batch\",\"items\":[");
    for (int i= 0; i < 17; i++)
        off+= sprintf(many + off,
                      "%s{\"type\":\"notify\",\"method\":\"notice\","
                      "\"params\":{}}",
                      i ? "," : "");
    sprintf(many + off, "]}");
    msg= traa_detail_parse_object(many, strlen(many));
    CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_VERIFY);
    json_object_put(msg);
    msg= traa_detail_parse_object(
        "{\"type\":\"batch\",\"items\":[{\"type\":\"call\",\"id\":\"one\","
        "\"method\":\"test\",\"params\":{}}]}",
        strlen("{\"type\":\"batch\",\"items\":[{\"type\":\"call\",\"id\":"
               "\"one\",\"method\":\"test\",\"params\":{}}]}"));
    CHECK(msg && traa_detail_handle_message(c, msg) == TRAA_SESSION);
    json_object_put(msg);
    char* out= NULL;
    CHECK(traa_call(c, "test", "{}", &out) == TRAA_SESSION && !out);
    CHECK(!traa_authorized(c) &&
          !strcmp(traa_last_error(c), traa_strerror(TRAA_SESSION)));
    CHECK(traa_call(c, "test", "{\"session\":null}", &out) == TRAA_INVALID);
    CHECK(traa_call(c, "confirm", NULL, &out) == TRAA_INVALID);
    CHECK(traa_call(c, "test", "[]", &out) == TRAA_INVALID);
    CHECK(!strcmp(traa_last_error(c), traa_strerror(TRAA_INVALID)));
    /* 超过 16 KiB 的业务输入在写帧前拒绝，无需连接。 */
    char oversized[16386]= "{\"x\":\"";
    memset(oversized + 6, 'a', 16377);
    oversized[16383]= '"';
    oversized[16384]= '}';
    oversized[16385]= 0;
    atomic_store(&c->deadline, traa_detail_now_ms() + 5000);
    CHECK(traa_call(c, "test", oversized, &out) == TRAA_INVALID && !out);
    atomic_store(&c->deadline, 0);
    /* 超过 98304 字节的帧上限在解析前拒绝。 */
    char huge[98306]= "[";
    memset(huge + 1, ' ', 98304);
    huge[98305]= 0;
    CHECK(traa_call(c, "test", huge, &out) == TRAA_INVALID && !out);
    CHECK(traa_logout(c) == 0 && !*traa_last_error(c));
    if (pending_cases(c))
        return 1;
    if (strict_cases(c))
        return 1;
    traa_destroy(c);
    cfg.public_key= "invalid";
    CHECK(traa_create(&cfg, &c) == TRAA_INVALID && !c);
    if (crypto_cases())
        return 1;
    if (response_cases())
        return 1;
    puts("C11 callback replacement, snapshots, invalid and oversized results, "
         "notifications, protocol bounds, strict responses, crypto and "
         "lifecycle "
         "OK");
    return 0;
}
