#ifndef TRAAAUTH_CLIENT_H
#define TRAAAUTH_CLIENT_H

typedef struct traa_detail_control {
    int id;
    long long start;
    struct traa_detail_control* next;
} traa_detail_control;

typedef struct traa_detail_pending {
    int id, status;
    const char* action;
    char* result;
    char detail[TRAA_DETAIL_MAX + 1];
    traa_detail_cond_t ready;
    struct traa_detail_pending* next;
} traa_detail_pending;

struct traa_client {
    traa_config cfg;
    int timeout_ms;
    traa_detail_wire wire;
    traa_detail_control* controls;
    traa_detail_pending* pending;
    int next_id, started, had_session;
    traa_detail_a64 deadline;
    traa_detail_a32 stop_code;
    traa_detail_thread_t worker;
    traa_detail_mutex_t lock, wlock;
};

static TRAA_DETAIL_TLS struct {
    const traa_client* client;
    char text[TRAA_DETAIL_MAX + 1];
} traa_detail_tls_err;

static int traa_detail_finish_front(traa_client* c, int code) {
    if (!c)
        return code;
    traa_detail_tls_err.client= c;
    if (code == TRAA_OK)
        traa_detail_tls_err.text[0]= '\0';
    else if (code < 0 || !traa_detail_tls_err.text[0])
        traa_detail_strcopy(traa_detail_tls_err.text,
                            sizeof(traa_detail_tls_err.text),
                            traa_strerror(code));
    return code;
}

static int traa_detail_name_ok(const char* s) {
    static const char alpha[]=
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_";
    static const char alnum[]=
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_0123456789";
    if (!s || !*s || !strchr(alpha, *s))
        return 0;
    size_t n= strspn(s, alnum);
    return n <= 64 && !s[n];
}

static int traa_detail_io(traa_client* c, int wr, unsigned char* p, size_t len,
                          long long deadline) {
    if (!wr && c->wire.rpos < c->wire.rlen) {
        size_t avail= c->wire.rlen - c->wire.rpos;
        size_t take= avail < len ? avail : len;
        memcpy(p, c->wire.rbuf + c->wire.rpos, take);
        c->wire.rpos+= take;
        if (c->wire.rpos == c->wire.rlen)
            c->wire.rpos= c->wire.rlen= 0;
        p+= take;
        len-= take;
    }
    while (len) {
        if (deadline - traa_detail_now_ms() <= 0)
            return TRAA_NETWORK;
        traa_detail_mutex_lock(&c->lock);
        traa_detail_sock_t fd= c->wire.fd;
        int n= wr ? traa_detail_raw_send(fd, p, len)
                  : traa_detail_raw_recv(fd, p, len);
        traa_detail_mutex_unlock(&c->lock);
        if (n > 0) {
            p+= n;
            len-= (size_t)n;
            continue;
        }
        if (n < 0 || !traa_detail_poll_wait(fd, wr, deadline))
            return TRAA_NETWORK;
    }
    return TRAA_OK;
}

static int traa_detail_recv_some(traa_client* c, unsigned char* p, size_t cap,
                                 long long deadline) {
    for (;;) {
        if (deadline - traa_detail_now_ms() <= 0)
            return -1;
        traa_detail_mutex_lock(&c->lock);
        traa_detail_sock_t fd= c->wire.fd;
        int n= traa_detail_raw_recv(fd, p, cap);
        traa_detail_mutex_unlock(&c->lock);
        if (n > 0)
            return n;
        if (n < 0 || !traa_detail_poll_wait(fd, 0, deadline))
            return -1;
    }
}

