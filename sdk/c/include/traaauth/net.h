#ifndef TRAAAUTH_NET_H
#define TRAAAUTH_NET_H

#define TRAA_DETAIL_MAX 1024
#define TRAA_FRAME_MAX 98304

typedef struct {
    unsigned char pin[32], receiver[32], tx_key[32], rx_key[32];
    uint64_t tx, rx;
    traa_sock_t fd;
} traa_wire;

static int traa_utf8_valid(const char* s, size_t len) {
    for (size_t i= 0; i < len;) {
        unsigned char c= (unsigned char)s[i];
        if (c < 0x80) {
            i++;
            continue;
        }
        size_t seq= (c & 0xe0) == 0xc0   ? 2
                    : (c & 0xf0) == 0xe0 ? 3
                    : (c & 0xf8) == 0xf0 ? 4
                                         : 0;
        if (!seq || i + seq > len)
            return 0;
        uint32_t cp= seq == 2   ? (uint32_t)(c & 0x1f)
                     : seq == 3 ? (uint32_t)(c & 0x0f)
                                : (uint32_t)(c & 0x07);
        for (size_t k= 1; k < seq; k++) {
            unsigned char ci= (unsigned char)s[i + k];
            if ((ci & 0xc0) != 0x80)
                return 0;
            cp= (cp << 6) | (ci & 0x3f);
        }
        if ((seq == 2 && cp < 0x80) || (seq == 3 && cp < 0x800) ||
            (seq == 4 && cp < 0x10000) || (cp >= 0xd800 && cp <= 0xdfff) ||
            cp > 0x10ffff)
            return 0;
        i+= seq;
    }
    return 1;
}

static int traa_json_num_valid(const char* s, int len) {
    if (len <= 0 || len >= 128)
        return 0;
    int i= 0;
    if (s[i] == '-')
        i++;
    if (i >= len)
        return 0;
    if (s[i] == '0') {
        i++;
        if (i < len && s[i] >= '0' && s[i] <= '9')
            return 0;
    } else if (s[i] >= '1' && s[i] <= '9') {
        while (i < len && s[i] >= '0' && s[i] <= '9')
            i++;
    } else {
        return 0;
    }
    if (i < len && s[i] == '.') {
        if (++i >= len || s[i] < '0' || s[i] > '9')
            return 0;
        while (i < len && s[i] >= '0' && s[i] <= '9')
            i++;
    }
    if (i < len && (s[i] == 'e' || s[i] == 'E')) {
        if (++i < len && (s[i] == '+' || s[i] == '-'))
            i++;
        if (i >= len || s[i] < '0' || s[i] > '9')
            return 0;
        while (i < len && s[i] >= '0' && s[i] <= '9')
            i++;
    }
    if (i != len)
        return 0;
    char tmp[128];
    memcpy(tmp, s, (size_t)len);
    tmp[len]= '\0';
    errno= 0;
    char* end= NULL;
    double dv= strtod(tmp, &end);
    return errno != ERANGE && end == tmp + len && isfinite(dv);
}

static int traa_json_check_cb(int tok, const char* s, int off, int len,
                              void* ud) {
    int* bad= (int*)ud;
    if (tok == MJSON_TOK_NUMBER && !traa_json_num_valid(s + off, len))
        *bad= 1;
    return 0;
}

