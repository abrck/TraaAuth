# 使用 C11 接入 TraaAuth

[登录示例](examples/login.c) · [账号登录示例](examples/account.c) · [接入应用](#在应用中登录) · [保护导出功能](#保护导出功能) · [安全防破解实践](#安全防破解实践) · [受保护变量示例](examples/shield.c) · [查错误码](#登录失败)

C11 SDK 采用行业标准的 **`stb` / `sokol` 风格纯头文件多模块组合**设计，零第三方依赖：
- 默认 `#include "traaauth.h"` 只展开约 150 行纯公开声明与不透明句柄（仅依赖 `<stdbool.h>/<stddef.h>/<stdint.h>`，零系统头污染、任意 include 顺序均可编译）。
- 在工程中**唯一一个 `.c` 文件**里定义 `#define TRAAAUTH_IMPLEMENTATION` 后再 `#include "traaauth.h"`，即可在单翻译单元内以 `static` 链接展开完整实现，无需分发共享库（DLL / SO）。

底层直接复用经社区广泛审计的单头文件开源库（内联于 [`include/traaauth/vendor/`](include/traaauth/vendor/)）：
- **[Monocypher 4.0.2](https://monocypher.org/)**（`BSD-2-Clause OR CC0-1.0`，已裁剪掉未使用的 Argon2i/BLAKE2b/Elligator）：提供 X25519、Ed25519、RFC 8439 ChaCha20-Poly1305 AEAD、SHA-512 与内存擦除。
- **[Cesanta mjson 1.2.7](https://github.com/cesanta/mjson)**（`MIT`）：零堆分配 JSONPath 解析与 `%Q` 格式化输出。

内部按内聚职责拆分为 6 个实现模块：[`platform.h`](include/traaauth/platform.h)、[`crypto.h`](include/traaauth/crypto.h)、[`json.h`](include/traaauth/json.h)、[`net.h`](include/traaauth/net.h)、[`fingerprint.h`](include/traaauth/fingerprint.h) 与 [`client.h`](include/traaauth/client.h)。

## 协议与跨平台支持

SDK 通过纯 **HTTP/1.1 Upgrade（`http://host:port` → `traaauth/3`）**直连授权端口，不依赖 TLS 证书库；端到端安全性由协议层本身保障（**Ed25519 固定公钥验签 + RFC 9180 HPKE 密封登录 + 双向 ChaCha20-Poly1305 AEAD 帧加密**）。

| 平台 | 第三方依赖 | 所需系统库 | 设备指纹策略 |
| --- | --- | --- | --- |
| **Windows**（MSVC / MinGW，x86/x64/ARM64） | **无** | `ws2_32`、`advapi32`、`bcrypt`（MSVC 自动链接） | SMBIOS UUID/主板序列号 + MachineGuid + 系统卷 + TPM AIK |
| **Linux**（GCC / Clang，glibc / musl，x64/ARM64） | **无** | `-lpthread`（glibc 2.34+ 仅 `libc`） | `machine-id` + DMI 主板/UUID + 磁盘序列号 |
| **macOS**（Intel / Apple Silicon） | **无** | **无**（仅系统 libc） | `gethostuuid`（IOPlatformUUID）+ CPU |
| **Android**（NDK API 21+，`arm64-v8a`/`armeabi-v7a`/`x86_64`） | **无** | **无**（Bionic 自带线程与 Socket） | CPU 硬件属性；通过 `.host_id` 传入 `ANDROID_ID` / Widevine ID |
| **iOS / BSD** | **无** | **无** | BSD 读 `kern.hostuuid`；iOS 通过 `.host_id` 传入 IDFV |

## 快速接入

复制整个 [`include/`](include/) 目录（含 `traaauth.h` 与 `traaauth/` 子目录），或在 CMake 工程中直接链接：

```cmake
add_subdirectory(sdk/c)
target_link_libraries(my_app PRIVATE traaauth)
```

直接命令行编译（零外部依赖）：

```sh
# Linux (GCC / Clang)
cc -std=c11 -I include main.c -lpthread -o my_app

# macOS (AppleClang)
clang -std=c11 -I include main.c -o my_app

# Windows (MSVC，所需系统库由头文件自动链接)
cl /std:c11 /I include main.c

# Windows (MinGW-w64)
gcc -std=c11 -I include main.c -lws2_32 -ladvapi32 -lbcrypt -o my_app.exe

# Android NDK (API 21+, arm64-v8a)
$NDK/toolchains/llvm/prebuilt/*/bin/aarch64-linux-android21-clang \
  -std=c11 -I include -shared -fPIC main.c -o libmy_app.so
```

## 在应用中登录

在唯一一个入口 `.c` 定义 `TRAAAUTH_IMPLEMENTATION`，其他 `.c` 文件直接 `#include "traaauth.h"`：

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
        .timeout_ms = 5000, /* 可选，默认 5000ms */
    }, &err);
    if (!client) {
        fprintf(stderr, "create failed: %s\n", traa_strerror(err));
        return 1;
    }

    /* 卡密登录：自动采集当前平台硬件锚点指纹（本地 SHA-256 哈希） */
    int rc = traa_login(client, &(traa_login_opts){
        .card = "YOUR-LICENSE-KEY",
    });
    if (rc != TRAA_OK) {
        fprintf(stderr, "login failed (%d): %s\n", rc, traa_last_error(client));
        traa_destroy(client);
        return 1;
    }

    /* 账号密码登录：同一个函数 */
    /* traa_login(client, &(traa_login_opts){ .username = "alice", .password = "pass" }); */

    /* Android 注入宿主唯一 ID（ANDROID_ID / Widevine ID）：同一个函数 */
    /* traa_login(client, &(traa_login_opts){ .card = "KEY", .host_id = android_id }); */

    /* 读取云变量并直接用内置 JSON 助手取值（免装第三方 JSON 库） */
    char* res = NULL;
    if (traa_get_vars(client, "download_url", &res) == TRAA_OK) {
        char val[256] = {0};
        if (traa_json_str(res, "$.value", val, sizeof(val)) > 0)
            printf("download_url=%s\n", val);
        traa_free(res);
    }

    traa_logout(client);
    traa_destroy(client);
    return 0;
}
```

### 保护导出功能

```c
#include "traaauth.h"

