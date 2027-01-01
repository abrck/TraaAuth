local apps_store = require("storage.apps_store")
local audit = require("storage.audit")
local auth = require("admin.auth")
local gateway = require("realtime.gateway")

local route = {}

local function require_owner(http, request)
    local session, status, reason = http.authenticate(request)
    if not session then
        return nil, status, reason
    end
    if not auth.is_owner(session) then
        return nil, 403, "仅超级管理员可执行此系统操作"
    end
    return session
end

function route.register(listener, http)
    listener:route(
        { path = "/api/system/settings", method = "GET" },
        http.handle(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            return { brand = apps_store.get_brand() }
        end)
    )

    listener:route(
        { path = "/api/system/settings", method = "PUT" },
        http.handle(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 16 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            local saved, sstatus, sreason = apps_store.set_brand(body.brand)
            if saved then
                audit.add(
                    "信息",
                    "系统",
                    "已更新品牌名称为「" .. saved.brand .. "」",
                    session.username
                )
                audit.record("system", "update_brand", {
                    actor = session.username,
                    ip = req.peer and req.peer.host or nil,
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
        http.handle(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local after = http.query_int(req, "after")
            if after == false then
                return nil, 400, "审计日志序号无效"
            end
            local from = http.query_int(req, "from")
            if from == false then
                return nil, 400, "开始时间参数无效"
            end
            local to = http.query_int(req, "to")
            if to == false then
                return nil, 400, "结束时间参数无效"
            end
            local limit = http.query_int(req, "limit")
            if limit == false then
                return nil, 400, "条数限制参数无效（允许 1–1000）"
            end
            return audit.read_audit({
                category = req:query_param("category"),
                actor = req:query_param("actor"),
                after = after,
                from = from,
                to = to,
                limit = limit,
            })
        end)
    )

    listener:route(
        { path = "/api/system/logs", method = "GET" },
        http.handle(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local after = http.query_int(req, "after")
            if after == false then
                return nil, 400, "日志序号无效"
            end
            local started = http.query_int(req, "started")
            return audit.read({ after = after, started = started ~= false and started or nil })
        end)
    )

    listener:route(
        { path = "/api/system/signing-key", method = "GET" },
        http.handle(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            return { public_key = gateway.pin }
        end)
    )

    listener:route(
        { path = "/api/system/admins/password", method = "POST" },
        http.handle(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 16 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return auth.change_password(session, body, req.peer and req.peer.host or nil)
        end)
    )

    listener:route(
        { path = "/api/system/admins", method = "GET" },
        http.handle(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            return auth.list_users(session)
        end)
    )

    listener:route(
        { path = "/api/system/admins", method = "POST" },
        http.handle(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return auth.create_user(session, body, req.peer and req.peer.host or nil)
        end)
    )

    listener:route(
        { path = "/api/system/admins/:username", method = "PUT" },
        http.handle(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            body.username = req:stash("username")
            return auth.update_user(session, body, req.peer and req.peer.host or nil)
        end)
    )

    listener:route(
        { path = "/api/system/admins/:username", method = "DELETE" },
        http.handle(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            return auth.delete_user(
                session,
                { username = req:stash("username") },
                req.peer and req.peer.host or nil
            )
        end)
    )
end

return route
