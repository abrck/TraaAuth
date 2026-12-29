local store = require("core.store")
local auth = require("core.auth")
local signals = require("core.signals")
local runtime = require("core.runtime")
local workspace = require("core.workspace")
local projects = require("core.projects")
local events = require("core.events")
local utf8 = require("utf8")
local management = {}

local data_ops = {
    data_list = true,
    data_read = true,
    data_create = true,
    data_save = true,
    data_delete = true,
}

local admin_ops = {
    admin_list = true,
    admin_create = true,
    admin_update = true,
    admin_delete = true,
    admin_change_password = true,
}

local license_actions = {
    licenses = true,
    catalog = true,
    preview_license = true,
    issue = true,
    issue_many = true,
    edit_license = true,
    freeze = true,
    thaw = true,
    ban = true,
    unban = true,
    revoke = true,
    reset_first = true,
    import_preview = true,
    import_cards = true,
    import_text_preview = true,
    import_text = true,
}

local session_actions = {
    devices = true,
    unbind = true,
    disconnect = true,
    client_call = true,
    client_send = true,
    client_result = true,
}

local settings_actions = {
    integration = true,
    policy_defaults = true,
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

local function check_invoke_permission(session, action, input)
    if auth.is_owner(session) then
        return true
    end
    if action == "overview" or action == "dashboard" or action == "dashboard_items" then
        return true
    end
    if license_actions[action] then
        return auth.can(session, "licenses")
    end
    if session_actions[action] then
        return auth.can(session, "sessions")
    end
    if action == "activity" then
        if type(input) == "table" and input.mode == "audit" then
            return auth.can(session, "licenses") or auth.can(session, "sessions")
        end
        return auth.can(session, "sessions")
    end
    if settings_actions[action] then
        return auth.can(session, "settings")
    end
    return false
end

local function is_custom_page_read(scope, request)
    if request.op == "runtime_config" then
        return true
    end
    if request.op == "read_resource" and type(request.path) == "string" then
        local prefix = "/resources/" .. scope .. "/ui/"
        return request.path:sub(1, #prefix) == prefix
    end
    return false
end

-- 两种管理监听器共用这一入口。范围只由已认证连接的请求头提供。
function management.handle(request, scope, session)
    local op = request.op
    local operation = workspace.operations[op]
    if request.id ~= nil and request.id ~= scope then
        return nil, 403, "软件 ID 与管理范围不一致"
    end
    if operation and not scope then
        return nil, 403, "请指定软件 ID"
    end
    if admin_ops[op] then
        if scope then
            return nil, 403, "请从服务器管理成员账号"
        end
        if not session then
            return nil, 401, "请先登录"
        end
        if op == "admin_list" then
            return auth.list_users(session)
        elseif op == "admin_create" then
            return auth.create_user(session, request.input)
        elseif op == "admin_update" then
            return auth.update_user(session, request.input)
        elseif op == "admin_delete" then
            return auth.delete_user(session, request.input)
        elseif op == "admin_change_password" then
            return auth.change_password(session, request.input)
        end
    end
    if op == "server_logs" or op == "database_schema" then
        if scope then
            return nil,
                403,
                op == "server_logs" and "请从服务器查看日志"
                    or "请从服务器查看数据库结构"
        end
        if session and not auth.is_owner(session) then
            return nil, 403, "仅超级管理员可查看此系统信息"
        end
        if op == "server_logs" then
            return events.read(request)
        end
        return store.database_schema()
    end

    local app = scope and store.get(scope)
    if scope and not app then
        return nil, 404, "软件不存在或已删除"
    end
    if scope and session and not auth.can_access_app(session, scope) then
        return nil, 403, "当前账号无权访问该软件"
    end
    if op == "signing_key" then
        return { public_key = require("core.channel").pin }
    end
    if operation then
        if session and not auth.can(session, "resources") and not is_custom_page_read(scope, request) then
            return nil, 403, "当前账号没有资源管理权限"
        end
        return workspace.handle(request, scope)
    end
    if op == "list" then
        if scope then
            return { apps = { app }, software = scope }
        end
        local all = store.list()
        if not session or auth.is_owner(session) then
            return { apps = all }
        end
        local visible = setmetatable({}, { __serialize = "seq" })
        for _, item in ipairs(all) do
            if auth.can_access_app(session, item.id) then
                table.insert(visible, item)
            end
        end
        return { apps = visible }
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
            if session and not auth.can(session, "software_manage") then
                return nil, 403, "当前账号没有创建软件权限"
            end
            local options, reason = runtime.settings(nil, request.settings)
            if not options then
                return nil, 400, reason
            end
            local created, cstatus, creason = projects.create(name, options)
            if created then
                events.add("信息", "软件", "已创建软件「" .. name .. "」")
            end
            return created, cstatus, creason
        end
    end

    if type(request.id) ~= "string" then
        return nil, 400, "缺少软件 ID"
    end
    if op == "actions" then
        return runtime.actions(app)
    end
    if op == "run" then
        if session and not auth.can(session, "resources") then
            return nil, 403, "当前账号没有执行业务脚本权限"
        end
        return run(app, request.input)
    end

    -- 读取修订号到写入之间不让出 fiber，旧编辑器不能覆盖新修订。
    if request.revision ~= app.revision then
        return nil, 409, "软件已更新，请刷新后重试"
    end
    if op == "diagnostics_list" then
        if session and not auth.can(session, "resources") then
            return nil, 403, "当前账号没有查看运行诊断权限"
        end
        if request.input ~= nil and type(request.input) ~= "table" then
            return nil, 400, "缺少操作参数"
        end
        return runtime.diagnostics(app, request.input or {})
    elseif data_ops[op] then
        if session and not auth.can(session, "resources") then
            return nil, 403, "当前账号没有业务数据管理权限"
        end
        if type(request.input) ~= "table" then
            return nil, 400, "缺少操作参数"
        end
        local res, dstatus, dreason = runtime.manage_data(app, op, request.input)
        if res and (op == "data_create" or op == "data_save" or op == "data_delete") then
            events.add("信息", "数据", "软件「" .. app.name .. "」业务数据已更新")
        end
        return res, dstatus, dreason
    elseif op == "invoke" then
        local action, input = request.action, request.input
        if type(input) ~= "table" then
            return nil, 400, "缺少操作参数"
        end
        if session and not check_invoke_permission(session, action, input) then
            return nil, 403, "当前账号没有执行此操作的权限"
        end
        local res, istatus, ireason = runtime.invoke(app, "manage", action, input)
        if res and (action == "issue" or action == "revoke" or action == "ban" or action == "import_text") then
            events.add("信息", "卡密", "软件「" .. app.name .. "」执行了 " .. tostring(action))
        end
        return res, istatus, ireason
    elseif op == "delete" then
        if session and not auth.can(session, "software_manage") then
            return nil, 403, "当前账号没有删除软件权限"
        end
        local deleted_name = app.name
        local result = store.delete(app.id)
        signals.clear(app.id)
        workspace.unload(app.id)
        events.add("信息", "软件", "已删除软件「" .. deleted_name .. "」")
        return result
    elseif op == "edit" then
        if session and not auth.can(session, "settings") then
            return nil, 403, "当前账号没有修改软件设置权限"
        end
        if type(request.settings) ~= "table" then
            return nil, 400, "缺少软件选项"
        end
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
        if saved then
            if reset then
                signals.wake(app.id)
            end
            events.add("信息", "软件", "已更新软件「" .. name .. "」的设置")
        end
        return saved, status, save_reason
    elseif op == "enable" then
        if session and not auth.can(session, "settings") then
            return nil, 403, "当前账号没有启停软件权限"
        end
        if type(request.enabled) ~= "boolean" then
            return nil, 400, "启用状态无效"
        end
        app.enabled = request.enabled
    else
        return nil, 400, "未知操作"
    end
    local saved, status, reason = store.write(app)
    if saved then
        if not app.enabled then
            signals.wake(app.id)
        end
        events.add(
            "信息",
            "软件",
            (app.enabled and "已启用软件「" or "已停用软件「") .. app.name .. "」"
        )
    end
    return saved, status, reason
end

return management
