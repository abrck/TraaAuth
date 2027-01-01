-- 批量发卡与卡密编辑：批量发卡循环外仅做一次卡种读取与属性校验，消除循环内 100 次重复查库。
local card_types = require("backend.card_types")
local devices = require("backend.devices")
local validate = require("backend.validate")

local DEFAULT_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

local function conversion(alphabet)
    local bytes, limit = {}, 256 - 256 % #alphabet
    for i = 0, 255 do
        local at = i % #alphabet + 1
        bytes[string.char(i)] = i < limit and alphabet:sub(at, at) or ""
    end
    return bytes
end

local DEFAULT_BYTES = conversion(DEFAULT_ALPHABET)

local function random_key(ctx, prefix, length)
    local key = prefix
    while #key < length do
        key = key .. ctx.random_bytes():gsub(".", DEFAULT_BYTES)
    end
    return key:sub(1, length)
end

local card_prop_opts = {
    card_type = true,
    is_license = true,
}

local function properties(ctx, card, input)
    validate.apply_common_props(ctx, card, input, devices.max, card_prop_opts)
end

local function resolve_owner(ctx, raw)
    if raw == nil or raw == "" then
        return nil
    end
    local _, uname = validate.normalize_username(ctx, raw)
    if not ctx.data.get("user:" .. uname) then
        ctx.reject(404, "归属用户不存在")
    end
    return uname
end

local function checked_key(ctx, key)
    if type(key) ~= "string" or #key < 1 or #key > 128 or key:find("[%c%s,]") then
        ctx.reject(400, "卡密须为 1–128 字节，不能包含空白、逗号或控制字符")
    end
    if not utf8.len(key) then
        ctx.reject(400, "卡密须为有效的 UTF-8 文本")
    end
    return key, ctx.sha256(key)
end

local function apply_card_type_defaults(ctx, input)
    card_types.ensure_defaults(ctx)
    local id = input.card_type_id
    if id == nil or id == "" then
        ctx.reject(400, "请选择所属卡种")
    end
    validate.id_token(ctx, id, 32, "卡种 ID 格式无效")
    local ct = ctx.data.get("card_type:" .. id)
    if not ct then
        ctx.reject(404, "所选卡种不存在")
    end
    if ct.enabled == false then
        ctx.reject(403, "该卡种已停用，无法发卡")
    end
    local require_user = ct.require_user == true
    if input.require_user ~= nil then
        if type(input.require_user) ~= "boolean" then
            ctx.reject(400, "账号要求设置无效")
        end
        require_user = require_user or input.require_user
    end
    local default_unbinds = ct.seat_mode == "node_locked" and 1 or 0
    return {
        card_type_id = ct.id,
        hours = ct.hours,
        length = input.length ~= nil and input.length or 16,
        prefix = input.prefix ~= nil and input.prefix or "",
        seat_mode = ct.seat_mode,
        max_devices = ct.max_devices,
        max_users = input.max_users ~= nil and input.max_users or 1,
        unbinds = input.unbinds ~= nil and input.unbinds or default_unbinds,
        require_user = require_user,
        note = (input.note ~= nil and input.note ~= "") and input.note or nil,
        owner = input.owner,
        key = input.key,
    }
end

