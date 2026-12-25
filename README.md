<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="client/native/assets/traaauth-dark.svg">
    <img src="client/native/assets/traaauth.svg" width="64" alt="">
  </picture><br>
  TraaAuth
</h1>

<p align="center"><strong>开源、自托管的在线软件授权服务端</strong></p>

<p align="center">
  <a href="docs/QUICK-START.md"><strong>快速开始</strong></a> ·
  <a href="server/README.md">部署与运维</a> ·
  <a href="server/sdk/c/README.md">C11 SDK</a> ·
  <a href="docs/LUA-SDK.md">Lua SDK</a> ·
  <a href="https://github.com/abrck/TraaAuth/releases">下载</a>
</p>

## 核心功能

将 TraaAuth 部署到自己的 Linux 服务器，即可为多款软件提供在线授权。用户在你的程序中输入卡密，服务端校验卡密和设备，建立会话并持续验证授权。

- **卡密授权**　支持限时卡、永久卡、批量续期、冻结和封禁。限时卡从首次成功登录开始计时。
- **设备与并发限制**　分别设置设备上限和会话上限。例如，一张卡可绑定两台电脑，同一时间只允许一台在线。
- **实时会话**　查看在线设备，断开指定会话，向程序发送通知或调用已注册的函数并查询回执。
- **按软件定制**　每款软件都有独立的数据和可编辑的工作台。用 Lua 修改登录规则，下次登录即生效，其他软件不受影响。

## 快速安装

自动安装适用于全新的 **Ubuntu Server 24.04 x86_64**。以 root 或有 sudo 权限的账户登录服务器，在空目录中执行以下命令安装最新发布版。

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh && bash install.sh
```

使用完整源码时，改在仓库根目录执行 `bash server/install.sh`。按提示确认安装，看到「服务已就绪」后保存管理令牌。

## 接入你的软件

1. 用[桌面管理端](docs/QUICK-START.md#连接并创建软件)连接服务器，创建软件并生成测试卡。
2. 用授权地址、软件 ID 和签名公钥[接入 C11 或 Lua SDK](docs/QUICK-START.md#接入你的程序)，在执行受保护的操作前检查授权状态。
3. [验证登录、续验和断开会话](docs/QUICK-START.md#验证授权)，再配置 [HTTPS 授权域名](server/README.md#公网授权)。

管理令牌只留在管理端。关闭桌面管理端后，服务器仍可独立提供授权。

[桌面手册](docs/NATIVE.md) · [自定义业务](server/API.md#自定义业务) · [开发指南](docs/DEVELOPING.md) · [参与贡献](CONTRIBUTING.md) · [更新日志](CHANGELOG.md) · [AGPL-3.0](LICENSE)
