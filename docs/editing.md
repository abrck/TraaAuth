# Editing App Projects

Every app created in TraaAuth receives an independent copy of [`server/templates/`](../server/templates/) under `server/resources/<app-id>/`. Template changes only affect new apps—existing apps are never overwritten. Edits saved in the built-in **Resources** workspace hot-reload immediately without restarting the server.

## Project Structure

```text
server/resources/<app-id>/
├── config.lua                 Default options, settings() validator, before_manage(ctx) policy
├── backend/
│   ├── main.lua               Entry point returning manage, permissions, hooks, public, internal
│   ├── hooks.lua              Declarative before/after action hooks (recommended extension point)
│   ├── auth.lua               Login & unbind flows
│   ├── heartbeat.lua          Verify challenge push & confirm renewal
│   ├── dashboard.lua          Overview KPI & time-series aggregation
│   ├── licenses.lua           License listing, status transitions & unbind
│   ├── issuance.lua           Batch key generation & editing
│   ├── card_types.lua         Card-type specs & entitlements
│   ├── users.lua              Account AuthN, claim/renew & team members
│   ├── sessions.lua           Online session lifecycle
│   ├── devices.lua            Bound device listing
│   ├── entitlement.lua        Shared license inspection & device binding checks
│   ├── fingerprint.lua        Weighted drift-tolerant hardware fingerprint matching
│   ├── ratelimit.lua          Per-IP / per-user sliding window & lockout
│   ├── vars.lua               App environment variables (internal / auth / public)
│   └── validate.lua           Shared input & property validators
├── ui/
│   ├── pages/*.tsx|jsx        Each file becomes a sidebar page in this app's workspace
│   ├── components/            Shared React components (relative import ../components/*)
│   └── lib/                   Shared utilities & hooks (relative import ../lib/*)
└── resources/                 Static text/JSON assets readable via ctx.read_resource()
```

> **Protected paths**: `backend/`, `ui/`, `backend/main.lua`, and `config.lua` cannot be deleted or moved. All other files can be freely added, renamed, or removed.

## `config.lua`

Must return `{ defaults, settings, before_manage }`:

```lua
return {
    defaults = {
        register_policy = "open",
        verify_interval = 10,
        session_timeout = 30,
        max_auth_failures = 15,
        auth_lock_seconds = 300,
    },
    -- Validate & normalize app settings. Return (options, nil, reset_sessions) or (nil, "reason").
    settings = function(value, previous)
        -- ...
    end,
    -- Runs before every manage action; call ctx.reject(status, message) to block.
    before_manage = function(ctx)
        if ctx.action == "issue" and not ctx.enabled then
            ctx.reject(409, "Software is disabled")
        end
    end,
}
```

Saving `config.lua` validates `settings()` against the app's current config in a candidate sandbox (`422` on failure) and wakes waiting sessions if applied.

## `backend/hooks.lua` (Recommended for Custom Logic)

Extend login, issuance, or management behavior without modifying core template files. Hooks run in onion order inside the **same Tarantool transaction** as the main action:

`before["*"]` → `before[action]` → **main action** → `after[action]` → `after["*"]`

Each entry accepts a single function or an ordered array of up to 16 functions. Calling `ctx.reject(4xx, msg)` or throwing an error rolls back the entire transaction.

```lua
return {
    public = {
        before = {
            login = function(ctx)
                if ctx.var("MAINTENANCE") == "1" then
                    ctx.reject(403, "Under maintenance")
                end
            end,
        },
        after = {
            login = function(ctx, result)
                result.notice = ctx.var("LOGIN_NOTICE")
            end,
        },
    },
    manage = { before = {}, after = {} },
}
```

## `backend/main.lua`

Modules resolve relative to the app project root (`require("backend.licenses")` → `backend/licenses.lua`). If `public.login` is exported, `internal.push` and `internal.close` must also be exported.

