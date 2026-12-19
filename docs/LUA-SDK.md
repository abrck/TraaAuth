# Lua SDK

Lua SDK 适用于 Linux 上的 Tarantool 3.9，依赖 LuaJIT FFI 和 OpenSSL 3。将 [server/sdk/](../server/sdk/) 下的 Lua 文件放进程序的 `sdk/` 目录。

## 接入授权服务

在软件窗口「概览 → 接入信息」取得软件 ID 和签名公钥。将公钥随程序发布。卡密由用户输入，设备标识由程序提供，重启后应保持一致。

在宿主程序中提供授权地址 `url`（末尾不带 `/`）、软件 ID、公钥、卡密和设备标识。`disable_features(reason)` 由宿主实现，用于在授权结束时停用受保护功能。

```lua
local http = require('http.client').new()
local json = require('json')
local sdk = require('sdk.traaauth')

local function connect(url, app_id, public_key, on_stop)
    local function post(path, body, timeout)
        local payload = next(body) and json.encode(body) or '{}'
        local response = http:post(url .. path, payload, {
            headers = {['Content-Type'] = 'application/json'},
            timeout = timeout, follow_location = false,
            keepalive_idle = 30, keepalive_interval = 10,
        })
        return response.status, json.decode(response.body)
    end
    return sdk.new(app_id, post, {public_key = public_key, on_stop = on_stop})
end

local client = connect(url, app_id, public_key, disable_features)
local ok, reason = client.login(card, device_id)
if not ok then return nil, reason end
```

保留 `client`。SDK 在后台 fiber 中接收消息并确认授权，宿主需要让出 Tarantool 事件循环。使用自己的 HTTP 客户端时，按 SDK 传入的秒数设置超时，返回状态码和解码后的 JSON。

## 会话和业务调用

| 调用 | 用途 |
| --- | --- |
| `client.authorized()` | 执行受保护操作前检查授权。授权结束时 SDK 调用 `on_stop(reason)`。 |
| `client.call(action, input)` | 调用软件在 `public` 中注册的业务，SDK 自动附加当前会话。失败时返回 `nil, reason`。 |
| `client.on(name, fn)` | 注册[服务端可以调用的函数](../server/README.md#服务端调用客户端函数)。回调应尽快返回带具名字段的表。 |
| `client.unbind()` | 解除设备绑定。成功后需要重新登录。 |
| `client.logout()` | 正常退出。下次连接同一软件时可复用客户端。 |

自定义调用的 `input` 使用具名字段，省略时默认为空表。不要传入 `session`。含会话的输入上限为 16 KiB，结果上限为 64 KiB。业务拒绝不会延长授权或结束有效会话，收到 401 或连接失败时需重新登录。

## 排查登录失败

| 现象 | 检查项 |
| --- | --- |
| 授权无效 | 软件 ID 和卡密是否匹配，卡密是否可用。 |
| 无法连接验证服务器 | 检查授权地址、签名公钥、两端时钟和 SDK 版本。跨机部署参考 [Nginx 配置](../server/deploy/nginx.conf)。 |
| 登录后掉线 | 检查事件循环是否阻塞，代理的读取超时是否大于 20 秒。 |
| 请重新登录 | 会话过期、服务重启或设备解绑后需重新登录。 |
