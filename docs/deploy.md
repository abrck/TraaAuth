# Deployment & Operations

TraaAuth runs on Linux (Tarantool 3.9 + LuaJIT) with two strictly separated listeners:

| Listener | Default Bind | Purpose |
| --- | --- | --- |
| Management & WebUI | `127.0.0.1:8080` | REST v2 API (`/api/*`) and built-in gzip WebUI. **Never expose plaintext to the internet.** |
| Public Licensing | `0.0.0.0:8081` | `/health` and `GET /api/realtime` (`traaauth/3` encrypted channel for SDK clients). |

## Docker Compose (Recommended)

Requires Docker Engine 24+ with Compose v2. The official image (`ghcr.io/abrck/traaauth:latest`, `linux/amd64` & `linux/arm64`) includes the server, default templates, and built-in WebUI.

```bash
mkdir -p traaauth && cd traaauth
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/docker-compose.yml
curl -fsSL https://github.com/abrck/TraaAuth/releases/latest/download/env.example -o .env
# Edit .env to customize ports or credentials if needed
docker compose up -d
```

- Open `http://127.0.0.1:8080` (or your configured `TRAAUTH_PORT`) to create the first owner account.
- When initializing an empty database from a non-loopback address, copy the one-time **Setup Token** printed in `docker logs traaauth` (or pre-seed via `TRAAUTH_ADMIN_USER` + `TRAAUTH_ADMIN_PASS_FILE`).
- To build locally from a source checkout: `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build` (or `make compose-up`; the multi-stage [`server/Dockerfile`](../server/Dockerfile) builds the WebUI automatically).

## Linux Interactive Installer (systemd)

On a systemd Linux host with Docker Engine 24+:

```bash
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/install.sh
curl -fsSLO https://github.com/abrck/TraaAuth/releases/latest/download/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
bash install.sh
```

The installer interactively configures management/public ports (with conflict detection), exposure mode (local/existing proxy, domain HTTPS, or IPv4 HTTPS via Nginx + Certbot), initializes the owner account over loopback without writing plaintext passwords to disk, and registers `/usr/local/bin/traaauth` under `/opt/traaauth` (dedicated `traaauth` user).

From a source checkout, run `bash server/install.sh --check` and `bash server/install.sh` (pass `--local` to skip HTTPS proxy setup).

### `traaauth` CLI Commands

| Command | Description |
| --- | --- |
| `sudo traaauth info` / `status` | Show ports, service status, and endpoints |
| `sudo traaauth logs [N]` | Show the last `N` systemd log lines (default 50) |
| `sudo traaauth start` / `stop` / `restart` | Control `traaauth.service` |
| `sudo traaauth reset-password` | Reset an administrator password offline |
| `sudo traaauth port` | Change management or public ports |
| `sudo traaauth update [tag]` | Back up and upgrade to the target release (default `latest`) |
| `sudo traaauth backup [file.tar.gz]` | Stop service, archive data/projects/image, and restart |
| `sudo traaauth restore <archive> <new-dir>` | Unpack a backup into a non-existent directory |
| `sudo traaauth https <domain> [--preview]` | Configure Nginx + Certbot TLS (`--manage-ip <ipv4>` for IP HTTPS) |
| `sudo traaauth uninstall` | Remove systemd unit, CLI, and container (optionally preserving data backup) |

## Manual Source Run

From the repository root (Linux with `docker info` access):

```bash
sh server/start.sh              # Build from source and start container "traaauth"
sh server/start.sh --offline    # Start from a saved offline image
sh server/start.sh --foreground # Attach to container logs
```

For live source mounting without rebuilding the image, run `sh server/run-container.sh` inside `server/`.

## Reverse Proxy & Public Exposure

Reference Nginx config: [`server/deploy/nginx.conf`](../server/deploy/nginx.conf).

- **Management endpoint (`8080`)**: Always place behind HTTPS (Nginx / Caddy / 1Panel) and restrict source IPs. Forward `Authorization`, `X-TraaAuth-Revision`, and `X-Forwarded-Proto`.
- **Public licensing endpoint (`8081`)**: The C11 SDK connects via `http://<host>:<port>` and upgrades to `traaauth/3` (which provides Ed25519 pinning, HPKE handshake, and ChaCha20-Poly1305 encryption natively without TLS libraries). Either expose the public port directly or forward `GET /api/realtime` over HTTP/1.1 with `Upgrade: traaauth/3`, `Connection: Upgrade`, and `X-Real-IP`.
- **Trusted proxy**: Set `TRAAUTH_TRUSTED_PROXY` to the proxy IP(s) so both management and public rate limiters trust `X-Real-IP`.

