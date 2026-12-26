-- 队列只持有待投递消息和回执，不解析会话凭据。
local entitlement = require("backend.entitlement")
local queue_api = {}
local capacity = 16
local lifetime = 30

-- 空 Lua 表通常编码成数组，C 和 Lua 回调都约定接收 JSON 对象。
local function object(ctx, value)
    local result = ctx.json_object()
    for name, field in pairs(value) do
        if type(name) ~= "string" then
            ctx.reject(400, "请提供 JSON 对象")
        end
        result[name] = field
    end
    return result
end

-- 队列只记录顺序和投递进度。每项各自到期，后续写入不会续期旧项。
local function pending(ctx, id)
    local queue = ctx.live.get("pending:" .. id)
    if not queue then
        return {}
    end
    local keys = {}
    for i, item in ipairs(queue) do
        keys[i] = (item.notify and "message:" or "result:") .. item.id
    end
    local active = ctx.live.get_many(keys)
    for i = #queue, 1, -1 do
        if not active[keys[i]] then
            table.remove(queue, i)
        end
    end
    return queue
end

local function save(ctx, id, queue)
    local key = "pending:" .. id
    if #queue == 0 then
        ctx.live.delete(key)
    else
        ctx.live.set(key, queue, lifetime)
    end
end

function queue_api.clear(ctx, id)
    local queue = ctx.live.get("pending:" .. id)
    if not queue then
        return
    end
    for _, item in ipairs(queue) do
        ctx.live.delete("message:" .. item.id)
        if not item.notify then
            ctx.live.delete("result:" .. item.id)
        end
    end
    ctx.live.delete("pending:" .. id)
end

local function enqueue(ctx, id, method, params, notify)
    if
        type(id) ~= "string"
        or #id ~= 16
        or id:find("[^%x]")
        or type(method) ~= "string"
        or #method > 64
        or not method:match("^[%a_][%w_]*$")
        or type(params) ~= "table"
    then
        ctx.reject(400, "请提供会话 ID、函数名和参数对象")
    end
    local request =
        { type = "call", id = ctx.random(), method = method, params = object(ctx, params) }
    if ctx.json_size(request) > 16384 then
        ctx.reject(413, "调用超过 16 KiB")
    end
    local info = ctx.live.get("recent:" .. id)
    local live = info and ctx.live.get(info.slot)
    if not live or live.info.id ~= id then
        return nil, "offline"
    end
    if info.license then
        entitlement.check_license(ctx, info.license)
    end
    local queue = pending(ctx, id)
    if #queue >= capacity then
        return nil, "busy"
    end
    queue[#queue + 1] = { id = request.id, notify = notify }
    save(ctx, id, queue)
    ctx.live.set("message:" .. request.id, request, lifetime)
    if not notify then
        ctx.live.set("result:" .. request.id, { status = "pending" }, lifetime)
    end
    ctx.notify(id)
    return notify or request.id
end

function queue_api.try_request(ctx, id, method, params)
    return enqueue(ctx, id, method, params)
end

function queue_api.request(ctx, id, method, params)
    local job, reason = queue_api.try_request(ctx, id, method, params)
    if not job then
        ctx.reject(409, reason == "busy" and "会话调用队列已满" or "会话已结束")
    end
    return job
end

function queue_api.send(ctx, id, method, params)
    return enqueue(ctx, id, method, params, true)
end

function queue_api.result(ctx, id)
    if type(id) ~= "string" or #id ~= 64 or id:find("[^%x]") then
        ctx.reject(400, "无效的调用 ID")
    end
    return ctx.live.get("result:" .. id) or { status = "expired" }
end

function queue_api.deliver(ctx, id)
    local queue, items, remaining = pending(ctx, id), {}, {}
    local budget = 60 * 1024 - ctx.json_size({ type = "batch", items = items })
    for _, item in ipairs(queue) do
        if not item.sent and budget > 0 then
            local key = "message:" .. item.id
            local msg = ctx.live.get(key)
            if item.notify then
                msg.type, msg.id = "notify", nil
            end
            budget = budget - ctx.json_size(msg) - (#items > 0 and 1 or 0)
            if budget >= 0 then
                items[#items + 1] = msg
                item.sent = true
                ctx.live.delete(key)
            end
        end
        if not (item.notify and item.sent) then
            remaining[#remaining + 1] = item
        end
    end
    if #items == 0 then
        return
    end
    save(ctx, id, remaining)
    return { type = "batch", items = items }
end

local function answer(ctx, input)
    if type(input.result) == "table" and input.error == nil then
        return { status = "done", result = object(ctx, input.result) }
    elseif type(input.error) == "string" and #input.error <= 256 and input.result == nil then
        return { status = "error", error = input.error }
    else
        ctx.reject(400, "请返回结果对象或错误")
    end
end

function queue_api.reply(ctx, id)
    local replies = ctx.input.items
    if type(replies) ~= "table" or #replies < 1 or #replies > capacity then
        ctx.reject(400, "请提供 1–16 条回执")
    end
    local queue = pending(ctx, id)
    for _, input in ipairs(replies) do
        if
            type(input) ~= "table"
            or type(input.id) ~= "string"
            or #input.id ~= 64
            or input.id:find("[^%x]")
        then
            ctx.reject(400, "请提供带调用 ID 的回执对象")
        end
        local found
        for i, item in ipairs(queue) do
            if input.id == item.id and item.sent then
                found = i
                break
            end
        end
        if not found then
            ctx.reject(409, "调用已失效")
        end
        ctx.live.set("result:" .. input.id, answer(ctx, input), 60)
        table.remove(queue, found)
    end
    save(ctx, id, queue)
    return { accepted = true }
end

return queue_api
