#ifndef TRAAAUTH_STATE_H
#define TRAAAUTH_STATE_H

#include <curl/curl.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef __cplusplus
#include <atomic>
#include <new>
#else
#include <stdatomic.h>
#endif
#ifdef _WIN32
#include <windows.h>
#else
#include <pthread.h>
#endif

typedef struct traa_client traa_client;
typedef struct traa_request traa_request;

/* on_stop 可在前台或接收线程触发，on_update 在登录线程触发，业务回调在接收线程执行。
   参数仅在回调内有效。回调应尽快返回，不要重入前台操作或销毁客户端。 */
typedef void (*traa_stop_fn)(void *user, int reason);
typedef void (*traa_update_fn)(void *user, const char *version, const char *url);
typedef void (*traa_handler_fn)(traa_request *request);

typedef struct {
    const char *url;
    const char *app_id;
    const char *public_key;
    traa_stop_fn on_stop;
    void *user;
    traa_update_fn on_update;
} traa_config;

#define TRAA_CONFIG_INIT(url, app_id, public_key) { (url), (app_id), (public_key), 0, 0, 0 }

/* 操作成功返回零，失败返回负值或已验证的业务状态码。 */
enum { TRAA_OK=0, TRAA_INVALID=-1, TRAA_NETWORK=-2, TRAA_VERIFY=-3,
       TRAA_SESSION=-4, TRAA_SYSTEM=-5 };

/* 与 core/runtime.lua 的 reject 消息字节上限保持一致。 */
#define TRAA_DETAIL_MAX 1024

/* 前台和接收线程各自缓存已验签的短期收件公钥。 */
typedef struct {
    const char *url, *id;
    unsigned char pin[32], receiver[32];
    time_t expires;
    const traa_client *poller;
    CURL *http;
    char *detail; /* 仅前台连接写入客户端的错误缓冲区。 */
} traa_wire;

struct traa_client {
    traa_config cfg;
    traa_wire front, background;
    char session[195];
    struct traa_handler *handlers;
#ifdef __cplusplus
    std::atomic_llong deadline;
#else
    atomic_llong deadline;
#endif
    int started;
    char detail[TRAA_DETAIL_MAX+1];
#ifdef _WIN32
    HANDLE worker;
#else
    pthread_t worker;
#endif
};

static inline const char *traa_strerror(int code) {
    switch (code) {
    case TRAA_OK:      return "Success";
    case TRAA_INVALID: return "Invalid argument";
    case TRAA_NETWORK: return "Network request failed";
    case TRAA_VERIFY:  return "Server response verification failed";
    case TRAA_SESSION: return "Session is not active";
    case TRAA_SYSTEM:  return "System error";
    default: return code>=400 && code<=599 ? "Server rejected the request" : "Unknown error";
    }
}

/* 返回最近一次注册、登录、业务调用、解绑或退出的错误。创建成功及操作成功时为空串。
   仅在前台读取，下次前台操作或销毁后失效，无需释放。创建失败请用 traa_strerror。 */
static inline const char *traa_last_error(const traa_client *c) {
    return c ? c->detail : traa_strerror(TRAA_INVALID);
}

static inline int traa_finish_front(traa_client *c, int code) {
    if (!c) return code;
    if (code==TRAA_OK) c->detail[0]=0;
    else if (code<0 || !c->detail[0]) strcpy(c->detail,traa_strerror(code));
    return code;
}

static inline long long traa_now_ms(void) {
#ifdef _WIN32
    return (long long)GetTickCount64();
#else
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC,&t);
    return (long long)t.tv_sec*1000+t.tv_nsec/1000000;
#endif
}

/* 本地检查，可在循环中调用。返回真假值，不改变前台错误。 */
static inline int traa_authorized(const traa_client *c) {
    return c && atomic_load(&c->deadline)>traa_now_ms();
}

static inline int traa_name_ok(const char *s) {
    const char *letters="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_";
    return s && *s && strchr(letters,*s) && strlen(s)<=64 &&
        strspn(s,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_0123456789")==strlen(s);
}

#endif
