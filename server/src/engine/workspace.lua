-- 软件项目工作区管理：模板复制、内存文件索引、批量 UI 源码快照、热校验与原子切换。
local fio = require("fio")
local utf8 = require("utf8")
local clock = require("clock")
local uuid = require("uuid")
local schema = require("infra.schema")
local files = require("engine.files")
local runtime = require("engine.runtime")
local apps_store = require("storage.apps_store")
local audit = require("storage.audit")

local workspace = {}
local cache = {}

function workspace.verify_entries(id)
    local root = files.app_root(id):sub(2)
    for _, entry in ipairs({ "backend/main.lua", "config.lua" }) do
        local file = fio.lstat(root .. entry)
        assert(
            file and file:is_reg(),
            "软件项目缺少 " .. entry .. "，请恢复完整项目 " .. id
        )
    end
end

local function ensure_owner(id, path, path2)
    if files.owner(path) ~= id or (path2 ~= nil and files.owner(path2) ~= id) then
        return nil, 403, "资源不属于当前软件"
    end
    return true
end

local function publish(id, entries, stamps, loaded_files, checked, validated)
    local old = cache[id]
    local version = files.version(entries, stamps)
    if old and old.version == version then
        old.checked = checked
        return old
    end
    local project = {
        entries = entries,
        stamps = stamps,
        files = loaded_files,
        version = version,
        checked = checked,
    }
    if not validated or (old and old.issue) then
        local app = apps_store.get(id)
        if app then
            local _, issue = runtime.check_project(app, loaded_files, true)
            project.issue = issue
        end
    end
    cache[id] = project
    if not project.issue then
        runtime.index(id, loaded_files)
    end
    return project
end

