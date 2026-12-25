# 部署 TraaAuth 并接入你的软件

本例为软件的「导出报表」功能接入在线授权。用户凭卡密登录后才能导出。管理员断开会话后，用户需要重新登录才能再次导出。

准备一台 Linux 服务器。桌面管理端和测试程序在同一台电脑上运行，通过 SSH 连接服务器，试用时无需域名。

[安装服务端](#安装服务端) · [创建软件](#连接并创建软件) · [接入 SDK](#接入你的程序) · [验证授权](#验证授权) · [从源码运行](#从源码启动)

## 安装服务端

从[最新发布版](https://github.com/abrck/TraaAuth/releases/latest)下载 Windows 或 Linux 桌面便携包和 `TraaAuth-SDK.zip`，按[发布文件](RELEASE.md#发布文件)核对校验和。

使用 root 或有 sudo 权限的账户登录 Linux 服务器。自动安装通过 systemd 管理服务。没有 systemd 时，按[从源码启动](#从源码启动)部署。

- 默认使用管理端口 8080 和授权端口 8081，可[指定其他端口](../server/README.md#自动安装)。建议为 `/opt` 预留至少 2 GiB。已有 TraaAuth 实例请按[升级流程](../server/README.md#升级前检查数据和客户端)处理。
- 发布版安装需要 Git 和 Docker Engine 28+。安装器可通过 APT 补装缺少的包。没有 APT 时，请先安装这两项并启动 Docker。
- 构建需要访问 GitHub、Docker Hub、容器内的系统软件源和 Tarantool 软件源。基础镜像提供 amd64 和 arm64 版本。

在没有同名 `install.sh` 的目录中运行以下命令。

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh && bash install.sh
```

核对安装提示后输入 `y`。安装器构建服务端镜像并设置开机启动。看到「服务已就绪」后，将管理令牌存入密码管理器。

如需先校验安装脚本，请从同一发布页下载 `install.sh` 和 `SHA256SUMS`，[核对校验和](RELEASE.md#发布文件)后再用 Bash 运行脚本。

使用完整源码时，在仓库根目录运行 `bash server/install.sh`。安装中断时先看[恢复步骤](../server/README.md#安装中断)。

## 连接并创建软件

在管理电脑上打开 Bash。若已按安装器提示转发管理端口，先按 Ctrl+C 结束旧转发。将 `user@server.example.com` 换成你的 SSH 地址。若改过服务器端口，请替换两条 `-L` 末尾的管理端口 `8080` 和授权端口 `8081`。核对主机指纹后保持终端打开。

```bash
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:18080:127.0.0.1:8080 \
  -L 127.0.0.1:8081:127.0.0.1:8081 \
  user@server.example.com
```

1. 将桌面便携包解压到可写目录，保留 `workspace/`。在 `TraaAuth/` 中运行 Windows 的 `TraaAuth.exe` 或 Linux 的 `TraaAuth`。
2. 点「新建软件」，管理地址填 `127.0.0.1:18080`，输入管理令牌并按 Enter。填写软件名称，点「创建软件」。
3. 在列表中点「转到软件」。在新窗口的「卡密管理」点「生成卡密」，保留默认的 1 张、24 小时，点「生成」并复制测试卡。

首次成功登录会激活限时卡，默认还会绑定设备。请为客户另发新卡。

## 接入你的程序

打开这款软件的「概览」，点「查看签名公钥」。在「终端接入」里填写授权地址 `http://127.0.0.1:8081`。这个地址只适用于同机或已转发授权端口的程序。

解压 `TraaAuth-SDK.zip`，从 `TraaAuth/` 目录选一套 SDK。使用源码时从仓库根目录开始。

- **C11**　[运行登录示例](../server/sdk/c/README.md#跑通登录)，再[引入头文件](../server/sdk/c/README.md#在应用中登录)。「复制 C11 参数」生成示例用的三条 Bash 命令。
- **Lua**　用 Linux 和 Tarantool 3.9 [运行登录示例](LUA-SDK.md#私有试用)，再[接入应用](LUA-SDK.md#接入授权服务)。「复制 Lua 参数」生成应用的初始化代码。

程序预置授权地址、软件 ID 和可信的签名公钥。登录时再传入用户的卡密和设备标识。每台设备保存自己的标识，重启后复用。**管理令牌不得写入程序或分发包。**

登录成功后保留 SDK 客户端，由 SDK 自动续验。每次执行导出前检查当前会话。参见 [C11 导出示例](../server/sdk/c/README.md#保护导出功能)和 [Lua 导出示例](LUA-SDK.md#保护导出功能)。

| 程序中的位置 | C11 | Lua |
| --- | --- | --- |
| 登录成功 | `traa_login(client, card, device)` 返回 `0` | `client.login(card, device)` 返回 `true` |
| 执行导出前 | `traa_authorized(client)` 为真才执行 | `client.authorized()` 为真才执行 |
| 会话结束 | 用 `cfg.on_stop` 通知应用停用导出 | 在 `on_stop(reason)` 中停用导出 |
| 用户退出 | `traa_logout(client)`，不再使用时 `traa_destroy(client)` | `client.logout()` |

## 验证授权

默认每张卡只有一个并发名额。先退出示例，再用自己的程序验证。C11 示例按回车退出，Lua 示例 12 秒后自动退出。

1. **登录并续验**　用测试卡登录，确认能导出。在管理端打开「会话」，默认配置下等约 10 秒再点「刷新」。同一行的「最近活动」应晚于「登录时间」。
2. **断开会话**　保持程序运行。在该行点「选择会话」，再点「断开会话」并确认。等 SDK 报告会话结束，再尝试导出，程序应提示重新登录。
3. **重新登录**　用原卡和同一设备标识登录，确认可以再次导出。断开会话会释放并发名额，保留设备绑定。

## 公网上线

按[公网授权](../server/README.md#公网授权)配置域名、证书和反向代理。只对用户公开授权接口。把程序的授权地址换成自己的 HTTPS 站点，例如 `https://api.example.com`，无需附加接口路径。Lua 宿主需提供[校验证书和主机名的 TLS 连接](LUA-SDK.md#接入授权服务)。

从外部网络重复[授权验证](#验证授权)。上线后可关闭桌面管理端和 SSH 转发，服务端仍会处理登录和续验。下次管理软件时可用[桌面包的连接脚本](NATIVE.md#连接服务器)。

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
cd client/native
cargo run --release --locked
```

两台机器分开时按[连接步骤](#连接并创建软件)转发端口。同机运行时跳过 SSH，管理地址填 `127.0.0.1:8080`，授权地址填 `http://127.0.0.1:8081`。手动部署的停服和重启见[服务端手册](../server/README.md#手动部署)。