static int traa_json_valid_object(const char* s, size_t len) {
    if (!s || !len || len > TRAA_FRAME_MAX || memchr(s, '\0', len) != NULL ||
        !traa_utf8_valid(s, len))
        return 0;
    size_t i= 0;
    while (i < len &&
           (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r'))
        i++;
    if (i >= len || s[i] != '{')
        return 0;
    int bad= 0;
    int parsed= mjson(s, (int)len, traa_json_check_cb, &bad);
    if (parsed <= 0 || bad)
        return 0;
    for (size_t j= (size_t)parsed; j < len; j++) {
        char c= s[j];
        if (c != ' ' && c != '\t' && c != '\n' && c != '\r')
            return 0;
    }
    return 1;
}

static int traa_json_find_last(const char* obj, int obj_len, const char* key,
                               const char** val, int* vlen) {
    int koff= 0, klen= 0, voff= 0, vl= 0, vtype= 0, off= 0;
    int found= MJSON_TOK_INVALID;
    size_t want_len= strlen(key);
    while ((off= mjson_next(obj, obj_len, off, &koff, &klen, &voff, &vl,
                            &vtype)) != 0) {
        if (klen == (int)want_len + 2 && obj[koff] == '"' &&
            obj[koff + klen - 1] == '"' &&
            memcmp(obj + koff + 1, key, want_len) == 0) {
            found= vtype;
            if (val)
                *val= obj + voff;
            if (vlen)
                *vlen= vl;
        }
    }
    return found;
}

static int traa_json_obj_str(const char* obj, int obj_len, const char* key,
                             char* out, size_t cap) {
    const char* p= NULL;
    int n= 0;
    if (traa_json_find_last(obj, obj_len, key, &p, &n) != MJSON_TOK_STRING)
        return -1;
    if (n < 2)
        return -1;
    int ulen= mjson_unescape(p + 1, n - 2, out, (int)cap);
    if (ulen < 0 || (size_t)ulen >= cap)
        return -1;
    out[ulen]= '\0';
    if ((size_t)ulen != strlen(out))
        return -1;
    return ulen;
}

static int traa_json_parse_i64(const char* p, int len, int64_t* out) {
    if (!p || len <= 0 || len >= 32)
        return 0;
    for (int i= 0; i < len; i++) {
        char c= p[i];
        if ((c < '0' || c > '9') && !(i == 0 && c == '-'))
            return 0;
    }
    char tmp[32];
    memcpy(tmp, p, (size_t)len);
    tmp[len]= '\0';
    errno= 0;
    char* end= NULL;
    long long v= strtoll(tmp, &end, 10);
    if (errno != 0 || end != tmp + len)
        return 0;
    *out= (int64_t)v;
    return 1;
}

static int traa_json_obj_i64(const char* obj, int obj_len, const char* key,
                             int64_t* out) {
    const char* p= NULL;
    int n= 0;
    if (traa_json_find_last(obj, obj_len, key, &p, &n) != MJSON_TOK_NUMBER)
        return 0;
    return traa_json_parse_i64(p, n, out);
}

static int traa_json_obj_num(const char* obj, int obj_len, const char* key,
                             double* out) {
    const char* p= NULL;
    int n= 0;
    if (traa_json_find_last(obj, obj_len, key, &p, &n) != MJSON_TOK_NUMBER ||
        n >= 128)
        return 0;
    char tmp[128];
    memcpy(tmp, p, (size_t)n);
    tmp[n]= '\0';
    errno= 0;
    char* end= NULL;
    double d= strtod(tmp, &end);
    if (errno == ERANGE || end != tmp + n || !isfinite(d))
        return 0;
    *out= d;
    return 1;
}

static int traa_json_obj_true(const char* obj, int obj_len, const char* key) {
    return traa_json_find_last(obj, obj_len, key, NULL, NULL) == MJSON_TOK_TRUE;
}

typedef struct {
    char* ptr;
    size_t len;
    size_t cap;
    int err;
} traa_jbuf;

static int traa_jbuf_fn(const char* s, int n, void* ud) {
    traa_jbuf* b= (traa_jbuf*)ud;
    if (b->err || n <= 0)
        return n;
    if (b->len + (size_t)n + 1 > b->cap) {
        size_t nc= b->cap ? b->cap * 2 : 256;
        while (nc < b->len + (size_t)n + 1)
            nc*= 2;
        char* p= (char*)TRAA_REALLOC(b->ptr, nc);
        if (!p) {
            b->err= 1;
            return 0;
        }
        b->ptr= p;
        b->cap= nc;
    }
    memcpy(b->ptr + b->len, s, (size_t)n);
    b->len+= (size_t)n;
    b->ptr[b->len]= '\0';
    return n;
}

TRAA_API int traa_json_str(const char* json, const char* path, char* out,
                           size_t out_cap) {
    if (!json || !path || !out || !out_cap)
        return -1;
    int n= mjson_get_string(json, (int)strlen(json), path, out, (int)out_cap);
    if (n < 0 || (size_t)n >= out_cap)
        return -1;
    out[n]= '\0';
    return (size_t)n == strlen(out) ? n : -1;
}

TRAA_API int traa_json_int(const char* json, const char* path, int64_t* out) {
    if (!json || !path || !out)
        return 0;
    const char* p= NULL;
    int n= 0;
    if (mjson_find(json, (int)strlen(json), path, &p, &n) != MJSON_TOK_NUMBER)
        return 0;
    return traa_json_parse_i64(p, n, out);
}

TRAA_API int traa_json_bool(const char* json, const char* path, bool* out) {
    if (!json || !path || !out)
        return 0;
    int v= 0;
    if (!mjson_get_bool(json, (int)strlen(json), path, &v))
        return 0;
    *out= v != 0;
    return 1;
}

static const unsigned char traa_aad_c2s[]= "TraaAuth/3 c2s";
static const unsigned char traa_aad_s2c[]= "TraaAuth/3 s2c";

static void traa_wire_close(traa_wire* w) {
    traa_sock_close(w->fd);
    w->fd= TRAA_INVALID_SOCK;
    crypto_wipe(w->tx_key, 32);
    crypto_wipe(w->rx_key, 32);
}

static int traa_wire_cipher(traa_wire* w, int dir, int enc, unsigned char* buf,
                            size_t len) {
    uint64_t* ctr= dir ? &w->rx : &w->tx;
    if (*ctr == UINT64_MAX)
        return 0;
    uint64_t seq= (*ctr)++;
    unsigned char nonce[12]= {0};
    for (int i= 11; i >= 4; i--, seq>>= 8)
        nonce[i]= (unsigned char)(seq & 0xff);
    const unsigned char* key= dir ? w->rx_key : w->tx_key;
    const unsigned char* aad= dir ? traa_aad_s2c : traa_aad_c2s;
    size_t alen= dir ? sizeof(traa_aad_s2c) - 1 : sizeof(traa_aad_c2s) - 1;
    crypto_aead_ctx aead;
    crypto_aead_init_ietf(&aead, key, nonce);
    int ok= 1;
    if (enc)
        crypto_aead_write(&aead, buf, buf + len, aad, alen, buf, len);
    else
        ok= crypto_aead_read(&aead, buf, buf + len, aad, alen, buf, len) == 0;
    crypto_wipe(&aead, sizeof(aead));
    return ok;
}

static int traa_verify_offer(traa_wire* w, const char* offer, int offer_len) {
    int64_t exp= 0;
    char key_b64[128], sig_b64[128];
    unsigned char pub[32];
    if (!traa_json_obj_i64(offer, offer_len, "expires", &exp) ||
        exp <= (int64_t)time(NULL))
        return 0;
    int klen=
        traa_json_obj_str(offer, offer_len, "key", key_b64, sizeof(key_b64));
    int slen= traa_json_obj_str(offer, offer_len, "signature", sig_b64,
                                sizeof(sig_b64));
    if (klen <= 0 || slen <= 0 ||
        !traa_decode_key32(key_b64, (size_t)klen, pub))
        return 0;
    unsigned char msg[sizeof("TraaAuth/3 signing") + 32 + 24]=
        "TraaAuth/3 signing";
    size_t off= sizeof("TraaAuth/3 signing");
    memcpy(msg + off, pub, 32);
    off+= 32;
    int digits= snprintf((char*)msg + off, 24, "%lld", (long long)exp);
    size_t n= 0;
    unsigned char* sig= traa_b64_decode(sig_b64, (size_t)slen, &n);
    int ok= sig && n == 64 && digits > 0 &&
            crypto_ed25519_check(sig, w->pin, msg, off + (size_t)digits) == 0;
    TRAA_FREE(sig);
    if (ok)
        memcpy(w->receiver, pub, 32);
    return ok;
}

static int traa_raw_send(traa_sock_t fd, const unsigned char* p, size_t len) {
    if (fd == TRAA_INVALID_SOCK)
        return -1;
#if defined(_WIN32)
    int n= send(fd, (const char*)p, len > 65536 ? 65536 : (int)len, 0);
    return n > 0 ? n : (traa_sock_wouldblock() ? 0 : -1);
#else
    int fl= 0;
#ifdef MSG_NOSIGNAL
    fl= MSG_NOSIGNAL;
#endif
    ssize_t n;
    do {
        n= send(fd, p, len > 65536 ? 65536 : len, fl);
    } while (n < 0 && errno == EINTR);
    return n > 0 ? (int)n : (n < 0 && traa_sock_wouldblock() ? 0 : -1);
#endif
}

static int traa_raw_recv(traa_sock_t fd, unsigned char* p, size_t len) {
    if (fd == TRAA_INVALID_SOCK)
        return -1;
#if defined(_WIN32)
    int n= recv(fd, (char*)p, len > 65536 ? 65536 : (int)len, 0);
    return n > 0 ? n : (n == 0 ? -1 : (traa_sock_wouldblock() ? 0 : -1));
#else
    ssize_t n;
    do {
        n= recv(fd, p, len > 65536 ? 65536 : len, 0);
    } while (n < 0 && errno == EINTR);
    return n > 0 ? (int)n : (n == 0 ? -1 : (traa_sock_wouldblock() ? 0 : -1));
#endif
}

static int traa_poll_wait(traa_sock_t fd, int wr, long long deadline) {
    for (;;) {
        long long left= deadline - traa_now_ms();
        if (left <= 0)
            return 0;
        int r= traa_sock_poll(fd, wr, left);
        if (r > 0)
            return 1;
#ifndef _WIN32
        if (r < 0 && errno == EINTR)
            continue;
#endif
        return 0;
    }
}

static int traa_parse_http_origin(const char* url, char host[256],
                                  char port[16], char host_hdr[280]) {
    if (!url || strncmp(url, "http://", 7) != 0)
        return 0;
    const char* rest= url + 7;
    if (!*rest)
        return 0;
    traa_strcopy(host_hdr, 280, rest);
    const char* pp= NULL;
    if (*rest == '[') {
        const char* end= strchr(rest + 1, ']');
        if (!end || end == rest + 1 || (size_t)(end - (rest + 1)) >= 256)
            return 0;
        size_t hl= (size_t)(end - (rest + 1));
        memcpy(host, rest + 1, hl);
        host[hl]= '\0';
        if (end[1] == ':')
            pp= end + 2;
        else if (end[1] != '\0')
            return 0;
    } else {
        const char* colon= strrchr(rest, ':');
        size_t hl= colon ? (size_t)(colon - rest) : strlen(rest);
        if (!hl || hl >= 256)
            return 0;
        memcpy(host, rest, hl);
        host[hl]= '\0';
        if (colon)
            pp= colon + 1;
    }
    if (pp) {
        size_t pl= strlen(pp);
        if (!pl || pl >= 6 || strspn(pp, "0123456789") != pl)
            return 0;
        long pv= strtol(pp, NULL, 10);
        if (pv < 1 || pv > 65535)
            return 0;
        traa_strcopy(port, 16, pp);
    } else {
        traa_strcopy(port, 16, "80");
    }
    return 1;
}

static int traa_tcp_connect(traa_wire* w, const char* host, const char* port,
                            long long deadline) {
    if (!traa_net_init())
        return TRAA_SYSTEM;
    struct addrinfo hints, *res= NULL;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family= AF_UNSPEC;
    hints.ai_socktype= SOCK_STREAM;
    if (getaddrinfo(host, port, &hints, &res) != 0 || !res)
        return TRAA_NETWORK;
    traa_sock_t ok_fd= TRAA_INVALID_SOCK;
    for (struct addrinfo* ai= res; ai && deadline > traa_now_ms();
         ai= ai->ai_next) {
        traa_sock_t s= socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (s == TRAA_INVALID_SOCK)
            continue;
        int one= 1;
        setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (const char*)&one, sizeof(one));
#ifdef SO_NOSIGPIPE
        setsockopt(s, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
        if (!traa_sock_nonblock(s)) {
            traa_sock_close(s);
            continue;
        }
#if defined(_WIN32)
        int r= connect(s, ai->ai_addr, (int)ai->ai_addrlen);
#else
        int r= connect(s, ai->ai_addr, ai->ai_addrlen);
#endif
        if (r == 0) {
            ok_fd= s;
            break;
        }
        if (traa_sock_wouldblock() && traa_poll_wait(s, 1, deadline)) {
            int err= 0;
#if defined(_WIN32)
            int elen= sizeof(err);
#else
            socklen_t elen= sizeof(err);
#endif
            if (getsockopt(s, SOL_SOCKET, SO_ERROR, (char*)&err, &elen) == 0 &&
                err == 0) {
                ok_fd= s;
                break;
            }
        }
        traa_sock_close(s);
    }
    freeaddrinfo(res);
    if (ok_fd == TRAA_INVALID_SOCK)
        return TRAA_NETWORK;
    w->fd= ok_fd;
    return TRAA_OK;
}

#endif
