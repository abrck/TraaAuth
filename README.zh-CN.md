<p align="center">
  <img src="client/assets/traaauth.svg" width="88" alt="TraaAuth">
</p>

<h1 align="center">TraaAuth</h1>

<p align="center"><strong>开源、自托管、完全可编辑的高性能在线软件授权系统</strong></p>

<p align="center">
  <a href="README.md">English</a> · 简体中文
</p>

<p align="center">
  <a href="https://github.com/abrck/TraaAuth/releases"><img src="https://img.shields.io/github/v/release/abrck/TraaAuth?include_prereleases&label=Release&color=10b981" alt="Release"></a>
  <a href="https://github.com/abrck/TraaAuth/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/abrck/TraaAuth/ci.yml?branch=main&label=CI" alt="CI"></a>
  <a href="https://github.com/abrck/TraaAuth/pkgs/container/traaauth"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-2496ed?logo=docker&logoColor=white" alt="GHCR"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/abrck/TraaAuth?color=64748b" alt="License"></a>
</p>

TraaAuth 是基于 Tarantool 3.9 + LuaJIT 构建的自托管在线授权引擎。每款软件拥有独立、可在线编辑的项目源码（`config.lua`、LuaJIT 业务与钩子、React 页面），保存即热刷新生效，无需重打包或中断在线会话。

## 核心特性

- **每款软件完全可编辑** — 在工作区直接编辑 `config.lua`、`backend/*.lua`、`backend/hooks.lua` 与 `ui/pages/*.tsx`，Lua 保存前经候选沙箱试装后原子热切换。
- **企业级纯在线授权模型** — `User`（纯身份）`1 ── 0..N` `License`（唯一授权载体），天然支持卡密与账密共存、设备锁定 / 浮动并发 / 不限席位、抗漂移硬件指纹与单 IP 防爆破冷却。
- **高吞吐加密实时协议** — `traaauth/3`（Ed25519 公钥固定 + RFC 9180 HPKE + ChaCha20-Poly1305）搭配 LuaJIT 原生运行与环形事件总线，支持自动心跳续验与秒级踢下线。
- **桌面端与同源 WebUI 同源双端** — 一套 React 19 + TypeScript + `shadcn/ui` + CodeMirror 6 源码同时构建 Electron 桌面端（`safeStorage` 加密凭据）与启动 gzip 预压缩的同源 WebUI（`HttpOnly` Cookie）。
- **零依赖 C11 单头文件 SDK** — `sdk/c/include/traaauth.h` 覆盖 Windows / Linux / macOS / Android / iOS / BSD。

## 快速启动

```bash
mkdir -p traaauth && cd traaauth
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/docker-compose.yml
curl -fsSL https://github.com/abrck/TraaAuth/releases/latest/download/env.example -o .env
docker compose up -d
```

浏览器访问 `http://127.0.0.1:8080`，或从 [Releases](https://github.com/abrck/TraaAuth/releases) 下载桌面客户端连接（含多架构服务端镜像、全平台桌面安装包、`install.sh`、`TraaAuth-SDK.zip` 与 `SHA256SUMS`）。

## 文档导航

> 技术文档以精简英文为唯一真源，按分层组织避免重复与漂移。

| 层级 | 文档 | 内容 |
| --- | --- | --- |
| 指南 | [docs/deploy.md](docs/deploy.md) | Docker Compose、`install.sh`、`traaauth` CLI、反代配置、环境变量与备份恢复 |
| 指南 | [docs/editing.md](docs/editing.md) | 定制单款软件的 `config.lua`、`backend/hooks.lua`、`backend/main.lua` 与 `ui/pages/*.tsx` |
| 指南 | [sdk/c/README.md](sdk/c/README.md) | C11 单头文件 SDK 接入、API 速查与跨平台编译 |
| 参考 | [docs/api.md](docs/api.md) | REST v2 管理接口、Lua 沙箱 `ctx`、默认模板动作/选项与 `traaauth/3` 协议 |
| 开发 | [docs/developing.md](docs/developing.md) | 仓库架构、本地开发、验证矩阵与发版流程 |
| 项目 | [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md) | 贡献规范、漏洞私密披露与版本历史 |

## 开源许可

[GNU AGPL-3.0](LICENSE)
