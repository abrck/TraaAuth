#ifndef TRAAAUTH_TRANSPORT_H
#define TRAAAUTH_TRANSPORT_H

#include "crypto.h"

typedef struct { char *data; size_t len; } traa_buffer;

static inline size_t traa_receive(char *data, size_t size, size_t count, void *user) {
    traa_buffer *body=(traa_buffer *)user;
    size_t n=size*count;
    if (n>98304-body->len) return 0;
    char *next=(char *)realloc(body->data,body->len+n);
    if (!next) return 0;
    body->data=next;
    memcpy(next+body->len,data,n);
    body->len+=n;
    return n;
}

static inline int traa_cancelled(void *client, curl_off_t a, curl_off_t b, curl_off_t c, curl_off_t d) {
    (void)a; (void)b; (void)c; (void)d;
    return !traa_authorized((const traa_client *)client);
}

static inline int traa_post(traa_wire *wire, const char *path, const char *body, long ms, json_object **data) {
    int rc=TRAA_SYSTEM;
    if (!wire->http) wire->http=curl_easy_init();
    CURL *curl=wire->http;
    struct curl_slist *headers=curl_slist_append(NULL,"Content-Type: application/json");
    char *url=(char *)malloc(strlen(wire->url)+strlen(path)+1);
    traa_buffer response={NULL,0};
    long status=0;
    json_object *obj;
    const char *protocol;
    if (!curl || !headers || !url) goto end;
    strcpy(url,wire->url);
    strcat(url,path);
    curl_easy_setopt(curl,CURLOPT_URL,url);
    curl_easy_setopt(curl,CURLOPT_PROTOCOLS_STR,"http,https");
    curl_easy_setopt(curl,CURLOPT_NOSIGNAL,1L);
    curl_easy_setopt(curl,CURLOPT_CONNECTTIMEOUT_MS,5000L);
    curl_easy_setopt(curl,CURLOPT_TIMEOUT_MS,ms);
    curl_easy_setopt(curl,CURLOPT_HTTPHEADER,headers);
    curl_easy_setopt(curl,CURLOPT_POSTFIELDS,body);
    curl_easy_setopt(curl,CURLOPT_WRITEFUNCTION,traa_receive);
    curl_easy_setopt(curl,CURLOPT_WRITEDATA,&response);
    if (wire->poller) {
        curl_easy_setopt(curl,CURLOPT_NOPROGRESS,0L);
        curl_easy_setopt(curl,CURLOPT_XFERINFOFUNCTION,traa_cancelled);
        curl_easy_setopt(curl,CURLOPT_XFERINFODATA,wire->poller);
    }
    rc=TRAA_NETWORK;
    if (curl_easy_perform(curl)!=CURLE_OK) goto end;
    curl_easy_getinfo(curl,CURLINFO_RESPONSE_CODE,&status);
    rc=TRAA_VERIFY;
    if (status!=200) goto end;
    obj=traa_parse_object(response.data,response.len);
    protocol=traa_text_field(obj,"protocol");
    if (protocol && !strcmp(protocol,"traaauth/1") && json_object_is_type(traa_field(obj,"data"),json_type_object)) {
        *data=json_object_get(traa_field(obj,"data"));
        rc=TRAA_OK;
    }
    json_object_put(obj);
end:
    /* 清除本次请求的指针，同时保留连接供该线程复用。 */
    if (curl) curl_easy_reset(curl);
    curl_slist_free_all(headers);
    free(url);
    free(response.data);
    return rc;
}

static inline int traa_exchange(traa_wire *wire, const char *action, json_object *input, long ms, json_object **out) {
    if (!input || strlen(traa_json_text(input))>16384) return TRAA_INVALID;
    if (time(NULL)>=wire->expires-5) {
        json_object *offer=NULL;
        int rc=traa_post(wire,"/api/key","{}",ms<5000?ms:5000,&offer);
        if (rc) return rc;
        int valid=traa_verify_offer(wire,offer);
        json_object_put(offer);
        if (!valid) return TRAA_VERIFY;
    }
    json_object *message=json_object_new_object(), *envelope=json_object_new_object();
    json_object_object_add(message,"version",json_object_new_int(2));
    json_object_object_add(message,"id",json_object_new_string(wire->id));
    json_object_object_add(message,"action",json_object_new_string(action));
    json_object_object_add(message,"input",json_object_get(input));
    OSSL_HPKE_CTX *ctx=traa_seal_request(wire->receiver,traa_json_text(message),envelope);
    json_object_put(message);
    json_object *sealed=NULL;
    int rc=ctx ? traa_post(wire,"/api/call",traa_json_text(envelope),ms,&sealed) : TRAA_SYSTEM;
    json_object_put(envelope);
    if (!rc) {
        json_object *reply=traa_open_reply(ctx,traa_text_field(sealed,"body"));
        const char *protocol=traa_text_field(reply,"protocol");
        json_object *status=traa_field(reply,"status"), *data=traa_field(reply,"data");
        rc=TRAA_VERIFY;
        if (protocol && !strcmp(protocol,"traaauth/1") && json_object_is_type(status,json_type_int)) {
            int code=json_object_get_int(status);
            if (code==200 && (json_object_is_type(data,json_type_object) || json_object_is_type(data,json_type_array))) {
                *out=json_object_get(data);
                rc=TRAA_OK;
            } else if (code>=400 && code<=599) {
                if (wire->detail) {
                    const char *detail=traa_text_field(reply,"error");
                    size_t len=detail ? strlen(detail) : 0;
                    if (len && len<=TRAA_DETAIL_MAX) memcpy(wire->detail,detail,len+1);
                    else wire->detail[0]=0;
                }
                rc=code;
            }
        }
        json_object_put(reply);
    }
    OSSL_HPKE_CTX_free(ctx);
    json_object_put(sealed);
    if (rc<0) wire->expires=0;
    return rc;
}

#endif