static int traa_detail_upgrade(traa_client* c, long long deadline) {
    char host[256], port[16], hdr[280];
    if (!traa_detail_parse_http_origin(c->cfg.url, host, port, hdr))
        return TRAA_INVALID;
    int rc= traa_detail_tcp_connect(&c->wire, host, port, deadline);
    if (rc)
        return rc;
    char req[1024], res[8193];
    int n= snprintf(req, sizeof(req),
                    "GET /api/realtime HTTP/1.1\r\nHost: %s\r\n"
                    "Connection: Upgrade\r\nUpgrade: traaauth/3\r\n\r\n",
                    hdr);
    if (n <= 0 || (size_t)n >= sizeof(req))
        return TRAA_INVALID;
    if ((rc= traa_detail_io(c, 1, (unsigned char*)req, (size_t)n, deadline)) !=
        0)
        return rc;
    size_t total= 0;
    while (total < sizeof(res) - 1) {
        size_t space= sizeof(res) - 1 - total;
        size_t chunk=
            space < sizeof(c->wire.rbuf) ? space : sizeof(c->wire.rbuf);
        int got= traa_detail_recv_some(c, (unsigned char*)res + total, chunk,
                                       deadline);
        if (got <= 0)
            return TRAA_NETWORK;
        size_t scan_from= total >= 3 ? total - 3 : 0;
        total+= (size_t)got;
        for (size_t i= scan_from; i + 4 <= total; i++) {
            if (!memcmp(res + i, "\r\n\r\n", 4)) {
                size_t hdr_end= i + 4;
                size_t extra= total - hdr_end;
                if (extra > 0) {
                    memcpy(c->wire.rbuf, res + hdr_end, extra);
                    c->wire.rpos= 0;
                    c->wire.rlen= extra;
                }
                for (size_t k= 0; k < hdr_end; k++)
                    res[k]= (char)tolower((unsigned char)res[k]);
                res[hdr_end]= '\0';
                return !strncmp(res, "http/1.1 101 ", 13) &&
                               strstr(res, "\r\nupgrade: traaauth/3\r\n") &&
                               strstr(res, "\r\nconnection: upgrade\r\n")
                           ? TRAA_OK
                           : TRAA_VERIFY;
            }
        }
    }
    return TRAA_VERIFY;
}

static int traa_detail_write_frame(traa_client* c, const char* text, size_t n,
                                   int sealed, long long deadline) {
    size_t len= n + (sealed ? 16 : 0);
    if (len > TRAA_DETAIL_FRAME_MAX)
        return TRAA_INVALID;
    unsigned char stack[1024];
    unsigned char* buf=
        4 + len <= sizeof(stack) ? stack : (unsigned char*)TRAA_MALLOC(4 + len);
    if (!buf)
        return TRAA_SYSTEM;
    traa_detail_put_be32(buf, (uint32_t)len);
    memcpy(buf + 4, text, n);
    int rc= TRAA_SYSTEM;
    if (!sealed || traa_detail_wire_cipher(&c->wire, 0, 1, buf + 4, n))
        rc= traa_detail_io(c, 1, buf, 4 + len, deadline);
    crypto_wipe(buf, 4 + len);
    if (buf != stack)
        TRAA_FREE(buf);
    return rc;
}

static int traa_detail_read_frame(traa_client* c, char** out_json, int* out_len,
                                  int sealed, long long deadline) {
    *out_json= NULL;
    *out_len= 0;
    unsigned char sz[4];
    int rc= traa_detail_io(c, 0, sz, 4, deadline);
    if (rc)
        return rc;
    size_t len= traa_detail_be32(sz);
    if (!len || len > TRAA_DETAIL_FRAME_MAX || (sealed && len <= 16))
        return TRAA_VERIFY;
    unsigned char* buf= (unsigned char*)TRAA_MALLOC(len + 1);
    if (!buf)
        return TRAA_SYSTEM;
    rc= traa_detail_io(c, 0, buf, len, deadline);
    if (!rc && sealed) {
        len-= 16;
        if (!traa_detail_wire_cipher(&c->wire, 1, 0, buf, len))
            rc= TRAA_VERIFY;
    }
    if (!rc) {
        buf[len]= '\0';
        if (!traa_detail_json_valid_object((const char*)buf, len))
            rc= TRAA_VERIFY;
    }
    if (rc) {
        crypto_wipe(buf, len);
        TRAA_FREE(buf);
        return rc;
    }
    *out_json= (char*)buf;
    *out_len= (int)len;
    return TRAA_OK;
}

static int traa_detail_parse_response(const char* msg, int msg_len,
                                      char** data_out, char* detail) {
    int64_t code= 0;
    if (!traa_detail_json_obj_i64(msg, msg_len, "status", &code) ||
        code < 100 || code > 599)
        return TRAA_VERIFY;
    if (code == 200) {
        const char* dp= NULL;
        int dlen= 0;
        int dt= traa_detail_json_find_last(msg, msg_len, "data", &dp, &dlen);
        if (dt != MJSON_TOK_OBJECT && dt != MJSON_TOK_ARRAY)
            return TRAA_VERIFY;
        if (data_out) {
            char* copy= (char*)TRAA_MALLOC((size_t)dlen + 1);
            if (!copy)
                return TRAA_SYSTEM;
            memcpy(copy, dp, (size_t)dlen);
            copy[dlen]= '\0';
            *data_out= copy;
        }
        return TRAA_OK;
    }
    if (code < 400)
        return TRAA_VERIFY;
    if (detail) {
        if (traa_detail_json_obj_str(msg, msg_len, "error", detail,
                                     TRAA_DETAIL_MAX + 1) < 0)
            detail[0]= '\0';
    }
    return (int)code;
}

