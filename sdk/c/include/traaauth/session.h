#ifndef TRAAAUTH_SESSION_H
#define TRAAAUTH_SESSION_H

/* pthread_condattr_setclock 等 POSIX.1-2001 接口需要 feature 宏；在包含
   任何系统头文件之前定义，保证 -std=c11 严格模式下声明可见。 */
#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "callbacks.h"
#include "transport.h"
#include <limits.h>
#ifdef _WIN32
#include <process.h>
#endif

typedef struct traa_detail_control {
    int id, confirm;
    long long start;
    struct traa_detail_control* next;
} traa_detail_control;

/* 每个前台调用在自己的栈上等待。挂起链表用客户端锁，整帧发送用写锁。 */
typedef struct traa_detail_pending {
    int id, status;
    const char* action;
    json_object* result;
    char detail[TRAA_DETAIL_MAX + 1];
#ifdef _WIN32
    CONDITION_VARIABLE ready;
#else
    pthread_cond_t ready;
#endif
    struct traa_detail_pending* next;
} traa_detail_pending;

static inline void traa_detail_stop(traa_client* c, int reason) {
    if (!atomic_exchange(&c->deadline, 0LL))
        return;
    atomic_store(&c->stop_code, reason);
    traa_detail_lock(c);
#ifdef _WIN32
    shutdown(c->wire.fd, SD_BOTH);
#else
    shutdown(c->wire.fd, SHUT_RDWR);
#endif
    for (traa_detail_pending* p= c->pending; p; p= p->next)
        traa_detail_signal(p);
    traa_detail_unlock(c);
    if (c->cfg.on_stop)
        c->cfg.on_stop(c->cfg.user, reason);
}

static inline long long traa_detail_expiry(json_object* data, long long start) {
    json_object* v= traa_detail_field(data, "valid_for");
    if (!json_object_is_type(v, json_type_double) &&
        !json_object_is_type(v, json_type_int))
        return 0;
    double seconds= json_object_get_double(v);
    return seconds > 0 && seconds <= 86400 ? start + (long long)(seconds * 1000)
                                           : 0;
}

/* logout/unbind 的 200 结果字段由接收线程与前台共用同一判断。 */
static inline int traa_detail_logout_ok(json_object* data) {
    return traa_detail_true_field(data, "logged_out");
}

static inline int traa_detail_unbind_ok(json_object* data,
                                        unsigned* remaining) {
    json_object* left= traa_detail_field(data, "remaining");
    if (!traa_detail_true_field(data, "unbound") ||
        !json_object_is_type(left, json_type_int))
        return 0;
    int64_t value= json_object_get_int64(left);
    if (value < 0 || value > (int64_t)UINT_MAX)
        return 0;
    if (remaining)
        *remaining= (unsigned)value;
    return 1;
}

/* 写锁下分配请求 ID，避免与并发的整帧写入交错。 */
static inline int traa_detail_next_id(traa_client* c) {
    c->next_id= c->next_id == INT32_MAX ? 1 : c->next_id + 1;
    return c->next_id;
}

/* 写锁下一次写完一帧，id 由调用方在写锁下分配。 */
static inline int traa_detail_send(traa_client* c, const char* action,
                                   json_object* input, int id,
                                   long long until) {
    if (!traa_authorized(c))
        return TRAA_SESSION;
    if (!input || strlen(traa_detail_json_text(input)) > 16384)
        return TRAA_INVALID;
    json_object* msg= json_object_new_object();
    int rc= TRAA_SYSTEM;
    if (msg && traa_detail_add(msg, "id", json_object_new_int(id)) &&
        traa_detail_add(msg, "action", json_object_new_string(action)) &&
        traa_detail_add(msg, "input", json_object_get(input)))
        rc= traa_detail_write_frame(c, msg, 1, until);
    if (msg)
        json_object_put(msg);
    return rc;
}

