-- 软件环境变量：软件 Lua 脚本通过 ctx.var(key) / ctx.vars() 直接读取全部已启用变量；
-- SDK 通过 public.vars 按变量权限（internal / auth / public）受控读取。
local sessions = require("backend.sessions")
local validate = require("backend.validate")

local vars = {}

local MAX_VARS = 100
local VAR_PREFIX = "var:"
local VALID_SCOPES = {
    internal = true,
    auth = true,
    public = true,
}

local function validate_var_key(ctx, raw)
    if type(raw) ~= "string" then
        ctx.reject(400, "请填写变量名")
    end
    local key = validate.trim(raw)
    if #key < 1 or #key > 64 or not key:match("^[%w_%-%.]+$") then
        ctx.reject(400, "变量名须为 1–64 位字母、数字、下划线、连字符或点")
    end
    return key
end

local function normalize_entry(row)
    local entry = row.value
    local scope = VALID_SCOPES[entry.scope] and entry.scope or "internal"
    return {
        key = type(entry.key) == "string" and entry.key or row.key:sub(#VAR_PREFIX + 1),
        value = type(entry.value) == "string" and entry.value or "",
        scope = scope,
        enabled = entry.enabled ~= false,
        note = type(entry.note) == "string" and entry.note or "",
        updated = entry.updated or 0,
    }
end

local function load_all_vars(ctx)
    return validate.load_all(ctx, VAR_PREFIX, MAX_VARS, 10, normalize_entry)
end

-- SDK 公开读取接口：
-- - internal：仅软件内部 Lua 脚本（ctx.var / ctx.vars）可读，SDK 永远不可读
-- - auth：仅已通过授权验证的终端会话可读
-- - public：登录前与登录后 SDK 均可读
-- 停用（enabled = false）的变量对 SDK 不可见。
function vars.public_read(ctx)
    local authenticated = sessions.try_check(ctx)
    local single_key = ctx.input.key
    if single_key ~= nil then
        local key = validate_var_key(ctx, single_key)
        local raw = ctx.data.get(VAR_PREFIX .. key)
        if type(raw) ~= "table" or raw.enabled == false then
            ctx.reject(404, "变量不存在或不可读")
        end
        local scope = VALID_SCOPES[raw.scope] and raw.scope or "internal"
        if scope == "internal" then
            ctx.reject(404, "变量不存在或不可读")
        end
        if scope == "auth" and not authenticated then
            ctx.reject(403, "无权读取该变量")
        end
        return {
            key = key,
            value = type(raw.value) == "string" and raw.value or "",
            authenticated = authenticated,
        }
    end

    local result = ctx.json_object()
    for _, item in ipairs(load_all_vars(ctx)) do
        if
            item.enabled and (item.scope == "public" or (item.scope == "auth" and authenticated))
        then
            result[item.key] = item.value
        end
    end
    return {
        vars = result,
        authenticated = authenticated,
    }
end

function vars.list(ctx)
    local items = load_all_vars(ctx)
    table.sort(items, function(a, b)
        return a.key < b.key
    end)
    return { items = items }
end

function vars.set(ctx)
    local input = ctx.input
    local key = validate_var_key(ctx, input.key)
    local value = validate.utf8_text(
        ctx,
        input.value,
        4096,
        "变量值须为 4096 字节以内的 UTF-8 文本"
    )
    local note = validate.utf8_text(
        ctx,
        input.note or "",
        256,
        "备注须为 256 字节以内的 UTF-8 文本"
    )
    local scope = input.scope or "internal"
    if not VALID_SCOPES[scope] then
        ctx.reject(400, "读取权限仅支持 internal、auth 或 public")
    end
    local data_key = VAR_PREFIX .. key
    local existing = ctx.data.get(data_key)
    if not existing and #load_all_vars(ctx) >= MAX_VARS then
        ctx.reject(409, "环境变量数量已达上限（" .. MAX_VARS .. "）")
    end
    local enabled = existing and (existing.enabled ~= false) or true
    if input.enabled ~= nil then
        if type(input.enabled) ~= "boolean" then
            ctx.reject(400, "启用状态无效")
        end
        enabled = input.enabled
    end
    local saved = {
        key = key,
        value = value,
        scope = scope,
        enabled = enabled,
        note = validate.trim(note),
        updated = ctx.now,
    }
    ctx.data.set(data_key, saved)
    return { item = saved }
end

function vars.toggle(ctx)
    local key = validate_var_key(ctx, ctx.input.key)
    local enabled = ctx.input.enabled
    if type(enabled) ~= "boolean" then
        ctx.reject(400, "启用状态无效")
    end
    local data_key = VAR_PREFIX .. key
    local existing = ctx.data.get(data_key)
    if type(existing) ~= "table" then
        ctx.reject(404, "环境变量不存在")
    end
    existing.enabled = enabled
    existing.updated = ctx.now
    ctx.data.set(data_key, existing)
    return { item = normalize_entry({ key = data_key, value = existing }) }
end

function vars.delete(ctx)
    local key = validate_var_key(ctx, ctx.input.key)
    local data_key = VAR_PREFIX .. key
    if not ctx.data.get(data_key) then
        ctx.reject(404, "环境变量不存在")
    end
    ctx.data.delete(data_key)
    return { deleted = true, key = key }
end

return vars
