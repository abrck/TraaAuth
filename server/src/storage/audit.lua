-- 持久化服务器运行日志（system_events）与独立安全审计日志（security_audit）。
local clock = require("clock")
local schema = require("infra.schema")

local audit = {}
local limit = 2000
local audit_limit = 10000
local audit_page_limit = 200
local started = math.floor(clock.time() * 1000)
local recent, serial = {}, 0
local audit_recent, audit_serial = {}, 0
local space, audit_space

local function optional_str(value, max_len)
    if type(value) ~= "string" or value == "" then
        return nil
    end
    return max_len and value:sub(1, max_len) or value
end

local function prune_space(target, max_rows)
    if not target then
        return
    end
    local count = target:len()
    if count <= max_rows then
        return
    end
    local to_delete = {}
    local excess = count - max_rows
    for _, row in target:pairs() do
        to_delete[#to_delete + 1] = row.serial
        if #to_delete >= excess then
            break
        end
    end
    for i = 1, #to_delete do
        target:delete(to_delete[i])
    end
end

local function flush_buffered(target, buf, max_rows, to_tuple)
    local last = target.index.primary:max()
    local next_serial = last and last.serial or 0
    local buffered = {}
    for _, item in pairs(buf) do
        buffered[#buffered + 1] = item
    end
    table.sort(buffered, function(a, b)
        return a.serial < b.serial
    end)
    for _, item in ipairs(buffered) do
        next_serial = next_serial + 1
        target:replace(to_tuple(next_serial, item))
    end
    prune_space(target, max_rows)
    return next_serial
end

function audit.initialize()
    space = schema.ensure_space("system_events", {
        temporary = false,
        format = {
            { name = "serial", type = "unsigned" },
            { name = "time", type = "unsigned" },
            { name = "level", type = "string" },
            { name = "source", type = "string" },
            { name = "message", type = "string" },
            { name = "operator", type = "string", is_nullable = true },
        },
        indexes = {
            { name = "primary", parts = { { 1, "unsigned" } } },
        },
    })
    serial = flush_buffered(space, recent, limit, function(s, item)
        return { s, item.time, item.level, item.source, item.message, item.operator }
    end)
    recent = {}

    audit_space = schema.ensure_space("security_audit", {
        temporary = false,
        format = {
            { name = "serial", type = "unsigned" },
            { name = "time", type = "unsigned" },
            { name = "category", type = "string" },
            { name = "action", type = "string" },
            { name = "actor", type = "string", is_nullable = true },
            { name = "ip", type = "string", is_nullable = true },
            { name = "target", type = "string", is_nullable = true },
            { name = "result", type = "string" },
            { name = "detail", type = "string" },
        },
        indexes = {
            { name = "primary", parts = { { 1, "unsigned" } } },
            {
                name = "by_category",
                unique = false,
                parts = { { 3, "string" }, { 1, "unsigned" } },
            },
            {
                name = "by_actor",
                unique = false,
                parts = { { 5, "string" }, { 1, "unsigned" } },
            },
        },
    })
    audit_serial = flush_buffered(audit_space, audit_recent, audit_limit, function(s, item)
        return {
            s,
            item.time,
            item.category,
            item.action,
            item.actor,
            item.ip,
            item.target,
            item.result,
            item.detail,
        }
    end)
    audit_recent = {}
end

local function write_row(target, max_rows, s, tuple)
    target:replace(tuple)
    if s % 64 == 0 then
        prune_space(target, max_rows)
    end
end

function audit.add(level, source, message, operator)
    local now = math.floor(clock.time() * 1000)
    local actor = optional_str(operator)
    serial = serial + 1
    if space then
        pcall(write_row, space, limit, serial, { serial, now, level, source, message, actor })
        return
    end
    recent[(serial - 1) % limit + 1] = {
        serial = serial,
        time = now,
        level = level,
        source = source,
        message = message,
        operator = actor,
    }
end

function audit.record(category, action, opts)
    if type(category) ~= "string" or category == "" or type(action) ~= "string" or action == "" then
        return
    end
    opts = type(opts) == "table" and opts or {}
    local now = math.floor(clock.time() * 1000)
    local cat = category:sub(1, 64)
    local act = action:sub(1, 64)
    local actor = optional_str(opts.actor, 128)
    local ip = optional_str(opts.ip, 64)
    local target = optional_str(opts.target, 128)
    local result = optional_str(opts.result, 32) or "success"
    local detail = type(opts.detail) == "string" and opts.detail:sub(1, 512) or ""
    audit_serial = audit_serial + 1
    if audit_space then
        pcall(write_row, audit_space, audit_limit, audit_serial, {
            audit_serial,
            now,
            cat,
            act,
            actor,
            ip,
            target,
            result,
            detail,
        })
        return
    end
    audit_recent[(audit_serial - 1) % audit_limit + 1] = {
        serial = audit_serial,
        time = now,
        category = cat,
        action = act,
        actor = actor,
        ip = ip,
        target = target,
        result = result,
        detail = detail,
    }
end

function audit.read_audit(query)
    query = type(query) == "table" and query or {}
    local after = query.after
    if type(after) == "nil" then
        after = 0
    end
    if type(after) ~= "number" or after < 0 or after % 1 ~= 0 then
        return nil, 400, "审计日志序号无效"
    end
    local from = query.from
    if from ~= nil and (type(from) ~= "number" or from < 0 or from % 1 ~= 0) then
        return nil, 400, "开始时间参数无效"
    end
    local to = query.to
    if to ~= nil and (type(to) ~= "number" or to < 0 or to % 1 ~= 0) then
        return nil, 400, "结束时间参数无效"
    end
    if from and to and from > to then
        return nil, 400, "开始时间不能晚于结束时间"
    end
    local max_items = query.limit
    if max_items == nil then
        max_items = audit_page_limit
    elseif
        type(max_items) ~= "number"
        or max_items < 1
        or max_items > 1000
        or max_items % 1 ~= 0
    then
        return nil, 400, "条数限制参数无效（允许 1–1000）"
    end
    local category = optional_str(query.category, 64)
    local actor = optional_str(query.actor, 128)
    local items = schema.seq()
    if not audit_space then
        return { first = 1, items = items }
    end
    local first_row = audit_space.index.primary:min()
    local first = first_row and first_row.serial or 1
    local function push(row)
        if from and row.time < from then
            return false
        end
        if to and row.time > to then
            return false
        end
        items[#items + 1] = {
            serial = row.serial,
            time = row.time,
            category = row.category,
            action = row.action,
            actor = row.actor,
            ip = row.ip,
            target = row.target,
            result = row.result,
            detail = row.detail,
        }
        return #items >= max_items
    end
    if category then
        local key = after > 0 and { category, after } or { category }
        local iter_opts = after > 0 and { iterator = "GT" } or { iterator = "GE" }
        for _, row in audit_space.index.by_category:pairs(key, iter_opts) do
            if row.category ~= category then
                break
            end
            if not actor or row.actor == actor then
                if push(row) then
                    break
                end
            end
        end
    elseif actor then
        local key = after > 0 and { actor, after } or { actor }
        local iter_opts = after > 0 and { iterator = "GT" } or { iterator = "GE" }
        for _, row in audit_space.index.by_actor:pairs(key, iter_opts) do
            if row.actor ~= actor then
                break
            end
            if push(row) then
                break
            end
        end
    else
        local key = after > 0 and after or nil
        local iter_opts = after > 0 and { iterator = "GT" } or nil
        for _, row in audit_space.index.primary:pairs(key, iter_opts) do
            if push(row) then
                break
            end
        end
    end
    return { first = first, items = items }
end

function audit.read(request)
    local after = request.after
    if type(after) == "nil" then
        after = 0
    end
    if type(after) ~= "number" or after < 0 or after % 1 ~= 0 then
        return nil, 400, "日志序号无效"
    end
    if space then
        local first_row = space.index.primary:min()
        local first = first_row and first_row.serial or 1
        local items = schema.seq()
        local iter_opts = after > 0 and { iterator = "GT" } or nil
        local key = after > 0 and after or nil
        for _, row in space.index.primary:pairs(key, iter_opts) do
            items[#items + 1] = {
                serial = row.serial,
                time = row.time,
                level = row.level,
                source = row.source,
                message = row.message,
                operator = row.operator,
            }
            if #items >= 500 then
                break
            end
        end
        return { started = started, first = first, items = items }
    end
    if request.started ~= started then
        after = 0
    end
    local first = math.max(1, serial - limit + 1)
    local items = schema.seq()
    for i = math.max(after + 1, first), serial do
        items[#items + 1] = recent[(i - 1) % limit + 1]
    end
    return { started = started, first = first, items = items }
end

return audit
