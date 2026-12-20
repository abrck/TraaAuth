<h1 align="center">
  <img src="server/ui/public/icon-192.png" width="64" alt=""><br>
  TraaAuth
</h1>

<p align="center">自托管的软件授权系统，用 Lua 定制每款软件的授权规则。</p>

<p align="center">
  <a href="docs/QUICK-START.md">快速开始</a> ·
  <a href="docs/USER-GUIDE.md">使用指南</a> ·
  <a href="server/README.md">服务端部署</a> ·
  <a href="server/sdk/c/README.md">C11 SDK</a> ·
  <a href="docs/LUA-SDK.md">Lua SDK</a>
</p>

![TraaAuth 软件概览，显示卡密激活情况、在线会话和近七天趋势](docs/overview.png)

在[软件工作台](docs/USER-GUIDE.md#软件工作台)里批量发卡、续期，查看在线会话和绑定设备。每款软件都有独立的界面、Lua 模块和资源目录。保存界面后，当前窗口随即更新。保存授权规则后，下一次请求就会使用新规则。

## 从源码启动

两端使用同一版源码，以下命令均从仓库根目录执行。

**Linux 服务器**需要 Docker。

```sh
TRAAUTH_TOKEN=换成至少24字符的管理令牌 sh server/start.sh
```

**桌面端**需要 [Node.js、Rust 和 Tauri 2 开发环境](docs/DEVELOPING.md#桌面客户端)。

```sh
cd client
npm ci
npm run tauri dev
```

服务就绪后，在桌面端点击「添加服务器」，填写管理地址和管理令牌，[连接并创建软件](docs/QUICK-START.md#连接并创建软件)。

[开发指南](docs/DEVELOPING.md) · [参与贡献](CONTRIBUTING.md) · [AGPL-3.0](LICENSE)