static inline int traa_detail_exchange(traa_client* c, const char* action,
                                       json_object* input, json_object** out) {
    traa_detail_pending req;
    req.action= action;
    req.result= NULL;
    req.detail[0]= 0;
#ifdef _WIN32
    InitializeConditionVariable(&req.ready);
#else
    /* 截止时间按单调时钟计算，条件变量同样用单调时钟，系统时钟跳变不影响超时。
     */
    pthread_condattr_t attr;
    int init= pthread_condattr_init(&attr);
    if (!init) {
        init= pthread_condattr_setclock(&attr, CLOCK_MONOTONIC);
        if (!init)
            init= pthread_cond_init(&req.ready, &attr);
        pthread_condattr_destroy(&attr);
    }
    if (init)
        return TRAA_SYSTEM;
#endif
    long long start= traa_detail_now_ms();
    long long until= start + 5000;
    long long expiry= atomic_load(&c->deadline);
    if (expiry < until)
        until= expiry;
    /* 先登记再发送：应答可能在帧写完前到达，接收线程按 id 匹配挂起请求。 */
    traa_detail_wlock(c);
    req.id= traa_detail_next_id(c);
    traa_detail_lock(c);
    req.next= c->pending;
    c->pending= &req;
    traa_detail_unlock(c);
    int rc= traa_detail_send(c, action, input, req.id, until);
    traa_detail_wunlock(c);
    if (rc) {
        traa_detail_lock(c);
        traa_detail_pending** p= &c->pending;
        while (*p != &req)
            p= &(*p)->next;
        *p= req.next;
        traa_detail_unlock(c);
    } else {
        traa_detail_lock(c);
        while (req.id && traa_authorized(c)) {
            /* 等待期间的 confirm 可能续期：每次按当前租约截止与发起后 5
             * 秒重算。
             */
            long long bound= atomic_load(&c->deadline);
            if (bound > start + 5000)
                bound= start + 5000;
            long long ms= bound - traa_detail_now_ms();
            if (ms <= 0)
                break;
#ifdef _WIN32
            if (!SleepConditionVariableCS(&req.ready, &c->lock, (DWORD)ms) &&
                GetLastError() != ERROR_TIMEOUT)
                break;
#else
            struct timespec when;
            clock_gettime(CLOCK_MONOTONIC, &when);
            when.tv_nsec+= (long)(ms % 1000) * 1000000L;
            when.tv_sec+= (time_t)(ms / 1000 + when.tv_nsec / 1000000000L);
            when.tv_nsec%= 1000000000L;
            int waited= pthread_cond_timedwait(&req.ready, &c->lock, &when);
            if (waited && waited != ETIMEDOUT)
                break;
#endif
        }
        traa_detail_pending** p= &c->pending;
        while (*p != &req)
            p= &(*p)->next;
        *p= req.next;
        int ended= atomic_load(&c->stop_code);
        rc= req.id ? (traa_authorized(c) ? TRAA_NETWORK
                                         : (ended ? ended : TRAA_SESSION))
                   : req.status;
        *out= req.result;
        if (rc > 0)
            strcpy(c->error()->text, req.detail);
        traa_detail_unlock(c);
    }
#ifndef _WIN32
    pthread_cond_destroy(&req.ready);
#endif
    if (rc == 401 || (rc < 0 && rc != TRAA_INVALID))
        traa_detail_stop(c, rc);
    return rc;
}

/* 只有接收线程处理主动下行。回执异步等待，避免阻塞前台响应和后续推送。 */
static inline int traa_detail_submit(traa_client* c, int confirm,
                                     json_object* input) {
    traa_detail_control* job= (traa_detail_control*)malloc(sizeof(*job));
    if (!job)
        return TRAA_SYSTEM;
    job->confirm= confirm;
    job->start= traa_detail_now_ms();
    /* 整帧写入由写锁串行化，不占用客户端锁，等待可写不阻塞其他收发。 */
    traa_detail_wlock(c);
    job->id= traa_detail_next_id(c);
    int rc= traa_detail_send(c, confirm ? "confirm" : "reply", input, job->id,
                             job->start + 5000);
    traa_detail_wunlock(c);
    if (rc) {
        free(job);
        return rc;
    }
    job->next= c->controls;
    c->controls= job;
    return TRAA_OK;
}

static inline int traa_detail_send_replies(traa_client* c,
                                           json_object* replies) {
    json_object* input= json_object_new_object();
    int rc= TRAA_SYSTEM;
    if (input && traa_detail_add(input, "items", json_object_get(replies)))
        rc= traa_detail_submit(c, 0, input);
    if (input)
        json_object_put(input);
    return rc;
}

