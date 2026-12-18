# TraaAuth C11 SDK

复制整个 [include/](include/) 目录，保留里面的 [traaauth/](include/traaauth/) 子目录。在应用源码中写 `#include <traaauth.h>`，SDK 随应用一起编译。

[登录](examples/login.c) · [长循环](examples/loop.c) · [服务端回调](examples/callback.c)

需要 libcurl 7.85+、OpenSSL 3.2+（含 HPKE）、json-c 和系统线程。Linux 下可直接编译自己的程序。

```sh
cc -std=c11 -pthread -Iinclude main.c -lcurl -lcrypto -ljson-c -o my_app
```

使用仓库中的 CMake 配置时，`traaauth` 只传递头文件路径、编译选项和依赖，不生成 SDK 库文件。

```cmake
add_subdirectory(server/sdk/c)
target_link_libraries(my_app PRIVATE traaauth)
```

## 跑通登录

1. 设置环境变量 `TRAAUTH_URL`（授权地址）、`TRAAUTH_APP_ID`（软件 ID）和 `TRAAUTH_PUBLIC_KEY`（可信签名公钥）。生产环境使用 HTTPS。
2. 在项目根目录用 CMake 3.18+ 构建示例并运行。json-c 需提供 CMake 配置。

```sh
cmake -S server/sdk/c -B build/traaauth
cmake --build build/traaauth
./build/traaauth/first-login
```

3. 在私密终端输入一行测试卡密。看到 `Online` 后按回车退出。实际接入请将示例中的 `first-login` 换成稳定的设备标识。

## 在应用中登录

```c
#include <stdio.h>
#include <traaauth.h>

int run(const char *url, const char *app_id, const char *public_key,
        const char *card, const char *device) {
    traa_config cfg = TRAA_CONFIG_INIT(url, app_id, public_key);
    traa_client *client = NULL;
    int rc = traa_create(&cfg, &client);
    if (!rc) rc = traa_login(client, card, device);
    if (rc) {
        fprintf(stderr, "%d %s\n", rc, client ? traa_last_error(client) : traa_strerror(rc));
    } else if (traa_authorized(client)) {
        /* 在这里执行受保护的操作。 */
    } else {
        rc = TRAA_SESSION;
    }
    traa_destroy(client);
    return rc;
}
```

- **长循环**　SDK 在后台自动确认授权。每次执行受保护操作前调用 `traa_authorized(client)`，只查本地状态。需要主动通知时设置 `cfg.on_stop`。
- **回调**　登录前用 `TRAA_ON(client, app_version, user)` 注册同名函数。名称不同用 `traa_on`。[服务端发起调用](../../README.md#服务端调用客户端函数)后，在接收线程的回调中用 `traa_reply` 答复一次，结果为不超过 15 KiB 的 JSON 对象。
- **错误**　`0` 表示成功，负值表示本地错误，正值是已验证的业务状态码。`traa_last_error` 可区分同为 `403` 的冻结与封禁。下次前台操作会更新提示，后台续期和本地检查不影响它。
- **释放**　同一客户端的前台操作串行执行。回调内不要重入或销毁客户端。`traa_call` 成功后用 `traa_free` 释放结果。`traa_unbind` 成功后需重新登录。`traa_destroy` 自动退出并释放客户端。