static int traa_detail_handshake(traa_client* c, const char* action,
                                 const char* input_json, long long deadline,
                                 char** data_out) {
    int rc= traa_detail_upgrade(c, deadline);
    if (rc)
        return rc;
    char* offer= NULL;
    int offer_len= 0;
    rc= traa_detail_read_frame(c, &offer, &offer_len, 0, deadline);
    if (rc)
        return rc;
    int ok= traa_detail_verify_offer(&c->wire, offer, offer_len);
    TRAA_FREE(offer);
    if (!ok)
        return TRAA_VERIFY;

    traa_detail_jbuf jb;
    traa_detail_jbuf_init(&jb);
    mjson_printf(traa_detail_jbuf_fn, &jb,
                 "{\"version\":3,\"id\":%Q,\"action\":%Q,\"input\":%s}",
                 c->cfg.app_id, action, input_json);
    if (jb.err) {
        traa_detail_jbuf_wipe_free(&jb);
        return TRAA_SYSTEM;
    }
    static const unsigned char info[]= "TraaAuth/3 login";
    traa_detail_hpke_ctx hctx;
    unsigned char enc[32];
    size_t cipher_len= jb.len + 16;
    unsigned char* cipher= (unsigned char*)TRAA_MALLOC(cipher_len);
    int sealed= cipher &&
                traa_detail_hpke_setup_sender(&hctx, enc, c->wire.receiver,
                                              info, sizeof(info) - 1) &&
                traa_detail_hpke_seal(&hctx, (const unsigned char*)jb.ptr,
                                      jb.len, cipher);
    traa_detail_jbuf_wipe_free(&jb);
    if (!sealed) {
        crypto_wipe(&hctx, sizeof(hctx));
        TRAA_FREE(cipher);
        return TRAA_SYSTEM;
    }
    c->wire.tx= c->wire.rx= 0;
    int keys_ok= traa_detail_hpke_export(&hctx, traa_detail_aad_c2s,
                                         sizeof(traa_detail_aad_c2s) - 1,
                                         c->wire.tx_key, 32) &&
                 traa_detail_hpke_export(&hctx, traa_detail_aad_s2c,
                                         sizeof(traa_detail_aad_s2c) - 1,
                                         c->wire.rx_key, 32);
    crypto_wipe(&hctx, sizeof(hctx));

    char key_b64[64], enc_b64[64];
    char* body_b64= (char*)TRAA_MALLOC(4 * ((cipher_len + 2) / 3) + 1);
    traa_detail_jbuf env;
    traa_detail_jbuf_init(&env);
    if (keys_ok && body_b64) {
        traa_detail_b64_encode(key_b64, c->wire.receiver, 32);
        traa_detail_b64_encode(enc_b64, enc, 32);
        traa_detail_b64_encode(body_b64, cipher, cipher_len);
        mjson_printf(traa_detail_jbuf_fn, &env,
                     "{\"key\":%Q,\"enc\":%Q,\"body\":%Q}", key_b64, enc_b64,
                     body_b64);
    }
    TRAA_FREE(cipher);
    TRAA_FREE(body_b64);
    if (!keys_ok || env.err) {
        traa_detail_jbuf_free(&env);
        return TRAA_SYSTEM;
    }
    rc= traa_detail_write_frame(c, env.ptr, env.len, 0, deadline);
    traa_detail_jbuf_free(&env);
    if (rc)
        return rc;

    char* msg= NULL;
    int mlen= 0;
    rc= traa_detail_read_frame(c, &msg, &mlen, 1, deadline);
    if (!rc) {
        int64_t id= -1;
        rc= traa_detail_json_obj_i64(msg, mlen, "id", &id) && id == 0
                ? traa_detail_parse_response(msg, mlen, data_out,
                                             traa_detail_tls_err.text)
                : TRAA_VERIFY;
    }
    TRAA_FREE(msg);
    return rc;
}

static void traa_detail_stop(traa_client* c, int reason) {
    if (!traa_detail_a64_xchg(&c->deadline, 0LL))
        return;
    traa_detail_a32_store(&c->stop_code, reason);
    traa_detail_mutex_lock(&c->lock);
    traa_detail_sock_shutdown(c->wire.fd);
    for (traa_detail_pending* p= c->pending; p; p= p->next)
        traa_detail_cond_signal(&p->ready);
    traa_detail_mutex_unlock(&c->lock);
    if (c->cfg.on_stop)
        c->cfg.on_stop(c->cfg.user, reason);
}

static long long traa_detail_expiry(const char* data, int dlen,
                                    long long start) {
    double secs= 0;
    if (!traa_detail_json_obj_num(data, dlen, "valid_for", &secs))
        return 0;
    return secs > 0 && secs <= 86400 ? start + (long long)(secs * 1000) : 0;
}

