# 更新日志

版本采用[语义化版本](https://semver.org/lang/zh-CN/)。已发布的安装脚本、桌面端和 SDK 见[发布页](https://github.com/abrck/TraaAuth/releases)。

## [未发布]

### 桌面端、WebUI 与页面沙箱

- 桌面管理端重构为 Electron + React 19 + TypeScript + Tailwind CSS v4 + 官方 `shadcn/ui` + CodeMirror 6，同一套源码通过 `npm run build:web` 同时输出服务端托管同源静态 WebUI。
- 移除旧版模板页面协议、`CustomPageView` 与 `@replace` 替换机制；每款软件创建时复制整套可编辑 `ui/pages/*.tsx`、`ui/components/`、`ui/lib/`、`backend/*.lua`、`config/*.lua`。业务页面运行在严格隔离的 `sandbox="allow-scripts allow-forms"` iframe 中，预置 React 19、`@traa/ui`、`recharts` 与 `lucide-react`，支持项目内多文件相对导入，保存即热刷新。
- 首次打开桌面端进入无卡片登录页，登录后自动进入大窗工作台，退出登录后回到多账户选择页并暂停自动进入；支持多服务器多账户，通过 `safeStorage` 按服务器与账户加密保存密码。WebUI 同源直连服务端并使用 `HttpOnly` Cookie 会话，空库自动引导初始化首个超级管理员。
- 统一工作台：顶部 44px 标题栏与侧栏融合（右上角仅保留系统窗口控制按钮），左侧软件树平铺展示项目全部可编辑页面与宿主工具，画布顶部可点击软件名/页面名快速切换；资源管理器采用行内新建、`F2` 行内改名、拖拽移动、键盘导航、多标签与实时预览；业务数据升级为 CodeMirror 6 JSON 编辑器。
- 页面与侧栏共享同一份软件 UI 源码缓存，切换页面只按入口递归编译可达模块；编辑器切换文件保留各文件撤销历史、光标与选区；资源管理器保存源码不再清空已打开标签与未保存草稿；沙箱页面的软件设置修改、启停与删除请求改为权限校验加宿主确认弹窗。
- 批量导入与批量操作中途失败时提示已提交批次与数量，支持继续导入剩余批次并刷新列表，不再把部分成功当整体失败。

### 管理认证与权限

- 管理认证改为服务端成员权限体系：`admin_users` PBKDF2-HMAC-SHA256 加盐密码与 `admin_sessions` 会话（`/api/auth/setup`、`/api/auth/login`、`/api/auth/logout`、`/api/auth/me`），支持超级管理员与普通成员，普通成员具备软件白名单与 5 项细粒度能力权限（`licenses`、`sessions`、`settings`、`resources`、`software_manage`）。
- 移除旧的 `TRAAUTH_TOKEN` 管理令牌体系、未认证 UNIX 套接字（`/run/traaauth/manager.sock`）、`workbench`/`maintenance` 管理作用域、`overrides/ui` 定制模板目录与「服务器资源维护」页面。

### 服务端与 SDK

- 修复卡密管理使用与条件、登录握手与限流、软件项目热加载和资源并发保护；保留 `ctx.data` 原文冲突检查、`ctx.live` 限时状态与 Lua 沙箱指令/内存限额。
- 默认模板：为每个业务页面补充 `@order` 排序权重（核心业务 → 自定义页面 → 资源/数据/操作记录/运行诊断 → 软件设置），移除页面内冗余刷新按钮，统一由画布顶栏纯图标按钮刷新当前页面。
- 服务端管理 `invoke` 权限改为默认拒绝，补齐卡密导入、预览与编辑动作，仅显式放行只读概览；卡密搜索与列表分页会继续向后扫描，不再只看前 20 条；解绑单个设备只断开该设备会话，重置策略或主动解绑全部设备仍清理整张卡密会话；清空可选的验证间隔、会话有效期与解绑时长会回落到默认值；畸形资源上传返回 400；删除软件时回收唤醒等待表。
- 默认模板：解绑策略为「重置为未激活」时管理员解绑单个设备也会清理该卡密全部在线会话；CSV 单列 `key` 表头不再被当作卡密导入。
- Lua 和 C11 SDK 保持 `traaauth/3` 公开授权协议，配套适配移除 `server/workbench/resources` 与维护模式。

### 工程清理与发布

- 清理未使用的客户端组件片段与内部导出、宿主未使用的 `openExternal`/`onWindowState` IPC、已失效的服务器记录 `pinned`/`note` 字段与重复登录流程；移除过期的忽略规则，并保持 `@traa/ui` 对外暴露面完整。
- 清理未使用的客户端依赖（`@codemirror/autocomplete`、`@lezer/highlight`、`cn`、`codemirror`）、未使用组件（`kbd`）与旧资源（`traaauth-compact.svg`、`traaauth-dark.svg`），移除旧 URL 级别凭据兜底与 `lastServerUrl` 兼容逻辑。
- 简化服务端部署与备份脚本：移除套接字目录、维护模式与 `overrides/ui` 逻辑，同步安装/备份白名单中的 `client/components.json`、`vite.sandbox.config.ts`、`vite.web.config.ts`，CI 增加 `npm run build:web`。
- 同步更新架构、开发、部署、API 与 SDK 文档及失效链接。

## [0.2.0] - 2026-12-27

### 升级前必读

- 桌面端统一使用原生窗口。已移除 Web、Tauri、Svelte、PWA 和移动端入口。
- 终端统一使用 TraaAuth/3。服务端、代理、软件业务和 C11、Lua 终端需要[配套升级](server/README.md#升级前检查数据和客户端)。
- 管理接口使用 `traaauth/2`。读取资源必须回显 `path`，按软件查询列表必须回显 `software` 并仅返回当前软件。主工作台、软件和维护窗口统一请求 `runtime_config`。每个页面必须声明非空 `group`，每页概览响应必须包含 `today`、`start_day`、`end_day` 和 `offset`。
- 本版不支持原有数据库格式或目录布局。请先保留完整停服备份，在独立目录使用空库或同版备份验证，客户端与服务端配套切换。
- 每条连接占用一个会话名额。`max_sessions` 控制并发，`max_devices` 控制设备绑定。关闭设备校验仍受并发上限约束。

### 桌面端

- Windows 直接分发 `TraaAuth.exe`，内置许可。登录页、手册和工作台均在服务端维护。偏好保存在当前用户的应用数据目录。先更新服务器，再启动新客户端。
- 连接、刷新和文件导入改用 `runtime_config`。页面与 Lua 原文只在主动编辑、查看或导出时单独读取。
- 在同一窗口填写管理地址和管理令牌，连接后直接进入工作台。标题栏可以选择已记录的服务器。管理代理需要放行 `GET /api/login`。每台服务器有独立的最近项目和凭据。每款软件在独立窗口打开，保留各自的标签、草稿和选择。
- 支持卡密趋势、跨页批量操作、导入预览、会话回执和设备管理。
- 复制 C11 和 Lua 接入参数时保留自定义 HTTPS 端口和本机授权端口。
- 原生工程从 `client/` 构建，服务器的 `/client/` 维护范围只允许保存清单内的源码。页面和命令保存在 `server/workbench/`，更新宿主需要重新构建发行包。

### 服务端与 SDK

- 服务入口、运行时和存储集中到 `server/src/`。新软件模板按 `ui/`、`backend/`、`config/` 组织。模块名以项目根目录为准，`backend/main.lua` 必须返回含 `run` 函数的表。
- 会话和审计按卡密 ID 查询并分页。概览每次最多汇总 400 张卡。`applications` 只保存 `id, name, enabled, revision, settings`。
- Linux 安装器改为检查系统依赖，移除 Ubuntu 24.04 和 x86_64 限制。自动安装、SSH 转发和 HTTPS 代理支持自定义端口。
- 维护命令支持状态检查、备份、恢复和公网授权站点。
- 创建软件时复制工作台、Lua 业务和配置。已有项目保留定制文件。保存、导入、移动或删除页面时，先检查入口和页面引用。
- C11 和 Lua SDK 在同一条加密连接上完成登录、续验、业务调用、通知和回执。
- C11 和 Lua SDK 分别位于 `sdk/c/` 和 `sdk/lua/`。Lua 接入使用 `require("sdk.lua.traaauth")`。

### 开发与发布

- Rust 工具链固定为 1.100，桌面端日期处理改用 jiff。服务端通过 `tt rocks` 安装 HTTP 依赖。
- 安装和备份保留桌面打包脚本、启动脚本及离线手册，可从审核后的构建输入制作发行包。
- CI 检查格式、测试、依赖和工作流。发布脚本校验版本、锁文件、更新日志及待发布提交与 `origin/main` 的关系。
