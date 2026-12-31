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
    card.permanent = not card.hours and not card.expires
    card.require_user = card.require_user == true
    card.sessions = card.status == "active" and (live_sessions or 0) or 0
    card.members = card.members or {}
    card.bound = card.devices and #card.devices or 0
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
    local type_map = card_types.map(ctx)

    -- O(1) 精确卡密或 ID 直查快速路径：避免大卡量下搜索完整卡密时全表扫描。
    if raw_search ~= "" and input.after == nil then
        local exact_id = validate.hex_lower(search, 64) and search or ctx.sha256(raw_search)
        local direct = ctx.data.get("license:" .. exact_id)
        if direct then
            local card =
                decorate_card(ctx, exact_id, direct, ctx.live.count(exact_id .. "."), type_map)
            if
                matches_card(card, status, seat_mode_filter, search, card_type_filter, owner_filter)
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

local MAX_DASHBOARD_DAYS = 365

local function format_day(z)
    local g = z + 719468
    local era = math.floor(g / 146097)
    local doe = g - era * 146097
    local yoe = math.floor(
        (doe - math.floor(doe / 1460) + math.floor(doe / 36524) - math.floor(doe / 146096)) / 365
    )
    local y = yoe + era * 400
    local doy = doe - (365 * yoe + math.floor(yoe / 4) - math.floor(yoe / 100))
    local mp = math.floor((5 * doy + 2) / 153)
    local d = doy - math.floor((153 * mp + 2) / 5) + 1
    local m = mp + (mp < 10 and 3 or -9)
    if m <= 2 then
        y = y + 1
    end
    return string.format("%04d-%02d-%02d", y, m, d)
end

local function parse_day(str)
    if type(str) ~= "string" then
        return nil
    end
    local ys, ms, ds = str:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
    if not ys then
        return nil
    end
    local y, m, d = tonumber(ys), tonumber(ms), tonumber(ds)
    if y < 1970 or y > 2100 or m < 1 or m > 12 or d < 1 or d > 31 then
        return nil
    end
    local max_d = 31
    if m == 4 or m == 6 or m == 9 or m == 11 then
        max_d = 30
    elseif m == 2 then
        local leap = (y % 4 == 0 and y % 100 ~= 0) or (y % 400 == 0)
        max_d = leap and 29 or 28
    end
    if d > max_d then
        return nil
    end
    local yy = m <= 2 and (y - 1) or y
    local era = math.floor(yy / 400)
    local yoe = yy - era * 400
    local doy = math.floor((153 * (m + (m > 2 and -3 or 9)) + 2) / 5) + d - 1
    local doe = yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy
    return era * 146097 + doe - 719468
end

local function resolve_dashboard_range(ctx)
    local input = ctx.input
    local offset = input.offset
    if offset == nil then
        offset = 0
    elseif not validate.is_int(offset, -720, 840) then
        ctx.reject(400, "时区偏移参数无效")
    end
    local offset_sec = offset * 60
    local today_day = math.floor((ctx.now + offset_sec) / 86400)

    local from_raw, to_raw = input.from, input.to
    if from_raw ~= nil or to_raw ~= nil then
        local start_day = parse_day(from_raw)
        local end_day = parse_day(to_raw)
        if not start_day or not end_day or start_day > end_day then
            ctx.reject(
                400,
                "日期范围无效，请使用 YYYY-MM-DD 格式且起始日期不晚于结束日期"
            )
        end
        local span = end_day - start_day + 1
        if span > MAX_DASHBOARD_DAYS then
            ctx.reject(400, "日期范围最多支持 " .. MAX_DASHBOARD_DAYS .. " 天")
        end
        return start_day, end_day, span, today_day, offset_sec
    end

    local days = input.days
    if days == nil then
        days = 30
    elseif not validate.is_int(days, 1, MAX_DASHBOARD_DAYS) then
        ctx.reject(400, "时间范围需为 1–" .. MAX_DASHBOARD_DAYS .. " 天的整数")
    end
    return today_day - days + 1, today_day, days, today_day, offset_sec
end

