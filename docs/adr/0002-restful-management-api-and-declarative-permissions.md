# ADR-0002：从单路由 `/api/manage` 迁移至 RESTful 管理 API 与声明式权限

> 注：本记录保留历史决策背景。后续精简已移除开放 API Key、Webhook 与底层业务数据路由，当前路由以 [server/API.md](../../server/API.md) 与源码为准。

- **状态**：已采纳
- **日期**：2026-12

## 背景

在 v1 早期设计中，所有管理端请求都通过单一端点 `POST /api/manage` 分派（靠请求体中的 `op` 字段区分 30+ 种操作，再配合自定义请求头 `X-Traaauth-Software` 指定软件范围），由庞大的 `core/management.lua` 集中完成解析、权限硬编码映射与路由分发。

随着系统引入多成员角色、开放 API Key、Webhook、业务数据与资源工作区管理，单路由 + 硬编码权限暴露出明显问题：

1. **HTTP 语义丢失与可观测性差**：所有读、写、删操作在代理日志和网络面板里都是 `POST /api/manage`，难以按资源路径配置审计、限流或缓存策略。
2. **核心与软件自定义动作紧耦合**：`core/management.lua` 中硬编码了模板管理动作到能力权限的映射表；当软件作者在 `backend/main.lua` 中新增自定义管理动作时，无法在不改服务端核心的情况下声明其所需权限。
3. **文件与工作区层过度抽象**：资源管理被拆成 `workspace.lua`、`tree.lua`、`files.lua`、`uploads.lua` 等多层透传模块，调用链冗长。

## 决策

1. **按资源领域拆分为标准 RESTful 路由（`server/src/routes/`）**
   - `routes/auth.lua`：`GET /api/login`、`POST /api/auth/{setup,login,logout}`、`GET /api/auth/me`
   - `routes/system.lua`：`/api/system/{settings,logs,signing-key,admins,api-keys}`
   - `routes/apps.lua`：`/api/apps`、`/api/apps/:id`、`/api/apps/:id/invoke/:action`、`/api/apps/:id/{webhooks,data,diagnostics}`
   - `routes/files.lua`：`/api/apps/:id/files`、`/api/apps/:id/files/{content,move,upload}`
   - 资源归属直接由 URL 路径 `:id` 表达，不再依赖 `X-Traaauth-Software` 隐式作用域头；并发乐观锁统一通过 `revision` 参数或 `X-TraaAuth-Revision` 请求头传递。
2. **管理动作权限下沉为项目声明式 `permissions` 表**
   - 每款软件在 `backend/main.lua` 中导出 `permissions` 表，将动作名映射到 `"public"`、`"owner"`、单能力名（如 `"licenses"`）、`"licenses_or_sessions"` 或能力数组。
   - 服务端 `apps.can_invoke()` 读取并缓存当前项目的声明式表，**默认拒绝**未声明动作（超级管理员和显式授权该动作的开放 API Key 除外）。
3. **精简文件与项目存储层**
   - 移除 `core/management.lua`、`core/workspace.lua`、`core/tree.lua`、`core/files.lua`、`core/uploads.lua`，收拢为职责清晰的 `core/fs.lua`（纯文件系统/安全路径/分片上传原语）与 `core/projects.lua`（软件项目索引、热加载与变更通知）。

## 影响与权衡

- **收益**：API 一目了然，外部集成（如自动化发卡调用 `POST /api/apps/:id/invoke/issue`）符合 REST 直觉；软件作者可以完全自主地为自定义动作声明权限，服务端核心零业务硬编码。
- **代价**：属于破坏性管理接口升级，旧版桌面端与直接调用 `POST /api/manage` 的外部脚本需同步升级至新路由（公开终端协议 `traaauth/3` 不受影响）。
