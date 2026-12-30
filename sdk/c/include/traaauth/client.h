#ifndef TRAAAUTH_CLIENT_H
#define TRAAAUTH_CLIENT_H

typedef struct traa_handler {
    char name[65];
    traa_handler_fn fn;
    void* user;
    struct traa_handler* next;
} traa_handler;

typedef struct traa_control {
    int id, confirm;
    long long start;
    struct traa_control* next;
} traa_control;

typedef struct traa_pending {
    int id, status;
    const char* action;
    char* result;
    char detail[TRAA_DETAIL_MAX + 1];
    traa_cond_t ready;
    struct traa_pending* next;
} traa_pending;

struct traa_client {
    traa_config cfg;
    int timeout_ms;
    traa_wire wire;
    traa_handler* handlers;
    traa_control* controls;
    traa_pending* pending;
    int next_id, started, had_session;
    traa_a64 deadline;
    traa_a32 stop_code;
    traa_thread_t worker;
    traa_mutex_t lock, wlock;
};

static TRAA_TLS struct {
    const traa_client* client;
    char text[TRAA_DETAIL_MAX + 1];
} traa_tls_err;

static int traa_finish_front(traa_client* c, int code) {
    if (!c)
        return code;
    traa_tls_err.client= c;
    if (code == TRAA_OK)
        traa_tls_err.text[0]= '\0';
    else if (code < 0 || !traa_tls_err.text[0])
        traa_strcopy(traa_tls_err.text, sizeof(traa_tls_err.text),
                     traa_strerror(code));
    return code;
}

static int traa_name_ok(const char* s) {
    static const char alpha[]=
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_";
    static const char alnum[]=
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_0123456789";
    if (!s || !*s || !strchr(alpha, *s))
        return 0;
    size_t n= strspn(s, alnum);
    return n <= 64 && !s[n];
}

static int traa_io(traa_client* c, int wr, unsigned char* p, size_t len,
                   long long deadline) {
    while (len) {
        if (deadline - traa_now_ms() <= 0)
            return TRAA_NETWORK;
        traa_mutex_lock(&c->lock);
        int n= wr ? traa_raw_send(c->wire.fd, p, len)
                  : traa_raw_recv(c->wire.fd, p, len);
        traa_mutex_unlock(&c->lock);
        if (n > 0) {
            p+= n;
            len-= (size_t)n;
            continue;
        }
        if (n < 0 || !traa_poll_wait(c->wire.fd, wr, deadline))
            return TRAA_NETWORK;
    }
    return TRAA_OK;
}

static int traa_upgrade(traa_client* c, long long deadline) {
    char host[256], port[16], hdr[280];
    if (!traa_parse_http_origin(c->cfg.url, host, port, hdr))
        return TRAA_INVALID;
    int rc= traa_tcp_connect(&c->wire, host, port, deadline);
    if (rc)
        return rc;
    char req[1024], res[8193];
    int n= snprintf(req, sizeof(req),
                    "GET /api/realtime HTTP/1.1\r\nHost: %s\r\n"
                    "Connection: Upgrade\r\nUpgrade: traaauth/3\r\n\r\n",
                    hdr);
    if (n <= 0 || (size_t)n >= sizeof(req))
        return TRAA_INVALID;
    if ((rc= traa_io(c, 1, (unsigned char*)req, (size_t)n, deadline)) != 0)
        return rc;
    for (size_t i= 0; i < sizeof(res) - 1; i++) {
        if ((rc= traa_io(c, 0, (unsigned char*)res + i, 1, deadline)) != 0)
            return rc;
        res[i]= (char)tolower((unsigned char)res[i]);
        if (i >= 3 && !memcmp(res + i - 3, "\r\n\r\n", 4)) {
            res[i + 1]= '\0';
            return !strncmp(res, "http/1.1 101 ", 13) &&
                           strstr(res, "\r\nupgrade: traaauth/3\r\n") &&
                           strstr(res, "\r\nconnection: upgrade\r\n")
                       ? TRAA_OK
                       : TRAA_VERIFY;
        }
    }
    return TRAA_VERIFY;
}

static int traa_write_frame(traa_client* c, const char* text, size_t n,
                            int sealed, long long deadline) {
    size_t len= n + (sealed ? 16 : 0);
    if (len > TRAA_FRAME_MAX)
        return TRAA_INVALID;
    unsigned char* buf= (unsigned char*)TRAA_MALLOC(4 + len);
    if (!buf)
        return TRAA_SYSTEM;
    traa_put_be32(buf, (uint32_t)len);
    memcpy(buf + 4, text, n);
    int rc= TRAA_SYSTEM;
    if (!sealed || traa_wire_cipher(&c->wire, 0, 1, buf + 4, n))
        rc= traa_io(c, 1, buf, 4 + len, deadline);
    crypto_wipe(buf, 4 + len);
    TRAA_FREE(buf);
    return rc;
}

