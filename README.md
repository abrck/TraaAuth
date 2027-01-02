<p align="center">
  <img src="client/assets/traaauth.svg" width="88" alt="TraaAuth">
</p>

<h1 align="center">TraaAuth</h1>

<p align="center"><strong>Open-source, self-hosted, fully editable real-time software licensing server</strong></p>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/abrck/TraaAuth/releases"><img src="https://img.shields.io/github/v/release/abrck/TraaAuth?include_prereleases&label=Release&color=10b981" alt="Release"></a>
  <a href="https://github.com/abrck/TraaAuth/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/abrck/TraaAuth/ci.yml?branch=main&label=CI" alt="CI"></a>
  <a href="https://github.com/abrck/TraaAuth/pkgs/container/traaauth"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-2496ed?logo=docker&logoColor=white" alt="GHCR"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/abrck/TraaAuth?color=64748b" alt="License"></a>
</p>

TraaAuth is a self-hosted online licensing engine built on Tarantool 3.9 + LuaJIT. Every application owns an independent, live-editable project (`config.lua`, LuaJIT backend & hooks, React pages) that hot-reloads on save without rebuilding or interrupting active sessions.

## Highlights

- **Per-app live editing** — Edit `config.lua`, `backend/*.lua`, `backend/hooks.lua`, and `ui/pages/*.tsx` directly in the workspace with candidate validation before atomic hot-reload.
- **Unified licensing model** — `User` (identity) `1 ── 0..N` `License` (entitlement) supporting simultaneous key-only and account login, `node_locked` / `floating` / `unlimited` seats, drift-tolerant hardware fingerprinting, and per-IP brute-force lockout.
- **Encrypted real-time protocol** — `traaauth/3` (Ed25519 pinning + RFC 9180 HPKE + ChaCha20-Poly1305) over Tarantool LuaJIT and a ring-buffered session bus for heartbeat renewal and instant revocation.
- **Desktop + built-in WebUI** — One React 19 + TypeScript + `shadcn/ui` + CodeMirror 6 codebase builds the Electron desktop app (`safeStorage` credentials) and the pre-compressed same-origin WebUI (`HttpOnly` cookie).
- **Zero-dependency C11 SDK** — Single-header `sdk/c/include/traaauth.h` for Windows, Linux, macOS, Android, iOS, and BSD.

## Quick Start

```bash
mkdir -p traaauth && cd traaauth
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/docker-compose.yml
curl -fsSL https://github.com/abrck/TraaAuth/releases/latest/download/env.example -o .env
docker compose up -d
```

Open `http://127.0.0.1:8080` in your browser or connect with the desktop app from [Releases](https://github.com/abrck/TraaAuth/releases) (pre-built multi-arch server image, desktop installers, `install.sh`, and `TraaAuth-SDK.zip` with `SHA256SUMS`).

## Documentation

| Tier | Document | Scope |
| --- | --- | --- |
| Guide | [docs/deploy.md](docs/deploy.md) | Docker Compose, `install.sh`, `traaauth` CLI, reverse proxy, env vars, backup & restore |
| Guide | [docs/editing.md](docs/editing.md) | Customizing per-app `config.lua`, `backend/hooks.lua`, `backend/main.lua`, and `ui/pages/*.tsx` |
| Guide | [sdk/c/README.md](sdk/c/README.md) | Single-header C11 SDK integration, API summary, and cross-platform builds |
| Reference | [docs/api.md](docs/api.md) | REST v2 management API, Lua sandbox `ctx`, default actions/options, `traaauth/3` protocol |
| Development | [docs/developing.md](docs/developing.md) | Architecture layout, local dev, verification matrix, and release workflow |
| Project | [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md) | Contributing rules, security reporting, and version history |

## License

[GNU AGPL-3.0](LICENSE)
