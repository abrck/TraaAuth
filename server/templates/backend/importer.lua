-- 卡密导入文本在这里解析。客户端只提交原文和选项，不判断列含义或类型。
-- 业务沙箱不提供 json 模块，JSON 导入用一个只生成数组、对象和标量的小解析器。
local issuance = require("backend.issuance")
local importer = {}

local function utf8_char(code)
    if code < 0x80 then
        return string.char(code)
    elseif code < 0x800 then
        return string.char(0xC0 + math.floor(code / 0x40), 0x80 + code % 0x40)
    elseif code < 0x10000 then
        return string.char(
            0xE0 + math.floor(code / 0x1000),
            0x80 + math.floor(code / 0x40) % 0x40,
            0x80 + code % 0x40
        )
    end
    return string.char(
        0xF0 + math.floor(code / 0x40000),
        0x80 + math.floor(code / 0x1000) % 0x40,
        0x80 + math.floor(code / 0x40) % 0x40,
        0x80 + code % 0x40
    )
end

local escapes = {
    ['"'] = '"',
    ["\\"] = "\\",
    ["/"] = "/",
    b = "\b",
    f = "\f",
    n = "\n",
    r = "\r",
    t = "\t",
}

local JSON_NULL = {}

local function valid_number(token)
    local body = token
    if body:sub(1, 1) == "-" then
        body = body:sub(2)
    end
    local mantissa, exponent = body:match("^([^eE]+)(.*)$")
    if not mantissa then
        return false
    end
    if exponent ~= "" and not exponent:match("^[eE][+-]?%d+$") then
        return false
    end
    return mantissa:match("^0$") ~= nil
        or mantissa:match("^[1-9]%d*$") ~= nil
        or mantissa:match("^0%.%d+$") ~= nil
        or mantissa:match("^[1-9]%d*%.%d+$") ~= nil
end

