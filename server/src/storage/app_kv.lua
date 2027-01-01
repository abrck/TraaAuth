-- 每款软件隔离的数据存储：持久 KV（application_data）、原生 Memtx 临时态（application_live）与二级索引（application_index）。
local json = require("json")
local clock = require("clock")
local fiber = require("fiber")
local utf8 = require("utf8")
local schema = require("infra.schema")

local kv = {}
local records, live, indexes
local data_versions = {}
local record_handles = {}

local strict_json = json.new()
strict_json.cfg({ encode_invalid_numbers = false })

local MAX_KEY_PAD = string.rep("\255", 256)
local startswith = rawget(string, "startswith")

local data_format = {
    { name = "app_id", type = "string" },
    { name = "key", type = "string" },
    { name = "value", type = "string" },
}

local live_format = {
    { name = "app_id", type = "string" },
    { name = "key", type = "string" },
    { name = "value", type = "any" },
    { name = "deadline", type = "number" },
}

local index_format = {
    { name = "app_id", type = "string" },
    { name = "index_name", type = "string" },
    { name = "index_key", type = "string" },
    { name = "doc_key", type = "string" },
}

local function expire()
    while true do
        local now = clock.time()
        local pause = 0
        for _ = 1, 256 do
            local row = live.index.deadline:min()
            if not row or row.deadline > now then
                pause = 1
                break
            end
            live:delete({ row.app_id, row.key })
        end
        fiber.sleep(pause)
    end
end

function kv.initialize()
    schema.assert_space("application_data", {
        temporary = false,
        format = data_format,
        indexes = { { name = "primary", parts = { { 1, "string" }, { 2, "string" } } } },
    })
    schema.assert_space("application_live", {
        temporary = true,
        format = live_format,
        indexes = {
            { name = "primary", parts = { { 1, "string" }, { 2, "string" } } },
            { name = "deadline", unique = false, parts = { { 4, "number" } } },
        },
    })
    schema.assert_space("application_index", {
        temporary = false,
        format = index_format,
        indexes = {
            {
                name = "primary",
                parts = {
                    { 1, "string" },
                    { 2, "string" },
                    { 3, "string" },
                    { 4, "string" },
                },
            },
            {
                name = "by_doc",
                parts = {
                    { 1, "string" },
                    { 4, "string" },
                    { 2, "string" },
                    { 3, "string" },
                },
            },
        },
    })

    records = box.schema.space.create("application_data", {
        engine = "memtx",
        temporary = false,
        format = data_format,
        if_not_exists = true,
    })
    records:create_index("primary", { parts = { "app_id", "key" }, if_not_exists = true })

    live = box.schema.space.create("application_live", {
        engine = "memtx",
        temporary = true,
        format = live_format,
        if_not_exists = true,
    })
    live:create_index("primary", { parts = { "app_id", "key" }, if_not_exists = true })
    live:create_index("deadline", { parts = { "deadline" }, unique = false, if_not_exists = true })

    indexes = box.schema.space.create("application_index", {
        engine = "memtx",
        temporary = false,
        format = index_format,
        if_not_exists = true,
    })
    indexes:create_index(
        "primary",
        { parts = { "app_id", "index_name", "index_key", "doc_key" }, if_not_exists = true }
    )
    indexes:create_index(
        "by_doc",
        { parts = { "app_id", "doc_key", "index_name", "index_key" }, if_not_exists = true }
    )

    record_handles = {}
    fiber.new(expire):name("app.expire")
end

local function check_key(key)
    assert(
        type(key) == "string" and #key > 0 and #key <= 256 and utf8.len(key),
        "数据键需要 1–256 字节的 UTF-8 文本"
    )
end

local function check_index_name(name)
    assert(
        type(name) == "string"
            and #name > 0
            and #name <= 64
            and name:match("^[A-Za-z0-9._%-]+$") ~= nil,
        "索引名需要 1–64 字节的字母、数字、点、下划线或连字符"
    )
end

