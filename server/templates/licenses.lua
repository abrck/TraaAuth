local issuance = require("issuance")
local activity = require("activity")
local device_limit = require("devices").limit

local function integer(value, min, max)
    return type(value) == "number" and value >= min and value <= max and value % 1 == 0
end

local statuses = { unused = true, active = true, expired = true, frozen = true, banned = true }

local function license_rows(ctx, after)
    if after ~= nil and (type(after) ~= "string" or #after ~= 64 or after:find("[^%x]")) then
        ctx.reject(400, "分页位置无效")
    end
    local rows, cursor = ctx.data.page("license:", after and "license:" .. after)
    local first, last
    for _, row in ipairs(rows) do
        local card = row.value
        card.id = row.key:sub(9)
        card.status = activity.license_status(card, ctx.now)
        if card.status == "active" then
            first, last = first or card.id, card.id
        end
    end
    local counts = first and ctx.live.counts(first .. ".", last .. ".")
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
            card.unbind_effect = activity.unbind_effect(ctx, card)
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
    local cards, after = license_page(ctx, input.after)
    -- 只在遇到下一条符合筛选的记录时截断，避免末尾全被过滤时多返回一页。
    local items, remaining = {}, 65536 - 128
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
            remaining = remaining - ctx.json_size(card) - 1
            if #items >= limit or (remaining < 0 and #items > 0) then
                after = items[#items].id
                break
            end
            items[#items + 1] = card
        end
    end
    return { items = items, after = after }
end

-- 概览只读取统计字段，目录额外构造展示信息并限制响应大小。
local function license_batch(ctx, listing)
    local rows, after = {}, ctx.input.after
    local page_fn = listing and license_page or license_rows
    -- 备注转义可能扩大结果，为外层 JSON 和游标留出 128 字节。
    local remaining = 65536 - 128
    for _ = 1, 5 do
        local page
        page, after = page_fn(ctx, after)
        for _, card in ipairs(page) do
            if listing then
                remaining = remaining - ctx.json_size(card) - 1
                if remaining < 0 and #rows > 0 then
                    return rows, rows[#rows].id
                end
            end
            rows[#rows + 1] = card
        end
        if not after then
            break
        end
    end
    return rows, after
end

local function catalog(ctx)
    local items, after = license_batch(ctx, true)
    return { items = items, after = after }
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
    local items, after = license_batch(ctx, false)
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

local function require_card(ctx, id)
    local card = type(id) == "string" and #id == 64 and ctx.data.get("license:" .. id)
    if not card then
        ctx.reject(404, "卡密不存在")
    end
    return card
end

local labels = {
    ban = "封禁",
    unban = "解封",
    revoke = "删除",
    freeze = "冻结",
    thaw = "解冻",
    unbind = "解绑",
    reset_first = "重置首次绑定记录",
    edit_license = "编辑卡密",
}
local function change_cards(ctx, action)
    local ids = ctx.input.ids or { ctx.input.id }
    if type(ids) ~= "table" or #ids < 1 or #ids > 20 then
        ctx.reject(400, "请选择 1–20 张卡密")
    end
    local seen, changed = {}, 0
    for _, id in ipairs(ids) do
        local card = require_card(ctx, id)
        if seen[id] then
            ctx.reject(400, "请勿重复选择卡密")
        end
        seen[id] = true
        local write = true
        local invalidate = action ~= "unban" and action ~= "thaw" and action ~= "reset_first"
        if action == "revoke" then
            ctx.data.delete("license:" .. id)
        else
            if action == "unbind" then
                -- 没有绑定设备时不触发有效期策略，只按解绑规则结束会话。
                if (card.devices and #card.devices > 0) or ctx.input.device ~= nil then
                    activity.unbind(ctx, card, ctx.input.device)
                end
            elseif action == "edit_license" then
                write, invalidate = issuance.edit(ctx, card)
            elseif action == "reset_first" then
                card.first = nil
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
            end
        end
        if write then
            if invalidate then
                activity.invalidate(ctx, id)
            end
            activity.audit(ctx, labels[action], id, action == "unbind" and ctx.input.device or nil)
            changed = changed + 1
        end
    end
    return { changed = changed }
end

local function preview_license(ctx)
    local card = require_card(ctx, ctx.input.id)
    local changed, invalidate = issuance.edit(ctx, card)
    return {
        days = card.days,
        hours = card.hours,
        expires = card.expires,
        changed = changed,
        invalidate = invalidate,
    }
end

local function imports(ctx, preview)
    if type(ctx.input.items) ~= "table" then
        ctx.reject(400, "请提供导入数据")
    end
    return issuance.generate(ctx, #ctx.input.items, true, preview)
end

local manage = {
    overview = overview,
    licenses = licenses,
    catalog = catalog,
    preview_license = preview_license,
    issue = function(ctx)
        return issuance.generate(ctx, 1)[1]
    end,
    issue_many = function(ctx)
        return { items = issuance.generate(ctx, ctx.input.count) }
    end,
    import_preview = function(ctx)
        return imports(ctx, true)
    end,
    import_cards = function(ctx)
        return imports(ctx, false)
    end,
}
for name in pairs(labels) do
    manage[name] = function(ctx)
        return change_cards(ctx, name)
    end
end

return manage
