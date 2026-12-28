#ifndef TRAAAUTH_H
#define TRAAAUTH_H

#include "traaauth/session.h"

static inline char* traa_detail_copy_string(const char* s) {
    size_t len= strlen(s) + 1;
    char* copy= (char*)malloc(len);
    if (copy)
        memcpy(copy, s, len);
    return copy;
}

static inline int traa_logout(traa_client* c) {
    if (!c)
        return TRAA_INVALID;
    int rc= TRAA_OK;
    if (traa_authorized(c)) {
        json_object* input= json_object_new_object();
        json_object* out= NULL;
        rc= input ? traa_detail_exchange(c, "logout", input, &out)
                  : TRAA_SYSTEM;
        if (!rc && !traa_detail_true_field(out, "logged_out"))
            rc= TRAA_VERIFY;
        json_object_put(out);
        json_object_put(input);
    } else if (atomic_load(&c->deadline)) {
        /* 租约已过期但接收线程尚未停止：按会话结束处理并记录原因。 */
        rc= TRAA_SESSION;
    } else if (c->had_session) {
        /* 会话已由接收线程或前台结束：沿用当时的终止原因，正常结束为 0。 */
        rc= atomic_load(&c->stop_code);
    }
    traa_detail_stop(c, rc);
    traa_detail_join_worker(c);
    return traa_detail_finish_front(c, rc);
}

static inline void traa_detail_delete_client(traa_client* c) {
#ifdef __cplusplus
    delete c;
#else
    free(c);
#endif
}

static inline void traa_destroy(traa_client* c) {
    if (!c)
        return;
    traa_logout(c);
    while (c->handlers) {
        traa_detail_handler* next= c->handlers->next;
        free(c->handlers);
        c->handlers= next;
    }
#ifdef _WIN32
    DeleteCriticalSection(&c->lock);
    DeleteCriticalSection(&c->wlock);
#else
    pthread_mutex_destroy(&c->lock);
    pthread_mutex_destroy(&c->wlock);
#endif
    free((void*)c->cfg.url);
    free((void*)c->cfg.app_id);
    traa_detail_delete_client(c);
}

/* traa_call 和 traa_on 可并发。登录、解绑、退出和销毁须独占客户端，user
 * 由宿主管理。 */
static inline int traa_create(const traa_config* cfg, traa_client** out) {
    if (!out)
        return TRAA_INVALID;
    *out= NULL;
    if (!cfg || !cfg->url || !cfg->app_id || strlen(cfg->app_id) != 36 ||
        strspn(cfg->app_id, "abcdefABCDEF0123456789-") != 36 ||
        (strncmp(cfg->url, "https://", 8) && strncmp(cfg->url, "http://", 7)) ||
        strpbrk(cfg->url, "?#@ \t\r\n"))
        return TRAA_INVALID;
    const char* host= strstr(cfg->url, "://") + 3;
    const char* path= strchr(host, '/');
    if (!*host || (path && (path == host || path[1])))
        return TRAA_INVALID;
#ifdef __cplusplus
    traa_client* c= new (std::nothrow) traa_client{};
#else
    traa_client* c= calloc(1, sizeof(*c));
#endif
    if (!c)
        return TRAA_SYSTEM;
    if (!traa_detail_decode_key(cfg->public_key, c->wire.pin)) {
        traa_detail_delete_client(c);
        return TRAA_INVALID;
    }
    /* libcurl 7.84+（本项目要求 7.85+）首次使用时自动初始化全局状态，
     * 全局生命周期与宿主进程共享，SDK 不持有也不清理。 */
#ifdef _WIN32
    InitializeCriticalSection(&c->lock);
    InitializeCriticalSection(&c->wlock);
#else
    pthread_mutex_init(&c->lock, NULL);
    pthread_mutex_init(&c->wlock, NULL);
#endif
    c->error= traa_detail_thread_error;
    c->cfg= *cfg;
    c->cfg.public_key= NULL;
    c->cfg.app_id= traa_detail_copy_string(cfg->app_id);
    char* url= traa_detail_copy_string(cfg->url);
    c->cfg.url= url;
    atomic_init(&c->deadline, 0LL);
    atomic_init(&c->stop_code, 0);
    if (!url || !c->cfg.app_id) {
        traa_destroy(c);
        return TRAA_SYSTEM;
    }
    size_t n= strlen(url);
    if (url[n - 1] == '/')
        url[n - 1]= 0;
    *out= c;
    return traa_detail_finish_front(c, TRAA_OK);
}

