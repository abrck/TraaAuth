-- 卡密列表检索（原生二级索引 + O(1) 直查 + sess: 隔离计数）与卡密生命周期变更。
local entitlement = require("backend.entitlement")
local issuance = require("backend.issuance")
local sessions = require("backend.sessions")
local card_types = require("backend.card_types")
local validate = require("backend.validate")

local MAX_INVALIDATE_SESSIONS = 20000

local statuses = {
    unused = true,
    active = true,
    expired = true,
    frozen = true,
    banned = true,
    renewed = true,
}

local function decorate_card(ctx, id, card, live_sessions, type_map)
    card.id = id
    card.status = entitlement.license_status(card, ctx.now)
    card.permanent = not card.hours and not card.expires
    card.require_user = card.require_user == true
    card.sessions = card.status == "active" and (live_sessions or 0) or 0
    card.members = card.members or {}
    card.bound = card.devices and #card.devices or 0
    local ct
    if card.card_type_id then
        ct = type_map and type_map[card.card_type_id]
            or (type_map == nil and ctx.data.get("card_type:" .. card.card_type_id) or nil)
    end
    if ct then
        card.card_type_name = ct.name
        card.card_type_disabled = ct.enabled == false
    end
    card.entitlements = entitlement.resolve_entitlements(ctx, card, type_map, ct)
    card.devices, card.usage, card.device_profiles = nil, nil, nil
    card.online = card.sessions > 0
    return card
end

