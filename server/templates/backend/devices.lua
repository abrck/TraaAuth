local entitlement = require("backend.entitlement")
-- 卡密记录（含设备与使用信息）整体受单条 64 KiB 上限约束，留足最坏字段开销后的安全上限。
local MAX_DEVICES = 200
-- 单次请求最多顺序扫描的卡密数；无设备的软件也能用 after 游标分页，避免每次刷新全表扫描。
local SCAN_CARDS = 2000

local function device_limit(ctx, card)
    if ctx.settings.free_mode then
        return nil
    end
    if ctx.settings.verify_device ~= false then
        local limit = card.max_devices or 1
        return limit > MAX_DEVICES and MAX_DEVICES or limit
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

-- 游标表示“某张卡已返回 offset 个设备之后继续”，单卡和跨卡页面使用同一格式，
-- 下一项从该卡的第 offset + 1 个设备开始。
local function cursor(ctx)
    local after = ctx.input.after
    if after == nil then
        return nil
    end
    if type(after) ~= "string" then
        ctx.reject(400, "分页位置无效")
    end
    local id, offset = after:match("^license:([0-9a-f]+):(%d+)$")
    if not id or #id ~= 64 or #offset > 6 or (#offset > 1 and offset:sub(1, 1) == "0") then
        ctx.reject(400, "分页位置无效")
    end
    return id, tonumber(offset)
end

local function devices(ctx)
    local license = entitlement.license_filter(ctx)
    local start_id, offset = cursor(ctx)
    if start_id and license and start_id ~= license then
        ctx.reject(400, "分页位置无效")
    end
    local items, used = {}, 0
    -- 为外层 JSON 和游标留出余量；单个设备项最多约 1 KiB，第一项总能放入空页。
    local limit = 65536 - 256
    -- 返回下一项序号减一，表示本页在此停止；nil 表示这张卡的设备已全部返回。
    local function add_card(id, card, start)
        local bound = card.devices or {}
        if start > #bound then
            return nil
        end
        local active = entitlement.license_status(card, ctx.now) == "active"
        local effect = entitlement.unbind_effect(ctx, card)
        -- 在线状态按活跃会话的设备字段汇总，绑定的设备都标记后停止扫描。
        local online = {}
        if active then
            for _, device in ipairs(bound) do
                online[device] = false
            end
            local seen, live_after = 0, nil
            repeat
                local sessions
                sessions, live_after = ctx.live.page(id .. ".", live_after)
                for _, session in ipairs(sessions) do
                    local device = session.value.info.device
                    if online[device] == false then
                        online[device] = true
                        seen = seen + 1
                    end
                end
            until not live_after or seen == #bound
        end
        for i = start, #bound do
            local device = bound[i]
            local item = card.usage and card.usage[device] or {}
            item.device, item.key, item.license = device, card.key, id
            item.unbind_effect = effect
            item.online = online[device] == true
            local size = ctx.json_size(item) + 1
            if #items > 0 and used + size > limit then
                return i - 1
            end
            items[#items + 1] = item
            used = used + size
        end
        return nil
    end
    local function result(stop_id, stop_offset)
        return {
            items = items,
            after = stop_id and ("license:" .. stop_id .. ":" .. stop_offset) or nil,
            license = license,
        }
    end

    if license then
        local card = ctx.data.get("license:" .. license)
        local stop = card and add_card(license, card, (offset or 0) + 1)
        if stop then
            return result(license, stop)
        end
        return result()
    end

    local after = nil
    local scanned = 0
    if start_id then
        local key = "license:" .. start_id
        local card = ctx.data.get(key)
        if card then
            local stop = add_card(start_id, card, offset + 1)
            if stop then
                return result(start_id, stop)
            end
            scanned = scanned + 1
        end
        after = key
    end
    while true do
        local rows, page_cursor = ctx.data.page("license:", after)
        for index, row in ipairs(rows) do
            local id = row.key:sub(9)
            local stop = add_card(id, row.value, 1)
            if stop then
                return result(id, stop)
            end
            scanned = scanned + 1
            if scanned >= SCAN_CARDS then
                if index < #rows or page_cursor then
                    return result(id, #(row.value.devices or {}))
                end
                return result()
            end
        end
        if not page_cursor then
            break
        end
        after = page_cursor
    end
    return result()
end

return { limit = device_limit, id = device_id, bind = bind, list = devices, max = MAX_DEVICES }
