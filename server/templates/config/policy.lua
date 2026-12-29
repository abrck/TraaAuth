local defaults = require("config.settings")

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
        value = { description = "", free_mode = false }
    end
    if type(value) ~= "table" then
        return nil, "软件选项无效"
    end
    local description_raw = nonnull(value.description)
    local verify_device = nonnull(value.verify_device)
    local auto_update = nonnull(value.auto_update)
    local unbind_policy = nonnull(value.unbind_policy)
    local unbind_hours = nonnull(value.unbind_hours)
    local version_raw = nonnull(value.version)
    local update_url = nonnull(value.update_url)
    local free_mode = nonnull(value.free_mode)
    local session_timeout = nonnull(value.session_timeout)
    local verify_interval = nonnull(value.verify_interval)
    if
        type(description_raw) ~= "string"
        or (verify_device ~= nil and type(verify_device) ~= "boolean")
        or (auto_update ~= nil and type(auto_update) ~= "boolean")
        or (unbind_policy ~= nil and type(unbind_policy) ~= "string")
        or (unbind_hours ~= nil and type(unbind_hours) ~= "number")
        or (version_raw ~= nil and type(version_raw) ~= "string")
        or (update_url ~= nil and type(update_url) ~= "string")
        or type(free_mode) ~= "boolean"
    then
        return nil, "软件选项无效"
    end
    local description = description_raw:match("^%s*(.-)%s*$")
    local length = utf8.len(description)
    if not length or length > 500 then
        return nil, "描述不能超过 500 个字符"
    end

    -- 未显式指定时，编辑校验和登录使用同一份项目默认值。
    local timeout, interval = session_timeout, verify_interval
    if timeout == nil then
        timeout = defaults.session_timeout
    end
    if interval == nil then
        interval = defaults.verify_interval
    end
    if not integer(timeout, 5, 86400) or not integer(interval, 1, 86399) or interval >= timeout then
        return nil, "会话有效期为 5–86400 秒，验证间隔必须小于有效期"
    end

    local policy, hours = unbind_policy or "clear", unbind_hours or 1
    local policies = { clear = true, reset = true, add = true, subtract = true }
    if not policies[policy] or not integer(hours, 1, 876000) then
        return nil, "解绑策略无效"
    end
    local version, url = version_raw or "", update_url or ""
    if
        type(version) ~= "string"
        or #version > 64
        or type(url) ~= "string"
        or #url > 2048
        or (auto_update and (not version:find("%S") or not url:match("^https://%S+$")))
    then
        return nil, "请填写更新版本和 HTTPS 地址"
    end

    local options = {
        description = description,
        verify_device = verify_device,
        free_mode = free_mode,
        session_timeout = session_timeout,
        verify_interval = verify_interval,
        unbind_policy = policy,
        unbind_hours = hours,
        auto_update = auto_update == true,
        version = version,
        update_url = url,
    }
    if options.verify_device == nil then
        options.verify_device = not previous or previous.verify_device ~= false
    end
    -- 未设置视为开启，与 devices 的判断一致。
    local verified_before = previous == nil or previous.verify_device ~= false
    local reset = previous
        and (
            options.free_mode ~= previous.free_mode
            or options.verify_device ~= verified_before
            or options.session_timeout ~= previous.session_timeout
            or options.verify_interval ~= previous.verify_interval
        )
    return options, nil, reset
end

local function before_manage(ctx)
    local action = ctx.action
    if
        action == "issue"
        or action == "issue_many"
        or action == "import_cards"
        or action == "import_preview"
        or action == "import_text_preview"
        or action == "import_text"
    then
        if not ctx.enabled then
            ctx.reject(409, "软件已停用")
        end
    end
end

return {
    settings = settings,
    before_manage = before_manage,
    defaults = {
        session_timeout = defaults.session_timeout,
        verify_interval = defaults.verify_interval,
        auto_update = false,
        version = "",
        update_url = "",
        unbind_policy = "clear",
        unbind_hours = 1,
    },
}
