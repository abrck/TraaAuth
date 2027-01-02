-- 通用滑窗限流与防爆破冷却原语：供 IP 认证锁定、账号密码防爆破与自助注册频控共同复用。
local defaults = require("config").defaults

local ratelimit = {}

local IP_FAIL_PREFIX = "ip_fail:"

function ratelimit.ip_key(ctx, prefix)
    local ip = ctx.client and ctx.client.ip
    if type(ip) ~= "string" or ip == "" then
        return nil
    end
    return prefix .. ctx.sha256(ip)
end

local function ip_fail_key(ctx)
    return ratelimit.ip_key(ctx, IP_FAIL_PREFIX)
end

local function ip_lock_policy(ctx)
    local max_failures = ctx.settings.max_auth_failures
    if max_failures == nil then
        max_failures = defaults.max_auth_failures
    end
    local lock_seconds = ctx.settings.auth_lock_seconds or defaults.auth_lock_seconds
    return max_failures, lock_seconds
end

-- 通用滑窗拒绝检查：检查是否已锁定或达到计数上限。
function ratelimit.check(ctx, key, max_count, message)
    if not key or max_count <= 0 then
        return
    end
    local rec = ctx.live.get(key)
    if not rec then
        return
    end
    if rec.locked_until and rec.locked_until > ctx.now then
        ctx.reject(429, message)
    end
    if not rec.locked_until and (rec.count or 0) >= max_count then
        ctx.reject(429, message)
    end
end

-- 通用滑窗计数递增（persist_on_reject 控制事务回滚后是否仍保留失败记录）。
function ratelimit.bump(ctx, key, window_sec, max_count, message, persist_on_reject)
    if not key or max_count <= 0 then
        return
    end
    local rec = ctx.live.get(key)
    local first = rec and rec.first or ctx.now
    if first + window_sec <= ctx.now then
        first = ctx.now
        rec = nil
    end
    local count = (rec and rec.count or 0) + 1
    if count >= max_count then
        ctx.live.set(key, {
            count = count,
            first = first,
            locked_until = ctx.now + window_sec,
        }, window_sec, persist_on_reject == true)
        if message then
            ctx.reject(429, message)
        end
        return
    end
    local remaining = math.max(1, first + window_sec - ctx.now)
    ctx.live.set(key, { count = count, first = first }, remaining, persist_on_reject == true)
end

function ratelimit.clear(ctx, key)
    if key then
        ctx.live.delete(key)
    end
end

function ratelimit.check_ip_lock(ctx)
    local max_failures = ip_lock_policy(ctx)
    if max_failures <= 0 then
        return
    end
    ratelimit.check(
        ctx,
        ip_fail_key(ctx),
        max_failures,
        "请求失败次数过多，请稍后再试"
    )
end

function ratelimit.record_ip_fail(ctx)
    local max_failures, lock_seconds = ip_lock_policy(ctx)
    if max_failures <= 0 then
        return
    end
    ratelimit.bump(
        ctx,
        ip_fail_key(ctx),
        lock_seconds,
        max_failures,
        "请求失败次数过多，请稍后再试",
        true
    )
end

function ratelimit.clear_ip_fail(ctx)
    ratelimit.clear(ctx, ip_fail_key(ctx))
end

return ratelimit
