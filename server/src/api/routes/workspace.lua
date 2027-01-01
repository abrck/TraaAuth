local auth = require("admin.auth")
local apps_store = require("storage.apps_store")
local workspace = require("engine.workspace")

local route = {}

local function require_app_session(http, request, need_resources)
    local session, status, reason = http.authenticate(request)
    if not session then
        return nil, status, reason
    end
    local id = request:stash("id")
    if not apps_store.get_readonly(id) then
        return nil, 404, "软件不存在或已删除"
    end
    if not auth.can_access_app(session, id) then
        return nil, 403, "当前账号无权访问该软件"
    end
    if need_resources and not auth.can(session, "resources") then
        return nil, 403, "当前账号没有资源管理权限"
    end
    return session, id
end

local function is_ui_path(id, path)
    if type(path) ~= "string" then
        return false
    end
    local prefix = "/resources/" .. id .. "/ui/"
    return path:sub(1, #prefix) == prefix
end

function route.register(listener, http)
    listener:route(
        { path = "/api/apps/:id/files/content", method = "GET" },
        http.handle(function(req)
            local session, id, reason = require_app_session(http, req, false)
            if not session then
                return nil, id, reason
            end
            local path = req:query_param("path")
            if type(path) ~= "string" or path == "" then
                return nil, 400, "缺少文件路径"
            end
            if not auth.can(session, "resources") and not is_ui_path(id, path) then
                return nil, 403, "当前账号没有资源管理权限"
            end
            return workspace.read_file(id, path, http.query_bool(req, "binary"))
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files/content", method = "PUT" },
        http.handle(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 512 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return workspace.save_file(id, body.path, body.source, body.expected, session.username)
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files/move", method = "POST" },
        http.handle(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return workspace.move_entry(id, body.path, body.parent, body.name, session.username)
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files/upload", method = "POST" },
        http.handle(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 512 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return workspace.upload_chunk(id, body, session.username)
        end)
    )

    -- 获取软件工作区快照（支持 ?version=...&index_only=1&include_ui=1 一次批量下发 ui/ 文本）
    listener:route(
        { path = "/api/apps/:id/files", method = "GET" },
        http.handle(function(req)
            local session, id, reason = require_app_session(http, req, false)
            if not session then
                return nil, id, reason
            end
            return workspace.snapshot(id, {
                version = req:query_param("version"),
                index_only = http.query_bool(req, "index_only"),
                include_ui = http.query_bool(req, "include_ui"),
            })
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files", method = "POST" },
        http.handle(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return workspace.create_entry(
                id,
                body.parent,
                body.name,
                body.folder,
                session.username
            )
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files", method = "DELETE" },
        http.handle(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local path = req:query_param("path")
            if not path or path == "" then
                local body, bstatus, breason = http.read_json(req, 32 * 1024, true)
                if not body then
                    return nil, bstatus, breason
                end
                path = body.path
            end
            if type(path) ~= "string" or path == "" then
                return nil, 400, "缺少文件路径"
            end
            return workspace.delete_entry(id, path, session.username)
        end)
    )
end

return route
