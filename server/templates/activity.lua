local activity = {}

function activity.license_status(card, now)
    if card.banned then
        return "banned"
    end
    if card.frozen then
        return "frozen"
    end
    if card.expires and card.expires <= now then
        return "expired"
    end
    if card.activated then
        return "active"
    end
    return "unused"
end

-- 审查事件只关联本次登录的展示 ID，不用设备或 IP 推断旧记录。
function activity.audit(ctx, action, id, device, session_id)
    local serial = (ctx.data.get("audit_serial") or 0) + 1
    ctx.data.set("audit_serial", serial)
    ctx.data.set("audit:" .. serial % 500, {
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
    ctx.live.set("recent:" .. info.id, info, timeout + 300)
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

-- 提前结束不改变保留截止时间。
function activity.finish(ctx, info, status)
    require("calls").clear(ctx, info.id)
    ctx.notify(info.id)
    info.status, info.ended = status, ctx.now
    ctx.live.set("recent:" .. info.id, info, info.deadline + 300 - ctx.now)
end

function activity.invalidate(ctx, id)
    local prefix, rows, after = id .. "."
    repeat
        rows, after = ctx.live.page(prefix, after)
        for _, row in ipairs(rows) do
            activity.finish(ctx, row.value.info, "offline")
        end
    until not after
    ctx.live.delete_prefix(prefix)
end

local function session_status(ctx, info, live, card)
    local same = live and live.info.id == info.id
    if
        same and (not info.license or (card and activity.license_status(card, ctx.now) == "active"))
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

local function activity_page(ctx, mode, after)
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
        rows, after = ctx.live.page("recent:", after)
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
        rows, after = ctx.data.page("audit:", after)
    else
        ctx.reject(400, "记录类型无效")
    end
    local licenses, slots = {}, {}
    for _, row in ipairs(rows) do
        local item = row.value
        if item.license then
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
    local rows, after = activity_page(ctx, mode, ctx.input.after)
    if mode == "sessions" and after then
        -- 每个存储批次仍读 20 条。只合并完整批次，超出响应预算时沿用上个游标。
        local remaining = 65536 - 128 - ctx.json_size(rows)
        for _ = 2, 4 do
            local page, cursor = activity_page(ctx, mode, after)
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
    return { items = rows, after = after }
end

function activity.disconnect(ctx)
    local id = ctx.input.id
    if type(id) ~= "string" or #id ~= 16 then
        ctx.reject(400, "无效的会话 ID")
    end
    local info = ctx.live.get("recent:" .. id)
    local live = info and info.slot and ctx.live.get(info.slot)
    local card = info and info.license and ctx.data.get("license:" .. info.license)
    if not live or live.info.id ~= id or session_status(ctx, info, live, card) ~= "online" then
        ctx.reject(409, "会话已结束")
    end
    activity.finish(ctx, info, "disconnected")
    ctx.live.delete(info.slot)
    activity.audit(ctx, "结束会话", info.license, info.device, id)
    return { closed = true }
end

-- 列表提示和实际解绑使用同一份策略结果。第二个返回值为有效期调整秒数，重置时为 nil。
function activity.unbind_effect(ctx, card)
    local policy = ctx.settings.unbind_policy
    if policy == "reset" then
        return "将重置为未激活，清除全部绑定和首次绑定记录。", nil
    end
    if card.expires and (policy == "add" or policy == "subtract") then
        local hours = ctx.settings.unbind_hours
        local delta = policy == "add" and hours or -hours
        return "有效期将" .. (delta > 0 and "增加" or "扣减") .. hours .. " 小时。",
            delta * 3600
    end
    return "有效期不变。", 0
end

function activity.unbind(ctx, card, device)
    if device then
        local found = false
        for i, value in ipairs(card.devices or {}) do
            if value == device then
                table.remove(card.devices, i)
                found = true
                break
            end
        end
        if not found then
            ctx.reject(404, "设备未绑定")
        end
        if card.usage then
            card.usage[device] = nil
        end
    else
        card.devices, card.usage = nil, nil
    end
    local _, delta = activity.unbind_effect(ctx, card)
    if not delta then
        card.activated, card.expires, card.first, card.devices, card.usage = nil, nil, nil, nil, nil
    elseif delta ~= 0 then
        card.expires = card.expires + delta
    end
end
return activity
