local activity = require('activity')

local function device_limit(ctx, card)
    if ctx.settings.free_mode then return nil end
    if ctx.settings.verify_device == true then return card.max_devices or 1 end
    if ctx.settings.verify_device == nil then return card.max_devices end
end

local function device_id(ctx)
    local device = ctx.input.device
    if type(device)=='string' and #device <= 128 and device:find('%S') then return ctx.sha256(device) end
end

local function bind(ctx, card, device, limit)
    if not limit then return end
    if not device then ctx.reject(400,'请提供设备标识') end
    card.devices,card.usage = card.devices or {},card.usage or {}
    local found = false
    for _, saved in ipairs(card.devices) do if saved == device then found = true; break end end
    if not found then
        if #card.devices >= limit then ctx.reject(403,'绑定设备数已达上限') end
        table.insert(card.devices,device)
    end
    local info = card.usage[device] or {uses=0}
    info.uses,info.touched,info.ip = info.uses+1,ctx.now,ctx.client.ip
    card.usage[device] = info
end

local function devices(ctx)
    local rows, after = ctx.data.page('license:',ctx.input.after)
    local items = {}
    for _,row in ipairs(rows) do
        local card = row.value
        local active = activity.license_status(card, ctx.now) == 'active'
        local effect = card.devices and activity.unbind_effect(ctx, card)
        for n,device in ipairs(card.devices or {}) do
            local item = card.usage and card.usage[device] or {}
            item.device, item.key, item.license = device,card.key,row.key:sub(9)
            item.unbind_effect = effect
            item.primary, item.limit = n == 1,device_limit(ctx,card)
            local live = active and (ctx.live.get(item.license..'.'..device) or ctx.live.get(item.license..'.single'))
            item.online = live and live.info.device == device or false
            items[#items+1] = item
        end
    end
    return {items=items,after=after}
end

return { limit = device_limit, id = device_id, bind = bind, list = devices }
