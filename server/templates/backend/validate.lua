-- 业务模块共享的参数校验、通用属性、卡种读取与分页加载辅助函数。
local validate = {}

function validate.trim(value)
    return value:match("^%s*(.-)%s*$")
end

function validate.is_int(value, low, high)
    return type(value) == "number" and value >= low and value <= high and value % 1 == 0
end

function validate.integer(ctx, value, low, high, label)
    if not validate.is_int(value, low, high) then
        ctx.reject(400, label .. "需为 " .. low .. "–" .. high .. " 的整数")
    end
    return value
end

function validate.hex_lower(value, len)
    return type(value) == "string" and #value == len and not value:find("[^0-9a-f]")
end

function validate.id_token(ctx, value, max_len, message)
    if
        type(value) ~= "string"
        or #value < 1
        or #value > max_len
        or not value:match("^[%w_%-]+$")
    then
        ctx.reject(400, message)
    end
    return value
end

function validate.card_type(ctx, id, opts)
    opts = opts or {}
    if opts.empty_msg and (type(id) ~= "string" or id == "") then
        ctx.reject(400, opts.empty_msg)
    end
    validate.id_token(ctx, id, 32, opts.invalid_msg or "缺少有效的卡种 ID")
    local record = ctx.data.get("card_type:" .. id)
    if not record then
        ctx.reject(404, opts.missing_msg or "卡种不存在")
    end
    if opts.require_enabled and record.enabled == false then
        ctx.reject(403, opts.disabled_msg or "所选卡种已停用")
    end
    return record
end

function validate.utf8_text(ctx, value, max_bytes, message, no_ctrl)
    if
        type(value) ~= "string"
        or #value > max_bytes
        or (no_ctrl and value:find("%c"))
        or not utf8.len(value)
    then
        ctx.reject(400, message)
    end
    return value
end

function validate.normalize_username(ctx, raw)
    if type(raw) ~= "string" then
        ctx.reject(400, "请填写用户名")
    end
    local trimmed = validate.trim(raw)
    if #trimmed < 2 or #trimmed > 48 or not trimmed:match("^[A-Za-z0-9._%-]+$") then
        ctx.reject(400, "用户名需为 2–48 位字母、数字、点、下划线或连字符")
    end
    return trimmed, trimmed:lower()
end

function validate.entitlements(ctx, raw, max_message)
    if type(raw) ~= "table" then
        ctx.reject(400, "功能权益须为字符串数组")
    end
    local list, seen = {}, {}
    for _, item in ipairs(raw) do
        if type(item) ~= "string" or #item < 1 or #item > 48 or not item:match("^[%w_%-%.:]+$") then
            ctx.reject(400, "权益标识须为 1–48 位字母、数字或 _ - . :")
        end
        if not seen[item] then
            seen[item] = true
            list[#list + 1] = item
            if #list > 32 then
                ctx.reject(400, max_message or "最多配置 32 项功能权益")
            end
        end
    end
    return list
end

local VALID_SEAT_MODES = {
    node_locked = true,
    floating = true,
    unlimited = true,
}

function validate.seat_mode(ctx, value)
    if not VALID_SEAT_MODES[value] then
        ctx.reject(400, "席位模式须为 node_locked、floating 或 unlimited")
    end
    return value
end

function validate.apply_common_props(ctx, target, input, max_devices, opts)
    opts = opts or {}
    local is_license = opts.is_license == true
    if input.seat_mode ~= nil then
        target.seat_mode = validate.seat_mode(ctx, input.seat_mode)
    end
    local mode = target.seat_mode
    if mode == "unlimited" then
        if input.max_devices ~= nil and input.max_devices ~= 0 then
            ctx.reject(400, "不限席位模式无需设置上限")
        end
        target.max_devices = 0
        if is_license then
            target.unbinds = 0
        end
    else
        if input.max_devices ~= nil then
            target.max_devices =
                validate.integer(ctx, input.max_devices, 1, max_devices, "设备/席位上限")
        elseif not target.max_devices or target.max_devices < 1 then
            target.max_devices = 1
        end
        if is_license then
            if
                mode == "node_locked"
                and target.devices
                and #target.devices > target.max_devices
            then
                ctx.reject(409, "请先解绑超出上限的设备")
            end
            if mode == "floating" then
                target.unbinds = 0
            elseif input.unbinds ~= nil then
                target.unbinds = validate.integer(ctx, input.unbinds, 0, 99, "解绑次数")
            end
        end
    end
    if is_license and input.max_users ~= nil then
        -- 0 表示不限团队成员数；1 表示个人独享；2..500 表示团队共享成员上限（含主所有者）。
        target.max_users = validate.integer(ctx, input.max_users, 0, 500, "成员上限")
        local used_users = (target.owner and 1 or 0) + (target.members and #target.members or 0)
        if target.max_users > 0 and used_users > target.max_users then
            ctx.reject(409, "请先移出超出上限的共享成员")
        end
    end
    if input.require_user ~= nil then
        if type(input.require_user) ~= "boolean" then
            ctx.reject(400, "账号要求设置无效")
        end
        target.require_user = input.require_user
    end
    if is_license and input.note ~= nil then
        validate.utf8_text(ctx, input.note, 512, "备注须为 512 字节以内的 UTF-8 文本")
        target.note = input.note
    end
    if opts.allow_entitlements and input.entitlements ~= nil then
        local list = validate.entitlements(ctx, input.entitlements, opts.entitlements_max_msg)
        target.entitlements = #list > 0 and list or nil
    end
    if opts.card_type and input.card_type_id ~= nil then
        local ct = validate.card_type(ctx, input.card_type_id, {
            empty_msg = "请选择所属卡种",
            invalid_msg = "卡种 ID 格式无效",
            missing_msg = "所选卡种不存在",
            require_enabled = true,
            disabled_msg = "所选卡种已停用",
        })
        target.card_type_id = ct.id
    end
end

function validate.check_unbind_cooldown(ctx, record)
    local cooldown = ctx.settings.unbind_cooldown_hours or 0
    if cooldown > 0 and record.last_unbind_at then
        local remain = record.last_unbind_at + cooldown * 3600 - ctx.now
        if remain > 0 then
            ctx.reject(
                403,
                "解绑冷却中，请约 " .. math.ceil(remain / 3600) .. " 小时后再试"
            )
        end
    end
end

function validate.load_all(ctx, prefix, max_items, max_pages, map_row)
    local items, after = {}, nil
    for _ = 1, max_pages or 10 do
        local rows, cursor = ctx.data.page(prefix, after)
        for _, row in ipairs(rows) do
            if type(row.value) == "table" then
                items[#items + 1] = map_row(row)
                if #items >= max_items then
                    return items
                end
            end
        end
        if not cursor then
            break
        end
        after = cursor
    end
    return items
end

return validate
