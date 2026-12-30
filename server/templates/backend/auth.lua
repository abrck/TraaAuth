local sessions = require("backend.sessions")
local entitlement = require("backend.entitlement")
local devices = require("backend.devices")
local users = require("backend.users")
local validate = require("backend.validate")
local shield = require("backend.shield")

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
    if validate.supports_key(ctx) then
        return "key"
    end
    return "password"
end

local function activate_and_start(ctx, id, card, device, owner, factors, taint)
    local limit = devices.limit(ctx, card)
    local matched_device
    if limit then
        if not device then
            ctx.reject(400, "请提供设备标识")
        end
        matched_device = devices.resolve_existing(ctx, card, device, factors)
        if matched_device then
            sessions.invalidate_device(ctx, id, matched_device)
        end
        if ctx.live.count(id .. ".") >= limit then
            ctx.reject(409, "同时在线设备数已达上限")
        end
    end
    local bound_device = devices.bind(ctx, card, device, limit, factors, id, matched_device)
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
    local reply = sessions.start(ctx, id, bound_device, card.expires, owner, taint)
    reply.license_id = id
    reply.card_type_id = card.card_type_id
    reply.entitlements = entitlement.resolve_entitlements(ctx, card)
    reply.metadata = card.metadata
    if owner then
        reply.owner = owner
    end
    return reply
end

local function login(ctx)
    local device = devices.id(ctx)
    local factors = shield.parse_factors(ctx)
    local taint = shield.check_env(ctx)

    local method = resolve_login_method(ctx)

    if method == "key" then
        if not validate.supports_key(ctx) then
            ctx.reject(403, "当前软件未开启卡密登录")
        end
        local key = ctx.input.key
        if type(key) ~= "string" or key == "" then
            ctx.reject(403, "请输入卡密")
        end
        if #key > 128 then
            ctx.reject(403, "授权无效")
        end
        local id = ctx.sha256(key)
        local card = entitlement.check_license(ctx, id)
        if card.owner ~= nil then
            ctx.reject(403, "该卡密已归属账号，请使用账号密码登录")
        end
        local reply = activate_and_start(ctx, id, card, device, nil, factors, taint)
        reply.method = "key"
        return reply
    end

    if not validate.supports_password(ctx) then
        ctx.reject(403, "当前软件未开启账号密码登录")
    end
    local uname, user
    if ctx.input.auth_token ~= nil then
        uname, user = users.verify_auth_token(ctx, ctx.input.auth_token)
    else
        uname, user = users.authenticate_credentials(ctx, ctx.input.username, ctx.input.password)
    end
    if user.banned then
        ctx.reject(403, "账号已封禁")
    end
    local id, card = users.pick_login_license(ctx, uname, ctx.input.license_id)
    user.last_login = ctx.now
    user.last_ip = ctx.client.ip
    ctx.data.set("user:" .. uname, user)
    local reply = activate_and_start(ctx, id, card, device, uname, factors, taint)
    reply.method = "password"
    reply.username = user.username
    return reply
end

local function match_bound_device(ctx, card, raw)
    if type(raw) ~= "string" or raw == "" or #raw > 128 then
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

    if not card.unbinds or card.unbinds <= 0 then
        ctx.reject(403, "剩余解绑次数不足")
    end
    validate.check_unbind_cooldown(ctx, card)
    if ctx.live.count(id .. ".") > MAX_UNBIND_SESSIONS then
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

return { login = login, check_license = entitlement.check_license, unbind = unbind }
