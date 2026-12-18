# TraaAuth 开发指南

首次启动见[快速开始](QUICK-START.md)。这里介绍如何找到对应源码、判断何时需要重建，以及如何验证修改。

## 从哪里开始

| 修改内容 | 主要入口 | 保存后的生效方式 |
| --- | --- | --- |
| 共享工作台 | shared/editor/、shared/workbench/、shared/theme.ts | 改动默认实现后，重新运行对应端的构建命令。单个软件的定制保存在自己的 frontend/shared/。 |
| 共享加载器 | shared/loader/ | 编译、模块解析和依赖注册随宿主构建。 |
| 桌面工作台 | client/src/ | 在客户端资源管理器里保存已引用的界面源码，回到原窗口查看变化。修改 host/、Rust 或安装包资源映射时才需重新构建。 |
| Tauri 原生能力 | client/src-tauri/src/ 与 client/src-tauri/ | Rust/Tauri 修改需重新构建客户端。 |
| 客户端 Lua | client/lua/ | 保存后由宿主加载，下一次调用核对结果。加载失败时保留上次可用版本。 |
| 服务端工作台和新软件模板 | server/ui/src/、server/templates/ | 工作台源码由服务器项目维护；模板修改只影响之后创建的软件。 |
| 某款软件的界面和业务 | 软件项目内 frontend/、backend/、config/ | 保存界面后在原软件窗口确认，保存 Lua 后以同实例 SDK 请求确认。 |
| 服务端核心 | server/init.lua、server/apps.lua、server/core/ | 核心不热更新，需隔离测试、备份、重建和重新部署。 |
| C11、Lua SDK 与示例 | server/sdk/、server/examples/ | 在隔离服务和虚构软件、卡密上运行。 |

软件项目按服务器与软件 ID 隔离，独立保存源码、配置、资源和数据。软件模板更新不会覆盖已有软件。

## 工作台加载与刷新

两端沿用各自的 npm 依赖。构建、桌面开发和服务端 watch 启动时，`shared/loader/prepare.mjs` 将共享实现放到本端的两个目录。改动根目录 `shared/` 后，重启对应开发命令或重新构建。

- `host/shared/` 提供转换、依赖解析、模块实例化和打包配置。桌面 `client/host/` 读取本地文件，服务端 `server/ui/host/` 校验软件作用域并加载远程资源。两端各自决定模块执行方式和可用的宿主接口。
- `src/shared/` 包含编辑器、标签页、资源树、菜单和主题。Tauri 随 `src/` 打包，服务端把它放进新软件的 `frontend/shared/`。上面两个生成目录由构建刷新，跨项目修改请编辑根目录 `shared/`。软件里保存的源码只对当前软件动态生效。
- 打开软件时，`server/apps.lua` 的 `apps.handle` 先确认当前软件。`server/core/workspace.lua` 校验资源归属并返回工作区快照。软件窗口加载自己的 `frontend/App.svelte`。
- 刷新时先比较快照版本。版本相同只返回版本号。软件窗口可接收增量更新，全局工作区在版本变化后读取界面源码。

## 桌面客户端

项目使用 Node.js 22.x（最低 22.12）、npm、Rust 1.92+ 和 Tauri 2 原生开发环境。Windows 开发电脑需要 WebView2 Runtime 和 MSVC C++ 构建工具。

在 `client/` 目录首次执行 `npm ci` 安装依赖。下面的命令依次检查前端、构建前端并启动桌面开发窗口。

```sh
npm run check
npm run build
npm run tauri dev
```

在同一目录运行 `npm run tauri build` 可构建 Windows NSIS 安装包。

[发行说明](RELEASE.md)列出了已验证的平台及安装限制。产品标识为 io.github.abrck.traaauth，Windows bundle 目标为 NSIS。便携包还需带上 src/、lua/、config/、resources/、help.html 和 AGPL LICENSE，不能只复制可执行文件。

## 服务端工作台

server/ui/ 使用 Svelte、TypeScript、Vite、CodeMirror 与 VSCode Elements。在该目录执行以下命令。build 已包含 svelte-check。

```sh
npm ci
npm run build
```

在 `server/ui/src/Remote.svelte.ts` 中，`manageActions` 读取可用操作，`call` 调用 Lua，`actionPages` 按游标逐页读取。概览逐页累加统计，卡密、会话、设备与操作记录通过 `collect` 收集明细。`licenses.ts` 负责卡密目录和展示规则。软件创建时会把这些模块复制到自己的 `frontend/` 目录。

沿用客户端的组件和布局。通过调用关系核对页面实际使用的管理操作与 server/apps.lua。授权规则保留在 Lua，不要在 TypeScript 重复实现。界面模板保存与服务端核心重新构建是不同的生效路径。

## Lua 业务和 SDK

公开登录、长轮询、授权确认、回执、退出和自定义业务路由由 `server/templates/` 定义，服务端执行环境在 `server/core/`。终端使用 [C11 SDK](../server/sdk/c/README.md) 或 [Lua SDK](LUA-SDK.md)。需要在保持登录时验证动态修改，可以使用[积分查询示例](../server/README.md#示例查询我的积分)。

验证业务改动时使用虚构测试软件和隔离数据。让原服务进程与 SDK 登录保持运行，保存 Lua 后重发相同请求并比较服务端读回。「试运行 main.lua」可以输入测试参数，只执行 run 测试入口。修改核心或持久数据格式时按服务端备份及升级流程重新构建。

## 测试边界

从调用方选择项目内已有测试，不重复无关整套测试。服务端隔离命令见[独立测试](../server/README.md#独立测试)。每个测试使用独立目录、容器名、端口、套接字与虚构凭据。

- 管理请求通过 SSH 私有套接字或已配置的隔离测试令牌，不能写入真实密码、令牌、私钥或卡密。
- 管理与公开授权接口保持分离。
- 软件级 Lua 只影响当前软件。服务端核心和数据库操作须遵照现有权限范围。
- 源码归档回滚与数据库业务恢复是不同流程。
- 新账号类型、数据库写权限和授权策略按项目决定处理，不能从界面侧自行推断。

[参与开发](../CONTRIBUTING.md) · [返回首页](../README.md)
