# 用 Lua SDK 接入自己的软件

## 先验证服务端

在已启动同版服务的 Linux 服务器上，从项目根目录运行示例。按提示依次输入软件 ID、签名公钥和[测试卡密](QUICK-START.md#创建软件并发卡)。前两项从可信软件窗口的「概览 → 接入信息」复制。

```sh
sh server/examples/first-login.sh
```

看到「登录成功」「退出成功」即可。查看[完整示例](../server/examples/first-login.lua)或[C11 接入方式](../server/sdk/c/README.md)。

## 接入宿主程序

复制 [server/sdk](../server/sdk/) 下的 Lua 文件，保留 `sdk/` 目录名。使用 Linux、Tarantool 3.9、LuaJIT FFI 和 OpenSSL 3。将签名公钥随终端发布，卡密由用户输入。

```lua
local client = require('sdk.traaauth').new(app_id, post_json, {
    public_key = signing_key,
    on_stop = disable_features,
})
client.on('app_version', function(params)
    return {version='1.2.3'}
end)
local ok, reason = client.login(card, device_id)
if not ok then return nil, reason end
```

- `post_json(path, body, timeout)` 按传入的秒数设置超时，向授权地址发送 POST，返回 HTTP 状态码和解码后的 JSON。空请求体编码为 `{}`。参考[示例](../server/examples/first-login.lua)，在函数外创建 HTTP 客户端，开启连接复用，避免每次请求重新建连。
- 登录成功后保留 `client`。后台 fiber 自动接收消息并确认授权。宿主要让出 Tarantool 事件循环，避免阻塞式等待。受保护操作前检查 `client.authorized()`，在 `on_stop(reason)` 中关闭相关功能。正常退出调用 `client.logout()`，`client.unbind()` 成功后需重新登录。
- `client.on` 注册允许[服务端调用的函数](../server/README.md#服务端调用客户端函数)。回调应快速返回带具名字段的表。未注册或回调失败时，服务端收到错误。

## 调用自定义业务

按[积分示例](../server/README.md#示例查询我的积分)登记 `my_points` 后，登录期间调用 `local result, reason = client.call('my_points', {})`。SDK 自动加入会话。业务拒绝返回 `nil, reason`。用 `sh server/examples/first-login.sh --points` 保持在线，按回车重查，输入 `q` 退出。

## 排查登录失败

| 现象 | 检查项 |
| --- | --- |
| 授权无效 | 软件 ID、卡密是否匹配，卡密是否可用。 |
| 无法连接验证服务器 | 核对 SDK 和服务版本、地址、签名公钥及两端时钟。跨机部署见[反向代理示例](../server/deploy/nginx.conf)。 |
| 登录后掉线 | 检查事件循环是否阻塞，代理能否等待 20 秒，网络请求是否使用 SDK 传入的超时。 |
| 请重新登录 | 会话已结束或设备已解绑，重新登录后再调用业务。 |
