-- 软件默认配置、选项校验与管理操作前置策略。
local DEFAULTS = {
    auth_mode = "key",
    register_policy = "open",
    verify_interval = 10,
    session_timeout = 30,
    unbind_policy = "clear",
    unbind_hours = 1,
    unbind_cooldown_hours = 0,
    fuzzy_device_threshold = 0.7,
    block_vm = false,
    block_debugger = false,
    require_attestation = false,
    attestation_action = "disconnect",
    attest_secret = "",
    attest_digests = {},
    attest_probes = {},
}

local VALID_AUTH_MODES = { key = true, password = true, mixed = true }
local VALID_REGISTER_POLICIES = { open = true, disabled = true, require_key = true }
local VALID_UNBIND_POLICIES = { clear = true, reset = true, add = true, subtract = true }
local VALID_ATTEST_ACTIONS = { disconnect = true, degrade = true }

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

local function copy_digests(src)
    local out = {}
    if type(src) == "table" then
        for _, item in ipairs(src) do
            if type(item) == "string" and item ~= "" then
                out[#out + 1] = item
            end
        end
    end
    return out
end

local function parse_attest_digests(raw, previous)
    if raw == nil then
        return copy_digests(previous and previous.attest_digests or DEFAULTS.attest_digests)
    end
    if type(raw) ~= "table" then
        return nil, "完整性摘要白名单必须为字符串数组"
    end
    local out = {}
    local seen = {}
    for k, item in pairs(raw) do
        if type(k) ~= "number" or k % 1 ~= 0 or k < 1 or k > #raw then
            return nil, "完整性摘要白名单必须为数组"
        end
        if type(item) ~= "string" or not utf8.len(item) or item:find("%c") then
            return nil, "完整性摘要必须为可见文本"
        end
        local trimmed = item:match("^%s*(.-)%s*$")
        if trimmed == "" or #trimmed > 128 then
            return nil, "每条完整性摘要需为 1–128 字节"
        end
        if not seen[trimmed] then
            seen[trimmed] = true
            out[#out + 1] = trimmed
            if #out > 8 then
                return nil, "完整性摘要白名单最多配置 8 项"
            end
        end
    end
    return out
end

local function digests_equal(a, b)
    local la = type(a) == "table" and #a or 0
    local lb = type(b) == "table" and #b or 0
    if la ~= lb then
        return false
    end
    for i = 1, la do
        if a[i] ~= b[i] then
            return false
        end
    end
    return true
end

local function copy_probes(src)
    local out = {}
    if type(src) == "table" then
        for _, item in ipairs(src) do
            if
                type(item) == "table"
                and type(item.offset) == "number"
                and type(item.length) == "number"
                and type(item.digest) == "string"
                and item.digest ~= ""
            then
                out[#out + 1] = {
                    offset = item.offset,
                    length = item.length,
                    digest = item.digest,
                }
            end
        end
    end
    return out
end

local function parse_attest_probes(raw, previous)
    if raw == nil then
        return copy_probes(previous and previous.attest_probes or DEFAULTS.attest_probes)
    end
    if type(raw) ~= "table" then
        return nil, "区间抽检配置必须为数组"
    end
    local out = {}
    for k, item in pairs(raw) do
        if type(k) ~= "number" or k % 1 ~= 0 or k < 1 or k > #raw then
            return nil, "区间抽检配置必须为数组"
        end
        if type(item) ~= "table" then
            return nil, "每条区间抽检配置必须为对象"
        end
        local offset = nonnull(item.offset)
        local length = nonnull(item.length)
        local digest = nonnull(item.digest)
        if not integer(offset, 0, 1073741824) or not integer(length, 1, 65536) then
            return nil, "区间抽检 offset 需为非负整数，length 需在 1–65536 之间"
        end
        if type(digest) ~= "string" or not utf8.len(digest) or digest:find("%c") then
            return nil, "区间抽检摘要必须为可见文本"
        end
        local trimmed = digest:match("^%s*(.-)%s*$")
        if trimmed == "" or #trimmed > 128 then
            return nil, "区间抽检摘要需为 1–128 字节"
        end
        out[#out + 1] = { offset = offset, length = length, digest = trimmed }
        if #out > 32 then
            return nil, "区间抽检配置最多 32 项"
        end
    end
    return out
end

local function probes_equal(a, b)
    local la = type(a) == "table" and #a or 0
    local lb = type(b) == "table" and #b or 0
    if la ~= lb then
        return false
    end
    for i = 1, la do
        if
            a[i].offset ~= b[i].offset
            or a[i].length ~= b[i].length
            or a[i].digest ~= b[i].digest
        then
            return false
        end
    end
    return true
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
    local auth_mode_raw = nonnull(value.auth_mode)
    local unbind_policy = nonnull(value.unbind_policy)
    local unbind_hours = nonnull(value.unbind_hours)
    local unbind_cooldown_hours = nonnull(value.unbind_cooldown_hours)
    local register_policy_raw = nonnull(value.register_policy)
    local session_timeout = nonnull(value.session_timeout)
    local verify_interval = nonnull(value.verify_interval)
    local fuzzy_threshold_raw = nonnull(value.fuzzy_device_threshold)
    local block_vm_raw = nonnull(value.block_vm)
    local block_debugger_raw = nonnull(value.block_debugger)
    local require_attestation_raw = nonnull(value.require_attestation)
    local attestation_action_raw = nonnull(value.attestation_action)
    local attest_secret_raw = nonnull(value.attest_secret)

    if
        type(description_raw) ~= "string"
        or (auth_mode_raw ~= nil and type(auth_mode_raw) ~= "string")
        or (unbind_policy ~= nil and type(unbind_policy) ~= "string")
        or (unbind_hours ~= nil and type(unbind_hours) ~= "number")
        or (unbind_cooldown_hours ~= nil and type(unbind_cooldown_hours) ~= "number")
        or (register_policy_raw ~= nil and type(register_policy_raw) ~= "string")
        or (fuzzy_threshold_raw ~= nil and type(fuzzy_threshold_raw) ~= "number")
        or (block_vm_raw ~= nil and type(block_vm_raw) ~= "boolean")
        or (block_debugger_raw ~= nil and type(block_debugger_raw) ~= "boolean")
        or (require_attestation_raw ~= nil and type(require_attestation_raw) ~= "boolean")
        or (attestation_action_raw ~= nil and type(attestation_action_raw) ~= "string")
        or (attest_secret_raw ~= nil and type(attest_secret_raw) ~= "string")
    then
        return nil, "软件选项无效"
    end

    local auth_mode = auth_mode_raw or (previous and previous.auth_mode) or DEFAULTS.auth_mode
    if not VALID_AUTH_MODES[auth_mode] then
        return nil, "认证方式仅支持 key、password 或 mixed"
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
    if not VALID_UNBIND_POLICIES[policy] or not integer(hours, 1, 876000) or not integer(cooldown, 0, 8760) then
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

    local block_vm = block_vm_raw
    if block_vm == nil then
        block_vm = previous and previous.block_vm == true or false
    end
    local block_debugger = block_debugger_raw
    if block_debugger == nil then
        block_debugger = previous and previous.block_debugger == true or false
    end
    local require_attestation = require_attestation_raw
    if require_attestation == nil then
        require_attestation = previous and previous.require_attestation == true or false
    end
    local attestation_action = attestation_action_raw
        or (previous and previous.attestation_action)
        or DEFAULTS.attestation_action
    if not VALID_ATTEST_ACTIONS[attestation_action] then
        return nil, "完整性失败策略仅支持 disconnect 或 degrade"
    end

    local attest_secret = attest_secret_raw
    if attest_secret == nil then
        attest_secret = previous and previous.attest_secret or DEFAULTS.attest_secret
    end
    if #attest_secret > 128 or not utf8.len(attest_secret) or attest_secret:find("%c") then
        return nil, "完整性校验密钥不能超过 128 字节"
    end
    if require_attestation and attest_secret == "" then
        return nil, "开启心跳完整性校验时必须配置校验密钥"
    end

    local attest_digests, digests_err =
        parse_attest_digests(nonnull(value.attest_digests), previous)
    if not attest_digests then
        return nil, digests_err
    end

    local attest_probes, probes_err =
        parse_attest_probes(nonnull(value.attest_probes), previous)
    if not attest_probes then
        return nil, probes_err
    end

    local options = {
        description = description,
        auth_mode = auth_mode,
        register_policy = register_policy,
        session_timeout = session_timeout,
        verify_interval = verify_interval,
        unbind_policy = policy,
        unbind_hours = hours,
        unbind_cooldown_hours = cooldown,
        fuzzy_device_threshold = fuzzy_device_threshold,
        block_vm = block_vm == true,
        block_debugger = block_debugger == true,
        require_attestation = require_attestation == true,
        attestation_action = attestation_action,
        attest_secret = attest_secret,
        attest_digests = attest_digests,
        attest_probes = attest_probes,
    }

    local prev_mode = previous and previous.auth_mode or DEFAULTS.auth_mode
    local prev_attest_action = previous and previous.attestation_action
        or DEFAULTS.attestation_action
    local prev_attest_secret = previous and previous.attest_secret or DEFAULTS.attest_secret
    local prev_attest_digests = previous and previous.attest_digests or DEFAULTS.attest_digests
    local prev_attest_probes = previous and previous.attest_probes or DEFAULTS.attest_probes
    local reset = previous
        and (
            options.auth_mode ~= prev_mode
            or options.session_timeout ~= previous.session_timeout
            or options.verify_interval ~= previous.verify_interval
            or options.require_attestation ~= (previous.require_attestation == true)
            or options.attestation_action ~= prev_attest_action
            or options.attest_secret ~= prev_attest_secret
            or not digests_equal(options.attest_digests, prev_attest_digests)
            or not probes_equal(options.attest_probes, prev_attest_probes)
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
