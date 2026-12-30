local fio = require("fio")
local utf8 = require("utf8")
local fiber = require("fiber")
local clock = require("clock")
local uuid = require("uuid")
local fs = require("core.fs")
local runtime = require("core.runtime")
local store = require("core.store")
local events = require("core.events")

local projects = {}
-- 仅在项目写入、启动和外部文件刷新时重建索引。授权请求不访问磁盘。
local cache = {}

projects.root = fs.app_root

local function publish(id, entries, stamps, files, checked, validated)
    local old = cache[id]
    local version = fs.version(entries, stamps)
    if old and old.version == version then
        old.checked = checked
        return old
    end
    local project = {
        entries = entries,
        stamps = stamps,
        files = files,
        version = version,
        checked = checked,
        changed = old and old.changed or fiber.cond(),
    }
    -- 磁盘快照供编辑器修复。只有试装成功的文件表才交给运行时。
    if not validated or (old and old.issue) then
        local app = store.get(id)
        if app then
            local _, issue = runtime.check_project(app, files, true)
            project.issue = issue
        end
    end
    cache[id] = project
    if not project.issue then
        runtime.index(id, files)
    end
    if old then
        project.changed:broadcast()
    end
    return project
end

function projects.load(id)
    local root = fs.app_root(id)
    local paths, entries, stamps = fs.scan(root:sub(2, -2))
    local old, files = cache[id], {}
    for _, path in ipairs(entries) do
        local stamp = stamps[path]
        if stamp then
            local relative = path:sub(#root + 1)
            local item = old and old.files[relative]
            if not item or item.stamp ~= stamp then
                item = { stamp = stamp }
                if fio.lstat(paths[path]).size <= 512 * 1024 then
                    local text = fs.read(paths[path])
                    if not text:find("\0", 1, true) and utf8.len(text) then
                        item.text = text
                    end
                end
            end
            files[relative] = item
        end
    end
    return publish(id, entries, stamps, files, clock.monotonic())
end

local function saved(id, path, source)
    local old = cache[id]
    local stat = fio.lstat(path:sub(2))
    if not old or not old.stamps[path] or not stat or not stat:is_reg() then
        return projects.load(id)
    end
    local stamps, files = table.copy(old.stamps), table.copy(old.files)
    stamps[path] = fs.stamp(stat)
    files[path:sub(#fs.app_root(id) + 1)] =
        { stamp = stamps[path], text = #source <= 512 * 1024 and source or nil }
    -- 单文件保存不推迟外部变动的下一次全量检查。
    return publish(id, old.entries, stamps, files, old.checked, true)
end

function projects.unload(id)
    fs.upload_cancel(id)
    if cache[id] then
        cache[id].changed:broadcast()
    end
    cache[id] = nil
    runtime.remove(id)
end

function projects.contains(id, path)
    return cache[id] and cache[id].stamps[path] ~= nil
end

function projects.check(id, changes)
    local project = cache[id] or projects.load(id)
    return runtime.check_change(store.get(id), changes, project.files)
end

local function validate_lua(path, source)
    local id = fs.owner(path)
    if not id or not path:match("%.lua$") then
        return true
    end
    local relative = path:sub(#fs.app_root(id) + 1)
    return projects.check(id, { [relative] = source })
end

local function resolve_paths(id, path, fast)
    if fast and projects.contains(id, path) then
        return fs.indexed_file(path)
    end
    local root = fs.app_root(id)
    return fs.scan(root:sub(2, -2))
end

function projects.snapshot(id, opts)
    opts = opts or {}
    local known = opts.version
    if opts.index_only == true then
        known = nil
    end
    local project = cache[id]
    if opts.watch == true and project and known == project.version then
        -- 仅等待本软件的资源变化，超时复查在工作台外修改的文件。
        project.changed:wait(4)
        project = cache[id]
        if not project then
            return nil, 404, "软件不存在或已删除"
        end
    end
    if not project or clock.monotonic() - project.checked >= 3 then
        project = projects.load(id)
    end
    if known == project.version then
        return { version = known, software = id, watch = true, project_error = project.issue }
    end
    return {
        software = id,
        version = project.version,
        entries = project.entries,
        stamps = project.stamps,
        project_error = project.issue,
    }
end

function projects.read_file(id, path, binary)
    if fs.owner(path) ~= id then
        return nil, 403, "资源不属于当前软件"
    end
    local paths = resolve_paths(id, path, true)
    return fs.open(path, paths, binary == true)
end

function projects.create_entry(id, parent, name, folder, actor)
    if fs.owner(parent) ~= id then
        return nil, 403, "资源不属于当前软件"
    end
    local paths = resolve_paths(id, parent, false)
    local result, status, reason = fs.create(parent, name, folder, paths)
    if result then
        projects.load(id)
        events.add("信息", "资源", "已新建软件资源", actor)
    end
    return result, status, reason
end

function projects.save_file(id, path, source, expected, actor)
    if fs.owner(path) ~= id then
        return nil, 403, "资源不属于当前软件"
    end
    local paths = resolve_paths(id, path, true)
    local result, status, reason = fs.save(path, source, expected, paths, validate_lua)
    local main_path = fs.app_root(id) .. "backend/main.lua"
    if result and result.unchanged then
        if path == main_path then
            result.app = store.get(id)
        end
        return result
    end
    if status == 422 then
        events.add("警告", "项目", "软件源码检查未通过，保留原版本", actor)
    end
    if result then
        saved(id, path, source)
        events.add("信息", "资源", "软件资源文件已保存", actor)
        if path == main_path then
            result.app = store.write(store.get(id))
        end
    end
    return result, status, reason
end

function projects.move_entry(id, path, parent, name, actor)
    if fs.owner(path) ~= id or fs.owner(parent) ~= id then
        return nil, 403, "资源不属于当前软件"
    end
    local paths = resolve_paths(id, path, false)
    local result, status, reason = fs.change("move", path, parent, name, paths, projects.check)
    if result then
        projects.load(id)
        events.add("信息", "资源", "已重命名或移动软件资源", actor)
    end
    return result, status, reason
end

function projects.delete_entry(id, path, actor)
    if fs.owner(path) ~= id then
        return nil, 403, "资源不属于当前软件"
    end
    local paths = resolve_paths(id, path, false)
    local result, status, reason = fs.change("delete", path, nil, nil, paths, projects.check)
    if result then
        projects.load(id)
        events.add("信息", "资源", "已删除软件资源", actor)
    end
    return result, status, reason
end

function projects.upload_chunk(id, request, actor)
    local result, status, reason = fs.upload_receive(id, request, validate_lua)
    if not result or not result.path then
        return result, status, reason
    end
    projects.load(id)
    events.add("信息", "资源", "已上传软件资源文件", actor)
    if result.path == fs.app_root(id) .. "backend/main.lua" then
        result.app = store.write(store.get(id))
    end
    return result
end

local function seed(id)
    local root = "resources/" .. id
    fs.ensure_dir(root)
    fs.copy_tree("templates/ui", root .. "/ui")
    fs.copy_tree("templates/backend", root .. "/backend")
    assert(fio.copyfile("templates/config.lua", root .. "/config.lua"))
    fs.ensure_dir(root .. "/resources")
end

function projects.create(name, options)
    local id = uuid.str()
    local ok, result, status, reason = pcall(function()
        seed(id)
        local project = projects.load(id)
        local valid, issue = runtime.check_project(
            { id = id, name = name, settings = options },
            project.files,
            true
        )
        if not valid then
            return nil, 422, issue
        end
        return store.create(id, name, options)
    end)
    if not ok or not result then
        projects.unload(id)
        fio.rmtree("resources/" .. id)
        if not ok then
            return nil, 422, "创建项目失败 " .. tostring(result)
        end
    end
    return result, status, reason
end

function projects.initialize()
    fs.ensure_dir("resources")
    local paths, templates = fs.scan("templates"), {}
    for path, file in pairs(paths) do
        if fs.template_script(path) then
            templates[path] = fs.read(file)
        end
    end
    assert(runtime.prepare(templates, true))()
end

return projects