static inline int traa_detail_handle_calls(traa_client* c, json_object* msg) {
    json_object* items= traa_detail_field(msg, "items");
    if (!json_object_is_type(items, json_type_array))
        return TRAA_VERIFY;
    size_t count= json_object_array_length(items);
    if (!count || count > 16)
        return TRAA_VERIFY;
    json_object* replies= json_object_new_array();
    if (!replies)
        return TRAA_SYSTEM;
    size_t overhead= strlen("{\"items\":[]}"), bytes= overhead;
    int rc= TRAA_OK;
    for (size_t i= 0; i < count; i++) {
        json_object* item= json_object_array_get_idx(items, i);
        const char* type= traa_detail_text_field(item, "type");
        int notify= type && !strcmp(type, "notify");
        if (!type ||
            (!notify &&
             (strcmp(type, "call") || !traa_detail_text_field(item, "id"))) ||
            !traa_detail_name_ok(traa_detail_text_field(item, "method")) ||
            !json_object_is_type(traa_detail_field(item, "params"),
                                 json_type_object)) {
            rc= TRAA_VERIFY;
            break;
        }
        if (!traa_authorized(c)) {
            rc= TRAA_SESSION;
            break;
        }
        json_object* reply= notify ? NULL : json_object_new_object();
        if (!notify && !reply) {
            rc= TRAA_SYSTEM;
            break;
        }
        if (traa_detail_dispatch(c, item, reply)) {
            if (reply)
                json_object_put(reply);
            rc= TRAA_SYSTEM;
            break;
        }
        if (notify)
            continue;
        size_t len= strlen(traa_detail_json_text(reply));
        if (len + overhead > 16384) {
            json_object_object_del(reply, "result");
            if (!traa_detail_add(reply, "error",
                                 json_object_new_string("result too large"))) {
                json_object_put(reply);
                rc= TRAA_SYSTEM;
                break;
            }
            len= strlen(traa_detail_json_text(reply));
        }
        if (bytes + len > 16384) {
            rc= traa_detail_send_replies(c, replies);
            if (rc) {
                json_object_put(reply);
                break;
            }
            json_object_put(replies);
            replies= json_object_new_array();
            if (!replies) {
                rc= TRAA_SYSTEM;
                break;
            }
            bytes= overhead;
        }
        if (json_object_array_add(replies, reply)) {
            json_object_put(reply);
            rc= TRAA_SYSTEM;
            break;
        }
        bytes+= len + 1;
    }
    if (!rc && replies && json_object_array_length(replies))
        rc= traa_detail_send_replies(c, replies);
    if (replies)
        json_object_put(replies);
    return rc;
}

static inline int traa_detail_handle_message(traa_client* c, json_object* msg) {
    const char* type= traa_detail_text_field(msg, "type");
    if (!type)
        return TRAA_VERIFY;
    if (!strcmp(type, "batch"))
        return traa_detail_handle_calls(c, msg);
    if (!strcmp(type, "closed")) {
        json_object* status= traa_detail_field(msg, "status");
        int code= json_object_get_int(status);
        if (!json_object_is_type(status, json_type_int) || code < 400 ||
            code > 599)
            return TRAA_VERIFY;
        return code;
    }
    const char* challenge= traa_detail_text_field(msg, "challenge");
    if (strcmp(type, "verify") || !challenge || !*challenge ||
        strlen(challenge) > 64 ||
        strspn(challenge, "0123456789abcdefABCDEF") != strlen(challenge))
        return TRAA_VERIFY;
    json_object* input= json_object_new_object();
    int rc= TRAA_SYSTEM;
    if (input &&
        traa_detail_add(input, "challenge",
                        json_object_get(traa_detail_field(msg, "challenge"))))
        rc= traa_detail_submit(c, 1, input);
    if (input)
        json_object_put(input);
    return rc;
}

