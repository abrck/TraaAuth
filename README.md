<p align="center">
  <img src="client/assets/traaauth.svg" width="96" alt="TraaAuth Logo">
</p>

<h1 align="center">TraaAuth</h1>

<p align="center"><strong>开源、自托管的在线软件授权服务端</strong></p>

<p align="center">
  <a href="docs/QUICK-START.md"><strong>快速开始</strong></a> ·
  <a href="server/README.md">部署与运维</a> ·
  <a href="sdk/c/README.md">C11 SDK</a> ·
  <a href="docs/LUA-SDK.md">Lua SDK</a> ·
  <a href="https://github.com/abrck/TraaAuth/releases">下载</a>
</p>

## 核心功能

将 TraaAuth 部署到自己的 Linux 服务器，即可为多款软件提供在线授权。用户在你的程序中输入卡密，服务端校验卡密和设备，建立会话并持续验证授权。

- **卡密授权**　支持限时卡、永久卡、批量续期、冻结和封禁。限时卡从首次成功登录开始计时。
- **设备与并发限制**　分别设置设备上限和会话上限。例如，一张卡可绑定两台电脑，同一时间只允许一台在线。
- **实时会话**　查看在线设备，断开指定会话，向程序发送通知或调用已注册的函数并查询回执。
- **按软件定制**　每款软件都有独立的项目与数据。`ui/pages/*.tsx` 页面、Lua 业务规则与配置均可在工作区直接编辑，保存即动态生效，无需重新打包。

管理端采用 Electron + React 19 + TypeScript + Tailwind CSS v4 + `shadcn/ui` + CodeMirror 6，同一套源码同时构建桌面端与服务端托管的同源 WebUI。服务端使用 PBKDF2-HMAC-SHA256 管理员账号与会话（成员支持软件白名单与 5 项细粒度能力权限），桌面端通过 `safeStorage` 按服务器与账户加密保存密码。

## 快速安装

在运行 systemd 的 Linux 服务器上，以 root 或有 sudo 权限的账户安装。已有源码时，在仓库根目录执行 `bash server/install.sh`。

安装最新发布版时，在没有同名 `install.sh` 的目录中下载脚本和校验和，核对后运行：

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
bash install.sh
```

按提示填写服务器公网 IPv4，保存安装器显示的 HTTPS 管理地址。安装前请准备 Docker Engine 28+；公网管理还需预先安装 Certbot 5.4+ 和续期定时器。桌面端默认直连，无需 SSH 转发。详见[安装条件](docs/QUICK-START.md#安装服务端)。没有 systemd 时可[用 Docker 手动部署](server/README.md#手动部署)。

## 接入你的软件

1. 在浏览器打开管理地址，或启动[桌面管理端](docs/QUICK-START.md#连接并创建软件)添加服务器；空库首次访问时初始化首个超级管理员账号。
2. 创建软件并生成测试卡。每款软件在「软件设置」页提供软件 ID、Ed25519 签名公钥与接入代码。
3. 用授权地址、软件 ID 和签名公钥[接入 C11 或 Lua SDK](docs/QUICK-START.md#接入你的程序)，在执行受保护的操作前检查授权状态。
4. [验证登录、续验和断开会话](docs/QUICK-START.md#验证授权)，再配置 [HTTPS 授权域名](server/README.md#公网授权)。

桌面端支持多服务器、多账户管理，登录后按工作台大窗自动进入，手动退出后回到账户选择页；关闭桌面管理端后，服务器仍可独立提供授权。

[自定义业务](server/API.md#自定义业务) · [全项目架构](docs/ARCHITECTURE.md) · [开发指南](docs/DEVELOPING.md) · [参与贡献](CONTRIBUTING.md) · [更新日志](CHANGELOG.md) · [AGPL-3.0](LICENSE)
