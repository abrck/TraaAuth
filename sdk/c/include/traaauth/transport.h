#ifndef TRAAAUTH_TRANSPORT_H
#define TRAAAUTH_TRANSPORT_H

#include "crypto.h"
#include <ctype.h>
#ifdef _WIN32
#include <winsock2.h>
#else
#include <errno.h>
#include <poll.h>
#include <sys/socket.h>
#endif

static inline void traa_detail_close(traa_detail_wire* wire) {
    if (wire->http)
        curl_easy_cleanup(wire->http);
    wire->http= NULL;
    OPENSSL_cleanse(wire->tx_key, 32);
    OPENSSL_cleanse(wire->rx_key, 32);
}

/* curl_easy_send/recv 为非阻塞调用，easy 句柄每次调用短暂加锁；等待可读/可写
 * 期间不持客户端锁，整帧写入由写锁独占，接收只读帧，不会与半帧交错。 */
static inline int traa_detail_io(traa_client* c, int sending, unsigned char* p,
                                 size_t len, long long deadline) {
    traa_detail_wire* w= &c->wire;
    while (len) {
        long long left= deadline - traa_detail_now_ms();
        if (left <= 0)
            return TRAA_NETWORK;
        size_t n= 0;
        traa_detail_lock(c);
        CURLcode rc= sending ? curl_easy_send(w->http, p, len, &n)
                             : curl_easy_recv(w->http, p, len, &n);
        traa_detail_unlock(c);
        if (rc == CURLE_OK && n) {
            p+= n;
            len-= n;
            continue;
        }
        if (rc != CURLE_AGAIN)
            return TRAA_NETWORK;
#ifdef _WIN32
        WSAPOLLFD event= {w->fd, (SHORT)(sending ? POLLOUT : POLLIN), 0};
        int ready= WSAPoll(&event, 1, (int)left);
#else
        struct pollfd event= {w->fd, (short)(sending ? POLLOUT : POLLIN), 0};
        int ready= poll(&event, 1, (int)left);
        if (ready < 0 && errno == EINTR)
            continue; /* 信号中断不是网络失败，重算剩余时间后再等。 */
#endif
        if (ready <= 0)
            return TRAA_NETWORK;
    }
    return TRAA_OK;
}

