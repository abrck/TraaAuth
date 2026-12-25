local store = require("core.store")
local runtime = require("core.runtime")
local utf8 = require("utf8")
local apps = {}

local workspace = require("core.workspace")

function apps.load_projects()
    for _, app in ipairs(store.list()) do
        workspace.load(app.id)
    end
end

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

local function dispatch(id, scope, action, input, client, session)
    local app = store.get(id)
    if not app then
        return nil, 404, "软件不存在"
    end
    if not app.enabled then
        return nil, 403, "软件已停用"
    end
    return runtime.invoke(app, scope, action, input, client, session)
end

function apps.public(id, action, input, client, session)
    return dispatch(id, "public", action, input, client, session)
end

function apps.close(id, session, client)
    return dispatch(id, "internal", "close", {}, client, session)
end

function apps.push(id, session, client)
    return dispatch(id, "internal", "push", {}, client, session)
end

function apps.next_event(id, session, client)
    while true do
        local result, status, reason = apps.push(id, session, client)
        if not result or not result.wait then
            return result, status, reason
        end
        if not runtime.wait(id, result.watch, result.wait) then
            return nil, 409, "会话已在等待消息"
        end
    end
end

function apps.handle(request, scope)
    local op = request.op
    local app = scope and store.get(scope)
    if scope and not app then
        return nil, 404, "软件不存在或已删除"
    end
    if op == "signing_key" then
        return { public_key = require("core.channel").pin }
    end
    if
        op == "workspace"
        or op == "import_resource"
        or op == "read_resource"
        or op == "create_source"
        or op == "save_source"
        or op == "move_source"
        or op == "delete_source"
    then
        return workspace.handle(request, scope)
    end
    if op == "list" then
        if scope then
            return { apps = { app }, software = scope }
        end
        return { apps = store.list() }
    end
    if scope and (op == "create" or request.id ~= scope) then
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
            return workspace.create_project(name, options)
        end
    end

    if type(request.id) ~= "string" then
        return nil, 400, "缺少软件 ID"
    end
    app = app or store.get(request.id)
    if not app then
        return nil, 404, "软件不存在或已删除"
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
        if not scope then
            return nil, 403, "请先进入软件"
        end
        if request.input ~= nil and type(request.input) ~= "table" then
            return nil, 400, "缺少操作参数"
        end
        return runtime.diagnostics(app, request.input or {})
    elseif
        op == "data_list"
        or op == "data_read"
        or op == "data_create"
        or op == "data_save"
        or op == "data_delete"
    then
        if not scope then
            return nil, 403, "请先进入软件"
        end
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
        runtime.wake(app.id)
        workspace.unload(app.id)
        return result
    elseif op == "edit" then
        if request.settings == nil then
            return nil, 400, "缺少软件选项"
        end
        local options, reason, reset = runtime.settings(app.id, request.settings, app.settings)
        if not options then
            return nil, 400, reason
        end
        app.name, app.settings = name, options
        local saved, status, save_reason = store.write(app, reset)
        if saved and reset then
            runtime.wake(app.id)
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
        runtime.wake(app.id)
    end
    return saved, status, reason
end

return apps