local function generate(ctx, count, spec_override)
    local input = spec_override or ctx.input
    validate.integer(ctx, count, 1, 100, "单次提交数量")
    local effective = apply_card_type_defaults(ctx, input)
    local owner = resolve_owner(ctx, effective.owner)
    local length = validate.integer(ctx, effective.length, 8, 64, "卡密长度")
    local prefix = effective.prefix
    if type(prefix) ~= "string" or prefix:find("[^%w_%-]") or #prefix > length - 6 then
        ctx.reject(
            400,
            "前缀限字母、数字、横线或下划线，请至少留出 6 位随机字符"
        )
    end
    local specified = input.key ~= nil and input.key ~= ""
    if specified and count ~= 1 then
        ctx.reject(400, "指定卡密只能发一张")
    end

    -- 在循环外一次性完成全部字段规范化校验（含 card_type 校验），循环内仅复制模板字段。
    local template = {
        hours = effective.hours,
        seat_mode = effective.seat_mode,
        max_devices = effective.max_devices,
        max_users = effective.max_users,
        unbinds = effective.unbinds,
        require_user = effective.require_user,
        card_type_id = effective.card_type_id,
    }
    validate.apply_common_props(ctx, template, effective, devices.max, { is_license = true })

    local seen, items = {}, {}
    for _ = 1, count do
        local key, id
        if specified then
            key, id = checked_key(ctx, input.key)
            if ctx.data.get("license:" .. id) then
                ctx.reject(409, "该卡密已存在，请更换卡密")
            end
        else
            for _ = 1, 12 do
                key = random_key(ctx, prefix, length)
                id = ctx.sha256(key)
                if not seen[id] and not ctx.data.get("license:" .. id) then
                    break
                end
                id = nil
            end
            if not id then
                ctx.reject(409, "生成冲突，请增加卡密长度")
            end
        end
        seen[id] = true
        local card = {
            created = ctx.now,
            hours = template.hours,
            seat_mode = template.seat_mode,
            max_devices = template.max_devices,
            max_users = template.max_users,
            unbinds = template.unbinds,
            require_user = template.require_user,
            card_type_id = template.card_type_id,
            note = template.note,
            owner = owner,
            key = key,
        }
        ctx.data.set("license:" .. id, card)
        if owner then
            ctx.data.index_put("owner", owner, id)
        end
        if template.card_type_id then
            ctx.data.index_put("card_type", template.card_type_id, id)
        end
        items[#items + 1] = { id = id, key = key, owner = owner }
    end
    return items
end

local function edit(ctx, card)
    local input = ctx.input
    local old_mode = card.seat_mode
    local limit, unbinds, note = card.max_devices, card.unbinds, card.note or ""
    local old_max_users = card.max_users
    local old_require_user = card.require_user == true
    local old_card_type, old_owner = card.card_type_id or "", card.owner or ""
    local hours, expires = card.hours, card.expires
    properties(ctx, card, input)
    if input.owner ~= nil then
        if type(input.owner) ~= "string" then
            ctx.reject(400, "归属用户名无效")
        end
        if card.renewed_into then
            ctx.reject(409, "已作为续期券核销的卡密不可变更归属")
        end
        local trimmed = validate.trim(input.owner)
        card.owner = trimmed ~= "" and resolve_owner(ctx, trimmed) or nil
        if card.owner and type(card.members) == "table" then
            for i = #card.members, 1, -1 do
                if card.members[i] == card.owner then
                    table.remove(card.members, i)
                end
            end
            if #card.members == 0 then
                card.members = nil
            end
        end
        local used_u = (card.owner and 1 or 0) + (card.members and #card.members or 0)
        if card.max_users > 0 and used_u > card.max_users then
            ctx.reject(409, "关联成员数已达上限，请先调高成员上限或移出成员")
        end
    end
    if card.seat_mode ~= "node_locked" then
        card.devices, card.usage, card.device_profiles = nil, nil, nil
    end
    local adjust = input.adjust or "keep"
    if adjust == "permanent" then
        card.hours, card.expires = nil, nil
    elseif adjust ~= "keep" then
        local amount = validate.integer(ctx, input.amount, 1, 876000, "调整小时数")
        local original = hours or 0
        local duration = original
        if adjust == "set" then
            duration = amount
            if card.activated then
                card.expires = ctx.now + amount * 3600
                if card.frozen then
                    card.frozen = ctx.now
                end
            end
        elseif adjust == "add" or adjust == "subtract" then
            if duration == 0 and not expires then
                ctx.reject(400, "永久卡请先设置时长")
            end
            local delta = adjust == "add" and amount or -amount
            if expires then
                if adjust == "add" and not card.frozen then
                    card.expires = math.max(expires, ctx.now) + amount * 3600
                else
                    card.expires = expires + delta * 3600
                end
            else
                duration = duration + delta
            end
        else
            ctx.reject(400, "时长调整无效")
        end
        if duration ~= original then
            validate.integer(ctx, duration, 1, 876000, "有效小时")
            card.hours = duration
        end
    end
    local policy_changed = old_mode ~= card.seat_mode
        or limit ~= card.max_devices
        or old_max_users ~= card.max_users
        or old_require_user ~= (card.require_user == true)
        or unbinds ~= card.unbinds
        or old_card_type ~= (card.card_type_id or "")
        or old_owner ~= (card.owner or "")
    local changed = policy_changed
        or note ~= (card.note or "")
        or hours ~= card.hours
        or expires ~= card.expires
    local invalidate = changed
        and (
            policy_changed
            or adjust == "subtract"
            or adjust == "set"
            or (adjust == "add" and expires and expires <= ctx.now)
        )
    return changed, invalidate
end

return { generate = generate, edit = edit }
