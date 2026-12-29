local server = require("http.server")
local json = require("json")
local log = require("log")
local fio = require("fio")
local events = require("core.events")
local channel = require("core.channel")
local threads = require("threads")
local socket = require("socket")
local clock = require("clock")

local http = {}

local SESSION_COOKIE = "traa_session"

local MIME_TYPES = {
    html = "text/html; charset=utf-8",
    js = "application/javascript; charset=utf-8",
    mjs = "application/javascript; charset=utf-8",
    css = "text/css; charset=utf-8",
    json = "application/json; charset=utf-8",
    svg = "image/svg+xml",
    png = "image/png",
    jpg = "image/jpeg",
    jpeg = "image/jpeg",
    ico = "image/x-icon",
    webp = "image/webp",
    woff = "font/woff",
    woff2 = "font/woff2",
    txt = "text/plain; charset=utf-8",
    map = "application/json; charset=utf-8",
}

local function response(status, body, extra_headers)
    local headers = {
        ["content-type"] = "application/json; charset=utf-8",
        ["cache-control"] = "no-store",
        ["x-content-type-options"] = "nosniff",
    }
    if extra_headers then
        for k, v in pairs(extra_headers) do
            headers[k] = v
        end
    end
    return {
        status = status,
        headers = headers,
        body = json.encode(body),
    }
end

