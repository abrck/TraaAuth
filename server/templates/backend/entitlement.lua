-- 授权状态、卡密检查和解绑策略只在软件自己的业务目录中定义。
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

-- 返回 card, card_type（若配置了卡种），避免调用方二次读取同一卡密与卡种。
function entitlement.check_license(ctx, id, preloaded_card)
    local card = preloaded_card or ctx.data.get("license:" .. id)
    if not card then
        ctx.reject(403, "授权无效")
    end
    local status = entitlement.license_status(card, ctx.now)
    if status == "banned" then
        ctx.reject(403, "卡密已封禁")
    elseif status == "renewed" then
        ctx.reject(403, "该卡密已作为续期券核销")
    elseif status == "frozen" then
        ctx.reject(403, "卡密已冻结")
    elseif status == "expired" then
        ctx.reject(403, "授权已到期")
    end
    local ct
    if card.card_type_id then
        ct = ctx.data.get("card_type:" .. card.card_type_id)
        if ct and ct.enabled == false then
            ctx.reject(403, "该卡种已停用")
        end
    end
    if card.owner then
        local owner = ctx.data.get("user:" .. card.owner)
        if owner and owner.banned then
            ctx.reject(403, "账号已封禁")
        end
    end
    return card, ct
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
