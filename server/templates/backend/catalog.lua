local entitlement = require("backend.entitlement")
local card_types = require("backend.card_types")
local validate = require("backend.validate")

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
    card.sessions = card.status == "active" and (live_sessions or 0) or 0
    card.max_devices = card.max_devices ~= nil and card.max_devices or 1
    card.bound = card.devices and #card.devices or 0
    if card.bound > 0 then
        card.unbind_effect = entitlement.unbind_effect(ctx, card)
    end
    local ct = card.card_type_id and type_map and type_map[card.card_type_id]
    if ct then
        card.card_type_name = ct.name
        card.card_type_disabled = ct.enabled == false
    end
    card.entitlements = entitlement.resolve_entitlements(ctx, card, type_map)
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
    local counts = first and ctx.live.counts(first .. ".", last .. ".") or {}
    for i, card in ipairs(cards) do
        cards[i] = decorate_card(ctx, card.id, card, counts[card.id .. "."] or 0, type_map)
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
    local counts = first and ctx.live.counts(first .. ".", last .. ".") or {}
    for index, row in ipairs(rows) do
        local card = row.value
        rows[index] = decorate_card(ctx, card.id, card, counts[card.id .. "."] or 0, type_map)
    end
    return rows, cursor and cursor:sub(9)
end

local function matches_card(
    card,
    status,
    duration,
    since,
    search_lower,
    card_type_filter,
    owner_filter
)
    local hours = card.hours or (card.days or 0) * 24
    return (not status or card.status == status)
        and (not duration or hours == duration)
        and (not since or card.created >= since)
        and (not card_type_filter or card.card_type_id == card_type_filter)
        and (not owner_filter or card.owner == owner_filter)
        and (
            search_lower == ""
            or card.id:find(search_lower, 1, true)
            or (card.key and card.key:lower():find(search_lower, 1, true))
            or (card.note and card.note:lower():find(search_lower, 1, true))
            or (card.owner and card.owner:find(search_lower, 1, true))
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

local function licenses(ctx)
    local input = ctx.input
    local raw_search, limit = input.search or "", input.limit or 20
    if type(raw_search) ~= "string" or #raw_search > 256 then
        ctx.reject(400, "请输入卡密、ID 或备注")
    end
    local status = input.status ~= "" and input.status or nil
    if status ~= nil and not statuses[status] then
        ctx.reject(400, "筛选条件无效")
    end
    local duration = input.duration
    if
        not validate.is_int(limit, 1, 20)
        or (input.since ~= nil and type(input.since) ~= "number")
        or (duration ~= nil and type(duration) ~= "number")
    then
        ctx.reject(400, "筛选条件无效")
    end
    local card_type_filter = optional_short_string(ctx, input.card_type_id, 32)
    local owner_raw = optional_short_string(ctx, input.owner, 48)
    local owner_filter = owner_raw and validate.trim(owner_raw):lower() or nil
    local search = raw_search:lower()
    local type_map = card_types.map(ctx)

    -- O(1) 精确卡密或 ID 直查快速路径：避免大卡量下搜索完整卡密时全表扫描。
    if raw_search ~= "" and input.after == nil then
        local exact_id = validate.hex_lower(search, 64) and search or ctx.sha256(raw_search)
        local direct = ctx.data.get("license:" .. exact_id)
        if direct then
            local card = decorate_card(ctx, exact_id, direct, ctx.live.count(exact_id .. "."), type_map)
            if
                matches_card(
                    card,
                    status,
                    duration,
                    input.since,
                    search,
                    card_type_filter,
                    owner_filter
                )
            then
                return { items = { card } }
            end
        end
    end

    -- 按归属人或卡种筛选时直接走 Tarantool 原生二级索引，避免全表扫描。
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
                matches_card(
                    card,
                    status,
                    duration,
                    input.since,
                    search,
                    card_type_filter,
                    owner_filter
                )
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

local function dashboard(ctx)
    local total, activated_count = 0, 0
    local status = {
        unused = 0,
        active = 0,
        expired = 0,
        frozen = 0,
        banned = 0,
        renewed = 0,
    }
    local after
    repeat
        local rows
        rows, after = ctx.data.page("license:", after)
        for _, row in ipairs(rows) do
            local card = row.value
            local st = entitlement.license_status(card, ctx.now)
            total = total + 1
            status[st] = (status[st] or 0) + 1
            if card.activated then
                activated_count = activated_count + 1
            end
        end
    until not after

    local sessions = 0
    local counts = ctx.live.counts(string.rep("0", 64) .. ".", string.rep("f", 64) .. ".")
    local ids = {}
    for prefix in pairs(counts) do
        ids[#ids + 1] = prefix:sub(1, 64)
    end
    if #ids <= 400 then
        for start = 1, #ids, 20 do
            local keys = {}
            local stop = math.min(start + 19, #ids)
            for i = start, stop do
                keys[#keys + 1] = "license:" .. ids[i]
            end
            local cards = ctx.data.get_many(keys)
            for i = start, stop do
                local id = ids[i]
                local card = cards["license:" .. id]
                if card and entitlement.license_status(card, ctx.now) == "active" then
                    sessions = sessions + (counts[id .. "."] or 0)
                end
            end
        end
    else
        for _, id in ipairs(ids) do
            sessions = sessions + (counts[id .. "."] or 0)
        end
    end

    return {
        total = total,
        activated_count = activated_count,
        sessions = sessions,
        status = status,
    }
end

return {
    licenses = licenses,
    dashboard = dashboard,
}
