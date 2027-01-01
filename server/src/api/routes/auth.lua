local clock = require("clock")
local throttle = require("infra.throttle")
local apps_store = require("storage.apps_store")
local auth = require("admin.auth")

local route = {}

-- 统一复用 infra.throttle.pool 限速管理端登录失败，reset 同步回收计数。
local login_failures = throttle.pool(10, 10 / 60, 1024)

function route.register(listener, http)
    listener:route(
        { path = "/api/login", method = "GET" },
        http.handle(function()
            return {
                brand = apps_store.get_brand(),
                needs_setup = auth.needs_setup(),
            }
        end)
    )

    listener:route(
        { path = "/api/auth/setup", method = "POST" },
        http.handle({ json = 16 * 1024 }, function(req, ctx)
            local res, err_status, err_reason = auth.setup(
                ctx.body.username,
                ctx.body.password,
                http.client_ip(req),
                ctx.body.setup_token
            )
            if not res then
                return nil, err_status, err_reason
            end
            return res,
                nil,
                nil,
                {
                    ["set-cookie"] = http.session_cookie(req, res.token, auth.SESSION_TTL),
                }
        end)
    )

    listener:route(
        { path = "/api/auth/login", method = "POST" },
        http.handle({ json = 16 * 1024 }, function(req, ctx)
            local ip = http.client_ip(req)
            local host = ip or "local"
            local res, err_status, err_reason =
                auth.login(ctx.body.username, ctx.body.password, ip)
            if not res then
                if err_status == 401 and not login_failures.allow(host, clock.monotonic()) then
                    return nil, 429, "登录尝试过于频繁，请稍后再试"
                end
                return nil, err_status, err_reason
            end
            login_failures.reset(host)
            return res,
                nil,
                nil,
                {
                    ["set-cookie"] = http.session_cookie(req, res.token, auth.SESSION_TTL),
                }
        end)
    )

    listener:route(
        { path = "/api/auth/logout", method = "POST" },
        http.handle(function(req)
            auth.logout(http.extract_token(req))
            return { ok = true },
                nil,
                nil,
                {
                    ["set-cookie"] = http.session_cookie(req, "", 0),
                }
        end)
    )

    listener:route(
        { path = "/api/auth/me", method = "GET" },
        http.handle(function(req)
            local session = auth.verify_token(http.extract_token(req))
            if not session then
                return nil, 401, "未登录"
            end
            return {
                user = session.user,
                needs_setup = false,
            }
        end)
    )
end

return route
