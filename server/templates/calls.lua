local sessions = require('sessions')
local activity = require('activity')
local calls = {}

-- 空 Lua 表通常编码成数组，C 和 Lua 回调都约定接收 JSON 对象。
local function object(ctx, value)
    local result = ctx.json_object()
    for name, field in pairs(value) do
        if type(name) ~= 'string' then ctx.reject(400, '请提供 JSON 对象') end
        result[name] = field
    end
    return result
end

-- 同一次登录只保留一个待答调用。展示 ID 和登录凭据分开使用。
function calls.request(ctx, id, method, params)
    if type(id) ~= 'string' or #id ~= 16 or type(method) ~= 'string' or #method > 64
        or not method:match('^[%a_][%w_]*$') or type(params) ~= 'table' then
        ctx.reject(400, '请提供会话 ID、函数名和参数对象')
    end
    local info = ctx.live.get('recent:' .. id)
    local live = info and ctx.live.get(info.slot)
    if not live or live.info.id ~= id then ctx.reject(409, '会话已结束') end
    if info.license then require('auth').check_license(ctx, info.license) end
    local key = 'pending:' .. id
    if ctx.live.get(key) then ctx.reject(409, '上一次调用尚未结束') end
    local request = {type='call', id=ctx.random(), method=method, params=object(ctx, params)}
    if ctx.json_size(request) > 16384 then ctx.reject(413, '调用超过 16 KiB') end
    ctx.live.set(key, request, 30)
    ctx.live.set('result:' .. request.id, {status='pending'}, 30)
    ctx.notify(id)
    return request.id
end

function calls.result(ctx, id)
    if type(id) ~= 'string' or #id ~= 64 then ctx.reject(400, '无效的调用 ID') end
    return ctx.live.get('result:' .. id) or {status='expired'}
end

function calls.poll(ctx)
    local slot, live = sessions.check(ctx)
    local info = live.info
    local remaining = info.deadline - ctx.now
    local interval = sessions.interval(ctx)
    -- 同一批登录按展示 ID 错开首次确认。重复轮询不改变时刻，后续按配置间隔确认。
    if info.touched == info.started and interval > 1 then
        local spread = math.min(interval / 2, interval - 1)
        interval = interval - spread * tonumber(info.id:sub(1, 4), 16) / 65535
    end
    local delay = info.touched + interval - ctx.now
    if delay <= 0 then
        -- 挑战跟随本次登录，重复轮询不延长有效期。
        if not live.challenge then
            live.challenge = ctx.random()
            ctx.live.set(slot, live, remaining)
        end
        return {type='verify', challenge=live.challenge}
    end
    local request = ctx.live.get('pending:' .. info.id)
    if request then return request end
    local expires = info.license_expires or math.huge
    return {watch=info.id, wait=math.min(delay, remaining, expires - ctx.now)}
end

function calls.confirm(ctx)
    local slot, live = sessions.check(ctx)
    if type(ctx.input.challenge) ~= 'string' or live.challenge ~= ctx.input.challenge then
        ctx.reject(409, '验证请求无效或已处理')
    end
    live.challenge = nil
    local timeout = sessions.timeout(ctx)
    local expires = live.info.license_expires
    activity.touch(ctx, slot, live, timeout, sessions.interval(ctx))
    return {valid_for=math.min(timeout, (expires or math.huge)-ctx.now)}
end

function calls.reply(ctx)
    local _, live = sessions.check(ctx)
    local key = 'pending:' .. live.info.id
    local request = ctx.live.get(key)
    local input = ctx.input
    if not request or request.id ~= input.id then ctx.reject(409, '调用已失效') end
    local answer
    if type(input.result) == 'table' and input.error == nil then
        answer = {status='done', result=object(ctx, input.result)}
    elseif type(input.error) == 'string' and #input.error <= 256 and input.result == nil then
        answer = {status='error', error=input.error}
    else ctx.reject(400, '请返回结果对象或错误') end
    ctx.live.delete(key)
    ctx.live.set('result:' .. request.id, answer, 60)
    return {accepted=true}
end

return calls
