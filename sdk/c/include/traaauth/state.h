#ifndef TRAAAUTH_STATE_H
#define TRAAAUTH_STATE_H

#include <curl/curl.h>
#include <stdint.h>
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

/* on_stop
 * 可在前台或接收线程触发。业务回调在接收线程执行，不能阻塞等待同一连接。 */
typedef void (*traa_stop_fn)(void* user, int reason);
/* params 仅在回调内有效。返回值由宿主持有，SDK 在回调返回后立即读取，不释放。
 */
typedef const char* (*traa_handler_fn)(const char* params, void* user);

/* url 与 app_id 由 traa_create 深拷贝，public_key 仅在创建时解码；
 * 三个字符串在 traa_create 返回后即可由调用方释放。 */
typedef struct {
    const char* url;
    const char* app_id;
    const char* public_key;
    traa_stop_fn on_stop;
    void* user;
} traa_config;

#define TRAA_CONFIG_INIT(url, app_id, public_key)                              \
    {(url), (app_id), (public_key), 0, 0}

/* 操作成功返回零，失败返回负值或已验证的业务状态码。 */
enum {
    TRAA_OK= 0,
    TRAA_INVALID= -1,
    TRAA_NETWORK= -2,
    TRAA_VERIFY= -3,
    TRAA_SESSION= -4,
    TRAA_SYSTEM= -5
};

/* 与 core/runtime.lua 的 reject 消息字节上限保持一致。 */
#define TRAA_DETAIL_MAX 1024

typedef struct {
    unsigned char pin[32], receiver[32], tx_key[32], rx_key[32];
    uint64_t tx, rx;
    CURL* http;
    curl_socket_t fd;
} traa_detail_wire;

typedef struct {
    const traa_client* client;
    char text[TRAA_DETAIL_MAX + 1];
} traa_detail_error;

/* 头文件会在多个翻译单元中各实例化一次，整个客户端固定使用创建处的线程局部存储。
 */
static inline traa_detail_error* traa_detail_thread_error(void) {
#ifdef __cplusplus
    static thread_local traa_detail_error error;
#elif defined(_MSC_VER)
    static __declspec(thread) traa_detail_error error;
#else
    static _Thread_local traa_detail_error error;
#endif
    return &error;
}

struct traa_client {
    traa_config cfg;
    traa_detail_wire wire;
    struct traa_detail_handler* handlers;
    struct traa_detail_control* controls;
    struct traa_detail_pending* pending;
    traa_detail_error* (*error)(void);
    int next_id, started, had_session;
#ifdef __cplusplus
    std::atomic_llong deadline;
    std::atomic_int stop_code;
#else
    atomic_llong deadline;
    atomic_int stop_code;
#endif
#ifdef _WIN32
    HANDLE worker;
    CRITICAL_SECTION lock, wlock;
#else
    pthread_t worker;
    pthread_mutex_t lock, wlock;
#endif
};

/* lock 保护挂起请求、回调等共享状态和 easy 句柄的短临界区；wlock
 * 独占整帧写入，等待可写期间只持 wlock，不阻塞接收。 */
#ifdef _WIN32
#define traa_detail_lock(c) EnterCriticalSection(&(c)->lock)
#define traa_detail_unlock(c) LeaveCriticalSection(&(c)->lock)
#define traa_detail_wlock(c) EnterCriticalSection(&(c)->wlock)
#define traa_detail_wunlock(c) LeaveCriticalSection(&(c)->wlock)
#define traa_detail_signal(waiter) WakeConditionVariable(&(waiter)->ready)
#else
#define traa_detail_lock(c) pthread_mutex_lock(&(c)->lock)
#define traa_detail_unlock(c) pthread_mutex_unlock(&(c)->lock)
#define traa_detail_wlock(c) pthread_mutex_lock(&(c)->wlock)
#define traa_detail_wunlock(c) pthread_mutex_unlock(&(c)->wlock)
#define traa_detail_signal(waiter) pthread_cond_signal(&(waiter)->ready)
#endif

static inline const char* traa_strerror(int code) {
    switch (code) {
    case TRAA_OK:
        return "Success";
    case TRAA_INVALID:
        return "Invalid argument";
    case TRAA_NETWORK:
        return "Network request failed";
    case TRAA_VERIFY:
        return "Server response verification failed";
    case TRAA_SESSION:
        return "Session is not active";
    case TRAA_SYSTEM:
        return "System error";
    default:
        return code >= 400 && code <= 599 ? "Server rejected the request"
                                          : "Unknown error";
    }
}

/* 本线程最近一次前台操作的错误，成功或操作的是其他客户端时为空串，无需释放。 */
static inline const char* traa_last_error(const traa_client* c) {
    if (!c)
        return traa_strerror(TRAA_INVALID);
    const traa_detail_error* error= c->error();
    return error->client == c ? error->text : "";
}

static inline int traa_detail_finish_front(traa_client* c, int code) {
    if (!c)
        return code;
    traa_detail_error* error= c->error();
    error->client= c;
    if (code == TRAA_OK)
        error->text[0]= 0;
    else if (code < 0 || !error->text[0])
        strcpy(error->text, traa_strerror(code));
    return code;
}

static inline long long traa_detail_now_ms(void) {
#ifdef _WIN32
    return (long long)GetTickCount64();
#else
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000;
#endif
}

/* 本地检查，可在循环中调用。返回真假值，不改变前台错误。 */
static inline int traa_authorized(const traa_client* c) {
    return c && atomic_load(&c->deadline) > traa_detail_now_ms();
}

static inline int traa_detail_name_ok(const char* s) {
    const char* letters=
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_";
    if (!s || !*s || !strchr(letters, *s))
        return 0;
    size_t n= strspn(
        s, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_0123456789");
    return n <= 64 && !s[n];
}

#endif
