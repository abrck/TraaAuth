-- 授权状态、卡密检查、批量读取与解绑策略只在软件自己的业务目录中定义。
-- 全系统以 license:<id> 作为唯一授权真源，User 仅表示身份归属。
local validate = require("backend.validate")

local entitlement = {}

function entitlement.license_status(card, now)
    if card.banned then
        return "banned"
    end
    if card.renewed_into then
        return "renewed"
    end
    if card.frozen then
        return "frozen"
    end
    if card.expires and card.expires <= now then
        return "expired"
    end
    if card.activated then
        return "active"
    end
    return "unused"
end

-- 单一授权可用性判定原语，供 check_license、sessions.try_check 与 users.is_card_usable 共同复用。
-- 返回 ok, code_or_status, message, card_type, owner_user。
function entitlement.inspect_license(ctx, card, opts)
    local status = entitlement.license_status(card, ctx.now)
    if status == "banned" then
        return false, "banned", "卡密已封禁"
    elseif status == "renewed" then
        return false, "renewed", "该卡密已作为续期券核销"
    elseif status == "frozen" then
        return false, "frozen", "卡密已冻结"
    elseif status == "expired" then
        return false, "expired", "授权已到期"
    elseif opts and opts.require_active and status ~= "active" then
        return false, status, "授权未激活"
    end
    local ct
    if card.card_type_id then
        local type_map = opts and opts.type_map
        if type_map ~= nil then
            ct = type_map[card.card_type_id]
        else
            ct = ctx.data.get("card_type:" .. card.card_type_id)
        end
        if ct and ct.enabled == false then
            return false, "disabled", "该卡种已停用", ct
        end
    end
    local owner_user
    if card.owner then
        local owner_cache = opts and opts.owner_cache
        if owner_cache then
            owner_user = owner_cache[card.owner]
            if owner_user == nil then
                owner_user = ctx.data.get("user:" .. card.owner) or false
                owner_cache[card.owner] = owner_user
            end
        else
            owner_user = ctx.data.get("user:" .. card.owner)
        end
        if owner_user and owner_user.banned then
            return false, "owner_banned", "账号已封禁", ct, owner_user
        end
    end
    return true, status, nil, ct, owner_user or nil
end

-- 返回 card, card_type, owner_user，避免调用方二次读取同一卡密、卡种与归属用户。
function entitlement.check_license(ctx, id, preloaded_card)
    local card = preloaded_card or ctx.data.get("license:" .. id)
    if not card then
        ctx.reject(403, "授权无效")
    end
    local ok, _, message, ct, owner_user = entitlement.inspect_license(ctx, card)
    if not ok then
        ctx.reject(403, message)
    end
    return card, ct, owner_user
end

function entitlement.has_member(card, uname)
    if not card or not uname or type(card.members) ~= "table" then
        return false
    end
    for _, m in ipairs(card.members) do
        if m == uname then
            return true
        end
    end
    return false
end

function entitlement.remove_member(card, uname)
    if not card or not uname or type(card.members) ~= "table" then
        return false
    end
    local removed = false
    for i = #card.members, 1, -1 do
        if card.members[i] == uname then
            table.remove(card.members, i)
            removed = true
        end
    end
    if #card.members == 0 then
        card.members = nil
    end
    return removed
end

function entitlement.user_role(card, uname)
    if not card or not uname then
        return nil
    end
    if card.owner == uname then
        return "owner"
    end
    if entitlement.has_member(card, uname) then
        return "member"
    end
    return nil
end

-- 20 键分片批量加载卡密，on_card(id, card) 返回非 nil 时提前中止并返回该值。
function entitlement.load_licenses_by_ids(ctx, ids, on_card)
    local total = #ids
    for start = 1, total, 20 do
        local stop = math.min(start + 19, total)
        local keys = {}
        for i = start, stop do
            keys[#keys + 1] = "license:" .. ids[i]
        end
        local loaded = ctx.data.get_many(keys)
        for i = start, stop do
            local id = ids[i]
            local card = loaded["license:" .. id]
            if card then
                local stop_val = on_card(id, card)
                if stop_val ~= nil then
                    return stop_val
                end
            end
        end
    end
    return nil
end

function entitlement.resolve_entitlements(ctx, card, type_map, preloaded_ct)
    if not card or not card.card_type_id then
        return nil
    end
    if preloaded_ct ~= nil then
        return preloaded_ct and preloaded_ct.entitlements or nil
    end
    if type_map ~= nil then
        local ct = type_map[card.card_type_id]
        return ct and ct.entitlements or nil
    end
    local ct = ctx.data.get("card_type:" .. card.card_type_id)
    return ct and ct.entitlements or nil
end

function entitlement.license_filter(ctx)
    local id = ctx.input.license
    if id ~= nil and not validate.hex_lower(id, 64) then
        ctx.reject(400, "卡密 ID 无效")
    end
    return id
end

function entitlement.unbind_effect(ctx, card)
    local policy = ctx.settings.unbind_policy
    if policy == "reset" then
        return "将重置为未激活，清除全部绑定和首次绑定记录。", nil
    end
    if card.expires and (policy == "add" or policy == "subtract") then
        local hours = ctx.settings.unbind_hours
        local delta = policy == "add" and hours or -hours
        return "有效期将" .. (delta > 0 and "增加" or "扣减") .. hours .. " 小时。",
            delta * 3600
    end
    return "有效期不变。", 0
end

function entitlement.unbind(ctx, card, device, id)
    if device then
        local found = false
        for i, value in ipairs(card.devices or {}) do
            if value == device then
                table.remove(card.devices, i)
                found = true
                break
            end
        end
        if not found then
            ctx.reject(404, "设备未绑定")
        end
        if card.usage then
            card.usage[device] = nil
        end
        if card.device_profiles then
            card.device_profiles[device] = nil
        end
    else
        card.devices, card.usage, card.device_profiles = nil, nil, nil
    end
    local _, delta = entitlement.unbind_effect(ctx, card)
    if not delta then
        card.activated, card.expires, card.first = nil, nil, nil
        card.devices, card.usage, card.device_profiles = nil, nil, nil
    elseif delta ~= 0 then
        card.expires = card.expires + delta
    end
    if id and (not card.devices or #card.devices == 0) then
        ctx.data.index_delete("bound_license", id, id)
    end
end

return entitlement