function workspace.load(id)
    local root = files.app_root(id)
    local paths, entries, stamps, sizes = files.scan(root:sub(2, -2))
    local old, loaded_files = cache[id], {}
    for _, path in ipairs(entries) do
        local stamp = stamps[path]
        if stamp then
            local relative = path:sub(#root + 1)
            local item = old and old.files[relative]
            if not item or item.stamp ~= stamp then
                item = { stamp = stamp }
                local size = sizes[path] or 0
                if size <= 512 * 1024 then
                    local text = files.read(paths[path], size)
                    if not text:find("\0", 1, true) and utf8.len(text) then
                        item.text = text
                    end
                end
            end
            loaded_files[relative] = item
        end
    end
    return publish(id, entries, stamps, loaded_files, clock.monotonic())
end

local function saved(id, path, source)
    local old = cache[id]
    local stat = fio.lstat(path:sub(2))
    if not old or not old.stamps[path] or not stat or not stat:is_reg() then
        return workspace.load(id)
    end
    local stamps, next_files = table.copy(old.stamps), table.copy(old.files)
    stamps[path] = files.stamp(stat)
    next_files[path:sub(#files.app_root(id) + 1)] =
        { stamp = stamps[path], text = #source <= 512 * 1024 and source or nil }
    return publish(id, old.entries, stamps, next_files, old.checked, true)
end

function workspace.unload(id)
    files.upload_cancel(id)
    cache[id] = nil
    runtime.remove(id)
end

local function contains(id, path)
    return cache[id] and cache[id].stamps[path] ~= nil
end

local function check_change(id, changes)
    local project = cache[id] or workspace.load(id)
    return runtime.check_change(apps_store.get(id), changes, project.files)
end

local function validate_lua(path, source)
    local id = files.owner(path)
    if not id or not string.endswith(path, ".lua") then
        return true
    end
    local relative = path:sub(#files.app_root(id) + 1)
    return check_change(id, { [relative] = source })
end

local function resolve_paths(id, path, fast)
    if fast and contains(id, path) then
        return files.indexed_file(path)
    end
    local root = files.app_root(id)
    return files.scan(root:sub(2, -2))
end

local function collect_ui_files(project)
    local ui_files = schema.map()
    for relative, item in pairs(project.files or {}) do
        if string.startswith(relative, "ui/") and type(item.text) == "string" then
            ui_files[relative] = item.text
        end
    end
    return ui_files
end

function workspace.snapshot(id, opts)
    opts = opts or {}
    local known = opts.include_ui == true and nil or opts.version
    local project = cache[id]
    if not project or clock.monotonic() - project.checked >= 3 then
        project = workspace.load(id)
    end
    if known == project.version then
        return { version = known, software = id, project_error = project.issue }
    end
    local out = {
        software = id,
        version = project.version,
        entries = project.entries,
        stamps = project.stamps,
        project_error = project.issue,
    }
    if opts.include_ui == true then
        out.ui_files = collect_ui_files(project)
    end
    return out
end

function workspace.read_file(id, path, binary)
    local ok, status, reason = ensure_owner(id, path)
    if not ok then
        return nil, status, reason
    end
    local paths = resolve_paths(id, path, true)
    return files.open(path, paths, binary == true)
end

function workspace.create_entry(id, parent, name, folder, actor)
    local ok, status, reason = ensure_owner(id, parent)
    if not ok then
        return nil, status, reason
    end
    local paths = resolve_paths(id, parent, false)
    local result, cstatus, creason = files.create(parent, name, folder, paths)
    if result then
        workspace.load(id)
        audit.add("信息", "资源", "已新建软件资源", actor)
    end
    return result, cstatus, creason
end

function workspace.save_file(id, path, source, expected, actor)
    local ok, ostatus, oreason = ensure_owner(id, path)
    if not ok then
        return nil, ostatus, oreason
    end
    local paths = resolve_paths(id, path, true)
    local result, status, reason = files.save(path, source, expected, paths, validate_lua)
    local main_path = files.app_root(id) .. "backend/main.lua"
    if result and result.unchanged then
        if path == main_path then
            result.app = apps_store.get(id)
        end
        return result
    end
    if status == 422 then
        audit.add("警告", "项目", "软件源码检查未通过，保留原版本", actor)
    end
    if result then
        saved(id, path, source)
        audit.add("信息", "资源", "软件资源文件已保存", actor)
        if path == main_path then
            result.app = apps_store.write(apps_store.get(id))
        end
    end
    return result, status, reason
end

function workspace.move_entry(id, path, parent, name, actor)
    local ok, status, reason = ensure_owner(id, path, parent)
    if not ok then
        return nil, status, reason
    end
    local paths = resolve_paths(id, path, false)
    local result, mstatus, mreason = files.change("move", path, parent, name, paths, check_change)
    if result then
        workspace.load(id)
        audit.add("信息", "资源", "已重命名或移动软件资源", actor)
    end
    return result, mstatus, mreason
end

function workspace.delete_entry(id, path, actor)
    local ok, status, reason = ensure_owner(id, path)
    if not ok then
        return nil, status, reason
    end
    local paths = resolve_paths(id, path, false)
    local result, dstatus, dreason = files.change("delete", path, nil, nil, paths, check_change)
    if result then
        workspace.load(id)
        audit.add("信息", "资源", "已删除软件资源", actor)
    end
    return result, dstatus, dreason
end

function workspace.upload_chunk(id, request, actor)
    local result, status, reason = files.upload_receive(id, request, validate_lua)
    if not result or not result.path then
        return result, status, reason
    end
    workspace.load(id)
    audit.add("信息", "资源", "已上传软件资源文件", actor)
    if result.path == files.app_root(id) .. "backend/main.lua" then
        result.app = apps_store.write(apps_store.get(id))
    end
    return result
end

local function seed(id)
    local root = "resources/" .. id
    files.ensure_dir(root)
    files.copy_tree("templates/ui", root .. "/ui")
    files.copy_tree("templates/backend", root .. "/backend")
    assert(fio.copyfile("templates/config.lua", root .. "/config.lua"))
    files.ensure_dir(root .. "/resources")
end

function workspace.create(name, options)
    local id = uuid.str()
    local ok, result, status, reason = pcall(function()
        seed(id)
        local project = workspace.load(id)
        local valid, issue =
            runtime.check_project({ id = id, name = name, settings = options }, project.files, true)
        if not valid then
            return nil, 422, issue
        end
        return apps_store.create(id, name, options)
    end)
    if not ok or not result then
        workspace.unload(id)
        fio.rmtree("resources/" .. id)
        if not ok then
            return nil, 422, "创建项目失败 " .. tostring(result)
        end
    end
    return result, status, reason
end

function workspace.initialize()
    files.ensure_dir("resources")
    local paths, template_files = files.scan("templates"), {}
    for path, file in pairs(paths) do
        if files.template_script(path) then
            template_files[path] = files.read(file)
        end
    end
    assert(runtime.prepare(template_files, true))()
end

return workspace
