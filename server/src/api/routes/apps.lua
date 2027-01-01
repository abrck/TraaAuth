local auth = require("admin.auth")
local apps_store = require("storage.apps_store")
local apps = require("admin.apps_service")

local route = {}

local function require_app_access(http, request, opts)
    opts = opts or {}
    local session, status, reason = http.authenticate(request)
    if not session then
        return nil, status, reason
    end
    local id = request:stash("id")
    local app = apps_store.get(id)
    if not app then
        return nil, 404, "软件不存在或已删除"
    end
    if not auth.can_access_app(session, id) then
        return nil, 403, "当前账号无权访问该软件"
    end
    if opts.capability and not auth.can(session, opts.capability) then
        return nil, 403, opts.denied_message or "当前账号没有执行此操作的权限"
    end
    return session, app
end

function route.register(listener, http)
    listener:route(
        { path = "/api/apps", method = "GET" },
        http.handle(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            return apps.list(session)
        end)
    )

    listener:route(
        { path = "/api/apps", method = "POST" },
        http.handle(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            if not auth.can(session, "software_manage") then
                return nil, 403, "当前账号没有创建软件权限"
            end
            local body, bstatus, breason = http.read_json(req, 64 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return apps.create(
                body.name,
                body.settings,
                session.username,
                req.peer and req.peer.host or nil
            )
        end)
    )

    listener:route(
        { path = "/api/apps/:id/diagnostics", method = "GET" },
        http.handle(function(req)
            local session, app, reason = require_app_access(http, req, {
                capability = "resources",
                denied_message = "当前账号没有查看运行诊断权限",
            })
            if not session then
                return nil, app, reason
            end
            local rev, rstatus, rreason = http.parse_revision(req)
            if rstatus then
                return nil, rstatus, rreason
            end
            return apps.diagnostics(app.id, {}, rev, app)
        end)
    )

    listener:route(
        { path = "/api/apps/:id/diagnostics", method = "DELETE" },
        http.handle(function(req)
            local session, app, reason = require_app_access(http, req, {
                capability = "resources",
                denied_message = "当前账号没有管理运行诊断权限",
            })
            if not session then
                return nil, app, reason
            end
            return apps.clear_diagnostics(app.id, app)
        end)
    )

    listener:route(
        { path = "/api/apps/:id/invoke/:action", method = "POST" },
        http.handle(function(req)
            local session, app, reason = require_app_access(http, req)
            if not session then
                return nil, app, reason
            end
            local body, bstatus, breason = http.read_json(req, 512 * 1024, true)
            if not body then
                return nil, bstatus, breason
            end
            local rev, rstatus, rreason = http.parse_revision(req)
            if rstatus then
                return nil, rstatus, rreason
            end
            return apps.invoke(app.id, req:stash("action"), body, {
                app = app,
                access_checked = true,
                revision = rev,
                session = session,
            })
        end)
    )

    listener:route(
        { path = "/api/apps/:id", method = "GET" },
        http.handle(function(req)
            local session, app, reason = require_app_access(http, req)
            if not session then
                return nil, app, reason
            end
            return app
        end)
    )

    listener:route(
        { path = "/api/apps/:id", method = "PUT" },
        http.handle(function(req)
            local session, app, reason = require_app_access(http, req, {
                capability = "settings",
                denied_message = "当前账号没有修改软件设置权限",
            })
            if not session then
                return nil, app, reason
            end
            local body, bstatus, breason = http.read_json(req, 64 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            local rev, rstatus, rreason = http.parse_revision(req, body)
            if rstatus then
                return nil, rstatus, rreason
            end
            if rev ~= nil then
                body.revision = rev
            end
            return apps.update(app.id, body, session.username, app)
        end)
    )

    listener:route(
        { path = "/api/apps/:id", method = "DELETE" },
        http.handle(function(req)
            local session, app, reason = require_app_access(http, req, {
                capability = "software_manage",
                denied_message = "当前账号没有删除软件权限",
            })
            if not session then
                return nil, app, reason
            end
            local body, bstatus, breason = http.read_json(req, 16 * 1024, true)
            if not body then
                return nil, bstatus, breason
            end
            local rev, rstatus, rreason = http.parse_revision(req, body)
            if rstatus then
                return nil, rstatus, rreason
            end
            return apps.delete(
                app.id,
                rev,
                session.username,
                req.peer and req.peer.host or nil,
                app
            )
        end)
    )
end

return route
