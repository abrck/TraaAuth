<p align="center">
  <img src="client/assets/traaauth.svg" width="96" alt="TraaAuth Logo">
</p>

<h1 align="center">TraaAuth</h1>

<p align="center"><strong>开源、自托管、完全可编辑的高性能在线软件授权系统</strong></p>

<p align="center">
  <a href="https://github.com/abrck/TraaAuth/releases"><img src="https://img.shields.io/github/v/release/abrck/TraaAuth?include_prereleases&label=Release&color=10b981" alt="Release"></a>
  <a href="https://github.com/abrck/TraaAuth/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/abrck/TraaAuth/ci.yml?branch=main&label=CI" alt="CI"></a>
  <a href="https://github.com/abrck/TraaAuth/pkgs/container/traaauth"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-2496ed?logo=docker&logoColor=white" alt="GHCR Image"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/abrck/TraaAuth?color=64748b" alt="License"></a>
</p>

<p align="center">
  <a href="#快速部署"><strong>快速部署</strong></a> ·
  <a href="#下载与发布物">下载发布物</a> ·
  <a href="docs/QUICK-START.md">快速开始</a> ·
  <a href="docs/EDITING-GUIDE.md">可编辑手册</a> ·
  <a href="server/API.md">接口参考</a> ·
  <a href="sdk/c/README.md">C11 SDK</a>
</p>

将 TraaAuth 部署到你自己的 Linux 服务器，即可同时为多款软件提供低延迟实时在线授权。与传统写死后台的授权系统不同，**TraaAuth 为每款软件提供一套完全独立、可在线编辑、保存即热刷新生效的项目源码**（React 管理页面 + LuaJIT 业务规则与声明式钩子 + 配置策略），无需重新打包或重启服务。

---

## 核心特色

- **每款软件完全可编辑，保存即生效**　创建软件时自动复制独立项目（`config.lua`、`backend/*.lua`、`ui/pages/*.tsx`、`resources/`）。内置 `backend/hooks.lua` 声明式动作钩子（`public`/`manage` 的 `before`/`after` 洋葱拦截链，同事务原子回滚），在工作区资源管理器保存后经候选沙箱试装即热替换，失败返回 422 且不中断线上会话。详见[可编辑手册](docs/EDITING-GUIDE.md)。
- **企业级纯在线授权模型**　采用 `User`（纯身份）`1 ── 0─N` `License`（唯一授权载体）模型，每款软件天然同时支持**卡密直登**与**账号密码登录**（无全局互斥模式切换死锁），通过卡种/单卡级 `require_user`（仅限账号使用）与软件级 `register_policy`（`open`/`require_key`/`disabled`）自由组合；**卡种**专注定义套餐档位（时长、设备锁定/浮动并发/不限席位、功能权益单一来源），**卡密侧**独立控制前缀、随机长度、自助解绑次数、团队共享成员上限（`max_users`）与批次备注。
- **实时加密信道与纯在线防破解**　基于 Tarantool 3.9 + LuaJIT 内存事务引擎与 `traaauth/3`（Ed25519 验签 + HPKE 密封登录 + 双向 ChaCha20-Poly1305 帧加密）长连接，支持短租约持续心跳续验、秒级踢下线、加权模糊硬件指纹、VM/调试器/Hook 环境风控与随机代码区间完整性抽检。
- **桌面端与同源 WebUI 同源双端**　一套 React 19 + TypeScript + Tailwind CSS v4 + `shadcn/ui` + CodeMirror 6 源码同时构建 Electron 桌面端（Windows / macOS / Linux，`safeStorage` 加密多服务器多账户）与内置同源静态 WebUI（`HttpOnly` Cookie 会话）。
- **零依赖 C11 单头文件 SDK**　`sdk/c/include/traaauth.h` 覆盖 Windows / Linux / macOS / Android / iOS / BSD，零外部依赖，自带硬件指纹、内存擦除、密钥拆片、心跳完整性回调与内置 JSON 解析助手。

---

## 下载与发布物

