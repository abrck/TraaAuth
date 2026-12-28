-- 卡密长度包含前缀。抽样时跳过不能整除的尾区间。
local devices = require("backend.devices")
local row_fields = {
    key = true,
    id = true,
    note = true,
    hours = true,
    days = true,
    max_devices = true,
    max_sessions = true,
    unbinds = true,
    activated = true,
    expires = true,
    permanent = true,
    fixed = true,
}
local row_order = {
    "key",
    "id",
    "note",
    "hours",
    "days",
    "max_devices",
    "max_sessions",
    "unbinds",
    "activated",
    "expires",
    "permanent",
    "fixed",
}
local default_fields = {
    "days",
    "hours",
    "max_devices",
    "max_sessions",
    "unbinds",
    "note",
    "include_expired",
    "infer",
}

local function canonical(value)
    local kind = type(value)
    if kind == "string" then
        return "s" .. #value .. ":" .. value
    elseif kind == "number" then
        return "n" .. tostring(value)
    elseif kind == "boolean" then
        return value and "T" or "F"
    elseif kind == "table" then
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
    return "?"
end

local function check_fields(ctx, row, index)
    for name in pairs(row) do
        if not row_fields[name] then
            ctx.reject(
                400,
                string.format(
                    "第 %d 条记录包含不支持的字段：%s",
                    index,
                    tostring(name)
                )
            )
        end
    end
end

local function content_digest(ctx, input)
    local defaults = {}
    for _, name in ipairs(default_fields) do
        if input[name] ~= nil then
            defaults[name] = input[name]
        end
    end
    local rows = {}
    for index, row in ipairs(input.items) do
        local fields = {}
        for _, name in ipairs(row_order) do
            if row[name] ~= nil then
                fields[name] = row[name]
            end
        end
        rows[index] = fields
    end
    return ctx.sha256(canonical(defaults) .. canonical(rows))
end

local letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
local digits = "0123456789"
local alphabets = {
    alnum = letters .. digits,
    upper = letters:sub(1, 26) .. digits,
    letters = letters,
    digits = digits,
    lower = letters:sub(27) .. digits,
}
local function conversion(alphabet)
    local bytes, limit = {}, 256 - 256 % #alphabet
    for i = 0, 255 do
        local at = i % #alphabet + 1
        bytes[string.char(i)] = i < limit and alphabet:sub(at, at) or ""
    end
    return bytes
end
local function random_key(ctx, prefix, length, bytes)
    local key = prefix
    while #key < length do
        key = key .. ctx.random_bytes():gsub(".", bytes)
    end
    return key:sub(1, length)
end

local function number(ctx, value, low, high, label)
    if type(value) ~= "number" or value < low or value > high or value % 1 ~= 0 then
        ctx.reject(400, label .. "需为 " .. low .. "–" .. high .. " 的整数")
    end
    return value
end

local function properties(ctx, card, input)
    if input.max_devices ~= nil then
        card.max_devices = number(ctx, input.max_devices, 1, devices.max, "设备上限")
        if card.devices and #card.devices > card.max_devices then
            ctx.reject(409, "请先解绑超出上限的设备")
        end
    end
    if input.max_sessions ~= nil then
        card.max_sessions = number(ctx, input.max_sessions, 1, 9999, "会话上限")
    end
    if input.unbinds ~= nil then
        card.unbinds = number(ctx, input.unbinds, 0, 99, "解绑次数")
    end
    if input.note ~= nil then
        if type(input.note) ~= "string" or #input.note > 512 then
            ctx.reject(400, "备注不能超过 512 字节")
        end
        if not utf8.len(input.note) then
            ctx.reject(400, "备注须为有效的 UTF-8 文本")
        end
        card.note = input.note
    end
end

local function validate_duration(ctx, input)
    if input.days ~= nil then
        number(ctx, input.days, 1, 36500, "有效天数")
    end
    if input.hours ~= nil then
        if input.days ~= nil then
            ctx.reject(400, "不能同时指定小时和天数")
        end
        number(ctx, input.hours, 1, 876000, "有效小时")
    end
