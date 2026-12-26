local store = require("core.store")
local tree = require("core.tree")
local index = require("core.projects")
local events = require("core.events")
local workbench = require("core.workbench")
local files = require("core.files")
local uploads = require("core.uploads")
local core_effect = os.getenv("TRAAUTH_REBUILD") == "1" and "rebuild" or "restart"
local workspace = { initialize = index.initialize, load = index.load }
workspace.operations = {
    runtime_config = "read",
    read_resource = "read",
    import_resource = "write",
    create_source = "write",
    save_source = "write",
    move_source = "write",
    delete_source = "write",
}

function workspace.unload(id)
    uploads.cancel(id)
    index.unload(id)
end

-- 快照、文件读写与导入使用同一份操作清单。权限和路径在选定范围后检查。
local function operate(request, id, directory)
    local op, path = request.op, request.path
    if op == "import_resource" then
        return uploads.receive(request, id)
    end
    local paths
    if (op == "read_resource" or op == "save_source") and id and index.contains(id, path) then
        paths = tree.indexed_file(path)
    else
        paths = tree.scan(directory)
    end
    if op == "read_resource" then
        return files.open(path, paths, request.binary == true)
    elseif op == "create_source" then
        return files.create(request, paths)
    elseif op == "save_source" then
        return files.save(request, paths)
    elseif op == "move_source" or op == "delete_source" then
        return files.change(request, paths)
    end
    return nil, 403, "当前工作区不支持此操作"
end

-- 未开启维护时，管理入口不会把请求交给这里。
function workspace.maintenance(request)
    local op = request.op
    if not workspace.operations[op] or op == "import_resource" then
        return nil, 403, "服务器资源维护不支持此操作"
    end
    local paths, entries, stamps = tree.scan(nil, true)
    if op == "runtime_config" then
        if request.index_only == true then
            return { maintenance = true, entries = entries, stamps = stamps }
        end
        local writable_files, locked = {}, {}
        for _, path in ipairs(tree.core_sources) do
            if paths[path] then
                table.insert(writable_files, path)
            end
        end
        for _, path in ipairs(entries) do
            if path:match("^/client/.+") and path:sub(-1) ~= "/" then
                table.insert(writable_files, path)
            end
            if not files.editable(path) or files.protected(path, true) then
                table.insert(locked, path)
            end
        end
        return workbench.attach({
            maintenance = true,
            entries = entries,
            stamps = stamps,
            writable = tree.template_roots,
            writableFiles = writable_files,
            protected = locked,
            coreEffect = core_effect,
        }, files.read_ui_file)
    end
    if op == "read_resource" then
        return files.open(request.path, paths, request.binary == true)
    end
    if op == "create_source" then
        local result, status, reason = files.create(request, paths)
        if result then
            events.add("信息", "维护", "服务器资源已创建")
        end
        return result, status, reason
    end
    if op == "save_source" then
        local core = false
        for _, path in ipairs(tree.core_sources) do
            if path == request.path then
                core = true
                break
            end
        end
        local host = type(request.path) == "string" and request.path:match("^/client/")
        local result, status, reason = files.save(request, paths, host and "host" or core)
        if result then
            result.effect = host and "client_build" or core and core_effect or "new"
            events.add(
                "信息",
                "维护",
                host and "原生宿主源码已保存，需构建并发布桌面包"
                    or core and "服务器核心已保存，需重启或重建后生效"
                    or "服务器模板已保存，仅用于新建软件"
            )
        elseif status == 422 or status == 409 then
            events.add("警告", "维护", "服务器资源保存未通过检查，保留原版本")
        end
        return result, status, reason
    end
    local result, status, reason = files.change(request, paths, true)
    if result then
        events.add(
            "信息",
            "维护",
            request.op == "move_source" and "服务器资源已移动" or "服务器资源已删除"
        )
    end
    return result, status, reason
end

-- 主工作台由已认证的服务器管理员管理，不继承维护或软件数据能力。
function workspace.workbench(request)
    local op = request.op
    if op == "runtime_config" then
        local _, entries, stamps = tree.scan("workbench")
        local version = tree.version(entries, stamps)
        local result = { workbench = true, version = version }
        if request.index_only == true then
            result.entries, result.stamps = entries, stamps
            return result
        end
        if request.version == version then
            return result
        end
        result.entries = entries
        workbench.configure(result, files.read_ui_file)
        return workbench.attach(result, files.read_ui_file)
    end
    local path = op == "create_source" and request.parent or request.path
    if
        not files.within(path, "/workbench/")
        or (op == "move_source" and not files.within(request.parent, "/workbench/"))
    then
        return nil, 403, "请在当前主工作台内操作"
    end
    return operate(request, "workbench", "workbench")
end

function workspace.handle(request, scope)
    local op = request.op
    if op == "runtime_config" then
        local result, status, reason = index.snapshot(scope, request)
        if
            result
            and not request.index_only
            and (result.entries or request.include_commands == true)
        then
            workbench.attach(result, files.read_ui_file)
        end
        return result, status, reason
    end
    local path = op == "create_source" and request.parent or request.path
    if
        files.owner(path) ~= scope or (op == "move_source" and files.owner(request.parent) ~= scope)
    then
        return nil, 403, "资源不属于当前软件"
    end
    local root = index.root(scope)
    local result, status, reason = operate(request, scope, root:sub(2, -2))
    if op == "read_resource" or (op == "import_resource" and not (result and result.path)) then
        return result, status, reason
    end
    if result and result.unchanged then
        if path == root .. "backend/main.lua" then
            result.app = store.get(scope)
        end
        return result
    end
    if op == "save_source" and status == 422 then
        events.add("警告", "项目", "软件源码检查未通过，保留原版本")
    end
    if result then
        if op == "save_source" then
            index.saved(scope, path, request.source)
            events.add("信息", "项目", "软件项目文件已保存")
        else
            workspace.load(scope)
        end
        if path == root .. "backend/main.lua" then
            result.app = store.write(store.get(scope))
        end
    end
    return result, status, reason
end

return workspace
