# 软件可编辑开发手册

TraaAuth 的核心特性是**每款软件都拥有一套完全独立、可在线编辑、保存即生效的完整项目**。无论是修改发卡与授权判定逻辑、增加自定义管理页面，还是调整默认校验策略，都无需重新编译或重启服务端。

[项目目录结构](#软件项目目录结构) · [配置与策略](#配置与策略configlua) · [编写 Lua 业务](#编写-lua-业务backendmainlua) · [编写可编辑页面](#编写可编辑页面uipages) · [热刷新与安全边界](#热刷新校验与安全边界)

## 软件项目目录结构

创建软件时，服务端会将 [`server/templates/`](../server/templates/) 完整复制为该软件的独立项目 `server/resources/<软件 ID>/`。后续模板升级只影响新创建的软件，绝不覆盖已有软件的定制。

```text
server/resources/<软件 ID>/
├── config.lua                 默认选项、选项校验（settings）与管理前置策略（before_manage）
├── backend/
│   ├── main.lua               唯一业务入口，返回 manage / permissions / hooks / public / internal
│   ├── hooks.lua              声明式动作钩子（public / manage 的 before / after，无侵入热扩展）
│   ├── auth.lua               登录与解绑逻辑（可按需增删拆分模块）
│   ├── licenses.lua           卡密管理、发卡与统计聚合
│   ├── users.lua              终端账号认证（AuthN）、授权认领、同规格续期与身份管理
│   ├── sessions.lua           在线会话生命周期与续验
│   ├── shield.lua             抗漂移模糊硬件指纹与单 IP 认证防爆破冷却
│   └── ...                    其他业务模块（均可通过 require("backend.xxx") 引用）
├── ui/
│   ├── pages/                 每个 .tsx / .jsx 自动出现在左侧软件树中
│   │   ├── overview.tsx
│   │   ├── licenses.tsx
│   │   └── ...
│   ├── components/            页面共享 React 组件（支持相对导入 ../components/*）
│   └── lib/                   页面共享工具函数（支持相对导入 ../lib/*）
└── resources/                 图片、文案、JSON 等业务静态资源（通过 ctx.read_resource 读取）
```

> **受保护路径**：`backend/`、`ui/`、`backend/main.lua` 与 `config.lua` 不可删除或移走，其余文件与目录均可自由增删、重命名或组织子目录。

## 配置与策略（`config.lua`）

项目根目录的 [`config.lua`](../server/templates/config.lua) 必须返回包含三个字段的表：

```lua
return {
    defaults = {
        register_policy = "open",
        verify_interval = 10,
        session_timeout = 30,
        -- ...
    },
    -- 校验并归一化软件设置；返回 (options, nil, reset_sessions) 或 (nil, "错误原因")
    settings = function(value, previous)
        -- ...
    end,
    -- 每次管理动作或业务数据操作前执行；需要拦截时调用 ctx.reject(status, message)
    before_manage = function(ctx)
        if ctx.action == "issue" and not ctx.enabled then
            ctx.reject(409, "软件已停用")
        end
    end,
}
```

- 保存 `config.lua` 时，服务端会在沙箱内试装默认选项并用当前软件的 `app.settings` 验证 `settings()`；校验失败返回 HTTP `422` 并保留旧版本。
- `config.lua` 变更生效后，服务端会自动唤醒等待中的在线会话以同步最新策略。

## 编写 Lua 业务（`backend/main.lua`）

[`backend/main.lua`](../server/templates/backend/main.lua) 是当前软件的 LuaJIT 业务入口，模块路径从当前软件项目根目录解析（例如 `require("backend.licenses")` 对应 `backend/licenses.lua`，`require("config")` 对应 `config.lua`）。

### 返回结构与声明式权限

入口必须返回一个表，按需提供 `manage`、`permissions`、`hooks`、`public` 和 `internal`（提供 `public.login` 时必须同时提供 `internal.push` 与 `internal.close`）：

```lua
local manage = require("backend.licenses")

-- 1. 新增一个自定义管理动作：按前缀统计业务记录数
manage.custom_summary = function(ctx)
    local prefix = type(ctx.input.prefix) == "string" and ctx.input.prefix or "license:"
    local count = 0
    local after = nil
    while true do
        local rows, next_after = ctx.data.page(prefix, after)
        count = count + #rows
        if not next_after or count >= 1000 then
            break
        end
        after = next_after
    end
    return { prefix = prefix, sampled = count }
end

-- 2. 声明每个管理动作所需的成员能力权限（默认拒绝！）
-- 默认模板中 users/user_detail/create_user/edit_user/user_ban/user_unban/delete_user 归属 "licenses"，
-- 授权的冻结、解绑与续期统一通过卡密动作操作。
local permissions = {
    dashboard = "public",                   -- 所有有权访问该软件的成员均可调用
    custom_summary = "licenses",            -- 需要 licenses 权限
    sessions = "licenses_or_sessions",  -- 拥有 licenses 或 sessions 任一权限
    dual_action = { "licenses", "settings" }, -- 数组形式：满足任一能力即可
    owner_only_action = "owner",            -- 仅超级管理员可调用
}

return {
    manage = manage,
    permissions = permissions,
    internal = { push = calls.push, close = sessions.close },
    public = {
        login = auth.login,
        confirm = calls.confirm,
        logout = sessions.logout,
        -- 新增自定义公开动作（终端在已建立的 traaauth/3 加密连接中调用）
        ping = function(ctx)
            local _, live = sessions.check(ctx)
            return { pong = true, now = ctx.now, device = live.info.device }
        end,
    },
}
```

> **重要**：管理端通过 `POST /api/apps/:id/invoke/:action` 调用 `manage[action]`。服务端采用**默认拒绝（Default Deny）**策略——未在 `permissions` 表中声明的自定义管理动作，普通成员无法调用（仅超级管理员可调用）。务必为新增的管理动作在 `permissions` 中显式声明能力要求。

### 声明式动作钩子（`backend/hooks.lua`）

无需改动 `auth.lua`、`licenses.lua`、`users.lua` 等核心业务文件，可在 `backend/hooks.lua`（由 `backend/main.lua` 作为 `hooks` 导出）中为 `public` 与 `manage` 作用域挂载 `before` / `after` 钩子，保存即试装并热生效：

- **执行顺序（洋葱模型）**：`before["*"]` → `before[action]` → 主操作 → `after[action]` → `after["*"]`；动作值支持单个函数或最多 16 个函数的有序数组。
- **同一事务与原子回滚**：钩子与主操作运行在同一 Tarantool 事务与沙箱限额中；任意环节调用 `ctx.reject(4xx, reason)` 或抛出异常，整笔读写（包括主操作已写入的数据）都会自动回滚。
- **参数与响应扩展**：`before(ctx)` 可修改 `ctx.input`（或返回新表替换）及通过 `ctx.reject` 拦截；`after(ctx, result)` 可直接修改 `result`（或返回新表替换）并在同一事务执行联动写入。

```lua
return {
    public = {
        before = {
            login = function(ctx)
                if ctx.var("MAINTENANCE") == "1" then
                    ctx.reject(403, "系统维护中，请稍后再试")
                end
            end,
        },
        after = {
            login = function(ctx, result)
                result.notice = ctx.var("LOGIN_NOTICE")
            end,
        },
    },
    manage = {
        before = {},
        after = {},
    },
}
```

### 可用的 `ctx` 运行时能力

每次业务调用都在独立的 Tarantool 事务（`box.atomic`）和受限 Lua 沙箱中执行，抛出异常或调用 `ctx.reject(4xx, reason)` 会自动回滚本次全部读写：

| 字段 / 方法 | 说明 |
| --- | --- |
| `ctx.id`、`ctx.name`、`ctx.scope`、`ctx.action`、`ctx.settings`、`ctx.now` | 当前软件 ID、名称、当前调用作用域（`public`/`manage`）、动作名、配置表、服务器 Unix 时间戳（秒） |
| `ctx.input`、`ctx.session`、`ctx.client`、`ctx.operator` | 请求 JSON 对象、当前终端会话、终端对端信息（含 `ip`）、管理操作人（仅 `manage`） |
| `ctx.reject(status, message)` | 主动中止并回滚事务，向调用方返回指定 4xx 状态码与中文原因 |
| `ctx.data` | 持久 KV 存储：`get`、`set`、`delete`、`get_many`（单次最多 20 键）、`page(prefix, after)`（每页最多 20 条）；原生二级索引：`index_put`、`index_delete`、`index_clear_doc`、`index_count`、`index_query` |
| `ctx.live` | 限时临时存储：`get`、`set(key, val, ttl, on_reject?)`、`delete(key, on_reject?)`、`get_many`、`page`、`count`、`counts`、`delete_prefix`；传 `on_reject = true`（单次请求至多 4 条）可在 `4xx` 拒绝回滚后保留计数或清理会话槽位 |
| `ctx.notify(session_id, wait?)` | 事务提交后唤醒指定在线会话（可选下一轮等待秒数） |
| `ctx.read_resource(relative_path)` | 读取当前软件项目内已索引的文本资源（最大 512 KiB） |
| `ctx.random()`、`ctx.sha256(s)`、`ctx.hmac_sha256(key, s)`、`ctx.hash_password(pw, salt)`、`ctx.verify_password(pw, salt, hash)` | 密码学辅助（32 字节随机十六进制、SHA-256、HMAC-SHA256、PBKDF2-HMAC-SHA256 10 万轮） |
| `ctx.json_size(v)`、`ctx.json_object()` | 计算 JSON 序列化字节数、构造序列化为 `{}` 的空对象表 |

详细限额（输入/输出体积、指令数、Lua 堆预算与正则限制）见[接口参考](../server/API.md#自定义业务)。

## 编写可编辑页面（`ui/pages/`）

在工作区「资源管理器」中，向 `ui/pages/` 新建任意 `.tsx` 或 `.jsx` 文件并保存，该页面会**立即出现在左侧软件树中**并可打开运行；删除文件则自动从侧栏移除。

### 顶部元数据注释

在 `.tsx` / `.jsx` 文件顶部可以声明页面元数据：

```tsx
// @title 定制看板
// @icon sparkles
// @order 50
// @perm licenses
```

| 指令 | 作用 | 默认值 |
| --- | --- | --- |
| `@title` | 左侧软件树与顶部面包屑显示的名称 | 文件名 |
| `@icon` | Lucide 图标名（kebab-case，如 `sparkles`、`key-round`、`users`、`shield`） | 默认页面图标 |
| `@order` | 侧栏排序权重，数字越小越靠前（模板约定：`10~50` 核心业务、`100` 自定义页面、`200~230` 资源/运行诊断） | `100` |
| `@perm` | 侧栏可见性过滤：`licenses`、`sessions`、`settings`、`resources`、`licenses_or_sessions` | 对所有有权访问该软件的成员可见 |

> `@perm` 仅用于隐藏无权成员不需要看到的侧栏入口，**不替代服务端权限校验**；后端动作的权威权限始终由 `backend/main.lua` 中的 `permissions` 表控制。

### 沙箱内置模块与 `useTraa()`

所有 `.tsx` / `.jsx` 页面均在严格隔离的 `sandbox="allow-scripts allow-forms"` iframe 中编译运行，内置以下可直接 `import` 的模块：

- `react`：React 19 与全部标准 Hooks
- `@traa/ui`：官方 `shadcn/ui` 组件（`Button`、`Card`、`Table`、`Dialog`、`Sheet`、`Tabs`、`Select`、`Input`、`Badge`、`Alert`、`Skeleton`、`Empty` 等）、`cn` 以及 `useTraa()` / `traa`
- `lucide-react`：常用图标集合
- **项目内相对导入**：支持导入同软件的 `../components/*`、`../lib/*` 以及 `.css` / `.json` 文件（只递归编译当前页面可达的模块）

通过 `useTraa()` 访问当前软件作用域的宿主桥接 API（完整类型定义见 [`client/src/sandbox/bridge.ts`](../client/src/sandbox/bridge.ts)）：

```tsx
// @title 定制看板
// @icon sparkles
// @order 55
// @perm licenses

import React, { useEffect, useState } from 'react'
import { Button, Card, CardContent, CardHeader, CardTitle, useTraa } from '@traa/ui'

export default function CustomSummaryPage() {
  const traa = useTraa()
  const [sampled, setSampled] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)

  const refresh = async () => {
    setLoading(true)
    try {
      const res = await traa.invoke<{ sampled: number }>('custom_summary', { prefix: 'license:' })
      setSampled(res.sampled)
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : '加载失败', 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  return (
    <div className="p-6 space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>{traa.software?.name} · 自定义统计</CardTitle>
          <Button size="sm" onClick={refresh} disabled={loading}>
            重新统计
          </Button>
        </CardHeader>
        <CardContent>
          已扫描卡密记录：{sampled === null ? '加载中…' : sampled}
        </CardContent>
      </Card>
    </div>
  )
}
```

常用 `useTraa()` 方法速览：

| 属性 / 方法 | 用途 |
| --- | --- |
| `traa.software` / `traa.permissions` / `traa.filters` | 当前软件摘要、当前登录成员的布尔权限集合、页面跳转携带的筛选参数 |
| `traa.invoke(action, input)` | 调用 `POST /api/apps/:id/invoke/:action` 执行当前软件的 `manage` 动作 |
| `traa.readResource(path)` | 读取当前软件项目下的资源文件内容 |
| `traa.editSoftware(name, settings)` / `traa.toggleEnabled(enabled)` / `traa.deleteSoftware()` | 修改软件设置、启停或删除软件（由宿主弹出确认弹窗并校验权限） |
| `traa.signingKey()` | 读取服务端 Ed25519 签名公钥 |
| `traa.openFile(opts)` / `traa.saveFile(name, content, base64?)` | 通过宿主打开或导出本地文件（桌面端原生对话窗，WebUI 浏览器文件选择/下载） |
| `traa.toast(msg, tone?)` / `traa.copy(text)` | 发送全局通知提示、写入剪贴板 |
| `traa.navigate(page, filters?)` / `traa.openSource(path, line?)` | 切换到软件内其他页面或在资源管理器中定位源码行号 |

## 热刷新、校验与安全边界

1. **保存即生效**：在资源管理器按 `Ctrl/Cmd+S` 保存文本文件后，前端更新项目文件快照并原地热刷新已打开的业务页面；若保存的是 `.lua` 文件，服务端在写入前会在沙箱中试装候选文件表。
2. **原子试装与冲突保护**：
   - 并发编辑产生原文冲突时返回 HTTP `409`，保留当前编辑器草稿不丢失。
   - Lua 语法错误、缺失模块或 `config.lua` 校验不通过时返回 HTTP `422`，**已运行的旧版本实例不受影响**，在线终端继续正常授权。
   - 即使在宿主机磁盘上直接改坏了 Lua 文件，资源管理器仍可打开并修复，修复保存通过后自动恢复热加载。
3. **严格隔离边界**：页面沙箱无法读取桌面端 `safeStorage` 凭据、无法直接访问其他软件的 ID 或路径、也无法绕过 `HostAdapter` 发起跨软件请求。

更多架构决策背景可查阅 [ADR-0001：坚持每款软件完全可编辑](adr/0001-fully-editable-app-projects.md)、[ADR-0004：统一身份与授权模型](adr/0004-unified-identity-and-entitlement-model.md)、[ADR-0005：纯在线防破解与可靠性原语](adr/0005-online-anti-crack-and-reliability-primitives.md) 与 [接口参考](../server/API.md)。
