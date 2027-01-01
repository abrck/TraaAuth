# 全项目架构

TraaAuth 的核心契约是**每款软件都拥有自己独立、完全可编辑的项目、策略与数据**。运营人员在工作区修改页面、配置或 Lua 业务规则后，保存即热刷新生效，已有终端继续无感授权。桌面端、同源 WebUI、服务端和终端 SDK 可以分别发布。

[目录结构](#目录按职责组织) · [运行边界](#运行边界) · [双端宿主与沙箱](#双端宿主与页面沙箱) · [数据归属](#数据和代码归属) · [核心模块](#模块与依赖) · [架构决策记录](#架构决策记录)

## 目录按职责组织

```text
docker-compose.yml              一键构建与本地启动编排
client/                         Electron 桌面端 + 同源静态 WebUI 构建源码
  src/main/                     主进程窗口、偏好存储、safeStorage 凭据、Node HTTP 代理（index.ts / storage.ts / httpProxy.ts）
  src/preload/                  最小化安全 IPC 桥（window.traaHost）
  src/renderer/src/
    host/                       统一宿主适配器 HostAdapter（desktopHost.ts / webHost.ts）
    lib/api/                    RESTful 管理协议客户端（http / auth / system / apps / files）
    lib/sandbox/                业务页编译与批量源码缓存（compiler / pages / sourceCache）
    pages/software/resources/   CodeMirror 6 多标签资源管理器
    pages/system/               系统级页面（MembersPage / LogsPage）
    store/                      Zustand 全局状态（useAppStore / sessionActions / workspaceActions）
    components/                 工作台布局、双栏设置弹窗与官方 shadcn/ui 组件
  src/sandbox/                  严格隔离沙箱运行时（runtime.tsx / bridge.ts / uiExports.ts）
  src/shared/                   主进程、渲染进程与沙箱共享类型、路径/快捷键辅助与主题令牌
server/
  src/
    init.lua                    服务初始化与双端口监听启动
    infra/                      基础设施原语（env / crypto / schema / throttle）
    storage/                    Tarantool 持久与临时存储（apps_store / app_kv / audit）
    engine/                     软件执行引擎与项目文件（runtime / sandbox / diagnostics / workspace / files）
    realtime/                   公开长连接加密网关与事件总线（protocol / gateway / session_bus）
    admin/                      管理后台领域服务（auth / apps_service）
    api/                        HTTP 服务器与 RESTful 路由（server.lua / routes/{auth,system,apps,workspace}.lua）
  templates/
    config.lua                  新软件默认选项、选项校验与管理前置策略
    backend/                    新软件业务 Lua（main / auth / heartbeat / dashboard / licenses / users / sessions / devices / card_types / issuance / entitlement / fingerprint / ratelimit / vars / validate / hooks）
    ui/                         新软件可编辑界面（pages/、components/、lib/）
  resources/<id>/               运行时创建的独立软件项目目录
  deploy/                       systemd 服务、Nginx 反向代理、HTTPS 与备份恢复脚本
  tests/                        临时空库与部署恢复自动化联调
sdk/                            c/ 单头文件 C11 终端开发套件
scripts/                        服务端发布打包与版本校验
docs/                           部署、开发、可编辑手册与架构决策记录（adr/）
```

`client/` 是桌面端与 WebUI 的唯一构建入口：`npm run build` 输出 Electron 桌面端，`npm run build:web` 输出同源静态 WebUI 至 `server/web/`。两套产物共用 100% 相同的 React 组件、状态管理与页面沙箱。

服务器品牌名持久化在 Tarantool `system_settings` 空间中，超级管理员可在「设置 → 通用」在线修改并即时生效。新软件创建时复制 `templates/ui/`、`templates/backend/` 与 `templates/config.lua`；已有软件从自身项目加载，修改模板不影响已创建的软件。

## 运行边界

```text
Electron 桌面端 / 同源 WebUI
  (PBKDF2 管理员会话)
    ├── GET  /api/login                 只读登录描述（{ brand, needs_setup }）
    ├── POST /api/auth/*                初始化、登录、退出、会话校验
    ├── *    /api/system/*              全局品牌、系统日志、签名公钥、成员
    ├── *    /api/apps/:id              软件 CRUD、运行诊断
    ├── POST /api/apps/:id/invoke/:act  软件自定义管理动作（声明式 permissions 鉴权）
    └── *    /api/apps/:id/files/*      软件项目文件树、读写、移动、删除与分片上传

终端 C11 SDK
    └── GET  /api/realtime              升级 traaauth/3 加密长连接 → 公开动作与心跳续验/会话关闭
                                                      ↓
                                          当前软件 Lua 沙箱与 Tarantool 事务
                                            ├── ctx.data 持久 KV 记录
                                            └── ctx.live 限时临时状态
```

管理监听器（默认 `127.0.0.1:8080`）与公开授权监听器（默认 `8081`）严格隔离：

- 管理接口通过管理员会话（`Authorization: Bearer <token>` 或 `HttpOnly` Cookie `traa_session`）认证；软件作用域由 URL 路径 `:id` 显式限定，并发更新通过 `revision` / `X-TraaAuth-Revision` 乐观锁保护。
- 公开监听器仅暴露 `/health` 与 `/api/realtime`（`traaauth/3` HPKE + Ed25519 双向加密信道），终端不持有任何管理凭据。

## 双端宿主与页面沙箱

- **统一宿主适配（`HostAdapter`）**：渲染层通过 [`host/types.ts`](../client/src/renderer/src/host/types.ts) 访问网络请求、偏好存储、凭据、本地文件与窗口控制，由 `desktopHost.ts`（Electron IPC + `safeStorage`）和 `webHost.ts`（同源 `fetch` + `HttpOnly` Cookie）各自实现。
- **凭据安全边界**：桌面主进程启用 `contextIsolation` 与 `sandbox`，管理员密码使用 Electron `safeStorage`（DPAPI / Keychain / Secret Service）按服务器与账户加密保存，严禁明文写盘。
- **严格隔离的业务页面沙箱**：每款软件 `ui/pages/` 下的 `.tsx` / `.jsx` 运行在 `sandbox="allow-scripts allow-forms"` iframe 中，内置 React 19、`@traa/ui`（官方 `shadcn/ui`）与 `lucide-react`，支持项目内相对导入，仅通过 `useTraa()` / `window.traa` 受控 RPC 访问当前软件作用域，切走即销毁。

## 数据和代码归属

| 唯一来源 | 写入者与生效点 | 失败和回退 |
| --- | --- | --- |
| `client/` | Electron 桌面端与同源 WebUI 源码，由目标平台构建 | 恢复已审查源码版本与配套构建产物 |
| `server/templates/` | 创建新软件时复制 | 修改或恢复模板仅影响之后创建的软件 |
| `server/resources/<id>/` | 软件独立的 `config.lua`、`backend/`、`ui/`、`resources/`，按原文提交 | 原文冲突返回 409 保留草稿；Lua 试装失败返回 422 保留旧运行实例 |
| Tarantool | `applications`、`application_data`、`application_index`、`application_live`、`service_identity`、`system_settings`、`system_events`、`security_audit`、`admin_users`、`admin_sessions` | 失败回滚原子事务，提交后再唤醒会话；重启清空临时会话 |
| 桌面本机 | 外观偏好、服务器与账户记录、系统加密保存的登录密码；未保存草稿仅驻留内存 | 关闭或切换连接前提醒保存未提交草稿 |

## 模块与依赖

| 入口 | 负责的状态与操作 |
| --- | --- |
| [src/init.lua](../server/src/init.lua) | 初始化存储、签名身份、管理员和软件项目，随后启动管理与公开双监听器 |
| [api/server.lua](../server/src/api/server.lua) | 管理 HTTP 服务器、声明式路由守卫、Bearer/Cookie 鉴权与内存预加载/gzip 预压缩静态 WebUI（含 ETag/304） |
| [api/routes/](../server/src/api/routes/apps.lua) | RESTful 管理路由拆分：`auth.lua`、`system.lua`、`apps.lua`、`workspace.lua` |
| [admin/apps_service.lua](../server/src/admin/apps_service.lua) | 软件 CRUD、基于项目 `permissions` 表的动作鉴权，以及公开/内部事件分派 |
| [admin/auth.lua](../server/src/admin/auth.lua) | PBKDF2-HMAC-SHA256 管理员密码、会话令牌、角色与 5 项能力权限 |
| [realtime/](../server/src/realtime/gateway.lua) | 公开加密长连接网关（`gateway.lua`）、`traaauth/3` 帧编解码（`protocol.lua`）与 O(1) 环形事件总线（`session_bus.lua`） |
| [infra/](../server/src/infra/crypto.lua) | 环境变量与 IP 校验（`env.lua`）、复用 OpenSSL EVP 加解密原语（`crypto.lua`）、统一空间校验（`schema.lua`）与令牌桶池（`throttle.lua`） |
| [storage/](../server/src/storage/app_kv.lua) | 软件元信息与内存缓存（`apps_store.lua`）、KV/原生临时表与二级索引（`app_kv.lua`）、运行日志与安全审计（`audit.lua`） |
| [engine/](../server/src/engine/runtime.lua) | 惰性事务运行时与原生 JIT 沙箱（`runtime.lua` / `sandbox.lua`）、项目热重载与批量 UI 快照（`workspace.lua`）、非阻塞 fio 文件原语（`files.lua`）与诊断收集（`diagnostics.lua`） |
| [templates/config.lua](../server/templates/config.lua) | 新软件默认选项、`settings` 校验与 `before_manage` 前置策略 |
| [templates/backend/main.lua](../server/templates/backend/main.lua) | 组合新软件的 `manage`、`permissions`、`public` 与 `internal` 操作表 |
| [桌面主进程](../client/src/main/index.ts) | Electron 单窗口管理、本地偏好、`safeStorage` 凭据、HTTP/HTTPS 代理与原生文件对话窗 |
| [统一宿主适配](../client/src/renderer/src/host/types.ts) | 屏蔽 Electron 与浏览器差异的 `HostAdapter` 契约 |
| [页面沙箱运行时](../client/src/sandbox/runtime.tsx) | 模块加载、React 19 + `@traa/ui` 渲染与受控 RPC 桥接 |
| [终端 C11 SDK](../sdk/c/README.md) | 单头文件 C11 客户端实现 `traaauth/3` 连接生命周期与心跳确认，无服务端核心依赖 |

## 架构决策记录

- [ADR-0001：坚持每款软件完全可编辑，并以清晰原语控制复杂度](adr/0001-fully-editable-app-projects.md)
- [ADR-0002：从单路由 `/api/manage` 迁移至 RESTful 管理 API 与声明式权限](adr/0002-restful-management-api-and-declarative-permissions.md)
- [ADR-0003：保留 Electron 与同源 WebUI 双端，并以 `HostAdapter` 统一宿主边界](adr/0003-unified-host-adapter-for-electron-and-web.md)
- [ADR-0004：统一身份与授权模型、正交策略配置及 AuthN/AuthZ 分离](adr/0004-unified-identity-and-entitlement-model.md)
- [ADR-0005：纯在线防破解体系、原生二级索引与安全审计](adr/0005-online-anti-crack-and-reliability-primitives.md)

[开发指南](DEVELOPING.md) · [软件可编辑手册](EDITING-GUIDE.md) · [接口参考](../server/API.md) · [发布步骤](RELEASE.md)
