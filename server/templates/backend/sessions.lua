local entitlement = require("backend.entitlement")
local validate = require("backend.validate")
local defaults = require("config").defaults

local sessions = {}

local function timeout(ctx)
    return ctx.settings.session_timeout or defaults.session_timeout
end

local function interval(ctx)
    return ctx.settings.verify_interval or defaults.verify_interval
end

local function load_live_session(ctx)
    local session = ctx.session
    if type(session) ~= "string" or #session > 146 then
        return nil
    end
    local slot, secret = session:match("^([%x]+%.[%a%d]+)%.(%x+)$")
    if not slot or #secret ~= 64 then
        return nil
    end
    local live = ctx.live.get(slot)
    if not live or live.digest ~= ctx.sha256(secret) then
        return nil
    end
    return slot, live
end

local function valid_session(ctx)
    local slot, live = load_live_session(ctx)
    if not slot then
        ctx.reject(401, "请重新登录")
    end
    return slot, live
end

function sessions.touch(ctx, slot, live, lease_timeout, verify_interval)
    local info = live.info
    info.touched, info.timeout, info.deadline = ctx.now, lease_timeout, ctx.now + lease_timeout
    info.verify_interval = verify_interval
    ctx.live.set(slot, live, lease_timeout)
    local key = "recent:" .. info.id
    ctx.live.set(key, info, lease_timeout + 300)
    ctx.live.set("recent_card:" .. info.license .. ":" .. info.id, key, lease_timeout + 300)
end

function sessions.record(
    ctx,
    secret,
    id,
    device,
    lease_timeout,
    verify_interval,
    expires,
    owner,
    taint
)
    local session_id = ctx.random():sub(1, 16)
    local slot = id .. "." .. session_id
    local info = {
        id = session_id,
        license = id,
        owner = owner,
        device = device,
        ip = ctx.client.ip,
        started = ctx.now,
        slot = slot,
        license_expires = expires,
    }
    if type(taint) == "table" and taint.tainted == true then
        info.tainted = true
        info.taint_reason = taint.taint_reason
        info.taint_at = taint.taint_at or ctx.now
    end
    sessions.touch(
        ctx,
        slot,
        { digest = ctx.sha256(secret), info = info },
        lease_timeout,
        verify_interval
    )
    return session_id, slot
end

local function start_session(ctx, id, device, expires, owner, taint)
    local secret = ctx.random()
    local _, slot =
        sessions.record(ctx, secret, id, device, timeout(ctx), interval(ctx), expires, owner, taint)
    return {
        session = slot .. "." .. secret,
        expires = expires,
        valid_for = math.min(timeout(ctx), (expires or math.huge) - ctx.now),
    }
end

local function sync_session_expiry(ctx, slot, live, exp)
    if live.info.license_expires ~= exp then
        live.info.license_expires = exp
        ctx.live.set(slot, live, live.info.deadline - ctx.now)
    end
end

local function check_session(ctx)
    local slot, live = valid_session(ctx)
    local card = entitlement.check_license(ctx, live.info.license)
    if not live.info.owner then
        local ct = card.card_type_id and ctx.data.get("card_type:" .. card.card_type_id)
        if card.require_user == true or (ct and ct.require_user == true) then
            ctx.reject(403, "该授权仅限绑定账号使用，请先注册或登录账号认领")
        end
    end
    if live.info.owner and live.info.owner ~= card.owner then
        if not entitlement.has_member(card, live.info.owner) then
            ctx.reject(403, "已移出该共享授权")
        end
        local member = ctx.data.get("user:" .. live.info.owner)
        if not member or member.banned then
            ctx.reject(403, "账号已封禁")
        end
    end
    sync_session_expiry(ctx, slot, live, card.expires)
    return slot, live, card
end

local function try_check(ctx)
    local _, live = load_live_session(ctx)
    if not live then
        return false
    end
    local card = ctx.data.get("license:" .. live.info.license)
    if not card or entitlement.license_status(card, ctx.now) ~= "active" then
        return false
    end
    local ct = card.card_type_id and ctx.data.get("card_type:" .. card.card_type_id)
    if ct and ct.enabled == false then
        return false
    end
    if not live.info.owner and (card.require_user == true or (ct and ct.require_user == true)) then
        return false
    end
    if card.owner then
        local owner = ctx.data.get("user:" .. card.owner)
        if owner and owner.banned then
            return false
        end
    end
    if live.info.owner and live.info.owner ~= card.owner then
        if not entitlement.has_member(card, live.info.owner) then
            return false
        end
        local member = ctx.data.get("user:" .. live.info.owner)
        if not member or member.banned then
            return false
        end
    end
    return true
end

function sessions.finish(ctx, info, status)
    ctx.notify(info.id)
    info.status, info.ended = status, ctx.now
    ctx.live.set("recent:" .. info.id, info, math.max(1, info.deadline + 300 - ctx.now))
end

