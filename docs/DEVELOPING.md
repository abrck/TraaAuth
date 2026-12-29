# 开发指南

从仓库根目录运行命令。找不到根目录时执行 `git rev-parse --show-toplevel`。先看[工程规范](../AGENTS.md)，再按改动选择源码和验证范围。

[全项目架构](ARCHITECTURE.md) · [桌面与 WebUI](#桌面与-webui) · [验证范围](#按改动选择验证) · [提交改动](../CONTRIBUTING.md) · [发布](RELEASE.md)

## 源码目录

| 要改什么 | 从哪里开始 | 如何看到变化 |
| --- | --- | --- |
| 桌面宿主与安全桥 | [main/index.ts](../client/src/main/index.ts)、[preload/index.ts](../client/src/preload/index.ts) | 重新运行 `npm run dev` 或 `npm run build` |
| 桌面/WebUI 界面与状态 | [App.tsx](../client/src/renderer/src/App.tsx)、[WorkspaceShell.tsx](../client/src/renderer/src/components/layout/WorkspaceShell.tsx)、[useAppStore.ts](../client/src/renderer/src/store/useAppStore.ts) | `npm run dev` 热更新即时生效；WebUI 需重新构建 WebUI |
| 协议客户端与页面沙箱 | [api.ts](../client/src/renderer/src/lib/api.ts)、[softwarePages.ts](../client/src/renderer/src/lib/softwarePages.ts)、[SoftwarePageView.tsx](../client/src/renderer/src/pages/software/SoftwarePageView.tsx)、[sandbox/runtime.tsx](../client/src/sandbox/runtime.tsx) | `npm run build:sandbox` 后运行 `npm test` 并连接测试服务核对 |
| 服务器品牌配置 | [Login.json](../server/workbench/ui/Login.json) | 保存后立即生效于 `GET /api/login` |
| 新软件模板 | [templates/ui/pages/](../server/templates/ui/pages/)、[templates/ui/](../server/templates/ui/)、[templates/backend/](../server/templates/backend/)、[templates/config/](../server/templates/config/) | 新建软件检查实际复制来源 |
| 已有软件 | `server/resources/<软件 ID>/` 下的 `ui/pages/`、`ui/components/`、`ui/lib/`、`backend/`、`config/` | 在工作区资源管理器保存后在原实例热生效 |
| 服务端核心 | [init.lua](../server/src/init.lua)、[auth.lua](../server/src/core/auth.lua)、[http.lua](../server/src/core/http.lua)、[management.lua](../server/src/core/management.lua)、[apps.lua](../server/src/apps.lua)、[runtime.lua](../server/src/core/runtime.lua)、[projects.lua](../server/src/core/projects.lua)、[workspace.lua](../server/src/core/workspace.lua) | 重建镜像并重新部署 |
| 终端 | [C11 SDK](../sdk/c/README.md)、[Lua SDK](LUA-SDK.md) | 更新接入程序，测试登录到退出 |
| 安装与发布 | [install.sh](../server/install.sh)、[start.sh](../server/start.sh)、[deploy/](../server/deploy/)、[package_server.sh](../scripts/package_server.sh) | 从干净目录检查实际分发包 |

授权判断写在软件业务 Lua 中，通过 `backend/main.lua` 注册。接口、事务和生效范围见[软件项目与接口](../server/API.md)。

## 桌面与 WebUI

前端采用 Electron + React 19 + TypeScript + Tailwind CSS v4 + `shadcn/ui` + CodeMirror 6，源码位于 `client/`：

- `client/src/main/`：Electron 主进程，负责自定义窗口、本地偏好、系统加密凭据（`safeStorage`）、Node HTTP/HTTPS 代理与原生文件对话窗。
- `client/src/preload/`：最小化安全 IPC 桥（`window.traaHost`）。
- `client/src/renderer/`：现代工作台、CodeMirror 6 资源编辑器与项目自有页面编译运行宿主（`ui/pages/*.tsx|*.jsx|*.html`）。
- `client/src/sandbox/`：严格隔离沙箱运行时（React 19 + `@traa/ui` + `recharts` + `lucide-react`），构建产物输出到 `client/src/renderer/src/generated/sandbox/`。

```sh
cd client
npm install
npm run build:sandbox
npm run typecheck
npm test
npm run build
npm run build:web
npm run dev
```

`npm run build:web` 输出同源静态 WebUI 到 `server/web/`。国内网络首次安装可指定 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 加速下载 Electron 运行时。

## 按改动选择验证

服务端联调需要 Linux 或 WSL、Docker 和 Bash。先按[独立测试](../server/README.md#独立测试)准备镜像。下表中的套件名接在 `bash server/tests/live.sh` 后面，脚本按套件创建临时空库。

| 改动 | 套件或入口 | 关键结果 |
| --- | --- | --- |
| 桌面/WebUI 界面、协议、页面沙箱 | `client/` 下 `npm run typecheck && npm test && npm run build && npm run build:web` | 类型检查、Vitest 单元测试、桌面端与 WebUI 构建通过 |
| 软件项目、资源、诊断 | `workbench projects diagnostics` | 修改只影响目标项目，试加载失败保留可用实例 |
| 业务 Lua 沙箱 | `sandbox` | 指令和内存超限被拒绝，正常分配不受影响 |
| 范围与规模限额 | `limits` | public 输入 16 KiB、管理 256 KiB；public 20 万条指令、管理 600 万条指令预算生效且超限回滚 |
| 数据、授权策略、管理操作 | `data activity manage management` | 原文冲突、分页、有效期、设备和并发上限 |
| 公开协议、Lua SDK | `hpke encrypted online duplex sdk-call sdk-timing throttle` | 登录、自动确认、错误、回调、断线与重登；握手限速生效 |
| C11、协议互通 | [构建示例、CTest 和 sdk-c](../sdk/c/README.md#开发验证) | CTest 的 `lifecycle` 与 `protocol` 全部通过；`sdk-c` 套件联调通过 |
| 安装与恢复 | [部署测试](RELEASE.md#构建服务端安装脚本) | 重启与独立恢复后，软件 ID、签名公钥和卡密一致 |

## 本地检查

根目录的 [Makefile](../Makefile) 与 CI 共用检查命令：

| 命令 | 覆盖范围 |
| --- | --- |
| `make typecheck` | 桌面端与沙箱 TypeScript 严格检查 |
| `make test` | 沙箱构建与 Vitest 单元测试 |
| `make build` | 桌面端生产构建（`electron-vite build`） |
| `make lua-lint` | Luacheck 1.2.0、StyLua 2.7.0 |
| `make c-format` | clang-format 22.1.3 |
| `make typos` | 拼写检查 |
| `make lint` | 以上静态检查合集 |

只修改 `docs/`、Markdown 或 `LICENSE` 的 PR 会跳过构建类任务。

## 实时通信验证与容量评估

[历史测量和限制](ENGINEERING.md#实时通信测量)记录短时回环测试的负载、延迟和适用范围。评估生产容量时，按实际网络、代理、业务和峰值并发重测。
