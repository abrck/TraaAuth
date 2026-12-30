local card_types = require("backend.card_types")
local devices = require("backend.devices")
local validate = require("backend.validate")

local DEFAULT_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

local function canonical(value)
    local kind = type(value)
    if kind == "string" then
        return "s" .. #value .. ":" .. value
    elseif kind == "number" then
        return "n" .. tostring(value)
    elseif kind == "boolean" then
        return value and "T" or "F"
    elseif kind ~= "table" then
        return "?"
    end
    local keys = {}
    for key in pairs(value) do
        keys[#keys + 1] = key
    end
    table.sort(keys, function(a, b)
        return tostring(a) < tostring(b)
    end)
    local parts = {}
    for _, key in ipairs(keys) do
        parts[#parts + 1] = canonical(key) .. "=" .. canonical(value[key]) .. ";"
    end
    return "{" .. table.concat(parts) .. "}"
end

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
    allow_entitlements = false,
    sync_card_type_entitlements = true,
    metadata_size_msg = "单张卡密元数据不能超过 2 KiB",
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

local function validate_duration(ctx, input)
    if input.days ~= nil then
        validate.integer(ctx, input.days, 1, 36500, "有效天数")
    end
    if input.hours ~= nil then
        if input.days ~= nil then
            ctx.reject(400, "不能同时指定小时和天数")
        end
        validate.integer(ctx, input.hours, 1, 876000, "有效小时")
    end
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
    return {
        card_type_id = ct.id,
        hours = ct.hours,
        length = ct.length or 16,
        prefix = ct.prefix or "",
        max_devices = ct.max_devices ~= nil and ct.max_devices or 1,
        unbinds = ct.unbinds ~= nil and ct.unbinds or 1,
        entitlements = ct.entitlements,
        note = (input.note ~= nil and input.note ~= "") and input.note or nil,
        owner = input.owner,
        key = input.key,
        metadata = input.metadata,
    }
end

local function generate(ctx, count, spec_override)
    local input = spec_override or ctx.input
    validate.integer(ctx, count, 1, 100, "单次提交数量")
    local effective = apply_card_type_defaults(ctx, input)
    validate_duration(ctx, effective)
    local owner = resolve_owner(ctx, effective.owner)
    local length = validate.integer(ctx, effective.length or 16, 8, 64, "卡密长度")
    local prefix = effective.prefix or ""
    if type(prefix) ~= "string" or prefix:find("[^%w_%-]") or #prefix > length - 6 then
        ctx.reject(400, "前缀限字母、数字、横线或下划线，请至少留出 6 位随机字符")
    end
    local specified = input.key ~= nil and input.key ~= ""
    if specified and count ~= 1 then
        ctx.reject(400, "指定卡密只能发一张")
    end
    local seen, items = {}, {}

    for _ = 1, count do
        local card = {
            created = ctx.now,
            days = effective.days,
            hours = effective.hours,
            unbinds = 1,
            origin = "generate",
            owner = owner,
        }
        properties(ctx, card, effective)
        if type(effective.entitlements) == "table" and #effective.entitlements > 0 then
            card.entitlements = effective.entitlements
        end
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
        card.key = key
        ctx.data.set("license:" .. id, card)
        if card.owner then
            ctx.data.index_put("owner", card.owner, id)
        end
        if card.card_type_id then
            ctx.data.index_put("card_type", card.card_type_id, id)
        end
        items[#items + 1] = { id = id, key = key, owner = card.owner }
    end
    return items
end

local function edit(ctx, card)
    local input = ctx.input
    local limit, unbinds, note = card.max_devices, card.unbinds or 0, card.note or ""
    local old_card_type, old_owner = card.card_type_id or "", card.owner or ""
    local old_meta = canonical(card.metadata or {})
    local days, hours, expires = card.days, card.hours, card.expires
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
    end
    if not limit and card.max_devices == 1 then
        card.max_devices = nil
    end
    local had_devices = card.devices and #card.devices > 0 or false
    if card.max_devices == 0 and had_devices then
        card.devices, card.usage, card.device_profiles = nil, nil, nil
    end
    local adjust = input.adjust or "keep"
    if adjust ~= "keep" then
        local amount = validate.integer(ctx, input.amount, 1, 876000, "调整小时数")
        local original = hours or (days or 0) * 24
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
                card.expires = expires + delta * 3600
            else
                duration = duration + delta
            end
        else
            ctx.reject(400, "时长调整无效")
        end
        if duration ~= original then
            validate.integer(ctx, duration, 1, 876000, "有效小时")
            if days and duration % 24 == 0 then
                card.days, card.hours = duration / 24, nil
            else
                card.days, card.hours = nil, duration
            end
        end
    end
    local policy_changed = limit ~= card.max_devices
        or unbinds ~= (card.unbinds or 0)
        or old_card_type ~= (card.card_type_id or "")
        or old_owner ~= (card.owner or "")
    local changed = policy_changed
        or note ~= (card.note or "")
        or old_meta ~= canonical(card.metadata or {})
        or days ~= card.days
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
