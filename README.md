# TraaAuth

开源软件授权系统。发放卡密、管理设备，在每款软件的独立工作台里修改界面和 Lua 规则，保存后无需重新打包。

**[快速开始](docs/QUICK-START.md)** · [已有离线包](docs/QUICK-START.md#用离线包启动) · [C11 SDK](server/sdk/c/README.md) · [Lua SDK](docs/LUA-SDK.md) · [反馈与贡献](CONTRIBUTING.md)

## 从源码启动

暂无公开安装包。两端使用同一份完整源码，以下命令均从项目根目录执行。

**Linux 服务器** · SSH 账户需有 Docker 权限。

```sh
sh server/start.sh
```

**桌面端** · 服务就绪后，在[开发电脑](docs/DEVELOPING.md#桌面客户端)上运行。

```sh
cd client
npm ci
npm run tauri dev
```

## 验证第一张卡密

1. 在「快速开始」添加服务器，核对 SSH 指纹后连接。
2. [创建软件并发卡](docs/QUICK-START.md#创建软件并发卡)，从「概览 → 接入信息」取得软件 ID 和签名公钥，复制测试卡密。
3. 回到 Linux 服务器，运行示例并按提示输入这三项。

```sh
sh server/examples/first-login.sh
```

看到 **登录成功 → 退出成功**，就完成了第一次授权验证。

![示例软件的工作台，左侧是独立资源目录，右侧正在编辑 Lua 业务入口](docs/workspace.png)

[动手改工作台](docs/USER-GUIDE.md#修改软件界面) · [部署与排障](server/README.md) · [开发指南](docs/DEVELOPING.md) · [发行说明](docs/RELEASE.md) · [AGPL-3.0](LICENSE)
