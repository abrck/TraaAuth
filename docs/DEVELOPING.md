# 开发指南

TraaAuth 的桌面端和服务端工作台共用编辑器与组件。修改前先确定作用范围，尤其要区分新软件模板和已经创建的软件项目。

## 源码目录

| 要改什么 | 源码入口 | 何时生效 |
| --- | --- | --- |
| 桌面主窗口 | [client/src/](../client/src/) | 在本地工作台保存已引用的模块后更新 |
| 本地 Lua 命令 | [client/lua/](../client/lua/) | 保存后下一次调用 |
| 桌面宿主与原生能力 | [client/host/](../client/host/)、[client/src-tauri/](../client/src-tauri/) | 重新构建客户端 |
| 共享编辑器、工作台和加载器 | [shared/](../shared/) | 重新构建使用它的两端 |
| 新软件的界面和业务 | [server/ui/src/](../server/ui/src/)、[server/templates/](../server/templates/) | 创建软件时复制，独立的 `server/ui/template/` 优先 |
| 已有软件的界面和业务 | `server/resources/<软件 ID>/` 下的 `frontend/`、`backend/` 和 `config/` | 保存后查看原窗口或重发请求 |
| 服务端核心 | [init.lua](../server/init.lua)、[apps.lua](../server/apps.lua)、[core/](../server/core/) | [重建并部署](../server/README.md#停止备份与升级) |
| 终端接入 | [C11 SDK](../server/sdk/c/README.md)、[Lua SDK](LUA-SDK.md) | 更新接入程序 |

授权规则写在业务 Lua 中。软件的 `backend/main.lua` 注册管理和公开操作，`frontend/App.svelte` 加载工作台。新建文件后，由对应入口引用才能参与运行。

## 桌面客户端

准备 Node.js 22.12+、npm、Rust 1.92+ 和 Tauri 2 开发环境。Windows 还需要 WebView2 Runtime、MSVC C++ 构建工具和 CMake（TLS 依赖 aws-lc 构建时需要）。

在 `client/` 下首次运行 `npm ci`，然后按需选择命令。

| 命令 | 用途 |
| --- | --- |
| `npm run tauri dev` | 启动桌面开发窗口 |
| `npm run check` | 检查 Svelte 和 TypeScript |
| `npm run build` | 检查并构建前端 |
| `npm run tauri build` | 构建原生客户端，Windows 目标为 NSIS 安装包 |

## 移动端

在已配置原生 SDK 的开发机上进入 `client/`。首次构建 Android 运行 `npm run tauri android init`，然后执行 `npm run tauri android build`。在 macOS 上构建 iOS 时，将两条命令中的 `android` 换为 `ios`。两端都会在构建前运行 `npm run build:mobile`。

## 服务端工作台

正常部署由 Docker 构建界面。单独开发时，在 `server/ui/` 执行 `npm ci`，然后运行 `npm run build` 或 `npm run watch`。构建已包含类型检查。

两端都通过 [prepare.mjs](../shared/loader/prepare.mjs) 生成 `host/shared/` 和 `src/shared/`。改共享实现请编辑根目录的 `shared/`，然后重新启动开发命令。已有软件使用自己的 `frontend/shared/` 副本。

[独立测试](../server/README.md#独立测试) · [提交改动](../CONTRIBUTING.md#提交改动)
