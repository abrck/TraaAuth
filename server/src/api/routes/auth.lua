local clock = require("clock")
local throttle = require("infra.throttle")
local apps_store = require("storage.apps_store")
local auth = require("admin.auth")

local route = {}

-- 统一复用 infra.throttle 令牌桶限速管理端登录失败，避免在线暴力尝试。
local buckets, bucket_count = {}, 0
local FAIL_BURST, FAIL_RATE = 10, 10 / 60

local function rate_limited(host)
    local now = clock.monotonic()
    local bucket = buckets[host]
    if not bucket then
        if bucket_count >= 1024 then
            buckets, bucket_count = {}, 0
        end
        bucket_count = bucket_count + 1
        bucket = throttle.new(FAIL_BURST, FAIL_RATE)
        buckets[host] = bucket
    end
    return not throttle.allow(bucket, now)
end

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
        http.handle(function(req)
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
        end)
    )

    listener:route(
        { path = "/api/auth/login", method = "POST" },
        http.handle(function(req)
            local host = req.peer and req.peer.host or "local"
            local body, status, reason = http.read_json(req, 16 * 1024)
            if not body then
                return nil, status, reason
            end
            local res, err_status, err_reason =
                auth.login(body.username, body.password, req.peer and req.peer.host or nil)
            if not res then
                if err_status == 401 and rate_limited(host) then
                    return nil, 429, "登录尝试过于频繁，请稍后再试"
                end
                return nil, err_status, err_reason
            end
            buckets[host] = nil
            return res,
                nil,
                nil,
                {
                    ["set-cookie"] = http.session_cookie(req, res.token, 7 * 86400),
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
