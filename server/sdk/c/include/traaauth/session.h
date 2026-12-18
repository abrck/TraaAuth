#ifndef TRAAAUTH_SESSION_H
#define TRAAAUTH_SESSION_H

#include "transport.h"
#include "callbacks.h"
#ifdef _WIN32
#include <process.h>
#endif

static inline void traa_stop(traa_client *c, int reason) {
    if (atomic_exchange(&c->deadline,0LL) && c->cfg.on_stop) c->cfg.on_stop(c->cfg.user,reason);
}

static inline long long traa_expiry(json_object *data, long long start) {
    json_object *v=traa_field(data,"valid_for");
    if (!json_object_is_type(v,json_type_double) && !json_object_is_type(v,json_type_int)) return 0;
    double seconds=json_object_get_double(v);
    return seconds>0 && seconds<=86400 ? start+(long long)(seconds*1000) : 0;
}

static inline int traa_send_session(traa_client *c, traa_wire *wire, const char *action,
                                    json_object *input, json_object **out) {
    long long remaining=atomic_load(&c->deadline)-traa_now_ms();
    if (remaining<=0) return TRAA_SESSION;
    long max_ms=!strcmp(action,"poll") ? 25000 : 5000;
    json_object_object_add(input,"session",json_object_new_string(c->session));
    int rc=traa_exchange(wire,action,input,remaining<max_ms?(long)remaining:max_ms,out);
    /* 解绑成功也会唤醒长轮询，后台可能先观察到会话已结束。 */
    if (!rc && !strcmp(action,"unbind")) return TRAA_OK;
    return traa_authorized(c) ? rc : TRAA_SESSION;
}

static inline int traa_handle_message(traa_client *c, json_object *msg) {
    const char *type=traa_text_field(msg,"type");
    if (!type) return TRAA_VERIFY;
    if (!strcmp(type,"idle")) return TRAA_OK;
    json_object *input=json_object_new_object(), *out=NULL;
    int rc=TRAA_VERIFY;
    if (!strcmp(type,"verify") && traa_text_field(msg,"challenge")) {
        json_object_object_add(input,"challenge",json_object_get(traa_field(msg,"challenge")));
        long long start=traa_now_ms(), old=atomic_load(&c->deadline);
        rc=traa_send_session(c,&c->background,"confirm",input,&out);
        if (!rc) {
            long long end=traa_expiry(out,start);
            if (end<=traa_now_ms() || !atomic_compare_exchange_strong(&c->deadline,&old,end)) rc=TRAA_SESSION;
        }
    } else if (!strcmp(type,"call") && traa_text_field(msg,"id") && traa_text_field(msg,"method") && traa_field(msg,"params")) {
        traa_dispatch(c,msg,input);
        rc=traa_send_session(c,&c->background,"reply",input,&out);
        if (!rc && !json_object_get_boolean(traa_field(out,"accepted"))) rc=TRAA_VERIFY;
        if (rc==409) rc=TRAA_OK;
    }
    json_object_put(out);
    json_object_put(input);
    return rc;
}

#ifdef _WIN32
static inline unsigned __stdcall traa_listen_loop(void *arg) {
#else
static inline void *traa_listen_loop(void *arg) {
#endif
    traa_client *c=(traa_client *)arg;
    int rc=TRAA_SESSION;
    while (traa_authorized(c)) {
        json_object *input=json_object_new_object(), *msg=NULL;
        rc=traa_send_session(c,&c->background,"poll",input,&msg);
        json_object_put(input);
        if (!rc) rc=traa_handle_message(c,msg);
        json_object_put(msg);
        if (rc) break;
    }
    traa_stop(c,rc?rc:TRAA_SESSION);
    return 0;
}

static inline void traa_join_worker(traa_client *c) {
    if (!c->started) return;
#ifdef _WIN32
    WaitForSingleObject(c->worker,INFINITE);
    CloseHandle(c->worker);
#else
    pthread_join(c->worker,NULL);
#endif
    c->started=0;
    OPENSSL_cleanse(c->session,sizeof(c->session));
}

#endif
