local store = require("core.store")
local signals = require("core.signals")
local runtime = require("core.runtime")
local workspace = require("core.workspace")
local projects = require("core.projects")
local events = require("core.events")
local utf8 = require("utf8")
local management = {}
local maintenance_enabled = os.getenv("TRAAUTH_MAINTENANCE") == "1"

local data_ops = {
    data_list = true,
    data_read = true,
    data_create = true,
    data_save = true,
    data_delete = true,
}

local function software_name(value)
    if type(value) ~= "string" or value:find("[%c/\\]") then
        return nil
    end
    local name = value:match("^%s*(.-)%s*$")
    local length = utf8.len(name)
    if not length or length < 1 or length > 64 then
        return nil
    end
    return name
end

local function run(app, input)
    if not app.enabled then
        return nil, 409, "软件已停用"
    end
    if type(input) ~= "string" or #input > 4096 or not utf8.len(input) then
        return nil, 400, "输入必须是 4 KiB 以内的 UTF-8 文本"
    end
    local output, reason = runtime.run(app, input)
    if not output then
        return nil, 422, reason
    end
    return { output = output, revision = app.revision }
end

-- 两种管理监听器共用这一入口。范围只由已认证连接的请求头提供。
function management.handle(request, scope)
    local op = request.op
    local operation = workspace.operations[op]
    if
        request.id ~= nil
        and (request.id ~= scope or scope == "maintenance" or scope == "workbench")
    then
        return nil, 403, "软件 ID 与管理范围不一致"
    end
    if operation and not scope then
        return nil, 403, "请指定工作台、软件或维护范围"
    end
    if scope == "maintenance" and not maintenance_enabled then
        return nil,
            403,
            "此服务器未启用资源维护，请由管理员设置 TRAAUTH_MAINTENANCE=1 并重启服务"
    end
    if op == "server_logs" or op == "database_schema" then
        if scope then
            return nil,
                403,
                op == "server_logs" and "请从服务器工作台查看日志"
                    or "请从服务器工作台查看数据库结构"
        end
        if op == "server_logs" then
            return events.read(request)
        end
        return store.database_schema()
    end
    if scope == "maintenance" then
        return workspace.maintenance(request)
    end
    if scope == "workbench" then
        return workspace.workbench(request)
    end
    local app = scope and store.get(scope)
    if scope and not app then
        return nil, 404, "软件不存在或已删除"
    end
    if op == "signing_key" then
        return { public_key = require("core.channel").pin }
    end
    if operation then
        return workspace.handle(request, scope)
    end
    if op == "list" then
        if scope then
            return { apps = { app }, software = scope }
        end
        return { apps = store.list() }
    end
    if scope and (op == "create" or request.id == nil) then
        return nil, 403, "只能管理当前软件"
    end

    local name
    if op == "create" or op == "edit" then
        name = software_name(request.name)
        if not name then
            return nil,
                400,
                "软件名称需为 1–64 个字符，不能包含斜杠、反斜杠或控制字符"
        end
        if op == "create" then
            local options, reason = runtime.settings(nil, request.settings)
            if not options then
                return nil, 400, reason
            end
            return projects.create(name, options)
        end
    end

    if type(request.id) ~= "string" then
        return nil, 400, "缺少软件 ID"
    end
    if op == "actions" then
        return runtime.actions(app)
    end
    if op == "run" then
        return run(app, request.input)
    end

    -- 读取修订号到写入之间不让出 fiber，旧编辑器不能覆盖新修订。
    if request.revision ~= app.revision then
        return nil, 409, "软件已更新，请刷新后重试"
    end
    if op == "diagnostics_list" then
        if request.input ~= nil and type(request.input) ~= "table" then
            return nil, 400, "缺少操作参数"
        end
        return runtime.diagnostics(app, request.input or {})
    elseif data_ops[op] then
        if type(request.input) ~= "table" then
            return nil, 400, "缺少操作参数"
        end
        return runtime.manage_data(app, op, request.input)
    elseif op == "invoke" then
        local action, input = request.action, request.input
        if type(input) ~= "table" then
            return nil, 400, "缺少操作参数"
        end
        return runtime.invoke(app, "manage", action, input)
    elseif op == "delete" then
        local result = store.delete(app.id)
        signals.wake(app.id)
        workspace.unload(app.id)
        return result
    elseif op == "edit" then
        if type(request.settings) ~= "table" then
            return nil, 400, "缺少软件选项"
        end
        -- 选项按字段合并：页面可以只提交自己负责的一组设置。
        local merged = {}
        for key, value in pairs(app.settings or {}) do
            merged[key] = value
        end
        for key, value in pairs(request.settings) do
            merged[key] = value
        end
        local options, reason, reset = runtime.settings(app.id, merged, app.settings)
        if not options then
            return nil, 400, reason
        end
        app.name, app.settings = name, options
        local saved, status, save_reason = store.write(app, reset)
        if saved and reset then
            signals.wake(app.id)
        end
        return saved, status, save_reason
    elseif op == "enable" then
        if type(request.enabled) ~= "boolean" then
            return nil, 400, "启用状态无效"
        end
        app.enabled = request.enabled
    else
        return nil, 400, "未知操作"
    end
    local saved, status, reason = store.write(app)
    if saved and not app.enabled then
        signals.wake(app.id)
    end
    return saved, status, reason
end

return management