static int traa_read_frame(traa_client* c, char** out_json, int* out_len,
                           int sealed, long long deadline) {
    *out_json= NULL;
    *out_len= 0;
    unsigned char sz[4];
    int rc= traa_io(c, 0, sz, 4, deadline);
    if (rc)
        return rc;
    size_t len= traa_be32(sz);
    if (!len || len > TRAA_FRAME_MAX || (sealed && len <= 16))
        return TRAA_VERIFY;
    unsigned char* buf= (unsigned char*)TRAA_MALLOC(len + 1);
    if (!buf)
        return TRAA_SYSTEM;
    rc= traa_io(c, 0, buf, len, deadline);
    if (!rc && sealed) {
        len-= 16;
        if (!traa_wire_cipher(&c->wire, 1, 0, buf, len))
            rc= TRAA_VERIFY;
    }
    if (!rc) {
        buf[len]= '\0';
        if (!traa_json_valid_object((const char*)buf, len))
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

static int traa_parse_response(const char* msg, int msg_len, char** data_out,
                               char* detail) {
    int64_t code= 0;
    if (!traa_json_obj_i64(msg, msg_len, "status", &code) || code < 100 ||
        code > 599)
        return TRAA_VERIFY;
    if (code == 200) {
        const char* dp= NULL;
        int dlen= 0;
        int dt= traa_json_find_last(msg, msg_len, "data", &dp, &dlen);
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
    if (code < 400 || code > 599)
        return TRAA_VERIFY;
    if (detail) {
        if (traa_json_obj_str(msg, msg_len, "error", detail,
                              TRAA_DETAIL_MAX + 1) < 0)
            detail[0]= '\0';
    }
    return (int)code;
}

static int traa_handshake(traa_client* c, const char* action,
                          const char* input_json, long long deadline,
                          char** data_out) {
    int rc= traa_upgrade(c, deadline);
    if (rc)
        return rc;
    char* offer= NULL;
    int offer_len= 0;
    rc= traa_read_frame(c, &offer, &offer_len, 0, deadline);
    if (rc)
        return rc;
    int ok= traa_verify_offer(&c->wire, offer, offer_len);
    TRAA_FREE(offer);
    if (!ok)
        return TRAA_VERIFY;

    traa_jbuf jb= {0};
    mjson_printf(traa_jbuf_fn, &jb,
                 "{\"version\":3,\"id\":%Q,\"action\":%Q,\"input\":%s}",
                 c->cfg.app_id, action, input_json);
    if (jb.err || !jb.ptr) {
        TRAA_FREE(jb.ptr);
        return TRAA_SYSTEM;
    }
    static const unsigned char info[]= "TraaAuth/3 login";
    traa_hpke_ctx hctx;
    unsigned char enc[32];
    size_t clen= jb.len + 16;
    unsigned char* cipher= (unsigned char*)TRAA_MALLOC(clen);
    int sealed=
        cipher &&
        traa_hpke_setup_sender(&hctx, enc, c->wire.receiver, info,
                               sizeof(info) - 1) &&
        traa_hpke_seal(&hctx, (const unsigned char*)jb.ptr, jb.len, cipher);
    crypto_wipe(jb.ptr, jb.len);
    TRAA_FREE(jb.ptr);
    if (!sealed) {
        crypto_wipe(&hctx, sizeof(hctx));
        TRAA_FREE(cipher);
        return TRAA_SYSTEM;
    }
    c->wire.tx= c->wire.rx= 0;
    int keys_ok= traa_hpke_export(&hctx, traa_aad_c2s, sizeof(traa_aad_c2s) - 1,
                                  c->wire.tx_key, 32) &&
                 traa_hpke_export(&hctx, traa_aad_s2c, sizeof(traa_aad_s2c) - 1,
                                  c->wire.rx_key, 32);
    crypto_wipe(&hctx, sizeof(hctx));

    char key_b64[64], enc_b64[64];
    char* body_b64= (char*)TRAA_MALLOC(4 * ((clen + 2) / 3) + 1);
    traa_jbuf env= {0};
    if (keys_ok && body_b64) {
        traa_b64_encode(key_b64, c->wire.receiver, 32);
        traa_b64_encode(enc_b64, enc, 32);
        traa_b64_encode(body_b64, cipher, clen);
        mjson_printf(traa_jbuf_fn, &env, "{\"key\":%Q,\"enc\":%Q,\"body\":%Q}",
                     key_b64, enc_b64, body_b64);
    }
    TRAA_FREE(cipher);
    TRAA_FREE(body_b64);
    if (!keys_ok || env.err || !env.ptr) {
        TRAA_FREE(env.ptr);
        return TRAA_SYSTEM;
    }
    rc= traa_write_frame(c, env.ptr, env.len, 0, deadline);
    TRAA_FREE(env.ptr);
    if (rc)
        return rc;

    char* msg= NULL;
    int mlen= 0;
    rc= traa_read_frame(c, &msg, &mlen, 1, deadline);
    if (!rc) {
        int64_t id= -1;
        rc= traa_json_obj_i64(msg, mlen, "id", &id) && id == 0
                ? traa_parse_response(msg, mlen, data_out, traa_tls_err.text)
                : TRAA_VERIFY;
    }
    TRAA_FREE(msg);
    return rc;
}

static void traa_stop(traa_client* c, int reason) {
    if (!traa_a64_xchg(&c->deadline, 0LL))
        return;
    traa_a32_store(&c->stop_code, reason);
    traa_mutex_lock(&c->lock);
    traa_sock_shutdown(c->wire.fd);
    for (traa_pending* p= c->pending; p; p= p->next)
        traa_cond_signal(&p->ready);
    traa_mutex_unlock(&c->lock);
    if (c->cfg.on_stop)
        c->cfg.on_stop(c->cfg.user, reason);
}

static long long traa_expiry(const char* data, int dlen, long long start) {
    double secs= 0;
    if (!traa_json_obj_num(data, dlen, "valid_for", &secs))
        return 0;
    return secs > 0 && secs <= 86400 ? start + (long long)(secs * 1000) : 0;
}

static int traa_unbind_ok(const char* data, int dlen, unsigned* remaining) {
    int64_t left= 0;
    if (!traa_json_obj_true(data, dlen, "unbound") ||
        !traa_json_obj_i64(data, dlen, "remaining", &left) || left < 0 ||
        left > (int64_t)UINT_MAX)
        return 0;
    if (remaining)
        *remaining= (unsigned)left;
    return 1;
}

static int traa_next_id(traa_client* c) {
    c->next_id= c->next_id == INT32_MAX ? 1 : c->next_id + 1;
    return c->next_id;
}

static int traa_send_req(traa_client* c, const char* action,
                         const char* input_json, int id, long long until) {
    if (!traa_authorized(c))
        return TRAA_SESSION;
    if (!input_json || strlen(input_json) > 16384)
        return TRAA_INVALID;
    traa_jbuf jb= {0};
    mjson_printf(traa_jbuf_fn, &jb, "{\"id\":%d,\"action\":%Q,\"input\":%s}",
                 id, action, input_json);
    if (jb.err || !jb.ptr) {
        TRAA_FREE(jb.ptr);
        return TRAA_SYSTEM;
    }
    int rc= traa_write_frame(c, jb.ptr, jb.len, 1, until);
    TRAA_FREE(jb.ptr);
    return rc;
}

static int traa_exchange(traa_client* c, const char* action,
                         const char* input_json, char** data_out) {
    traa_pending req;
    memset(&req, 0, sizeof(req));
    req.action= action;
    if (!traa_cond_init(&req.ready))
        return TRAA_SYSTEM;
    long long start= traa_now_ms();
    long long until= start + c->timeout_ms;
    long long exp= traa_a64_load(&c->deadline);
    if (exp < until)
        until= exp;

    traa_mutex_lock(&c->wlock);
    req.id= traa_next_id(c);
    traa_mutex_lock(&c->lock);
    req.next= c->pending;
    c->pending= &req;
    traa_mutex_unlock(&c->lock);
    int rc= traa_send_req(c, action, input_json, req.id, until);
    traa_mutex_unlock(&c->wlock);

    if (rc) {
        traa_mutex_lock(&c->lock);
        traa_pending** p= &c->pending;
        while (*p != &req)
            p= &(*p)->next;
        *p= req.next;
        traa_mutex_unlock(&c->lock);
    } else {
        traa_mutex_lock(&c->lock);
        while (req.id && traa_authorized(c)) {
            long long bound= traa_a64_load(&c->deadline);
            if (bound > start + c->timeout_ms)
                bound= start + c->timeout_ms;
            long long ms= bound - traa_now_ms();
            if (ms <= 0 || !traa_cond_wait_ms(&req.ready, &c->lock, ms))
                break;
        }
        traa_pending** p= &c->pending;
        while (*p != &req)
            p= &(*p)->next;
        *p= req.next;
        int ended= traa_a32_load(&c->stop_code);
        rc= req.id ? (traa_authorized(c) ? TRAA_NETWORK
                                         : (ended ? ended : TRAA_SESSION))
                   : req.status;
        if (data_out)
            *data_out= req.result;
        else
            TRAA_FREE(req.result);
        if (rc > 0)
            traa_strcopy(traa_tls_err.text, sizeof(traa_tls_err.text),
                         req.detail);
        traa_mutex_unlock(&c->lock);
    }
    traa_cond_destroy(&req.ready);
    if (rc == 401 || (rc < 0 && rc != TRAA_INVALID))
        traa_stop(c, rc);
    return rc;
}

static int traa_submit_ctrl(traa_client* c, int confirm,
                            const char* input_json) {
    traa_control* job= (traa_control*)TRAA_MALLOC(sizeof(*job));
    if (!job)
        return TRAA_SYSTEM;
    job->confirm= confirm;
    job->start= traa_now_ms();
    traa_mutex_lock(&c->wlock);
    job->id= traa_next_id(c);
    int rc= traa_send_req(c, confirm ? "confirm" : "reply", input_json, job->id,
                          job->start + c->timeout_ms);
    traa_mutex_unlock(&c->wlock);
    if (rc) {
        TRAA_FREE(job);
        return rc;
    }
    job->next= c->controls;
    c->controls= job;
    return TRAA_OK;
}

static traa_handler* traa_find_handler(traa_client* c, const char* name) {
    for (traa_handler* h= c->handlers; h; h= h->next)
        if (!strcmp(h->name, name))
            return h;
    return NULL;
}

static int traa_dispatch_one(traa_client* c, const char* item, int ilen,
                             int notify, traa_jbuf* reply_out) {
    char method[65], call_id[128];
    if (traa_json_obj_str(item, ilen, "method", method, sizeof(method)) <= 0 ||
        !traa_name_ok(method))
        return TRAA_VERIFY;
    if (!notify &&
        traa_json_obj_str(item, ilen, "id", call_id, sizeof(call_id)) <= 0)
        return TRAA_VERIFY;
    const char* pp= NULL;
    int plen= 0;
    if (traa_json_find_last(item, ilen, "params", &pp, &plen) !=
        MJSON_TOK_OBJECT)
        return TRAA_VERIFY;
    if (!traa_authorized(c))
        return TRAA_SESSION;

    traa_mutex_lock(&c->lock);
    traa_handler* h= traa_find_handler(c, method);
    traa_handler_fn fn= h ? h->fn : NULL;
    void* user= h ? h->user : NULL;
    traa_mutex_unlock(&c->lock);

    char* pcopy= NULL;
    if (fn) {
        pcopy= (char*)TRAA_MALLOC((size_t)plen + 1);
        if (!pcopy)
            return TRAA_SYSTEM;
        memcpy(pcopy, pp, (size_t)plen);
        pcopy[plen]= '\0';
    }
    const char* text= fn ? fn(pcopy, user) : NULL;
    if (notify) {
        TRAA_FREE(pcopy);
        return TRAA_OK;
    }
    size_t tlen= text ? strlen(text) : 0;
    int valid=
        tlen > 0 && tlen <= 15 * 1024 && traa_json_valid_object(text, tlen);
    if (valid) {
        mjson_printf(traa_jbuf_fn, reply_out, "{\"id\":%Q,\"result\":%.*s}",
                     call_id, (int)tlen, text);
    } else {
        const char* reason= !fn                ? "not registered"
                            : !text            ? "no reply"
                            : tlen > 15 * 1024 ? "result too large"
                                               : "invalid reply";
        mjson_printf(traa_jbuf_fn, reply_out, "{\"id\":%Q,\"error\":%Q}",
                     call_id, reason);
    }
    TRAA_FREE(pcopy);
    return reply_out->err ? TRAA_SYSTEM : TRAA_OK;
}

static int traa_handle_batch(traa_client* c, const char* msg, int mlen) {
    const char* ap= NULL;
    int alen= 0;
    if (traa_json_find_last(msg, mlen, "items", &ap, &alen) != MJSON_TOK_ARRAY)
        return TRAA_VERIFY;
    int off= 0, voff= 0, vlen= 0, vtype= 0, count= 0;
    while ((off= mjson_next(ap, alen, off, NULL, NULL, &voff, &vlen, &vtype)) !=
           0) {
        if (vtype != MJSON_TOK_OBJECT || ++count > 16)
            return TRAA_VERIFY;
    }
    if (!count)
        return TRAA_VERIFY;

    traa_jbuf batch= {0};
    mjson_printf(traa_jbuf_fn, &batch, "{\"items\":[");
    int in_batch= 0, rc= TRAA_OK;
    off= 0;
    while ((off= mjson_next(ap, alen, off, NULL, NULL, &voff, &vlen, &vtype)) !=
           0) {
        const char* item= ap + voff;
        char type[16];
        if (traa_json_obj_str(item, vlen, "type", type, sizeof(type)) <= 0) {
            rc= TRAA_VERIFY;
            break;
        }
        int notify= !strcmp(type, "notify");
        if (!notify && strcmp(type, "call")) {
            rc= TRAA_VERIFY;
            break;
        }
        traa_jbuf one= {0};
        rc= traa_dispatch_one(c, item, vlen, notify, &one);
        if (rc) {
            TRAA_FREE(one.ptr);
            break;
        }
        if (notify) {
            TRAA_FREE(one.ptr);
            continue;
        }
        if (one.len + 12 > 16384) {
            char cid[128]= {0};
            traa_json_obj_str(item, vlen, "id", cid, sizeof(cid));
            TRAA_FREE(one.ptr);
            memset(&one, 0, sizeof(one));
            mjson_printf(traa_jbuf_fn, &one,
                         "{\"id\":%Q,\"error\":\"result too large\"}", cid);
        }
        if (batch.len + one.len + 4 > 16384 && in_batch) {
            mjson_printf(traa_jbuf_fn, &batch, "]}");
            rc= batch.err ? TRAA_SYSTEM : traa_submit_ctrl(c, 0, batch.ptr);
            TRAA_FREE(batch.ptr);
            memset(&batch, 0, sizeof(batch));
            if (rc) {
                TRAA_FREE(one.ptr);
                break;
            }
            mjson_printf(traa_jbuf_fn, &batch, "{\"items\":[");
            in_batch= 0;
        }
        mjson_printf(traa_jbuf_fn, &batch, "%s%.*s", in_batch ? "," : "",
                     (int)one.len, one.ptr);
        in_batch++;
        TRAA_FREE(one.ptr);
        if (batch.err) {
            rc= TRAA_SYSTEM;
            break;
        }
    }
    if (!rc && in_batch) {
        mjson_printf(traa_jbuf_fn, &batch, "]}");
        rc= batch.err ? TRAA_SYSTEM : traa_submit_ctrl(c, 0, batch.ptr);
    }
    TRAA_FREE(batch.ptr);
    return rc;
}

static int traa_handle_message(traa_client* c, const char* msg, int mlen) {
    char type[16];
    if (traa_json_obj_str(msg, mlen, "type", type, sizeof(type)) <= 0)
        return TRAA_VERIFY;
    if (!strcmp(type, "batch"))
        return traa_handle_batch(c, msg, mlen);
    if (!strcmp(type, "closed")) {
        int64_t code= 0;
        return traa_json_obj_i64(msg, mlen, "status", &code) && code >= 400 &&
                       code <= 599
                   ? (int)code
                   : TRAA_VERIFY;
    }
    char ch[65];
    int clen= traa_json_obj_str(msg, mlen, "challenge", ch, sizeof(ch));
    if (strcmp(type, "verify") || clen <= 0 ||
        strspn(ch, "0123456789abcdefABCDEF") != (size_t)clen)
        return TRAA_VERIFY;

    char proof[257]= {0};
    int produced= 0;
    const char* ap= NULL;
    int alen= 0;
    if ((c->cfg.on_attest_range || c->cfg.on_attest) &&
        traa_json_find_last(msg, mlen, "attest", &ap, &alen) ==
            MJSON_TOK_OBJECT) {
        char nonce[129], tag[129]= {0};
        if (traa_json_obj_str(ap, alen, "nonce", nonce, sizeof(nonce)) > 0) {
            traa_json_obj_str(ap, alen, "tag", tag, sizeof(tag));
            int64_t off= -1, len= 0;
            if (c->cfg.on_attest_range &&
                traa_json_obj_i64(ap, alen, "offset", &off) &&
                traa_json_obj_i64(ap, alen, "length", &len) && off >= 0 &&
                len > 0) {
                produced=
                    c->cfg.on_attest_range(nonce, tag, (size_t)off, (size_t)len,
                                           proof, sizeof(proof), c->cfg.user);
            } else if (c->cfg.on_attest) {
                produced= c->cfg.on_attest(nonce, tag, proof, sizeof(proof),
                                           c->cfg.user);
            }
            proof[sizeof(proof) - 1]= '\0';
        }
    }

    traa_jbuf jb= {0};
    if (produced && proof[0])
        mjson_printf(traa_jbuf_fn, &jb,
                     "{\"challenge\":%Q,\"attest_proof\":%Q}", ch, proof);
    else
        mjson_printf(traa_jbuf_fn, &jb, "{\"challenge\":%Q}", ch);
    crypto_wipe(proof, sizeof(proof));
    int rc= jb.err || !jb.ptr ? TRAA_SYSTEM : traa_submit_ctrl(c, 1, jb.ptr);
    TRAA_FREE(jb.ptr);
    return rc;
}

static int traa_complete(traa_client* c, const char* msg, int mlen, int* done) {
    int64_t id64= 0;
    if (!traa_json_obj_i64(msg, mlen, "id", &id64) || id64 < 1 ||
        id64 > INT32_MAX)
        return TRAA_VERIFY;
    int id= (int)id64;
    traa_control** p= &c->controls;
    while (*p && (*p)->id != id)
        p= &(*p)->next;
    if (*p) {
        traa_control* job= *p;
        *p= job->next;
        char* data= NULL;
        int rc= traa_parse_response(msg, mlen, &data, NULL);
        if (job->confirm) {
            if (!rc) {
                long long old= traa_a64_load(&c->deadline);
                long long end= traa_expiry(data, (int)strlen(data), job->start);
                long long now= traa_now_ms();
                if (!end)
                    rc= TRAA_VERIFY;
                else if (old <= now || end <= now ||
                         !traa_a64_cas(&c->deadline, &old, end))
                    rc= TRAA_SESSION;
            }
        } else if (rc == 409) {
            rc= TRAA_OK;
        } else if (!rc &&
                   !traa_json_obj_true(data, (int)strlen(data), "accepted")) {
            rc= TRAA_VERIFY;
        }
        TRAA_FREE(data);
        TRAA_FREE(job);
        return rc;
    }

    traa_mutex_lock(&c->lock);
    traa_pending* req= c->pending;
    while (req && req->id != id)
        req= req->next;
    if (!req) {
        traa_mutex_unlock(&c->lock);
        return TRAA_VERIFY;
    }
    req->status= traa_parse_response(msg, mlen, &req->result, req->detail);
    if (!req->status) {
        int rlen= (int)strlen(req->result);
        if ((!strcmp(req->action, "logout") &&
             !traa_json_obj_true(req->result, rlen, "logged_out")) ||
            (!strcmp(req->action, "unbind") &&
             !traa_unbind_ok(req->result, rlen, NULL))) {
            TRAA_FREE(req->result);
            req->result= NULL;
            req->status= TRAA_VERIFY;
        }
    }
    *done= !req->status &&
           (!strcmp(req->action, "logout") || !strcmp(req->action, "unbind"));
    int st= req->status;
    req->id= 0;
    traa_cond_signal(&req->ready);
    traa_mutex_unlock(&c->lock);
    return st == 401 || st < 0 ? st : TRAA_OK;
}

static TRAA_THREAD_RET traa_worker_loop(void* arg) {
    traa_client* c= (traa_client*)arg;
    int rc= TRAA_OK, done= 0;
    while (!done && !rc && traa_authorized(c)) {
        long long until= traa_a64_load(&c->deadline);
        for (traa_control* p= c->controls; p; p= p->next)
            if (p->start + c->timeout_ms < until)
                until= p->start + c->timeout_ms;
        char* msg= NULL;
        int mlen= 0;
        rc= traa_read_frame(c, &msg, &mlen, 1, until);
        if (!rc) {
            rc= traa_json_find_last(msg, mlen, "id", NULL, NULL) !=
                        MJSON_TOK_INVALID
                    ? traa_complete(c, msg, mlen, &done)
                    : traa_handle_message(c, msg, mlen);
        }
        TRAA_FREE(msg);
    }
    if (!done && rc == TRAA_NETWORK && !traa_authorized(c))
        rc= TRAA_SESSION;
    traa_stop(c, done ? TRAA_OK : (rc ? rc : TRAA_SESSION));
    while (c->controls) {
        traa_control* p= c->controls;
        c->controls= p->next;
        TRAA_FREE(p);
    }
    return TRAA_THREAD_ZERO;
}

static void traa_join_worker(traa_client* c) {
    if (!c->started)
        return;
#if defined(_WIN32)
    WaitForSingleObject(c->worker, INFINITE);
    CloseHandle(c->worker);
#else
    pthread_join(c->worker, NULL);
#endif
    c->started= 0;
    traa_wire_close(&c->wire);
}

static int traa_start_session(traa_client* c, const char* input_json) {
    if (strlen(input_json) > 16384)
        return traa_finish_front(c, TRAA_INVALID);
    traa_join_worker(c);
    c->had_session= 0;
    traa_a32_store(&c->stop_code, 0);
    char* data= NULL;
    long long start= traa_now_ms();
    int rc=
        traa_handshake(c, "login", input_json, start + c->timeout_ms, &data);
    if (rc) {
        traa_wire_close(&c->wire);
        return traa_finish_front(c, rc);
    }
    int dlen= (int)strlen(data);
    long long end= traa_expiry(data, dlen, start);
    int has_sess= traa_json_find_last(data, dlen, "session", NULL, NULL) !=
                  MJSON_TOK_INVALID;
    TRAA_FREE(data);
    if (end <= traa_now_ms() || has_sess) {
        traa_wire_close(&c->wire);
        return traa_finish_front(c, TRAA_VERIFY);
    }
    c->next_id= 0;
    traa_a64_store(&c->deadline, end);
#if defined(_WIN32)
    c->worker= (HANDLE)_beginthreadex(NULL, 0, traa_worker_loop, c, 0, NULL);
    c->started= c->worker != NULL;
#else
    c->started= pthread_create(&c->worker, NULL, traa_worker_loop, c) == 0;
#endif
    if (!c->started) {
        traa_stop(c, TRAA_SYSTEM);
        traa_wire_close(&c->wire);
        rc= TRAA_SYSTEM;
    } else {
        c->had_session= 1;
    }
    return traa_finish_front(c, rc);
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
    return traa_tls_err.client == c ? traa_tls_err.text : "";
}

TRAA_API bool traa_authorized(const traa_client* c) {
    return c != NULL && traa_a64_load(&c->deadline) > traa_now_ms();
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
    traa_client* c= (traa_client*)TRAA_MALLOC(sizeof(*c));
    if (!c) {
        if (err_out)
            *err_out= TRAA_SYSTEM;
        return NULL;
    }
    memset(c, 0, sizeof(*c));
    c->wire.fd= TRAA_INVALID_SOCK;
    if (!traa_decode_key32(cfg->public_key, strlen(cfg->public_key),
                           c->wire.pin)) {
        TRAA_FREE(c);
        if (err_out)
            *err_out= TRAA_INVALID;
        return NULL;
    }
    traa_mutex_init(&c->lock);
    traa_mutex_init(&c->wlock);
    c->cfg= *cfg;
    c->cfg.public_key= NULL;
    c->cfg.app_id= traa_strdup(cfg->app_id);
    char* url= traa_strdup(cfg->url);
    c->cfg.url= url;
    c->timeout_ms= cfg->timeout_ms > 0 ? cfg->timeout_ms : 5000;
    if (c->timeout_ms < 500)
        c->timeout_ms= 500;
    if (c->timeout_ms > 60000)
        c->timeout_ms= 60000;
    traa_a64_init(&c->deadline, 0LL);
    traa_a32_init(&c->stop_code, 0);
    if (!url || !c->cfg.app_id) {
        traa_destroy(c);
        if (err_out)
            *err_out= TRAA_SYSTEM;
        return NULL;
    }
    size_t ulen= strlen(url);
    if (url[ulen - 1] == '/')
        url[ulen - 1]= '\0';
    traa_finish_front(c, TRAA_OK);
    return c;
}

TRAA_API void traa_destroy(traa_client* c) {
    if (!c)
        return;
    traa_logout(c);
    while (c->handlers) {
        traa_handler* next= c->handlers->next;
        TRAA_FREE(c->handlers);
        c->handlers= next;
    }
    traa_mutex_destroy(&c->lock);
    traa_mutex_destroy(&c->wlock);
    TRAA_FREE((void*)c->cfg.url);
    TRAA_FREE((void*)c->cfg.app_id);
    TRAA_FREE(c);
}

TRAA_API int traa_logout(traa_client* c) {
    if (!c)
        return TRAA_INVALID;
    int rc= TRAA_OK;
    if (traa_authorized(c)) {
        char* out= NULL;
        rc= traa_exchange(c, "logout", "{}", &out);
        if (!rc && !traa_json_obj_true(out, (int)strlen(out), "logged_out"))
            rc= TRAA_VERIFY;
        TRAA_FREE(out);
    } else if (traa_a64_load(&c->deadline)) {
        rc= TRAA_SESSION;
    } else if (c->had_session) {
        rc= traa_a32_load(&c->stop_code);
    }
    traa_stop(c, rc);
    traa_join_worker(c);
    return traa_finish_front(c, rc);
}

TRAA_API int traa_unbind(traa_client* c, unsigned* remaining) {
    if (!c)
        return TRAA_INVALID;
    char* out= NULL;
    int rc= traa_exchange(c, "unbind", "{}", &out);
    if (!rc && !traa_unbind_ok(out, (int)strlen(out), remaining))
        rc= TRAA_VERIFY;
    TRAA_FREE(out);
    if (rc <= 0 || rc == 401) {
        traa_stop(c, rc);
        traa_join_worker(c);
    }
    return traa_finish_front(c, rc);
}

TRAA_API int traa_login(traa_client* c, const traa_login_opts* opts) {
    if (!c || !opts || traa_authorized(c))
        return traa_finish_front(c, TRAA_INVALID);
    int is_card= opts->card && *opts->card;
    int is_pass=
        opts->username && *opts->username && opts->password && *opts->password;
    int is_tok= opts->auth_token && *opts->auth_token;
    if ((is_card + is_pass + is_tok) != 1)
        return traa_finish_front(c, TRAA_INVALID);

    traa_device_profile auto_prof;
    const traa_device_profile* prof= opts->profile;
    const char* device_id= NULL;
    if (prof) {
        if (!prof->device_id[0])
            return traa_finish_front(c, TRAA_INVALID);
        device_id= prof->device_id;
    } else if (opts->device && *opts->device) {
        device_id= opts->device;
    } else {
        if (!traa_collect_device_profile(&auto_prof, opts->host_id))
            return traa_finish_front(c, TRAA_SYSTEM);
        prof= &auto_prof;
        device_id= prof->device_id;
    }

    traa_jbuf jb= {0};
    mjson_printf(traa_jbuf_fn, &jb, "{\"device\":%Q", device_id);
    if (is_card) {
        mjson_printf(traa_jbuf_fn, &jb, ",\"key\":%Q", opts->card);
    } else if (is_pass) {
        mjson_printf(traa_jbuf_fn, &jb,
                     ",\"method\":\"password\",\"username\":%Q,\"password\":%Q",
                     opts->username, opts->password);
    } else {
        mjson_printf(traa_jbuf_fn, &jb,
                     ",\"method\":\"password\",\"auth_token\":%Q",
                     opts->auth_token);
    }
    if (!is_card && opts->license_id && *opts->license_id)
        mjson_printf(traa_jbuf_fn, &jb, ",\"license_id\":%Q", opts->license_id);
    if (prof) {
        const char* names[5]= {"machine_guid", "board", "cpu", "disk", "tpm"};
        const char* vals[5]= {prof->machine_guid, prof->board, prof->cpu,
                              prof->disk, prof->tpm};
        int fcnt= 0;
        for (int i= 0; i < 5; i++) {
            if (!vals[i][0])
                continue;
            mjson_printf(traa_jbuf_fn, &jb, "%s%Q:%Q",
                         fcnt++ ? "," : ",\"device_factors\":{", names[i],
                         vals[i]);
        }
        if (fcnt)
            mjson_printf(traa_jbuf_fn, &jb, "}");
        mjson_printf(
            traa_jbuf_fn, &jb,
            ",\"env_signals\":{\"vm\":%B,\"debugger\":%B,\"hooked\":%B}",
            prof->vm != 0, prof->debugger != 0, prof->hooked != 0);
    }
    mjson_printf(traa_jbuf_fn, &jb, "}");
    if (jb.err || !jb.ptr) {
        TRAA_FREE(jb.ptr);
        return traa_finish_front(c, TRAA_SYSTEM);
    }
    int rc= traa_start_session(c, jb.ptr);
    crypto_wipe(jb.ptr, jb.len);
    TRAA_FREE(jb.ptr);
    return rc;
}

TRAA_API int traa_preauth_call(traa_client* c, const char* action,
                               const char* json, char** json_out) {
    if (!json_out)
        return traa_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c || !traa_name_ok(action) || !strcmp(action, "login") ||
        traa_authorized(c))
        return traa_finish_front(c, TRAA_INVALID);
    if (!json)
        json= "{}";
    size_t jlen= strlen(json);
    if (!traa_json_valid_object(json, jlen) ||
        traa_json_find_last(json, (int)jlen, "session", NULL, NULL) !=
            MJSON_TOK_INVALID)
        return traa_finish_front(c, TRAA_INVALID);
    traa_join_worker(c);
    int rc= traa_handshake(c, action, json, traa_now_ms() + c->timeout_ms,
                           json_out);
    traa_wire_close(&c->wire);
    return traa_finish_front(c, rc);
}

TRAA_API int traa_authenticate(traa_client* c, const traa_auth_opts* opts,
                               char** json_out) {
    if (!json_out)
        return traa_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c || !opts || !opts->username || !*opts->username || !opts->password ||
        !*opts->password || traa_authorized(c))
        return traa_finish_front(c, TRAA_INVALID);
    traa_jbuf jb= {0};
    if (opts->device && *opts->device)
        mjson_printf(traa_jbuf_fn, &jb,
                     "{\"username\":%Q,\"password\":%Q,\"device\":%Q}",
                     opts->username, opts->password, opts->device);
    else
        mjson_printf(traa_jbuf_fn, &jb, "{\"username\":%Q,\"password\":%Q}",
                     opts->username, opts->password);
    if (jb.err || !jb.ptr) {
        TRAA_FREE(jb.ptr);
        return traa_finish_front(c, TRAA_SYSTEM);
    }
    int rc= traa_preauth_call(c, "authenticate", jb.ptr, json_out);
    crypto_wipe(jb.ptr, jb.len);
    TRAA_FREE(jb.ptr);
    return rc;
}

TRAA_API int traa_call(traa_client* c, const char* action, const char* json,
                       char** json_out) {
    static const char* reserved[]= {"login", "logout", "unbind", "confirm",
                                    "reply"};
    if (!json_out)
        return traa_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c || !traa_name_ok(action))
        return traa_finish_front(c, TRAA_INVALID);
    for (size_t i= 0; i < sizeof(reserved) / sizeof(*reserved); i++)
        if (!strcmp(action, reserved[i]))
            return traa_finish_front(c, TRAA_INVALID);
    if (!json)
        json= "{}";
    size_t jlen= strlen(json);
    if (!traa_json_valid_object(json, jlen) ||
        traa_json_find_last(json, (int)jlen, "session", NULL, NULL) !=
            MJSON_TOK_INVALID)
        return traa_finish_front(c, TRAA_INVALID);
    int rc= traa_exchange(c, action, json, json_out);
    return traa_finish_front(c, rc);
}