local function check_index_key(key)
    assert(
        type(key) == "string" and #key > 0 and #key <= 256 and utf8.len(key),
        "索引键需要 1–256 字节的 UTF-8 文本"
    )
end

local function check_live_value(value, depth)
    local kind = type(value)
    if kind == "number" then
        assert(
            value == value and value ~= math.huge and value ~= -math.huge,
            "单条数据必须是有限的 UTF-8 JSON"
        )
        return
    end
    if kind == "string" then
        assert(#value <= 65536 and utf8.len(value), "单条数据必须是有限的 UTF-8 JSON")
        return
    end
    if kind == "boolean" or kind == "nil" then
        return
    end
    assert(kind == "table" and depth < 32, "单条数据必须是有限的 UTF-8 JSON")
    for k, v in pairs(value) do
        local kt = type(k)
        assert(kt == "string" or kt == "number", "单条数据必须是有限的 UTF-8 JSON")
        if kt == "string" then
            assert(utf8.len(k), "单条数据必须是有限的 UTF-8 JSON")
        else
            assert(
                k == k and k ~= math.huge and k ~= -math.huge,
                "单条数据必须是有限的 UTF-8 JSON"
            )
        end
        check_live_value(v, depth + 1)
    end
end

local function encode_strict(value)
    local ok, raw = pcall(strict_json.encode, value)
    if not ok then
        return nil, raw
    end
    return raw
end

local function last_key(prefix)
    local pad = 256 - #prefix
    if pad <= 0 then
        return prefix
    end
    return prefix .. MAX_KEY_PAD:sub(1, pad)
end

local function bump_version(id)
    data_versions[id] = (data_versions[id] or 0) + 1
end

local active_write_hook = nil

local function build_records_handle(id)
    local api = {}

    function api.get(key)
        check_key(key)
        local row = records:get({ id, key })
        if not row then
            return nil
        end
        return json.decode(row[3])
    end

    function api.get_many(keys)
        assert(type(keys) == "table" and #keys <= 20, "每批至多读取 20 个键")
        local values = setmetatable({}, { __serialize = "map" })
        for i = 1, #keys do
            local key = keys[i]
            check_key(key)
            if values[key] == nil then
                local row = records:get({ id, key })
                if row then
                    values[key] = json.decode(row[3])
                end
            end
        end
        return values
    end

    function api.set(key, value)
        check_key(key)
        assert(value ~= nil, "删除数据请使用 delete")
        local raw = assert(encode_strict(value), "单条数据必须是有限的 UTF-8 JSON")
        assert(#raw <= 65536, "单条数据不能超过 64 KiB")
        assert(utf8.len(raw), "单条数据必须是有限的 UTF-8 JSON")
        if active_write_hook then
            active_write_hook()
        end
        bump_version(id)
        records:replace({ id, key, raw })
    end

    function api.delete(key)
        check_key(key)
        if active_write_hook then
            active_write_hook()
        end
        bump_version(id)
        records:delete({ id, key })
    end

    function api.version()
        return data_versions[id] or 0
    end

    function api.index_put(index_name, index_key, doc_key)
        check_index_name(index_name)
        check_index_key(index_key)
        check_key(doc_key)
        if active_write_hook then
            active_write_hook()
        end
        indexes:replace({ id, index_name, index_key, doc_key })
    end

    function api.index_delete(index_name, index_key, doc_key)
        check_index_name(index_name)
        check_index_key(index_key)
        check_key(doc_key)
        if active_write_hook then
            active_write_hook()
        end
        indexes:delete({ id, index_name, index_key, doc_key })
    end

    function api.index_clear_doc(doc_key)
        check_key(doc_key)
        if active_write_hook then
            active_write_hook()
        end
        local to_delete = {}
        for _, row in indexes.index.by_doc:pairs({ id, doc_key }) do
            to_delete[#to_delete + 1] = { id, row[2], row[3], doc_key }
        end
        for i = 1, #to_delete do
            indexes:delete(to_delete[i])
        end
    end

    function api.index_count(index_name, index_key)
        check_index_name(index_name)
        if index_key ~= nil and index_key ~= "" then
            check_index_key(index_key)
            return indexes.index.primary:count({ id, index_name, index_key })
        end
        return indexes.index.primary:count({ id, index_name })
    end

    function api.index_query(index_name, prefix, after, exact)
        check_index_name(index_name)
        local is_exact = exact == true
        if prefix == nil then
            prefix = ""
        end
        if prefix ~= "" then
            check_index_key(prefix)
        elseif is_exact then
            error("精确索引查询需要非空索引键", 0)
        end
        local search_key, iterator
        if after == nil then
            search_key = prefix ~= "" and { id, index_name, prefix } or { id, index_name }
            iterator = "GE"
        elseif type(after) == "table" then
            check_index_key(after.index_key)
            check_key(after.doc_key)
            if is_exact then
                assert(after.index_key == prefix, "分页位置无效")
            elseif prefix ~= "" then
                assert(startswith(after.index_key, prefix), "分页位置无效")
            end
            search_key = { id, index_name, after.index_key, after.doc_key }
            iterator = "GT"
        elseif type(after) == "string" then
            check_index_key(after)
            assert(not is_exact, "精确查询分页需要完整游标")
            if prefix ~= "" then
                assert(startswith(after, prefix), "分页位置无效")
            end
            search_key = { id, index_name, after, MAX_KEY_PAD }
            iterator = "GT"
        else
            error("分页位置无效", 0)
        end
        local tuples =
            indexes.index.primary:select(search_key, { iterator = iterator, limit = 21 })
        local items = setmetatable({}, { __serialize = "seq" })
        local check_prefix = not is_exact and prefix ~= ""
        for i = 1, #tuples do
            local row = tuples[i]
            if row[1] ~= id or row[2] ~= index_name then
                break
            end
            local key = row[3]
            if is_exact then
                if key ~= prefix then
                    break
                end
            elseif check_prefix and not startswith(key, prefix) then
                break
            end
            if #items == 20 then
                return items, { index_key = items[20].index_key, doc_key = items[20].doc_key }
            end
            items[#items + 1] = { index_key = key, doc_key = row[4] }
        end
        return items
    end

    function api.page(prefix, after)
        check_key(prefix)
        if after then
            check_key(after)
            assert(startswith(after, prefix), "分页位置无效")
        end
        local start = after and after .. "\0" or prefix
        local items = setmetatable({}, { __serialize = "seq" })
        local tuples = records:select({ id, start }, { iterator = "GE", limit = 21 })
        for i = 1, #tuples do
            local row = tuples[i]
            local k = row[2]
            if row[1] ~= id or not startswith(k, prefix) then
                break
            end
            if #items == 20 then
                return items, items[20].key
            end
            items[#items + 1] = { key = k, value = json.decode(row[3]) }
        end
        return items
    end

    return api
end

local function open_live(id, now, on_reject_log)
    local api = {}

    function api.get(key)
        check_key(key)
        local row = live:get({ id, key })
        if not row or row[4] <= now then
            return nil
        end
        return row[3]
    end

    function api.get_many(keys)
        assert(type(keys) == "table" and #keys <= 20, "每批至多读取 20 个键")
        local values = setmetatable({}, { __serialize = "map" })
        for i = 1, #keys do
            local key = keys[i]
            check_key(key)
            if values[key] == nil then
                local row = live:get({ id, key })
                if row and row[4] > now then
                    values[key] = row[3]
                end
            end
        end
        return values
    end

    function api.set(key, value, ttl, on_reject)
        check_key(key)
        assert(value ~= nil, "删除数据请使用 delete")
        assert(type(ttl) == "number" and ttl > 0 and ttl < math.huge, "请指定有效秒数")
        check_live_value(value, 0)
        local tuple = box.tuple.new({ id, key, value, now + ttl })
        assert(tuple:bsize() <= 65536 + 512, "单条数据不能超过 64 KiB")
        if active_write_hook then
            active_write_hook()
        end
        live:replace(tuple)
        if on_reject == true and on_reject_log and #on_reject_log < 4 then
            on_reject_log[#on_reject_log + 1] =
                { op = "set", key = key, value = value, ttl = ttl }
        end
    end

    function api.delete(key, on_reject)
        check_key(key)
        if active_write_hook then
            active_write_hook()
        end
        live:delete({ id, key })
        if on_reject == true and on_reject_log and #on_reject_log < 4 then
            on_reject_log[#on_reject_log + 1] = { op = "delete", key = key }
        end
    end

    function api.count(prefix)
        check_key(prefix)
        local total = 0
        for _, row in live:pairs({ id, prefix }, { iterator = "GE" }) do
            if row[1] ~= id or not startswith(row[2], prefix) then
                break
            end
            if row[4] > now then
                total = total + 1
            end
        end
        return total
    end

    function api.counts(first, last)
        check_key(first)
        check_key(last)
        local width = utf8.len(first)
        assert(width and width == utf8.len(last) and first <= last, "分组范围无效")
        local ascii = #first == width and #last == width
        local upper = last_key(last)
        local counts = setmetatable({}, { __serialize = "map" })
        for _, row in live:pairs({ id, first }, { iterator = "GE" }) do
            if row[1] ~= id then
                break
            end
            local k = row[2]
            if k > upper then
                break
            end
            if row[4] > now then
                local group = ascii and k:sub(1, width) or utf8.sub(k, 1, width)
                counts[group] = (counts[group] or 0) + 1
            end
        end
        return counts
    end

    function api.delete_prefix(prefix)
        check_key(prefix)
        if active_write_hook then
            active_write_hook()
        end
        local keys = {}
        for _, row in live:pairs({ id, prefix }, { iterator = "GE" }) do
            if row[1] ~= id or not startswith(row[2], prefix) then
                break
            end
            keys[#keys + 1] = row[2]
        end
        for i = 1, #keys do
            live:delete({ id, keys[i] })
        end
    end

    function api.page(prefix, after)
        check_key(prefix)
        if after then
            check_key(after)
            assert(startswith(after, prefix), "分页位置无效")
        end
        local start = after and after .. "\0" or prefix
        local items = setmetatable({}, { __serialize = "seq" })
        for _, row in live:pairs({ id, start }, { iterator = "GE" }) do
            local k = row[2]
            if row[1] ~= id or not startswith(k, prefix) then
                break
            end
            if row[4] > now then
                if #items == 20 then
                    return items, items[20].key
                end
                items[#items + 1] = { key = k, value = row[3] }
            end
        end
        return items
    end

    return api
end

function kv.open(id, now, on_reject_log)
    local rec = record_handles[id]
    if not rec then
        rec = build_records_handle(id)
        record_handles[id] = rec
    end
    return rec, open_live(id, now, on_reject_log)
end

function kv.set_write_hook(fn)
    local prev = active_write_hook
    active_write_hook = fn
    return prev
end

function kv.clear(id)
    for _, row in live:pairs({ id }) do
        live:delete({ id, row.key })
    end
end

local clear_batch = 1000
function kv.clear_indexes(id)
    if not indexes then
        return
    end
    while true do
        local keys = {}
        for _, row in indexes:pairs({ id }) do
            keys[#keys + 1] = { id, row.index_name, row.index_key, row.doc_key }
            if #keys >= clear_batch then
                break
            end
        end
        if #keys == 0 then
            return
        end
        box.atomic(function()
            for _, key in ipairs(keys) do
                indexes:delete(key)
            end
        end)
        fiber.sleep(0)
    end
end

function kv.clear_records(id)
    data_versions[id] = nil
    record_handles[id] = nil
    while true do
        local keys = {}
        for _, row in records:pairs({ id }) do
            keys[#keys + 1] = { id, row.key }
            if #keys >= clear_batch then
                break
            end
        end
        if #keys == 0 then
            break
        end
        box.atomic(function()
            for _, key in ipairs(keys) do
                records:delete(key)
            end
        end)
        fiber.sleep(0)
    end
    kv.clear_indexes(id)
end

kv.encode_strict = encode_strict
kv.strict_json = strict_json

return kv
