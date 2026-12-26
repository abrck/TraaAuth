local fio = require("fio")
local utf8 = require("utf8")
local fiber = require("fiber")
local tree = require("core.tree")
local workbench = require("core.workbench")
local runtime = require("core.runtime")
local store = require("core.store")
local uuid = require("uuid")
local index = {}

function index.root(id)
    return "/resources/" .. id .. "/"
end

-- 仅在项目写入、启动和外部文件刷新时重建索引。授权请求不访问磁盘。
local projects = {}
local clock = require("clock")

local function publish(id, entries, stamps, files, checked, validated)
    local old = projects[id]
    local version = tree.version(entries, stamps)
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
        previous = old and old.version,
        previous_stamps = old and old.stamps,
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
    projects[id] = project
    if not project.issue then
        runtime.index(id, files)
    end
    if old then
        project.changed:broadcast()
    end
    return project
end

function index.load(id)
    local root = index.root(id)
    local paths, entries, stamps = tree.scan(root:sub(2, -2))
    local old, files = projects[id], {}
    for _, path in ipairs(entries) do
        local stamp = stamps[path]
        if stamp then
            local relative = path:sub(#root + 1)
            local item = old and old.files[relative]
            if not item or item.stamp ~= stamp then
                item = { stamp = stamp }
                if fio.lstat(paths[path]).size <= 512 * 1024 then
                    local text = tree.read(paths[path])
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

function index.saved(id, path, source)
    local old = projects[id]
    local stat = fio.lstat(path:sub(2))
    if not old or not old.stamps[path] or not stat or not stat:is_reg() then
        return index.load(id)
    end
    local stamps, files = table.copy(old.stamps), table.copy(old.files)
    stamps[path] = tree.stamp(stat)
    files[path:sub(#index.root(id) + 1)] =
        { stamp = stamps[path], text = #source <= 512 * 1024 and source or nil }
    -- 单文件保存不推迟外部变动的下一次全量检查。
    return publish(id, old.entries, stamps, files, old.checked, true)
end

function index.unload(id)
    if projects[id] then
        projects[id].changed:broadcast()
    end
    projects[id] = nil
    runtime.remove(id)
end

function index.snapshot(scope, request)
    local known = request.version
    if request.index_only == true then
        known = nil
    end
    local root, project = index.root(scope), projects[scope]
    if request.watch == true and project and known == project.version then
        -- 仅等待本软件的资源变化，超时复查在工作台外修改的文件。
        project.changed:wait(4)
        project = projects[scope]
        if not project then
            return nil, 404, "软件不存在或已删除"
        end
    end
    if not project or clock.monotonic() - project.checked >= 3 then
        project = index.load(scope)
    end
    if known == project.version then
        return { version = known, software = scope, watch = true, project_error = project.issue }
    end
    local delta = request.incremental == true and known ~= nil and project.previous == known
    local result = {
        software = scope,
        version = project.version,
        entries = project.entries,
        project_error = project.issue,
    }
    if request.index_only == true then
        result.stamps = project.stamps
        return result
    end
    return workbench.configure(result, function(path)
        local item = project.files[path:sub(#root + 1)]
        return item and item.text
    end, root, project.stamps, delta and project.previous_stamps or nil)
end

function index.contains(id, path)
    return projects[id] and projects[id].stamps[path] ~= nil
end

function index.check(id, changes)
    local project = projects[id] or index.load(id)
    return runtime.check_change(store.get(id), changes, project.files)
end

local function ensure_directory(path)
    local stat = fio.lstat(path)
    if stat then
        assert(stat:is_dir(), "项目目录已被占用 " .. path)
    else
        assert(fio.mkdir(path))
    end
end

local function seed(id)
    local root = "resources/" .. id
    ensure_directory(root)
    local function copy_tree(from, to)
        ensure_directory(to)
        for _, name in ipairs(assert(fio.listdir(from))) do
            local path, dest = from .. "/" .. name, to .. "/" .. name
            local stat = assert(fio.lstat(path))
            if not tree.hidden(name) then
                if stat:is_dir() then
                    copy_tree(path, dest)
                elseif stat:is_reg() and not fio.lstat(dest) then
                    assert(fio.copyfile(path, dest))
                end
            end
        end
    end
    for _, name in ipairs({ "ui", "backend", "config" }) do
        copy_tree("templates/" .. name, root .. "/" .. name)
    end
    ensure_directory(root .. "/resources")
end

function index.create(name, options)
    local id = uuid.str()
    local ok, result, status, reason = pcall(function()
        seed(id)
        index.load(id)
        local valid, issue = runtime.run({ id = id, name = name, settings = options }, "")
        if not valid then
            return nil, 422, issue
        end
        return store.create(id, name, options)
    end)
    if not ok or not result then
        index.unload(id)
        fio.rmtree("resources/" .. id)
        if not ok then
            return nil, 422, "创建项目失败 " .. tostring(result)
        end
    end
    return result, status, reason
end

function index.initialize()
    ensure_directory("resources")
    ensure_directory("workbench/resources")
    local paths, templates = tree.scan("templates"), {}
    for path, file in pairs(paths) do
        if tree.template_script(path) then
            templates[path] = tree.read(file)
        end
    end
    assert(runtime.prepare(templates, true))()
end

return index