local function invalidate_prefix(ctx, prefix, device, owner)
    local filtered = device ~= nil or owner ~= nil
    local after, slots = nil, filtered and {} or nil
    repeat
        local rows
        rows, after = ctx.live.page(prefix, after)
        for _, row in ipairs(rows) do
            local info = row.value.info
            local ok_dev = not device or info.device == device
            local ok_owner = not owner or info.owner == owner
            if ok_dev and ok_owner then
                sessions.finish(ctx, info, "offline")
                if slots then
                    slots[#slots + 1] = info.slot
                end
            end
        end
    until not after
    if slots then
        for _, slot in ipairs(slots) do
            ctx.live.delete(slot)
        end
    else
        ctx.live.delete_prefix(prefix)
    end
end

function sessions.invalidate(ctx, id)
    invalidate_prefix(ctx, id .. ".")
end

function sessions.invalidate_device(ctx, id, device)
    invalidate_prefix(ctx, id .. ".", device)
end

function sessions.invalidate_owner(ctx, id, owner)
    invalidate_prefix(ctx, id .. ".", nil, owner)
end

function sessions.invalidate_device_owner(ctx, id, device, owner)
    invalidate_prefix(ctx, id .. ".", device, owner)
end

local function session_status(ctx, info, live, card)
    if
        live
        and live.info.id == info.id
        and card
        and entitlement.license_status(card, ctx.now) == "active"
    then
        return "online"
    end
    local expires, cutoff = info.license_expires, info.ended or info.deadline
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

local function sessions_page(ctx, after, license)
    if
        after ~= nil
        and (
            type(after) ~= "string"
            or after:sub(1, 7) ~= "recent:"
            or not validate.hex_id(after:sub(8), 16)
        )
    then
        ctx.reject(400, "分页位置无效")
    end
    local rows
    if license then
        rows, after = linked_page(ctx.live, "recent_card:", license, after, "recent:")
    else
        rows, after = ctx.live.page("recent:", after)
    end

    local licenses, slots, seen = {}, {}, {}
    for _, row in ipairs(rows) do
        local item = row.value
        if item.license and not seen[item.license] then
            seen[item.license] = true
            licenses[#licenses + 1] = "license:" .. item.license
        end
        if item.slot and not item.ended then
            slots[#slots + 1] = item.slot
        end
    end
    local cards = ctx.data.get_many(licenses)
    local online = ctx.live.get_many(slots)
    for i, row in ipairs(rows) do
        local item = row.value
        local card = item.license and cards["license:" .. item.license]
        local status, ended = session_status(ctx, item, online[item.slot], card)
        local result = {
            license = item.license,
            key = card and card.key,
            device = item.device,
            ip = item.ip,
            id = item.id,
            started = item.started,
            touched = item.touched,
            owner = item.owner or (card and card.owner),
            verify_interval = item.verify_interval,
            timeout = item.timeout,
            deadline = item.deadline,
            license_expires = item.license_expires,
            retained_until = item.deadline + 300,
            status = status,
            ended = ended,
        }
        result.online = result.status == "online"
        if item.tainted then
            result.tainted = true
            result.taint_reason = item.taint_reason
            result.taint_at = item.taint_at
        end
        rows[i] = result
    end
    return rows, after
end

function sessions.list(ctx)
    local license = entitlement.license_filter(ctx)
    local rows, after = sessions_page(ctx, ctx.input.after, license)
    if license and after then
        local remaining = 65536 - 256 - ctx.json_size(rows)
        for _ = 2, 4 do
            local page, cursor = sessions_page(ctx, after, license)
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

function sessions.disconnect(ctx)
    local license = ctx.input.license
    if license ~= nil then
        if not validate.hex_lower(license, 64) then
            ctx.reject(400, "卡密 ID 无效")
        end
        local count = ctx.live.count(license .. ".")
        if count > 0 then
            sessions.invalidate(ctx, license)
        end
        return { closed = true, count = count }
    end
    local id = ctx.input.id
    if type(id) ~= "string" or #id ~= 16 then
        ctx.reject(400, "无效的会话 ID")
    end
    local info = ctx.live.get("recent:" .. id)
    local live = info and info.slot and ctx.live.get(info.slot)
    if not live or live.info.id ~= id then
        ctx.reject(409, "会话已结束")
    end
    sessions.finish(ctx, info, "disconnected")
    ctx.live.delete(info.slot)
    return { closed = true }
end

local function logout(ctx)
    local slot, live = valid_session(ctx)
    sessions.finish(ctx, live.info, "logout")
    ctx.live.delete(slot)
    return { logged_out = true }
end

local function close(ctx)
    local slot, live = valid_session(ctx)
    sessions.finish(ctx, live.info, "offline")
    ctx.live.delete(slot)
    return { closed = true }
end

sessions.start = start_session
sessions.check = check_session
sessions.try_check = try_check
sessions.interval = interval
sessions.timeout = timeout
sessions.logout = logout
sessions.close = close

return sessions
