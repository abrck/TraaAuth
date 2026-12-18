#ifndef TRAAAUTH_CRYPTO_H
#define TRAAAUTH_CRYPTO_H

#include "state.h"
#include "json.h"
#include <stdint.h>
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/hpke.h>
#include <stdio.h>

static inline unsigned char *traa_unbase64(const char *s, size_t *n) {
    size_t len = s ? strlen(s) : 0;
    if (!len || len % 4 || len > 96*1024) return NULL;
    unsigned char *raw = (unsigned char *)malloc(len), *canonical = (unsigned char *)malloc(len+1);
    int count = raw && canonical ? EVP_DecodeBlock(raw,(const unsigned char *)s,(int)len) : -1;
    if (count >= 3) {
        count -= (s[len-1]=='=') + (s[len-2]=='=');
        if (EVP_EncodeBlock(canonical,raw,count) == (int)len && memcmp(canonical,s,len)==0) {
            free(canonical);
            *n = (size_t)count;
            return raw;
        }
    }
    free(raw);
    free(canonical);
    return NULL;
}

static inline int traa_decode_key(const char *s, unsigned char key[32]) {
    size_t n=0;
    unsigned char *raw=traa_unbase64(s,&n);
    if (n==32) memcpy(key,raw,n);
    free(raw);
    return n==32;
}

static inline int traa_verify_offer(traa_wire *wire, json_object *offer) {
    unsigned char pub[32];
    json_object *expires=traa_field(offer,"expires");
    int64_t end=json_object_get_int64(expires);
    if (!json_object_is_type(expires,json_type_int) || end<=time(NULL) ||
        !traa_decode_key(traa_text_field(offer,"key"),pub)) return 0;
    /* 签名原文中的分隔符是一个零字节。 */
    unsigned char msg[sizeof("TraaAuth/2 signing") + 32 + 24]="TraaAuth/2 signing";
    size_t off=sizeof("TraaAuth/2 signing");
    memcpy(msg+off,pub,32);
    off+=32;
    int digits=snprintf((char *)msg+off,24,"%lld",(long long)end);
    size_t n=0;
    unsigned char *sig=traa_unbase64(traa_text_field(offer,"signature"),&n);
    EVP_PKEY *pin=EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519,NULL,wire->pin,32);
    EVP_MD_CTX *ctx=EVP_MD_CTX_new();
    int ok=ctx && pin && n==64 && digits>0 && EVP_DigestVerifyInit(ctx,NULL,NULL,NULL,pin)==1 &&
        EVP_DigestVerify(ctx,sig,n,msg,off+(size_t)digits)==1;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(pin);
    free(sig);
    if (ok) {
        memcpy(wire->receiver,pub,32);
        wire->expires=(time_t)end;
    }
    return ok;
}

static inline json_object *traa_encoded(const unsigned char *raw, size_t len) {
    unsigned char *s=(unsigned char *)malloc(4*((len+2)/3)+1);
    if (!s) return NULL;
    int n=EVP_EncodeBlock(s,raw,(int)len);
    json_object *v=json_object_new_string_len((char *)s,n);
    free(s);
    return v;
}

static inline OSSL_HPKE_CTX *traa_seal_request(const unsigned char key[32], const char *text, json_object *envelope) {
    const OSSL_HPKE_SUITE suite={OSSL_HPKE_KEM_ID_X25519,OSSL_HPKE_KDF_ID_HKDF_SHA256,
                                 OSSL_HPKE_AEAD_ID_CHACHA_POLY1305};
    static const unsigned char info[]="TraaAuth/2 request";
    OSSL_HPKE_CTX *ctx=OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE,suite,OSSL_HPKE_ROLE_SENDER,NULL,NULL);
    unsigned char enc[32];
    size_t enclen=sizeof(enc), len=strlen(text), size=len+16;
    unsigned char *cipher=(unsigned char *)malloc(size);
    int ok=ctx && cipher && OSSL_HPKE_encap(ctx,enc,&enclen,key,32,info,sizeof(info)-1)==1 &&
        OSSL_HPKE_seal(ctx,cipher,&size,NULL,0,(const unsigned char *)text,len)==1;
    if (ok) {
        json_object_object_add(envelope,"key",traa_encoded(key,32));
        json_object_object_add(envelope,"enc",traa_encoded(enc,enclen));
        json_object_object_add(envelope,"body",traa_encoded(cipher,size));
        ok=traa_field(envelope,"key") && traa_field(envelope,"enc") && traa_field(envelope,"body");
    }
    free(cipher);
    if (ok) return ctx;
    OSSL_HPKE_CTX_free(ctx);
    return NULL;
}

static inline json_object *traa_open_reply(OSSL_HPKE_CTX *ctx, const char *body) {
    static const unsigned char kl[]="TraaAuth/2 response key", nl[]="TraaAuth/2 response nonce";
    static const unsigned char aad[]="TraaAuth/2 response";
    unsigned char key[32], nonce[12];
    size_t n=0;
    unsigned char *buffer=traa_unbase64(body,&n);
    EVP_CIPHER_CTX *dec=EVP_CIPHER_CTX_new();
    json_object *result=NULL;
    int size=0, tail=0;
    if (n>16 && dec && OSSL_HPKE_export(ctx,key,32,kl,sizeof(kl)-1)==1 &&
        OSSL_HPKE_export(ctx,nonce,12,nl,sizeof(nl)-1)==1 &&
        EVP_DecryptInit_ex(dec,EVP_chacha20_poly1305(),NULL,key,nonce)==1 &&
        EVP_CIPHER_CTX_ctrl(dec,EVP_CTRL_AEAD_SET_TAG,16,buffer+n-16)==1 &&
        EVP_DecryptUpdate(dec,NULL,&size,aad,sizeof(aad)-1)==1 &&
        EVP_DecryptUpdate(dec,buffer,&size,buffer,(int)n-16)==1 &&
        EVP_DecryptFinal_ex(dec,buffer+size,&tail)==1)
        result=traa_parse_object((const char *)buffer,(size_t)(size+tail));
    EVP_CIPHER_CTX_free(dec);
    OPENSSL_cleanse(key,sizeof(key));
    free(buffer);
    return result;
}

#endif
