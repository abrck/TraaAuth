-- 活跃会话与近期会话管理：活跃会话统一使用 sess:<license_id>.<session_id> 命名空间隔离。
local entitlement = require("backend.entitlement")
local validate = require("backend.validate")
local defaults = require("config").defaults

local sessions = {}

local SESS_PREFIX = "sess:"
sessions.PREFIX = SESS_PREFIX

function sessions.prefix(license_id)
    return SESS_PREFIX .. license_id .. "."
end

local function timeout(ctx)
    return ctx.settings.session_timeout or defaults.session_timeout
end

local function interval(ctx)
    return ctx.settings.verify_interval or defaults.verify_interval
end

local function load_live_session(ctx)
    local session = ctx.session
    if type(session) ~= "string" or #session > 160 then
        return nil
    end
    local slot, secret = session:match("^(sess:[%x]+%.[%a%d]+)%.(%x+)$")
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

function sessions.record(ctx, secret, id, device, lease_timeout, verify_interval, expires, owner)
    local session_id = ctx.random():sub(1, 16)
    local slot = SESS_PREFIX .. id .. "." .. session_id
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
    sessions.touch(
        ctx,
        slot,
        { digest = ctx.sha256(secret), info = info },
        lease_timeout,
        verify_interval
    )
    return session_id, slot
end

local function start_session(ctx, id, device, expires, owner)
    local secret = ctx.random()
    local lease_timeout = timeout(ctx)
    local _, slot =
        sessions.record(ctx, secret, id, device, lease_timeout, interval(ctx), expires, owner)
    return {
        session = slot .. "." .. secret,
        expires = expires,
        valid_for = math.min(lease_timeout, (expires or math.huge) - ctx.now),
    }
end

local function sync_session_expiry(ctx, slot, live, exp)
    if live.info.license_expires ~= exp then
        live.info.license_expires = exp
        ctx.live.set(slot, live, live.info.deadline - ctx.now)
    end
end

local function validate_session_entitlement(ctx, live, card, ct, reject_on_fail)
    if not live.info.owner then
        if card.require_user == true or (ct and ct.require_user == true) then
            if reject_on_fail then
                ctx.reject(403, "该授权仅限绑定账号使用，请先注册或登录账号认领")
            end
            return false
        end
    end
    if live.info.owner and live.info.owner ~= card.owner then
        if not entitlement.has_member(card, live.info.owner) then
            if reject_on_fail then
                ctx.reject(403, "已移出该共享授权")
            end
            return false
        end
        local member = ctx.data.get("user:" .. live.info.owner)
        if not member or member.banned then
            if reject_on_fail then
                ctx.reject(403, "账号已封禁")
            end
            return false
        end
    end
    return true
end

local function check_session(ctx)
    local slot, live = valid_session(ctx)
    local card, ct = entitlement.check_license(ctx, live.info.license)
    validate_session_entitlement(ctx, live, card, ct, true)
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
    local ct = card.card_type_id and ctx.data.get("card_type:" .. card.card_type_id) or nil
    if ct and ct.enabled == false then
        return false
    end
    if card.owner then
        local owner = ctx.data.get("user:" .. card.owner)
        if owner and owner.banned then
            return false
        end
    end
    return validate_session_entitlement(ctx, live, card, ct, false)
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
    invalidate_prefix(ctx, sessions.prefix(id))
end

function sessions.invalidate_device(ctx, id, device)
    invalidate_prefix(ctx, sessions.prefix(id), device)
end

function sessions.invalidate_owner(ctx, id, owner)
    invalidate_prefix(ctx, sessions.prefix(id), nil, owner)
end

function sessions.invalidate_device_owner(ctx, id, device, owner)
    invalidate_prefix(ctx, sessions.prefix(id), device, owner)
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
            or not validate.hex_lower(after:sub(8), 16)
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
    local slots, card_keys = {}, {}
    for _, row in ipairs(rows) do
        local info = row.value
        slots[#slots + 1] = info.slot
        card_keys[#card_keys + 1] = "license:" .. info.license
    end
    local active_map = ctx.live.get_many(slots)
    local cards = ctx.data.get_many(card_keys)
    local items = {}
    for _, row in ipairs(rows) do
        local info = row.value
        local card = cards["license:" .. info.license]
        local status, ended = session_status(ctx, info, active_map[info.slot], card)
        items[#items + 1] = {
            id = info.id,
            license = info.license,
            key = card and card.key or nil,
            owner = info.owner or (card and card.owner),
            device = info.device,
            ip = info.ip,
            started = info.started,
            touched = info.touched,
            verify_interval = info.verify_interval,
            timeout = info.timeout,
            deadline = info.deadline,
            license_expires = info.license_expires,
            retained_until = info.deadline + 300,
            status = status,
            ended = ended,
            online = status == "online",
        }
    end
    return items, after
end

local function list_sessions(ctx)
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

local function disconnect(ctx)
    local license = ctx.input.license
    if license ~= nil then
        if not validate.hex_lower(license, 64) then
            ctx.reject(400, "卡密 ID 无效")
        end
        local count = ctx.live.count(sessions.prefix(license))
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

local function close_session(ctx)
    local slot, live = valid_session(ctx)
    sessions.finish(ctx, live.info, "offline")
    ctx.live.delete(slot)
    return { closed = true }
end

sessions.timeout = timeout
sessions.interval = interval
sessions.start = start_session
sessions.check = check_session
sessions.try_check = try_check
sessions.list = list_sessions
sessions.disconnect = disconnect
sessions.logout = logout
sessions.close = close_session

return sessions
