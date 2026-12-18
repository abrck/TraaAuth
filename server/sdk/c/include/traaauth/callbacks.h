#ifndef TRAAAUTH_CALLBACKS_H
#define TRAAAUTH_CALLBACKS_H

#include "state.h"
#include "json.h"

typedef struct traa_handler {
    char name[65];
    traa_handler_fn fn;
    void *user;
    struct traa_handler *next;
} traa_handler;

struct traa_request {
    const char *params;
    void *user;
    json_object *result;
};

/* 登录前注册。请求与参数只在当前回调中有效，回调结束前答复一次。 */
#define TRAA_ON(client, fn, user) traa_on((client), #fn, (fn), (user))

static inline int traa_on(traa_client *c, const char *name, traa_handler_fn fn, void *user) {
    if (!c || c->started || !traa_name_ok(name) || !fn) return traa_finish_front(c,TRAA_INVALID);
    for (traa_handler *h=c->handlers; h; h=h->next) if (!strcmp(name,h->name)) return traa_finish_front(c,TRAA_INVALID);
    traa_handler *h=(traa_handler *)malloc(sizeof(*h));
    if (!h) return traa_finish_front(c,TRAA_SYSTEM);
    strcpy(h->name,name);
    h->fn=fn;
    h->user=user;
    h->next=c->handlers;
    c->handlers=h;
    return traa_finish_front(c,TRAA_OK);
}

static inline const char *traa_params(const traa_request *req) { return req->params; }
static inline void *traa_user(const traa_request *req) { return req->user; }
static inline int traa_reply(traa_request *req, const char *json) {
    if (!req || req->result || !json || strlen(json)>15*1024) return TRAA_INVALID;
    req->result=traa_parse_object(json,strlen(json));
    return req->result ? TRAA_OK : TRAA_INVALID;
}

static inline void traa_dispatch(traa_client *c, json_object *msg, json_object *input) {
    const char *method=traa_text_field(msg,"method");
    traa_handler *h=c->handlers;
    while (h && strcmp(method,h->name)) h=h->next;
    traa_request req={traa_json_text(traa_field(msg,"params")),h?h->user:NULL,NULL};
    if (h) h->fn(&req);
    json_object_object_add(input,"id",json_object_get(traa_field(msg,"id")));
    if (req.result) json_object_object_add(input,"result",req.result);
    else json_object_object_add(input,"error",json_object_new_string(h?"no reply":"not registered"));
}

#endif
