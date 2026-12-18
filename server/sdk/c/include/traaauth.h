#ifndef TRAAAUTH_H
#define TRAAAUTH_H

#include "traaauth/session.h"

static inline char *traa_copy_string(const char *s) {
    size_t len=strlen(s)+1;
    char *copy=(char *)malloc(len);
    if (copy) memcpy(copy,s,len);
    return copy;
}

static inline int traa_logout(traa_client *c) {
    if (!c) return TRAA_INVALID;
    int rc=TRAA_OK;
    if (atomic_load(&c->deadline)) {
        traa_stop(c,TRAA_OK);
        json_object *input=json_object_new_object(), *out=NULL;
        json_object_object_add(input,"session",json_object_new_string(c->session));
        rc=traa_exchange(&c->front,"logout",input,5000,&out);
        if (!rc && !json_object_get_boolean(traa_field(out,"logged_out"))) rc=TRAA_VERIFY;
        json_object_put(out);
        json_object_put(input);
    }
    traa_join_worker(c);
    return traa_finish_front(c,rc);
}

static inline void traa_delete_client(traa_client *c) {
#ifdef __cplusplus
    delete c;
#else
    free(c);
#endif
}

static inline void traa_destroy(traa_client *c) {
    if (!c) return;
    traa_logout(c);
    while (c->handlers) {
        traa_handler *next=c->handlers->next;
        free(c->handlers);
        c->handlers=next;
    }
    curl_easy_cleanup(c->front.http);
    curl_easy_cleanup(c->background.http);
    free((void *)c->cfg.url);
    free((void *)c->cfg.app_id);
    traa_delete_client(c);
    curl_global_cleanup();
}

/* 同一客户端的前台操作须串行。所有 user 指针由调用方保管，保持有效至销毁完成。 */
static inline int traa_create(const traa_config *cfg, traa_client **out) {
    if (!out) return TRAA_INVALID;
    *out=NULL;
    if (!cfg || !cfg->url || !cfg->app_id || strlen(cfg->app_id)!=36 ||
        strspn(cfg->app_id,"abcdefABCDEF0123456789-")!=36 ||
        (strncmp(cfg->url,"https://",8) && strncmp(cfg->url,"http://",7)) ||
        strpbrk(cfg->url,"?#@")) return TRAA_INVALID;
#ifdef __cplusplus
    traa_client *c=new (std::nothrow) traa_client{};
#else
    traa_client *c=calloc(1,sizeof(*c));
#endif
    if (!c) return TRAA_SYSTEM;
    if (!traa_decode_key(cfg->public_key,c->front.pin)) { traa_delete_client(c); return TRAA_INVALID; }
    if (curl_global_init(CURL_GLOBAL_DEFAULT)!=CURLE_OK) { traa_delete_client(c); return TRAA_SYSTEM; }
    c->cfg=*cfg;
    c->cfg.public_key=NULL;
    c->cfg.app_id=traa_copy_string(cfg->app_id);
    char *url=traa_copy_string(cfg->url);
    c->cfg.url=url;
    atomic_init(&c->deadline,0LL);
    if (!url || !c->cfg.app_id) { traa_destroy(c); return TRAA_SYSTEM; }
    size_t n=strlen(url);
    if (url[n-1]=='/') url[n-1]=0;
    c->front.id=c->cfg.app_id;
    c->front.url=url;
    c->front.detail=c->detail;
    *out=c;
    return TRAA_OK;
}

static inline int traa_login(traa_client *c, const char *card, const char *device) {
    if (!c || !card || !device || traa_authorized(c)) return traa_finish_front(c,TRAA_INVALID);
    traa_join_worker(c);
    json_object *input=json_object_new_object(), *out=NULL;
    json_object_object_add(input,"key",json_object_new_string(card));
    json_object_object_add(input,"device",json_object_new_string(device));
    long long start=traa_now_ms();
    int rc=traa_exchange(&c->front,"login",input,5000,&out);
    json_object_put(input);
    if (rc) return traa_finish_front(c,rc);
    long long end=traa_expiry(out,start);
    const char *token=traa_text_field(out,"session");
    if (!token || !*token || strlen(token)>=sizeof(c->session) || end<=traa_now_ms()) {
        json_object_put(out);
        return traa_finish_front(c,TRAA_VERIFY);
    }
    strcpy(c->session,token);
    /* 复制本次登录的验签结果。长轮询独占自己的连接。 */
    CURL *background_http=c->background.http;
    c->background=c->front;
    c->background.http=background_http;
    c->background.detail=NULL;
    c->background.poller=c;
    atomic_store(&c->deadline,end);
#ifdef _WIN32
    c->worker=(HANDLE)_beginthreadex(NULL,0,traa_listen_loop,c,0,NULL);
    c->started=c->worker!=NULL;
#else
    c->started=pthread_create(&c->worker,NULL,traa_listen_loop,c)==0;
#endif
    json_object *update=traa_field(out,"update");
    if (!c->started) {
        traa_logout(c);
        rc=TRAA_SYSTEM;
    } else if (c->cfg.on_update && traa_text_field(update,"version") && traa_text_field(update,"url")) {
        c->cfg.on_update(c->cfg.user,traa_text_field(update,"version"),traa_text_field(update,"url"));
    }
    json_object_put(out);
    return traa_finish_front(c,rc);
}

/* 成功后用 traa_free 释放 result 指向的 JSON 字符串。 */
static inline int traa_call(traa_client *c, const char *action, const char *json, char **result) {
    static const char *reserved[]={"login","logout","unbind","poll","confirm","reply"};
    if (!result) return traa_finish_front(c,TRAA_INVALID);
    *result=NULL;
    if (!c || !traa_name_ok(action)) return traa_finish_front(c,TRAA_INVALID);
    for (size_t i=0;i<sizeof(reserved)/sizeof(*reserved);i++)
        if (!strcmp(action,reserved[i])) return traa_finish_front(c,TRAA_INVALID);
    if (!json) json="{}";
    json_object *in=traa_parse_object(json,strlen(json)), *out=NULL, *v=NULL;
    if (!in || json_object_object_get_ex(in,"session",&v)) { json_object_put(in); return traa_finish_front(c,TRAA_INVALID); }
    int rc=traa_send_session(c,&c->front,action,in,&out);
    if (!rc) {
        *result=traa_copy_string(traa_json_text(out));
        if (!*result) rc=TRAA_SYSTEM;
    } else if (rc==401 || (rc<0 && rc!=TRAA_INVALID)) traa_stop(c,rc);
    json_object_put(in);
    json_object_put(out);
    return traa_finish_front(c,rc);
}

static inline void traa_free(void *result) { free(result); }

static inline int traa_unbind(traa_client *c, unsigned *remaining) {
    if (!c) return TRAA_INVALID;
    json_object *in=json_object_new_object(), *out=NULL;
    int rc=traa_send_session(c,&c->front,"unbind",in,&out);
    if (!rc && remaining) *remaining=(unsigned)json_object_get_int(traa_field(out,"remaining"));
    if (rc<=0 || rc==401) { traa_stop(c,rc); traa_join_worker(c); }
    json_object_put(in);
    json_object_put(out);
    return traa_finish_front(c,rc);
}

#endif
