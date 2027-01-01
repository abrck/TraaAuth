-- 平台软件目录与全局设置存储（applications / system_settings）及内存只读缓存。
local fio = require("fio")
local utf8 = require("utf8")
local schema = require("infra.schema")
local app_kv = require("storage.app_kv")

local apps_store = {}
local apps
local system_settings
local app_cache = {}

local apps_format = {
    { name = "id", type = "string" },
    { name = "name", type = "string" },
    { name = "enabled", type = "boolean" },
    { name = "revision", type = "unsigned" },
    { name = "settings", type = "map" },
}

function apps_store.initialize()
    apps = schema.assert_space("applications", {
        temporary = false,
        format = apps_format,
        indexes = {
            { name = "primary", unique = true, parts = { { 1, "string" } } },
            { name = "name", unique = true, parts = { { 2, "string" } } },
        },
    })
    if apps then
        for _, row in apps:pairs() do
            for _, entry in ipairs({ "backend/main.lua", "config.lua" }) do
                local file = fio.lstat("resources/" .. row.id .. "/" .. entry)
                assert(
                    file and file:is_reg(),
                    "软件项目缺少 " .. entry .. "，请恢复完整项目 " .. row.id
                )
            end
        end
    else
        apps = box.schema.space.create("applications", { engine = "memtx", format = apps_format })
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
    app_cache = {}
    app_kv.initialize()
end

function apps_store.get_brand()
    local row = system_settings and system_settings:get("brand")
    if row and type(row.value) == "string" and row.value:find("%S") then
        return row.value
    end
    return "TraaAuth"
end

function apps_store.set_brand(raw)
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
    return {
        id = row.id,
        name = row.name,
        enabled = row.enabled,
        revision = row.revision,
        settings = row.settings,
    }
end

local function clone_summary(item)
    return {
        id = item.id,
        name = item.name,
        enabled = item.enabled,
        revision = item.revision,
        settings = item.settings,
    }
end

function apps_store.list()
    local result = setmetatable({}, { __serialize = "seq" })
    for _, row in apps.index.name:pairs() do
        table.insert(result, summary(row))
    end
    return result
end

function apps_store.get(id)
    local cached = app_cache[id]
    if cached then
        return clone_summary(cached)
    end
    local row = apps:get(id)
    if not row then
        return nil
    end
    local item = summary(row)
    app_cache[id] = item
    return clone_summary(item)
end

function apps_store.get_readonly(id)
    local cached = app_cache[id]
    if cached then
        return cached
    end
    local row = apps:get(id)
    if not row then
        return nil
    end
    local item = summary(row)
    app_cache[id] = item
    return item
end

function apps_store.create(id, name, settings)
    if apps.index.name:get(name) then
        return nil, 409, "软件名称已存在"
    end
    local row = apps:insert({ id, name, true, 1, settings })
    local item = summary(row)
    app_cache[id] = item
    return clone_summary(item)
end

function apps_store.write(app, reset_live)
    local existing = apps.index.name:get(app.name)
    if existing and existing.id ~= app.id then
        return nil, 409, "软件名称已存在"
    end
    local saved = box.atomic(function()
        if reset_live or not app.enabled then
            app_kv.clear(app.id)
        end
        local row = apps:replace({ app.id, app.name, app.enabled, app.revision + 1, app.settings })
        return summary(row)
    end)
    app_cache[app.id] = saved
    return clone_summary(saved)
end

function apps_store.delete(id)
    app_cache[id] = nil
    box.atomic(function()
        app_kv.clear(id)
        apps:delete(id)
    end)
    app_kv.clear_records(id)
    return { id = id }
end

return apps_store