end

local function import_fields(ctx, card, row)
    if row.permanent ~= nil and type(row.permanent) ~= "boolean" then
        ctx.reject(400, "永久卡标记无效")
    end
    if row.permanent and (row.days or row.hours or row.expires) then
        ctx.reject(400, "永久卡不能指定时长或到期时间")
    end
    if row.fixed ~= nil and type(row.fixed) ~= "boolean" then
        ctx.reject(400, "固定到期卡标记无效")
    end
    if row.fixed and (not row.expires or row.days or row.hours or row.permanent) then
        ctx.reject(400, "固定到期卡需要到期时间且不能指定原始时长")
    end
    if row.fixed or row.permanent or row.days ~= nil or row.hours ~= nil then
        validate_duration(ctx, row)
        card.days, card.hours = row.days, row.hours
    end
    properties(ctx, card, row)
    if row.expires ~= nil then
        if type(row.expires) ~= "number" or row.expires < 0 or row.expires > 253402300799 then
            ctx.reject(400, "到期日期无效")
        end
        card.expires = row.expires
        card.activated = ctx.now
        if ctx.input.infer and (card.hours or card.days) then
            card.activated = math.min(ctx.now, card.expires - (card.hours or card.days * 24) * 3600)
        end
    end
    if row.activated ~= nil then
        if type(row.activated) ~= "number" or row.activated < 0 or row.activated > 253402300799 then
            ctx.reject(400, "激活日期无效")
        end
        if (card.days or card.hours) and not card.expires then
            ctx.reject(400, "已激活的限时卡需要到期时间")
        end
        card.activated = row.activated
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

