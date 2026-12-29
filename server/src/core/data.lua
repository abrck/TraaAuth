local json = require("json")
local msgpack = require("msgpack")
local clock = require("clock")
local fiber = require("fiber")
local utf8 = require("utf8")
local data = {}
local records, live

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
    records = create_space("application_data", false)
    live = create_space("application_live", true)
    live:create_index("deadline", { parts = { "deadline" }, unique = false, if_not_exists = true })
    fiber.new(expire):name("app.expire")
end

local function check_key(key)
    assert(
        type(key) == "string" and #key > 0 and #key <= 256 and utf8.len(key),
        "数据键需要 1–256 字节的 UTF-8 文本"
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

-- 按前缀使用主键范围查询，避免在业务指令计数钩子内逐个展开 Tarantool 元组。
local function query(sql)
    return function(params)
        -- 编译计划由 Tarantool 共享，执行句柄只属于当前数据库会话。
        local cache = box.session.storage
        local statement = cache[sql]
        if not statement then
            statement = assert(box.prepare(sql))
            cache[sql] = statement
        end
        local result, reason = statement:execute(params)
        if not result then
            error(reason)
        end
        -- 在指令计数钩子内逐字段访问 cdata 会反复进入 FFI，整批转成 Lua 行。
        if result.rows and #result.rows > 0 then
            return (msgpack.decode(msgpack.encode(result.rows)))
        end
        return result.rows
    end
end

local get_record = query('SELECT "value" FROM "application_data" WHERE "app_id" = ? AND "key" = ?')
local get_live = query(
    'SELECT "value" FROM "application_live" WHERE "app_id" = ? AND "key" = ? AND "deadline" > ?'
)
local batch_records =
    'SELECT "key", "value" FROM "application_data" WHERE "app_id" = ? AND "key" IN ('
local batch_live =
    'SELECT "key", "value" FROM "application_live" WHERE "app_id" = ? AND "deadline" > ? AND "key" IN ('
local range = ' WHERE "app_id" = ? AND "key" BETWEEN ? AND ?'
local page_record =
    query('SELECT "key", "value" FROM "application_data"' .. range .. ' ORDER BY "key" LIMIT 21')
local page_live = query(
    'SELECT "key", "value" FROM "application_live"'
        .. range
        .. ' AND "deadline" > ? ORDER BY "key" LIMIT 21'
)
local count_live =
    query('SELECT COUNT(*) FROM "application_live"' .. range .. ' AND "deadline" > ?')
local grouped_live = query(
    'SELECT SUBSTR("key", 1, :width), COUNT(*) FROM "application_live"'
        .. range
        .. ' AND "deadline" > ? GROUP BY 1'
)
local delete_live = query('DELETE FROM "application_live"' .. range)

-- 主键按字节排序。用最大字节补齐到键长上限，包含前缀本身和所有后缀。
local function last_key(prefix)
    return prefix .. string.rep("\255", 256 - #prefix)
end

-- 软件 ID 由宿主绑定，脚本只能操作自己的键。
local function scoped(space, id, now)
    local api = {}

    function api.get(key)
        check_key(key)
        local rows
        if space == live then
            rows = get_live({ id, key, now })
        else
            rows = get_record({ id, key })
        end
        if rows[1] then
            return json.decode(rows[1][1])
        end
    end

    function api.get_many(keys)
        assert(type(keys) == "table" and #keys <= 20, "每批至多读取 20 个键")
        local values = setmetatable({}, { __serialize = "map" })
        if #keys == 0 then
            return values
        end
        local sql, params = batch_records, { id }
        if space == live then
            sql, params = batch_live, { id, now }
        end
        for i = 1, #keys do
            check_key(keys[i])
            params[#params + 1] = keys[i]
        end
        -- 只有占位符数量随批次变化，软件 ID、截止时间和所有键均绑定为参数。
        local select_many = query(sql .. string.rep("?,", #keys - 1) .. "?)")
        for _, row in ipairs(select_many(params)) do
            values[row[1]] = json.decode(row[2])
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
        if space == live then
            assert(type(ttl) == "number" and ttl > 0 and ttl < math.huge, "请指定有效秒数")
            row[4] = now + ttl
        end
        space:replace(row)
    end

    function api.delete(key)
        check_key(key)
        space:delete({ id, key })
    end

    if space == live then
        function api.count(prefix)
            check_key(prefix)
            return count_live({ id, prefix, last_key(prefix), now })[1][1]
        end

        -- 按同一软件内的等长前缀分组，只统计未到期的记录。
        function api.counts(first, last)
            check_key(first)
            check_key(last)
            local width = utf8.len(first)
            assert(width and width == utf8.len(last) and first <= last, "分组范围无效")
            local counts = setmetatable({}, { __serialize = "map" })
            for _, row in
                ipairs(grouped_live({ id, first, last_key(last), now, { [":width"] = width } }))
            do
                counts[row[1]] = row[2]
            end
            return counts
        end

        function api.delete_prefix(prefix)
            check_key(prefix)
            delete_live({ id, prefix, last_key(prefix) })
        end
    end

    function api.page(prefix, after)
        check_key(prefix)
        if after then
            check_key(after)
            assert(after:sub(1, #prefix) == prefix, "分页位置无效")
        end
        -- 追加零字节得到严格大于游标的第一个键，保留以游标开头的记录。
        local start = after and after .. "\0" or prefix
        local rows
        if space == live then
            rows = page_live({ id, start, last_key(prefix), now })
        else
            rows = page_record({ id, start, last_key(prefix) })
        end
        local items = setmetatable({}, { __serialize = "seq" })
        for i, row in ipairs(rows) do
            if i == 21 then
                return items, items[20].key
            end
            items[i] = { key = row[1], value = json.decode(row[2]) }
        end
        return items
    end
    return api
end

function data.open(id, now)
    return scoped(records, id, now), scoped(live, id, now)
end

-- 冒号后的下一个字节是分号。分页直接跳到保留前缀之后，避免逐条读取卡密和审查记录。
local function reserved(key)
    if key:sub(1, 8) == "license:" then
        return "license;"
    end
    if key:sub(1, 6) == "audit:" then
        return "audit;"
    end
    if key == "audit_serial" then
        return key, "GT"
    end
end

local function valid_key(key)
    return type(key) == "string" and #key > 0 and #key <= 256 and utf8.len(key)
end

local kinds = {
    ["{"] = "object",
    ["["] = "array",
    ['"'] = "string",
    t = "boolean",
    f = "boolean",
    n = "null",
}

local function summary(row)
    local raw = row.value
    local preview = raw:sub(1, 120)
    if #raw > #preview then
        while #preview > 117 and not utf8.len(preview) do
            preview = preview:sub(1, -2)
        end
        preview = preview .. "…"
    end
    if not utf8.len(preview) then
        preview = "无法预览非 UTF-8 数据"
    end
    return { key = row.key, type = kinds[raw:match("%S")] or "number", preview = preview }
end

local function list_records(id, input, reject)
    local prefix, after = input.prefix, input.after
    if type(prefix) == "nil" then
        prefix = ""
    end
    if prefix ~= "" and not valid_key(prefix) then
        reject(400, "前缀需要 256 字节以内的 UTF-8 文本")
    end
    if type(after) ~= "nil" and (not valid_key(after) or after:sub(1, #prefix) ~= prefix) then
        reject(400, "分页位置无效")
    end
    local rows = setmetatable({}, { __serialize = "seq" })
    local start, iterator = after or prefix, after and "GT" or "GE"
    while start do
        local next_start, next_iterator
        for _, row in records:pairs({ id, start }, { iterator = iterator }) do
            if row.app_id ~= id or row.key:sub(1, #prefix) ~= prefix then
                break
            end
            next_start, next_iterator = reserved(row.key)
            if next_start then
                break
            end
            if utf8.len(row.key) then
                if #rows == 20 then
                    return { rows = rows, after = rows[20].key }
                end
                rows[#rows + 1] = summary(row)
            end
        end
        start, iterator = next_start, next_iterator or "GE"
    end
    return { rows = rows }
end

local function field_count(value)
    if type(value) ~= "table" then
        return 0
    end
    local count = 0
    for key, child in pairs(value) do
        if type(key) == "string" then
            count = count + 1
        end
        if type(child) == "table" then
            count = count + field_count(child)
        end
    end
    return count
end

local function validate_source(source, reject)
    if type(source) ~= "string" or not utf8.len(source) then
        reject(400, "请提供 UTF-8 JSON 文本")
    end
    if #source > 65536 then
        reject(400, "单条 JSON 文本不能超过 64 KiB")
    end
    local ok, value = pcall(json.decode, source)
    if not ok or source:find("[%z\1-\8\11\12\14-\31]") then
        reject(400, "JSON 格式无效")
    end
    if value == nil then
        reject(400, "记录的值不能是 null")
    end

    -- 解码器会合并同名字段，也可能接受非标准数字。先排除字符串中的标点和数字。
    local tokens = source:gsub("\\.", "_"):gsub('"[^"\r\n\t]*"', " ")
    if tokens:find('"') then
        reject(400, "JSON 字符串中的控制字符需要转义")
    end
    local _, fields = tokens:gsub(":", "")
    if fields ~= field_count(value) then
        reject(400, "JSON 对象不能包含同名字段")
    end
    for token in tokens:gmatch("[^%s%[%]{},:]+") do
        if token ~= "true" and token ~= "false" and token ~= "null" then
            local number = tonumber(token)
            local mantissa = token:gsub("[eE][+-]?%d+$", "")
            if
                not number
                or mantissa:find("^%-?0%d")
                or not (mantissa:match("^%-?%d+$") or mantissa:match("^%-?%d+%.%d+$"))
            then
                reject(400, "JSON 数字格式无效")
            end
            if math.abs(number) > 9007199254740991 or (number == 0 and mantissa:find("[1-9]")) then
                reject(400, "数字超出可安全编辑的范围，请用字符串表示")
            end
        end
    end
end

-- 仅管理当前软件的持久记录。保存和删除时比较完整原文，避免解码再编码改变值或字段顺序。
function data.manage(id, op, input, reject)
    if op == "data_list" then
        return list_records(id, input, reject)
    end
    local key = input.key
    if not valid_key(key) then
        reject(400, "数据键需要 1–256 字节的 UTF-8 文本")
    end
    if reserved(key) then
        reject(403, "请通过对应业务入口管理此记录")
    end
    local row = records:get({ id, key })
    if op == "data_create" then
        validate_source(input.source, reject)
        if row then
            reject(409, "记录键已存在，请使用其他键")
        end
        row = records:insert({ id, key, input.source })
    elseif op == "data_save" or op == "data_delete" then
        if type(input.expected) ~= "string" then
            reject(400, "缺少记录原文")
        end
        if not row then
            reject(409, "记录不存在或已删除")
        end
        if row.value ~= input.expected then
            reject(409, "数据已更新，请核对服务器值")
        end
        if op == "data_delete" then
            records:delete({ id, key })
            return { key = key, deleted = true }
        end
        validate_source(input.source, reject)
        row = records:replace({ id, key, input.source })
    end
    if not row then
        reject(404, "记录不存在或已删除")
    end
    if not utf8.len(row.value) then
        reject(422, "该记录不是有效的 UTF-8 文本，无法编辑")
    end
    return { key = key, source = row.value }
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
function data.clear_records(id)
    while true do
        local keys = {}
        for _, row in records:pairs({ id }) do
            keys[#keys + 1] = { id, row.key }
            if #keys >= clear_batch then
                break
            end
        end
        if #keys == 0 then
            return
        end
        box.atomic(function()
            for _, key in ipairs(keys) do
                records:delete(key)
            end
        end)
        fiber.sleep(0)
    end
end

data.finite_json = finite_json

return data
