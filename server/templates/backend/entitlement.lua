-- 授权状态、卡密检查和解绑策略只在软件自己的业务目录中定义。
local entitlement = {}

function entitlement.license_status(card, now)
    if card.banned then
        return "banned"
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

function entitlement.check_license(ctx, id)
    local card = ctx.data.get("license:" .. id)
    if not card then
        ctx.reject(403, "授权无效")
    end
    local status = entitlement.license_status(card, ctx.now)
    if status == "banned" then
        ctx.reject(403, "卡密已封禁")
    elseif status == "frozen" then
        ctx.reject(403, "卡密已冻结")
    elseif status == "expired" then
        ctx.reject(403, "授权已到期")
    end
    return card
end

function entitlement.license_filter(ctx)
    local id = ctx.input.license
    if id ~= nil and (type(id) ~= "string" or #id ~= 64 or id:find("[^0-9a-f]")) then
        ctx.reject(400, "卡密 ID 无效")
    end
    return id
end

-- 列表提示和实际解绑使用同一份策略结果。第二个返回值为有效期调整秒数，重置时为 nil。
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

function entitlement.unbind(ctx, card, device)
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
    else
        card.devices, card.usage = nil, nil
    end
    local _, delta = entitlement.unbind_effect(ctx, card)
    if not delta then
        card.activated, card.expires, card.first, card.devices, card.usage = nil, nil, nil, nil, nil
    elseif delta ~= 0 then
        card.expires = card.expires + delta
    end
end
return entitlement
