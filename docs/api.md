# API & Protocol Reference

TraaAuth exposes two isolated interfaces:

- **Management API (`traaauth/2`)** on port `8080` — RESTful JSON + built-in static WebUI (preloaded in memory, startup `libz` gzip for text assets `>= 1 KiB` with `-gz` ETag and `304 Not Modified`).
- **Public Licensing Channel (`traaauth/3`)** on port `8081` — `GET /api/realtime` upgraded to an Ed25519-pinned, HPKE-sealed, ChaCha20-Poly1305 bidirectional frame stream.

---

## Management REST API (`traaauth/2`)

- **Success**: HTTP `200`, `{ "protocol": "traaauth/2", "data": ... }`
- **Error**: HTTP `4xx` / `5xx`, `{ "error": "<message>" }`
- **Auth**: Either `Authorization: Bearer <token>` or same-origin `HttpOnly; SameSite=Strict` cookie `traa_session` (7-day TTL, auto-renewed past half-life).
- **Optimistic locking**: App writes accept `?revision=<n>`, `X-TraaAuth-Revision: <n>`, or body `revision`; mismatches return `409`.

### Auth ([`server/src/api/routes/auth.lua`](../server/src/api/routes/auth.lua))

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `GET /api/login` | None | `{ brand, needs_setup }` |
| `POST /api/auth/setup` | None (remote requires `setup_token`) | `{ username, password, setup_token? }`; empty DB only |
| `POST /api/auth/login` | None | `{ username, password }` → `{ token, expires_at, user }` + `Set-Cookie`; rate-limited 10 failures/min per IP (`429`) |
| `POST /api/auth/logout` | Session | Revokes token and clears cookie |
| `GET /api/auth/me` | Session | `{ user, needs_setup: false }` |

### System & Admins ([`server/src/api/routes/system.lua`](../server/src/api/routes/system.lua))

| Endpoint | Permission | Notes |
| --- | --- | --- |
| `GET /api/system/settings` | Any user | `{ brand }` |
| `PUT /api/system/settings` | `owner` | `{ brand }` (≤ 96 chars) |
| `GET /api/system/logs` | `owner` | `?after=` — persisted runtime logs (last 2,000) |
| `GET /api/system/audit` | `owner` | `?category=&actor=&from=&to=&limit=1..1000&after=` — security audit logs (last 10,000; categories: `auth`, `admin`, `app`, `system`) |
| `GET /api/system/signing-key` | Any user | `{ public_key }` (Base64 Ed25519 public key) |
| `POST /api/system/admins/password` | Any user | `{ current_password, new_password }` |
| `GET /api/system/admins` | `owner` | `{ items }` |
| `POST /api/system/admins` | `owner` | `{ username, password, role?, permissions? }` |
| `PUT /api/system/admins/:username` | `owner` | `{ enabled?, role?, password?, permissions? }` |
| `DELETE /api/system/admins/:username` | `owner` | Deletes member and revokes all sessions |

### Apps, Actions & Diagnostics ([`server/src/api/routes/apps.lua`](../server/src/api/routes/apps.lua))

| Endpoint | Permission | Notes |
| --- | --- | --- |
| `GET /api/apps` | Any user | `{ apps }` scoped to caller's access |
| `POST /api/apps` | `software_manage` | `{ name, settings? }` — clones `server/templates/` into `server/resources/<id>/` |
| `GET /api/apps/:id` | App access | App summary |
| `PUT /api/apps/:id` | `settings` | `{ name?, settings?, enabled?, revision? }` |
| `DELETE /api/apps/:id` | `software_manage` | Clears DB records/sessions; keeps project directory on disk |
| `POST /api/apps/:id/invoke/:action` | Project `permissions` | JSON object ≤ 256 KiB; invokes `manage[action]` |
| `GET /api/apps/:id/diagnostics` | `resources` | `{ items }` (last 50 groups, memory-only) |
| `DELETE /api/apps/:id/diagnostics` | `resources` | Clears diagnostics for this app |

### Workspace Files ([`server/src/api/routes/workspace.lua`](../server/src/api/routes/workspace.lua))

All file paths are prefixed with `/resources/<app-id>/`; directories end with `/`.

| Endpoint | Permission | Notes |
| --- | --- | --- |
| `GET /api/apps/:id/files` | App access | `?version=&include_ui=1` → `{ software, version, entries, stamps, project_error, ui_files? }` |
| `GET /api/apps/:id/files/content` | `resources` (read-only `ui/` for any app member) | `?path=&binary=1` → `{ text }` or Base64 `{ source }` |
| `PUT /api/apps/:id/files/content` | `resources` | `{ path, expected, source }` — `409` on conflict, `422` on Lua candidate validation failure |
| `POST /api/apps/:id/files` | `resources` | `{ parent, name, folder }` |
| `POST /api/apps/:id/files/move` | `resources` | `{ path, parent, name }` (validates Lua dependencies) |
| `DELETE /api/apps/:id/files` | `resources` | `?path=` or `{ path }` (`backend/`, `ui/`, `backend/main.lua`, `config.lua` are protected) |
| `POST /api/apps/:id/files/upload` | `resources` | `{ path, size, offset, source, transfer?, expected? }` (Base64 chunks ≤ 256 KiB decoded) |

