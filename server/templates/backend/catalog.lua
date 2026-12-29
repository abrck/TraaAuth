local entitlement = require("backend.entitlement")
local device_limit = require("backend.devices").limit

local function integer(value, min, max)
    return type(value) == "number" and value >= min and value <= max and value % 1 == 0
end

local statuses = { unused = true, active = true, expired = true, frozen = true, banned = true }

local function license_rows(ctx, after, shared_counts)
    if after ~= nil and (type(after) ~= "string" or #after ~= 64 or after:find("[^0-9a-f]")) then
        ctx.reject(400, "分页位置无效")
    end
    local rows, cursor = ctx.data.page("license:", after and "license:" .. after)
    local first, last
    for _, row in ipairs(rows) do
        local card = row.value
        card.id = row.key:sub(9)
        card.status = entitlement.license_status(card, ctx.now)
        if not shared_counts and card.status == "active" then
            first, last = first or card.id, card.id
        end
    end
    local counts = shared_counts or (first and ctx.live.counts(first .. ".", last .. "."))
    for index, row in ipairs(rows) do
        local card = row.value
        card.sessions = card.status == "active" and (counts[card.id .. "."] or 0) or 0
        rows[index] = card
    end
    return rows, cursor and cursor:sub(9)
end

local function license_page(ctx, after)
    local rows, cursor = license_rows(ctx, after)
    for _, card in ipairs(rows) do
        card.max_devices = device_limit(ctx, card)
        card.session_limit = card.max_sessions or 1
        card.bound = card.devices and #card.devices or 0
        if card.bound > 0 then
            card.unbind_effect = entitlement.unbind_effect(ctx, card)
        end
        card.devices, card.usage = nil, nil
        card.online = card.sessions > 0
    end
    return rows, cursor
end

local function licenses(ctx)
    local input = ctx.input
    local search, limit = input.search or "", input.limit or 20
    if type(search) ~= "string" or #search > 256 then
        ctx.reject(400, "请输入卡密、ID 或备注")
    end
    local status = input.status
    if status == "" then
        status = nil
    elseif status ~= nil and not statuses[status] then
        ctx.reject(400, "筛选条件无效")
    end
    local duration = input.duration
    if
        not integer(limit, 1, 20)
        or (input.since ~= nil and type(input.since) ~= "number")
        or (duration ~= nil and type(duration) ~= "number")
    then
        ctx.reject(400, "筛选条件无效")
    end
    search = search:lower()
    -- 服务端按页向后扫描筛选，避免首页 20 条未命中时误报无匹配。
    local items, remaining = {}, 65536 - 128
    local after = input.after
    for _ = 1, 25 do
        local cards, next_after = license_page(ctx, after)
        local stopped = false
        for _, card in ipairs(cards) do
            local hours = card.hours or (card.days or 0) * 24
            if
                (not status or card.status == status)
                and (not duration or hours == duration)
                and (not input.since or card.created >= input.since)
                and (
                    search == ""
                    or card.id:find(search, 1, true)
                    or (card.key and card.key:lower():find(search, 1, true))
                    or (card.note and card.note:lower():find(search, 1, true))
                )
            then
                if #items >= limit then
                    after = items[#items].id
                    stopped = true
                    break
                end
                local size = ctx.json_size(card) + 1
                if remaining - size < 0 and #items > 0 then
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

local function catalog(ctx)
    local rows, after = {}, ctx.input.after
    local remaining = 65536 - 128
    for _ = 1, 5 do
        local page
        page, after = license_page(ctx, after)
        for _, card in ipairs(page) do
            remaining = remaining - ctx.json_size(card) - 1
            if remaining < 0 and #rows > 0 then
                return { items = rows, after = rows[#rows].id }
            end
            rows[#rows + 1] = card
        end
        if not after then
            break
        end
    end
    return { items = rows, after = after }
end

local function overview(ctx)
    local offset = ctx.input.offset
    if offset == nil then
        offset = 0
    end
    if not integer(offset, -840, 840) then
        ctx.reject(400, "时区无效")
    end
    local today = math.floor((ctx.now + offset * 60) / 86400)
    local start_day, end_day = ctx.input.start_day, ctx.input.end_day
    if start_day == nil and end_day == nil then
        start_day, end_day = today - 6, today
    elseif
        not integer(start_day, 0, today)
        or not integer(end_day, start_day, today)
        or end_day - start_day >= 366
    then
        ctx.reject(400, "请选择截至今天、最多 366 天的日期范围")
    end
    local function day(timestamp)
        return math.floor((timestamp + offset * 60) / 86400) - start_day + 1
    end
    local created, activated = {}, {}
    for i = 1, end_day - start_day + 1 do
        created[i], activated[i] = 0, 0
    end
    local counts = { unused = 0, active = 0, expired = 0, banned = 0, frozen = 0 }
    local sessions = ctx.input.after and 0 or ctx.live.count("free.")
    local activated_count = 0
    -- 只保留一页的原记录。每次最多处理 20 个存储页，在下一个请求继续。
    local after = ctx.input.after
    for _ = 1, 20 do
        local items
        items, after = license_rows(ctx, after)
        for _, card in ipairs(items) do
            counts[card.status] = counts[card.status] + 1
            sessions = sessions + card.sessions
            local added = day(card.created)
            if created[added] then
                created[added] = created[added] + 1
            end
            if card.activated then
                activated_count = activated_count + 1
                local first = day(card.activated)
                if activated[first] then
                    activated[first] = activated[first] + 1
                end
            end
        end
        if not after then
            break
        end
    end
    return {
        status = counts,
        created = created,
        activated = activated,
        today = today,
        start_day = start_day,
        end_day = end_day,
        offset = offset,
        after = after,
        sessions = sessions,
        activated_count = activated_count,
    }
end

-- 概览页直接可用的汇总：按天补齐的明细和状态计数，一次请求内完成。
local function day_text(days)
    local z = days + 719468
    local era = math.floor(z / 146097)
    local doe = z - era * 146097
    local yoe = math.floor(
        (doe - math.floor(doe / 1460) + math.floor(doe / 36524) - math.floor(doe / 146096)) / 365
    )
    local year = yoe + era * 400
    local doy = doe - (365 * yoe + math.floor(yoe / 4) - math.floor(yoe / 100))
    local mp = math.floor((5 * doy + 2) / 153)
    local day = doy - math.floor((153 * mp + 2) / 5) + 1
    local month = mp + (mp < 10 and 3 or -9)
    if month <= 2 then
        year = year + 1
    end
    return string.format("%04d-%02d-%02d", year, month, day)
end

local function query_integer(value)
    if type(value) == "string" and value:match("^%-?%d+$") then
        return tonumber(value)
    end
    return value
end

local function dashboard_input(ctx)
    local days, offset = query_integer(ctx.input.days), query_integer(ctx.input.offset)
    if days == nil then
        days = 30
    end
    if offset == nil then
        offset = 0
    end
    if not integer(days, 1, 366) or not integer(offset, -840, 840) then
        ctx.reject(400, "请选择 1–366 天的时间范围")
    end
    return days, offset
end

local function dashboard_scan(ctx, days, offset)
    local today = math.floor((ctx.now + offset * 60) / 86400)
    local start_day = today - days + 1
    local slots, items = {}, {}
    for i = 1, days do
        slots[start_day + i - 1] = i
        items[i] = {
            day = day_text(start_day + i - 1),
            created = 0,
            activated = 0,
        }
    end
    local counts = { unused = 0, active = 0, expired = 0, banned = 0, frozen = 0 }
    local sessions, activated_count, total = ctx.live.count("free."), 0, 0
    -- 一次取全范围按卡分组的在线会话数，避免每页卡密都做一次分组查询。
    local live_counts = ctx.live.counts(string.rep("0", 64) .. ".", string.rep("f", 64) .. ".")
    local after
    repeat
        local rows
        rows, after = license_rows(ctx, after, live_counts)
        for _, card in ipairs(rows) do
            total = total + 1
            counts[card.status] = counts[card.status] + 1
            sessions = sessions + card.sessions
            local created = slots[math.floor((card.created + offset * 60) / 86400)]
            if created then
                items[created].created = items[created].created + 1
            end
            if card.activated then
                activated_count = activated_count + 1
                local activated = slots[math.floor((card.activated + offset * 60) / 86400)]
                if activated then
                    items[activated].activated = items[activated].activated + 1
                end
            end
        end
    until not after
    return {
        total = total,
        activated_count = activated_count,
        sessions = sessions,
        status = counts,
        items = items,
    }
end

local DASHBOARD_TTL = 5

local function dashboard_key(days, offset)
    return "dashboard:" .. days .. ":" .. offset
end

local function dashboard(ctx)
    local days, offset = dashboard_input(ctx)
    local result = dashboard_scan(ctx, days, offset)
    ctx.live.set(dashboard_key(days, offset), { items = result.items }, DASHBOARD_TTL)
    return result
end

-- 概览页的趋势表紧随同名 dashboard 请求；短时复用该次扫描的按天明细，避免再扫全部卡密。
local function dashboard_items(ctx)
    local days, offset = dashboard_input(ctx)
    local cached = ctx.live.get(dashboard_key(days, offset))
    if cached then
        return { items = cached.items }
    end
    return { items = dashboard_scan(ctx, days, offset).items }
end

return {
    licenses = licenses,
    catalog = catalog,
    overview = overview,
    dashboard = dashboard,
    dashboard_items = dashboard_items,
}
