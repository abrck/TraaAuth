local clock = require("clock")
local store = require("core.store")
local auth = require("core.auth")

local route = {}

-- 认证失败按对端地址做粗粒度限速，避免在线暴力尝试；成功一次即清除计数。
local failures, failure_hosts = {}, 0
local failure_window, failure_limit = 60, 10

local function failed_login(host)
    local now = clock.monotonic()
    local entry = failures[host]
    if not entry or now - entry.start >= failure_window then
        if not entry then
            failure_hosts = failure_hosts + 1
            if failure_hosts > 1024 then
                failures, failure_hosts = {}, 1
            end
        end
        failures[host] = { start = now, count = 1 }
        return false
    end
    entry.count = entry.count + 1
    return entry.count > failure_limit
end

function route.register(listener, http)
    listener:route({ path = "/api/login", method = "GET" }, function(request)
        return http.reply(function()
            return {
                brand = store.get_brand(),
                needs_setup = auth.needs_setup(),
            }
        end, request)
    end)

    listener:route({ path = "/api/auth/setup", method = "POST" }, function(request)
        return http.reply(function(req)
            local body, status, reason = http.read_json(req, 16 * 1024)
            if not body then
                return nil, status, reason
            end
            local res, err_status, err_reason = auth.setup(
                body.username,
                body.password,
                req.peer and req.peer.host or nil,
                body.setup_token
            )
            if not res then
                return nil, err_status, err_reason
            end
            return res,
                nil,
                nil,
                {
                    ["set-cookie"] = http.session_cookie(req, res.token, 7 * 86400),
                }
        end, request)
    end)

    listener:route({ path = "/api/auth/login", method = "POST" }, function(request)
        return http.reply(function(req)
            local host = req.peer and req.peer.host or "local"
            local body, status, reason = http.read_json(req, 16 * 1024)
            if not body then
                return nil, status, reason
            end
            local res, err_status, err_reason =
                auth.login(body.username, body.password, req.peer and req.peer.host or nil)
            if not res then
                if err_status == 401 and failed_login(host) then
                    return nil, 429, "登录尝试过于频繁，请稍后再试"
                end
                return nil, err_status, err_reason
            end
            failures[host] = nil
            return res,
                nil,
                nil,
                {
                    ["set-cookie"] = http.session_cookie(req, res.token, 7 * 86400),
                }
        end, request)
    end)

    listener:route({ path = "/api/auth/logout", method = "POST" }, function(request)
        return http.reply(function(req)
            auth.logout(http.extract_token(req))
            return { ok = true },
                nil,
                nil,
                {
                    ["set-cookie"] = http.session_cookie(req, "", 0),
                }
        end, request)
    end)

    listener:route({ path = "/api/auth/me", method = "GET" }, function(request)
        return http.reply(function(req)
            local session = auth.verify_token(http.extract_token(req))
            if not session then
                return nil, 401, "未登录"
            end
            return {
                user = session.user,
                needs_setup = false,
            }
        end, request)
    end)
end

return route
