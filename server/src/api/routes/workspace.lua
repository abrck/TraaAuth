local auth = require("admin.auth")
local files = require("engine.files")
local workspace = require("engine.workspace")

local route = {}
local startswith = rawget(string, "startswith")

local function is_ui_path(id, path)
    return type(path) == "string" and startswith(path, files.app_root(id) .. "ui/")
end

local function res_guard(json_limit)
    return {
        auth = "app",
        readonly = true,
        capability = "resources",
        denied_message = "当前账号没有资源管理权限",
        json = json_limit,
    }
end

function route.register(listener, http)
    listener:route(
        { path = "/api/apps/:id/files/content", method = "GET" },
        http.handle({ auth = "app", readonly = true }, function(req, ctx)
            local path = req:query_param("path")
            if type(path) ~= "string" or path == "" then
                return nil, 400, "缺少文件路径"
            end
            if not auth.can(ctx.session, "resources") and not is_ui_path(ctx.id, path) then
                return nil, 403, "当前账号没有资源管理权限"
            end
            return workspace.read_file(ctx.id, path, http.query_bool(req, "binary"))
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files/content", method = "PUT" },
        http.handle(res_guard(512 * 1024), function(_, ctx)
            return workspace.save_file(
                ctx.id,
                ctx.body.path,
                ctx.body.source,
                ctx.body.expected,
                ctx.session.username
            )
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files/move", method = "POST" },
        http.handle(res_guard(32 * 1024), function(_, ctx)
            return workspace.move_entry(
                ctx.id,
                ctx.body.path,
                ctx.body.parent,
                ctx.body.name,
                ctx.session.username
            )
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files/upload", method = "POST" },
        http.handle(res_guard(512 * 1024), function(_, ctx)
            return workspace.upload_chunk(ctx.id, ctx.body, ctx.session.username)
        end)
    )

    -- 获取软件工作区快照（支持 ?version=...&index_only=1&include_ui=1 一次批量下发 ui/ 文本）
    listener:route(
        { path = "/api/apps/:id/files", method = "GET" },
        http.handle({ auth = "app", readonly = true }, function(req, ctx)
            return workspace.snapshot(ctx.id, {
                version = req:query_param("version"),
                index_only = http.query_bool(req, "index_only"),
                include_ui = http.query_bool(req, "include_ui"),
            })
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files", method = "POST" },
        http.handle(res_guard(32 * 1024), function(_, ctx)
            return workspace.create_entry(
                ctx.id,
                ctx.body.parent,
                ctx.body.name,
                ctx.body.folder,
                ctx.session.username
            )
        end)
    )

    listener:route(
        { path = "/api/apps/:id/files", method = "DELETE" },
        http.handle(res_guard(nil), function(req, ctx)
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
            return workspace.delete_entry(ctx.id, path, ctx.session.username)
        end)
    )
end

return route
