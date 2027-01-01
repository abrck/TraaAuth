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
local live_handles = {}
local live_ctx_by_fiber = {}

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
    records, live, indexes = schema.ensure_spaces({
        {
            name = "application_data",
            temporary = false,
            format = data_format,
            indexes = { { name = "primary", parts = { { 1, "string" }, { 2, "string" } } } },
        },
        {
            name = "application_live",
            temporary = true,
            format = live_format,
            indexes = {
                { name = "primary", parts = { { 1, "string" }, { 2, "string" } } },
                { name = "deadline", unique = false, parts = { { 4, "number" } } },
            },
        },
        {
            name = "application_index",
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
        },
    })

    record_handles = {}
    live_handles = {}
    fiber.new(expire):name("app.expire")
end

local function is_finite(n)
    return n == n and n ~= math.huge and n ~= -math.huge
end

local function check_utf8_key(key, label)
    assert(
        type(key) == "string" and #key > 0 and #key <= 256 and utf8.len(key),
        label .. "需要 1–256 字节的 UTF-8 文本"
    )
end

local function check_key(key)
    check_utf8_key(key, "数据键")
end

local function check_index_key(key)
    check_utf8_key(key, "索引键")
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

local function check_live_value(value, depth)
    local kind = type(value)
    if kind == "number" then
        assert(is_finite(value), "单条数据必须是有限的 UTF-8 JSON")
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
            assert(is_finite(k), "单条数据必须是有限的 UTF-8 JSON")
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
local function notify_write()
    if active_write_hook then
        active_write_hook()
    end
end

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
        local values = schema.map()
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
        notify_write()
        bump_version(id)
        records:replace({ id, key, raw })
    end

    function api.delete(key)
        check_key(key)
        notify_write()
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
        notify_write()
        indexes:replace({ id, index_name, index_key, doc_key })
    end

    function api.index_delete(index_name, index_key, doc_key)
        check_index_name(index_name)
        check_index_key(index_key)
        check_key(doc_key)
        notify_write()
        indexes:delete({ id, index_name, index_key, doc_key })
    end

    function api.index_clear_doc(doc_key)
        check_key(doc_key)
        notify_write()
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
        local items = schema.seq()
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
        local items = schema.seq()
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

local function append_reject(ctx, item)
    if not ctx.record_reject then
        return
    end
    local log_list = ctx.reject_log
    if not log_list then
        log_list = {}
        ctx.reject_log = log_list
    end
    if #log_list < 4 then
        log_list[#log_list + 1] = item
    end
end

local function build_live_handle(id)
    local api = {}

    local function current_ctx()
        return live_ctx_by_fiber[fiber.id()]
    end

    function api.get(key)
        check_key(key)
        local row = live:get({ id, key })
        if not row or row[4] <= current_ctx().now then
            return nil
        end
        return row[3]
    end

    function api.get_many(keys)
        assert(type(keys) == "table" and #keys <= 20, "每批至多读取 20 个键")
        local now = current_ctx().now
        local values = schema.map()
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
        local ctx = current_ctx()
        local tuple = box.tuple.new({ id, key, value, ctx.now + ttl })
        assert(tuple:bsize() <= 65536 + 512, "单条数据不能超过 64 KiB")
        notify_write()
        live:replace(tuple)
        if on_reject == true then
            append_reject(ctx, { op = "set", key = key, value = value, ttl = ttl })
        end
    end

    function api.delete(key, on_reject)
        check_key(key)
        notify_write()
        live:delete({ id, key })
        if on_reject == true then
            append_reject(current_ctx(), { op = "delete", key = key })
        end
    end

    function api.count(prefix)
        check_key(prefix)
        local now = current_ctx().now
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
        local now = current_ctx().now
        local counts = schema.map()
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
        notify_write()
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
        local now = current_ctx().now
        local start = after and after .. "\0" or prefix
        local items = schema.seq()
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

local function ensure_record_handle(id)
    local rec = record_handles[id]
    if not rec then
        rec = build_records_handle(id)
        record_handles[id] = rec
    end
    return rec
end

-- 热路径零闭包复用：每款软件缓存一份 live 句柄，按当前纤程绑定 now 与按需创建的 reject_log。
function kv.acquire(id, now, record_reject)
    local rec = ensure_record_handle(id)
    local live_api = live_handles[id]
    if not live_api then
        live_api = build_live_handle(id)
        live_handles[id] = live_api
    end
    local fid = fiber.id()
    local prev = live_ctx_by_fiber[fid]
    live_ctx_by_fiber[fid] = {
        now = now,
        record_reject = record_reject == true,
        reject_log = nil,
    }
    return rec, live_api, prev
end

function kv.release(prev)
    local fid = fiber.id()
    local cur = live_ctx_by_fiber[fid]
    live_ctx_by_fiber[fid] = prev
    return cur and cur.reject_log or nil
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
local function clear_space_batched(space, id, key_fn)
    if not space then
        return
    end
    while true do
        local keys = {}
        for _, row in space:pairs({ id }) do
            keys[#keys + 1] = key_fn(id, row)
            if #keys >= clear_batch then
                break
            end
        end
        if #keys == 0 then
            return
        end
        box.atomic(function()
            for i = 1, #keys do
                space:delete(keys[i])
            end
        end)
        fiber.sleep(0)
    end
end

local function index_row_key(id, row)
    return { id, row.index_name, row.index_key, row.doc_key }
end

local function record_row_key(id, row)
    return { id, row.key }
end

function kv.clear_indexes(id)
    clear_space_batched(indexes, id, index_row_key)
end

function kv.clear_records(id)
    data_versions[id] = nil
    record_handles[id] = nil
    live_handles[id] = nil
    clear_space_batched(records, id, record_row_key)
    kv.clear_indexes(id)
end

kv.encode_strict = encode_strict
kv.strict_json = strict_json

return kv