static int traa_detail_unbind_ok(const char* data, int dlen,
                                 unsigned* remaining) {
    int64_t left= 0;
    if (!traa_detail_json_obj_true(data, dlen, "unbound") ||
        !traa_detail_json_obj_i64(data, dlen, "remaining", &left) || left < 0 ||
        left > (int64_t)UINT_MAX)
        return 0;
    if (remaining)
        *remaining= (unsigned)left;
    return 1;
}

static int traa_detail_next_id(traa_client* c) {
    c->next_id= c->next_id == INT32_MAX ? 1 : c->next_id + 1;
    return c->next_id;
}

static int traa_detail_send_req(traa_client* c, const char* action,
                                const char* input_json, int id,
                                long long until) {
    if (!traa_authorized(c))
        return TRAA_SESSION;
    if (strlen(input_json) > 16384)
        return TRAA_INVALID;
    traa_detail_jbuf jb;
    traa_detail_jbuf_init(&jb);
    mjson_printf(traa_detail_jbuf_fn, &jb,
                 "{\"id\":%d,\"action\":%Q,\"input\":%s}", id, action,
                 input_json);
    if (jb.err) {
        traa_detail_jbuf_free(&jb);
        return TRAA_SYSTEM;
    }
    int rc= traa_detail_write_frame(c, jb.ptr, jb.len, 1, until);
    traa_detail_jbuf_free(&jb);
    return rc;
}

static void traa_detail_unlink_pending(traa_client* c,
                                       traa_detail_pending* req) {
    traa_detail_pending** p= &c->pending;
    while (*p != req)
        p= &(*p)->next;
    *p= req->next;
}

static int traa_detail_exchange(traa_client* c, const char* action,
                                const char* input_json, char** data_out) {
    traa_detail_pending req;
    memset(&req, 0, sizeof(req));
    req.action= action;
    if (!traa_detail_cond_init(&req.ready))
        return TRAA_SYSTEM;
    long long start= traa_detail_now_ms();
    long long until= start + c->timeout_ms;
    long long exp= traa_detail_a64_load(&c->deadline);
    if (exp < until)
        until= exp;

    traa_detail_mutex_lock(&c->wlock);
    req.id= traa_detail_next_id(c);
    traa_detail_mutex_lock(&c->lock);
    req.next= c->pending;
    c->pending= &req;
    traa_detail_mutex_unlock(&c->lock);
    int rc= traa_detail_send_req(c, action, input_json, req.id, until);
    traa_detail_mutex_unlock(&c->wlock);

    if (rc) {
        traa_detail_mutex_lock(&c->lock);
        traa_detail_unlink_pending(c, &req);
        traa_detail_mutex_unlock(&c->lock);
    } else {
        traa_detail_mutex_lock(&c->lock);
        while (req.id && traa_authorized(c)) {
            long long bound= traa_detail_a64_load(&c->deadline);
            if (bound > start + c->timeout_ms)
                bound= start + c->timeout_ms;
            long long ms= bound - traa_detail_now_ms();
            if (ms <= 0 || !traa_detail_cond_wait_ms(&req.ready, &c->lock, ms))
                break;
        }
        traa_detail_unlink_pending(c, &req);
        int ended= traa_detail_a32_load(&c->stop_code);
        rc= req.id ? (traa_authorized(c) ? TRAA_NETWORK
                                         : (ended ? ended : TRAA_SESSION))
                   : req.status;
        if (data_out)
            *data_out= req.result;
        else
            TRAA_FREE(req.result);
        if (rc > 0)
            traa_detail_strcopy(traa_detail_tls_err.text,
                                sizeof(traa_detail_tls_err.text), req.detail);
        traa_detail_mutex_unlock(&c->lock);
    }
    traa_detail_cond_destroy(&req.ready);
    if (rc == 401 || (rc < 0 && rc != TRAA_INVALID))
        traa_detail_stop(c, rc);
    return rc;
}

static int traa_detail_submit_ctrl(traa_client* c, const char* input_json) {
    traa_detail_control* job= (traa_detail_control*)TRAA_MALLOC(sizeof(*job));
    if (!job)
        return TRAA_SYSTEM;
    job->start= traa_detail_now_ms();
    traa_detail_mutex_lock(&c->wlock);
    job->id= traa_detail_next_id(c);
    int rc= traa_detail_send_req(c, "confirm", input_json, job->id,
                                 job->start + c->timeout_ms);
    traa_detail_mutex_unlock(&c->wlock);
    if (rc) {
        TRAA_FREE(job);
        return rc;
    }
    job->next= c->controls;
    c->controls= job;
    return TRAA_OK;
}

