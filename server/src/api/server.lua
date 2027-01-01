-- 管理端 HTTP 服务器：统一 JSON 响应包装、Bearer/Cookie 认证与内存预加载同源 WebUI 托管。
local server = require("http.server")
local json = require("json")
local log = require("log")
local fio = require("fio")
local digest = require("digest")
local clock = require("clock")
local audit = require("storage.audit")
local auth = require("admin.auth")

local http = {}
local static_cache = {}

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

function http.response(status, body, extra_headers)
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

function http.read_json(request, limit, allow_empty)
    local raw_len = request.headers["content-length"]
    local length = tonumber(raw_len)
    if allow_empty and (raw_len == nil or length == 0) then
        return {}
    end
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

function http.reply(handler, request)
    local ok, result, status, reason, extra_headers = pcall(handler, request)
    if not ok then
        log.error("请求处理失败: %s", tostring(result))
        audit.add("错误", "请求", "请求处理失败")
        return http.response(500, { error = "服务端处理失败" })
    end
    if not result then
        return http.response(
            status or 500,
            { error = reason or "服务端处理失败" },
            extra_headers
        )
    end
    return http.response(200, { protocol = "traaauth/2", data = result }, extra_headers)
end

-- 路由注册期一次性包装处理器，避免每请求新建匿名闭包。
function http.handle(handler)
    return function(request)
        return http.reply(handler, request)
    end
end

function http.extract_token(request)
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

function http.session_cookie(request, value, max_age)
    local proto = (request.headers["x-forwarded-proto"] or ""):lower()
    local parts = {
        SESSION_COOKIE .. "=" .. value,
        "Path=/",
        "HttpOnly",
        "SameSite=Strict",
        "Max-Age=" .. tostring(max_age),
    }
    if proto == "https" then
        parts[#parts + 1] = "Secure"
    end
    return table.concat(parts, "; ")
end

function http.authenticate(request)
    local token = http.extract_token(request)
    local session = auth.verify_token(token)
    if not session then
        return nil, 401, "登录已失效，请重新登录"
    end
    return session
end

function http.parse_revision(request, body)
    if type(body) == "table" and body.revision ~= nil then
        return body.revision
    end
    local raw = request:query_param("revision") or request.headers["x-traaauth-revision"]
    if raw == nil or raw == "" then
        return nil
    end
    local n = tonumber(raw)
    if not n or n % 1 ~= 0 or n < 0 then
        return nil, 400, "版本号格式无效"
    end
    return n
end

function http.query_bool(request, name)
    local v = request:query_param(name)
    return v == "1" or v == "true"
end

function http.query_int(request, name)
    local raw = request:query_param(name)
    if raw == nil or raw == "" then
        return nil
    end
    local n = tonumber(raw)
    if not n or n % 1 ~= 0 then
        return false
    end
    return n
end

local function preload_static_tree(web_root)
    static_cache = {}
    if not web_root then
        return
    end
    local function walk(dir, prefix)
        local entries = fio.listdir(dir)
        if not entries then
            return
        end
        for _, name in ipairs(entries) do
            local full = dir .. "/" .. name
            local rel = prefix .. "/" .. name
            local stat = fio.lstat(full)
            if stat then
                if stat:is_dir() then
                    walk(full, rel)
                elseif stat:is_reg() and stat.size <= 8 * 1024 * 1024 then
                    local fh = fio.open(full, { "O_RDONLY" })
                    if fh then
                        local body = fh:read(stat.size)
                        fh:close()
                        if body then
                            local ext = (rel:match("%.([A-Za-z0-9]+)$") or ""):lower()
                            local content_type = MIME_TYPES[ext] or "application/octet-stream"
                            local cache_control = rel:sub(1, 8) == "/assets/"
                                    and "public, max-age=31536000, immutable"
                                or "no-cache"
                            local etag = '"' .. digest.sha256_hex(body):sub(1, 16) .. '"'
                            static_cache[rel] = {
                                etag = etag,
                                headers = {
                                    ["content-type"] = content_type,
                                    ["cache-control"] = cache_control,
                                    ["etag"] = etag,
                                    ["x-content-type-options"] = "nosniff",
                                    ["x-frame-options"] = "DENY",
                                },
                                body = body,
                            }
                        end
                    end
                end
            end
        end
    end
    walk(web_root, "")
end

local function read_static_file(web_root, req_path, if_none_match)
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
    local item = static_cache[clean]
    if not item and (clean:match("/[^/%.]+$") or clean == "/index.html") then
        item = static_cache["/index.html"]
    end
    if not item then
        return nil
    end
    if if_none_match and if_none_match == item.etag then
        return {
            status = 304,
            headers = item.headers,
            body = "",
        }
    end
    return {
        status = 200,
        headers = item.headers,
        body = item.body,
    }
end

local function register_routes(listener, web_root)
    listener:route({ path = "/health", method = "GET" }, function()
        return http.response(200, { ok = true })
    end)

    require("api.routes.auth").register(listener, http)
    require("api.routes.system").register(listener, http)
    require("api.routes.workspace").register(listener, http)
    require("api.routes.apps").register(listener, http)

    if web_root then
        preload_static_tree(web_root)
        local function serve_web(request)
            local path = request.path or "/"
            if path:sub(1, 5) == "/api/" or path == "/health" then
                return http.response(404, { error = "接口不存在" })
            end
            local res = read_static_file(web_root, path, request.headers["if-none-match"])
            if not res then
                return http.response(404, { error = "资源不存在" })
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

local function resolve_web_root()
    local configured = os.getenv("TRAAUTH_WEB_DIR")
    local candidate = configured and configured ~= "" and fio.abspath(configured)
        or fio.abspath("web")
    local idx = fio.lstat(candidate .. "/index.html")
    if idx and idx:is_reg() then
        return candidate
    end
    return nil
end

function http.start(host, port)
    local web_root = resolve_web_root()
    local listener = server.new(host, port, { log_requests = false, idle_timeout = 20 })
    register_routes(listener, web_root)
    assert(listener:start())
    if web_root then
        log.info("TraaAuth 管理接口与 WebUI 正在监听 %s:%d (%s)", host, port, web_root)
        audit.add("信息", "网络", "TCP 管理接口与 WebUI 已启动")
    else
        log.info("TraaAuth 管理接口正在监听 %s:%d", host, port)
        audit.add("信息", "网络", "TCP 管理接口已启动")
    end
end

return http
