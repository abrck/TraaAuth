# 开发指南

从仓库根目录运行命令（不确定根目录时执行 `git rev-parse --show-toplevel`）。先看[工程规范](../AGENTS.md)，再按改动定位源码与最小验证范围。

[全项目架构](ARCHITECTURE.md) · [可编辑开发手册](EDITING-GUIDE.md) · [桌面与 WebUI](#桌面与-webui) · [验证范围](#按改动选择验证) · [参与贡献](../CONTRIBUTING.md) · [发布](RELEASE.md)

## 源码目录

| 要改什么 | 从哪里开始 | 如何看到变化 |
| --- | --- | --- |
| 桌面主进程与 IPC 桥 | [main/index.ts](../client/src/main/index.ts)、[main/storage.ts](../client/src/main/storage.ts)、[main/httpProxy.ts](../client/src/main/httpProxy.ts)、[preload/index.ts](../client/src/preload/index.ts) | 重新运行 `npm run dev` 或 `npm run build` |
| 桌面/WebUI 宿主适配 | [host/types.ts](../client/src/renderer/src/host/types.ts)、[desktopHost.ts](../client/src/renderer/src/host/desktopHost.ts)、[webHost.ts](../client/src/renderer/src/host/webHost.ts) | `npm test` 跑 `host.test.ts`，并在桌面端与 WebUI 实测 |
| 界面、状态与资源管理器 | [App.tsx](../client/src/renderer/src/App.tsx)、[WorkspaceShell.tsx](../client/src/renderer/src/components/layout/WorkspaceShell.tsx)、[resources/index.tsx](../client/src/renderer/src/pages/software/resources/index.tsx)、[useAppStore.ts](../client/src/renderer/src/store/useAppStore.ts) | `npm run dev` 热更新生效；WebUI 需重新执行 `npm run build:web` |
| RESTful 客户端与页面沙箱 | [lib/api/index.ts](../client/src/renderer/src/lib/api/index.ts)、[lib/sandbox/index.ts](../client/src/renderer/src/lib/sandbox/index.ts)、[SoftwarePageView.tsx](../client/src/renderer/src/pages/software/SoftwarePageView.tsx)、[sandbox/runtime.tsx](../client/src/sandbox/runtime.tsx)、[sandbox/bridge.ts](../client/src/sandbox/bridge.ts) | `npm run build:sandbox` 后运行 `npm test` 并连接测试服务核对 |
| 服务器品牌与系统配置 | [store.lua](../server/src/core/store.lua)（`system_settings`） | 通过「设置 → 通用」保存后立即生效于 `GET /api/login` |
| 新软件模板 | [templates/config.lua](../server/templates/config.lua)、[templates/backend/main.lua](../server/templates/backend/main.lua)、[templates/ui/pages/](../server/templates/ui/pages/) | 新建软件检查实际复制来源（已有软件不受影响） |
| 已有软件项目 | `server/resources/<软件 ID>/` 下的 `config.lua`、`backend/`、`ui/`、`resources/` | 在资源管理器保存后在原实例原地热刷新生效 |
| 服务端核心与路由 | [init.lua](../server/src/init.lua)、[apps.lua](../server/src/apps.lua)、[routes/auth.lua](../server/src/routes/auth.lua)、[routes/system.lua](../server/src/routes/system.lua)、[routes/apps.lua](../server/src/routes/apps.lua)、[routes/files.lua](../server/src/routes/files.lua)、[core/fs.lua](../server/src/core/fs.lua)、[core/projects.lua](../server/src/core/projects.lua)、[core/runtime.lua](../server/src/core/runtime.lua)、[core/http.lua](../server/src/core/http.lua) | 重建镜像并重新部署 |
| 终端 SDK | [C11 SDK](../sdk/c/README.md)（单头文件） | 更新接入程序，测试登录、续验到退出 |
| 安装、编排与发布 | [docker-compose.yml](../docker-compose.yml)、[install.sh](../server/install.sh)、[start.sh](../server/start.sh)、[deploy/](../server/deploy/)、[package_server.sh](../scripts/package_server.sh) | 从干净目录检查部署测试与实际分发包 |

授权判定只写在软件业务 Lua 中（`backend/main.lua`）。协议细则、事务边界与限额见[接口参考](../server/API.md)，自定义软件页面与后端开发见[软件可编辑手册](EDITING-GUIDE.md)。

## 本地一键联调

使用 Docker Compose 启动本地服务端与同源 WebUI：

```bash
# 1. 可选：构建静态 WebUI 到 server/web/（只测 API 或用桌面端开发模式可跳过）
make build-web

# 2. 构建并启动服务端（管理端 http://127.0.0.1:8080，公开授权 http://127.0.0.1:8081）
make compose-up

# 3. 停止并清理容器（数据卷 traaauth_data / traaauth_resources 会保留）
make compose-down
```

## 桌面与 WebUI

前端基于 Electron + React 19 + TypeScript + Tailwind CSS v4 + `shadcn/ui` + CodeMirror 6，源码位于 `client/`：

- `client/src/main/`：Electron 主进程（自定义窗口、`storage.ts` 偏好与 `safeStorage` 加密凭据、`httpProxy.ts` Node HTTP/HTTPS 代理）。
- `client/src/preload/`：最小化安全 IPC 桥（`window.traaHost`）。
- `client/src/renderer/`：工作台界面、`host/` 双端宿主适配、`lib/api/` RESTful 客户端、`lib/sandbox/` 编译器与缓存、`pages/software/resources/` 资源管理器。
- `client/src/sandbox/`：严格隔离沙箱运行时（React 19 + `@traa/ui` + `lucide-react`），构建产物输出至 `client/src/renderer/src/generated/sandbox/`。

```bash
cd client
npm install
npm run build:sandbox
npm run typecheck
npm test
npm run build
npm run build:web
npm run dev
```

`npm run build:web` 输出同源静态 WebUI 到 `server/web/`。首次安装如需加速 Electron 下载，可设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。

## 按改动选择验证

服务端联调需要 Linux 或 WSL、Docker 和 Bash。先按[独立测试](../server/README.md#独立测试)构建测试镜像，再在 `bash server/tests/live.sh` 后传入对应套件名（每个套件均使用独立临时空库）：

| 改动 | 套件或命令 | 关键验证点 |
| --- | --- | --- |
| 桌面/WebUI 界面、宿主、API、页面沙箱 | `cd client && npm run typecheck && npm test && npm run build && npm run build:web` | 类型检查、Vitest 单元测试（含 `host.test.ts` 与 `core.test.ts`）、桌面端与 WebUI 构建通过 |
| 软件项目、文件路由、诊断 | `workbench projects diagnostics` | 隔离只影响目标软件，试装失败保留旧运行实例 |
| 业务 Lua 沙箱 | `sandbox` | 指令数与内存超限回滚拒绝，正常逻辑不受影响 |
| 输入/输出与指令预算 | `limits` | public 16 KiB / 20 万指令，manage 256 KiB / 600 万指令与 4 秒 slice 生效 |
| 数据、权限、管理路由与策略 | `data activity manage management` | 声明式权限默认拒绝、原文冲突、分页、有效期、设备与并发上限 |
| 公开协议与限流 | `hpke encrypted online throttle` | 登录、自动确认、错误终态、断线重登与握手令牌桶 |
| C11 SDK 与协议互通 | [构建示例、CTest 与 sdk-c](../sdk/c/README.md#构建与验证) | CTest `lifecycle` / `protocol` / `shield` 全部通过；`sdk-c` 套件联调通过 |
| 安装与备份恢复 | `bash server/tests/live.sh deployment` | 原目录重启与独立目录恢复后，软件 ID、签名公钥与卡密一致 |

## 本地检查

根目录 [Makefile](../Makefile) 与 CI（[.github/workflows/ci.yml](../.github/workflows/ci.yml)）共用检查入口：

| 命令 | 覆盖范围 |
| --- | --- |
| `make typecheck` | 桌面端、WebUI 与沙箱 TypeScript 严格检查 |
| `make test` | 沙箱构建与 Vitest 单元测试 |
| `make build` / `make build-web` | Electron 桌面端构建 / 静态 WebUI 构建 |
| `make compose-up` / `make compose-down` | 本地 Docker Compose 启停 |
| `make lua-lint` | Luacheck 1.2.0、StyLua 2.7.0 |
| `make c-format` | clang-format 22.1.3 |
| `make typos` | 全仓拼写检查 |
| `make lint` | 以上静态检查合集 |

只修改 `docs/`、Markdown 或 `LICENSE` 的 PR 会自动跳过构建类任务。

## 实时通信验证与容量评估

[历史测量和限制](ENGINEERING.md#实时通信参考)记录短时回环测试的负载、延迟和适用范围。评估生产容量时，请按实际网络、反向代理、业务脚本与峰值并发重新实测。
