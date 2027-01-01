local apps = require("admin.apps_service")

local route = {}

function route.register(listener, http)
    listener:route(
        { path = "/api/apps", method = "GET" },
        http.handle({ auth = "user" }, function(_, ctx)
            return apps.list(ctx.session)
        end)
    )

    listener:route(
        { path = "/api/apps", method = "POST" },
        http.handle({
            auth = "user",
            capability = "software_manage",
            denied_message = "当前账号没有创建软件权限",
            json = 64 * 1024,
        }, function(req, ctx)
            return apps.create(
                ctx.body.name,
                ctx.body.settings,
                ctx.session.username,
                http.client_ip(req)
            )
        end)
    )

    listener:route(
        { path = "/api/apps/:id/diagnostics", method = "GET" },
        http.handle({
            auth = "app",
            capability = "resources",
            denied_message = "当前账号没有查看运行诊断权限",
            revision = "query",
        }, function(_, ctx)
            return apps.diagnostics(ctx.app.id, {}, ctx.revision, ctx.app)
        end)
    )

    listener:route(
        { path = "/api/apps/:id/diagnostics", method = "DELETE" },
        http.handle({
            auth = "app",
            capability = "resources",
            denied_message = "当前账号没有管理运行诊断权限",
        }, function(_, ctx)
            return apps.clear_diagnostics(ctx.app.id, ctx.app)
        end)
    )

    listener:route(
        { path = "/api/apps/:id/invoke/:action", method = "POST" },
        http.handle({
            auth = "app",
            json = 512 * 1024,
            allow_empty = true,
            revision = "query",
        }, function(req, ctx)
            return apps.invoke(ctx.app.id, req:stash("action"), ctx.body, {
                app = ctx.app,
                access_checked = true,
                revision = ctx.revision,
                session = ctx.session,
            })
        end)
    )

    listener:route(
        { path = "/api/apps/:id", method = "GET" },
        http.handle({ auth = "app" }, function(_, ctx)
            return ctx.app
        end)
    )

    listener:route(
        { path = "/api/apps/:id", method = "PUT" },
        http.handle({
            auth = "app",
            capability = "settings",
            denied_message = "当前账号没有修改软件设置权限",
            json = 64 * 1024,
            revision = "body",
        }, function(_, ctx)
            if ctx.revision ~= nil then
                ctx.body.revision = ctx.revision
            end
            return apps.update(ctx.app.id, ctx.body, ctx.session.username, ctx.app)
        end)
    )

    listener:route(
        { path = "/api/apps/:id", method = "DELETE" },
        http.handle({
            auth = "app",
            capability = "software_manage",
            denied_message = "当前账号没有删除软件权限",
            json = 16 * 1024,
            allow_empty = true,
            revision = "body",
        }, function(req, ctx)
            return apps.delete(
                ctx.app.id,
                ctx.revision,
                ctx.session.username,
                http.client_ip(req),
                ctx.app
            )
        end)
    )
end

return route
