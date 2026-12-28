#ifndef TRAAAUTH_JSON_H
#define TRAAAUTH_JSON_H

#include <json-c/json.h>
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

static inline json_object* traa_detail_parse_object(const char* s, size_t len) {
    if (!s || !len || len > 98304)
        return NULL;
    json_tokener* t= json_tokener_new();
    if (!t)
        return NULL;
    json_tokener_set_flags(t, JSON_TOKENER_STRICT | JSON_TOKENER_VALIDATE_UTF8);
    json_object* obj= json_tokener_parse_ex(t, s, (int)len);
    if (!json_object_is_type(obj, json_type_object) ||
        json_tokener_get_error(t) != json_tokener_success) {
        json_object_put(obj);
        obj= NULL;
    }
    json_tokener_free(t);
    return obj;
}

#endif
