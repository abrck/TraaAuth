local activity = require('activity')
local defaults = require('config.settings')

local function timeout(ctx) return ctx.settings.session_timeout or defaults.session_timeout end
local function interval(ctx)
    return ctx.settings.verify_interval or defaults.verify_interval
end

local function start_session(ctx, slot, id, device, expires)
    local secret = ctx.random()
    activity.record(ctx,slot,secret,id,device,timeout(ctx),interval(ctx),expires)
    return {session=slot..'.'..secret,expires=expires,valid_for=math.min(timeout(ctx), (expires or math.huge)-ctx.now),
        update=ctx.settings.auto_update and {version=ctx.settings.version,url=ctx.settings.update_url} or nil}
end

local function check_session(ctx)
    local session = ctx.input.session
    if type(session) ~= 'string' or #session > 194 then ctx.reject(401,'请重新登录') end
    local slot, secret = session:match('^([%x]+%.[%a%d]+)%.(%x+)$')
    if not slot then slot, secret = session:match('^(free%.%x+)%.(%x+)$') end
    if not slot or #secret ~= 64 then ctx.reject(401,'请重新登录') end
    local live = ctx.live.get(slot)
    if not live or live.digest ~= ctx.sha256(secret) then ctx.reject(401,'请重新登录') end
    local card
    if live.info.license then
        card = require('auth').check_license(ctx, live.info.license)
        live.info.license_expires = card.expires
    end
    return slot,live,card
end

local function logout(ctx)
    local slot,live = check_session(ctx)
    activity.finish(ctx,live.info,'logout')
    ctx.live.delete(slot)
    activity.audit(ctx,'退出',live.info.license,live.info.device,live.info.id)
    return {logged_out=true}
end

return {
    start = start_session,
    check = check_session,
    interval = interval,
    timeout = timeout,
    logout = logout,
}