TRAA_API int traa_get_vars(traa_client* c, const char* key, char** json_out) {
    if (!json_out)
        return traa_finish_front(c, TRAA_INVALID);
    *json_out= NULL;
    if (!c)
        return traa_finish_front(c, TRAA_INVALID);
    traa_jbuf jb= {0};
    if (key && *key)
        mjson_printf(traa_jbuf_fn, &jb, "{\"key\":%Q}", key);
    else
        mjson_printf(traa_jbuf_fn, &jb, "{}");
    if (jb.err || !jb.ptr) {
        TRAA_FREE(jb.ptr);
        return traa_finish_front(c, TRAA_SYSTEM);
    }
    int rc= traa_authorized(c) ? traa_call(c, "vars", jb.ptr, json_out)
                               : traa_preauth_call(c, "vars", jb.ptr, json_out);
    TRAA_FREE(jb.ptr);
    return rc;
}

TRAA_API int traa_on(traa_client* c, const char* method, traa_handler_fn fn,
                     void* user) {
    if (!c || !traa_name_ok(method) || !fn)
        return traa_finish_front(c, TRAA_INVALID);
    traa_mutex_lock(&c->lock);
    traa_handler* h= traa_find_handler(c, method);
    if (!h) {
        h= (traa_handler*)TRAA_MALLOC(sizeof(*h));
        if (!h) {
            traa_mutex_unlock(&c->lock);
            return traa_finish_front(c, TRAA_SYSTEM);
        }
        traa_strcopy(h->name, sizeof(h->name), method);
        h->next= c->handlers;
        c->handlers= h;
    }
    h->fn= fn;
    h->user= user;
    traa_mutex_unlock(&c->lock);
    return traa_finish_front(c, TRAA_OK);
}

#endif
