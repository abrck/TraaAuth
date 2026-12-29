# 全项目架构

TraaAuth 的核心契约是每款软件都拥有自己的项目、策略和数据。运营人员修改项目页面或业务规则时，已有终端继续授权。桌面端、WebUI、服务端和终端开发套件可以分别发布。

## 目录按职责组织

```text
client/                 Electron 桌面端 + 同源 WebUI 构建源码
  src/main/             主进程窗口、偏好存储、safeStorage 凭据、HTTP/HTTPS 代理与原生文件对话窗
  src/preload/          最小化安全 IPC 桥（window.traaHost）
  src/renderer/         shadcn/ui 工作台、CodeMirror 6 资源编辑器与业务页宿主
  src/sandbox/          严格隔离沙箱运行时（React 19 + @traa/ui + recharts + 多文件模块加载）
  src/shared/           前后端共享类型定义
  assets/               品牌资源
server/
  src/                  服务入口、管理认证与公开协议、存储和运行环境
  workbench/            登录品牌配置（ui/Login.json）
  templates/            新软件的 ui/pages/、ui/components/、ui/lib/、backend/ 和 config/
  resources/<id>/       运行时创建的独立软件项目
  deploy/               系统服务、反向代理、备份与恢复
  tests/                临时空库和部署联调
sdk/                    c/ 与 lua/ 终端开发套件
scripts/                服务端打包与版本校验
docs/                   使用、开发和发布手册
```

`client/` 是桌面端与 WebUI 的唯一构建入口：`npm run build` 输出 Electron 桌面端，`npm run build:web` 输出同源静态 WebUI 到 `server/web/`。两套产物共用同一套 React 组件与样式。

`server/workbench/ui/Login.json` 定义服务器品牌名。新软件创建时复制 `templates/ui/`（含 `pages/`、`components/`、`lib/`）、`templates/backend/` 与 `templates/config/`；已有软件从自身项目加载，修改模板不影响已创建的软件。

## 运行边界

```text
Electron 桌面端 / 同源 WebUI ── GET /api/login ───── 只读品牌描述（{ brand, needs_setup }）
  (PBKDF2 管理员账号 + 会话)  ├─ /api/auth/* ────── 初始化、登录、退出、会话校验
                             └─ POST /api/manage ── 服务器清单、日志、结构、成员、软件项目与业务动作
终端 Lua / C11 ──────────────── /api/realtime ──── 会话通道（traaauth/3）→ 公开动作、内部事件
                                                                                ↓
                                                              当前软件 Lua 与事务
                                                               ├─ ctx.data 持久记录
                                                               └─ ctx.live 限时状态
```

管理和公开监听器分开。管理接口通过管理员会话（Bearer 令牌或 `HttpOnly` Cookie）认证，作用域请求头 `X-Traaauth-Software` 约束一次请求可以操作的对象；服务端拒绝跨软件路径。终端只持有公开接口所需的参数。

## 桌面管理端与页面沙箱

桌面端与 WebUI 基于 Electron + React 19 + TypeScript + Tailwind CSS v4 + `shadcn/ui` + CodeMirror 6，支持 Windows、macOS 与 Linux 以及同源浏览器访问：

- **凭据与安全边界**：主进程启用 `contextIsolation` 与 `sandbox`，已保存服务器列表与界面偏好保存在应用数据目录；管理员登录密码通过 Electron `safeStorage`（Windows DPAPI / macOS Keychain / Linux Secret Service）按服务器与账户标识加密保存，严禁明文落盘。WebUI 同源直连服务端并使用 `HttpOnly` Cookie 会话。
- **内置工作台**：内置软件树形导航、顶部面包屑切换、资源管理器（CodeMirror 6 多标签编辑与实时预览）、业务数据、运行诊断、命令面板和双栏设置（通用、我的账户、成员与权限、服务器账户、运行日志、数据库结构、关于）。
- **项目自有可编辑页面**：每款软件在项目 `ui/pages/` 下拥有全部业务页面（`.tsx` / `.jsx` / `.html`），支持同项目 `ui/components/` 与 `ui/lib/` 相对导入。页面运行在严格隔离的 `sandbox="allow-scripts allow-forms"` iframe 沙箱中，预置 React 19、`@traa/ui`（官方 `shadcn/ui` 组件）、`recharts` 与 `lucide-react`，仅通过 `useTraa()` / `window.traa` 访问当前软件作用域，无法接触管理员凭据或跨软件数据，保存源码即原地热刷新生效。

