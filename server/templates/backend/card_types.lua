local sessions = require("backend.sessions")
local devices = require("backend.devices")
local validate = require("backend.validate")

local card_types = {}

local PREFIX = "card_type:"
local SEED_KEY = "card_types_seeded"
local MAX_CARD_TYPES = 100

local DEFAULT_CARD_TYPES = {
    {
        id = "day",
        name = "天卡",
        hours = 24,
        prefix = "DAY-",
        length = 16,
        max_devices = 1,
        unbinds = 1,
        note = "24 小时体验授权",
    },
    {
        id = "week",
        name = "周卡",
        hours = 168,
        prefix = "WK-",
        length = 16,
        max_devices = 1,
        unbinds = 1,
        note = "7 天周期授权",
    },
    {
        id = "month",
        name = "月卡",
        hours = 720,
        prefix = "MON-",
        length = 16,
        max_devices = 1,
        unbinds = 1,
        note = "30 天月度授权",
    },
    {
        id = "permanent",
        name = "永久卡",
        prefix = "VIP-",
        length = 16,
        max_devices = 1,
        unbinds = 1,
        note = "永久有效授权",
    },
}

local function load_all(ctx)
    return validate.load_all(ctx, PREFIX, MAX_CARD_TYPES, 10, function(row)
        local item = row.value
        item.id = item.id or row.key:sub(#PREFIX + 1)
        if item.enabled == nil then
            item.enabled = true
        end
        return item
    end)
end

-- 新软件首次使用时自动预置常用标准卡种；已初始化或已存在任意卡种时不再重复写入。
function card_types.ensure_defaults(ctx)
    if ctx.data.get(SEED_KEY) then
        return
    end
    local existing = ctx.data.page(PREFIX, nil)
    if #existing == 0 then
        for _, spec in ipairs(DEFAULT_CARD_TYPES) do
            ctx.data.set(PREFIX .. spec.id, {
                id = spec.id,
                name = spec.name,
                enabled = true,
                hours = spec.hours,
                prefix = spec.prefix,
                length = spec.length,
                max_devices = spec.max_devices,
                unbinds = spec.unbinds,
                note = spec.note,
                created = ctx.now,
                updated = ctx.now,
            })
        end
    end
    ctx.data.set(SEED_KEY, true)
end

local function require_card_type(ctx, id, invalid_msg)
    validate.id_token(ctx, id, 32, invalid_msg or "缺少有效的卡种 ID")
    local record = ctx.data.get(PREFIX .. id)
    if not record then
        ctx.reject(404, "卡种不存在")
    end
    return record
end

-- 停用卡种时通过 Tarantool 原生二级索引 card_type 精准遍历该卡种下全部卡密，清理活跃会话并唤醒断开，杜绝 400 条漏踢。
local function wake_card_type_sessions(ctx, type_id)
    local cursor
    repeat
        local rows, next_cursor = ctx.data.index_query("card_type", type_id, cursor, true)
        for _, row in ipairs(rows) do
            local card_id = row.doc_key
            if ctx.live.count(card_id .. ".") > 0 then
                sessions.invalidate(ctx, card_id)
            end
        end
        cursor = next_cursor
    until not cursor
end

function card_types.get(ctx, id)
    if type(id) ~= "string" or #id < 1 or #id > 32 or not id:match("^[%w_%-]+$") then
        return nil
    end
    return ctx.data.get(PREFIX .. id)
end

function card_types.map(ctx)
    local by_id = {}
    for _, item in ipairs(load_all(ctx)) do
        by_id[item.id] = item
    end
    return by_id
end

function card_types.list(ctx)
    card_types.ensure_defaults(ctx)
    local items = load_all(ctx)
    table.sort(items, function(a, b)
        if a.enabled ~= b.enabled then
            return a.enabled == true
        end
        local ha = a.hours or math.huge
        local hb = b.hours or math.huge
        if ha ~= hb then
            return ha < hb
        end
        return (a.name or "") < (b.name or "")
    end)
    return { items = items }
end

function card_types.save(ctx)
    card_types.ensure_defaults(ctx)
    local input = ctx.input
    if type(input.name) ~= "string" or input.name:find("%c") then
        ctx.reject(400, "请填写卡种名称")
    end
    local name = validate.trim(input.name)
    local name_len = utf8.len(name)
    if not name_len or name_len < 1 or name_len > 48 then
        ctx.reject(400, "卡种名称需为 1–48 个字符")
    end

    local id, existing = input.id, nil
    if id ~= nil and id ~= "" then
        existing = require_card_type(ctx, id, "卡种 ID 格式无效")
    else
        id = ctx.random():sub(1, 16)
    end

    local all = load_all(ctx)
    if not existing and #all >= MAX_CARD_TYPES then
        ctx.reject(409, "卡种数量已达上限（" .. MAX_CARD_TYPES .. "）")
    end
    for _, item in ipairs(all) do
        if item.id ~= id and item.name == name then
            ctx.reject(409, "卡种名称已存在")
        end
    end

    local enabled = existing and (existing.enabled ~= false) or true
    if input.enabled ~= nil then
        if type(input.enabled) ~= "boolean" then
            ctx.reject(400, "启用状态无效")
        end
        enabled = input.enabled
    end

    local record = {
        id = id,
        name = name,
        enabled = enabled,
        created = existing and existing.created or ctx.now,
        updated = ctx.now,
    }
    if input.hours ~= nil then
        record.hours = validate.integer(ctx, input.hours, 1, 876000, "有效小时")
    end
    local length = 16
    if input.length ~= nil then
        length = validate.integer(ctx, input.length, 8, 64, "卡密长度")
        record.length = length
    end
    if input.prefix ~= nil and input.prefix ~= "" then
        if type(input.prefix) ~= "string" or input.prefix:find("[^%w_%-]") or #input.prefix > length - 6 then
            ctx.reject(400, "前缀限字母、数字、横线或下划线，且至少留出 6 位随机字符")
        end
        record.prefix = input.prefix
    end
    validate.apply_common_props(ctx, record, input, devices.max, {
        skip_empty_note = true,
        allow_entitlements = true,
        metadata = false,
    })

    ctx.data.set(PREFIX .. id, record)
    if existing and existing.enabled ~= false and enabled == false then
        wake_card_type_sessions(ctx, id)
    end
    return { item = record }
end

function card_types.toggle(ctx)
    card_types.ensure_defaults(ctx)
    local id, enabled = ctx.input.id, ctx.input.enabled
    if type(enabled) ~= "boolean" then
        ctx.reject(400, "启用状态无效")
    end
    local record = require_card_type(ctx, id)
    record.enabled = enabled
    record.updated = ctx.now
    ctx.data.set(PREFIX .. id, record)
    if not enabled then
        wake_card_type_sessions(ctx, id)
    end
    return { item = record }
end

function card_types.delete(ctx)
    card_types.ensure_defaults(ctx)
    local id = ctx.input.id
    require_card_type(ctx, id)
    ctx.data.delete(PREFIX .. id)
    return { deleted = true, id = id }
end

return card_types