static int traa_detail_handle_message(traa_client* c, const char* msg,
                                      int mlen) {
    char type[16];
    if (traa_detail_json_obj_str(msg, mlen, "type", type, sizeof(type)) <= 0)
        return TRAA_VERIFY;
    if (!strcmp(type, "closed")) {
        int64_t code= 0;
        return traa_detail_json_obj_i64(msg, mlen, "status", &code) &&
                       code >= 400 && code <= 599
                   ? (int)code
                   : TRAA_VERIFY;
    }
    char ch[65];
    int ch_len=
        traa_detail_json_obj_str(msg, mlen, "challenge", ch, sizeof(ch));
    if (strcmp(type, "verify") || ch_len <= 0 ||
        strspn(ch, "0123456789abcdefABCDEF") != (size_t)ch_len)
        return TRAA_VERIFY;

    char body[96];
    int blen= mjson_snprintf(body, sizeof(body), "{\"challenge\":%Q}", ch);
    if (blen <= 0 || (size_t)blen >= sizeof(body))
        return TRAA_SYSTEM;
    return traa_detail_submit_ctrl(c, body);
}

static int traa_detail_complete(traa_client* c, const char* msg, int mlen,
                                int* done) {
    int64_t id64= 0;
    if (!traa_detail_json_obj_i64(msg, mlen, "id", &id64) || id64 < 1 ||
        id64 > INT32_MAX)
        return TRAA_VERIFY;
    int id= (int)id64;
    traa_detail_control** p= &c->controls;
    while (*p && (*p)->id != id)
        p= &(*p)->next;
    if (*p) {
        traa_detail_control* job= *p;
        *p= job->next;
        char* data= NULL;
        int rc= traa_detail_parse_response(msg, mlen, &data, NULL);
        if (!rc) {
            long long old= traa_detail_a64_load(&c->deadline);
            long long end=
                traa_detail_expiry(data, (int)strlen(data), job->start);
            long long now= traa_detail_now_ms();
            if (!end)
                rc= TRAA_VERIFY;
            else if (old <= now || end <= now ||
                     !traa_detail_a64_cas(&c->deadline, &old, end))
                rc= TRAA_SESSION;
        }
        TRAA_FREE(data);
        TRAA_FREE(job);
        return rc;
    }

    traa_detail_mutex_lock(&c->lock);
    traa_detail_pending* req= c->pending;
    while (req && req->id != id)
        req= req->next;
    if (!req) {
        traa_detail_mutex_unlock(&c->lock);
        return TRAA_VERIFY;
    }
    req->status=
        traa_detail_parse_response(msg, mlen, &req->result, req->detail);
    if (!req->status) {
        int rlen= (int)strlen(req->result);
        if ((!strcmp(req->action, "logout") &&
             !traa_detail_json_obj_true(req->result, rlen, "logged_out")) ||
            (!strcmp(req->action, "unbind") &&
             !traa_detail_unbind_ok(req->result, rlen, NULL))) {
            TRAA_FREE(req->result);
            req->result= NULL;
            req->status= TRAA_VERIFY;
        }
    }
    *done= !req->status &&
           (!strcmp(req->action, "logout") || !strcmp(req->action, "unbind"));
    int st= req->status;
    req->id= 0;
    traa_detail_cond_signal(&req->ready);
    traa_detail_mutex_unlock(&c->lock);
    return st == 401 || st < 0 ? st : TRAA_OK;
}

static TRAA_DETAIL_THREAD_RET traa_detail_worker_loop(void* arg) {
    traa_client* c= (traa_client*)arg;
    int rc= TRAA_OK, done= 0;
    while (!done && !rc && traa_authorized(c)) {
        long long until= traa_detail_a64_load(&c->deadline);
        for (traa_detail_control* p= c->controls; p; p= p->next)
            if (p->start + c->timeout_ms < until)
                until= p->start + c->timeout_ms;
        char* msg= NULL;
        int mlen= 0;
        rc= traa_detail_read_frame(c, &msg, &mlen, 1, until);
        if (!rc) {
            rc= traa_detail_json_find_last(msg, mlen, "id", NULL, NULL) !=
                        MJSON_TOK_INVALID
                    ? traa_detail_complete(c, msg, mlen, &done)
                    : traa_detail_handle_message(c, msg, mlen);
        }
        TRAA_FREE(msg);
    }
    if (!done && rc == TRAA_NETWORK && !traa_authorized(c))
        rc= TRAA_SESSION;
    traa_detail_stop(c, done ? TRAA_OK : (rc ? rc : TRAA_SESSION));
    while (c->controls) {
        traa_detail_control* p= c->controls;
        c->controls= p->next;
        TRAA_FREE(p);
    }
    return TRAA_DETAIL_THREAD_ZERO;
}

