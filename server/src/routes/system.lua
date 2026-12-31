local store = require("core.store")
local auth = require("core.auth")
local events = require("core.events")
local channel = require("core.channel")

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
    -- 系统全局设置
    listener:route({ path = "/api/system/settings", method = "GET" }, function(request)
        return http.reply(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            return { brand = store.get_brand() }
        end, request)
    end)

    listener:route({ path = "/api/system/settings", method = "PUT" }, function(request)
        return http.reply(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 16 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            local saved, sstatus, sreason = store.set_brand(body.brand)
            if saved then
                events.add(
                    "信息",
                    "系统",
                    "已更新品牌名称为「" .. saved.brand .. "」",
                    session.username
                )
                events.audit("system", "update_brand", {
                    actor = session.username,
                    ip = req.peer and req.peer.host or nil,
                    target = "brand",
                    result = "success",
                    detail = saved.brand,
                })
            end
            return saved, sstatus, sreason
        end, request)
    end)

    -- 结构化安全审计日志
    listener:route({ path = "/api/system/audit", method = "GET" }, function(request)
        return http.reply(function(req)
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
            return events.read_audit({
                category = req:query_param("category"),
                actor = req:query_param("actor"),
                after = after,
                from = from,
                to = to,
                limit = limit,
            })
        end, request)
    end)

    -- 系统事件日志
    listener:route({ path = "/api/system/logs", method = "GET" }, function(request)
        return http.reply(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local after = http.query_int(req, "after")
            if after == false then
                return nil, 400, "日志序号无效"
            end
            local started = http.query_int(req, "started")
            return events.read({ after = after, started = started ~= false and started or nil })
        end, request)
    end)

    -- 服务端公开签名公钥
    listener:route({ path = "/api/system/signing-key", method = "GET" }, function(request)
        return http.reply(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            return { public_key = channel.pin }
        end, request)
    end)

    -- 管理员账号（静态路径 /password 必须在 /:username 之前注册）
    listener:route({ path = "/api/system/admins/password", method = "POST" }, function(request)
        return http.reply(function(req)
            local session, status, reason = http.authenticate(req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 16 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            local ip = req.peer and req.peer.host or nil
            return auth.change_password(session, body, ip)
        end, request)
    end)

    listener:route({ path = "/api/system/admins", method = "GET" }, function(request)
        return http.reply(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            return auth.list_users(session)
        end, request)
    end)

    listener:route({ path = "/api/system/admins", method = "POST" }, function(request)
        return http.reply(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            local ip = req.peer and req.peer.host or nil
            return auth.create_user(session, body, ip)
        end, request)
    end)

    listener:route({ path = "/api/system/admins/:username", method = "PUT" }, function(request)
        return http.reply(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            body.username = req:stash("username")
            local ip = req.peer and req.peer.host or nil
            return auth.update_user(session, body, ip)
        end, request)
    end)

    listener:route({ path = "/api/system/admins/:username", method = "DELETE" }, function(request)
        return http.reply(function(req)
            local session, status, reason = require_owner(http, req)
            if not session then
                return nil, status, reason
            end
            local ip = req.peer and req.peer.host or nil
            return auth.delete_user(session, { username = req:stash("username") }, ip)
        end, request)
    end)
end

return route
