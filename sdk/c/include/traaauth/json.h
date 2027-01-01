#ifndef TRAAAUTH_JSON_H
#define TRAAAUTH_JSON_H

#define TRAA_DETAIL_MAX 1024
#define TRAA_DETAIL_FRAME_MAX 98304

static int traa_detail_utf8_valid(const char* s, size_t len) {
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

static int traa_detail_parse_f64(const char* s, int len, double* out) {
    if (!s || len <= 0 || len >= 128)
        return 0;
    char tmp[128];
    memcpy(tmp, s, (size_t)len);
    tmp[len]= '\0';
    errno= 0;
    char* end= NULL;
    double dv= strtod(tmp, &end);
    if (errno == ERANGE || end != tmp + len || !isfinite(dv))
        return 0;
    if (out)
        *out= dv;
    return 1;
}

static int traa_detail_json_num_valid(const char* s, int len) {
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
    return i == len && traa_detail_parse_f64(s, len, NULL);
}

static int traa_detail_json_check_cb(int tok, const char* s, int off, int len,
                                     void* ud) {
    int* bad= (int*)ud;
    if (tok == MJSON_TOK_NUMBER && !traa_detail_json_num_valid(s + off, len))
        *bad= 1;
    return 0;
}

static int traa_detail_json_valid_object(const char* s, size_t len) {
    if (!s || !len || len > TRAA_DETAIL_FRAME_MAX ||
        memchr(s, '\0', len) != NULL || !traa_detail_utf8_valid(s, len))
        return 0;
    size_t i= 0;
    while (i < len &&
           (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r'))
        i++;
    if (i >= len || s[i] != '{')
        return 0;
    int bad= 0;
    int parsed= mjson(s, (int)len, traa_detail_json_check_cb, &bad);
    if (parsed <= 0 || bad)
        return 0;
    for (size_t j= (size_t)parsed; j < len; j++) {
        char c= s[j];
        if (c != ' ' && c != '\t' && c != '\n' && c != '\r')
            return 0;
    }
    return 1;
}

static int traa_detail_json_find_last(const char* obj, int obj_len,
                                      const char* key, const char** val,
                                      int* vlen) {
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

static int traa_detail_json_obj_str(const char* obj, int obj_len,
                                    const char* key, char* out, size_t cap) {
    const char* p= NULL;
    int n= 0;
    if (traa_detail_json_find_last(obj, obj_len, key, &p, &n) !=
        MJSON_TOK_STRING)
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

static int traa_detail_json_parse_i64(const char* p, int len, int64_t* out) {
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

static int traa_detail_json_obj_i64(const char* obj, int obj_len,
                                    const char* key, int64_t* out) {
    const char* p= NULL;
    int n= 0;
    if (traa_detail_json_find_last(obj, obj_len, key, &p, &n) !=
        MJSON_TOK_NUMBER)
        return 0;
    return traa_detail_json_parse_i64(p, n, out);
}

static int traa_detail_json_obj_num(const char* obj, int obj_len,
                                    const char* key, double* out) {
    const char* p= NULL;
    int n= 0;
    if (traa_detail_json_find_last(obj, obj_len, key, &p, &n) !=
        MJSON_TOK_NUMBER)
        return 0;
    return traa_detail_parse_f64(p, n, out);
}

static int traa_detail_json_obj_true(const char* obj, int obj_len,
                                     const char* key) {
    return traa_detail_json_find_last(obj, obj_len, key, NULL, NULL) ==
           MJSON_TOK_TRUE;
}

typedef struct {
    char* ptr;
    size_t len;
    size_t cap;
    int err;
    char stack[512];
} traa_detail_jbuf;

static void traa_detail_jbuf_init(traa_detail_jbuf* b) {
    b->ptr= b->stack;
    b->len= 0;
    b->cap= sizeof(b->stack);
    b->err= 0;
    b->stack[0]= '\0';
}

static void traa_detail_jbuf_free(traa_detail_jbuf* b) {
    if (b->ptr && b->ptr != b->stack)
        TRAA_FREE(b->ptr);
    b->ptr= NULL;
    b->len= 0;
    b->cap= 0;
}

static void traa_detail_jbuf_wipe_free(traa_detail_jbuf* b) {
    if (b->ptr && b->len)
        crypto_wipe(b->ptr, b->len);
    traa_detail_jbuf_free(b);
}

static int traa_detail_jbuf_fn(const char* s, int n, void* ud) {
    traa_detail_jbuf* b= (traa_detail_jbuf*)ud;
    if (b->err || n <= 0)
        return n;
    if (b->len + (size_t)n + 1 > b->cap) {
        size_t nc= b->cap ? b->cap * 2 : 512;
        while (nc < b->len + (size_t)n + 1)
            nc*= 2;
        char* p;
        if (b->ptr == b->stack) {
            p= (char*)TRAA_MALLOC(nc);
            if (p && b->len)
                memcpy(p, b->stack, b->len);
        } else {
            p= (char*)TRAA_REALLOC(b->ptr, nc);
        }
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
    return traa_detail_json_parse_i64(p, n, out);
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

#endif
