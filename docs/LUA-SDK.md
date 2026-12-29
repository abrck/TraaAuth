# 使用 Lua 接入 TraaAuth

[运行登录示例](#私有试用) · [接入应用](#接入授权服务) · [调用与回调](#会话和业务调用) · [排障](#排查登录失败)

Lua SDK 通过 Tarantool 的 fiber 自动续验。运行环境为 Linux、Tarantool 3.9、LuaJIT FFI 和 OpenSSL 3（`libcrypto.so.3`）。准备一款测试软件、一张测试卡和稳定的设备标识。程序无需管理员账号。

## 私有试用

[登录示例](../sdk/lua/login.lua)固定连接 `127.0.0.1:8081`。服务与示例同机，或已转发授权端口时，直接进入下一步。否则，在运行示例的电脑另开终端，换成实际 SSH 地址并保持连接。

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8081:127.0.0.1:8081 user@server.example.com
```

在桌面端进入测试软件的「软件设置」页查看签名公钥与接入代码。在包含 `sdk/` 的源码或 SDK 包根目录打开 Bash，按提示填写软件 ID、公钥、设备标识和测试卡。

```bash
read -r -p '软件 ID ' TRAAUTH_APP_ID
read -r -p '签名公钥 ' TRAAUTH_PUBLIC_KEY
read -r -p '本机测试设备标识 ' TRAAUTH_DEVICE_ID
export TRAAUTH_APP_ID TRAAUTH_PUBLIC_KEY TRAAUTH_DEVICE_ID
(
  read -rs -p '测试卡密 ' card || exit 1
  printf '\n'
  printf '%s\n' "$card" | tarantool sdk/lua/login.lua
)
```

首次成功登录会激活限时卡。示例显示「已登录」，等待 12 秒后自动退出。默认验证间隔为 10 秒。在软件工作区的「在线会话」页确认这次登录的「最近活动」晚于「登录时间」。看到「已退出」后，可用同一张卡和设备标识重登。

## 接入授权服务

将 [sdk/lua/](../sdk/lua/) 下除 `login.lua` 外的模块复制到程序的 `sdk/lua/`，保留目录层级。从程序根目录运行。随程序发布软件 ID、授权地址和可信签名公钥。卡密由用户输入。宿主为每台设备保存一个独有的 1–128 字节标识，重启后沿用。

在软件的「软件设置」页填写授权地址，复制「Lua 接入代码」可取得初始化代码。公网接入时，程序要提供 `connect_tls` 和 `on_stop`。`domain` 只填域名，`public_key` 使用管理端提供的签名公钥。

```lua
local sdk = require("sdk.lua.traaauth")

local function sign_in(card, device)
    local client = sdk.new(app_id, {
        host = domain,
        port = 443,
        connect = assert(connect_tls),
        public_key = public_key,
        on_stop = assert(on_stop),
    })
    local ok, reason = client.login(card, device)
    if not ok then
        return nil, reason
    end
    return client
end
```

**端口 443 不会自动启用 TLS。** 默认连接用 `socket.tcp_connect`。公网接入时，由宿主的 `connect(host, port, timeout)` 建立新连接、完成 TLS 握手并校验证书链和主机名。

返回的套接字需提供 Tarantool 风格的 `:read(n, timeout)`、`:write(bytes, timeout)` 和 `:close()`。超时单位为秒。SDK 负责关闭连接。每次登录需要一条新连接。

SDK 通过 `GET /api/realtime` 将 HTTP/1.1 升级为 `traaauth/3`。登录、续验、业务和推送共用这条连接。保留 `client`，让 Tarantool 事件循环持续运行。上线前从外部网络复查登录、续验、退出和重登。

### 保护导出功能

登录成功后，将 `sign_in` 返回的客户端传给导出函数。`show_login` 和 `export_report` 由你的程序实现。

```lua
local function on_export(client)
    if not client.authorized() then
        return show_login()
    end
    return export_report()
end
```

管理员断开会话或授权到期后，用 `on_stop(reason)` 通知应用停用导出。用户主动调用 `client.logout()` 结束会话也会触发回调。

## 会话和业务调用

| 方法 | 何时调用 |
| --- | --- |
| `client.authorized()` | 每次执行受保护操作前检查本地授权状态 |
| `client.call(action, input)` | 调用软件注册的公开业务。返回 `data, reason, status` |
| `client.on(name, fn)` | 注册或替换同名回调。要接收登录时的版本通知，先注册 `update` |
| `client.unbind()` | 解除绑定，成功后需要重新登录。成功返回 `remaining, nil, 200` |
| `client.logout()` | 主动退出，成功返回 `true, nil, 200`。下次登录同一软件可复用客户端 |

`call`、`unbind`、`logout` 成功返回 `结果, nil, 200`；业务或服务端拒绝返回 `nil, reason, 4xx/5xx`；本地参数校验、连接、超时或会话已停止等本地失败返回 `nil, reason, nil`（畸形 200 响应为 `nil, "验证响应无效", 200`）。`login()` 仍只返回 `ok, reason`。`call` 先校验操作名、保留名、参数表和 16 KiB 上限，再检查授权，因此未登录时非法参数也返回参数错误。`input` 须为具名字段的表（JSON 数组被拒绝），省略时为空对象；会话与连接绑定，禁止传入 `session`。输入上限 16 KiB，结果上限 64 KiB。多个 fiber 可并发调用 `client.call`；会话被其他 fiber 或服务端停止后，挂起和后续 `call` 返回已记录的停止原因。普通业务拒绝不会延长授权或结束有效会话。断线后检查上次写入结果，避免重复提交。

`logout()` 的语义：有会话时正常退出返回 `true`；本地租约已过期返回 `nil, "请重新登录"`（`on_stop` 原因「会话已到期」）。已无会话时，从未登录或上次正常退出/解绑返回 `true`；上次会话异常结束（到期、断线、401、closed、验签失败、回调积压等）返回 `nil, <上次停止原因>`，重复调用仍返回该原因，直到再次调用 `login` 清空。

### 接收调用和通知

```lua
client.on("update", function(params)
    show_update(params.version, params.url)
end)

client.on("refresh_config", function()
    schedule_refresh()
end)

client.on("app_version", function()
    return { version = "1.2.3" }
end)
```

接收版本通知时，在 `client.login` 前注册 `update`。`refresh_config` 用于单向通知。`show_update` 和 `schedule_refresh` 由宿主提供。`app_version` 用于需要回执的调用，返回具名字段组成的表。回调名长 1–64 字节，首字符是英文字母或下划线，其后可带数字。

SDK 在独立 fiber 中顺序执行回调。把耗时工作交给宿主调度，回调结果建议控制在 15 KiB 内，SDK 自动分批回执。版本通知只提供 `version` 和 `url`，由应用决定如何提示。

### 停止原因与终态帧

服务端主动终止会话时先发送 `{ type = "closed", status = 401|403|404, error = "<原因>" }`（与推送同一加密通道、无 `id`），SDK 以该 `error` 停止会话并调用 `on_stop(reason)`；没有该帧而直接断线时使用连接或接收类原因。常见 `reason`：正常退出「已退出」、解绑「设备已解绑」、到期「会话已到期」、服务端 401/closed 为其 `error`（如「请重新登录」）、连接失败「无法连接验证服务器」/「发送超时」/「连接已断开」、接收异常「接收消息失败」、响应或验签非法「验证响应无效」、登录 HTTP 升级失败「协议升级失败」、回调积压「回调积压」。`client.login` 区分：验签、信封或响应格式错误为「验证响应无效」，HTTP 升级失败为「协议升级失败」，连接/IO/超时为「无法连接验证服务器」。

`verify.challenge` 必须是 1–64 位十六进制字符串，否则以「验证响应无效」停止会话。批次回调的 `params` 必须是 JSON 对象（解码出的数组被拒绝并按协议错误停止）；回调结果须为具名字段的表，被强制编码为数组的表按该调用错误「回调结果无效或过大」回执。

## 排查登录失败

| 现象 | 检查 |
| --- | --- |
| 授权无效、已到期、冻结或封禁 | 软件 ID、卡密状态和实际到期时间 |
| 绑定设备数已达上限 | 设备标识是否改变。必要时按软件策略解绑旧设备 |
| 并发会话数已达上限 | 上一次会话是否已退出 |
| 无法连接或响应校验失败 | 授权域名或 8081 转发、TLS、签名公钥、两端时钟、SDK 版本 |
| 登录后掉线 | 事件循环有无阻塞，[代理](../server/deploy/nginx.conf)是否转发 Upgrade，空闲超时是否足够 |
| 请重新登录 | 先停用受保护功能，连接恢复且登录成功后再启用 |

## 开发验证

在完整源码根目录按[独立测试](../server/README.md#独立测试)准备临时镜像，运行 `bash server/tests/live.sh sdk-call sdk-timing`。

前者覆盖调用、回调和错误处理，后者报告不同登录方式的耗时和新建连接数。独立 SDK 包可直接运行上面的登录示例。