void on_export(traa_client* client) {
    if (!traa_authorized(client)) {
        show_login();
        return;
    }
    export_report();
}
```

`traa_authorized(client)` 只读取本地原子租约状态（O(1) 无锁），不会发起网络请求。如需在会话被服务端踢下线或过期时更新界面，在 `traa_config` 中设置 `.on_stop` 与 `.user`；回调内不得调用 `traa_destroy`。

## API 速查

| 接口 | 说明 |
| --- | --- |
| `traa_create(&cfg, &err)` / `traa_destroy(c)` | 创建/销毁不透明客户端句柄；可选 `TRAA_MALLOC`/`TRAA_REALLOC`/`TRAA_FREE` 覆盖内存分配器 |
| `traa_login(c, &opts)` | 统一登录入口（卡密 / 账号密码 / AuthN 令牌）；设备标识优先级：`profile` > `device` > 自动指纹（可选融合 `host_id`） |
| `traa_authenticate(c, &opts, &out)` | 账号认证换取 `auth_token` 与名下卡密列表（AuthN 与 AuthZ 解耦）；详见 [examples/account.c](examples/account.c) |
| `traa_call(c, action, json, &out)` | 多线程并发调用已登录业务接口；返回 JSON 堆字符串由 `traa_free(out)` 释放 |
| `traa_preauth_call(c, action, json, &out)` | 登录前一次性加密调用（`register`/`claim_license`/`renew_license`/`unbind`/`vars` 等） |
| `traa_get_vars(c, key, &out)` | 读取软件环境变量（`key=NULL` 返回全部可读变量；未登录仅 `public`，已登录 `public+auth`） |
| `traa_logout(c)` / `traa_unbind(c, &left)` | 主动退出（释放会话名额）或解绑当前设备 |
| `traa_json_str` / `traa_json_int` / `traa_json_bool` | 基于内置 `mjson` 的轻量只读 JSONPath 取值助手（如 `"$.auth_token"`、`"$.value"`） |

## 安全防破解实践

详见示例 [examples/shield.c](examples/shield.c)：
- **核心参数与逻辑服务端化**：不要仅依赖单点 `if (traa_authorized())` 布尔判断；将关键参数放在 `auth` 作用域云变量（`traa_get_vars`）或将核心业务算法写在软件 `backend/*.lua` 中，通过加密信道 `traa_call` 按活跃会话拉取与执行，敏感数据用后调用 `traa_cleanse` 擦除内存。
- **抗漂移硬件指纹**：`traa_login` 默认自动调用 `traa_collect_device_profile(&profile, host_id)` 采集高区分度硬件锚点（全部本地 SHA-256 哈希，不上传原始硬件号），配合服务端 `baseline` 不可变基线与单 IP 防爆破冷却防止换机白嫖与暴力枚举。
- **二进制防篡改边界**：防反编译、防 3 字节 Patch 跳转与防替换公钥属于二进制保护范畴，建议在发布构建阶段配合 VMProtect / Themida / OLLVM 等专业保护器使用。

## 登录失败

返回 `0`（`TRAA_OK`）表示成功，负数是本地/协议错误，400–599 是服务端已验签业务状态码。断线后不自动重放未完成写操作。

| 返回值 | 含义与排查方向 |
| --- | --- |
| `-1` (`TRAA_INVALID`) | 检查 `url`（必须 `http://host:port`）、`app_id`、公钥或入参 |
| `-2` (`TRAA_NETWORK`) | 核对网络连通性、端口转发、防火墙与 `timeout_ms` |
| `-3` (`TRAA_VERIFY`) | 核对 Ed25519 公钥、时钟与 HTTP/1.1 Upgrade 转发 |
| `-4` (`TRAA_SESSION`) / `401` | 会话已失效，停止受保护功能并重新登录 |
| `-5` (`TRAA_SYSTEM`) | 内存、CSPRNG 或线程创建等系统资源失败 |
| `403` / `409` | 读取 `traa_last_error(client)` 查看服务端返回的具体原因 |

## 构建与验证

```sh
cmake -S sdk/c -B build/traaauth -DCMAKE_C_STANDARD=11 -DCMAKE_C_EXTENSIONS=OFF
cmake --build build/traaauth
ctest --test-dir build/traaauth --output-on-failure
```

真实服务端联调（临时空库，不触碰生产数据）：

```bash
TRAAUTH_TEST_C_DIR="$PWD/build/traaauth" bash server/tests/live.sh sdk-c
```
