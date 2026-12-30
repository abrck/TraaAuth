-- 业务模块共享的参数校验、通用属性与分页加载辅助函数。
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

function validate.hex_id(value, len)
    return type(value) == "string" and #value == len and not value:find("[^%x]")
end

function validate.id_token(ctx, value, max_len, message)
    if type(value) ~= "string" or #value < 1 or #value > max_len or not value:match("^[%w_%-]+$") then
        ctx.reject(400, message)
    end
    return value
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

function validate.auth_mode(ctx)
    local mode = ctx.settings.auth_mode
    if mode == "key" or mode == "password" or mode == "mixed" then
        return mode
    end
    return "key"
end

function validate.supports_key(ctx)
    local mode = validate.auth_mode(ctx)
    return mode == "key" or mode == "mixed"
end

function validate.supports_password(ctx)
    local mode = validate.auth_mode(ctx)
    return mode == "password" or mode == "mixed"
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

function validate.metadata(ctx, raw, size_message)
    if type(raw) ~= "table" then
        ctx.reject(400, "元数据须为 JSON 对象")
    end
    local count = 0
    for k in pairs(raw) do
        if type(k) ~= "string" then
            ctx.reject(400, "元数据键必须为字符串")
        end
        count = count + 1
    end
    if count == 0 then
        return nil
    end
    if ctx.json_size(raw) > 2048 then
        ctx.reject(400, size_message or "元数据不能超过 2 KiB")
    end
    return raw
end

function validate.apply_common_props(ctx, target, input, max_devices, opts)
    opts = opts or {}
    if input.max_devices ~= nil then
        -- 0 表示不限设备（不绑定设备指纹）；1..max_devices 表示绑定设备上限。
        target.max_devices = validate.integer(ctx, input.max_devices, 0, max_devices, "设备上限")
        if target.max_devices > 0 and target.devices and #target.devices > target.max_devices then
            ctx.reject(409, "请先解绑超出上限的设备")
        end
    end
    if input.unbinds ~= nil then
        target.unbinds = validate.integer(ctx, input.unbinds, 0, 99, "解绑次数")
    end
    if input.note ~= nil and (not opts.skip_empty_note or input.note ~= "") then
        validate.utf8_text(ctx, input.note, 512, "备注须为 512 字节以内的 UTF-8 文本")
        target.note = input.note
    end
    if opts.allow_entitlements and input.entitlements ~= nil then
        local list = validate.entitlements(ctx, input.entitlements, opts.entitlements_max_msg)
        target.entitlements = #list > 0 and list or nil
    end
    if opts.metadata ~= false and input.metadata ~= nil then
        target.metadata = validate.metadata(ctx, input.metadata, opts.metadata_size_msg)
    end
    if opts.card_type and input.card_type_id ~= nil then
        if type(input.card_type_id) ~= "string" or input.card_type_id == "" then
            ctx.reject(400, "请选择所属卡种")
        end
        validate.id_token(ctx, input.card_type_id, 32, "卡种 ID 格式无效")
        local ct = ctx.data.get("card_type:" .. input.card_type_id)
        if not ct then
            ctx.reject(404, "所选卡种不存在")
        end
        if ct.enabled == false then
            ctx.reject(403, "所选卡种已停用")
        end
        target.card_type_id = ct.id
        if opts.sync_card_type_entitlements then
            target.entitlements = (type(ct.entitlements) == "table" and #ct.entitlements > 0)
                    and ct.entitlements
                or nil
        end
    end
end

function validate.check_unbind_cooldown(ctx, record)
    local cooldown = ctx.settings.unbind_cooldown_hours or 0
    if cooldown > 0 and record.last_unbind_at then
        local remain = record.last_unbind_at + cooldown * 3600 - ctx.now
        if remain > 0 then
            ctx.reject(403, "解绑冷却中，请约 " .. math.ceil(remain / 3600) .. " 小时后再试")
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
