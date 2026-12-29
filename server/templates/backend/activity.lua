local entitlement = require("backend.entitlement")
local queue = require("backend.queue")
local activity = {}

-- 审查事件只关联本次登录的展示 ID，不用设备或 IP 推断旧记录。
function activity.audit(ctx, action, id, device, session_id)
    local serial = (ctx.data.get("audit_serial") or 0) + 1
    ctx.data.set("audit_serial", serial)
    local slot = tostring(serial % 500)
    local key = "audit:" .. slot
    -- 索引只保存主键。覆盖环形槽时在同一事务中撤掉旧关联。
    local old = serial > 500 and ctx.data.get(key)
    if old and old.license and old.license ~= id then
        ctx.data.delete("audit:#" .. old.license .. ":" .. slot)
    end
    if id and (not old or old.license ~= id) then
        ctx.data.set("audit:#" .. id .. ":" .. slot, key)
    end
    ctx.data.set(key, {
        serial = serial,
        action = action,
        time = ctx.now,
        license = id,
        device = device,
        ip = ctx.client.ip,
        session_id = session_id,
    })
end

function activity.touch(ctx, slot, session, timeout, verify_interval)
    local info = session.info
    info.touched, info.timeout, info.deadline = ctx.now, timeout, ctx.now + timeout
    info.verify_interval = verify_interval
    ctx.live.set(slot, session, timeout)
    local key = "recent:" .. info.id
    ctx.live.set(key, info, timeout + 300)
    if info.license then
        ctx.live.set("recent_card:" .. info.license .. ":" .. info.id, key, timeout + 300)
    end
end

function activity.record(ctx, secret, id, device, timeout, verify_interval, expires)
    local session_id = ctx.random():sub(1, 16)
    local slot = (id and (id .. ".") or "free.") .. session_id
    local info = {
        id = session_id,
        license = id,
        device = device,
        ip = ctx.client.ip,
        started = ctx.now,
        slot = slot,
        license_expires = expires,
    }
    activity.touch(
        ctx,
        slot,
        { digest = ctx.sha256(secret), info = info },
        timeout,
        verify_interval
    )
    activity.audit(ctx, "登录", id, device, session_id)
    return session_id, slot
end

local function finish_session(ctx, info, status, queued)
    if queued then
        queue.clear(ctx, info.id)
    end
    ctx.notify(info.id)
    info.status, info.ended = status, ctx.now
    ctx.live.set("recent:" .. info.id, info, info.deadline + 300 - ctx.now)
end

-- 提前结束不改变保留截止时间。
function activity.finish(ctx, info, status)
    finish_session(ctx, info, status, true)
end

function activity.invalidate(ctx, id)
    local prefix, rows, after = id .. "."
    repeat
        rows, after = ctx.live.page(prefix, after)
        local keys = {}
        for i, row in ipairs(rows) do
            keys[i] = "pending:" .. row.value.info.id
        end
        local pending = ctx.live.get_many(keys)
        for i, row in ipairs(rows) do
            finish_session(ctx, row.value.info, "offline", pending[keys[i]] ~= nil)
        end
    until not after
    ctx.live.delete_prefix(prefix)
end

