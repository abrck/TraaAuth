# TraaAuth 工程规范

本文件维护全仓长期不可妥协的红线与工作纪律。日常开发、目录导航、接口与架构决策查阅：[系统架构](docs/ARCHITECTURE.md)、[开发指南](docs/DEVELOPING.md)、[可编辑手册](docs/EDITING-GUIDE.md)、[架构决策](docs/adr/0001-fully-editable-app-projects.md) 与 `.agents/skills/`。

## 工作纪律

- 默认中文沟通，命令统一使用 **Git Bash**，**禁止使用 PowerShell**；只读写项目目录内的本地文件，保留用户未提交与未跟踪工作。
- 涉及业务语义、架构边界、不可逆数据变更或破坏兼容性的重大决定，先说明影响并取得确认；需求有歧义且影响架构时先问。
- **简洁显式、反过度防御**：不为假设中的低概率竞态增加代码，不维护可从现有数据推导的无用状态机，不为了形式统一做无关重构或批量格式化，主动删减死代码与废弃兼容分支。
- 交付前清理本次产生的临时文件、容器和未退出进程，结论优先如实汇报实际改动、已验证与未验证项。

## 产品灵魂与架构红线

- **每款软件完全可编辑、保存即生效**：创建软件时将 `server/templates/` 复制为独立项目（`config.lua`、`backend/*.lua`、`ui/pages/*.tsx|html`、`resources/`）。模板变更只影响新软件，**禁止擅自覆盖、补齐或迁移已有软件项目**。编辑保存须在原实例热刷新生效，无需重打包。
- **授权判定归属业务 Lua**：授权规则只写在软件项目 `backend/*.lua`（由 LuaJIT 在 Tarantool 事务与沙箱中执行），`backend/main.lua` 返回 `manage`、`permissions`、`public`、`internal`；**禁止在客户端、SDK 或服务端核心重复实现业务授权判定**。
- **双端统一与安全边界**：`client/` 一套 React 19 + `shadcn/ui`（`radix-rhea` + `neutral`，不手改组件或自建基础组件库）+ CodeMirror 6 源码同时构建 Electron 桌面端与同源静态 WebUI（`npm run build:web` 输出至 `server/web/`）。宿主差异全部收拢到 `client/src/renderer/src/host/`（`HostAdapter`），业务层禁止散落探测 `window.traaHost`。
  - 桌面主进程必须开启 `contextIsolation` 与 `sandbox`，管理员密码通过 Electron `safeStorage` 加密保存，**严禁明文落盘**；WebUI 同源直连并使用 `HttpOnly` Cookie。
  - 业务页面运行在 `sandbox="allow-scripts allow-forms"` iframe 中，仅通过 `useTraa()` / `window.traa` 访问当前软件作用域，切走即销毁，无法接触凭据或跨软件数据。
- **接口、权限与隔离**：管理监听器（RESTful `/api/login`、`/api/auth/*`、`/api/system/*`、`/api/apps/*`）与公开授权监听器（`/api/realtime` `traaauth/3`）严格分离。服务端是权限唯一权威（PBKDF2-HMAC-SHA256 成员会话 + 项目声明式 `permissions` 默认拒绝），**禁止用前端隐藏 UI 替代服务端鉴权**。
- **存储、热重载与 SDK**：持久与临时数据分别使用 `ctx.data`、`ctx.live` 并保留原文冲突检查与事务回滚；Lua 模块重载先在候选文件表试装，失败返回 422 且保留旧运行实例。C11 SDK（公开 `traa_` / 内部 `traa_detail_`）不得依赖管理能力或服务端内部模块，不自动重放未完成写操作。
- **敏感信息零泄露**：源码、样例、截图、日志、测试与提交记录严禁包含真实密钥、令牌、卡密或用户数据。

## 验证与多代理协作

- 测试须调用真实实现，少用 mock，不复制业务逻辑算预期；涉及隔离时同时校验目标对象与未参与对象。
- 前端改动至少运行 `cd client && npm run typecheck && npm test && npm run build`（含 WebUI 改动补跑 `npm run build:web`）；服务端真实联调只用 `server/tests/live.sh` 临时空库，**严禁触碰生产数据**；热生效须在原实例实测，仅提示保存成功不算通过。
- 变更数据结构、接口或协议时，同步核对调用端、模板、C11 SDK、发布白名单与文档（参见[升级前检查](docs/RELEASE.md#升级前检查)）。
- 多代理协作时，跨模块分歧先澄清边界；每个执行者独占负责文件，独立改动并行、重叠改动串行；集成后独立复核与验证。