static inline int traa_detail_upgrade(traa_client* c, long long deadline) {
    traa_detail_wire* w= &c->wire;
    CURL* http= curl_easy_init();
    if (!http)
        return TRAA_SYSTEM;
    w->http= http;
    curl_easy_setopt(http, CURLOPT_URL, c->cfg.url);
    curl_easy_setopt(http, CURLOPT_PROTOCOLS_STR, "https,http");
    curl_easy_setopt(http, CURLOPT_HTTP_VERSION, CURL_HTTP_VERSION_1_1);
    curl_easy_setopt(http, CURLOPT_CONNECT_ONLY, 1L);
    curl_easy_setopt(http, CURLOPT_TCP_NODELAY, 1L);
    curl_easy_setopt(http, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(http, CURLOPT_TIMEOUT_MS, 5000L);
    if (curl_easy_perform(http) != CURLE_OK ||
        curl_easy_getinfo(http, CURLINFO_ACTIVESOCKET, &w->fd) != CURLE_OK ||
        w->fd == CURL_SOCKET_BAD)
        return TRAA_NETWORK;
    const char* host= strstr(c->cfg.url, "://") + 3;
    char request[1024], headers[8193];
    int n= snprintf(request, sizeof(request),
                    "GET /api/realtime HTTP/1.1\r\nHost: %s\r\n"
                    "Connection: Upgrade\r\nUpgrade: traaauth/3\r\n\r\n",
                    host);
    if (n <= 0 || (size_t)n >= sizeof(request))
        return TRAA_INVALID;
    int rc= traa_detail_io(c, 1, (unsigned char*)request, (size_t)n, deadline);
    if (rc)
        return rc;
    for (size_t i= 0; i < sizeof(headers) - 1; i++) {
        rc= traa_detail_io(c, 0, (unsigned char*)headers + i, 1, deadline);
        if (rc)
            return rc;
        headers[i]= (char)tolower((unsigned char)headers[i]);
        if (i >= 3 && !memcmp(headers + i - 3, "\r\n\r\n", 4)) {
            headers[i + 1]= 0;
            return !strncmp(headers, "http/1.1 101 ", 13) &&
                           strstr(headers, "\r\nupgrade: traaauth/3\r\n") &&
                           strstr(headers, "\r\nconnection: upgrade\r\n")
                       ? TRAA_OK
                       : TRAA_VERIFY;
        }
    }
    return TRAA_VERIFY;
}

static inline int traa_detail_write_frame(traa_client* c, json_object* obj,
                                          int sealed, long long deadline) {
    const char* text= traa_detail_json_text(obj);
    size_t n= strlen(text), len= n + (sealed ? 16 : 0);
    if (len > 98304)
        return TRAA_INVALID;
    unsigned char* buf= (unsigned char*)malloc(4 + len);
    if (!buf)
        return TRAA_SYSTEM;
    for (int i= 0; i < 4; i++)
        buf[i]= (unsigned char)(len >> (24 - i * 8));
    memcpy(buf + 4, text, n);
    int rc= TRAA_SYSTEM;
    if (!sealed || traa_detail_cipher(&c->wire, 0, 1, buf + 4, (int)n))
        rc= traa_detail_io(c, 1, buf, 4 + len, deadline);
    free(buf);
    return rc;
}

static inline int traa_detail_read_frame(traa_client* c, json_object** out,
                                         int sealed, long long deadline) {
    unsigned char size[4];
    int rc= traa_detail_io(c, 0, size, 4, deadline);
    if (rc)
        return rc;
    size_t len= 0;
    for (int i= 0; i < 4; i++)
        len= len * 256 + size[i];
    if (!len || len > 98304 || (sealed && len <= 16))
        return TRAA_VERIFY;
    unsigned char* buf= (unsigned char*)malloc(len);
    if (!buf)
        return TRAA_SYSTEM;
    rc= traa_detail_io(c, 0, buf, len, deadline);
    if (!rc && sealed) {
        len-= 16;
        if (!traa_detail_cipher(&c->wire, 1, 0, buf, (int)len))
            rc= TRAA_VERIFY;
    }
    if (!rc && !(*out= traa_detail_parse_object((const char*)buf, len)))
        rc= TRAA_VERIFY;
    free(buf);
    return rc;
}

static inline int traa_detail_response(json_object* msg, json_object** out,
                                       char* detail) {
    json_object *status= traa_detail_field(msg, "status"),
                *data= traa_detail_field(msg, "data");
    if (!json_object_is_type(status, json_type_int))
        return TRAA_VERIFY;
    int code= json_object_get_int(status);
    if (code == 200 && (json_object_is_type(data, json_type_object) ||
                        json_object_is_type(data, json_type_array))) {
        *out= json_object_get(data);
        return TRAA_OK;
    }
    if (code < 400 || code > 599)
        return TRAA_VERIFY;
    if (detail) {
        const char* reason= traa_detail_text_field(msg, "error");
        if (reason && strlen(reason) <= TRAA_DETAIL_MAX)
            strcpy(detail, reason);
        else
            detail[0]= 0;
    }
    return code;
}

static inline int traa_detail_handshake(traa_client* c, json_object* input,
                                        long long deadline, json_object** out) {
    int rc= traa_detail_upgrade(c, deadline);
    if (rc)
        return rc;
    json_object* offer= NULL;
    rc= traa_detail_read_frame(c, &offer, 0, deadline);
    if (rc)
        return rc;
    int verified= traa_detail_verify_offer(&c->wire, offer);
    json_object_put(offer);
    if (!verified)
        return TRAA_VERIFY;
    json_object* login= json_object_new_object();
    json_object* envelope= json_object_new_object();
    if (!login || !envelope ||
        !traa_detail_add(login, "version", json_object_new_int(3)) ||
        !traa_detail_add(login, "id", json_object_new_string(c->cfg.app_id)) ||
        !traa_detail_add(login, "action", json_object_new_string("login")) ||
        !traa_detail_add(login, "input", json_object_get(input))) {
        if (login)
            json_object_put(login);
        if (envelope)
            json_object_put(envelope);
        return TRAA_SYSTEM;
    }
    OSSL_HPKE_CTX* ctx= traa_detail_seal_login(
        c->wire.receiver, traa_detail_json_text(login), envelope);
    json_object_put(login);
    rc= traa_detail_keys(&c->wire, ctx)
            ? traa_detail_write_frame(c, envelope, 0, deadline)
            : TRAA_SYSTEM;
    OSSL_HPKE_CTX_free(ctx);
    json_object_put(envelope);
    if (rc)
        return rc;
    json_object* msg= NULL;
    rc= traa_detail_read_frame(c, &msg, 1, deadline);
    if (!rc) {
        json_object* id= traa_detail_field(msg, "id");
        rc= json_object_is_type(id, json_type_int) &&
                    json_object_get_int64(id) == 0
                ? traa_detail_response(msg, out, c->error()->text)
                : TRAA_VERIFY;
    }
    json_object_put(msg);
    return rc;
}

#endif