local function indexed_license_page(ctx, index_name, index_key, after, type_map)
    if after ~= nil and not validate.hex_lower(after, 64) then
        ctx.reject(400, "分页位置无效")
    end
    local cursor_arg = after and { index_key = index_key, doc_key = after } or nil
    local index_rows, next_cursor = ctx.data.index_query(index_name, index_key, cursor_arg, true)
    if #index_rows == 0 then
        return {}, nil
    end
    local keys = {}
    for i, row in ipairs(index_rows) do
        keys[i] = "license:" .. row.doc_key
    end
    local loaded = ctx.data.get_many(keys)
    local cards, first, last = {}, nil, nil
    for _, row in ipairs(index_rows) do
        local id = row.doc_key
        local card = loaded["license:" .. id]
        if card then
            card.id = id
            card.status = entitlement.license_status(card, ctx.now)
            if card.status == "active" then
                first, last = first or id, id
            end
            cards[#cards + 1] = card
        end
    end
    local counts = first and ctx.live.counts(sessions.prefix(first), sessions.prefix(last)) or {}
    for i, card in ipairs(cards) do
        cards[i] = decorate_card(ctx, card.id, card, counts[sessions.prefix(card.id)] or 0, type_map)
    end
    return cards, next_cursor and next_cursor.doc_key or nil
end

local function license_page(ctx, after, type_map)
    if after ~= nil and not validate.hex_lower(after, 64) then
        ctx.reject(400, "分页位置无效")
    end
    local rows, cursor = ctx.data.page("license:", after and "license:" .. after)
    local first, last
    for _, row in ipairs(rows) do
        local card = row.value
        card.id = row.key:sub(9)
        card.status = entitlement.license_status(card, ctx.now)
        if card.status == "active" then
            first, last = first or card.id, card.id
        end
    end
    local counts = first and ctx.live.counts(sessions.prefix(first), sessions.prefix(last)) or {}
    for index, row in ipairs(rows) do
        local card = row.value
        rows[index] =
            decorate_card(ctx, card.id, card, counts[sessions.prefix(card.id)] or 0, type_map)
    end
    return rows, cursor and cursor:sub(9)
end

local function member_matches(members, search_lower)
    if type(members) ~= "table" then
        return false
    end
    for _, m in ipairs(members) do
        if m:find(search_lower, 1, true) then
            return true
        end
    end
    return false
end

local function matches_card(
    card,
    status,
    seat_mode_filter,
    search_lower,
    card_type_filter,
    owner_filter
)
    return (not status or card.status == status)
        and (not seat_mode_filter or card.seat_mode == seat_mode_filter)
        and (not card_type_filter or card.card_type_id == card_type_filter)
        and (not owner_filter or card.owner == owner_filter)
        and (
            search_lower == ""
            or card.id:find(search_lower, 1, true)
            or (card.key and card.key:lower():find(search_lower, 1, true))
            or (card.note and card.note:lower():find(search_lower, 1, true))
            or (card.owner and card.owner:find(search_lower, 1, true))
            or member_matches(card.members, search_lower)
            or (card.card_type_name and card.card_type_name:lower():find(search_lower, 1, true))
        )
end

local function optional_short_string(ctx, value, max_len)
    if value == nil or value == "" then
        return nil
    end
    if type(value) ~= "string" or #value > (max_len or 32) then
        ctx.reject(400, "筛选条件无效")
    end
    return value
end

local function list_licenses(ctx)
    local input = ctx.input
    local raw_search, limit = input.search or "", input.limit or 20
    if type(raw_search) ~= "string" or #raw_search > 256 then
        ctx.reject(400, "请输入卡密、ID 或备注")
    end
    local status = input.status ~= "" and input.status or nil
    if status ~= nil and not statuses[status] then
        ctx.reject(400, "筛选条件无效")
    end
    local seat_mode_filter = input.seat_mode ~= "" and input.seat_mode or nil
    if seat_mode_filter ~= nil then
        validate.seat_mode(ctx, seat_mode_filter)
    end
    if not validate.is_int(limit, 1, 20) then
        ctx.reject(400, "筛选条件无效")
    end
    local card_type_filter = optional_short_string(ctx, input.card_type_id, 32)
    local owner_raw = optional_short_string(ctx, input.owner, 48)
    local owner_filter = owner_raw and validate.trim(owner_raw):lower() or nil
    local search = raw_search:lower()

    -- O(1) 精确卡密或 ID 直查：无需提前全量加载卡种表，仅按需读取该卡所属卡种。
    if raw_search ~= "" and input.after == nil then
        local exact_id = validate.hex_lower(search, 64) and search or ctx.sha256(raw_search)
        local direct = ctx.data.get("license:" .. exact_id)
        if direct then
            local card = decorate_card(
                ctx,
                exact_id,
                direct,
                ctx.live.count(sessions.prefix(exact_id)),
                nil
            )
            if
                matches_card(card, status, seat_mode_filter, search, card_type_filter, owner_filter)
            then
                return { items = { card } }
            end
        end
    end

    local type_map = card_types.map(ctx)
    local index_name, index_key
    if owner_filter then
        index_name, index_key = "owner", owner_filter
    elseif card_type_filter then
        index_name, index_key = "card_type", card_type_filter
    end

    local items, remaining, after = {}, 65536 - 128, input.after
    for _ = 1, 25 do
        local cards, next_after
        if index_name then
            cards, next_after = indexed_license_page(ctx, index_name, index_key, after, type_map)
        else
            cards, next_after = license_page(ctx, after, type_map)
        end
        local stopped = false
        for _, card in ipairs(cards) do
            if
                matches_card(card, status, seat_mode_filter, search, card_type_filter, owner_filter)
            then
                local size = ctx.json_size(card) + 1
                if #items >= limit or (remaining - size < 0 and #items > 0) then
                    after = items[#items].id
                    stopped = true
                    break
                end
                remaining = remaining - size
                items[#items + 1] = card
            end
        end
        if stopped then
            break
        end
        after = next_after
        if not after then
            break
        end
        if #items >= limit then
            after = items[#items].id
            break
        end
    end
    return { items = items, after = after }
end

local function require_card(ctx, id)
    local card = validate.hex_lower(id, 64) and ctx.data.get("license:" .. id)
    if not card then
        ctx.reject(404, "卡密不存在")
    end
    return card
end

local function change_cards(ctx, action)
    local ids = ctx.input.ids or { ctx.input.id }
    if type(ids) ~= "table" or #ids < 1 or #ids > 20 then
        ctx.reject(400, "请选择 1–20 张卡密")
    end
    local counting = action ~= "unban" and action ~= "thaw"
    if action == "edit_license" then
        counting = (ctx.input.adjust ~= nil and ctx.input.adjust ~= "keep")
            or ctx.input.seat_mode ~= nil
            or ctx.input.max_devices ~= nil
            or ctx.input.max_users ~= nil
            or ctx.input.require_user ~= nil
            or ctx.input.unbinds ~= nil
            or ctx.input.card_type_id ~= nil
            or ctx.input.owner ~= nil
    end
    local seen, cards, total = {}, {}, 0
    for _, id in ipairs(ids) do
        local card = require_card(ctx, id)
        if seen[id] then
            ctx.reject(400, "请勿重复选择卡密")
        end
        seen[id] = true
        cards[#cards + 1] = card
        if counting then
            total = total + ctx.live.count(sessions.prefix(id))
        end
    end
    if total > MAX_INVALIDATE_SESSIONS then
        ctx.reject(409, "所选卡密的在线会话数过多，请分批操作或先结束会话")
    end
    local changed = 0
    for index, id in ipairs(ids) do
        local card = cards[index]
        local old_owner = card.owner
        local old_card_type = card.card_type_id
        local old_bound = card.devices and #card.devices or 0
        local write = true
        local invalidate = action ~= "unban" and action ~= "thaw"
        if action == "revoke" then
            ctx.data.delete("license:" .. id)
            ctx.data.index_clear_doc(id)
        else
            if action == "unbind" then
                if card.seat_mode ~= "node_locked" then
                    write, invalidate = false, false
                elseif (card.devices and #card.devices > 0) or ctx.input.device ~= nil then
                    entitlement.unbind(ctx, card, ctx.input.device, id)
                end
            elseif action == "edit_license" then
                write, invalidate = issuance.edit(ctx, card)
            elseif action == "freeze" then
                card.frozen = card.frozen or ctx.now
            elseif action == "thaw" then
                if card.frozen and card.expires and card.expires > card.frozen then
                    card.expires = card.expires + ctx.now - card.frozen
                end
                card.frozen = nil
            else
                card.banned = action == "ban"
            end
            if write then
                ctx.data.set("license:" .. id, card)
                if old_owner ~= card.owner then
                    if old_owner then
                        ctx.data.index_delete("owner", old_owner, id)
                    end
                    if card.owner then
                        ctx.data.index_put("owner", card.owner, id)
                        ctx.data.index_delete("member", card.owner, id)
                    end
                end
                if old_card_type ~= card.card_type_id then
                    if old_card_type then
                        ctx.data.index_delete("card_type", old_card_type, id)
                    end
                    if card.card_type_id then
                        ctx.data.index_put("card_type", card.card_type_id, id)
                    end
                end
                if old_bound > 0 and (not card.devices or #card.devices == 0) then
                    ctx.data.index_delete("bound_license", id, id)
                end
            end
        end
        if write then
            if invalidate then
                if
                    action == "unbind"
                    and ctx.input.device ~= nil
                    and ctx.settings.unbind_policy ~= "reset"
                then
                    sessions.invalidate_device(ctx, id, ctx.input.device)
                else
                    sessions.invalidate(ctx, id)
                end
            end
            changed = changed + 1
        end
    end
    return { changed = changed }
end

local actions = {
    "ban",
    "unban",
    "revoke",
    "freeze",
    "thaw",
    "unbind",
    "edit_license",
}

local manage = {
    list = list_licenses,
    issue = function(ctx)
        return issuance.generate(ctx, 1)[1]
    end,
    issue_many = function(ctx)
        return { items = issuance.generate(ctx, ctx.input.count) }
    end,
}
for _, name in ipairs(actions) do
    manage[name] = function(ctx)
        return change_cards(ctx, name)
    end
end

return manage