管理端使用 `traaauth/2` 协议，公开授权长连接使用 `traaauth/3` 协议。

## 数据和代码归属

| 唯一来源 | 写入者与生效点 | 失败和回退 |
| --- | --- | --- |
| `server/workbench/` | 服务器品牌配置 `ui/Login.json` | 拒绝坏配置，保留原文 |
| `client/` | Electron 桌面端与 WebUI 源码及品牌资源，由目标平台构建打包 | 恢复已审查的源码版本与配套安装包 |
| `server/templates/` | 创建软件时复制 | 恢复模板只作用于下一次创建 |
| `server/resources/<id>/` | 独立的 `ui/pages/`、`ui/components/`、`ui/lib/`、`backend/`、`config/`、`resources/`，按原文提交 | 版本冲突返回 409 保留草稿；Lua 热加载失败保留上个运行版本 |
| Tarantool | 软件摘要用修订号，持久数据用软件 ID 和键，限时数据另有到期索引，管理员与成员存于 `admin_users`/`admin_sessions` | 操作失败回滚事务，成功后再通知会话；重启不恢复临时会话 |
| 桌面本机 | 程序、外观偏好、近期账户与软件列表、系统加密保存的登录密码和显式导出文件；未保存草稿只在进程内存 | 单窗口一次连接一台服务器一个账户，切换服务器替换当前连接；关闭或断开前提示未保存草稿 |

## 模块与依赖

| 入口 | 负责的状态和操作 |
| --- | --- |
| [src/init.lua](../server/src/init.lua) | 初始化存储、密钥、管理员和软件项目，随后开启独立的管理、公开监听器 |
| [core/auth.lua](../server/src/core/auth.lua) | PBKDF2-HMAC-SHA256 管理员密码、会话令牌、成员角色与 5 项能力权限 |
| [core/http.lua](../server/src/core/http.lua) | 管理监听器（认证、WebUI 静态托管、管理接口）与公开监听器路由 |
| [core/management.lua](../server/src/core/management.lua) | 接收已认证管理请求，检验软件范围、修订号与能力权限 |
| [core/workspace.lua](../server/src/core/workspace.lua) | 按软件范围协调 `tree`、`files`、`uploads` 与 `projects` |
| [core/projects.lua](../server/src/core/projects.lua) | 创建时复制模板，维护项目文件索引与变更通知；坏 Lua 仍可从编辑器打开修复 |
| [core/runtime.lua](../server/src/core/runtime.lua) | 发布通过校验的文件表，提供沙箱执行、诊断记录与会话唤醒 |
| [templates/backend/main.lua](../server/templates/backend/main.lua) | 组合公开、内部和管理动作（授权、会话、调用队列、卡密与概览） |
| [桌面宿主](../client/src/main/index.ts) | Electron 单窗口宿主、本地偏好、加密凭据、HTTP/HTTPS 管理请求代理与文件对话窗 |
| [页面沙箱运行时](../client/src/sandbox/runtime.tsx) | 多文件模块加载与 React 19 + `@traa/ui` 页面渲染，通过受控 RPC 访问当前软件作用域 |
| [终端](../sdk/) | Lua 和 C11 客户端持有各自的连接与回调，无管理入口和服务端核心依赖 |

[开发入口和最小验证范围](DEVELOPING.md) · [管理与终端协议](../server/API.md) · [发布步骤](RELEASE.md)