**File limits**: General files ≤ 8 MiB, UI sources ≤ 512 KiB, loaded Lua modules ≤ 64 KiB; filenames ≤ 200 UTF-8 bytes, disallowing leading `.`/`id_`, trailing space/`.`, reserved characters, or `.pem`/`.key`/`.p12`/`.pfx` extensions.

---

## Lua Sandbox & `ctx` Runtime ([`server/src/engine/runtime.lua`](../server/src/engine/runtime.lua))

- **Execution model**: Each call runs in an isolated, whitelisted LuaJIT environment with lazy Tarantool transactions (`box.atomic` starts on first write; read-only calls incur zero transaction overhead). Raising an error or calling `ctx.reject(4xx, msg)` rolls back all persistent and live writes.
- **Budgets**:
  - Default runtime uses native LuaJIT JIT + Tarantool `fiber.set_slice` (4s on `manage`).
  - Pre-save candidate validation (and runtime when `TRAAUTH_STRICT_SANDBOX=1`) enforces instruction caps (`200k` for `public`/`internal`/validation, `6M` for `manage`) and `16 MiB` Lua heap delta.
  - Input ≤ 16 KiB (`public`/`internal`) or ≤ 256 KiB (`manage`); result ≤ 64 KiB finite UTF-8 JSON (no `NaN`/`Infinity`).
  - Pattern functions (`find`, `match`, `gmatch`, `gsub`) cap patterns at 256 bytes, ≤ 6 unbounded repeats (`*`, `+`, `-`), and ≤ 8 `?` quantifiers (`plain = true` is unrestricted).
- **Declarative permissions (`permissions`)**: Exported by `backend/main.lua`, **default deny** for non-owners. Allowed values: `"public"`, `"owner"`, single capability (`"licenses"`, `"sessions"`, `"settings"`, `"resources"`, `"software_manage"`), `"licenses_or_sessions"`, or an array of capabilities (any match passes).

### `ctx` Reference

| Member | Description |
| --- | --- |
| `ctx.id`, `ctx.name`, `ctx.scope`, `ctx.action`, `ctx.settings` | App ID/name, `"public"`/`"manage"`/`"internal"`, action name, validated settings table |
| `ctx.input`, `ctx.session`, `ctx.client`, `ctx.operator` | Request JSON table, terminal session ID, `{ ip }`, `{ id, username, role }` (`manage` only) |
| `ctx.now`, `ctx.public_key` | Server Unix timestamp (seconds), Base64 Ed25519 signing public key |
| `ctx.reject(status, message)` | Abort and roll back transaction, returning `4xx` and message |
| `ctx.notify(session_id, wait?)` | Wake an online session after commit (optional next verify wait seconds) |
| `ctx.read_resource(rel_path)` | Read an indexed text file from the app project (≤ 512 KiB) |
| `ctx.var(key)`, `ctx.vars()` | Read enabled app environment variables (all scopes: `internal`, `auth`, `public`) |
| `ctx.random()`, `ctx.random_bytes()` | 32 random bytes as 64-char hex or raw binary string |
| `ctx.sha256(s)`, `ctx.hmac_sha256(key, s)` | SHA-256 / HMAC-SHA256 hex digests |
| `ctx.hash_password(pw, salt)`, `ctx.verify_password(pw, salt, hash)` | PBKDF2-HMAC-SHA256 (100,000 iterations, non-blocking COIO outside txns) + constant-time verify |
| `ctx.json_size(v)`, `ctx.json_object()` | Encoded JSON byte size; empty table serialized as `{}` |
| `ctx.data` | Persistent KV: `get`, `set`, `delete`, `get_many` (≤ 20 keys), `page(prefix, after)` (≤ 20 rows), `version()`; native secondary indexes: `index_put`, `index_delete`, `index_clear_doc`, `index_count`, `index_query(name, prefix, after?, exact?)` |
| `ctx.live` | TTL volatile storage (Tarantool native `any`): `get`, `set(k, v, ttl, on_reject?)`, `delete(k, on_reject?)`, `get_many`, `page`, `count`, `counts(first, last)`, `delete_prefix`. Passing `on_reject = true` (≤ 4 ops/call) commits even after a `4xx` `ctx.reject` rollback (used for rate-limit counters & session cleanup). |

---

## Default Template Behavior

