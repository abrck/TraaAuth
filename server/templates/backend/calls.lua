local sessions = require("backend.sessions")
local activity = require("backend.activity")
local queue = require("backend.queue")
local calls = {
    try_request = queue.try_request,
    request = queue.request,
    send = queue.send,
    result = queue.result,
}

function calls.push(ctx)
    local slot, live = sessions.check(ctx)
    local info = live.info
    local remaining = info.deadline - ctx.now
    local interval = sessions.interval(ctx)
    -- 同一批登录按展示 ID 错开首次确认，后续按配置间隔确认。
    if info.touched == info.started and interval > 1 then
        local spread = math.min(interval / 2, interval - 1)
        interval = interval - spread * tonumber(info.id:sub(1, 4), 16) / 65535
    end
    local delay = info.touched + interval - ctx.now
    local expires = info.license_expires or math.huge
    if delay <= 0 and not live.challenge then
        live.challenge = ctx.random()
        ctx.live.set(slot, live, remaining)
        -- 挑战发出后连接进入等待确认；随帧带回等待上限，下一轮无需先空跑一次 push 才进入等待。
        return {
            type = "verify",
            challenge = live.challenge,
            follow = { watch = info.id, wait = math.min(remaining, expires - ctx.now) },
        }
    end
    local request = queue.deliver(ctx, info.id)
    if request then
        return request
    end
    -- 挑战发出后仍可下发调用。只有有效确认才会更新租约并唤醒下一轮。
    return {
        watch = info.id,
        wait = math.min(live.challenge and remaining or delay, remaining, expires - ctx.now),
    }
end

function calls.confirm(ctx)
    local slot, live = sessions.check(ctx)
    if type(ctx.input.challenge) ~= "string" or live.challenge ~= ctx.input.challenge then
        ctx.reject(409, "验证请求无效或已处理")
    end
    live.challenge = nil
    local timeout = sessions.timeout(ctx)
    local expires = live.info.license_expires
    local interval = sessions.interval(ctx)
    activity.touch(ctx, slot, live, timeout, interval)
    -- 续期后的下一次检查间隔随唤醒交给等待方，省去确认提交后的空转 push。
    ctx.notify(live.info.id, math.min(interval, timeout, (expires or math.huge) - ctx.now))
    return { valid_for = math.min(timeout, (expires or math.huge) - ctx.now) }
end

function calls.reply(ctx)
    local _, live = sessions.check(ctx)
    return queue.reply(ctx, live.info.id)
end

return calls