local function read_message(request, limit)
    local length = tonumber(request.headers["content-length"])
    if not length or length <= 0 or length > limit then
        request._remaining = 0
        return nil, 413, "需要非空请求，最大 " .. (limit / 1024) .. " KiB"
    end
    local chunks, got, deadline = {}, 0, clock.monotonic() + 10
    while got < length do
        local left = deadline - clock.monotonic()
        if left <= 0 then
            request._remaining = 0
            return nil, 408, "读取请求超时"
        end
        local part = request:read(length - got, left)
        if not part or #part == 0 then
            request._remaining = 0
            return nil, 408, "读取请求超时"
        end
        chunks[#chunks + 1] = part
        got = got + #part
    end
    local raw = table.concat(chunks)
    local valid, message = pcall(json.decode, raw)
    if not valid or type(message) ~= "table" or not raw:match("^%s*{") then
        return nil, 400, "请求必须是 JSON 对象"
    end
    return message
end

local function request_error()
    events.add("错误", "请求", "请求处理失败")
end

local function reply(handler, request)
    local ok, result, status, reason, extra_headers = pcall(handler, request)
    if not ok then
        log.error("请求处理失败: %s", tostring(result))
        request_error()
        return response(500, { error = "服务端处理失败" })
    end
    if not result then
        return response(status, { error = reason }, extra_headers)
    end
    return response(200, { protocol = "traaauth/2", data = result }, extra_headers)
end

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

local function extract_session_token(request)
    local header = request.headers.authorization
    if type(header) == "string" then
        local bearer = header:match("^[Bb]earer%s+([A-Za-z0-9._%-]+)$")
        if bearer then
            return bearer
        end
    end
    local cookie = request.headers.cookie
    if type(cookie) == "string" then
        for pair in cookie:gmatch("[^;]+") do
            local k, v = pair:match("^%s*([^=]+)=(.-)%s*$")
            if k == SESSION_COOKIE and v and #v > 0 then
                return v
            end
        end
    end
    return nil
end

local function build_session_cookie(request, value, max_age)
    local proto = (request.headers["x-forwarded-proto"] or ""):lower()
    local parts = {
        SESSION_COOKIE .. "=" .. value,
        "Path=/",
        "HttpOnly",
        "SameSite=Strict",
        "Max-Age=" .. tostring(max_age),
    }
    if proto == "https" then
        table.insert(parts, "Secure")
    end
    return table.concat(parts, "; ")
end

local function read_static_file(web_root, req_path)
    if not web_root then
        return nil
    end
    local clean = req_path:gsub("%?.*$", "")
    if clean == "" or clean == "/" then
        clean = "/index.html"
    end
    if clean:find("\0", 1, true) or clean:find("\\", 1, true) or clean:find("..", 1, true) then
        return nil
    end
    local candidate = fio.abspath(web_root .. clean)
    local prefix = web_root:sub(-1) == "/" and web_root or (web_root .. "/")
    if candidate:sub(1, #prefix) ~= prefix then
        return nil
    end
    local stat = fio.lstat(candidate)
    if not stat or not stat:is_reg() then
        -- 对无扩展名的 SPA 前端路径回退至 index.html
        if clean:match("/[^/%.]+$") or clean == "/index.html" then
            candidate = fio.abspath(web_root .. "/index.html")
            stat = fio.lstat(candidate)
            if not stat or not stat:is_reg() then
                return nil
            end
            clean = "/index.html"
        else
            return nil
        end
    end
    local fh = fio.open(candidate, { "O_RDONLY" })
    if not fh then
        return nil
    end
    local body = fh:read(stat.size)
    fh:close()
    if not body then
        return nil
    end
    local ext = (clean:match("%.([A-Za-z0-9]+)$") or ""):lower()
    local content_type = MIME_TYPES[ext] or "application/octet-stream"
    local cache_control = clean:sub(1, 8) == "/assets/"
        and "public, max-age=31536000, immutable"
        or "no-cache"
    return {
        status = 200,
        headers = {
            ["content-type"] = content_type,
            ["cache-control"] = cache_control,
            ["x-content-type-options"] = "nosniff",
            ["x-frame-options"] = "DENY",
        },
        body = body,
    }
end

local function register_api(listener, handle, web_root)
    local workbench = require("core.workbench")
    local files = require("core.files")
    local auth = require("core.auth")

    local function manage(request)
        local token = extract_session_token(request)
        local session = auth.verify_token(token)
        if not session then
            return nil, 401, "登录已失效，请重新登录"
        end
        local scope = request.headers["x-traaauth-software"]
        local message, status, reason = read_message(request, 512 * 1024)
        if not message then
            return nil, status, reason
        end
        if type(message.op) ~= "string" then
            return nil, 400, "请求格式无效"
        end
        return handle(message, scope, session)
    end

    listener:route({ path = "/health", method = "GET" }, function()
        return response(200, { ok = true })
    end)

    listener:route({ path = "/api/login", method = "GET" }, function(request)
        return reply(function()
            local info, status, reason = workbench.login(files.read_ui_file)
            if not info then
                return nil, status, reason
            end
            return {
                brand = info.brand,
                needs_setup = auth.needs_setup(),
            }
        end, request)
    end)

    listener:route({ path = "/api/auth/setup", method = "POST" }, function(request)
        return reply(function(req)
            local message, status, reason = read_message(req, 16 * 1024)
            if not message then
                return nil, status, reason
            end
            local res, err_status, err_reason = auth.setup(message.username, message.password)
            if not res then
                return nil, err_status, err_reason
            end
            return res, nil, nil, {
                ["set-cookie"] = build_session_cookie(req, res.token, 7 * 86400),
            }
        end, request)
    end)

    listener:route({ path = "/api/auth/login", method = "POST" }, function(request)
        return reply(function(req)
            local host = req.peer and req.peer.host or "local"
            local message, status, reason = read_message(req, 16 * 1024)
            if not message then
                return nil, status, reason
            end
            local res, err_status, err_reason = auth.login(message.username, message.password)
            if not res then
                if err_status == 401 and failed_login(host) then
                    return nil, 429, "登录尝试过于频繁，请稍后再试"
                end
                return nil, err_status, err_reason
            end
            failures[host] = nil
            return res, nil, nil, {
                ["set-cookie"] = build_session_cookie(req, res.token, 7 * 86400),
            }
        end, request)
    end)

    listener:route({ path = "/api/auth/logout", method = "POST" }, function(request)
        return reply(function(req)
            local token = extract_session_token(req)
            auth.logout(token)
            return { ok = true }, nil, nil, {
                ["set-cookie"] = build_session_cookie(req, "", 0),
            }
        end, request)
    end)

    listener:route({ path = "/api/auth/me", method = "GET" }, function(request)
        return reply(function(req)
            local session = auth.verify_token(extract_session_token(req))
            if not session then
                return nil, 401, "未登录"
            end
            return {
                user = session.user,
                needs_setup = false,
            }
        end, request)
    end)

    listener:route({ path = "/api/manage", method = "POST" }, function(request)
        return reply(manage, request)
    end)

    if web_root then
        local function serve_web(request)
            local path = request.path or "/"
            if path:sub(1, 5) == "/api/" or path == "/health" then
                return response(404, { error = "接口不存在" })
            end
            local res = read_static_file(web_root, path)
            if not res then
                return response(404, { error = "资源不存在" })
            end
            if request.method == "HEAD" then
                res.body = ""
            end
            return res
        end
        listener:route({ path = "/", method = "GET" }, serve_web)
        listener:route({ path = "/", method = "HEAD" }, serve_web)
        listener:route({ path = "/*path", method = "GET" }, serve_web)
        listener:route({ path = "/*path", method = "HEAD" }, serve_web)
    end
end

local function valid_ip(value)
    if type(value) ~= "string" then
        return false
    end
    if value:match("^%d+%.%d+%.%d+%.%d+$") then
        for part in value:gmatch("%d+") do
            if #part > 3 or tonumber(part) > 255 then
                return false
            end
        end
        return true
    end
    if #value > 45 or not value:find(":", 1, true) or not value:match("^[%x:%.]+$") then
        return false
    end
    local _, doubled = value:gsub("::", "")
    return doubled <= 1
end

function http.start_public(host, port, apps)
    channel.bind(apps)
    threads.eval("app", [[require('core.http').listen_public(...)]], { host, port })
    log.info("TraaAuth 软件接口正在监听 %s:%d", host, port)
    events.add("信息", "网络", "软件接口已启动")
end

function http.listen_public(host, port)
    channel.offer()
    local proxy = os.getenv("TRAAUTH_TRUSTED_PROXY")
    local function invoke(_, request)
        if request.method == "GET" and request.path == "/health" then
            return response(200, { ok = true })
        end
        if request.method ~= "GET" or request.path ~= "/api/realtime" then
            return response(404, { error = "接口不存在" })
        end
        local headers = request.headers
        if
            (headers.upgrade or ""):lower() ~= "traaauth/3"
            or not ("," .. (headers.connection or ""):lower() .. ","):match(",%s*upgrade%s*,")
            or headers["transfer-encoding"]
            or tonumber(headers["content-length"] or "0") ~= 0
        then
            return response(400, { error = "请升级实时连接" })
        end
        local peer = request.peer or {}
        local client = { ip = peer.host }
        if proxy and proxy ~= "" and peer.host == proxy then
            local forwarded = request.headers["x-real-ip"]
            if type(forwarded) == "string" and valid_ip(forwarded) then
                client.ip = forwarded
            end
        end
        channel.serve(request.s, client)
        return server.DETACHED
    end
    local listener = server.new(host, port, {
        log_requests = false,
        handler = invoke,
        idle_timeout = 20,
    })
    listener.tcp_server_f = function(address, number, options)
        options.prepare = function(sock)
            assert(sock:setsockopt("SOL_SOCKET", "SO_REUSEADDR", true))
            assert(sock:setsockopt("SOL_SOCKET", "SO_REUSEPORT", true))
            return 4096
        end
        return socket.tcp_server(address, number, options)
    end
    assert(listener:start())
end

local function resolve_web_root()
    local configured = os.getenv("TRAAUTH_WEB_DIR")
    local candidate = configured and configured ~= "" and fio.abspath(configured) or fio.abspath("web")
    local idx = fio.lstat(candidate .. "/index.html")
    if idx and idx:is_reg() then
        return candidate
    end
    return nil
end

function http.start(host, port, handle)
    local web_root = resolve_web_root()
    local listener = server.new(host, port, { log_requests = false, idle_timeout = 20 })
    register_api(listener, handle, web_root)
    assert(listener:start())
    if web_root then
        log.info("TraaAuth 管理接口与 WebUI 正在监听 %s:%d (%s)", host, port, web_root)
        events.add("信息", "网络", "TCP 管理接口与 WebUI 已启动")
    else
        log.info("TraaAuth 管理接口正在监听 %s:%d", host, port)
        events.add("信息", "网络", "TCP 管理接口已启动")
    end
end

return http
