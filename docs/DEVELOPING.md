# 开发指南

从仓库根目录运行命令。找不到根目录时执行 `git rev-parse --show-toplevel`。先看[工程规范](../AGENTS.md)，再按改动选择源码和验证范围。

[全项目架构](ARCHITECTURE.md) · [桌面构建](#桌面客户端) · [验证范围](#按改动选择验证) · [提交改动](../CONTRIBUTING.md) · [发布](RELEASE.md)

## 源码目录

| 要改什么 | 从哪里开始 | 如何看到变化 |
| --- | --- | --- |
| 登录页与主工作台 | [Login.json](../server/workbench/ui/Login.json)、[App.json](../server/workbench/ui/App.json)、[main.lua](../server/workbench/commands/main.lua) | 保存后检查当前窗口的页面、菜单和快捷键。登录布局在下次加载登录页时生效 |
| 原生窗口与控件 | [程序入口](../client/src/main.rs)、[工作台](../client/src/studio.rs)、[页面加载](../client/src/catalog.rs) | 重新编译桌面端 |
| 原生界面配方 | [界面配方](RECIPES.md)、[配方工程](../client/examples/ai_recipes/README.md) | 在 `client/` 运行 `cargo test --release --locked -p traaauth-recipes`，再运行 `python3 script/check-ai docs` |
| 管理请求和文件访问 | [remote.rs](../client/src/remote.rs)、[workspace.rs](../client/src/workspace.rs) | 用临时服务测试目标软件和对照软件 |
| 新软件默认值 | [工作台模板](../server/templates/ui/)、[Lua 和配置模板](../server/templates/) | 新建软件。启用过[定制模板](../server/README.md#服务器资源)时检查实际来源 |
| 已有软件 | `server/resources/<软件 ID>/` 下的 `ui/`、`backend/`、`config/` | 在测试软件中保存，查看原窗口或重发相同请求 |
| 服务端核心 | [启动](../server/src/init.lua)、[管理分派](../server/src/core/management.lua)、[公开操作](../server/src/apps.lua)、[运行环境](../server/src/core/runtime.lua)、[项目发布](../server/src/core/projects.lua)、[资源操作](../server/src/core/workspace.lua) | 重建镜像并重新部署 |
| 终端 | [C11 SDK](../sdk/c/README.md)、[Lua SDK](LUA-SDK.md) | 更新接入程序，测试登录到退出 |
| 安装与发布 | [安装器](../server/install.sh)、[启动脚本](../server/start.sh)、[运维工具](../server/deploy/)、[服务端打包](../scripts/package_server.sh)、[桌面打包](../scripts/package_desktop.py) | 从干净目录检查实际分发包 |

原生端的入口按职责划分。`studio.rs` 持有当前服务器、页面、数据槽和操作上下文；`studio/login.rs` 处理登录页与重新验证，`studio/session.rs` 处理快照、软件切换、维护和命令；`catalog.rs` 校验页面规范并整理导航；`studio/blocks.rs` 渲染通用组件、`studio/list.rs` 渲染条目列表和操作菜单，`studio/table.rs` 渲染表格、筛选和导出；`studio/forms.rs` 解析绑定、准备请求并执行表单、确认、批量与结果；`studio/explorer.rs` 管理资源工作区、草稿和传输；`studio/render.rs` 渲染标题栏、面包屑、侧栏、响应式断点和格式化，`studio/launcher.rs` 渲染「管理服务器」页的服务器切换。

授权判断写在软件业务 Lua 中，通过 `backend/main.lua` 注册。添加文件后要由对应入口引用。接口、事务和生效范围见[软件项目与接口](../server/API.md)。

## 桌面客户端

[工具链文件](../rust-toolchain.toml)固定 Rust 1.100、rustfmt 和 clippy。原生端只用语法着色器展示 Lua。命令和软件业务由服务端执行。

- Windows 使用 Git Bash、MSVC x64、Windows SDK 和 CMake，图形后端使用 D3D11。
- Linux 构建启用 X11。系统依赖清单见 [CI 工作流](../.github/workflows/ci.yml)的「安装 Linux 依赖」。
- macOS 使用原生后端，在 macOS 上构建和验证。当前发行工作流生成 Windows 单文件程序和 Linux 便携包。

```sh
cd client
cargo test --release --locked
cargo build --release --locked
cargo run --release --locked
```

前两条 Cargo 命令测试和构建，最后一条启动桌面端。只需连接测试服务时见[从源码启动](QUICK-START.md#从源码启动)。

## 按改动选择验证

服务端联调需要 Linux 或 WSL、Docker 和 Bash。先按[独立测试](../server/README.md#独立测试)准备镜像。下表中的套件名接在 `bash server/tests/live.sh` 后面，脚本按套件创建临时空库。

| 改动 | 套件或入口 | 关键结果 |
| --- | --- | --- |
| 原生界面、菜单、快捷键 | 桌面测试和构建，再运行无参数 `live.sh` | 首次启动与登录、管理软件、管理服务器、软件全部页面渲染、发卡与批量、导入预览、表单与内联设置、资源草稿、401 原地重新验证、切换服务器与断开。保存命令后同一操作只触发一次 |
| 软件项目、资源、诊断 | `workbench projects maintenance diagnostics` | 修改只影响目标项目，试加载失败保留可用实例 |
| 业务 Lua 沙箱 | `sandbox` | 指令和内存超限被拒绝，正常分配不受影响 |
| 范围与规模限额 | `limits` | public 输入 16 KiB、管理 256 KiB；public 20 万条指令、管理 600 万条指令的预算生效且超限回滚 |
| 数据、授权策略、管理操作 | `data activity manage management` | 原文冲突、分页、有效期、设备和并发上限 |
| 公开协议、Lua SDK | `hpke encrypted online duplex sdk-call sdk-timing throttle` | 登录、自动确认、错误、回调、断线与重登；登录握手令牌桶按来源与全局限速 |
| C11、协议互通 | [构建示例、CTest 和 sdk-c](../sdk/c/README.md#开发验证) | CTest 的 `lifecycle` 与 `protocol`（进程内假服务端：登录、续期、8 线程×16 并发、回调与回执、终态帧、on_stop）；CI 的 `sdk-c` job 自动运行；`sdk-c` 套件在可用服务端镜像中联调 |
| 安装与恢复 | [部署测试](RELEASE.md#构建服务端安装脚本) | 重启与独立恢复后，软件 ID、签名公钥和卡密一致 |
| 文档与分发 | [发布清单](RELEASE.md) | 按指定目录运行示例，在仓库和离线包分别检查目录、链接与校验和 |

### 窗口联调

`cargo test` 默认跳过需要真实窗口的测试。以下命令要求可用的图形会话。

```bash
TRAAUTH_TEST_HIDDEN=1 bash client/tests/live.sh
```

桌面入口转交 [server/tests/live.sh](../server/tests/live.sh) 创建临时空库，使用同一套挂载参数。隐藏模式可检查软件隔离、分栏保存、跨页选择和关闭释放。键盘焦点、读屏、系统输入和可见窗口日志跟踪仍需在目标平台实测。WSL 在 Windows 挂载目录下优先使用 `cargo.exe`，验证 Linux 时先确认运行的目标平台。

### 模板与存量项目

在空库先创建软件 A，修改临时模板，再创建软件 B。核对 A 的定制仍在、B 使用新模板。要验证动态生效，在 B 原窗口保存并观察变化，或向同一实例重发请求，再核对 A。

## 本地检查

根目录的 [Makefile](../Makefile) 和 CI 共用检查命令。工具版本以[工作流](../.github/workflows/ci.yml)为准。

CI 的 `server-test` 还会运行 `bash server/tests/live.sh deployment`，并校验 `scripts/package_server.sh` 生成的安装器和 `SHA256SUMS`，安装、备份恢复与发布打包回归在合并前即可发现。

| 命令 | 覆盖范围 |
| --- | --- |
| `make fmt clippy` | Rust 格式和静态检查 |
| `make lua-lint` | Luacheck 1.2.0、StyLua 2.7.0 |
| `make c-format` | clang-format 22.1.3 |
| `make typos` | 拼写检查 |
| `make lint` | 以上检查的合集 |
| `make test build` | 桌面发布模式测试和构建 |
| `make recipes` | 独立消费工程中的界面配方编译与交互测试 |
| `make msrv` | 当前工具链的全目标编译检查 |
| `make deny shear` | 依赖策略和未使用的直接依赖 |

只修改 `docs/`、Markdown 或 `LICENSE` 的 PR 会跳过构建类任务。F1 手册由 `server/workbench/ui/Manual.json` 定义。

### AI 辅助验收

[配方工程](../client/examples/ai_recipes/README.md)的源码作为 `client/` 工作区成员编译，发布到[界面配方](RECIPES.md)的片段由 `script/check-ai-recipes` 核对。[script/check-ai](../script/check-ai) 按改动范围运行验收检查：

| 配置 | 检查内容 |
| --- | --- |
| `python3 script/check-ai docs` | 配方片段与源码一致、脚本单元测试通过 |
| `python3 script/check-ai rust` | 配方交互测试、桌面端单元测试和发布构建 |
| `python3 script/check-ai lua` | Luacheck 与 StyLua（Linux 或 WSL） |
| `python3 script/check-ai all` | 以上全部 |

这些检查不代替实机视觉与读屏复核、临时空库联调套件，也不测量模型成功率。

## 实时通信验证与容量评估

[历史测量和限制](ENGINEERING.md#实时通信测量)记录短时回环测试的负载、延迟和适用范围。评估生产容量时，按实际网络、代理、业务和峰值并发重测。
