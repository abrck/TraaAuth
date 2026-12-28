#ifndef TRAAAUTH_JSON_H
#define TRAAAUTH_JSON_H

#include <json-c/json.h>
#include <math.h>
#include <string.h>

static inline json_object* traa_detail_field(json_object* obj,
                                             const char* name) {
    return json_object_is_type(obj, json_type_object)
               ? json_object_object_get(obj, name)
               : NULL;
}

static inline const char* traa_detail_json_text(json_object* obj) {
    return json_object_to_json_string_ext(obj, JSON_C_TO_STRING_PLAIN);
}

static inline const char* traa_detail_text_field(json_object* obj,
                                                 const char* name) {
    json_object* v= traa_detail_field(obj, name);
    return json_object_is_type(v, json_type_string) &&
                   (size_t)json_object_get_string_len(v) ==
                       strlen(json_object_get_string(v))
               ? json_object_get_string(v)
               : NULL;
}

/* json-c 把非空字符串和非零数字也当作 true；协议的布尔字段只接受 JSON true。 */
static inline int traa_detail_true_field(json_object* obj, const char* name) {
    json_object* v= traa_detail_field(obj, name);
    return json_object_is_type(v, json_type_boolean) &&
           json_object_get_boolean(v);
}

/* 分配失败时释放值并返回 0；成功把值交给对象并返回 1。 */
static inline int traa_detail_add(json_object* obj, const char* name,
                                  json_object* value) {
    if (!obj || !value) {
        if (value)
            json_object_put(value);
        return 0;
    }
    if (json_object_object_add(obj, name, value)) {
        json_object_put(value);
        return 0;
    }
    return 1;
}

static inline int traa_detail_finite(json_object* value) {
    if (json_object_is_type(value, json_type_double))
        return isfinite(json_object_get_double(value)) != 0;
    if (json_object_is_type(value, json_type_object)) {
        json_object_object_foreach(value, key, child) {
            (void)key;
            if (!traa_detail_finite(child))
                return 0;
        }
    } else if (json_object_is_type(value, json_type_array)) {
        size_t n= json_object_array_length(value);
        for (size_t i= 0; i < n; i++)
            if (!traa_detail_finite(json_object_array_get_idx(value, i)))
                return 0;
    }
    return 1;
}

/* 只接受一个完整 JSON 对象：尾部仅允许 JSON 空白（NUL
 * 截断会被拒绝），数字必须有限。 json-c 对重复键取最后一个值。 */
static inline json_object* traa_detail_parse_object(const char* s, size_t len) {
    if (!s || !len || len > 98304)
        return NULL;
    json_tokener* t= json_tokener_new();
    if (!t)
        return NULL;
    /* json-c 0.18 的 STRICT 会误拒合法多字节 UTF-8（如中文错误原因），只在纯
     * ASCII 输入上启用 STRICT；非有限数字、尾随内容和非法 UTF-8
     * 仍由下方校验拒绝。 */
    int flags= JSON_TOKENER_VALIDATE_UTF8;
    int ascii= 1;
    for (size_t i= 0; i < len; i++)
        if ((unsigned char)s[i] >= 0x80) {
            ascii= 0;
            break;
        }
    if (ascii)
        flags|= JSON_TOKENER_STRICT;
    json_tokener_set_flags(t, flags);
    json_object* obj= json_tokener_parse_ex(t, s, (int)len);
    int ok= obj && json_object_is_type(obj, json_type_object) &&
            json_tokener_get_error(t) == json_tokener_success;
    if (ok) {
        for (size_t i= json_tokener_get_parse_end(t); i < len; i++) {
            char ch= s[i];
            if (ch != ' ' && ch != '\t' && ch != '\n' && ch != '\r') {
                ok= 0;
                break;
            }
        }
    }
    if (ok && !traa_detail_finite(obj))
        ok= 0;
    if (!ok) {
        json_object_put(obj);
        obj= NULL;
    }
    json_tokener_free(t);
    return obj;
}

#endif