local function dashboard(ctx)
    local start_day, end_day, span, today_day, offset_sec = resolve_dashboard_range(ctx)
    local prev_start_day = start_day - span
    local now = ctx.now
    local expiring_cutoff = now + 7 * 86400
    local floor = math.floor
    local license_status = entitlement.license_status

    -- 强一致边界缓存：前缀 stat: 严格位于十六进制卡密 ID 区间（0..f）之外，
    -- 仅当持久数据版本号未变且未跨越任何卡密自然过期/7天预警时刻时命中。
    local ver = ctx.data.version and ctx.data.version() or nil
    local cache_key = "stat:dash:"
        .. start_day
        .. ":"
        .. end_day
        .. ":"
        .. today_day
        .. ":"
        .. offset_sec
    local agg = ver ~= nil and ctx.live.get(cache_key) or nil
    if not (agg and agg.ver == ver and (not agg.next_boundary or now < agg.next_boundary)) then
        local created_buckets, activated_buckets, users_buckets = {}, {}, {}
        for i = 1, span do
            created_buckets[i] = 0
            activated_buckets[i] = 0
            users_buckets[i] = 0
        end

        local total, activated_count, expiring_7d = 0, 0, 0
        local period_created, period_activated, period_users = 0, 0, 0
        local prev_created, prev_activated, prev_users = 0, 0, 0
        local today_created, today_activated, today_users = 0, 0, 0
        local next_boundary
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
            for i = 1, #rows do
                local card = rows[i].value
                local st = license_status(card, now)
                total = total + 1
                status[st] = (status[st] or 0) + 1

                local created = card.created
                if created then
                    local c_day = floor((created + offset_sec) / 86400)
                    if c_day >= start_day and c_day <= end_day then
                        period_created = period_created + 1
                        local bi = c_day - start_day + 1
                        created_buckets[bi] = created_buckets[bi] + 1
                    elseif c_day >= prev_start_day and c_day < start_day then
                        prev_created = prev_created + 1
                    end
                    if c_day == today_day then
                        today_created = today_created + 1
                    end
                end

                local activated = card.activated
                if activated then
                    activated_count = activated_count + 1
                    local a_day = floor((activated + offset_sec) / 86400)
                    if a_day >= start_day and a_day <= end_day then
                        period_activated = period_activated + 1
                        local bi = a_day - start_day + 1
                        activated_buckets[bi] = activated_buckets[bi] + 1
                    elseif a_day >= prev_start_day and a_day < start_day then
                        prev_activated = prev_activated + 1
                    end
                    if a_day == today_day then
                        today_activated = today_activated + 1
                    end
                end

                if st == "active" and card.expires and card.expires > now then
                    if card.expires <= expiring_cutoff then
                        expiring_7d = expiring_7d + 1
                        if not next_boundary or card.expires < next_boundary then
                            next_boundary = card.expires
                        end
                    else
                        local warn_at = card.expires - 7 * 86400
                        if not next_boundary or warn_at < next_boundary then
                            next_boundary = warn_at
                        end
                    end
                end
            end
        until not after

        local users_total = 0
        local user_after
        repeat
            local rows
            rows, user_after = ctx.data.page("user:", user_after)
            for i = 1, #rows do
                local user = rows[i].value
                users_total = users_total + 1
                local created = user.created
                if created then
                    local u_day = floor((created + offset_sec) / 86400)
                    if u_day >= start_day and u_day <= end_day then
                        period_users = period_users + 1
                        local bi = u_day - start_day + 1
                        users_buckets[bi] = users_buckets[bi] + 1
                    elseif u_day >= prev_start_day and u_day < start_day then
                        prev_users = prev_users + 1
                    end
                    if u_day == today_day then
                        today_users = today_users + 1
                    end
                end
            end
        until not user_after

        local series = {}
        for i = 1, span do
            series[i] = {
                day = format_day(start_day + i - 1),
                created = created_buckets[i],
                activated = activated_buckets[i],
                users = users_buckets[i],
            }
        end

        agg = {
            ver = ver,
            next_boundary = next_boundary,
            total = total,
            activated_count = activated_count,
            expiring_7d = expiring_7d,
            users_total = users_total,
            status = status,
            period = {
                created = period_created,
                activated = period_activated,
                users = period_users,
                prev_created = prev_created,
                prev_activated = prev_activated,
                prev_users = prev_users,
                today_created = today_created,
                today_activated = today_activated,
                today_users = today_users,
            },
            series = series,
        }
        if ver ~= nil then
            ctx.live.set(cache_key, agg, 60)
        end
    end

    local sessions, online_licenses = 0, 0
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
                if card and license_status(card, now) == "active" then
                    local c = counts[id .. "."] or 0
                    if c > 0 then
                        sessions = sessions + c
                        online_licenses = online_licenses + 1
                    end
                end
            end
        end
    else
        for _, id in ipairs(ids) do
            local c = counts[id .. "."] or 0
            if c > 0 then
                sessions = sessions + c
                online_licenses = online_licenses + 1
            end
        end
    end

    return {
        total = agg.total,
        activated_count = agg.activated_count,
        sessions = sessions,
        online_licenses = online_licenses,
        expiring_7d = agg.expiring_7d,
        users_total = agg.users_total,
        status = agg.status,
        range = {
            from = format_day(start_day),
            to = format_day(end_day),
            days = span,
            today = format_day(today_day),
        },
        period = agg.period,
        series = agg.series,
    }
end

return {
    licenses = licenses,
    dashboard = dashboard,
}
