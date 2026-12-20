# 快速开始

用桌面端通过 HTTPS 管理服务器上的软件。用户的程序通过 SDK 连接授权服务。

[从源码启动](#从源码启动) · [用离线包启动](#用离线包启动) · [连接已有服务](#连接并创建软件)

## 从源码启动

两端都需要同一版完整源码，包括根目录的 `shared/`。从各自的仓库根目录执行命令。

**Linux 服务器**需要 Docker。使用能执行 `docker info` 的账户。首次构建需要联网。管理令牌 `TRAAUTH_TOKEN` 至少 24 个字符且不含空白。

```sh
TRAAUTH_TOKEN=换成你的管理令牌 sh server/start.sh
```

看到「TraaAuth 已就绪」即可关闭这个终端。若启动失败，请查看[服务端日志](../server/README.md#日志和诊断)。

**开发电脑**需安装[桌面开发依赖](DEVELOPING.md#桌面客户端)。运行以下命令，保持开发进程运行。

```sh
cd client
npm ci
npm run tauri dev
```

## 用离线包启动

已有[同版离线包](RELEASE.md)时，先核对校验和，再将服务端包放到 Linux 服务器的空目录中，进入该目录执行。

```sh
tar -xzf TraaAuth-server.tar.gz
cd TraaAuth
TRAAUTH_TOKEN=换成你的管理令牌 sh server/start.sh --offline
```

在 Windows 上完整解压 `TraaAuth-Windows-portable.zip`，双击 `TraaAuth/Start-Trial.cmd`。便携版需要 WebView2 Runtime。

## 连接并创建软件

1. 在桌面端的「快速开始」点击 **添加服务器**。填写管理地址、端口和管理令牌，点击 **添加并连接**。远程连接使用 HTTPS 代理端口（默认 443），需先按[服务端手册](../server/README.md#反向代理)配置；本机连接使用回环地址（默认端口 8080）。
2. 在软件列表中点击 **创建软件**，填写名称并选择 **创建并打开**。已有软件直接点 **转到软件**。

软件会在独立窗口中打开。窗口没打开时，回到软件列表点「重新打开」，无需重复创建。

## 接入你的程序

在「概览」打开「接入信息」，复制软件 ID 和签名公钥，按 [C11 SDK](../server/sdk/c/README.md) 或 [Lua SDK](LUA-SDK.md) 接入。需要发卡时，打开[卡密管理](USER-GUIDE.md#管理卡密和设备)。

授权服务默认只绑定服务器本机 `127.0.0.1:8081`。用户从其他设备连接时，请[配置反向代理](../server/README.md#反向代理)，将对外授权地址交给 SDK。桌面端远程管理使用同一代理的 HTTPS 管理站点。

[连接故障排查](USER-GUIDE.md#排障) · [备份与升级](../server/README.md#停止备份与升级)
