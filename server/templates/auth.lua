local sessions = require("sessions")
local activity = require("activity")

local function check_license(ctx, id)
    local card = ctx.data.get("license:" .. id)
    if not card then
        ctx.reject(403, "授权无效")
    end
    if card.banned then
        ctx.reject(403, "卡密已封禁")
    end
    if card.frozen then
        ctx.reject(403, "卡密已冻结")
    end
    if card.expires and card.expires <= ctx.now then
        ctx.reject(403, "授权已到期")
    end
    return card
end

local function login(ctx)
    local devices = require("devices")
    local key, device = ctx.input.key, devices.id(ctx)
    if type(key) ~= "string" then
        ctx.reject(403, "请输入卡密")
    end
    if ctx.settings.free_mode then
        return sessions.start(ctx, nil, device)
    end
    if #key < 1 or #key > 128 then
        ctx.reject(403, "授权无效")
    end
    local id = ctx.sha256(key)
    local card = check_license(ctx, id)
    if ctx.live.count(id .. ".") >= (card.max_sessions or 1) then
        ctx.reject(409, "并发会话数已达上限")
    end
    devices.bind(ctx, card, device, devices.limit(ctx, card))
    if not card.activated then
        card.activated = ctx.now
        if card.days then
            card.expires = ctx.now + card.days * 86400
        end
        if card.hours then
            card.expires = ctx.now + card.hours * 3600
        end
    end
    if not card.first then
        card.first = { time = ctx.now, ip = ctx.client.ip }
    end
    ctx.data.set("license:" .. id, card)
    return sessions.start(ctx, id, device, card.expires)
end

local function unbind(ctx)
    local _, live, card = sessions.check(ctx)
    local id = live.info.license
    if not id then
        ctx.reject(403, "免费模式没有绑定设备")
    end
    if not card.unbinds or card.unbinds <= 0 then
        ctx.reject(403, "剩余解绑次数不足")
    end
    if not live.info.device then
        ctx.reject(403, "当前设备未绑定")
    end
    activity.unbind(ctx, card, live.info.device)
    card.unbinds = card.unbinds - 1
    activity.invalidate(ctx, id)
    ctx.data.set("license:" .. id, card)
    activity.audit(ctx, "自主解绑", id, live.info.device, live.info.id)
    return { unbound = true, remaining = card.unbinds }
end

return { login = login, check_license = check_license, unbind = unbind }
