# TraaAuth C11 SDK

Zero-dependency `stb`-style single-header C11 SDK for the `traaauth/3` real-time licensing protocol.

- `#include "traaauth.h"` expands only ~150 lines of clean public declarations (`<stdbool.h>`, `<stddef.h>`, `<stdint.h>`).
- Define `#define TRAAAUTH_IMPLEMENTATION` before `#include "traaauth.h"` in **exactly one** `.c` file to compile the full static implementation—no DLL/SO distribution required.
- Vendored primitives ([`include/traaauth/vendor/`](include/traaauth/vendor/)): **Monocypher 4.0.2** (X25519, Ed25519, ChaCha20-Poly1305, SHA-512, wipe) and **mjson 1.2.7** (zero-alloc JSONPath).
- Internal modules: [`platform.h`](include/traaauth/platform.h), [`crypto.h`](include/traaauth/crypto.h), [`json.h`](include/traaauth/json.h), [`net.h`](include/traaauth/net.h), [`fingerprint.h`](include/traaauth/fingerprint.h), [`client.h`](include/traaauth/client.h).

## Protocol & Platform Support

Connects directly over **HTTP/1.1 Upgrade (`http://host:port` → `traaauth/3`)** without external TLS libraries. End-to-end security is provided by Ed25519 public-key pinning, RFC 9180 HPKE login sealing, and bidirectional ChaCha20-Poly1305 AEAD framing.

| Platform | External Deps | System Libs | Hardware Fingerprint |
| --- | --- | --- | --- |
| **Windows** (MSVC / MinGW, x86/x64/ARM64) | None | `ws2_32`, `advapi32`, `bcrypt` (auto-linked on MSVC) | SMBIOS UUID/board + MachineGuid + volume + TPM AIK |
| **Linux** (GCC / Clang, glibc / musl) | None | `-lpthread` (libc-only on glibc 2.34+) | `machine-id` + DMI board/UUID + disk serial |
| **macOS** (Apple Silicon / Intel) | None | None | `gethostuuid` (IOPlatformUUID) + CPU |
| **Android** (NDK API 21+) | None | None | CPU + caller-supplied `.host_id` (`ANDROID_ID` / Widevine ID) |
| **iOS / BSD** | None | None | `kern.hostuuid` (BSD) or caller-supplied `.host_id` (iOS IDFV) |

## Quick Start

Copy [`include/`](include/) or link via CMake (`add_subdirectory(sdk/c)` + `target_link_libraries(my_app PRIVATE traaauth)`):

```sh
# Linux
cc -std=c11 -I include main.c -lpthread -o my_app
# macOS
clang -std=c11 -I include main.c -o my_app
# Windows (MSVC)
cl /std:c11 /I include main.c
# Windows (MinGW-w64)
gcc -std=c11 -I include main.c -lws2_32 -ladvapi32 -lbcrypt -o my_app.exe
```

### Login & Feature Gating

```c
#define TRAAAUTH_IMPLEMENTATION
#include "traaauth.h"
#include <stdio.h>

int main(void) {
    int err = 0;
    traa_client* client = traa_create(&(traa_config){
        .url        = "http://127.0.0.1:8081",
        .app_id     = "00000000-0000-0000-0000-000000000000",
        .public_key = "BASE64_ED25519_PUBLIC_KEY",
        .timeout_ms = 5000,
    }, &err);
    if (!client) {
        fprintf(stderr, "create failed: %s\n", traa_strerror(err));
        return 1;
    }

    int rc = traa_login(client, &(traa_login_opts){
        .card = "YOUR-LICENSE-KEY",
        /* Or account login: .username = "alice", .password = "pass" */
        /* Or mobile host ID: .host_id = android_id */
    });
    if (rc != TRAA_OK) {
        fprintf(stderr, "login failed (%d): %s\n", rc, traa_last_error(client));
        traa_destroy(client);
        return 1;
    }

    /* O(1) lock-free lease check (background thread renews heartbeats automatically) */
    if (traa_authorized(client)) {
        char* res = NULL;
        if (traa_get_vars(client, "download_url", &res) == TRAA_OK) {
            char val[256] = {0};
            if (traa_json_str(res, "$.value", val, sizeof(val)) > 0)
                printf("download_url=%s\n", val);
            traa_free(res);
        }
    }

    traa_logout(client);
    traa_destroy(client);
    return 0;
}
```

