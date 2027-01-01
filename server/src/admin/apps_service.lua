-- 软件生命周期管理服务、声明式动作鉴权及业务派发入口。
local utf8 = require("utf8")
local apps_store = require("storage.apps_store")
local audit = require("storage.audit")
local auth = require("admin.auth")
local runtime = require("engine.runtime")
local workspace = require("engine.workspace")
local session_bus = require("realtime.session_bus")

local apps = {}

local function valid_software_name(value)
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

local function check_revision(app, revision)
    if revision ~= nil and revision ~= app.revision then
        return nil, 409, "软件已更新，请刷新后重试"
    end
    return true
end

function apps.load_projects()
    for _, app in ipairs(apps_store.list()) do
        workspace.load(app.id)
    end
end

function apps.list(session)
    local all = apps_store.list()
    if not session or auth.is_owner(session) then
        return { apps = all }
    end
    local visible = setmetatable({}, { __serialize = "seq" })
    for _, item in ipairs(all) do
        if auth.can_access_app(session, item.id) then
            visible[#visible + 1] = item
        end
    end
    return { apps = visible }
end

function apps.get(id)
    if type(id) ~= "string" or id == "" then
        return nil, 400, "缺少软件 ID"
    end
    local app = apps_store.get(id)
    if not app then
        return nil, 404, "软件不存在或已删除"
    end
    return app
end

function apps.create(name_raw, settings, actor, ip)
    local name = valid_software_name(name_raw)
    if not name then
        return nil,
            400,
            "软件名称需为 1–64 个字符，不能包含斜杠、反斜杠或控制字符"
    end
    local options, reason = runtime.settings(nil, settings)
    if not options then
        return nil, 400, reason
    end
    local created, status, creason = workspace.create(name, options)
    if created then
        audit.add("信息", "软件", "已创建软件「" .. name .. "」", actor)
        audit.record("app", "create", {
            actor = actor,
            ip = ip,
            target = created.id,
            result = "success",
            detail = name,
        })
    end
    return created, status, creason
end

local function resolve_app(id, preloaded_app)
    if preloaded_app then
        return preloaded_app
    end
    return apps.get(id)
end

function apps.update(id, fields, actor, preloaded_app)
    if type(fields) ~= "table" then
        return nil, 400, "缺少更新参数"
    end
    local app, status, reason = resolve_app(id, preloaded_app)
    if not app then
        return nil, status, reason
    end
    local rev_ok, rev_status, rev_reason = check_revision(app, fields.revision)
    if not rev_ok then
        return nil, rev_status, rev_reason
    end
    if fields.name == nil and fields.settings == nil and fields.enabled == nil then
        return nil, 400, "请至少提供名称、选项或启用状态之一"
    end
    local changed_name_or_settings = false
    local reset = false
    if fields.name ~= nil then
        local name = valid_software_name(fields.name)
        if not name then
            return nil,
                400,
                "软件名称需为 1–64 个字符，不能包含斜杠、反斜杠或控制字符"
        end
        app.name = name
        changed_name_or_settings = true
    end
    if fields.settings ~= nil then
        if type(fields.settings) ~= "table" then
            return nil, 400, "缺少软件选项"
        end
        local merged = {}
        for key, value in pairs(app.settings or {}) do
            merged[key] = value
        end
        for key, value in pairs(fields.settings) do
            merged[key] = value
        end
        local options, err, should_reset = runtime.settings(app.id, merged, app.settings)
        if not options then
            return nil, 400, err
        end
        app.settings = options
        reset = should_reset == true
        changed_name_or_settings = true
    end
    local enabled_changed = false
    if fields.enabled ~= nil then
        if type(fields.enabled) ~= "boolean" then
            return nil, 400, "启用状态无效"
        end
        enabled_changed = (app.enabled ~= fields.enabled)
        app.enabled = fields.enabled
    end
    local saved, wstatus, wreason = apps_store.write(app, reset)
    if saved then
        if reset or not app.enabled then
            session_bus.wake(app.id)
        end
        if changed_name_or_settings then
            audit.add("信息", "软件", "已更新软件「" .. app.name .. "」的设置", actor)
        elseif enabled_changed then
            audit.add(
                "信息",
                "软件",
                (app.enabled and "已启用软件「" or "已停用软件「") .. app.name .. "」",
                actor
            )
        end
    end
    return saved, wstatus, wreason
end

function apps.delete(id, revision, actor, ip, preloaded_app)
    local app, status, reason = resolve_app(id, preloaded_app)
    if not app then
        return nil, status, reason
    end
    local rev_ok, rev_status, rev_reason = check_revision(app, revision)
    if not rev_ok then
        return nil, rev_status, rev_reason
    end
    local deleted_name = app.name
    local result = apps_store.delete(app.id)
    session_bus.clear(app.id)
    workspace.unload(app.id)
    audit.add("信息", "软件", "已删除软件「" .. deleted_name .. "」", actor)
    audit.record("app", "delete", {
        actor = actor,
        ip = ip,
        target = app.id,
        result = "success",
        detail = deleted_name,
    })
    return result
end

function apps.can_invoke(app, session, action)
    if not session or auth.is_owner(session) then
        return true
    end
    local perm = runtime.action_permission(app, action)
    if perm == "public" then
        return true
    end
    if perm == nil or perm == "owner" then
        return false
    end
    if perm == "licenses_or_sessions" then
        return auth.can(session, "licenses") or auth.can(session, "sessions")
    end
    if type(perm) == "string" then
        return auth.can(session, perm)
    end
    if type(perm) == "table" then
        for _, cap in ipairs(perm) do
            if auth.can(session, cap) then
                return true
            end
        end
    end
    return false
end

function apps.invoke(id, action, input, opts)
    opts = opts or {}
    local app, status, reason = resolve_app(id, opts.app)
    if not app then
        return nil, status, reason
    end
    local session = opts.session
    if session then
        if not opts.access_checked and not auth.can_access_app(session, app.id) then
            return nil, 403, "当前账号无权访问该软件"
        end
        if not apps.can_invoke(app, session, action) then
            return nil, 403, "当前账号没有执行此操作的权限"
        end
    end
    local rev_ok, rev_status, rev_reason = check_revision(app, opts.revision)
    if not rev_ok then
        return nil, rev_status, rev_reason
    end
    if type(input) ~= "table" then
        return nil, 400, "缺少操作参数"
    end
    local operator = session
            and {
                id = session.user_id,
                username = session.username,
                role = session.role,
            }
        or nil
    return runtime.invoke(app, "manage", action, input, nil, nil, operator)
end

function apps.diagnostics(id, input, revision, preloaded_app)
    local app, status, reason = resolve_app(id, preloaded_app)
    if not app then
        return nil, status, reason
    end
    local rev_ok, rev_status, rev_reason = check_revision(app, revision)
    if not rev_ok then
        return nil, rev_status, rev_reason
    end
    if input ~= nil and type(input) ~= "table" then
        return nil, 400, "缺少操作参数"
    end
    return runtime.diagnostics(app, input or {})
end

function apps.clear_diagnostics(id, preloaded_app)
    local app, status, reason = resolve_app(id, preloaded_app)
    if not app then
        return nil, status, reason
    end
    return runtime.clear_diagnostics(app)
end

local function dispatch(id, scope, action, input, client, session, opts)
    local app = apps_store.get_readonly(id)
    if not app then
        return nil, 404, "软件不存在"
    end
    if not app.enabled then
        return nil, 403, "软件已停用"
    end
    return runtime.invoke(app, scope, action, input, client, session, nil, opts)
end

function apps.public(id, action, input, client, session, opts)
    return dispatch(id, "public", action, input, client, session, opts)
end

function apps.close(id, session, client)
    return dispatch(id, "internal", "close", {}, client, session)
end

function apps.push(id, session, client)
    return dispatch(id, "internal", "push", {}, client, session)
end

local function await(id, watch, resumed)
    while type(resumed) == "number" do
        resumed = session_bus.wait(id, watch, resumed)
        if resumed == false then
            break
        end
    end
    return resumed
end

function apps.next_event(id, session, client, follow)
    if follow then
        if await(id, follow.watch, session_bus.wait(id, follow.watch, follow.wait)) == false then
            return nil, 409, "会话已在等待消息"
        end
    end
    while true do
        local result, status, reason = apps.push(id, session, client)
        if not result or not result.wait then
            return result, status, reason
        end
        if await(id, result.watch, session_bus.wait(id, result.watch, result.wait)) == false then
            return nil, 409, "会话已在等待消息"
        end
    end
end

return apps
