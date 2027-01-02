# Architecture, Development & Release

## Repository Layout

```text
server/
  src/
    init.lua          Bootstrap, Tarantool box.cfg & dual listeners
    infra/            env, crypto (OpenSSL 3 EVP FFI), schema, throttle
    storage/          apps_store (cached), app_kv (KV/live/indexes), audit
    engine/           runtime (lazy txn), sandbox, files (fio), workspace, diagnostics
    realtime/         protocol (HPKE + framed AEAD), session_bus (ring), gateway
    admin/            auth (PBKDF2 + 5 capabilities), apps_service
    api/              server (declarative http.handle + libz gzip WebUI) & routes/
  templates/          Copied into server/resources/<id>/ when creating a new app
  deploy/             systemd unit, traaauth CLI, nginx.conf, backup/https scripts
  tests/              Isolated empty-DB live test runner (live.sh)
client/
  AGENTS.md           Frontend UI, shadcn/ui, HostAdapter & state rules
  src/main/           Electron main window, storage (safeStorage), Node httpProxy
  src/preload/        Minimal context-isolated IPC bridge (window.traaHost)
  src/renderer/src/   React 19 + shadcn/ui + CodeMirror 6 + HostAdapter (desktop/web)
  src/sandbox/        Isolated iframe runtime (runtime.tsx, bridge.ts, uiExports.ts)
  src/shared/         Types, URL/path/shortcut helpers & shared theme tokens
docs/                 Documentation & tier rules (docs/AGENTS.md)
sdk/c/                Zero-dependency single-header C11 SDK (traaauth.h)
scripts/              package_server.sh & release.py
```

## Core Boundaries

1. **Per-app editable projects**: Creating an app clones `server/templates/` into `server/resources/<id>/`. Template edits never overwrite existing apps.
2. **Lua-only authorization**: All licensing rules live in each app's `backend/*.lua` (never duplicated in client, SDK, or server core).
3. **Unified desktop & WebUI**: `client/` builds both Electron (`npm run build`) and same-origin WebUI (`npm run build:web` → `server/web/`). Host differences stay strictly inside `client/src/renderer/src/host/` (`HostAdapter`).
4. **Security boundaries**: Electron enforces `contextIsolation` + `sandbox` + `safeStorage` encrypted credentials; WebUI uses same-origin `HttpOnly` cookies; business pages run inside `sandbox="allow-scripts allow-forms"` iframes; server `permissions` is the sole authz authority.

## Local Development

**Prerequisites**: Node.js 22+, Docker Engine 24+, Bash, Python 3. Optional for full linting/SDK: Luacheck 1.2.0, StyLua 2.7.0, CMake, C11 compiler, `clang-format` 22.1.3.

```bash
# Start local server (management :8080, public :8081)
make compose-up
make compose-down

# Start Electron desktop app in dev mode (HMR)
cd client && npm install && npm run dev

# Common root Makefile targets
make typecheck   # Strict TS check (node + web + sandbox)
make test        # Build sandbox + Vitest unit tests
make build       # Build Electron desktop app
make build-web   # Build static WebUI into server/web/
make lint        # typecheck + typos + lua-lint + c-format
```

## Verification Matrix

Server live tests run in isolated temporary empty-DB containers (never touching production data):

```bash
export TRAAUTH_TEST_IMAGE=traaauth:verification
docker build -f server/Dockerfile -t "$TRAAUTH_TEST_IMAGE" .
bash server/tests/live.sh data activity diagnostics hpke sandbox limits \
  projects workbench manage management online encrypted shield throttle
```

| Change Area | Command / Suites |
| --- | --- |
| Client / WebUI / Sandbox | `cd client && npm run typecheck && npm test && npm run build && npm run build:web` |
| Workspace, hot-reload, diagnostics | `workbench projects diagnostics` |
| Lua sandbox & budgets | `sandbox limits` |
| KV, indexes, permissions, template flows | `data activity manage management` |
| Public `traaauth/3` protocol & rate limits | `hpke encrypted online shield throttle` |
| C11 SDK | `cmake -S sdk/c -B build/sdk && cmake --build build/sdk && ctest --test-dir build/sdk` + `TRAAUTH_TEST_C_DIR=... bash server/tests/live.sh sdk-c` |
| Installer, backup & restore | `bash server/tests/live.sh deployment` |

## Release

1. Add user-facing notes under `## [未发布]` in [`CHANGELOG.md`](../CHANGELOG.md), then bump versions:
   ```bash
   python3 scripts/release.py bump X.Y.Z
   ```
2. Run relevant build & test suites, commit, and push to `origin/main`.
3. Verify tag consistency and push the tag to trigger [`.github/workflows/release.yml`](../.github/workflows/release.yml):
   ```bash
   python3 scripts/release.py verify vX.Y.Z
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```
4. To package server installer & SDK locally:
   ```bash
   bash scripts/package_server.sh "$(git rev-parse HEAD)" build/server-release
   (cd build/server-release && sha256sum -c SHA256SUMS)
   ```

> **Base image pinning**: Both `FROM` lines in [`server/Dockerfile`](../server/Dockerfile) and [`server/run-container.sh`](../server/run-container.sh) pin `tarantool/tarantool:3.9.0` by RepoDigest. Update all three together when upgrading Tarantool.