Set `cfg.on_stop` and `cfg.user` to react when a session expires or is disconnected by the server (never call `traa_destroy` inside `on_stop`). See [`examples/login.c`](examples/login.c), [`examples/account.c`](examples/account.c), and [`examples/shield.c`](examples/shield.c).

## API Summary

| Function | Description |
| --- | --- |
| `traa_create(&cfg, &err)` / `traa_destroy(c)` | Create/destroy client (override `TRAA_MALLOC`/`REALLOC`/`FREE` if needed) |
| `traa_login(c, &opts)` | Unified login (key / account / `auth_token`); device priority: `profile` > `device` > auto fingerprint |
| `traa_authorized(c)` | O(1) lock-free atomic lease check (no network I/O) |
| `traa_authenticate(c, &opts, &out)` | Account AuthN returning `auth_token` + user licenses |
| `traa_call(c, action, json, &out)` | Thread-safe authenticated RPC; free `out` with `traa_free` |
| `traa_preauth_call(c, action, json, &out)` | One-shot encrypted pre-auth call (`register`, `claim_license`, `renew_license`, `unbind`, `vars`) |
| `traa_get_vars(c, key, &out)` | Read app env vars (`key = NULL` fetches all readable vars) |
| `traa_logout(c)` / `traa_unbind(c, &left)` | End session (releases seat) or unbind current device |
| `traa_collect_device_profile` / `traa_cleanse` / `traa_hash_region` | Hardware fingerprint collection, secure memory wipe, SHA-256 memory hashing |
| `traa_json_str` / `traa_json_int` / `traa_json_bool` | Read-only JSONPath helpers (e.g. `"$.value"`, `"$.auth_token"`) |

## Security Practices

- Do not rely solely on a single `if (traa_authorized())` branch—keep sensitive parameters in `auth`-scoped app vars (`traa_get_vars`) or execute sensitive business logic in `backend/*.lua` via `traa_call`, then wipe secrets with `traa_cleanse`.
- `traa_login` automatically hashes hardware anchor factors locally with SHA-256 (raw serials never leave the device).
- Pair release binaries with a dedicated binary protector (VMProtect / Themida / OLLVM) if binary patching is in your threat model.

## Error Codes

`0` (`TRAA_OK`) succeeds; negative values are local/protocol errors; `400–599` are signed server status codes (inspect `traa_last_error(c)`). Unfinished writes are never auto-replayed after disconnect.

| Code | Meaning |
| --- | --- |
| `-1` (`TRAA_INVALID`) | Invalid `url` (must start with `http://`), `app_id`, `public_key`, or arguments |
| `-2` (`TRAA_NETWORK`) | Socket/DNS/timeout error |
| `-3` (`TRAA_VERIFY`) | Ed25519 signature mismatch, clock skew, or broken HTTP/1.1 Upgrade proxy |
| `-4` (`TRAA_SESSION`) / `401` | Session expired or revoked; re-login required |
| `-5` (`TRAA_SYSTEM`) | Memory, CSPRNG, or thread creation failure |

## Build & Tests

```sh
cmake -S sdk/c -B build/traaauth -DCMAKE_C_STANDARD=11 -DCMAKE_C_EXTENSIONS=OFF
cmake --build build/traaauth
ctest --test-dir build/traaauth --output-on-failure
```

## Live Server Integration

Run against an isolated temporary server container (never touches production data):

```bash
TRAAUTH_TEST_C_DIR="$PWD/build/traaauth" bash server/tests/live.sh sdk-c
```