static inline int traa_login(traa_client* c, const char* card,
                             const char* device) {
    if (!c || !card || !device || traa_authorized(c))
        return traa_detail_finish_front(c, TRAA_INVALID);
    traa_detail_join_worker(c);
    c->had_session= 0;
    atomic_store(&c->stop_code, 0);
    json_object *input= json_object_new_object(), *out= NULL;
    json_object_object_add(input, "key", json_object_new_string(card));
    json_object_object_add(input, "device", json_object_new_string(device));
    long long start= traa_detail_now_ms();
    int rc= strlen(traa_detail_json_text(input)) > 16384
                ? TRAA_INVALID
                : traa_detail_handshake(c, input, start + 5000, &out);
    json_object_put(input);
    if (rc) {
        traa_detail_close(&c->wire);
        return traa_detail_finish_front(c, rc);
    }
    long long end= traa_detail_expiry(out, start);
    if (end <= traa_detail_now_ms() || traa_detail_field(out, "session")) {
        traa_detail_close(&c->wire);
        json_object_put(out);
        return traa_detail_finish_front(c, TRAA_VERIFY);
    }
    c->next_id= 0;
    atomic_store(&c->deadline, end);
#ifdef _WIN32
    c->worker=
        (HANDLE)_beginthreadex(NULL, 0, traa_detail_listen_loop, c, 0, NULL);
    c->started= c->worker != NULL;
#else
    c->started=
        pthread_create(&c->worker, NULL, traa_detail_listen_loop, c) == 0;
#endif
    if (!c->started) {
        traa_detail_stop(c, TRAA_SYSTEM);
        traa_detail_close(&c->wire);
        rc= TRAA_SYSTEM;
    } else {
        c->had_session= 1;
    }
    json_object_put(out);
    return traa_detail_finish_front(c, rc);
}

/* 成功后用 traa_free 释放 result 指向的 JSON 字符串。 */
static inline int traa_call(traa_client* c, const char* action,
                            const char* json, char** result) {
    static const char* reserved[]= {"login", "logout", "unbind", "confirm",
                                    "reply"};
    if (!result)
        return traa_detail_finish_front(c, TRAA_INVALID);
    *result= NULL;
    if (!c || !traa_detail_name_ok(action))
        return traa_detail_finish_front(c, TRAA_INVALID);
    for (size_t i= 0; i < sizeof(reserved) / sizeof(*reserved); i++)
        if (!strcmp(action, reserved[i]))
            return traa_detail_finish_front(c, TRAA_INVALID);
    if (!json)
        json= "{}";
    json_object *in= traa_detail_parse_object(json, strlen(json)), *out= NULL,
                *v= NULL;
    if (!in || json_object_object_get_ex(in, "session", &v)) {
        json_object_put(in);
        return traa_detail_finish_front(c, TRAA_INVALID);
    }
    int rc= traa_detail_exchange(c, action, in, &out);
    if (!rc) {
        *result= traa_detail_copy_string(traa_detail_json_text(out));
        if (!*result)
            rc= TRAA_SYSTEM;
    }
    json_object_put(in);
    json_object_put(out);
    return traa_detail_finish_front(c, rc);
}

static inline void traa_free(void* result) { free(result); }

static inline int traa_unbind(traa_client* c, unsigned* remaining) {
    if (!c)
        return TRAA_INVALID;
    json_object* in= json_object_new_object();
    json_object* out= NULL;
    int rc= in ? traa_detail_exchange(c, "unbind", in, &out) : TRAA_SYSTEM;
    if (!rc && !traa_detail_unbind_ok(out, remaining))
        rc= TRAA_VERIFY;
    if (rc <= 0 || rc == 401) {
        traa_detail_stop(c, rc);
        traa_detail_join_worker(c);
    }
    json_object_put(in);
    json_object_put(out);
    return traa_detail_finish_front(c, rc);
}

#endif