static inline int traa_detail_complete(traa_client* c, json_object* msg,
                                       int* done) {
    json_object* value= traa_detail_field(msg, "id");
    if (!json_object_is_type(value, json_type_int) ||
        json_object_get_int64(value) < 1 ||
        json_object_get_int64(value) > INT32_MAX)
        return TRAA_VERIFY;
    int id= json_object_get_int(value);
    traa_detail_control** p= &c->controls;
    while (*p && (*p)->id != id)
        p= &(*p)->next;
    if (*p) {
        traa_detail_control* job= *p;
        *p= job->next;
        json_object* data= NULL;
        int rc= traa_detail_response(msg, &data, NULL);
        if (job->confirm) {
            if (!rc) {
                long long old= atomic_load(&c->deadline),
                          end= traa_detail_expiry(data, job->start),
                          now= traa_detail_now_ms();
                if (!end)
                    rc= TRAA_VERIFY;
                else if (old <= now || end <= now ||
                         !atomic_compare_exchange_strong(&c->deadline, &old,
                                                         end))
                    rc= TRAA_SESSION;
            }
        } else if (rc == 409)
            rc= TRAA_OK;
        else if (!rc && !traa_detail_true_field(data, "accepted"))
            rc= TRAA_VERIFY;
        json_object_put(data);
        free(job);
        return rc;
    }
    traa_detail_lock(c);
    traa_detail_pending* req= c->pending;
    while (req && req->id != id)
        req= req->next;
    if (!req) {
        traa_detail_unlock(c);
        return TRAA_VERIFY;
    }
    req->status= traa_detail_response(msg, &req->result, req->detail);
    /* 唤醒调用方前移交结果，避免两个线程同时释放 json-c 的引用。 */
    if (req->result)
        json_object_object_del(msg, "data");
    /* 结束动作的 200 结果在置 done 前校验，非法响应以 VERIFY 停止且前台同码。
     */
    if (!req->status && ((!strcmp(req->action, "logout") &&
                          !traa_detail_logout_ok(req->result)) ||
                         (!strcmp(req->action, "unbind") &&
                          !traa_detail_unbind_ok(req->result, NULL)))) {
        json_object_put(req->result);
        req->result= NULL;
        req->status= TRAA_VERIFY;
    }
    *done= !req->status &&
           (!strcmp(req->action, "logout") || !strcmp(req->action, "unbind"));
    int status= req->status;
    req->id= 0;
    traa_detail_signal(req);
    traa_detail_unlock(c);
    /* 401 与验证失败由接收线程直接结束会话，避免随后读到 EOF 报成网络错误。
     */
    return status == 401 || status < 0 ? status : TRAA_OK;
}

#ifdef _WIN32
static inline unsigned __stdcall traa_detail_listen_loop(void* arg) {
#else
static inline void* traa_detail_listen_loop(void* arg) {
#endif
    traa_client* c= (traa_client*)arg;
    int rc= TRAA_OK, done= 0;
    while (!done && !rc && traa_authorized(c)) {
        long long until= atomic_load(&c->deadline);
        for (traa_detail_control* p= c->controls; p; p= p->next)
            if (p->start + 5000 < until)
                until= p->start + 5000;
        json_object* msg= NULL;
        rc= traa_detail_read_frame(c, &msg, 1, until);
        if (!rc)
            rc= traa_detail_field(msg, "id")
                    ? traa_detail_complete(c, msg, &done)
                    : traa_detail_handle_message(c, msg);
        json_object_put(msg);
    }
    /* 读取截止时间即租约到期，报告会话结束而不是网络错误；其他读失败保持原码。
     */
    if (!done && rc == TRAA_NETWORK && !traa_authorized(c))
        rc= TRAA_SESSION;
    traa_detail_stop(c, done ? TRAA_OK : (rc ? rc : TRAA_SESSION));
    while (c->controls) {
        traa_detail_control* p= c->controls;
        c->controls= p->next;
        free(p);
    }
    return 0;
}

static inline void traa_detail_join_worker(traa_client* c) {
    if (!c->started)
        return;
#ifdef _WIN32
    WaitForSingleObject(c->worker, INFINITE);
    CloseHandle(c->worker);
#else
    pthread_join(c->worker, NULL);
#endif
    c->started= 0;
    traa_detail_close(&c->wire);
}

#endif
