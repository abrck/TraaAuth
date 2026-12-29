local sessions = require("backend.sessions")
local activity = require("backend.activity")

local entitlement = require("backend.entitlement")
local devices = require("backend.devices")
-- public 作用域每次 20 万指令；会话过多时让管理员走 manage 预算，避免做到一半回滚。
local MAX_SELF_UNBIND_SESSIONS = 500

local function login(ctx)
    local device = devices.id(ctx)
    if ctx.settings.free_mode then
        return sessions.start(ctx, nil, device)
    end
    local key = ctx.input.key
    if type(key) ~= "string" then
        ctx.reject(403, "请输入卡密")
    end
    if #key < 1 or #key > 128 then
        ctx.reject(403, "授权无效")
    end
    local id = ctx.sha256(key)
    local card = entitlement.check_license(ctx, id)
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
    if ctx.live.count(id .. ".") > MAX_SELF_UNBIND_SESSIONS then
        ctx.reject(409, "当前在线会话过多，请由管理员后台解绑")
    end
    entitlement.unbind(ctx, card, live.info.device)
    card.unbinds = card.unbinds - 1
    if ctx.settings.unbind_policy == "reset" then
        activity.invalidate(ctx, id)
    else
        activity.invalidate_device(ctx, id, live.info.device)
    end
    ctx.data.set("license:" .. id, card)
    activity.audit(ctx, "自主解绑", id, live.info.device, live.info.id)
    return { unbound = true, remaining = card.unbinds }
end

return { login = login, check_license = entitlement.check_license, unbind = unbind }
