local auth = require("core.auth")
local store = require("core.store")
local projects = require("core.projects")

local route = {}

local function require_app_session(http, request, need_resources)
    local session, status, reason = http.authenticate(request)
    if not session then
        return nil, status, reason
    end
    local id = request:stash("id")
    if not store.get(id) then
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
    -- 读取文件内容（无 resources 权限的成员允许读取当前软件 ui/ 下的页面与前端模块）
    listener:route({ path = "/api/apps/:id/files/content", method = "GET" }, function(request)
        return http.reply(function(req)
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
            return projects.read_file(id, path, http.query_bool(req, "binary"))
        end, request)
    end)

    -- 保存文本文件（原文冲突 409、试装校验失败 422）
    listener:route({ path = "/api/apps/:id/files/content", method = "PUT" }, function(request)
        return http.reply(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 512 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return projects.save_file(id, body.path, body.source, body.expected, session.username)
        end, request)
    end)

    -- 移动或重命名文件/目录
    listener:route({ path = "/api/apps/:id/files/move", method = "POST" }, function(request)
        return http.reply(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return projects.move_entry(id, body.path, body.parent, body.name, session.username)
        end, request)
    end)

    -- 分片上传二进制或资源文件
    listener:route({ path = "/api/apps/:id/files/upload", method = "POST" }, function(request)
        return http.reply(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 512 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return projects.upload_chunk(id, body, session.username)
        end, request)
    end)

    -- 获取软件工作区快照（支持 ?version=...&watch=1&index_only=1）
    listener:route({ path = "/api/apps/:id/files", method = "GET" }, function(request)
        return http.reply(function(req)
            local session, id, reason = require_app_session(http, req, false)
            if not session then
                return nil, id, reason
            end
            return projects.snapshot(id, {
                version = req:query_param("version"),
                watch = http.query_bool(req, "watch"),
                index_only = http.query_bool(req, "index_only"),
            })
        end, request)
    end)

    -- 新建文件或目录
    listener:route({ path = "/api/apps/:id/files", method = "POST" }, function(request)
        return http.reply(function(req)
            local session, id, reason = require_app_session(http, req, true)
            if not session then
                return nil, id, reason
            end
            local body, bstatus, breason = http.read_json(req, 32 * 1024)
            if not body then
                return nil, bstatus, breason
            end
            return projects.create_entry(id, body.parent, body.name, body.folder, session.username)
        end, request)
    end)

    -- 删除文件或目录（支持 ?path=... 或 JSON body { path }）
    listener:route({ path = "/api/apps/:id/files", method = "DELETE" }, function(request)
        return http.reply(function(req)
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
            return projects.delete_entry(id, path, session.username)
        end, request)
    end)
end

return route
