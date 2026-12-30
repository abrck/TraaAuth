local fio = require("fio")
local utf8 = require("utf8")
local data = require("core.data")
local store = {}
local apps
local system_settings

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
                "config.lua",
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

    system_settings = box.space.system_settings
    if not system_settings then
        system_settings = box.schema.space.create("system_settings", {
            engine = "memtx",
            format = {
                { name = "key", type = "string" },
                { name = "value", type = "any" },
            },
        })
    end
    system_settings:create_index("primary", { parts = { "key" }, if_not_exists = true })
    data.initialize()
end

function store.get_brand()
    local row = system_settings and system_settings:get("brand")
    if row and type(row.value) == "string" and row.value:find("%S") then
        return row.value
    end
    return "TraaAuth"
end

function store.set_brand(raw)
    if type(raw) ~= "string" or raw:find("%c") then
        return nil, 400, "品牌名称格式无效"
    end
    local brand = raw:match("^%s*(.-)%s*$")
    local length = utf8.len(brand)
    if not length or length < 1 or length > 96 then
        return nil, 400, "品牌名称需为 1–96 个字符的 UTF-8 文本"
    end
    system_settings:replace({ "brand", brand })
    return { brand = brand }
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
