#ifndef TRAAAUTH_CALLBACKS_H
#define TRAAAUTH_CALLBACKS_H

#include "json.h"
#include "state.h"

typedef struct traa_detail_handler {
    char name[65];
    traa_handler_fn fn;
    void* user;
    struct traa_detail_handler* next;
} traa_detail_handler;

/* 调用方持有客户端锁，回调本身在解锁后执行。 */
static inline traa_detail_handler* traa_detail_find_handler(traa_client* c,
                                                            const char* name) {
    for (traa_detail_handler* h= c->handlers; h; h= h->next)
        if (!strcmp(name, h->name))
            return h;
    return NULL;
}

/* 登录前后均可注册。同名替换不影响已开始的回调，旧 user
 * 需存活到该回调处理完毕。 */
static inline int traa_on(traa_client* c, const char* name, traa_handler_fn fn,
                          void* user) {
    if (!c || !traa_detail_name_ok(name) || !fn)
        return traa_detail_finish_front(c, TRAA_INVALID);
    traa_detail_lock(c);
    traa_detail_handler* h= traa_detail_find_handler(c, name);
    if (!h) {
        h= (traa_detail_handler*)malloc(sizeof(*h));
        if (!h) {
            traa_detail_unlock(c);
            return traa_detail_finish_front(c, TRAA_SYSTEM);
        }
        strcpy(h->name, name);
        h->next= c->handlers;
        c->handlers= h;
    }
    h->fn= fn;
    h->user= user;
    traa_detail_unlock(c);
    return traa_detail_finish_front(c, TRAA_OK);
}

static inline int traa_detail_dispatch(traa_client* c, json_object* msg,
                                       json_object* input) {
    const char* method= traa_detail_text_field(msg, "method");
    traa_detail_lock(c);
    traa_detail_handler* h= traa_detail_find_handler(c, method);
    traa_handler_fn fn= h ? h->fn : NULL;
    void* user= h ? h->user : NULL;
    traa_detail_unlock(c);

    const char* text=
        fn ? fn(traa_detail_json_text(traa_detail_field(msg, "params")), user)
           : NULL;
    if (!input)
        return 0;
    if (!traa_detail_add(input, "id",
                         json_object_get(traa_detail_field(msg, "id"))))
        return -1;
    size_t len= text ? strlen(text) : 0;
    json_object* result=
        len && len <= 15 * 1024 ? traa_detail_parse_object(text, len) : NULL;
    if (result) {
        if (!traa_detail_add(input, "result", result))
            return -1;
    } else {
        const char* reason= !fn               ? "not registered"
                            : !text           ? "no reply"
                            : len > 15 * 1024 ? "result too large"
                                              : "invalid reply";
        if (!traa_detail_add(input, "error", json_object_new_string(reason)))
            return -1;
    }
    return 0;
}

#endif
