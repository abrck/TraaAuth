local apps_store = require("storage.apps_store")
local audit = require("storage.audit")
local auth = require("admin.auth")
local gateway = require("realtime.gateway")

local route = {}

function route.register(listener, http)
    listener:route(
        { path = "/api/system/settings", method = "GET" },
        http.handle({ auth = "user" }, function()
            return { brand = apps_store.get_brand() }
        end)
    )

    listener:route(
        { path = "/api/system/settings", method = "PUT" },
        http.handle({ auth = "owner", json = 16 * 1024 }, function(req, ctx)
            local saved, sstatus, sreason = apps_store.set_brand(ctx.body.brand)
            if saved then
                audit.add(
                    "信息",
                    "系统",
                    "已更新品牌名称为「" .. saved.brand .. "」",
                    ctx.session.username
                )
                audit.record("system", "update_brand", {
                    actor = ctx.session.username,
                    ip = http.client_ip(req),
                    target = "brand",
                    result = "success",
                    detail = saved.brand,
                })
            end
            return saved, sstatus, sreason
        end)
    )

    listener:route(
        { path = "/api/system/audit", method = "GET" },
        http.handle({ auth = "owner" }, function(req)
            return audit.read_audit({
                category = req:query_param("category"),
                actor = req:query_param("actor"),
                after = http.query_int(req, "after"),
                from = http.query_int(req, "from"),
                to = http.query_int(req, "to"),
                limit = http.query_int(req, "limit"),
            })
        end)
    )

    listener:route(
        { path = "/api/system/logs", method = "GET" },
        http.handle({ auth = "owner" }, function(req)
            local started = http.query_int(req, "started")
            return audit.read({
                after = http.query_int(req, "after"),
                started = started ~= false and started or nil,
            })
        end)
    )

    listener:route(
        { path = "/api/system/signing-key", method = "GET" },
        http.handle({ auth = "user" }, function()
            return { public_key = gateway.pin }
        end)
    )

    listener:route(
        { path = "/api/system/admins/password", method = "POST" },
        http.handle({ auth = "user", json = 16 * 1024 }, function(req, ctx)
            return auth.change_password(ctx.session, ctx.body, http.client_ip(req))
        end)
    )

    listener:route(
        { path = "/api/system/admins", method = "GET" },
        http.handle({ auth = "owner" }, function(_, ctx)
            return auth.list_users(ctx.session)
        end)
    )

    listener:route(
        { path = "/api/system/admins", method = "POST" },
        http.handle({ auth = "owner", json = 32 * 1024 }, function(req, ctx)
            return auth.create_user(ctx.session, ctx.body, http.client_ip(req))
        end)
    )

    listener:route(
        { path = "/api/system/admins/:username", method = "PUT" },
        http.handle({ auth = "owner", json = 32 * 1024 }, function(req, ctx)
            ctx.body.username = req:stash("username")
            return auth.update_user(ctx.session, ctx.body, http.client_ip(req))
        end)
    )

    listener:route(
        { path = "/api/system/admins/:username", method = "DELETE" },
        http.handle({ auth = "owner" }, function(req, ctx)
            return auth.delete_user(
                ctx.session,
                { username = req:stash("username") },
                http.client_ip(req)
            )
        end)
    )
end

return route
