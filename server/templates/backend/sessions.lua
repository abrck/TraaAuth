local entitlement = require("backend.entitlement")
local queue = require("backend.queue")
local activity = require("backend.activity")
local defaults = require("config.settings")

local function timeout(ctx)
    return ctx.settings.session_timeout or defaults.session_timeout
end
local function interval(ctx)
    return ctx.settings.verify_interval or defaults.verify_interval
end

local function start_session(ctx, id, device, expires)
    local secret = ctx.random()
    local session_id, slot =
        activity.record(ctx, secret, id, device, timeout(ctx), interval(ctx), expires)
    if ctx.settings.auto_update then
        queue.send(
            ctx,
            session_id,
            "update",
            { version = ctx.settings.version, url = ctx.settings.update_url }
        )
    end
    return {
        session = slot .. "." .. secret,
        expires = expires,
        valid_for = math.min(timeout(ctx), (expires or math.huge) - ctx.now),
    }
end

local function valid_session(ctx)
    local session = ctx.session
    if type(session) ~= "string" or #session > 146 then
        ctx.reject(401, "请重新登录")
    end
    local slot, secret = session:match("^([%x]+%.[%a%d]+)%.(%x+)$")
    if not slot then
        slot, secret = session:match("^(free%.%x+)%.(%x+)$")
    end
    if not slot or #secret ~= 64 then
        ctx.reject(401, "请重新登录")
    end
    local live = ctx.live.get(slot)
    if not live or live.digest ~= ctx.sha256(secret) then
        ctx.reject(401, "请重新登录")
    end
    return slot, live
end

local function check_session(ctx)
    local slot, live = valid_session(ctx)
    local card
    if live.info.license then
        card = entitlement.check_license(ctx, live.info.license)
        if live.info.license_expires ~= card.expires then
            live.info.license_expires = card.expires
            ctx.live.set(slot, live, live.info.deadline - ctx.now)
        end
    end
    return slot, live, card
end

-- 游标只在同一张卡的在线会话内移动，不向调用方暴露登录凭据或整条临时记录。
local function for_license(ctx, id, after)
    if type(id) ~= "string" or #id ~= 64 or id:find("[^%x]") then
        ctx.reject(400, "请提供卡密 ID")
    end
    local prefix = id .. "."
    if after ~= nil and (type(after) ~= "string" or #after ~= 16 or after:find("[^%x]")) then
        ctx.reject(400, "分页位置无效")
    end
    entitlement.check_license(ctx, id)
    local rows, cursor = ctx.live.page(prefix, after and prefix .. after)
    for i, row in ipairs(rows) do
        local info = row.value.info
        rows[i] = { id = info.id, device = info.device }
    end
    return rows, cursor and cursor:sub(#prefix + 1)
end

local function logout(ctx)
    local slot, live = valid_session(ctx)
    activity.finish(ctx, live.info, "logout")
    ctx.live.delete(slot)
    activity.audit(ctx, "退出", live.info.license, live.info.device, live.info.id)
    return { logged_out = true }
end

local function close(ctx)
    local slot, live = valid_session(ctx)
    activity.finish(ctx, live.info, "offline")
    ctx.live.delete(slot)
    return { closed = true }
end

return {
    start = start_session,
    check = check_session,
    for_license = for_license,
    interval = interval,
    timeout = timeout,
    logout = logout,
    close = close,
}
