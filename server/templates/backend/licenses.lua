local entitlement = require("backend.entitlement")
local issuance = require("backend.issuance")
local sessions = require("backend.sessions")
local catalog = require("backend.catalog")
local card_types = require("backend.card_types")
local defaults = require("config").defaults

local MAX_INVALIDATE_SESSIONS = 20000

local function require_card(ctx, id)
    local card = type(id) == "string" and #id == 64 and ctx.data.get("license:" .. id)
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
            or ctx.input.max_devices ~= nil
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
            total = total + ctx.live.count(id .. ".")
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
                if (card.devices and #card.devices > 0) or ctx.input.device ~= nil then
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

local function preview_license(ctx)
    local card = require_card(ctx, ctx.input.id)
    local changed, invalidate = issuance.edit(ctx, card)
    return {
        days = card.days,
        hours = card.hours,
        expires = card.expires,
        owner = card.owner,
        changed = changed,
        invalidate = invalidate,
    }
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
    dashboard = catalog.dashboard,
    policy_defaults = function()
        return {
            verify_interval = defaults.verify_interval,
            session_timeout = defaults.session_timeout,
        }
    end,
    licenses = catalog.licenses,
    preview_license = preview_license,
    card_types = card_types.list,
    save_card_type = card_types.save,
    toggle_card_type = card_types.toggle,
    delete_card_type = card_types.delete,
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