## Environment Variables

Configure via `.env` (Docker Compose) or `/opt/traaauth/service.env` (systemd). Recreate the container after changes.

### Network & Paths

| Variable | Default | Description |
| --- | --- | --- |
| `TRAAUTH_HOST` / `TRAAUTH_PORT` | `127.0.0.1` / `8080` | Container management listen address and port |
| `TRAAUTH_PUBLIC_HOST` / `TRAAUTH_PUBLIC_PORT` | `127.0.0.1` / `8081` | Container public licensing listen address and port |
| `TRAAUTH_BIND` / `TRAAUTH_PUBLIC_BIND` | `127.0.0.1` / `0.0.0.0` | Host bind addresses in `docker-compose.yml` |
| `TRAAUTH_DATA` | `data` (`/data` in Docker) | Tarantool WAL/snapshot and Ed25519 signing identity directory |
| `TRAAUTH_WEB_DIR` | `web` | Built static WebUI directory (auto-preloaded & gzip-compressed at startup) |

### Bootstrap, Security & Recovery

| Variable | Default | Description |
| --- | --- | --- |
| `TRAAUTH_ADMIN_USER` | unset | Auto-create owner username on empty database |
| `TRAAUTH_ADMIN_PASS` / `TRAAUTH_ADMIN_PASS_FILE` | unset | Owner password (prefer `_FILE` to avoid exposing secrets in `docker inspect`) |
| `TRAAUTH_SETUP_TOKEN` / `TRAAUTH_SETUP_TOKEN_FILE` | random on empty DB | Override one-time remote setup token |
| `TRAAUTH_RESET_USER` / `TRAAUTH_RESET_PASS` / `TRAAUTH_RESET_PASS_FILE` | unset | One-shot password reset on startup, then exits |
| `TRAAUTH_STRICT_SANDBOX` | `0` | Set `1` to enforce instruction/16 MiB heap hooks on every runtime call (pre-save validation is always strict) |

### Proxy, Rate Limits & High-Concurrency Tuning

| Variable | Default | Range / Format | Description |
| --- | --- | --- | --- |
| `TRAAUTH_TRUSTED_PROXY` | unset | Comma/space-separated IPs | Trusted reverse proxy IPs for `X-Real-IP` |
| `TRAAUTH_LOGIN_LIMIT` | `256/20` | `<burst>/<rate>` | Per-IP login handshake token bucket |
| `TRAAUTH_LOGIN_GLOBAL_LIMIT` | `1000/100` | `<burst>/<rate>` | Global login handshake token bucket |
| `TRAAUTH_LOGIN_WINDOW_MAX` | `65536` | `1024–1000000` | Replay-protection key table cap per 30s window |
| `TRAAUTH_APP_THREADS` | `4` | `1–64` | Tarantool `app_threads` for public `traaauth/3` I/O |
| `TRAAUTH_NET_MSG_MAX` | `16384` | `1024–262144` | Tarantool `net_msg_max` concurrency ceiling |
| `TRAAUTH_MEMTX_MEMORY` | Tarantool default (256 MiB) | `64–131072` (MiB) | Memtx arena limit (increase for 10k–100k concurrent sessions) |
| `TRAAUTH_WAL_MODE` | `fsync` | `fsync` \| `write` | Durability mode (`write` trades sub-second power-loss window for burst login speed) |

## Backup, Restore & Upgrade

> **Critical**: `/data` contains the server's Ed25519 signing private key and license records. Always back up `/data` and `/work/resources` together, encrypt archives off-site, and preserve the signing identity when migrating hosts (otherwise existing SDK clients fail signature verification).

1. **Create backup**: `sudo traaauth backup /opt/traaauth-backup.tar.gz` (or back up the `traaauth_data` and `traaauth_resources` Docker volumes while stopped).
2. **Verify restore in a clean directory**:
   ```bash
   sudo traaauth restore /opt/traaauth-backup.tar.gz /opt/traaauth-check
   ```
   Verify app IDs, signing public key (`GET /api/system/signing-key`), licenses, and logins before switching traffic.
3. **Troubleshooting**: Check `sudo traaauth logs` or `docker logs traaauth`. System runtime logs (last 2,000) and security audit logs (last 10,000, CSV/JSON export) are available in **Settings → Logs**; per-app Lua errors are recorded in each app's **Diagnostics** view (last 50 groups, cleared on restart, inputs redacted).
