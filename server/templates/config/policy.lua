local defaults = require("config.settings")

local function integer(value, min, max)
    return type(value) == "number" and value % 1 == 0 and value >= min and value <= max
end

local function settings(value, previous)
    if value == nil then
        value = { description = "", free_mode = false }
    end
    if
        type(value) ~= "table"
        or type(value.description) ~= "string"
        or (value.verify_device ~= nil and type(value.verify_device) ~= "boolean")
        or (value.auto_update ~= nil and type(value.auto_update) ~= "boolean")
        or (value.unbind_policy ~= nil and type(value.unbind_policy) ~= "string")
        or (value.unbind_hours ~= nil and type(value.unbind_hours) ~= "number")
        or (value.version ~= nil and type(value.version) ~= "string")
        or (value.update_url ~= nil and type(value.update_url) ~= "string")
        or type(value.free_mode) ~= "boolean"
    then
        return nil, "软件选项无效"
    end
    local description = value.description:match("^%s*(.-)%s*$")
    local length = utf8.len(description)
    if not length or length > 500 then
        return nil, "描述不能超过 500 个字符"
    end

    -- 未显式指定时，编辑校验和登录使用同一份项目默认值。
    local timeout, interval = value.session_timeout, value.verify_interval
    if timeout == nil then
        timeout = defaults.session_timeout
    end
    if interval == nil then
        interval = defaults.verify_interval
    end
    if not integer(timeout, 5, 86400) or not integer(interval, 1, 86399) or interval >= timeout then
        return nil, "会话有效期为 5–86400 秒，验证间隔必须小于有效期"
    end

    local policy, hours = value.unbind_policy or "clear", value.unbind_hours or 1
    local policies = { clear = true, reset = true, add = true, subtract = true }
    if not policies[policy] or not integer(hours, 1, 876000) then
        return nil, "解绑策略无效"
    end
    local version, url = value.version or "", value.update_url or ""
    if
        type(version) ~= "string"
        or #version > 64
        or type(url) ~= "string"
        or #url > 2048
        or (value.auto_update and (not version:find("%S") or not url:match("^https://%S+$")))
    then
        return nil, "请填写更新版本和 HTTPS 地址"
    end

    local options = {
        description = description,
        verify_device = value.verify_device,
        free_mode = value.free_mode,
        session_timeout = value.session_timeout,
        verify_interval = value.verify_interval,
        unbind_policy = policy,
        unbind_hours = hours,
        auto_update = value.auto_update == true,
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
