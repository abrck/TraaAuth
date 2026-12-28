# 部署 TraaAuth 并接入你的软件

本例为软件的「导出报表」功能接入在线授权。用户凭卡密登录后才能导出。管理员断开会话后，用户需要重新登录才能再次导出。

准备一台 Linux 服务器。桌面管理端通过公网 IPv4 直连，管理无需域名。

[安装服务端](#安装服务端) · [创建软件](#连接并创建软件) · [接入 SDK](#接入你的程序) · [验证授权](#验证授权) · [从源码运行](#从源码启动)

## 安装服务端

从[最新发布版](https://github.com/abrck/TraaAuth/releases/latest)下载 Windows 单文件程序 `TraaAuth.exe` 或 Linux 便携包，以及 `TraaAuth-SDK.zip`，按[发布文件](RELEASE.md#发布文件)核对校验和。

使用 root 或有 sudo 权限的账户登录 Linux 服务器。自动安装通过 systemd 管理服务。没有 systemd 时，按[从源码启动](#从源码启动)部署。

- 公网管理需要 Nginx、curl、Certbot 5.4+ 和自动续期定时器。Certbot 5.4+ 需预先按官方方式安装并配置自动续期；Nginx 和 curl 可由安装器按需通过 APT 补装。提前放行 TCP 80 供证书签发和续期，TCP 18080 建议只允许管理电脑的公网 IP。
- 本机管理端口默认 8080，授权端口默认 8081，可[指定其他端口](../server/README.md#自动安装)。建议为 `/opt` 预留至少 2 GiB。已有 TraaAuth 实例请按[升级流程](../server/README.md#升级前检查数据和客户端)处理。
- 发布版安装需要 Docker Engine 28+，请先安装并启动；缺少 Git 且系统有 APT 时安装器会补装，没有 APT 时请先安装 Git。安装器不会升级或补装 Docker，版本低于 28 会直接退出并给出官方安装指引。
- 构建需要访问 GitHub、Docker Hub、容器内的系统软件源和 Tarantool 软件源。基础镜像固定到 RepoDigest，提供 amd64 和 arm64 版本。

在没有同名 `install.sh` 的目录中下载脚本和校验和，核对后运行：

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
bash install.sh
```

按提示填写服务器公网 IPv4 并输入 `y` 确认。安装器设置开机启动并申请证书。保存显示的管理地址和令牌。

`--ignore-missing` 会跳过发布页上其他未下载的产物；只使用本次发布页的同名文件，详见[核对校验和](RELEASE.md#发布文件)。

使用完整源码时，在仓库根目录运行 `bash server/install.sh`。安装中断时先看[恢复步骤](../server/README.md#安装中断)。

## 连接并创建软件

在管理电脑上直接打开桌面端。可在服务器运行 `sudo traaauth status` 查看已配置的地址。

1. Windows 直接运行 `TraaAuth.exe`。Linux 解压便携包，运行 `TraaAuth/TraaAuth`。桌面程序连接后向服务器获取工作台配置。
2. 在同一窗口填写安装器显示的管理地址（如 `https://192.0.2.10:18080`），按 Enter 加载登录页，再填写管理令牌并点「连接」。进入「管理软件」后，点「新建软件」，填写软件名称，点「新建软件」。
3. 在「管理软件」列表中点行尾箭头（或直接点该行）进入软件。在「卡密管理」点「生成卡密」，保留默认的 1 张和时长，再点对话框中的「生成卡密」并复制测试卡。点标题栏的软件名称可切换软件，点「管理软件」返回。

首次成功登录会激活限时卡，默认还会绑定设备。请为客户另发新卡。

## 接入你的程序

在软件工作区侧栏打开「终端接入」，页面列出签名公钥。测试程序在服务器上运行时，授权地址填写 `http://127.0.0.1:8081`；异机测试先[配置公网授权](../server/README.md#公网授权)，填写授权域名。管理地址不能用于软件授权。

解压 `TraaAuth-SDK.zip`，从 `TraaAuth/` 目录选一套 SDK。使用源码时从仓库根目录开始。

- **C11**　[运行登录示例](../sdk/c/README.md#跑通登录)，再[引入头文件](../sdk/c/README.md#在应用中登录)。「终端接入」生成的 C11 代码块提供示例用的三条 Bash 命令。
- **Lua**　用 Linux 和 Tarantool 3.9 [运行登录示例](LUA-SDK.md#私有试用)，再[接入应用](LUA-SDK.md#接入授权服务)。「终端接入」生成的 Lua 代码块提供应用的初始化代码。

程序预置授权地址、软件 ID 和可信的签名公钥。登录时再传入用户的卡密和设备标识。每台设备保存自己的标识，重启后复用。**管理令牌不得写入程序或分发包。**

登录成功后保留 SDK 客户端，由 SDK 自动续验。每次执行导出前检查当前会话。参见 [C11 导出示例](../sdk/c/README.md#保护导出功能)和 [Lua 导出示例](LUA-SDK.md#保护导出功能)。

| 程序中的位置 | C11 | Lua |
| --- | --- | --- |
| 登录成功 | `traa_login(client, card, device)` 返回 `0` | `client.login(card, device)` 返回 `true` |
| 执行导出前 | `traa_authorized(client)` 为真才执行 | `client.authorized()` 为真才执行 |
| 会话结束 | 用 `cfg.on_stop` 通知应用停用导出 | 在 `on_stop(reason)` 中停用导出 |
| 用户退出 | `traa_logout(client)`，不再使用时 `traa_destroy(client)` | `client.logout()` |

## 验证授权

默认每张卡只有一个并发名额。先退出示例，再用自己的程序验证。C11 示例按回车退出，Lua 示例 12 秒后自动退出。

1. **登录并续验**　用测试卡登录，确认能导出。在软件工作区的「在线会话」页，默认配置下等约 10 秒再点「刷新」。同一行的「最近活动」应晚于「登录时间」。
2. **断开会话**　保持程序运行。在该行点行尾的更多菜单，点「断开会话」并确认。等 SDK 报告会话结束，再尝试导出，程序应提示重新登录。
3. **重新登录**　用原卡和同一设备标识登录，确认可以再次导出。断开会话会释放并发名额，保留设备绑定。

## 公网上线

按[公网授权](../server/README.md#公网授权)配置域名、证书和反向代理。只对用户公开授权接口。把程序的授权地址换成自己的 HTTPS 站点，例如 `https://api.example.com`，无需附加接口路径。Lua 宿主需提供[校验证书和主机名的 TLS 连接](LUA-SDK.md#接入授权服务)。

从外部网络重复[授权验证](#验证授权)。关闭桌面管理端后，服务端仍会处理登录和续验。

## 从源码启动

在同一版本的仓库根目录执行。Linux 服务账户须能运行 `docker info`。在私密 Bash 终端输入至少 24 个不含空白的可见 ASCII 字符作为管理令牌，妥善保存。首次构建需要联网。

```bash
(
  read -rs -p '管理令牌 ' TRAAUTH_TOKEN || exit 1
  printf '\n'
  export TRAAUTH_TOKEN
  sh server/start.sh
)
```

看到「TraaAuth 已就绪」且管理接口已启用后，在开发电脑准备[桌面依赖](DEVELOPING.md#桌面客户端)，从同版源码根目录启动客户端。

```sh
cd client
cargo run --release --locked
```

手动部署需要远程连接时请[配置 HTTPS 代理](../server/README.md#反向代理)。同机运行时，管理地址填 `127.0.0.1:8080`，授权地址填 `http://127.0.0.1:8081`。手动部署的停服和重启见[服务端手册](../server/README.md#手动部署)。