static void traa_detail_join_worker(traa_client* c) {
    if (!c->started)
        return;
#if defined(_WIN32)
    WaitForSingleObject(c->worker, INFINITE);
    CloseHandle(c->worker);
#else
    pthread_join(c->worker, NULL);
#endif
    c->started= 0;
    traa_detail_wire_close(&c->wire);
}

static int traa_detail_start_session(traa_client* c, const char* input_json) {
    if (strlen(input_json) > 16384)
        return traa_detail_finish_front(c, TRAA_INVALID);
    traa_detail_join_worker(c);
    c->had_session= 0;
    traa_detail_a32_store(&c->stop_code, 0);
    char* data= NULL;
    long long start= traa_detail_now_ms();
    int rc= traa_detail_handshake(c, "login", input_json, start + c->timeout_ms,
                                  &data);
    if (rc) {
        traa_detail_wire_close(&c->wire);
        return traa_detail_finish_front(c, rc);
    }
    int dlen= (int)strlen(data);
    long long end= traa_detail_expiry(data, dlen, start);
    int has_sess= traa_detail_json_find_last(data, dlen, "session", NULL,
                                             NULL) != MJSON_TOK_INVALID;
    TRAA_FREE(data);
    if (end <= traa_detail_now_ms() || has_sess) {
        traa_detail_wire_close(&c->wire);
        return traa_detail_finish_front(c, TRAA_VERIFY);
    }
    c->next_id= 0;
    traa_detail_a64_store(&c->deadline, end);
#if defined(_WIN32)
    c->worker=
        (HANDLE)_beginthreadex(NULL, 0, traa_detail_worker_loop, c, 0, NULL);
    c->started= c->worker != NULL;
#else
    c->started=
        pthread_create(&c->worker, NULL, traa_detail_worker_loop, c) == 0;
#endif
    if (!c->started) {
        traa_detail_stop(c, TRAA_SYSTEM);
        traa_detail_wire_close(&c->wire);
        rc= TRAA_SYSTEM;
    } else {
        c->had_session= 1;
    }
    return traa_detail_finish_front(c, rc);
}

