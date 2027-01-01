#ifndef TRAAAUTH_NET_H
#define TRAAAUTH_NET_H

typedef struct {
    unsigned char pin[32], receiver[32], tx_key[32], rx_key[32];
    uint64_t tx, rx;
    traa_detail_sock_t fd;
    unsigned char rbuf[1024];
    size_t rpos, rlen;
} traa_detail_wire;

static const unsigned char traa_detail_aad_c2s[]= "TraaAuth/3 c2s";
static const unsigned char traa_detail_aad_s2c[]= "TraaAuth/3 s2c";

static void traa_detail_wire_close(traa_detail_wire* w) {
    traa_detail_sock_close(w->fd);
    w->fd= TRAA_DETAIL_INVALID_SOCK;
    w->rpos= 0;
    w->rlen= 0;
    crypto_wipe(w->tx_key, 32);
    crypto_wipe(w->rx_key, 32);
}

static int traa_detail_wire_cipher(traa_detail_wire* w, int dir, int enc,
                                   unsigned char* buf, size_t len) {
    uint64_t* ctr= dir ? &w->rx : &w->tx;
    if (*ctr == UINT64_MAX)
        return 0;
    uint64_t seq= (*ctr)++;
    unsigned char nonce[12]= {0};
    for (int i= 11; i >= 4; i--, seq>>= 8)
        nonce[i]= (unsigned char)(seq & 0xff);
    const unsigned char* key= dir ? w->rx_key : w->tx_key;
    const unsigned char* aad= dir ? traa_detail_aad_s2c : traa_detail_aad_c2s;
    size_t alen=
        dir ? sizeof(traa_detail_aad_s2c) - 1 : sizeof(traa_detail_aad_c2s) - 1;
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

static int traa_detail_verify_offer(traa_detail_wire* w, const char* offer,
                                    int offer_len) {
    int64_t exp= 0;
    char key_b64[128], sig_b64[128];
    unsigned char pub[32], sig[64];
    if (!traa_detail_json_obj_i64(offer, offer_len, "expires", &exp) ||
        exp <= (int64_t)time(NULL))
        return 0;
    int klen= traa_detail_json_obj_str(offer, offer_len, "key", key_b64,
                                       sizeof(key_b64));
    int slen= traa_detail_json_obj_str(offer, offer_len, "signature", sig_b64,
                                       sizeof(sig_b64));
    if (klen <= 0 || slen <= 0 ||
        !traa_detail_decode_key32(key_b64, (size_t)klen, pub) ||
        !traa_detail_decode_fixed(sig_b64, (size_t)slen, sig, 64))
        return 0;
    unsigned char msg[sizeof("TraaAuth/3 signing") + 32 + 24]=
        "TraaAuth/3 signing";
    size_t off= sizeof("TraaAuth/3 signing");
    memcpy(msg + off, pub, 32);
    off+= 32;
    int digits= snprintf((char*)msg + off, 24, "%lld", (long long)exp);
    int ok= digits > 0 &&
            crypto_ed25519_check(sig, w->pin, msg, off + (size_t)digits) == 0;
    if (ok)
        memcpy(w->receiver, pub, 32);
    return ok;
}

static int traa_detail_raw_send(traa_detail_sock_t fd, const unsigned char* p,
                                size_t len) {
    if (fd == TRAA_DETAIL_INVALID_SOCK)
        return -1;
#if defined(_WIN32)
    int n= send(fd, (const char*)p, len > 65536 ? 65536 : (int)len, 0);
    return n > 0 ? n : (traa_detail_sock_wouldblock() ? 0 : -1);
#else
    int fl= 0;
#ifdef MSG_NOSIGNAL
    fl= MSG_NOSIGNAL;
#endif
    ssize_t n;
    do {
        n= send(fd, p, len > 65536 ? 65536 : len, fl);
    } while (n < 0 && errno == EINTR);
    return n > 0 ? (int)n : (n < 0 && traa_detail_sock_wouldblock() ? 0 : -1);
#endif
}

static int traa_detail_raw_recv(traa_detail_sock_t fd, unsigned char* p,
                                size_t len) {
    if (fd == TRAA_DETAIL_INVALID_SOCK)
        return -1;
#if defined(_WIN32)
    int n= recv(fd, (char*)p, len > 65536 ? 65536 : (int)len, 0);
    return n > 0 ? n : (n == 0 ? -1 : (traa_detail_sock_wouldblock() ? 0 : -1));
#else
    ssize_t n;
    do {
        n= recv(fd, p, len > 65536 ? 65536 : len, 0);
    } while (n < 0 && errno == EINTR);
    return n > 0 ? (int)n
                 : (n == 0 ? -1 : (traa_detail_sock_wouldblock() ? 0 : -1));
#endif
}

static int traa_detail_poll_wait(traa_detail_sock_t fd, int wr,
                                 long long deadline) {
    for (;;) {
        long long left= deadline - traa_detail_now_ms();
        if (left <= 0)
            return 0;
        int r= traa_detail_sock_poll(fd, wr, left);
        if (r > 0)
            return 1;
#ifndef _WIN32
        if (r < 0 && errno == EINTR)
            continue;
#endif
        return 0;
    }
}

static int traa_detail_parse_http_origin(const char* url, char host[256],
                                         char port[16], char host_hdr[280]) {
    if (!url || strncmp(url, "http://", 7) != 0)
        return 0;
    const char* rest= url + 7;
    if (!*rest)
        return 0;
    traa_detail_strcopy(host_hdr, 280, rest);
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
        traa_detail_strcopy(port, 16, pp);
    } else {
        traa_detail_strcopy(port, 16, "80");
    }
    return 1;
}

static int traa_detail_tcp_connect(traa_detail_wire* w, const char* host,
                                   const char* port, long long deadline) {
    if (!traa_detail_net_init())
        return TRAA_SYSTEM;
    struct addrinfo hints, *res= NULL;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family= AF_UNSPEC;
    hints.ai_socktype= SOCK_STREAM;
    if (getaddrinfo(host, port, &hints, &res) != 0 || !res)
        return TRAA_NETWORK;
    traa_detail_sock_t ok_fd= TRAA_DETAIL_INVALID_SOCK;
    for (struct addrinfo* ai= res; ai && deadline > traa_detail_now_ms();
         ai= ai->ai_next) {
        traa_detail_sock_t s=
            socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (s == TRAA_DETAIL_INVALID_SOCK)
            continue;
        int one= 1;
        setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (const char*)&one, sizeof(one));
#ifdef SO_NOSIGPIPE
        setsockopt(s, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
        if (!traa_detail_sock_nonblock(s)) {
            traa_detail_sock_close(s);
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
        if (traa_detail_sock_wouldblock() &&
            traa_detail_poll_wait(s, 1, deadline)) {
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
        traa_detail_sock_close(s);
    }
    freeaddrinfo(res);
    if (ok_fd == TRAA_DETAIL_INVALID_SOCK)
        return TRAA_NETWORK;
    w->fd= ok_fd;
    w->rpos= 0;
    w->rlen= 0;
    return TRAA_OK;
}

#endif