Applies to newly created apps ([`server/templates/`](../server/templates/)). Existing apps use their own `config.lua` and `backend/*.lua`.

### Default `config.lua` Options ([`server/templates/config.lua`](../server/templates/config.lua))

| Option | Default | Range / Values |
| --- | --- | --- |
| `description` | `""` | ≤ 500 chars |
| `register_policy` | `"open"` | `"open"` \| `"require_key"` \| `"disabled"` |
| `verify_interval` / `session_timeout` | `10` / `30` | `1–86399` / `5–86400` seconds (`verify_interval < session_timeout`); changing resets sessions |
| `unbind_policy` / `unbind_hours` / `unbind_cooldown_hours` | `"clear"` / `1` / `0` | `clear` \| `reset` \| `add` \| `subtract`; `1–876000` h; `0–8760` h |
| `fuzzy_device_threshold` | `0.7` | `0.5–1.0` weighted hardware fingerprint similarity (`board=35`, `machine_guid=30`, `disk=25`, `tpm=35`, `cpu=10`; ≥ 2 common factors, ≥ 1 anchor, immutable baseline + max 1 drift) |
| `max_auth_failures` / `auth_lock_seconds` | `15` / `300` | `0–1000` (`0` disables per-IP brute-force lockout) / `10–86400` s |

### Default Management Actions ([`server/templates/backend/main.lua`](../server/templates/backend/main.lua))

| Actions | Permission | Summary |
| --- | --- | --- |
| `dashboard` | `public` | Range/trend aggregation (`days` 1–365, `from`, `to`, `offset` -720..840) |
| `licenses`, `issue`, `issue_many`, `edit_license`, `assign_member`, `remove_member`, `freeze`, `thaw`, `ban`, `unban`, `revoke` | `licenses` | License CRUD, batch issue (≤ 100), batch edit, permanent/renewal, team sharing (`max_users`), status transitions |
| `card_types`, `save_card_type`, `toggle_card_type`, `delete_card_type` | `licenses` | Card-type specs (≤ 100): duration, `seat_mode` (`node_locked` \| `floating` \| `unlimited`), `max_devices`, `require_user`, entitlements, real-time `license_count` |
| `users`, `user_detail`, `create_user`, `edit_user`, `user_ban`, `user_unban`, `delete_user` | `licenses` | Pure-identity users (`User 1..N License`), optional atomic issue on create, cascade/unlink on delete |
| `sessions`, `disconnect`, `devices`, `unbind` | `sessions` | Online/recent sessions (filterable by `license`), single/per-card disconnect, bound device list & unbind |
| `vars_list`, `vars_set`, `vars_toggle`, `vars_delete`, `policy_defaults` | `settings` | App env vars (≤ 100, scopes `internal`/`auth`/`public`) and `config.lua` timing defaults |

---

## Public `traaauth/3` Terminal Protocol

Clients connect to `GET /api/realtime` (`Upgrade: traaauth/3`), verify the server's Ed25519-signed ephemeral X25519 offer, and send an HPKE-sealed login/preauth envelope (`id = 0`). Subsequent requests use positive integer `id`s over ChaCha20-Poly1305 frames. Server-initiated terminations emit `{ type: "closed", status: 401|403|404, error }` before closing TCP.

| Public Action | Input | Result |
| --- | --- | --- |
| `authenticate` | Pre-auth: `{ username, password }` | `{ auth_token, expires_in: 300, user, licenses }` (8 failures / 300s → `429`) |
| `login` | Key `{ key, device?, device_factors? }` or Account `{ auth_token \| username+password, license_id?, device?, device_factors? }` | `{ valid_for, method, seat_mode, expires?, license_id?, card_type_id?, entitlements?, username?, owner?, role? }` |
| `register` | Pre-auth: `{ username, password, key?, device? }` | `{ registered: true, id, username, license? }` (10 / 3600s per IP → `429`) |
| `claim_license` | `{ key, auth_token? }` | Binds an unused unowned key to the user (`{ license }`) |
| `renew_license` | `{ license_id, key, auth_token? }` | Extends a license with an unused key of the **same `card_type_id`** (`409` otherwise) |
| `assign_member` / `remove_member` | `{ license_id, username, auth_token? }` | Owner manages team members (`max_users` enforced; removal disconnects only that member) |
| `change_password` | `{ current_password, new_password, auth_token? }` | `{ changed: true }`; increments `token_version` and disconnects active sessions |
| `unbind` | `{ auth_token, license_id, device }` or logged-in `{ device? }` | `{ unbound: true, remaining }` |
| `vars` | `{ key? }` (pre-auth or logged-in) | Unauthenticated reads `public` vars; authenticated reads `public` + `auth` (`internal` is Lua-only) |
| `confirm` | `{ challenge }` | `{ valid_for }` (heartbeat renewal) |
| `logout` | `{}` | `{ logged_out: true }` |
