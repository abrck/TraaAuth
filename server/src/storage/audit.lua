-- 持久化服务器运行日志（system_events）与独立安全审计日志（security_audit）。
local clock = require("clock")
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

function audit.initialize()
    space = box.space.system_events
    if not space then
        space = box.schema.space.create("system_events", {
            engine = "memtx",
            format = {
                { name = "serial", type = "unsigned" },
                { name = "time", type = "unsigned" },
                { name = "level", type = "string" },
                { name = "source", type = "string" },
                { name = "message", type = "string" },
                { name = "operator", type = "string", is_nullable = true },
            },
        })
    end
    space:create_index("primary", { parts = { "serial" }, if_not_exists = true })
    local last = space.index.primary:max()
    local base_serial = last and last.serial or 0
    local buffered = {}
    for _, item in pairs(recent) do
        buffered[#buffered + 1] = item
    end
    table.sort(buffered, function(a, b)
        return a.serial < b.serial
    end)
    serial = base_serial
    recent = {}
    for _, item in ipairs(buffered) do
        serial = serial + 1
        space:replace({
            serial,
            item.time,
            item.level,
            item.source,
            item.message,
            item.operator,
        })
    end
    prune_space(space, limit)

    audit_space = box.space.security_audit
    if not audit_space then
        audit_space = box.schema.space.create("security_audit", {
            engine = "memtx",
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
        })
    end
    audit_space:create_index("primary", { parts = { "serial" }, if_not_exists = true })
    audit_space:create_index(
        "by_category",
        { parts = { "category", "serial" }, unique = false, if_not_exists = true }
    )
    audit_space:create_index(
        "by_actor",
        { parts = { "actor", "serial" }, unique = false, if_not_exists = true }
    )
    local last_audit = audit_space.index.primary:max()
    local base_audit_serial = last_audit and last_audit.serial or 0
    local buffered_audit = {}
    for _, item in pairs(audit_recent) do
        buffered_audit[#buffered_audit + 1] = item
    end
    table.sort(buffered_audit, function(a, b)
        return a.serial < b.serial
    end)
    audit_serial = base_audit_serial
    audit_recent = {}
    for _, item in ipairs(buffered_audit) do
        audit_serial = audit_serial + 1
        audit_space:replace({
            audit_serial,
            item.time,
            item.category,
            item.action,
            item.actor,
            item.ip,
            item.target,
            item.result,
            item.detail,
        })
    end
    prune_space(audit_space, audit_limit)
end

local function write_event_row(s, now, level, source, message, actor)
    space:replace({ s, now, level, source, message, actor })
    if s % 64 == 0 then
        prune_space(space, limit)
    end
end

function audit.add(level, source, message, operator)
    local now = math.floor(clock.time() * 1000)
    local actor = optional_str(operator)
    serial = serial + 1
    if space then
        pcall(write_event_row, serial, now, level, source, message, actor)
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

local function write_audit_row(s, now, cat, act, actor, ip, target, result, detail)
    audit_space:replace({ s, now, cat, act, actor, ip, target, result, detail })
    if s % 64 == 0 then
        prune_space(audit_space, audit_limit)
    end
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
        pcall(write_audit_row, audit_serial, now, cat, act, actor, ip, target, result, detail)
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

audit.audit = audit.record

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
    local items = setmetatable({}, { __serialize = "seq" })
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
        local items = setmetatable({}, { __serialize = "seq" })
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
    local items = setmetatable({}, { __serialize = "seq" })
    for i = math.max(after + 1, first), serial do
        items[#items + 1] = recent[(i - 1) % limit + 1]
    end
    return { started = started, first = first, items = items }
end

return audit