TRAA_API const char* traa_strerror(int code) {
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

TRAA_API const char* traa_last_error(const traa_client* c) {
    if (!c)
        return traa_strerror(TRAA_INVALID);
    return traa_detail_tls_err.client == c ? traa_detail_tls_err.text : "";
}

TRAA_API bool traa_authorized(const traa_client* c) {
    return c != NULL &&
           traa_detail_a64_load(&c->deadline) > traa_detail_now_ms();
}

TRAA_API void traa_free(void* ptr) { TRAA_FREE(ptr); }

TRAA_API traa_client* traa_create(const traa_config* cfg, int* err_out) {
    if (err_out)
        *err_out= TRAA_OK;
    if (!cfg || !cfg->url || !cfg->app_id || !cfg->public_key ||
        strlen(cfg->app_id) != 36 ||
        strspn(cfg->app_id, "abcdefABCDEF0123456789-") != 36 ||
        strncmp(cfg->url, "http://", 7) != 0 ||
        strpbrk(cfg->url, "?#@ \t\r\n")) {
        if (err_out)
            *err_out= TRAA_INVALID;
        return NULL;
    }
    const char* host= cfg->url + 7;
    const char* path= strchr(host, '/');
    if (!*host || (path && (path == host || path[1]))) {
        if (err_out)
            *err_out= TRAA_INVALID;
        return NULL;
    }
    char norm_url[300], tmp_host[256], tmp_port[16], tmp_hdr[280];
    size_t ulen_raw= path ? (size_t)(path - cfg->url) : strlen(cfg->url);
    if (ulen_raw >= sizeof(norm_url)) {
        if (err_out)
            *err_out= TRAA_INVALID;
        return NULL;
    }
    memcpy(norm_url, cfg->url, ulen_raw);
    norm_url[ulen_raw]= '\0';
    if (!traa_detail_parse_http_origin(norm_url, tmp_host, tmp_port, tmp_hdr)) {
        if (err_out)
            *err_out= TRAA_INVALID;
        return NULL;
    }
    traa_client* c= (traa_client*)TRAA_MALLOC(sizeof(*c));
    if (!c) {
        if (err_out)
            *err_out= TRAA_SYSTEM;
        return NULL;
    }
    memset(c, 0, sizeof(*c));
    c->wire.fd= TRAA_DETAIL_INVALID_SOCK;
    if (!traa_detail_decode_key32(cfg->public_key, strlen(cfg->public_key),
                                  c->wire.pin)) {
        TRAA_FREE(c);
        if (err_out)
            *err_out= TRAA_INVALID;
        return NULL;
    }
    traa_detail_mutex_init(&c->lock);
    traa_detail_mutex_init(&c->wlock);
    c->cfg= *cfg;
    c->cfg.public_key= NULL;
    c->cfg.app_id= traa_detail_strdup(cfg->app_id);
    char* url= traa_detail_strdup(cfg->url);
    c->cfg.url= url;
    c->timeout_ms= cfg->timeout_ms > 0 ? cfg->timeout_ms : 5000;
    if (c->timeout_ms < 500)
        c->timeout_ms= 500;
    if (c->timeout_ms > 60000)
        c->timeout_ms= 60000;
    traa_detail_a64_init(&c->deadline, 0LL);
    traa_detail_a32_init(&c->stop_code, 0);
    if (!url || !c->cfg.app_id) {
        traa_destroy(c);
        if (err_out)
            *err_out= TRAA_SYSTEM;
        return NULL;
    }
    size_t ulen= strlen(url);
    if (url[ulen - 1] == '/')
        url[ulen - 1]= '\0';
    traa_detail_finish_front(c, TRAA_OK);
    return c;
}

TRAA_API void traa_destroy(traa_client* c) {
    if (!c)
        return;
    traa_logout(c);
    traa_detail_mutex_destroy(&c->lock);
    traa_detail_mutex_destroy(&c->wlock);
    TRAA_FREE((void*)c->cfg.url);
    TRAA_FREE((void*)c->cfg.app_id);
    TRAA_FREE(c);
}

TRAA_API int traa_logout(traa_client* c) {
    if (!c)
        return TRAA_INVALID;
    int rc= TRAA_OK;
    if (traa_authorized(c)) {
        rc= traa_detail_exchange(c, "logout", "{}", NULL);
    } else if (traa_detail_a64_load(&c->deadline)) {
        rc= TRAA_SESSION;
    } else if (c->had_session) {
        rc= traa_detail_a32_load(&c->stop_code);
        traa_detail_tls_err.text[0]= '\0';
    }
    traa_detail_stop(c, rc);
    traa_detail_join_worker(c);
    return traa_detail_finish_front(c, rc);
}

TRAA_API int traa_unbind(traa_client* c, unsigned* remaining) {
    if (!c)
        return TRAA_INVALID;
    char* out= NULL;
    int rc= traa_detail_exchange(c, "unbind", "{}", &out);
    if (!rc && !traa_detail_unbind_ok(out, (int)strlen(out), remaining))
        rc= TRAA_VERIFY;
    TRAA_FREE(out);
    if (rc <= 0 || rc == 401) {
        traa_detail_stop(c, rc);
        traa_detail_join_worker(c);
    }
    return traa_detail_finish_front(c, rc);
}

TRAA_API int traa_login(traa_client* c, const traa_login_opts* opts) {
    if (!c || !opts || traa_authorized(c))
        return traa_detail_finish_front(c, TRAA_INVALID);
    int is_card= opts->card && *opts->card;
    int is_pass=
        opts->username && *opts->username && opts->password && *opts->password;
    int is_tok= opts->auth_token && *opts->auth_token;
    if ((is_card + is_pass + is_tok) != 1)
        return traa_detail_finish_front(c, TRAA_INVALID);

    traa_device_profile auto_prof;
    const traa_device_profile* prof= opts->profile;
    const char* device_id= NULL;
    if (prof) {
        if (!prof->device_id[0])
            return traa_detail_finish_front(c, TRAA_INVALID);
        device_id= prof->device_id;
    } else if (opts->device && *opts->device) {
        device_id= opts->device;
    } else {
        if (!traa_collect_device_profile(&auto_prof, opts->host_id))
            return traa_detail_finish_front(c, TRAA_SYSTEM);
        prof= &auto_prof;
        device_id= prof->device_id;
    }

    traa_detail_jbuf jb;
    traa_detail_jbuf_init(&jb);
    mjson_printf(traa_detail_jbuf_fn, &jb, "{\"device\":%Q", device_id);
    if (is_card) {
        mjson_printf(traa_detail_jbuf_fn, &jb, ",\"key\":%Q", opts->card);
    } else if (is_pass) {
        mjson_printf(traa_detail_jbuf_fn, &jb,
                     ",\"method\":\"password\",\"username\":%Q,\"password\":%Q",
                     opts->username, opts->password);
    } else {
        mjson_printf(traa_detail_jbuf_fn, &jb,
                     ",\"method\":\"password\",\"auth_token\":%Q",
                     opts->auth_token);
    }
    if (!is_card && opts->license_id && *opts->license_id)
        mjson_printf(traa_detail_jbuf_fn, &jb, ",\"license_id\":%Q",
                     opts->license_id);
    if (prof) {
        const char* names[5]= {"machine_guid", "board", "cpu", "disk", "tpm"};
        const char* vals[5]= {prof->machine_guid, prof->board, prof->cpu,
                              prof->disk, prof->tpm};
        int fcnt= 0;
        for (int i= 0; i < 5; i++) {
            if (!vals[i][0])
                continue;
            mjson_printf(traa_detail_jbuf_fn, &jb, "%s%Q:%Q",
                         fcnt++ ? "," : ",\"device_factors\":{", names[i],
                         vals[i]);
        }
        if (fcnt)
            mjson_printf(traa_detail_jbuf_fn, &jb, "}");
    }
    mjson_printf(traa_detail_jbuf_fn, &jb, "}");
    if (jb.err) {
        traa_detail_jbuf_wipe_free(&jb);
        return traa_detail_finish_front(c, TRAA_SYSTEM);
    }
    int rc= traa_detail_start_session(c, jb.ptr);
    traa_detail_jbuf_wipe_free(&jb);
    return rc;
}

static int traa_detail_validate_call_input(const char** json_io) {
    if (!*json_io)
        *json_io= "{}";
    size_t jlen= strlen(*json_io);
    return jlen <= 16384 && traa_detail_json_valid_object(*json_io, jlen) &&
           traa_detail_json_find_last(*json_io, (int)jlen, "session", NULL,
                                      NULL) == MJSON_TOK_INVALID;
}

TRAA_API int traa_preauth_call(traa_client* c, const char* action,
                               const char* json, char** json_out) {
    if (!json_out)
        return traa_detail_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c || !traa_detail_name_ok(action) || !strcmp(action, "login") ||
        traa_authorized(c) || !traa_detail_validate_call_input(&json))
        return traa_detail_finish_front(c, TRAA_INVALID);
    traa_detail_join_worker(c);
    int rc= traa_detail_handshake(
        c, action, json, traa_detail_now_ms() + c->timeout_ms, json_out);
    traa_detail_wire_close(&c->wire);
    return traa_detail_finish_front(c, rc);
}