function activity.invalidate_device(ctx, id, device)
    if not device then
        return activity.invalidate(ctx, id)
    end
    local prefix, after, slots = id .. ".", nil, {}
    repeat
        local rows
        rows, after = ctx.live.page(prefix, after)
        local keys = {}
        for i, row in ipairs(rows) do
            keys[i] = "pending:" .. row.value.info.id
        end
        local pending = #rows > 0 and ctx.live.get_many(keys) or {}
        for i, row in ipairs(rows) do
            if row.value.info.device == device then
                finish_session(ctx, row.value.info, "offline", pending[keys[i]] ~= nil)
                slots[#slots + 1] = row.value.info.slot
            end
        end
    until not after
    for _, slot in ipairs(slots) do
        ctx.live.delete(slot)
    end
end

local function session_status(ctx, info, live, card)
    local same = live and live.info.id == info.id
    if
        same
        and (not info.license or (card and entitlement.license_status(card, ctx.now) == "active"))
    then
        return "online"
    end
    -- 只用本次登录已知的时间，避免后续改卡改变历史原因。
    local expires = info.license_expires
    local cutoff = info.ended or info.deadline
    if expires and cutoff and expires <= ctx.now and expires < cutoff then
        return "expired", expires
    end
    if info.status then
        return info.status, info.ended
    end
    if info.deadline <= ctx.now then
        return "timeout", info.deadline
    end
    return "offline"
end

-- 按同一卡的索引页批读原记录，游标仍沿用 recent:<id> 和 audit:<slot>。
local function linked_page(storage, group, license, after, base)
    local prefix = group .. license .. ":"
    local rows, cursor = storage.page(prefix, after and prefix .. after:sub(#base + 1))
    local keys = {}
    for i, row in ipairs(rows) do
        keys[i] = row.value
    end
    local values = storage.get_many(keys)
    for i, key in ipairs(keys) do
        local item = values[key]
        assert(item and item.license == license, "活动索引与原记录不符")
        rows[i] = { key = key, value = item }
    end
    return rows, cursor and base .. cursor:sub(#prefix + 1)
end

local function activity_page(ctx, mode, after, license)
    local rows
    if mode == "sessions" then
        if
            after ~= nil
            and (
                type(after) ~= "string"
                or #after ~= 23
                or after:sub(1, 7) ~= "recent:"
                or after:sub(8):find("[^%x]")
            )
        then
            ctx.reject(400, "分页位置无效")
        end
        if license then
            rows, after = linked_page(ctx.live, "recent_card:", license, after, "recent:")
        else
            rows, after = ctx.live.page("recent:", after)
        end
    elseif mode == "audit" then
        if
            after ~= nil
            and (
                type(after) ~= "string"
                or #after < 7
                or #after > 9
                or after:sub(1, 6) ~= "audit:"
                or after:sub(7):find("[^%d]")
            )
        then
            ctx.reject(400, "分页位置无效")
        end
        if license then
            rows, after = linked_page(ctx.data, "audit:#", license, after, "audit:")
        else
            -- '#' < '/' < '0'，全局页跳过索引区，只读取数字槽。
            rows, after = ctx.data.page("audit:", after or "audit:/")
        end
    else
        ctx.reject(400, "记录类型无效")
    end
    local licenses, slots, seen = {}, {}, {}
    for _, row in ipairs(rows) do
        local item = row.value
        if item.license and not seen[item.license] then
            seen[item.license] = true
            licenses[#licenses + 1] = "license:" .. item.license
        end
        if mode == "sessions" and item.slot and not item.ended then
            slots[#slots + 1] = item.slot
        end
    end
    local cards = ctx.data.get_many(licenses)
    local online = ctx.live.get_many(slots)
    for i, row in ipairs(rows) do
        local item = row.value
        local card = item.license and cards["license:" .. item.license]
        local result =
            { license = item.license, key = card and card.key, device = item.device, ip = item.ip }
        if mode == "sessions" then
            local live = online[item.slot]
            result.id, result.started, result.touched = item.id, item.started, item.touched
            result.verify_interval, result.timeout = item.verify_interval, item.timeout
            result.deadline, result.license_expires = item.deadline, item.license_expires
            result.retained_until = item.deadline + 300
            result.status, result.ended = session_status(ctx, item, live, card)
            result.online = result.status == "online"
        else
            result.serial, result.action, result.time = item.serial, item.action, item.time
            result.session_id = item.session_id
        end
        rows[i] = result
    end
    return rows, after
end

function activity.list(ctx)
    local mode = ctx.input.mode
    local license = entitlement.license_filter(ctx)
    local rows, after = activity_page(ctx, mode, ctx.input.after, license)
    if (mode == "sessions" or license) and after then
        -- 每个存储批次仍读 20 条。只合并完整批次，超出响应预算时沿用上个游标。
        local remaining = 65536 - 256 - ctx.json_size(rows)
        for _ = 2, 4 do
            local page, cursor = activity_page(ctx, mode, after, license)
            remaining = remaining - ctx.json_size(page)
            if remaining < 0 then
                break
            end
            for _, item in ipairs(page) do
                rows[#rows + 1] = item
            end
            after = cursor
            if not after then
                break
            end
        end
    end
    return { items = rows, after = after, license = license }
end

function activity.disconnect(ctx)
    local id = ctx.input.id
    if type(id) ~= "string" or #id ~= 16 then
        ctx.reject(400, "无效的会话 ID")
    end
    local info = ctx.live.get("recent:" .. id)
    local live = info and info.slot and ctx.live.get(info.slot)
    if not live or live.info.id ~= id then
        ctx.reject(409, "会话已结束")
    end
    activity.finish(ctx, info, "disconnected")
    ctx.live.delete(info.slot)
    activity.audit(ctx, "结束会话", info.license, info.device, id)
    return { closed = true }
end

return activity
