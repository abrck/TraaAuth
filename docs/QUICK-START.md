# 部署 TraaAuth 并接入你的软件

本例为软件的「导出报表」功能接入在线授权。用户凭卡密登录后才能导出。管理员断开会话后，用户需要重新登录才能再次导出。

准备一台 Linux 服务器。桌面管理端通过公网 IPv4 直连，管理无需域名。

[安装服务端](#安装服务端) · [创建软件](#连接并创建软件) · [接入 SDK](#接入你的程序) · [验证授权](#验证授权) · [从源码运行](#从源码启动)

## 安装服务端

从[最新发布版](https://github.com/abrck/TraaAuth/releases/latest)下载对应平台的桌面端安装包与 `TraaAuth-SDK.zip`，按[发布文件](RELEASE.md#发布文件)核对校验和。

### 方式一：Docker Compose（推荐，内置 WebUI，10 秒启动）

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/docker-compose.yml
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/.env.example
cp .env.example .env   # 按需修改管理端口 TRAAUTH_PORT 与授权端口 TRAAUTH_PUBLIC_PORT
docker compose up -d
```

### 方式二：Linux 交互式一键安装（systemd + `traaauth` CLI）

使用 root 或有 sudo 权限的账户登录 Linux 服务器（需已安装并启动 Docker Engine 24+）：

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
bash install.sh
```

安装向导支持**交互自定义管理端口与授权端口**、选择网络暴露方式（本机/反代、管理域名 HTTPS 或公网 IPv4 HTTPS），并在安装过程中直接初始化首个超级管理员账号与密码（支持回车自动生成 20 位高熵随机密码）。安装完成后可使用 `sudo traaauth info | logs | reset-password | port | update | backup` 运维。

使用完整源码时，可在仓库根目录运行 `bash server/install.sh`（传 `--build` 强制从本地源码构建）。安装中断时先看[恢复步骤](../server/README.md#安装中断)。

## 连接并创建软件

在管理电脑上打开桌面端，或在浏览器打开安装器显示的管理地址（WebUI）。可在服务器运行 `sudo traaauth info` 查看已配置的地址与端口。

1. 浏览器访问管理地址，或启动桌面管理端并填写管理地址。
2. 若在安装脚本中已初始化管理员，直接输入账号密码登录；若使用 Docker 空库首次通过非本机地址初始化，先运行 `docker logs traaauth` 获取一次性 **Setup Token** 完成初始化。
3. 点左上角或菜单「文件 → 新建软件」创建软件。右键侧栏软件项可打开原生「软件设置」弹窗，或启停/删除软件。
4. 在「卡密管理」点「生成卡密」（支持自定义前缀、随机长度、解绑次数与成员上限），生成并复制测试卡。

首次成功登录会激活限时卡，默认还会绑定设备。请为客户另发新卡。

## 接入你的程序

在软件工作区的「软件设置」页查看「SDK 接入凭据」，页面列出软件 ID、Ed25519 签名公钥和接入代码。测试程序在服务器上运行时，授权地址填写 `http://127.0.0.1:8081`；异机测试先[配置公网授权](../server/README.md#公网授权)，填写授权域名。管理地址不能用于软件授权。

解压 `TraaAuth-SDK.zip`，从 `TraaAuth/sdk/c/README.md` 开始。使用源码时从仓库根目录开始。

- **C11**　[运行登录示例](../sdk/c/README.md#快速接入)，再[引入头文件](../sdk/c/README.md#在应用中登录)。「软件设置」中的 C11 代码块提供初始化示例。

程序预置授权地址、软件 ID 和可信的签名公钥。登录时再传入用户的卡密和设备标识。每台设备保存自己的标识，重启后复用。**管理员账号密码和会话令牌不得写入程序或分发包。**

登录成功后保留 SDK 客户端，由 SDK 自动续验。每次执行导出前检查当前会话。参见 [C11 导出示例](../sdk/c/README.md#保护导出功能)。

| 程序中的位置 | C11 |
| --- | --- |
| 登录成功 | `traa_login(client, &(traa_login_opts){...})` 返回 `0` |
| 执行导出前 | `traa_authorized(client)` 为真才执行 |
| 会话结束 | 用 `cfg.on_stop` 通知应用停用导出 |
| 用户退出 | `traa_logout(client)`，不再使用时 `traa_destroy(client)` |

## 验证授权

默认每张卡只有一个并发名额。先退出示例，再用自己的程序验证。C11 示例按回车退出。

1. **登录并续验**　用测试卡登录，确认能导出。在软件工作区的「设备与在线 → 在线会话」页，默认配置下等约 10 秒后点击画布右上角刷新按钮。同一行的「最近活动」应晚于「登录时间」。
2. **断开会话**　保持程序运行。在该行点行尾的更多菜单，点「断开会话」并确认。等 SDK 报告会话结束，再尝试导出，程序应提示重新登录。
3. **重新登录**　用原卡和同一设备标识登录，确认可以再次导出。断开会话会释放并发名额，保留设备绑定。

## 公网上线

按[公网授权](../server/README.md#公网授权)配置域名、证书和反向代理。只对用户公开授权接口。把程序的授权地址换成自己的 HTTPS 站点，例如 `https://api.example.com`，无需附加接口路径。

从外部网络重复[授权验证](#验证授权)。关闭桌面管理端后，服务端仍会处理登录和续验。

## 从源码启动

在同一版本的仓库根目录执行。Linux 服务账户须能运行 `docker info`。首次构建需要联网。可选设置 `TRAAUTH_ADMIN_USER` 和 `TRAAUTH_ADMIN_PASS` 在空库首次启动时自动创建超级管理员；不设置则在首次访问 WebUI 或桌面端时通过页面初始化。

```bash
sh server/start.sh
```

看到「TraaAuth 已就绪」后，在浏览器打开 `http://127.0.0.1:8080`（WebUI），或按下方步骤从同版源码根目录启动桌面端连接。

```sh
cd client
npm install
npm run dev
```

手动部署需要远程连接时请[配置 HTTPS 代理](../server/README.md#反向代理)。同机运行时，管理地址填 `127.0.0.1:8080`，授权地址填 `http://127.0.0.1:8081`。手动部署的停服和重启见[服务端手册](../server/README.md#手动部署)。
