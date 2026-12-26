local entitlement = require("backend.entitlement")

local function device_limit(ctx, card)
    if ctx.settings.free_mode then
        return nil
    end
    if ctx.settings.verify_device ~= false then
        return card.max_devices or 1
    end
end

local function device_id(ctx)
    local device = ctx.input.device
    if type(device) == "string" and #device <= 128 and device:find("%S") then
        return ctx.sha256(device)
    end
end

local function bind(ctx, card, device, limit)
    if not limit then
        return
    end
    if not device then
        ctx.reject(400, "请提供设备标识")
    end
    card.devices, card.usage = card.devices or {}, card.usage or {}
    local found = false
    for _, saved in ipairs(card.devices) do
        if saved == device then
            found = true
            break
        end
    end
    if not found then
        if #card.devices >= limit then
            ctx.reject(403, "绑定设备数已达上限")
        end
        table.insert(card.devices, device)
    end
    local info = card.usage[device] or { uses = 0 }
    info.uses, info.touched, info.ip = info.uses + 1, ctx.now, ctx.client.ip
    card.usage[device] = info
end

local function devices(ctx)
    local after = ctx.input.after
    if
        after ~= nil
        and (
            type(after) ~= "string"
            or #after ~= 72
            or after:sub(1, 8) ~= "license:"
            or after:sub(9):find("[^%x]")
        )
    then
        ctx.reject(400, "分页位置无效")
    end
    local license = entitlement.license_filter(ctx)
    local rows, page_cursor
    if license then
        if after then
            ctx.reject(400, "单卡设备查询不需要分页位置")
        end
        local key = "license:" .. license
        local card = ctx.data.get(key)
        rows = card and { { key = key, value = card } } or {}
    else
        rows, page_cursor = ctx.data.page("license:", after)
    end
    local items = {}
    -- 为外层 JSON 和游标留出 128 字节，超出预算时整张卡的设备从下一张卡继续。
    local remaining = 65536 - 128
    local last
    for _, row in ipairs(rows) do
        local card = row.value
        local id = row.key:sub(9)
        local active = entitlement.license_status(card, ctx.now) == "active"
        local effect = card.devices and entitlement.unbind_effect(ctx, card)
        local bound = card.devices or {}
        -- 在线状态按活跃会话的设备字段汇总，绑定的设备都标记后停止扫描。
        local online = {}
        if active and #bound > 0 then
            for _, device in ipairs(bound) do
                online[device] = false
            end
            local seen, cursor = 0
            repeat
                local sessions
                sessions, cursor = ctx.live.page(id .. ".", cursor)
                for _, session in ipairs(sessions) do
                    local device = session.value.info.device
                    if online[device] == false then
                        online[device] = true
                        seen = seen + 1
                    end
                end
            until not cursor or seen == #bound
        end
        local card_items, size = {}, 0
        for _, device in ipairs(bound) do
            local item = card.usage and card.usage[device] or {}
            item.device, item.key, item.license = device, card.key, id
            item.unbind_effect = effect
            item.online = online[device] == true
            card_items[#card_items + 1] = item
            size = size + ctx.json_size(item) + 1
        end
        if size > 0 and remaining < size and #items > 0 then
            return { items = items, after = last }
        end
        remaining = remaining - size
        for _, item in ipairs(card_items) do
            items[#items + 1] = item
        end
        last = row.key
    end
    return { items = items, after = page_cursor, license = license }
end

return { limit = device_limit, id = device_id, bind = bind, list = devices }
