#ifndef TRAAAUTH_H
#define TRAAAUTH_H

#ifdef TRAAAUTH_IMPLEMENTATION
#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#elif defined(__APPLE__)
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE
#endif
#else
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif
#if defined(__linux__) && !defined(_DEFAULT_SOURCE)
#define _DEFAULT_SOURCE
#endif
#if (defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__) ||    \
     defined(__DragonFly__)) &&                                                \
    !defined(_BSD_SOURCE)
#define _BSD_SOURCE
#endif
#endif
#endif

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef TRAAAUTH_STATIC
#define TRAA_API static inline
#else
#define TRAA_API extern
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef struct traa_client traa_client;

enum {
    TRAA_OK= 0,
    TRAA_INVALID= -1,
    TRAA_NETWORK= -2,
    TRAA_VERIFY= -3,
    TRAA_SESSION= -4,
    TRAA_SYSTEM= -5
};

typedef void (*traa_stop_fn)(void* user, int reason);
typedef const char* (*traa_handler_fn)(const char* params, void* user);
typedef int (*traa_attest_fn)(const char* nonce, const char* tag,
                              char* proof_out, size_t proof_cap, void* user);
typedef int (*traa_attest_range_fn)(const char* nonce, const char* tag,
                                    size_t offset, size_t length,
                                    char* proof_out, size_t proof_cap,
                                    void* user);

typedef struct {
    const char* url;
    const char* app_id;
    const char* public_key;
    int timeout_ms;
    traa_stop_fn on_stop;
    void* user;
    traa_attest_fn on_attest;
    traa_attest_range_fn on_attest_range;
} traa_config;

typedef struct {
    char device_id[65];
    char machine_guid[65];
    char board[65];
    char cpu[65];
    char disk[65];
    char tpm[65];
    int vm;
    int debugger;
    int hooked;
} traa_device_profile;

typedef struct {
    const char* card;
    const char* username;
    const char* password;
    const char* auth_token;
    const char* license_id;
    const char* device;
    const char* host_id;
    const traa_device_profile* profile;
} traa_login_opts;

typedef struct {
    const char* username;
    const char* password;
    const char* device;
} traa_auth_opts;

TRAA_API traa_client* traa_create(const traa_config* cfg, int* err_out);
TRAA_API void traa_destroy(traa_client* c);
TRAA_API bool traa_authorized(const traa_client* c);
TRAA_API const char* traa_last_error(const traa_client* c);
TRAA_API const char* traa_strerror(int code);
TRAA_API void traa_free(void* ptr);

TRAA_API int traa_login(traa_client* c, const traa_login_opts* opts);
TRAA_API int traa_authenticate(traa_client* c, const traa_auth_opts* opts,
                               char** json_out);
TRAA_API int traa_logout(traa_client* c);
TRAA_API int traa_unbind(traa_client* c, unsigned* remaining);
TRAA_API int traa_call(traa_client* c, const char* action, const char* json,
                       char** json_out);
TRAA_API int traa_preauth_call(traa_client* c, const char* action,
                               const char* json, char** json_out);
TRAA_API int traa_get_vars(traa_client* c, const char* key, char** json_out);
TRAA_API int traa_on(traa_client* c, const char* method, traa_handler_fn fn,
                     void* user);

TRAA_API int traa_collect_device_profile(traa_device_profile* out,
                                         const char* host_id);
TRAA_API void traa_cleanse(void* ptr, size_t len);
TRAA_API int traa_unmask_key(const unsigned char* share_a,
                             const unsigned char* share_b, size_t len,
                             char* out, size_t out_cap);
TRAA_API int traa_hash_region(const void* addr, size_t len, char out[65]);
TRAA_API int traa_hmac_sha256_hex(const void* key, size_t key_len,
                                  const void* msg, size_t msg_len,
                                  char out[65]);

TRAA_API int traa_json_str(const char* json, const char* path, char* out,
                           size_t out_cap);
TRAA_API int traa_json_int(const char* json, const char* path, int64_t* out);
TRAA_API int traa_json_bool(const char* json, const char* path, bool* out);

#ifdef __cplusplus
}
#endif

#endif

#ifdef TRAAAUTH_IMPLEMENTATION
#ifndef TRAAAUTH_IMPLEMENTATION_INCLUDED
#define TRAAAUTH_IMPLEMENTATION_INCLUDED

/* clang-format off */
#include "traaauth/platform.h"
#include "traaauth/vendor/mjson.h"
#include "traaauth/vendor/monocypher.h"
#include "traaauth/crypto.h"
#include "traaauth/net.h"
#include "traaauth/fingerprint.h"
#include "traaauth/client.h"
/* clang-format on */

#endif
#endif
