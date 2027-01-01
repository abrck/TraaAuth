-- 实时心跳挑战（push）与客户端续验确认（confirm）。
local sessions = require("backend.sessions")

local heartbeat = {}

function heartbeat.push(ctx)
    local slot, live = sessions.check(ctx)
    local info = live.info
    local remaining = info.deadline - ctx.now
    local interval = sessions.interval(ctx)
    if info.touched == info.started and interval > 1 then
        local spread = math.min(interval / 2, interval - 1)
        interval = interval - spread * tonumber(info.id:sub(1, 4), 16) / 65535
    end
    local delay = info.touched + interval - ctx.now
    local expires = info.license_expires or math.huge
    if delay <= 0 and not live.challenge then
        live.challenge = ctx.random()
        ctx.live.set(slot, live, remaining)
        return {
            type = "verify",
            challenge = live.challenge,
            follow = { watch = info.id, wait = math.min(remaining, expires - ctx.now) },
        }
    end
    return {
        watch = info.id,
        wait = math.min(live.challenge and remaining or delay, remaining, expires - ctx.now),
    }
end

function heartbeat.confirm(ctx)
    local slot, live = sessions.check(ctx)
    if type(ctx.input.challenge) ~= "string" or live.challenge ~= ctx.input.challenge then
        ctx.reject(409, "验证请求无效或已处理")
    end
    live.challenge = nil
    local lease_timeout = sessions.timeout(ctx)
    local expires = live.info.license_expires
    local verify_interval = sessions.interval(ctx)
    sessions.touch(ctx, slot, live, lease_timeout, verify_interval)
    ctx.notify(
        live.info.id,
        math.min(verify_interval, lease_timeout, (expires or math.huge) - ctx.now)
    )
    return { valid_for = math.min(lease_timeout, (expires or math.huge) - ctx.now) }
end

return heartbeat
