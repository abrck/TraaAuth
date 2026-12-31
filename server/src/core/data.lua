local json = require("json")
local clock = require("clock")
local fiber = require("fiber")
local utf8 = require("utf8")
local data = {}
local records, live, indexes
local data_versions = {}

local index_format = {
    { name = "app_id", type = "string" },
    { name = "index_name", type = "string" },
    { name = "index_key", type = "string" },
    { name = "doc_key", type = "string" },
}

local function space_format(temporary)
    local format = {
        { name = "app_id", type = "string" },
        { name = "key", type = "string" },
        { name = "value", type = "string" },
    }
    if temporary then
        table.insert(format, { name = "deadline", type = "number" })
    end
    return format
end

-- 旧库或异构备份里的数据空间直接复用会在运行期报错；启动时按同版格式校验并明确拒绝。
local function check_space(name, temporary)
    local space = box.space[name]
    if not space then
        return
    end
    local unsupported = "不支持此 " .. name .. " 格式，请使用原版本打开备份"
    assert(space.engine == "memtx" and space.temporary == temporary, unsupported)
    local format = space_format(temporary)
    local saved = space:format()
    assert(#saved == #format, unsupported)
    for i, field in ipairs(format) do
        assert(saved[i].name == field.name and saved[i].type == field.type, unsupported)
    end
    local primary = space.index.primary
    assert(
        primary
            and #primary.parts == 2
            and primary.parts[1].fieldno == 1
            and primary.parts[1].type == "string"
            and primary.parts[2].fieldno == 2
            and primary.parts[2].type == "string",
        unsupported
    )
    if temporary then
        local deadline = space.index.deadline
        assert(
            deadline
                and #deadline.parts == 1
                and deadline.parts[1].fieldno == 4
                and deadline.parts[1].type == "number"
                and deadline.unique == false,
            unsupported
        )
    end
end

local function check_index_space()
    local space = box.space.application_index
    if not space then
        return
    end
    local unsupported = "不支持此 application_index 格式，请使用原版本打开备份"
    assert(space.engine == "memtx" and space.temporary == false, unsupported)
    local saved = space:format()
    assert(#saved == #index_format, unsupported)
    for i, field in ipairs(index_format) do
        assert(saved[i].name == field.name and saved[i].type == field.type, unsupported)
    end
    local primary = space.index.primary
    assert(
        primary
            and #primary.parts == 4
            and primary.parts[1].fieldno == 1
            and primary.parts[1].type == "string"
            and primary.parts[2].fieldno == 2
            and primary.parts[2].type == "string"
            and primary.parts[3].fieldno == 3
            and primary.parts[3].type == "string"
            and primary.parts[4].fieldno == 4
            and primary.parts[4].type == "string",
        unsupported
    )
    local by_doc = space.index.by_doc
    assert(
        by_doc
            and #by_doc.parts == 4
            and by_doc.parts[1].fieldno == 1
            and by_doc.parts[1].type == "string"
            and by_doc.parts[2].fieldno == 4
            and by_doc.parts[2].type == "string"
            and by_doc.parts[3].fieldno == 2
            and by_doc.parts[3].type == "string"
            and by_doc.parts[4].fieldno == 3
            and by_doc.parts[4].type == "string",
        unsupported
    )
end

local function create_space(name, temporary)
    local space = box.schema.space.create(name, {
        engine = "memtx",
        temporary = temporary,
        format = space_format(temporary),
        if_not_exists = true,
    })
    space:create_index("primary", { parts = { "app_id", "key" }, if_not_exists = true })
    return space
end

local function create_index_space()
    local space = box.schema.space.create("application_index", {
        engine = "memtx",
        temporary = false,
        format = index_format,
        if_not_exists = true,
    })
    space:create_index(
        "primary",
        { parts = { "app_id", "index_name", "index_key", "doc_key" }, if_not_exists = true }
    )
    space:create_index(
        "by_doc",
        { parts = { "app_id", "doc_key", "index_name", "index_key" }, if_not_exists = true }
    )
    return space
end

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
        -- 积压时每批让出一次执行权，追平后再按秒检查。
        fiber.sleep(pause)
    end
end

function data.initialize()
    check_space("application_data", false)
    check_space("application_live", true)
    check_index_space()
    records = create_space("application_data", false)
    live = create_space("application_live", true)
    live:create_index("deadline", { parts = { "deadline" }, unique = false, if_not_exists = true })
    indexes = create_index_space()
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

-- JSON 编码器会把 NaN/Inf 写成 nan/inf 字面量；跳过字符串后检查数字 token。
local function finite_json(text)
    -- 快速路径：任何非有限字面量都含 nan 或 inf；普通数据只做两次 C 级子串检查。
    if not text:find("inf", 1, true) and not text:find("nan", 1, true) then
        return true
    end
    local i, length = 1, #text
    while i <= length do
        local c = text:sub(i, i)
        if c == '"' then
            i = i + 1
            while i <= length do
                local inside = text:sub(i, i)
                if inside == "\\" then
                    i = i + 2
                elseif inside == '"' then
                    i = i + 1
                    break
                else
                    i = i + 1
                end
            end
        elseif c == "n" or c == "i" or c == "-" then
            local token = text:match("^%-?[%a]+", i)
            if token == "nan" or token == "inf" or token == "-inf" then
                return false
            end
            i = i + 1
        else
            i = i + 1
        end
    end
    return true
end

-- 主键按字节排序。用最大字节补齐到键长上限，包含前缀本身和所有后缀。
local function last_key(prefix)
    return prefix .. string.rep("\255", 256 - #prefix)
end

local function bump_version(id)
    data_versions[id] = (data_versions[id] or 0) + 1
end

-- 软件 ID 由宿主绑定，脚本只能操作自己的键。直接走 Tarantool Memtx 原生 B-Tree 索引，避免 SQL 往返开销。
local function scoped(space, id, now)
    local api = {}
    local is_live = space == live

    function api.get(key)
        check_key(key)
        local row = space:get({ id, key })
        if not row then
            return nil
        end
        if is_live and row[4] <= now then
            return nil
        end
        return json.decode(row[3])
    end

    function api.get_many(keys)
        assert(type(keys) == "table" and #keys <= 20, "每批至多读取 20 个键")
        local values = setmetatable({}, { __serialize = "map" })
        if #keys == 0 then
            return values
        end
        for i = 1, #keys do
            local key = keys[i]
            check_key(key)
            if values[key] == nil then
                local row = space:get({ id, key })
                if row and (not is_live or row[4] > now) then
                    values[key] = json.decode(row[3])
                end
            end
        end
        return values
    end

    function api.set(key, value, ttl)
        check_key(key)
        assert(value ~= nil, "删除数据请使用 delete")
        local raw = json.encode(value)
        assert(#raw <= 65536, "单条数据不能超过 64 KiB")
        assert(utf8.len(raw) and finite_json(raw), "单条数据必须是有限的 UTF-8 JSON")
        local row = { id, key, raw }
        if is_live then
            assert(type(ttl) == "number" and ttl > 0 and ttl < math.huge, "请指定有效秒数")
            row[4] = now + ttl
        else
            bump_version(id)
        end
        space:replace(row)
    end

    function api.delete(key)
        check_key(key)
        if not is_live then
            bump_version(id)
        end
        space:delete({ id, key })
    end

    if not is_live then
        function api.version()
            return data_versions[id] or 0
        end

        function api.index_put(index_name, index_key, doc_key)
            check_index_name(index_name)
            check_index_key(index_key)
            check_key(doc_key)
            indexes:replace({ id, index_name, index_key, doc_key })
        end

        function api.index_delete(index_name, index_key, doc_key)
            check_index_name(index_name)
            check_index_key(index_key)
            check_key(doc_key)
            indexes:delete({ id, index_name, index_key, doc_key })
        end

        function api.index_clear_doc(doc_key)
            check_key(doc_key)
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
                    assert(after.index_key:sub(1, #prefix) == prefix, "分页位置无效")
                end
                search_key = { id, index_name, after.index_key, after.doc_key }
                iterator = "GT"
            elseif type(after) == "string" then
                check_index_key(after)
                assert(not is_exact, "精确查询分页需要完整游标")
                if prefix ~= "" then
                    assert(after:sub(1, #prefix) == prefix, "分页位置无效")
                end
                search_key = { id, index_name, after, last_key("") }
                iterator = "GT"
            else
                error("分页位置无效", 0)
            end
            local tuples =
                indexes.index.primary:select(search_key, { iterator = iterator, limit = 21 })
            local items = setmetatable({}, { __serialize = "seq" })
            local prefix_len = #prefix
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
                elseif prefix_len > 0 and key:sub(1, prefix_len) ~= prefix then
                    break
                end
                if #items == 20 then
                    return items, { index_key = items[20].index_key, doc_key = items[20].doc_key }
                end
                items[#items + 1] = { index_key = key, doc_key = row[4] }
            end
            return items
        end
    end

    if is_live then
        function api.count(prefix)
            check_key(prefix)
            local prefix_len = #prefix
            local total = 0
            for _, row in live:pairs({ id, prefix }, { iterator = "GE" }) do
                if row[1] ~= id or row[2]:sub(1, prefix_len) ~= prefix then
                    break
                end
                if row[4] > now then
                    total = total + 1
                end
            end
            return total
        end

        -- 按同一软件内的等长前缀分组，只统计未到期的记录。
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
            local prefix_len = #prefix
            local keys = {}
            for _, row in live:pairs({ id, prefix }, { iterator = "GE" }) do
                if row[1] ~= id or row[2]:sub(1, prefix_len) ~= prefix then
                    break
                end
                keys[#keys + 1] = row[2]
            end
            for i = 1, #keys do
                live:delete({ id, keys[i] })
            end
        end
    end

    function api.page(prefix, after)
        check_key(prefix)
        local prefix_len = #prefix
        if after then
            check_key(after)
            assert(after:sub(1, prefix_len) == prefix, "分页位置无效")
        end
        -- 追加零字节得到严格大于游标的第一个键，保留以游标开头的记录。
        local start = after and after .. "\0" or prefix
        local items = setmetatable({}, { __serialize = "seq" })
        if not is_live then
            local tuples = records:select({ id, start }, { iterator = "GE", limit = 21 })
            for i = 1, #tuples do
                local row = tuples[i]
                local k = row[2]
                if row[1] ~= id or k:sub(1, prefix_len) ~= prefix then
                    break
                end
                if #items == 20 then
                    return items, items[20].key
                end
                items[#items + 1] = { key = k, value = json.decode(row[3]) }
            end
            return items
        end
        for _, row in live:pairs({ id, start }, { iterator = "GE" }) do
            local k = row[2]
            if row[1] ~= id or k:sub(1, prefix_len) ~= prefix then
                break
            end
            if row[4] > now then
                if #items == 20 then
                    return items, items[20].key
                end
                items[#items + 1] = { key = k, value = json.decode(row[3]) }
            end
        end
        return items
    end
    return api
end

function data.open(id, now)
    return scoped(records, id, now), scoped(live, id, now)
end

-- 临时记录（会话、队列等）在内存空间里，没有 WAL 写入，一次事务清完即可。
function data.clear(id)
    for _, row in live:pairs({ id }) do
        live:delete({ id, row.key })
    end
end

-- 持久记录按批删除：每批独立事务并在批间让出执行权，避免数万行在单个事务里
-- 因 WAL 写入长时间阻塞事务线程。调用前软件行已删除，清理期间该软件不可访问；
-- 中途崩溃只会留下按已删除软件 ID 存放、无法到达的孤儿记录。
local clear_batch = 1000
function data.clear_indexes(id)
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

function data.clear_records(id)
    data_versions[id] = nil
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
    data.clear_indexes(id)
end

data.finite_json = finite_json

return data
