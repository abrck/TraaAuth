-- 终端登录激活与自助解绑：仅在卡密字段实际变更时落盘，避免已激活卡重连触发无谓 WAL 写入与缓存失效。
local sessions = require("backend.sessions")
local entitlement = require("backend.entitlement")
local devices = require("backend.devices")
local validate = require("backend.validate")
local ratelimit = require("backend.ratelimit")
local fingerprint = require("backend.fingerprint")

local MAX_UNBIND_SESSIONS = 500

local function resolve_login_method(ctx)
    local explicit = ctx.input.method
    if explicit ~= nil then
        if explicit ~= "key" and explicit ~= "password" then
            ctx.reject(400, "不支持的登录方式")
        end
        return explicit
    end
    if ctx.input.key ~= nil and ctx.input.key ~= "" then
        return "key"
    end
    if ctx.input.auth_token ~= nil or ctx.input.username ~= nil then
        return "password"
    end
    return "key"
end

local function activate_and_start(ctx, id, card, device, owner, factors, role, preloaded_ct)
    local mode = card.seat_mode
    local limit = devices.limit(ctx, card)
    local bound_device = device
    local dirty = false

    if mode == "node_locked" and limit then
        if not device then
            ctx.reject(400, "请提供设备标识")
        end
        local matched_device = devices.resolve_existing(ctx, card, device, factors)
        if matched_device then
            sessions.invalidate_device(ctx, id, matched_device)
        end
        if ctx.live.count(sessions.prefix(id)) >= limit then
            ctx.reject(409, "同时在线设备数已达上限")
        end
        bound_device = devices.bind(ctx, card, device, limit, factors, id, matched_device)
        dirty = true
    elseif mode == "floating" and limit then
        if device then
            sessions.invalidate_device_owner(ctx, id, device, owner)
        end
        if ctx.live.count(sessions.prefix(id)) >= limit then
            ctx.reject(409, "并发席位已满")
        end
    end

    if not card.activated then
        card.activated = ctx.now
        if card.hours then
            card.expires = ctx.now + card.hours * 3600
        end
        dirty = true
    end
    if not card.first then
        card.first = { time = ctx.now, ip = ctx.client.ip }
        dirty = true
    end
    if dirty then
        ctx.data.set("license:" .. id, card)
    end
    local reply = sessions.start(ctx, id, bound_device, card.expires, owner)
    reply.license_id = id
    reply.card_type_id = card.card_type_id
    reply.seat_mode = mode
    reply.entitlements = entitlement.resolve_entitlements(ctx, card, nil, preloaded_ct)
    if owner then
        reply.owner = owner
    end
    if role then
        reply.role = role
    end
    ratelimit.clear_ip_fail(ctx)
    return reply
end

local function login(ctx)
    ratelimit.check_ip_lock(ctx)
    local device = devices.id(ctx)
    local factors = fingerprint.parse(ctx)

    local method = resolve_login_method(ctx)

    if method == "key" then
        local key = ctx.input.key
        if type(key) ~= "string" or key == "" then
            ratelimit.record_ip_fail(ctx)
            ctx.reject(403, "请输入卡密")
        end
        if #key > 128 then
            ratelimit.record_ip_fail(ctx)
            ctx.reject(403, "授权无效")
        end
        local id = ctx.sha256(key)
        local raw_card = ctx.data.get("license:" .. id)
        if not raw_card then
            ratelimit.record_ip_fail(ctx)
            ctx.reject(403, "授权无效")
        end
        local card, ct = entitlement.check_license(ctx, id, raw_card)
        if card.owner ~= nil or (card.members and #card.members > 0) then
            ctx.reject(403, "该卡密已归属账号，请使用账号密码登录")
        end
        if card.require_user == true or (ct and ct.require_user == true) then
            ctx.reject(403, "该授权仅限绑定账号使用，请先注册或登录账号认领")
        end
        local reply = activate_and_start(ctx, id, card, device, nil, factors, nil, ct)
        reply.method = "key"
        return reply
    end

    local users = require("backend.users")
    local uname, user
    if ctx.input.auth_token ~= nil then
        uname, user = users.verify_auth_token(ctx, ctx.input.auth_token)
    else
        uname, user = users.authenticate_credentials(ctx, ctx.input.username, ctx.input.password)
    end
    if user.banned then
        ctx.reject(403, "账号已封禁")
    end
    local id, card, role, ct = users.pick_login_license(ctx, uname, ctx.input.license_id)
    user.last_login = ctx.now
    user.last_ip = ctx.client.ip
    ctx.data.set("user:" .. uname, user)
    local reply = activate_and_start(ctx, id, card, device, uname, factors, role, ct)
    reply.method = "password"
    reply.username = user.username
    return reply
end

local function match_bound_device(ctx, card, raw)
    if type(raw) ~= "string" or raw == "" or #raw > 128 or not raw:find("%S") then
        ctx.reject(400, "请提供有效的设备标识")
    end
    for _, saved in ipairs(card.devices or {}) do
        if saved == raw then
            return raw
        end
    end
    local hashed = ctx.sha256(raw)
    for _, saved in ipairs(card.devices or {}) do
        if saved == hashed then
            return hashed
        end
    end
    ctx.reject(404, "设备未绑定")
end

local function unbind(ctx)
    local id, card, target_device
    if ctx.input.auth_token ~= nil then
        local users = require("backend.users")
        local uname = users.verify_auth_token(ctx, ctx.input.auth_token)
        id = ctx.input.license_id
        if not validate.hex_lower(id, 64) then
            ctx.reject(400, "请提供有效的授权 ID")
        end
        card = entitlement.check_license(ctx, id)
        if card.owner ~= uname then
            ctx.reject(403, "无权操作该授权")
        end
        target_device = match_bound_device(ctx, card, ctx.input.device)
    else
        local _, live, live_card = sessions.check(ctx)
        id = live.info.license
        card = live_card
        if not id or not card then
            ctx.reject(403, "当前会话没有绑定设备")
        end
        if ctx.input.device ~= nil then
            target_device = match_bound_device(ctx, card, ctx.input.device)
        else
            target_device = live.info.device
            if not target_device then
                ctx.reject(403, "当前设备未绑定")
            end
        end
    end

    if card.seat_mode ~= "node_locked" then
        ctx.reject(400, "当前席位模式不绑定设备，无需解绑")
    end
    if not card.unbinds or card.unbinds <= 0 then
        ctx.reject(403, "剩余解绑次数不足")
    end
    validate.check_unbind_cooldown(ctx, card)
    if ctx.live.count(sessions.prefix(id)) > MAX_UNBIND_SESSIONS then
        ctx.reject(409, "当前在线会话过多，请由管理员后台解绑")
    end
    entitlement.unbind(ctx, card, target_device, id)
    card.unbinds = card.unbinds - 1
    card.last_unbind_at = ctx.now
    if ctx.settings.unbind_policy == "reset" then
        sessions.invalidate(ctx, id)
    else
        sessions.invalidate_device(ctx, id, target_device)
    end
    ctx.data.set("license:" .. id, card)
    return { unbound = true, remaining = card.unbinds }
end

return { login = login, unbind = unbind }