```lua
local hooks = require("backend.hooks")
local auth = require("backend.auth")
local heartbeat = require("backend.heartbeat")
local sessions = require("backend.sessions")
local licenses = require("backend.licenses")

local manage = {
    licenses = licenses.list,
    -- Custom management action: POST /api/apps/:id/invoke/custom_count
    custom_count = function(ctx)
        return { total = ctx.data.index_count("card_type", ctx.input.card_type_id or "month") }
    end,
}

-- Default deny! Always declare permissions for custom manage actions.
local permissions = {
    licenses = "licenses",
    custom_count = "licenses", -- "public" | "owner" | capability | "licenses_or_sessions" | { ... }
}

return {
    manage = manage,
    permissions = permissions,
    hooks = hooks,
    internal = { push = heartbeat.push, close = sessions.close },
    public = {
        login = auth.login,
        confirm = heartbeat.confirm,
        logout = sessions.logout,
        -- Custom terminal RPC: traa_call(client, "ping", "{}", &out)
        ping = function(ctx)
            local _, live = sessions.check(ctx)
            return { pong = true, now = ctx.now, device = live.info.device }
        end,
    },
}
```

Full `ctx` API and sandbox budgets are documented in [docs/api.md](api.md#lua-sandbox--ctx-runtime-serversrcengineruntimelua).

## Editable Pages (`ui/pages/*.tsx`)

Every `.tsx` or `.jsx` file inside `ui/pages/` automatically appears in the app's left sidebar and hot-reloads on save. Prefix private helper modules with `_` to keep them out of the sidebar.

### Metadata Comments

```tsx
// @title Custom Stats
// @icon sparkles
// @order 55
// @perm licenses
```

| Directive | Purpose | Default |
| --- | --- | --- |
| `@title` | Sidebar & breadcrumb label | Filename |
| `@icon` | Lucide icon name (kebab-case) | Default page icon |
| `@order` | Sidebar sort weight (template uses `10–50` core, `100` custom, `200–230` system) | `100` |
| `@perm` | UI visibility filter (`licenses`, `sessions`, `settings`, `resources`, `licenses_or_sessions`) | Visible to all app members |

> `@perm` only hides sidebar links; server-side `permissions` in `backend/main.lua` is always the authorization authority.

### Sandbox Modules & `useTraa()`

Pages run in a strictly isolated `sandbox="allow-scripts allow-forms"` iframe with prebundled `react` (React 19), `@traa/ui` (`shadcn/ui` components + `cn` + `useTraa()`), `lucide-react`, and project-local relative imports (`.tsx`/`.ts`/`.css`/`.json`).

```tsx
// @title Custom Stats
// @icon sparkles
// @order 55
// @perm licenses

import React, { useEffect, useState } from 'react'
import { Button, Card, CardContent, CardHeader, CardTitle, useTraa } from '@traa/ui'

export default function CustomStatsPage() {
  const traa = useTraa()
  const [total, setTotal] = useState<number | null>(null)

  const refresh = async () => {
    try {
      const res = await traa.invoke<{ total: number }>('custom_count', { card_type_id: 'month' })
      setTotal(res.total)
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : 'Failed', 'error')
    }
  }

  useEffect(() => { void refresh() }, [])

  return (
    <div className="p-6">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>{traa.software?.name}</CardTitle>
          <Button size="sm" onClick={refresh}>Refresh</Button>
        </CardHeader>
        <CardContent>Monthly licenses: {total ?? '…'}</CardContent>
      </Card>
    </div>
  )
}
```

Key `useTraa()` methods (full types in [`client/src/sandbox/bridge.ts`](../client/src/sandbox/bridge.ts)):

| Member | Purpose |
| --- | --- |
| `traa.software`, `traa.permissions`, `traa.filters` | Current app summary, member capability flags, navigation filter params |
| `traa.invoke(action, input)` | Call `POST /api/apps/:id/invoke/:action` |
| `traa.readResource(path)` | Read a file under the current app project |
| `traa.signingKey()` | Fetch the server's Ed25519 public key |
| `traa.editSoftware` / `toggleEnabled` / `deleteSoftware` | Host-managed app settings and lifecycle dialogs |
| `traa.openFile` / `saveFile` | Local file pick/save (native Electron dialog or browser download) |
| `traa.toast(msg, tone?)` / `traa.copy(text)` | Toast notification and clipboard write |
| `traa.navigate(page, filters?)` / `traa.openSource(path, line?)` | Navigate within the app or jump to a file/line in Resources |

## Hot-Reload Behavior

- Saving text files (`Ctrl/Cmd+S`) refreshes open app pages in place; concurrent conflicts return HTTP `409` while preserving unsaved editor drafts.
- Lua saves run strict candidate validation before swapping; errors return HTTP `422` without interrupting active sessions on the previous revision. Exact file/sandbox limits live in [docs/api.md](api.md#workspace-files-serversrcapiroutesworkspacelua).
