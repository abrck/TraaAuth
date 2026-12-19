# 快速开始

用桌面端通过 SSH 管理服务器上的软件。用户的程序通过 SDK 连接授权服务。

[从源码启动](#从源码启动) · [用离线包启动](#用离线包启动) · [连接已有服务](#连接并创建软件)

## 从源码启动

两端都需要同一版完整源码，包括根目录的 `shared/`。从各自的仓库根目录执行命令。

**Linux 服务器**需要 Docker 和 SSH。使用能执行 `docker info` 的账户，允许 SSH 转发 Unix 套接字。首次构建需要联网。

```sh
sh server/start.sh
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
sh server/start.sh --offline
```

在 Windows 上完整解压 `TraaAuth-Windows-portable.zip`，双击 `TraaAuth/Start-Trial.cmd`。便携版需要 WebView2 Runtime。

## 连接并创建软件

1. 在桌面端的「快速开始」点击 **添加服务器**。填写主机、SSH 端口和启动服务的账户，选择密码或 SSH 密钥，点击 **添加并连接**。
2. 首次连接时，向管理员核对主机指纹。一致后点击 **信任并连接**。
3. 在软件列表中点击 **创建软件**，填写名称并选择 **创建并打开**。已有软件直接点 **转到软件**。

软件会在独立窗口中打开。窗口没打开时，回到软件列表点「重新打开」，无需重复创建。

## 接入你的程序

在「概览」打开「接入信息」，复制软件 ID 和签名公钥，按 [C11 SDK](../server/sdk/c/README.md) 或 [Lua SDK](LUA-SDK.md) 接入。需要发卡时，打开[卡密管理](USER-GUIDE.md#管理卡密和设备)。

授权服务默认只绑定服务器本机 `127.0.0.1:8081`。用户从其他设备连接时，请[配置反向代理](../server/README.md#反向代理)，将对外授权地址交给 SDK。桌面端使用 SSH，无需公开管理端口。

[连接故障排查](USER-GUIDE.md#排障) · [备份与升级](../server/README.md#停止备份与升级)
