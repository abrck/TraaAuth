local issuance = require('issuance')
local activity = require('activity')
local device_limit = require('devices').limit

local function integer(value, min, max)
    return type(value) == "number" and value >= min and value <= max and value % 1 == 0
end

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
        if card.status == 'active' then
            first, last = first or card.id, card.id
        end
    end
    local counts = first and ctx.live.counts(first .. '.', last .. '.')
    for index, row in ipairs(rows) do
        local card = row.value
        card.sessions = card.status == 'active' and (counts[card.id .. '.'] or 0) or 0
        rows[index] = card
    end
    return rows, cursor and cursor:sub(9)
end

local function license_page(ctx, after)
    local rows, cursor = license_rows(ctx, after)
    for _, card in ipairs(rows) do
        card.limit = card.max_devices
        card.max_devices = device_limit(ctx, card)
        card.bound = card.devices and #card.devices or 0
        if card.bound > 0 then card.unbind_effect = activity.unbind_effect(ctx, card) end
        card.devices, card.usage = nil, nil
        card.agent, card.creator, card.unbind_policy, card.unbind_hours = nil, nil, nil, nil
        -- 旧卡可能只记录了首次绑定时间，不用后续登录地址补填。
        if card.first then card.first = {time=card.first.time, ip=card.first.ip} end
        card.expired = card.expires ~= nil and card.expires <= ctx.now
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
    if not integer(limit, 1, 20) or (input.since ~= nil and type(input.since) ~= "number") then
        ctx.reject(400, "筛选条件无效")
    end
    search = search:lower()
    local items, after = license_page(ctx, input.after)
    for i = #items, 1, -1 do
        local card = items[i]
        local hours = card.hours or (card.days or 0) * 24
        local matches = card.id:sub(1, #search) == search
            or (card.key and card.key:lower():find(search,1,true)) or (card.note and card.note:lower():find(search,1,true))
        if not matches or (input.status and card.status ~= input.status) or (input.duration and hours ~= input.duration)
            or (input.since and card.created < input.since) then
            table.remove(items, i)
        end
    end
    if #items > limit then
        after = items[limit].id
        for i = #items, limit + 1, -1 do items[i] = nil end
    end
    return { items = items, after = after }
end

-- 概览只读取统计字段，目录额外构造展示信息并限制响应大小。
local function license_batch(ctx, listing)
    local rows, after = {}, ctx.input.after
    local page_fn = listing and license_page or license_rows
    -- 备注转义可能扩大结果，为外层 JSON 和游标留出 128 字节。
    local remaining = 65536 - 128
    for i = 1, 5 do
        local page
        page, after = page_fn(ctx, after)
        for _, card in ipairs(page) do
            if listing then
                remaining = remaining - ctx.json_size(card) - 1
                if remaining < 0 and #rows > 0 then return rows, rows[#rows].id end
            end
            rows[#rows + 1] = card
        end
        if not after then break end
    end
    return rows, after
end

local function catalog(ctx)
    local items, after = license_batch(ctx, true)
    return { items = items, after = after }
end

local function overview(ctx)
    local offset = ctx.input.offset or 0
    if not integer(offset, -840, 840) then ctx.reject(400, "时区无效") end
    local today = math.floor((ctx.now + offset * 60) / 86400)
    local function day(timestamp)
        return 7 + math.floor((timestamp + offset * 60) / 86400) - today
    end
    local created, activated = {0,0,0,0,0,0,0}, {0,0,0,0,0,0,0}
    local counts = { unused = 0, active = 0, expired = 0, banned = 0, frozen = 0 }
    local sessions = ctx.input.after and 0 or ctx.live.count("free.")
    local activated_count = 0
    local items, after = license_batch(ctx, false)
    for _, card in ipairs(items) do
        counts[card.status] = counts[card.status] + 1
        sessions = sessions + card.sessions
        local added = day(card.created)
        if created[added] then created[added] = created[added] + 1 end
        if card.activated then
            activated_count = activated_count + 1
            local first = day(card.activated)
            if activated[first] then activated[first] = activated[first] + 1 end
        end
    end
    return {
        status = counts, created = created, activated = activated, today = today,
        after = after, sessions = sessions, activated_count = activated_count,
    }
end

local function require_card(ctx, id)
    local card = type(id) == 'string' and #id == 64 and ctx.data.get('license:' .. id)
    if not card then ctx.reject(404,'卡密不存在') end
    return card
end

local labels = {ban='封禁',unban='解封',revoke='删除',freeze='冻结',thaw='解冻',
    unbind='解绑',reset_first='重置首次绑定记录',edit_license='编辑卡密'}
local function change_cards(ctx, action)
    local ids = ctx.input.ids or { ctx.input.id }
    if type(ids) ~= 'table' or #ids < 1 or #ids > 20 then ctx.reject(400, '请选择 1–20 张卡密') end
    local seen, changed = {}, 0
    for _, id in ipairs(ids) do
        local card = require_card(ctx, id)
        if seen[id] then ctx.reject(400,'请勿重复选择卡密') end
        seen[id] = true
        local write = true
        local invalidate = action ~= 'unban' and action ~= 'thaw' and action ~= 'reset_first'
        if action == 'revoke' then
            ctx.data.delete('license:' .. id)
        else
            if action == 'unbind' then activity.unbind(ctx,card,ctx.input.device)
            elseif action == 'edit_license' then write, invalidate = issuance.edit(ctx,card)
            elseif action == 'reset_first' then card.first = nil
            elseif action == 'freeze' then card.frozen = card.frozen or ctx.now
            elseif action == 'thaw' then
                if card.frozen and card.expires and card.expires > card.frozen then
                    card.expires = card.expires + ctx.now - card.frozen
                end
                card.frozen = nil
            else card.banned = action == 'ban' end
            if write then ctx.data.set('license:' .. id, card) end
        end
        if write then
            if invalidate then activity.invalidate(ctx,id) end
            activity.audit(ctx,labels[action],id,ctx.input.device)
            changed = changed + 1
        end
    end
    return {changed=changed, revoked=action=='revoke', unbound=action=='unbind', banned=action=='ban'}
end

local function preview_license(ctx)
    local card = require_card(ctx, ctx.input.id)
    local changed, invalidate = issuance.edit(ctx,card)
    return {days=card.days, hours=card.hours, expires=card.expires, changed=changed, invalidate=invalidate}
end

local function imports(ctx, preview)
    if type(ctx.input.items) ~= 'table' then ctx.reject(400,'请提供导入数据') end
    return issuance.generate(ctx,#ctx.input.items,true,preview)
end

local manage = {
    overview=overview, licenses=licenses, catalog=catalog, preview_license=preview_license,
    issue=function(ctx) return issuance.generate(ctx,1)[1] end,
    issue_many=function(ctx) return {items=issuance.generate(ctx,ctx.input.count)} end,
    import_preview=function(ctx) return imports(ctx,true) end,
    import_cards=function(ctx) return imports(ctx,false) end,
}
for name in pairs(labels) do
    manage[name] = function(ctx) return change_cards(ctx,name) end
end

return manage