local function decode_json(text)
    local pos, failed = 1, false
    local function fail()
        failed = true
    end
    local function skip()
        pos = text:find("[^ \t\r\n]", pos) or #text + 1
    end
    local parse
    local function parse_string()
        pos = pos + 1
        local out = {}
        while true do
            local char = text:sub(pos, pos)
            if char == "" then
                fail()
                return nil
            elseif char == '"' then
                pos = pos + 1
                return table.concat(out)
            elseif char == "\\" then
                local code = text:sub(pos + 1, pos + 1)
                if escapes[code] then
                    out[#out + 1] = escapes[code]
                    pos = pos + 2
                elseif code == "u" then
                    local hex = text:sub(pos + 2, pos + 5)
                    if not hex:match("^%x%x%x%x$") then
                        fail()
                        return nil
                    end
                    local value = tonumber(hex, 16)
                    pos = pos + 6
                    if value >= 0xD800 and value <= 0xDBFF then
                        local low = text:sub(pos, pos + 5):match("^\\u(%x%x%x%x)$")
                        if not low then
                            fail()
                            return nil
                        end
                        local second = tonumber(low, 16)
                        if second < 0xDC00 or second > 0xDFFF then
                            fail()
                            return nil
                        end
                        value = 0x10000 + (value - 0xD800) * 0x400 + second - 0xDC00
                        pos = pos + 6
                    elseif value >= 0xDC00 and value <= 0xDFFF then
                        fail()
                        return nil
                    end
                    out[#out + 1] = utf8_char(value)
                else
                    fail()
                    return nil
                end
            else
                out[#out + 1] = char
                pos = pos + 1
            end
        end
    end
    function parse()
        if failed then
            return nil
        end
        skip()
        local char = text:sub(pos, pos)
        if char == "{" then
            pos = pos + 1
            local object = {}
            skip()
            if text:sub(pos, pos) == "}" then
                pos = pos + 1
                return object
            end
            while true do
                skip()
                if text:sub(pos, pos) ~= '"' then
                    fail()
                    return nil
                end
                local key = parse_string()
                if failed then
                    return nil
                end
                skip()
                if text:sub(pos, pos) ~= ":" then
                    fail()
                    return nil
                end
                pos = pos + 1
                local value = parse()
                if failed then
                    return nil
                end
                object[key] = value
                skip()
                local separator = text:sub(pos, pos)
                if separator == "}" then
                    pos = pos + 1
                    return object
                elseif separator ~= "," then
                    fail()
                    return nil
                end
                pos = pos + 1
            end
        elseif char == "[" then
            pos = pos + 1
            local array = {}
            skip()
            if text:sub(pos, pos) == "]" then
                pos = pos + 1
                return array
            end
            while true do
                local value = parse()
                if failed then
                    return nil
                end
                array[#array + 1] = value == nil and JSON_NULL or value
                skip()
                local separator = text:sub(pos, pos)
                if separator == "]" then
                    pos = pos + 1
                    return array
                elseif separator ~= "," then
                    fail()
                    return nil
                end
                pos = pos + 1
            end
        elseif char == '"' then
            return parse_string()
        elseif text:sub(pos, pos + 3) == "true" then
            pos = pos + 4
            return true
        elseif text:sub(pos, pos + 4) == "false" then
            pos = pos + 5
            return false
        elseif text:sub(pos, pos + 3) == "null" then
            pos = pos + 4
            return nil
        end
        local start, finish = text:find("^-?%d+%.?%d*[eE]?[+-]?%d*", pos)
        if not start then
            fail()
            return nil
        end
        local token = text:sub(start, finish)
        local number = valid_number(token) and tonumber(token)
        if not number or number ~= number then
            fail()
            return nil
        end
        pos = finish + 1
        return number
    end
    local result = parse()
    if failed then
        return nil
    end
    skip()
    if pos <= #text then
        return nil
    end
    return result
end

local function has_entries(value)
    local count = 0
    for _ in pairs(value) do
        count = count + 1
    end
    return count > 0
end

local BATCH = 100
local MAX_KIB = 24
local MAX_BYTES = MAX_KIB * 1024
local MAX_ITEMS = 1000
local columns = {
    ["key"] = true,
    ["id"] = true,
    ["note"] = true,
    ["hours"] = true,
    ["days"] = true,
    ["max_devices"] = true,
    ["max_sessions"] = true,
    ["unbinds"] = true,
    ["activated"] = true,
    ["expires"] = true,
    ["permanent"] = true,
    ["fixed"] = true,
}
local titles = {
    ["卡密"] = "key",
    ["备注"] = "note",
    ["有效小时"] = "hours",
    ["有效时长（小时）"] = "hours",
    ["有效天数"] = "days",
    ["设备上限"] = "max_devices",
    ["会话上限"] = "max_sessions",
    ["解绑次数"] = "unbinds",
    ["可解绑次数"] = "unbinds",
    ["到期时间"] = "expires",
    ["激活时间"] = "activated",
    ["永久卡"] = "permanent",
    ["固定到期"] = "fixed",
}
local options = {
    "hours",
    "days",
    "max_devices",
    "max_sessions",
    "unbinds",
    "note",
    "include_expired",
    "infer",
}

local function trim(value)
    return value:match("^%s*(.-)%s*$")
end

local function column(name)
    local key = trim(name)
    return titles[key] or key
end

local function parse_csv(text, delimiter)
    local rows, row, field = {}, {}, {}
    local quoted = false
    local i, n = 1, #text
    local touched = false
    local function push_field()
        row[#row + 1] = table.concat(field)
        field = {}
    end
    local function push_row()
        push_field()
        rows[#rows + 1] = row
        row = {}
        touched = false
    end
    while i <= n do
        local char = text:sub(i, i)
        if quoted then
            if char == '"' then
                if text:sub(i + 1, i + 1) == '"' then
                    field[#field + 1] = '"'
                    i = i + 1
                else
                    quoted = false
                end
            else
                field[#field + 1] = char
            end
        elseif char == '"' and #field == 0 then
            quoted, touched = true, true
        elseif char == delimiter then
            push_field()
            touched = true
        elseif char == "\r" or char == "\n" then
            if char == "\r" and text:sub(i + 1, i + 1) == "\n" then
                i = i + 1
            end
            if touched or #field > 0 or #row > 0 then
                push_row()
            end
        else
            field[#field + 1] = char
            touched = true
        end
        i = i + 1
    end
    if quoted then
        return nil, "CSV 引号未闭合"
    end
    if touched or #field > 0 or #row > 0 then
        push_row()
    end
    return rows
end

local function restore_text(value)
    if #value > 1 and value:sub(1, 1) == "'" and ("=+-@\t\r'"):find(value:sub(2, 2), 1, true) then
        return value:sub(2)
    end
    return value
end

local function parse_text(ctx, text, csv_file)
    local first
    for line in text:gmatch("[^\r\n]+") do
        if line:find("%S") then
            first = line
            break
        end
    end
    if not first then
        ctx.reject(400, "文件为空")
    end
    local tab = first:find("\t", 1, true) ~= nil
    if not csv_file and not tab and not first:find(",", 1, true) then
        local lines = {}
        for line in text:gmatch("[^\r\n]+") do
            local value = trim(line)
            if value ~= "" then
                lines[#lines + 1] = value
            end
        end
        if #lines > 1 and column(lines[1]) == "key" then
            table.remove(lines, 1)
        end
        local items = {}
        for _, value in ipairs(lines) do
            items[#items + 1] = { key = value }
        end
        return items
    end
    local rows, issue = parse_csv(text, tab and "\t" or ",")
    if not rows then
        ctx.reject(400, issue)
    end
    local headers, items, first_row, record = nil, {}, true, 0
    for _, cells in ipairs(rows) do
        local empty = true
        for _, cell in ipairs(cells) do
            if cell:find("%S") then
                empty = false
                break
            end
        end
        if not empty then
            local header = first_row
            first_row = false
            local is_header_row = false
            if header then
                local has_key = false
                for _, cell in ipairs(cells) do
                    if column(cell) == "key" then
                        has_key = true
                        break
                    end
                end
                if has_key then
                    is_header_row = true
                    headers = {}
                    local seen = {}
                    for _, cell in ipairs(cells) do
                        local name = column(cell)
                        if not columns[name] then
                            ctx.reject(400, "不支持的列名：" .. trim(cell))
                        end
                        if seen[name] then
                            ctx.reject(400, "列名重复：" .. trim(cell))
                        end
                        seen[name] = true
                        headers[#headers + 1] = name
                    end
                elseif #cells ~= 1 then
                    ctx.reject(400, "详细 TXT 或 CSV 第一行须包含 key 或卡密列名")
                else
                    headers = { "key" }
                end
            end
            if not is_header_row then
                if not headers then
                    headers = { "key" }
                end
                record = record + 1
                if #cells > #headers then
                    ctx.reject(400, string.format("第 %d 条记录列数多于表头", record))
                end
                local item = {}
                for position, name in ipairs(headers) do
                    local raw = cells[position]
                    if raw ~= nil then
                        local value = trim(raw)
                        if value ~= "" and name ~= "id" then
                            if name == "key" then
                                item.key = restore_text(value)
                            elseif name == "note" then
                                item.note = restore_text(raw)
                            elseif name == "permanent" or name == "fixed" then
                                if value == "1" or value == "true" or value == "是" then
                                    item[name] = true
                                elseif value == "0" or value == "false" or value == "否" then
                                    item[name] = false
                                else
                                    ctx.reject(
                                        400,
                                        string.format(
                                            "第 %d 条记录的 %s 请填 true 或 false",
                                            record,
                                            name
                                        )
                                    )
                                end
                            elseif name == "activated" or name == "expires" then
                                local number = value:match("^%d+$") and tonumber(value)
                                if not number then
                                    ctx.reject(
                                        400,
                                        string.format(
                                            "第 %d 条记录的 %s 请填 Unix 秒",
                                            record,
                                            name
                                        )
                                    )
                                end
                                item[name] = number
                            else
                                if not value:match("^%d+$") then
                                    ctx.reject(
                                        400,
                                        string.format(
                                            "第 %d 条记录的 %s 请填非负整数",
                                            record,
                                            name
                                        )
                                    )
                                end
                                item[name] = tonumber(value)
                            end
                        end
                    end
                end
                items[#items + 1] = item
            end
        end
    end
    return items
end

local top_fields = {
    items = true,
    days = true,
    hours = true,
    max_devices = true,
    max_sessions = true,
    unbinds = true,
    note = true,
    include_expired = true,
    infer = true,
}

local function key_lines(text)
    local count, all = 0, true
    for line in text:gmatch("[^\r\n]+") do
        local value = trim(line)
        if value ~= "" then
            count = count + 1
            if not value:match("^[%[%{].*[%]%}]$") then
                all = false
                break
            end
        end
    end
    return count > 1 and all
end

local function prepare(ctx)
    local input = ctx.input
    local text = input.file
    if type(text) ~= "string" then
        text = input.text
    end
    if type(text) ~= "string" or not text:find("%S") then
        ctx.reject(400, "请选择文件或粘贴导入内容")
    end
    if not utf8.len(text) then
        ctx.reject(400, "导入内容需要为 UTF-8 文本")
    end
    if #text > MAX_BYTES then
        ctx.reject(413, "单次导入内容不能超过 " .. MAX_KIB .. " KiB，请分批导入")
    end
    text = text:gsub("^\239\187\191", "")
    local trimmed = trim(text)
    local items
    if trimmed:sub(1, 1) == "[" or trimmed:sub(1, 1) == "{" then
        local doc = decode_json(text)
        if type(doc) == "table" then
            if doc[1] == nil and has_entries(doc) then
                for name in pairs(doc) do
                    if not top_fields[name] then
                        ctx.reject(400, "不支持的导入选项：" .. tostring(name))
                    end
                end
                if doc.days ~= nil then
                    input.hours = nil
                end
                for _, name in ipairs(options) do
                    if doc[name] ~= nil then
                        input[name] = doc[name]
                    end
                end
                doc = doc.items
                if type(doc) ~= "table" or (doc[1] == nil and has_entries(doc)) then
                    ctx.reject(400, "请选择 JSON 数组，或带 items 数组的对象")
                end
            end
            items = {}
            for i, row in ipairs(doc) do
                if type(row) == "string" then
                    row = { key = row }
                end
                items[i] = row
            end
        elseif key_lines(text) then
            items = parse_text(ctx, text, false)
        else
            ctx.reject(400, "导入 JSON 格式错误")
        end
    else
        items = parse_text(ctx, text, false)
    end
    if #items == 0 then
        ctx.reject(400, "没有可导入的卡密")
    end
    if input.include_expired ~= nil and type(input.include_expired) ~= "boolean" then
        ctx.reject(400, "包含已过期卡密需为布尔值")
    end
    if input.infer ~= nil and type(input.infer) ~= "boolean" then
        ctx.reject(400, "推算激活时间需为布尔值")
    end
    local seen, unique = {}, {}
    for index, row in ipairs(items) do
        if type(row) ~= "table" or type(row.key) ~= "string" or row.key == "" then
            ctx.reject(400, string.format("第 %d 条记录缺少卡密", index))
        end
        issuance.check_fields(ctx, row, index)
        if not seen[row.key] then
            seen[row.key] = true
            unique[#unique + 1] = row
        end
    end
    if #unique > MAX_ITEMS then
        ctx.reject(413, "单次最多导入 " .. MAX_ITEMS .. " 条，请分批")
    end
    return unique, #items - #unique
end

local function plan_tokens(ctx, plan, count)
    local tokens = {}
    for token in (plan .. "|"):gmatch("(.-)|") do
        tokens[#tokens + 1] = token
    end
    if #tokens ~= count then
        ctx.reject(409, "可导入的卡密已变化，请重新预估")
    end
    return tokens
end

local function run(ctx, preview)
    local items, duplicates = prepare(ctx)
    local chunks = {}
    for offset = 1, #items, BATCH do
        local last = math.min(offset + BATCH - 1, #items)
        local chunk = {}
        for i = offset, last do
            chunk[#chunk + 1] = items[i]
        end
        chunks[#chunks + 1] = chunk
    end
    local expected = not preview and plan_tokens(ctx, ctx.input.plan, #chunks) or nil
    local plan, count, skipped = {}, 0, duplicates
    for index, chunk in ipairs(chunks) do
        ctx.input.items = chunk
        ctx.input.plan = expected and expected[index] or nil
        local result = issuance.generate(ctx, #chunk, true, preview, true)
        count = count + result.count
        skipped = skipped + result.skipped
        plan[#plan + 1] = result.plan
    end
    return { count = count, skipped = skipped, plan = table.concat(plan, "|") }
end

function importer.preview(ctx)
    return run(ctx, true)
end

function importer.import(ctx)
    if type(ctx.input.plan) ~= "string" then
        ctx.reject(400, "请先预览导入结果")
    end
    return run(ctx, false)
end

return importer
