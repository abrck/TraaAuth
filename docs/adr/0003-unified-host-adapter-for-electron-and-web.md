# ADR-0003：保留 Electron 与同源 WebUI 双端，并以 `HostAdapter` 统一宿主边界

- **状态**：已采纳
- **日期**：2026-12

## 背景

TraaAuth 的使用者同时存在两类高频管理场景：

- **高频运营 / 多服务器管理**：希望在桌面端长期驻留，管理多台服务器与多套管理员账号，密码由操作系统密钥链（DPAPI / Keychain / Secret Service）安全保存，并享有原生文件导入导出对话窗与桌面窗口体验。
- **零安装轻量接入 / 临时运维**：希望在服务器部署完成后，直接打开浏览器访问同源管理地址即可完成初始化、发卡与源码编辑，无需在每台临时设备上安装桌面程序。

在早期实现中，业务页面与状态层到处散落 `if (window.traaHost)` 判断分支，导致桌面端与 WebUI 的请求转发、本地偏好、凭据读写、文件导入导出和窗口控制逻辑混杂在 UI 代码中，既难测试又容易出现一端修复另一端漏改的问题。

## 决策

1. **一套前端源码构建双端产物**
   - `client/` 使用同一套 React 19 + TypeScript + Tailwind CSS v4 + `shadcn/ui` + CodeMirror 6 源码。
   - `npm run build` 构建 Electron 桌面端（Windows / macOS / Linux）；`npm run build:web` 输出纯静态同源 WebUI 至 `server/web/`，由服务端管理监听器直接托管。
2. **引入统一宿主接口 `HostAdapter`（`client/src/renderer/src/host/`）**
   - 在 [`host/types.ts`](../../client/src/renderer/src/host/types.ts) 中定义单一稳定契约，涵盖 `getStartupInfo`、`httpRequest`、`preferences`、`credentials`、`files`、`window` 六组能力。
   - [`desktopHost.ts`](../../client/src/renderer/src/host/desktopHost.ts) 通过最小化安全 IPC 桥（`window.traaHost`，开启 `contextIsolation` 与 `sandbox`）对接主进程 Node HTTP/HTTPS 代理、`safeStorage` 加密凭据与原生文件对话窗。
   - [`webHost.ts`](../../client/src/renderer/src/host/webHost.ts) 对接浏览器同源 `fetch`（携带 `HttpOnly` 会话 Cookie）、`localStorage` 偏好与浏览器文件选择/下载。
   - 渲染层的 API 客户端（`lib/api/`）、全局状态（`store/`）和界面组件一律只依赖 `host` 抽象，禁止再在业务层散落探测 `window.traaHost`。

## 影响与权衡

- **收益**：桌面端与 WebUI 共享 100% 的工作台逻辑、页面沙箱和软件模板渲染能力；宿主差异收拢在 `host/` 目录内，可用 Vitest（[`host.test.ts`](../../client/src/renderer/src/host/host.test.ts)）直接覆盖两端契约。
- **代价**：新增任何依赖宿主的能力（如新的原生交互）必须先在 `HostAdapter` 中明确桌面端与浏览器端的降级语义，防止一端出现静默失效。