所有正式版本的安装包、镜像与校验和均由 GitHub Actions 自动构建并附带 `SHA256SUMS` 与 Sigstore 溯源签名，前往 **[GitHub Releases](https://github.com/abrck/TraaAuth/releases)** 下载：

| 类别 | 产物 | 说明 |
| --- | --- | --- |
| **服务端镜像（推荐）** | `ghcr.io/abrck/traaauth:latest` | 多架构（`linux/amd64` / `linux/arm64`），已内置服务端、默认模板与同源静态 WebUI，拉取即用 |
| **Linux 安装脚本** | `install.sh` + `docker-compose.yml` + `.env.example` | 交互自定义端口、初始化超级管理员密码、支持反代/域名 HTTPS/IP HTTPS 与 `traaauth` 运维 CLI |
| **Windows 桌面端** | `TraaAuth-*.exe`（安装版 & 便携版） | 支持多服务器多账户切换、`safeStorage` 加密凭据 |
| **macOS 桌面端** | `TraaAuth-*.dmg` | Apple Silicon / Intel |
| **Linux 桌面端** | `TraaAuth-*.AppImage` / `*.deb` | 免安装运行或 Debian/Ubuntu 安装 |
| **终端开发套件** | `TraaAuth-SDK.zip` | 纯 C11 单头文件 SDK、CMake 工程与完整登录/防破解示例 |

---

## 快速部署

### 方式一：Docker Compose 10 秒启动（推荐，预构建镜像内置 WebUI）

无需克隆整仓，也无需安装 Node.js 或现场编译。仅需下载编排文件并配置端口：

```bash
mkdir -p traaauth && cd traaauth
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/docker-compose.yml
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/.env.example
cp .env.example .env
# 按需修改 .env 中的 TRAAUTH_PORT（管理端口）与 TRAAUTH_PUBLIC_PORT（授权端口）
docker compose up -d
```

启动后打开浏览器访问 `http://127.0.0.1:<管理端口>`（默认 `8080`），或用桌面端连接。
若在空库状态下通过**非本机公网地址**首次初始化管理员，请运行 `docker logs traaauth` 复制启动日志中打印的一次性 **Setup Token**（或在 `.env` 中提前通过 `TRAAUTH_ADMIN_USER` / `TRAAUTH_ADMIN_PASS_FILE` 预初始化），防止公网抢注。

> 从源码仓库本地构建时，在仓库根目录直接运行 `docker compose up -d --build`（三阶段 `Dockerfile` 自动构建内置 WebUI）。

### 方式二：Linux 一键交互式安装（systemd + 运维 CLI）

在运行 systemd、已安装 Docker Engine 24+ 的 Linux 服务器上，核对校验和后运行交互式安装器：

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
bash install.sh
```

安装向导将逐步引导完成：
1. **自定义本机管理端口与终端授权端口**（自动检测端口冲突并推荐空闲端口，不强制写死 `8080`/`8081`）；
2. **选择网络暴露方式**：仅本机/已有反代（兼容 Nginx / Caddy / 1Panel / Cloudflare）、管理域名自动 HTTPS（支持自定义端口）、或公网 IPv4 自动 HTTPS；
3. **设置初始超级管理员账号与强密码**（隐藏输入或回车自动生成 20 位高熵随机密码，安装时即通过本机回环完成初始化，密码绝不写入环境变量或配置文件）；
4. **注册 `sudo traaauth` 运维 CLI**：支持 `info`、`logs`、`reset-password`（忘密重置）、`port`（改端口）、`update`（自动备份升级）、`backup`/`restore`、`https` 与 `uninstall`。

---

## 安全部署基线

- **管理面与授权面严格分离**：管理端口默认仅绑定 `127.0.0.1`，公网访问务必通过 Nginx / Caddy 反代 TLS 并建议限制来源 IP，**切勿将管理端口明文暴露在公网**；终端 SDK 仅连接公开授权端口（`/api/realtime`）。
- **防首次初始化抢注**：推荐使用一键安装脚本在部署阶段直接完成初始化；若用 Docker 手动部署且未预配置管理员，非本机地址调用 `/api/auth/setup` 必须提供启动日志中的一次性 `Setup Token`。
- **凭据最小暴露**：Docker 部署预初始化管理员时推荐使用 `TRAAUTH_ADMIN_PASS_FILE`（挂载临时文件或 Docker Secret）替代明文环境变量。
- **定期备份与保留签名身份**：迁机或恢复务必保留 `/data` 目录（含服务端 Ed25519 签名私钥），避免已分发客户端验签失败。详见[服务端部署手册](server/README.md)。

---

## 接入你的软件

1. **创建软件与卡种**　登录 WebUI 或桌面端新建软件，按需在「卡密管理 → 卡种管理」配置时长、席位模式与功能权益。
2. **生成测试卡密**　在「卡密管理」点「生成卡密」（可自定义前缀、随机长度、解绑次数与成员上限），并在右键「软件设置 → SDK 接入」复制软件 ID、Ed25519 签名公钥与接入代码。
3. **集成 C11 SDK**　引入单头文件 [traaauth.h](sdk/c/README.md)，登录建立 `traaauth/3` 长连接并在核心功能前校验 `traa_authorized(client)`（O(1) 无锁本地租约检查，后台自动心跳续验与秒级下线回调）。

---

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

服务端全量隔离测试运行在临时空库容器内（见[开发指南](docs/DEVELOPING.md#按改动选择验证)）：

```bash
docker build -f server/Dockerfile -t traaauth:verification .
TRAAUTH_TEST_IMAGE=traaauth:verification bash server/tests/live.sh data sandbox projects manage management online shield limits activity
```

---

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [快速开始](docs/QUICK-START.md) | 从部署服务端、创建软件到接入 SDK 验证授权的完整流程 |
| [软件可编辑手册](docs/EDITING-GUIDE.md) | 编写 `config.lua`、`backend/main.lua`、`backend/hooks.lua` 与 `ui/pages/*.tsx` |
| [系统架构](docs/ARCHITECTURE.md) | 模块边界、数据归属、双端 `HostAdapter` 与安全沙箱设计 |
| [开发指南](docs/DEVELOPING.md) | 源码入口地图、本地联调与按改动选择最小测试套件 |
| [接口参考](server/API.md) | v2 RESTful 管理 API、Lua 沙箱 `ctx` 能力与 `traaauth/3` 终端协议 |
| [部署与运维](server/README.md) | Docker Compose、systemd 自动安装、反向代理、备份恢复与升级检查 |
| [发布指南](docs/RELEASE.md) | 版本号升级、发布前检查、GHCR 镜像与 GitHub Release 校验 |
| [参与贡献](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [更新日志](CHANGELOG.md) | PR 规范、漏洞私密披露流程与版本变更记录 |

## 开源许可

本项目以 [GNU AGPL-3.0](LICENSE) 许可协议开源。
