# 使用 C11 接入 TraaAuth

[登录示例](examples/login.c) · [接入应用](#在应用中登录) · [保护导出功能](#保护导出功能) · [接收回调](examples/callback.c) · [查错误码](#登录失败)

C11 SDK 随你的程序编译，负责登录和自动续验。服务端按软件的授权规则决定是否允许登录。

需要 C11 编译器、libcurl 7.85+、OpenSSL 3.2+（含 HPKE）、json-c 和系统线程。构建示例还需 CMake 3.18+ 及 json-c 的 CMake 配置。

## 跑通登录

### 1. 构建示例

在源码或 SDK 包的根目录执行。当前目录应包含 `sdk/`。

```sh
cmake -S sdk/c -B build/traaauth
cmake --build build/traaauth --target first-login
```

下面的程序路径适用于 Linux 单配置构建。把可执行文件移到另一台机器时，先确认目标机具备匹配的动态库。

### 2. 设置授权地址

私有试用填写 `http://127.0.0.1:8081`。若服务在云端且尚未转发授权端口，在运行示例的电脑另开终端，换成实际 SSH 地址并保持连接。

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8081:127.0.0.1:8081 user@server.example.com
```

在测试软件的「软件设置」页可看到「签名公钥」与「SDK 接入凭据」。填写授权地址，复制 C11 接入代码。核对并在运行示例的 Bash 中执行。

| 环境变量 | 值 |
| --- | --- |
| `TRAAUTH_URL` | 私有试用地址或 `https://api.example.com` 形式的授权站点，不附加路径 |
| `TRAAUTH_APP_ID` | 当前软件 ID |
| `TRAAUTH_PUBLIC_KEY` | 可信管理端提供的签名公钥 |

### 3. 用测试卡登录

```bash
read -r -p '本机测试设备标识 ' TRAAUTH_DEVICE_ID
export TRAAUTH_DEVICE_ID
./build/traaauth/first-login
```

示例会回显卡密，请在私密终端输入一张测试卡。首次登录会激活限时卡。设备标识为 1–128 字节，由宿主按设备保存并在重启后复用。管理员账号密码不得写进应用。

1. 看到 `Online` 后，等一次验证间隔（默认 10 秒），在软件工作区的「在线会话」页确认「最近活动」晚于「登录时间」。
2. 直接按回车退出。看到 `Logged out.` 后用原卡和原设备再次登录。退出会释放会话名额，保留设备绑定。
3. 上线前改用实际 HTTPS 授权地址，从外部网络再走一遍。保留证书、主机名和签名公钥校验。

输入业务名会调用当前软件在 `public` 中注册的无参操作。普通登录无需输入业务名。`whoami` 和 `echo` 只在联调测试中提供。

## 在应用中登录

复制整个 [include/](include/) 目录，保留 [traaauth/](include/traaauth/) 子目录。如果工程包含完整 SDK，可在定义 `my_app` 目标后链接 CMake 接口目标。

```cmake
add_subdirectory(sdk/c)
target_link_libraries(my_app PRIVATE traaauth)
```

在 Linux 上直接编译时，假设 `main.c` 与 `include/` 同级。严格 C11 模式下显式启用 POSIX 2008 声明，供线程计时接口使用。

```sh
cc -std=c11 -D_POSIX_C_SOURCE=200809L -pthread -I include main.c \
  -lcurl -lcrypto -ljson-c -o my_app
```

用户提交卡密时调用 `sign_in`。失败返回 `NULL`，成功后保留客户端直到退出。`url`、`app_id` 和 `public_key` 是软件的接入参数，`card` 和 `device` 来自本次登录。

```c
#include <stdio.h>
#include <traaauth.h>

traa_client *sign_in(const char *url, const char *app_id, const char *public_key,
                     const char *card, const char *device) {
    traa_config cfg = TRAA_CONFIG_INIT(url, app_id, public_key);
    traa_client *client = NULL;
    int rc = traa_create(&cfg, &client);
    if (rc) {
        fprintf(stderr, "%s\n", traa_strerror(rc));
        return NULL;
    }

    rc = traa_login(client, card, device);
    if (rc) {
        fprintf(stderr, "%d %s\n", rc, traa_last_error(client));
        traa_destroy(client);
        return NULL;
    }
    return client;
}
```

### 保护导出功能

把检查放在执行导出的入口。`show_login` 和 `export_report` 由你的程序实现。

```c
#include <traaauth.h>

void show_login(void);
void export_report(void);

void on_export(traa_client *client) {
    if (!traa_authorized(client)) {
        show_login();
        return;
    }
    export_report();
}
```

`traa_authorized` 只读取本地会话状态。两次导出之间会话可能失效，每次导出都要检查。连续处理任务的完整示例见 [loop.c](examples/loop.c)。

如需在会话结束时更新界面，在 `traa_create` 前设置 `cfg.on_stop` 和 `cfg.user`。回调签名为 `void on_stop(void *user, int reason)`，可能在前台或接收线程触发。请把界面更新交给主线程，回调内不要销毁客户端。正常退出也可能触发回调。

用户退出后若还要登录，调用 `traa_logout(client)`。不再使用客户端时调用 `traa_destroy(client)`，它会退出并释放资源。

### 会话和内存

SDK 通过 `GET /api/realtime` 将 HTTP/1.1 升级为 `traaauth/3`。自动续验、业务请求和服务端推送共用这条连接。

| 对象或操作 | 约定 |
| --- | --- |
| `traa_call(client, action, json, &result)` | 可多线程并发。输入为最多 16 KiB 的 JSON 对象，无参数传 `NULL`。会话绑定在连接上，不传 `session` |
| `result` | 成功时归调用方。使用后调用 `traa_free(result)` |
| `traa_last_error(client)` | 在失败的同一线程、下次前台操作前读取。创建失败用 `traa_strerror(rc)` |
| 登录、解绑、退出、销毁 | 先等其他前台操作结束。`traa_unbind` 成功后重新登录 |

## 接收调用和通知

```c
#include <traaauth.h>

static const char *version(const char *params, void *user) {
    (void)params;
    return (const char *)user;
}

static char info[] = "{\"version\":\"1.2.3\"}";

int register_callbacks(traa_client *client) {
    return traa_on(client, "app_version", version, info);
}
```

创建客户端后调用 `register_callbacks(client)` 并检查返回值。函数名长 1–64 字节，以英文字母或下划线开头，其后可带数字。登录前后都能注册，同名注册替换旧处理器。

- `params` 只在回调期间有效。`user` 由宿主管理。已开始的回调仍使用旧值，最简单的做法是保留到客户端销毁。
- 需要回执的调用须返回以零结尾、最多 15 KiB 的 JSON 对象字符串。SDK 立即解析，不释放字符串。可返回常量或宿主持有的缓冲区。禁止返回局部数组地址。
- 单向通知忽略返回值，可返回 `NULL`。要接收版本通知，在登录前注册 `update`。参数含 `version` 和 `url`，应用自行决定如何提示。
- 接收线程按序执行回调。请把耗时工作交给宿主调度。回调内避免等待同一连接的请求、登录、解绑、退出或销毁。

`traa_detail_` 前缀仅供 SDK 内部使用。

## 登录失败

返回 `0` 表示成功，负数是本地错误，正数是服务端状态码。断线后先核对上次写入结果，避免重复提交。

| 返回值 | 下一步 |
| --- | --- |
| `-1` | 检查授权地址、软件 ID、公钥和设备标识在当前进程中是否可见 |
| `-2` | 核对授权转发、域名、TLS 证书链和防火墙 |
| `-3` | 核对公钥、时钟、协议版本和代理的 HTTP/1.1 Upgrade 转发 |
| `403` | 按错误详情核对卡密状态、软件是否启用、设备名额和实际到期时间 |
| `409` | 登录时并发名额已满，退出旧会话后再试 |
| `401`、`-4` | 停止受保护操作，重新登录成功后再恢复 |
| `-5` | 内存、加解密或线程创建等系统资源失败，稍后重试 |

## 开发验证

在 Linux 上从含 `sdk/` 的根目录构建。独立 SDK 包也能运行本地生命周期测试。

```sh
cmake -S sdk/c -B build/traaauth -DCMAKE_C_STANDARD=11 -DCMAKE_C_EXTENSIONS=OFF \
  -DCMAKE_C_FLAGS=-D_POSIX_C_SOURCE=200809L
cmake --build build/traaauth
(cd build/traaauth && ctest --output-on-failure)
```

完整源码另可通过[临时服务](../../server/README.md#独立测试)检查网络、线程并发、错误分离和回调。测试镜像需要能运行 `first-login` 和 `sdk-parallel`。下列目录以只读方式挂载到容器的 `/client`。

```bash
TRAAUTH_TEST_C_DIR="$PWD/build/traaauth" bash server/tests/live.sh sdk-c
```