local function generate(ctx, count, imported, preview, allow_existing)
    local input = ctx.input
    number(ctx, count, 1, 100, "单次提交数量")
    validate_duration(ctx, input)
    local length = number(ctx, input.length or 16, 8, 64, "卡密长度")
    local prefix = input.prefix or ""
    if type(prefix) ~= "string" or prefix:find("[^%w_%-]") or #prefix > length - 6 then
        ctx.reject(
            400,
            "前缀限字母、数字、横线或下划线，请至少留出 6 位随机字符"
        )
    end
    local alphabet = alphabets[input.charset or "alnum"]
    if not alphabet then
        ctx.reject(400, "字符集无效")
    end
    local specified = not imported and input.key ~= nil
    if specified and count ~= 1 then
        ctx.reject(400, "指定卡密只能发一张")
    end
    local bytes = not imported and not specified and conversion(alphabet)
    local seen, items, skipped = {}, {}, 0
    local plan = imported and {}
    local reasons = imported and {}
    for i = 1, count do
        local card = {
            created = ctx.now,
            days = input.days,
            hours = input.hours,
            unbinds = imported and 0 or 1,
            origin = imported and "import" or "generate",
        }
        properties(ctx, card, input)
        local key, id
        if imported then
            local row = input.items[i]
            if type(row) ~= "table" then
                ctx.reject(400, "请提供导入数据")
            end
            check_fields(ctx, row, i)
            key, id = checked_key(ctx, row.key)
            import_fields(ctx, card, row)
        elseif specified then
            key, id = checked_key(ctx, input.key)
            if ctx.data.get("license:" .. id) then
                ctx.reject(409, "该卡密已存在，请更换卡密")
            end
        else
            for _ = 1, 12 do
                key = random_key(ctx, prefix, length, bytes)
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
        local existing = imported and ctx.data.get("license:" .. id) ~= nil
        local expired = card.expires ~= nil
            and card.expires <= ctx.now
            and not input.include_expired
        if seen[id] or existing or expired then
            skipped = skipped + 1
            plan[i] = "0"
            if imported then
                reasons[i] = existing and "existing" or (expired and "expired" or "duplicate")
            end
        else
            if imported then
                plan[i] = "1"
            end
            seen[id] = true
            card.key = key
            if not preview then
                ctx.data.set("license:" .. id, card)
            end
            items[#items + 1] = { id = id, key = key }
        end
    end
    if imported then
        -- 每位对应原批次的一行；摘要绑定实际提交的行与影响生成的默认参数。
        -- allow_existing 用于分批导入同一文件：只有导入时已存在的记录可由“可导入”转为跳过。
        local decisions = table.concat(plan)
        local digest = content_digest(ctx, input)
        local actual = decisions .. ":" .. digest
        if not preview and input.plan ~= nil then
            local same = false
            if type(input.plan) == "string" then
                if allow_existing then
                    local planned, planned_digest = input.plan:match("^([01]+):([0-9a-f]+)$")
                    if
                        planned
                        and #planned_digest == 64
                        and planned_digest == digest
                        and #planned == #decisions
                    then
                        same = true
                        for index = 1, #decisions do
                            local want, got = planned:sub(index, index), decisions:sub(index, index)
                            if
                                want ~= got
                                and not (
                                    want == "1"
                                    and got == "0"
                                    and reasons[index] == "existing"
                                )
                            then
                                same = false
                                break
                            end
                        end
                    end
                else
                    same = input.plan == actual
                end
            end
            if not same then
                ctx.reject(409, "可导入的卡密已变化，请重新预估")
            end
        end
        return { count = #items, skipped = skipped, plan = actual }
    end
    return items
end

local function edit(ctx, card)
    local input = ctx.input
    local limit, sessions, unbinds, note =
        card.max_devices, card.max_sessions, card.unbinds or 0, card.note or ""
    local days, hours, expires = card.days, card.hours, card.expires
    properties(ctx, card, input)
    -- 未设置视为开启（与 devices 判断一致），未指定的上限就是 1，原样提交不改变卡上配置。
    if ctx.settings.verify_device ~= false and not limit and card.max_devices == 1 then
        card.max_devices = nil
    end
    if not sessions and card.max_sessions == 1 then
        card.max_sessions = nil
    end
    local adjust = input.adjust or "keep"
    if adjust ~= "keep" then
        local amount = number(ctx, input.amount, 1, 876000, "调整小时数")
        local original = hours or (days or 0) * 24
        local duration = original
        if adjust == "set" then
            duration = amount
            if card.activated then
                card.expires = ctx.now + amount * 3600
                -- 重设的到期时间从重设时刻起算，解冻时只补回重设之后的冻结时间。
                if card.frozen then
                    card.frozen = ctx.now
                end
            end
        elseif adjust == "add" or adjust == "subtract" then
            if duration == 0 and not expires then
                ctx.reject(400, "永久卡请先设置时长")
            end
            local delta = adjust == "add" and amount or -amount
            -- 激活后增减的是到期时间，发卡时的时长和单位保持不变。
            if expires then
                card.expires = expires + delta * 3600
            else
                duration = duration + delta
            end
        else
            ctx.reject(400, "时长调整无效")
        end
        if duration ~= original then
            number(ctx, duration, 1, 876000, "有效小时")
            if days and duration % 24 == 0 then
                card.days, card.hours = duration / 24, nil
            else
                card.days, card.hours = nil, duration
            end
        end
    end
    local policy_changed = limit ~= card.max_devices
        or sessions ~= card.max_sessions
        or unbinds ~= (card.unbinds or 0)
    local changed = policy_changed
        or note ~= (card.note or "")
        or days ~= card.days
        or hours ~= card.hours
        or expires ~= card.expires
    -- 保留授权参数变更、缩短和重设的原有规则。续期不能复活过期时残留的会话。
    local invalidate = changed
        and (
            policy_changed
            or adjust == "subtract"
            or adjust == "set"
            or (adjust == "add" and expires and expires <= ctx.now)
        )
    return changed, invalidate
end

return { generate = generate, edit = edit, check_fields = check_fields }
