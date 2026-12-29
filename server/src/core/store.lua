local fio = require("fio")
local data = require("core.data")
local store = {}
local apps

function store.initialize()
    local format = {
        { name = "id", type = "string" },
        { name = "name", type = "string" },
        { name = "enabled", type = "boolean" },
        { name = "revision", type = "unsigned" },
        { name = "settings", type = "map" },
    }
    apps = box.space.applications
    if apps then
        local saved = apps:format()
        local unsupported = "不支持此 applications 格式，请使用原版本打开备份"
        assert(#saved == #format, unsupported)
        for i, field in ipairs(format) do
            assert(saved[i].name == field.name and saved[i].type == field.type, unsupported)
        end
        -- 已有库的索引缺失、列或唯一性不符时不能靠 if_not_exists 静默保留。
        assert(apps.engine == "memtx" and apps.temporary == false, unsupported)
        local primary = apps.index.primary
        local by_name = apps.index.name
        assert(
            primary
                and primary.unique == true
                and #primary.parts == 1
                and primary.parts[1].fieldno == 1
                and primary.parts[1].type == "string",
            unsupported
        )
        assert(
            by_name
                and by_name.unique == true
                and #by_name.parts == 1
                and by_name.parts[1].fieldno == 2
                and by_name.parts[1].type == "string",
            unsupported
        )
        for _, row in apps:pairs() do
            for _, entry in ipairs({
                "backend/main.lua",
                "config/policy.lua",
                "config/settings.lua",
            }) do
                local file = fio.lstat("resources/" .. row.id .. "/" .. entry)
                assert(
                    file and file:is_reg(),
                    "软件项目缺少 " .. entry .. "，请恢复完整项目 " .. row.id
                )
            end
        end
    else
        apps = box.schema.space.create("applications", { engine = "memtx", format = format })
    end
    apps:create_index("primary", { parts = { "id" }, if_not_exists = true })
    apps:create_index("name", { parts = { "name" }, unique = true, if_not_exists = true })
    data.initialize()
end

local core_spaces = {
    applications = true,
    application_data = true,
    application_live = true,
    service_identity = true,
    admin_users = true,
    admin_sessions = true,
}

function store.database_schema()
    local spaces = setmetatable({}, { __serialize = "seq" })
    -- box.space 和 space.index 同时按名字、编号登记。只投影定义，绝不取样元组或字段默认值。
    for id, space in pairs(box.space) do
        if type(id) == "number" and (id <= box.schema.SYSTEM_ID_MAX or core_spaces[space.name]) then
            local fields = setmetatable({}, { __serialize = "seq" })
            for i, field in ipairs(space:format()) do
                fields[i] = { name = field.name, type = field.type }
            end
            local indexes = setmetatable({}, { __serialize = "seq" })
            for number, index in pairs(space.index) do
                if type(number) == "number" then
                    local parts = {}
                    for i, part in ipairs(index.parts) do
                        parts[i] = {
                            field = part.fieldno,
                            type = part.type,
                            path = part.path,
                            order = part.sort_order,
                        }
                    end
                    table.insert(indexes, {
                        name = index.name,
                        type = index.type,
                        primary = number == 0,
                        unique = index.unique,
                        parts = parts,
                    })
                end
            end
            table.sort(indexes, function(a, b)
                if a.primary ~= b.primary then
                    return a.primary
                end
                return a.name < b.name
            end)
            table.insert(spaces, {
                name = space.name,
                system = id <= box.schema.SYSTEM_ID_MAX,
                fields = fields,
                indexes = indexes,
            })
        end
    end
    table.sort(spaces, function(a, b)
        if a.system ~= b.system then
            return b.system
        end
        return a.name < b.name
    end)
    return spaces
end

local function summary(row)
    -- space:get/pairs 每次返回独立解包元组，直接投影字段即可；settings 是其中的
    -- 新表，不会随元组缓存共享。msgpack 往返是多余的每请求固定工作。
    return {
        id = row.id,
        name = row.name,
        enabled = row.enabled,
        revision = row.revision,
        settings = row.settings,
    }
end

function store.list()
    local result = setmetatable({}, { __serialize = "seq" })
    for _, row in apps.index.name:pairs() do
        table.insert(result, summary(row))
    end
    return result
end

function store.get(id)
    local row = apps:get(id)
    if not row then
        return nil
    end
    return summary(row)
end

function store.create(id, name, settings)
    if apps.index.name:get(name) then
        return nil, 409, "软件名称已存在"
    end
    local row = apps:insert({ id, name, true, 1, settings })
    return summary(row)
end

function store.write(app, reset_live)
    local existing = apps.index.name:get(app.name)
    if existing and existing.id ~= app.id then
        return nil, 409, "软件名称已存在"
    end
    return box.atomic(function()
        if reset_live or not app.enabled then
            data.clear(app.id)
        end
        local row = apps:replace({ app.id, app.name, app.enabled, app.revision + 1, app.settings })
        return summary(row)
    end)
end

function store.delete(id)
    -- 软件行先提交：删除立即生效，清理期间所有请求按软件不存在处理。
    box.atomic(function()
        data.clear(id)
        apps:delete(id)
    end)
    data.clear_records(id)
    return { id = id }
end

return store
