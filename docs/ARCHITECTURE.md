# 全项目架构

TraaAuth 的核心契约是每款软件都拥有自己的项目、策略和数据。运营人员修改自定义页面或业务规则时，已有终端继续授权。桌面端、服务端和终端开发套件可以分别发布。

## 目录按职责组织

```text
client/                 Electron + React + TypeScript 桌面管理端
  src/main/             主进程窗口、偏好存储、HTTP/HTTPS 代理与原生文件对话窗
  src/preload/          最小化安全 IPC 桥（window.traaHost）
  src/renderer/         现代控制台、CodeMirror 6 IDE 与沙箱化自定义页面宿主
  src/shared/           前后端共享类型定义
  assets/               品牌资源
server/
  src/                  服务入口、管理与公开协议、存储和运行环境
  workbench/            主工作台登录配置（ui/Login.json）与工作台资源
  templates/            新软件的 ui/pages/、backend/ 和 config/
  overrides/ui/         开启维护模式后创建的定制模板覆盖
  resources/<id>/       运行时创建的独立软件项目
  deploy/               系统服务、反向代理、备份与恢复
  tests/                临时空库和部署联调
sdk/                    c/ 与 lua/ 终端开发套件
scripts/                服务端打包与版本校验
docs/                   使用、开发和发布手册
```

`client/` 是桌面端的唯一构建入口。维护模式将客户端与服务端源码挂载到 `/project`，管理端通过 `/client/` 查看和保存源码；保存返回 `client_build`，由目标平台构建并发布新桌面包。

`server/workbench/ui/Login.json` 定义服务器品牌名。新软件创建时复制 `ui/`（含 `ui/pages/`）、`backend/` 与 `config/` 模板；已有软件从自身项目加载，修改模板不影响已创建的软件。

## 运行边界

```text
Electron 桌面端 ── GET /api/login ── 只读品牌描述（{ brand }）
                └─ /api/manage ──── 管理入口 ─┬─ 服务器清单、日志、结构
                                              ├─ 主工作台 → 品牌配置与资源
                                              ├─ 维护 → 模板、核心、客户端源码
                                              └─ 软件 ID → 项目文件、自定义页、业务动作 ─┐
终端 Lua / C11 ─── /api/realtime ── 会话通道 → 公开动作、内部事件 ──────────────────────┤
                                                                                        ↓
                                                                      当前软件 Lua 与事务
                                                                       ├─ ctx.data 持久记录
                                                                       └─ ctx.live 限时状态
```

管理和公开监听器分开。管理令牌属于整台服务器，作用域请求头 `X-Traaauth-Software` 约束一次请求可以操作的对象。服务端拒绝跨范围路径。终端只持有公开接口所需的参数。

## 桌面管理端与自定义页面

桌面端基于 Electron + React + TypeScript + Tailwind CSS v4 + CodeMirror 6，支持 Windows、macOS 与 Linux：

- **凭据与安全边界**：主进程启用 `contextIsolation` 与 `sandbox`，已保存服务器列表与界面偏好保存在应用数据目录；管理令牌仅驻留进程内存，绝不写盘。启动参数 `--server` 优先于最近连接地址。
- **内置工作台**：内置完整的管理软件、服务器管理、运行日志、数据库结构、工作台资源、偏好设置，以及软件概览、卡密管理、在线会话、绑定设备、操作记录、终端接入、软件设置、IDE 资源编辑器、业务数据、业务模块调试与运行诊断页面。
- **沙箱化自定义页面**：每款软件可在项目 `ui/pages/` 目录下编写 `.tsx` / `.jsx` / `.html` 自定义页面（支持新增独立侧栏页或通过 `@replace` 替换内置页）。自定义页面运行在严格隔离的 `sandbox="allow-scripts"` iframe 中，仅通过 `window.traa` 受控 RPC 访问当前软件作用域，无法接触管理令牌或其它软件数据，保存源码即原地热刷新生效。

管理端使用 `traaauth/2` 协议，公开授权长连接使用 `traaauth/3` 协议。

## 数据和代码归属

| 唯一来源 | 写入者与生效点 | 失败和回退 |
| --- | --- | --- |
| `server/workbench/` | 管理员通过主工作台编辑 `ui/Login.json` 等资源 | 拒绝坏配置，保留原文 |
| `client/` | Electron + React + TypeScript 源码与品牌资源，由目标平台构建打包 | 恢复已审查的源码版本与配套安装包 |
| `server/templates/`、`server/overrides/ui/` | 创建软件时复制，定制模板优先 | 恢复模板只作用于下一次创建 |
| `server/resources/<id>/` | 独立的 `ui/pages/`、`backend/`、`config/`、`resources/`，按原文或标记提交 | 版本冲突返回 409 保留草稿；Lua 热加载失败保留上个运行版本 |
| Tarantool | 软件摘要用修订号，持久数据用软件 ID 和键，限时数据另有到期索引 | 操作失败回滚事务，成功后再通知会话；重启不恢复临时会话 |
| 桌面本机 | 程序、外观偏好、近期服务器列表和显式导出文件；管理令牌和未保存草稿只在进程内存 | 单窗口一次连接一台服务器，切换替换当前连接；关闭或断开前提示未保存草稿 |

## 模块与依赖

| 入口 | 负责的状态和操作 |
| --- | --- |
| [src/init.lua](../server/src/init.lua) | 初始化存储、密钥、模板和软件项目，随后开启独立的管理、公开监听器 |
| [core/management.lua](../server/src/core/management.lua) | 接收已认证管理请求，选定服务器、主工作台、维护或软件范围，检查修订号 |
| [core/workspace.lua](../server/src/core/workspace.lua) | 按范围选择资源根，协调 `tree`、`files`、`uploads` 与 `projects` |
| [core/projects.lua](../server/src/core/projects.lua) | 创建时复制模板，维护项目文件索引与变更通知；坏 Lua 仍可从编辑器打开修复 |
| [core/runtime.lua](../server/src/core/runtime.lua) | 发布通过校验的文件表，提供沙箱执行、诊断记录与会话唤醒 |
| [templates/backend/main.lua](../server/templates/backend/main.lua) | 组合公开、内部和管理动作（授权、会话、调用队列、卡密与概览） |
| [桌面宿主](../client/src/main/index.ts) | Electron 单窗口宿主、本地偏好、HTTP/HTTPS 管理请求代理与文件对话窗 |
| [终端](../sdk/) | Lua 和 C11 客户端持有各自的连接与回调，无管理入口和服务端核心依赖 |

[开发入口和最小验证范围](DEVELOPING.md) · [管理与终端协议](../server/API.md) · [发布步骤](RELEASE.md)
