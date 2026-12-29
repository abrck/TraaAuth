local entitlement = require("backend.entitlement")
local issuance = require("backend.issuance")
local activity = require("backend.activity")
local catalog = require("backend.catalog")
local defaults = require("config.settings")
-- 单次批量失效的安全总量；超过时要求分批，避免整笔事务触发 fiber slice 后回滚。
local MAX_INVALIDATE_SESSIONS = 20000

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
    local counting = action ~= "unban" and action ~= "thaw" and action ~= "reset_first"
    if action == "edit_license" then
        counting = (ctx.input.adjust ~= nil and ctx.input.adjust ~= "keep")
            or ctx.input.max_devices ~= nil
            or ctx.input.max_sessions ~= nil
            or ctx.input.unbinds ~= nil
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
            total = total + ctx.live.count(id .. ".")
        end
    end
    if total > MAX_INVALIDATE_SESSIONS then
        ctx.reject(409, "所选卡密的在线会话数过多，请分批操作或先结束会话")
    end
    local changed = 0
    for index, id in ipairs(ids) do
        local card = cards[index]
        local write = true
        local invalidate = action ~= "unban" and action ~= "thaw" and action ~= "reset_first"
        if action == "revoke" then
            ctx.data.delete("license:" .. id)
        else
            if action == "unbind" then
                -- 没有绑定设备时不触发有效期策略，只按解绑规则结束会话。
                if (card.devices and #card.devices > 0) or ctx.input.device ~= nil then
                    entitlement.unbind(ctx, card, ctx.input.device)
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
                if
                    action == "unbind"
                    and ctx.input.device ~= nil
                    and ctx.settings.unbind_policy ~= "reset"
                then
                    activity.invalidate_device(ctx, id, ctx.input.device)
                else
                    activity.invalidate(ctx, id)
                end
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
    overview = catalog.overview,
    dashboard = catalog.dashboard,
    dashboard_items = catalog.dashboard_items,
    policy_defaults = function()
        return {
            verify_interval = defaults.verify_interval,
            session_timeout = defaults.session_timeout,
        }
    end,
    licenses = catalog.licenses,
    catalog = catalog.catalog,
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