TRAA_API int traa_authenticate(traa_client* c, const traa_auth_opts* opts,
                               char** json_out) {
    if (!json_out)
        return traa_detail_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c || !opts || !opts->username || !*opts->username || !opts->password ||
        !*opts->password || traa_authorized(c))
        return traa_detail_finish_front(c, TRAA_INVALID);
    traa_detail_jbuf jb;
    traa_detail_jbuf_init(&jb);
    mjson_printf(traa_detail_jbuf_fn, &jb, "{\"username\":%Q,\"password\":%Q}",
                 opts->username, opts->password);
    if (jb.err) {
        traa_detail_jbuf_wipe_free(&jb);
        return traa_detail_finish_front(c, TRAA_SYSTEM);
    }
    int rc= traa_preauth_call(c, "authenticate", jb.ptr, json_out);
    traa_detail_jbuf_wipe_free(&jb);
    return rc;
}

TRAA_API int traa_call(traa_client* c, const char* action, const char* json,
                       char** json_out) {
    static const char* reserved[]= {"login", "logout", "unbind", "confirm"};
    if (!json_out)
        return traa_detail_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c || !traa_detail_name_ok(action))
        return traa_detail_finish_front(c, TRAA_INVALID);
    for (size_t i= 0; i < sizeof(reserved) / sizeof(*reserved); i++)
        if (!strcmp(action, reserved[i]))
            return traa_detail_finish_front(c, TRAA_INVALID);
    if (!traa_detail_validate_call_input(&json))
        return traa_detail_finish_front(c, TRAA_INVALID);
    int rc= traa_detail_exchange(c, action, json, json_out);
    return traa_detail_finish_front(c, rc);
}

TRAA_API int traa_get_vars(traa_client* c, const char* key, char** json_out) {
    if (!json_out)
        return traa_detail_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c)
        return traa_detail_finish_front(c, TRAA_INVALID);
    if (!key || !*key) {
        return traa_authorized(c)
                   ? traa_call(c, "vars", "{}", json_out)
                   : traa_preauth_call(c, "vars", "{}", json_out);
    }
    traa_detail_jbuf jb;
    traa_detail_jbuf_init(&jb);
    mjson_printf(traa_detail_jbuf_fn, &jb, "{\"key\":%Q}", key);
    if (jb.err) {
        traa_detail_jbuf_free(&jb);
        return traa_detail_finish_front(c, TRAA_SYSTEM);
    }
    int rc= traa_authorized(c) ? traa_call(c, "vars", jb.ptr, json_out)
                               : traa_preauth_call(c, "vars", jb.ptr, json_out);
    traa_detail_jbuf_free(&jb);
    return rc;
}

#endif
