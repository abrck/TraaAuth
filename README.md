<p align="center">
  <img src="client/assets/traaauth.svg" width="96" alt="TraaAuth Logo">
</p>

<h1 align="center">TraaAuth</h1>

<p align="center"><strong>开源、自托管、完全可编辑的高性能在线软件授权系统</strong></p>

<p align="center">
  <a href="docs/QUICK-START.md"><strong>快速开始</strong></a> ·
  <a href="docs/EDITING-GUIDE.md">可编辑手册</a> ·
  <a href="docs/ARCHITECTURE.md">系统架构</a> ·
  <a href="server/API.md">接口参考</a> ·
  <a href="sdk/c/README.md">C11 SDK</a> ·
  <a href="https://github.com/abrck/TraaAuth/releases">下载</a>
</p>

将 TraaAuth 部署到你自己的 Linux 服务器，即可同时为多款软件提供低延迟在线授权。与传统写死后台的授权系统不同，**TraaAuth 为每款软件提供一套完全独立、可在线编辑、保存即热刷新生效的项目源码**（React 管理页面 + LuaJIT 业务规则 + 配置策略），无需重新打包或重启服务。

## 核心特色

- **每款软件完全可编辑，保存即生效**　创建软件时自动复制独立项目（`config.lua`、`backend/*.lua`、`ui/pages/*.tsx`、`resources/`）。在工作区资源管理器直接修改任意页面或授权 Lua 逻辑，后端沙箱试装通过即热替换、前端严格隔离沙箱原地热刷新，模板升级不影响已有定制项目。详见[软件可编辑手册](docs/EDITING-GUIDE.md)。
- **纯在线网络验证与清晰授权模型**　专注实时在线网络验证（不依赖离线签名证书）；采用 `User`（纯身份）`1 ── 0─N` `License`（唯一授权载体）模型，支持 `auth_mode`（`key` 卡密登录 / `password` 账号密码 / `mixed` 混合模式）与注册策略（`open` / `disabled` / `require_key`），提供 AuthN 短效令牌自助认领、严格同规格续期与预登录解绑；内置可定制卡种（规格与功能权益统一来源，`max_devices = 0` 不限设备）、换绑冷却与分级权限环境变量（`ctx.var()` 脚本直读 + SDK 按 `internal`/`auth`/`public` 受控读取）。
- **实时加密信道与纯在线防破解**　基于 Tarantool 3.9 + LuaJIT 内存事务引擎与 `traaauth/3`（Ed25519 + HPKE）长连接，支持在线会话持续续验、强制下线、加权模糊硬件指纹、环境风险拦截与随机心跳完整性证明。
- **桌面端与同源 WebUI 同源双端**　一套 React 19 + TypeScript + Tailwind CSS v4 + `shadcn/ui` + CodeMirror 6 源码同时构建 Electron 桌面端（Windows / macOS / Linux，`safeStorage` 加密多服务器多账户）与服务端托管同源 WebUI（`HttpOnly` Cookie 会话）。
- **RESTful 管理 API 与声明式权限**　管理接口按 `/api/auth/*`、`/api/system/*`、`/api/apps/*`、`/api/apps/:id/files/*` 清晰组织；成员支持软件白名单与 5 项能力权限，自定义管理动作由项目 `backend/main.lua` 导出 `permissions` 表声明（默认拒绝）。

## 五分钟快速启动

### 方式一：Docker Compose 一键启动（推荐本地试用与容器部署）

需要 Docker 与 Docker Compose（如需同时使用内置静态 WebUI，先构建前端产物）：

```bash
git clone https://github.com/abrck/TraaAuth.git
cd TraaAuth

# 可选：构建同源静态 WebUI 至 server/web/（只用桌面端或调用 API 可跳过）
make build-web

# 一键构建并后台启动（管理端 127.0.0.1:8080，公开授权 0.0.0.0:8081）
docker compose up -d --build
```

启动后打开浏览器访问 `http://127.0.0.1:8080`（或使用桌面端连接），首次访问将引导创建首个超级管理员账号。更多编排与环境变量见 [docker-compose.yml](docker-compose.yml) 与[服务端部署手册](server/README.md#docker-compose-一键启动)。

### 方式二：Linux 服务器一键安装（systemd + HTTPS）

在运行 systemd、已安装 Docker Engine 28+（公网管理另需 Certbot 5.4+ 与自动续期定时器）的 Linux 服务器上，核对校验和后运行发布安装脚本：

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
bash install.sh
```

按提示输入公网 IPv4 并确认，即可自动部署至 `/opt/traaauth` 并签发 HTTPS 管理证书。已有源码时可在仓库根目录运行 `bash server/install.sh`。详见[快速开始](docs/QUICK-START.md#安装服务端)。

## 接入你的软件

1. **初始化与建软件**　通过 WebUI 或[桌面管理端](docs/QUICK-START.md#连接并创建软件)创建首个超级管理员并新建软件。
2. **发测试卡与取凭据**　在「卡密管理」生成测试卡，在「软件设置」复制软件 ID、Ed25519 签名公钥与接入代码。
3. **集成 SDK**　使用 [C11 SDK](sdk/c/README.md)（纯单头文件 `traaauth.h`）连接授权端口，在受保护功能执行前检查 `traa_authorized(client)`。
4. **验证与上线**　完成登录、续验与远程断开验证后，按[公网授权指南](server/README.md#公网授权)配置 HTTPS 授权域名。

## 源码开发入口

```bash
# 安装前端依赖并启动 Electron 开发模式（热更新）
cd client && npm install && npm run dev

# 仓库根目录常用检查与构建（见 Makefile）
make typecheck     # TypeScript 严格检查
make test          # 构建页面沙箱并运行 Vitest 单元测试
make build         # 构建 Electron 桌面端
make build-web     # 构建同源静态 WebUI 至 server/web/
make lint          # typecheck + typos + lua-lint + c-format
```

服务端全量隔离测试运行在临时空库容器内（见 [开发指南](docs/DEVELOPING.md#按改动选择验证)）：

```bash
docker build -f server/Dockerfile -t traaauth:verification .
TRAAUTH_TEST_IMAGE=traaauth:verification bash server/tests/live.sh projects manage management
```

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [快速开始](docs/QUICK-START.md) | 从部署服务端、创建软件到接入 SDK 验证授权的完整流程 |
| [软件可编辑手册](docs/EDITING-GUIDE.md) | 编写 `config.lua`、`backend/main.lua`（含 `permissions`）与 `ui/pages/*.tsx` |
| [系统架构](docs/ARCHITECTURE.md) | 模块边界、数据归属、双端 `HostAdapter` 与安全沙箱设计 |
| [开发指南](docs/DEVELOPING.md) | 源码入口地图、本地联调与按改动选择最小测试套件 |
| [接口参考](server/API.md) | v2 RESTful 管理 API、Lua 沙箱 `ctx` 能力与 `traaauth/3` 终端协议 |
| [部署与运维](server/README.md) | Docker Compose、systemd 自动安装、反向代理、备份恢复与升级检查 |
| [架构决策记录](docs/adr/0001-fully-editable-app-projects.md) | 可编辑模型、RESTful + 声明式权限、双端 `HostAdapter`、统一身份与授权模型决策依据 |
| [参与贡献](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [更新日志](CHANGELOG.md) | PR 规范、漏洞私密披露流程与版本变更记录 |

## 开源许可

本项目以 [GNU AGPL-3.0](LICENSE) 许可协议开源。
