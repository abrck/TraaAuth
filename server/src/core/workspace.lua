local store = require("core.store")
local tree = require("core.tree")
local index = require("core.projects")
local events = require("core.events")
local files = require("core.files")
local uploads = require("core.uploads")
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

-- 快照、文件读写与导入使用同一份操作清单。权限和路径在选定软件范围后检查。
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

function workspace.handle(request, scope)
    local op = request.op
    if op == "runtime_config" then
        return index.snapshot(scope, request)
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
            events.add("信息", "资源", "软件资源文件已保存")
        else
            workspace.load(scope)
            if op == "create_source" then
                events.add("信息", "资源", "已新建软件资源")
            elseif op == "move_source" then
                events.add("信息", "资源", "已重命名或移动软件资源")
            elseif op == "delete_source" then
                events.add("信息", "资源", "已删除软件资源")
            elseif op == "import_resource" then
                events.add("信息", "资源", "已上传软件资源文件")
            end
        end
        if path == root .. "backend/main.lua" then
            result.app = store.write(store.get(scope))
        end
    end
    return result, status, reason
end

return workspace
