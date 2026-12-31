-- 软件默认配置、选项校验与管理操作前置策略。
local DEFAULTS = {
    register_policy = "open",
    verify_interval = 10,
    session_timeout = 30,
    unbind_policy = "clear",
    unbind_hours = 1,
    unbind_cooldown_hours = 0,
    fuzzy_device_threshold = 0.7,
    max_auth_failures = 15,
    auth_lock_seconds = 300,
}

local VALID_REGISTER_POLICIES = { open = true, disabled = true, require_key = true }
local VALID_UNBIND_POLICIES = { clear = true, reset = true, add = true, subtract = true }

local function integer(value, min, max)
    return type(value) == "number" and value % 1 == 0 and value >= min and value <= max
end

local function nonnull(value)
    -- JSON null 在 LuaJIT 中是 cdata NULL，与 nil 判等；落成 nil，避免写回配置时残留空值标记。
    if value == nil then
        return nil
    end
    return value
end

local function settings(value, previous)
    value = nonnull(value)
    if value == nil then
        value = { description = "" }
    end
    if type(value) ~= "table" then
        return nil, "软件选项无效"
    end

    local description_raw = nonnull(value.description)
    if description_raw == nil then
        description_raw = previous and previous.description or ""
    end
    local unbind_policy = nonnull(value.unbind_policy)
    local unbind_hours = nonnull(value.unbind_hours)
    local unbind_cooldown_hours = nonnull(value.unbind_cooldown_hours)
    local register_policy_raw = nonnull(value.register_policy)
    local session_timeout = nonnull(value.session_timeout)
    local verify_interval = nonnull(value.verify_interval)
    local fuzzy_threshold_raw = nonnull(value.fuzzy_device_threshold)
    local max_failures_raw = nonnull(value.max_auth_failures)
    local lock_seconds_raw = nonnull(value.auth_lock_seconds)

    if
        type(description_raw) ~= "string"
        or (unbind_policy ~= nil and type(unbind_policy) ~= "string")
        or (unbind_hours ~= nil and type(unbind_hours) ~= "number")
        or (unbind_cooldown_hours ~= nil and type(unbind_cooldown_hours) ~= "number")
        or (register_policy_raw ~= nil and type(register_policy_raw) ~= "string")
        or (fuzzy_threshold_raw ~= nil and type(fuzzy_threshold_raw) ~= "number")
        or (max_failures_raw ~= nil and type(max_failures_raw) ~= "number")
        or (lock_seconds_raw ~= nil and type(lock_seconds_raw) ~= "number")
    then
        return nil, "软件选项无效"
    end

    local register_policy = register_policy_raw
        or (previous and previous.register_policy)
        or DEFAULTS.register_policy
    if not VALID_REGISTER_POLICIES[register_policy] then
        return nil, "注册策略仅支持 open、disabled 或 require_key"
    end

    local description = description_raw:match("^%s*(.-)%s*$")
    local length = utf8.len(description)
    if not length or length > 500 then
        return nil, "描述不能超过 500 个字符"
    end

    local timeout, interval = session_timeout, verify_interval
    if timeout == nil then
        timeout = DEFAULTS.session_timeout
    end
    if interval == nil then
        interval = DEFAULTS.verify_interval
    end
    if not integer(timeout, 5, 86400) or not integer(interval, 1, 86399) or interval >= timeout then
        return nil, "会话有效期为 5–86400 秒，验证间隔必须小于有效期"
    end

    local policy, hours = unbind_policy or "clear", unbind_hours or 1
    local cooldown = unbind_cooldown_hours or 0
    if
        not VALID_UNBIND_POLICIES[policy]
        or not integer(hours, 1, 876000)
        or not integer(cooldown, 0, 8760)
    then
        return nil, "解绑策略无效"
    end

    local fuzzy_device_threshold = fuzzy_threshold_raw
    if fuzzy_device_threshold == nil then
        fuzzy_device_threshold = previous and previous.fuzzy_device_threshold
            or DEFAULTS.fuzzy_device_threshold
    end
    if
        type(fuzzy_device_threshold) ~= "number"
        or fuzzy_device_threshold ~= fuzzy_device_threshold
        or fuzzy_device_threshold < 0.5
        or fuzzy_device_threshold > 1.0
    then
        return nil, "模糊指纹匹配阈值需在 0.5–1.0 之间"
    end

    local max_auth_failures = max_failures_raw
    if max_auth_failures == nil then
        max_auth_failures = previous and previous.max_auth_failures
        if max_auth_failures == nil then
            max_auth_failures = DEFAULTS.max_auth_failures
        end
    end
    if not integer(max_auth_failures, 0, 1000) then
        return nil, "单 IP 认证失败上限需在 0–1000 之间（0 表示不限）"
    end

    local auth_lock_seconds = lock_seconds_raw
    if auth_lock_seconds == nil then
        auth_lock_seconds = previous and previous.auth_lock_seconds or DEFAULTS.auth_lock_seconds
    end
    if not integer(auth_lock_seconds, 10, 86400) then
        return nil, "失败冷却时长需在 10–86400 秒之间"
    end

    local options = {
        description = description,
        register_policy = register_policy,
        session_timeout = timeout,
        verify_interval = interval,
        unbind_policy = policy,
        unbind_hours = hours,
        unbind_cooldown_hours = cooldown,
        fuzzy_device_threshold = fuzzy_device_threshold,
        max_auth_failures = max_auth_failures,
        auth_lock_seconds = auth_lock_seconds,
    }

    local reset = previous
        and (
            options.session_timeout ~= previous.session_timeout
            or options.verify_interval ~= previous.verify_interval
        )
    return options, nil, reset
end

local function before_manage(ctx)
    local action = ctx.action
    if action == "issue" or action == "issue_many" then
        if not ctx.enabled then
            ctx.reject(409, "软件已停用")
        end
    end
end

return {
    defaults = DEFAULTS,
    settings = settings,
    before_manage = before_manage,
}
