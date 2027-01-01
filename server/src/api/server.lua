-- 管理端 HTTP 服务器：声明式路由守卫、JSON 响应包装、Bearer/Cookie 认证与内存预加载 gzip 同源 WebUI 托管。
local ffi = require("ffi")
local server = require("http.server")
local json = require("json")
local log = require("log")
local fio = require("fio")
local digest = require("digest")
local clock = require("clock")
local env = require("infra.env")
local audit = require("storage.audit")
local apps_store = require("storage.apps_store")
local auth = require("admin.auth")

local http = {}
local static_cache = {}
local trusted_proxies = env.trusted_proxies()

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

local COMPRESSIBLE_EXT = {
    html = true,
    js = true,
    mjs = true,
    css = true,
    json = true,
    svg = true,
    txt = true,
    map = true,
}

-- 通过 libz 一次性启动预压缩静态 WebUI 文本资源，请求期零 CPU 压缩开销。
local zlib_lib
do
    local ok, lib = pcall(ffi.load, "libz.so.1")
    if not ok then
        ok, lib = pcall(ffi.load, "z")
    end
    if ok then
        local cdef_ok = pcall(ffi.cdef, [[
            const char *zlibVersion(void);
            typedef struct z_stream_s {
                const unsigned char *next_in;
                unsigned int avail_in;
                unsigned long total_in;
                unsigned char *next_out;
                unsigned int avail_out;
                unsigned long total_out;
                const char *msg;
                void *state;
                void *zalloc;
                void *zfree;
                void *opaque;
                int data_type;
                unsigned long adler;
                unsigned long reserved;
            } z_stream;
            int deflateInit2_(z_stream *strm, int level, int method, int windowBits,
                int memLevel, int strategy, const char *version, int stream_size);
            int deflate(z_stream *strm, int flush);
            int deflateEnd(z_stream *strm);
            unsigned long deflateBound(z_stream *strm, unsigned long sourceLen);
        ]])
        if cdef_ok then
            zlib_lib = lib
        end
    end
end

local function gzip_compress(data)
    if not zlib_lib or #data < 1024 then
        return nil
    end
    local strm = ffi.new("z_stream")
    local rc = zlib_lib.deflateInit2_(
        strm,
        6,
        8,
        15 + 16,
        8,
        0,
        zlib_lib.zlibVersion(),
        ffi.sizeof("z_stream")
    )
    if rc ~= 0 then
        return nil
    end
    local bound = tonumber(zlib_lib.deflateBound(strm, #data)) + 32
    local out = ffi.new("unsigned char[?]", bound)
    strm.next_in = ffi.cast("const unsigned char *", data)
    strm.avail_in = #data
    strm.next_out = out
    strm.avail_out = bound
    rc = zlib_lib.deflate(strm, 4)
    local out_len = tonumber(strm.total_out)
    zlib_lib.deflateEnd(strm)
    if rc ~= 1 or out_len <= 0 or out_len >= #data then
        return nil
    end
    return ffi.string(out, out_len)
end

function http.client_ip(request)
    return env.client_ip(request, trusted_proxies)
end

local function json_response(status, body, extra_headers)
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

local function read_json(request, limit, allow_empty)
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

function http.extract_token(request)
    local header = request.headers.authorization
    if type(header) == "string" then
        local bearer = header:match("^[Bb]earer%s+([A-Za-z0-9._%-]+)$")
        if bearer then
            return bearer
        end
    end
    local v = request:cookie(SESSION_COOKIE, { raw = true })
    if type(v) == "string" and #v > 0 then
        return v
    end
    return nil
end

function http.session_cookie(request, value, max_age)
    local base = SESSION_COOKIE
        .. "="
        .. value
        .. "; Path=/; HttpOnly; SameSite=Strict; Max-Age="
        .. tostring(max_age)
    if (request.headers["x-forwarded-proto"] or ""):lower() == "https" then
        return base .. "; Secure"
    end
    return base
end

local function authenticate(request)
    local token = http.extract_token(request)
    local session = auth.verify_token(token)
    if not session then
        return nil, 401, "登录已失效，请重新登录"
    end
    return session
end

local function parse_revision(request, body)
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

local function run_guarded(opts, handler, request)
    local ctx = {}
    local auth_mode = opts.auth
    if auth_mode then
        local session, status, reason = authenticate(request)
        if not session then
            return nil, status, reason
        end
        ctx.session = session
        if auth_mode == "owner" then
            if not auth.is_owner(session) then
                return nil, 403, opts.denied_message or "仅超级管理员可执行此系统操作"
            end
        elseif auth_mode == "app" then
            local id = request:stash("id")
            local app = opts.readonly and apps_store.get_readonly(id) or apps_store.get(id)
            if not app then
                return nil, 404, "软件不存在或已删除"
            end
            if not auth.can_access_app(session, id) then
                return nil, 403, "当前账号无权访问该软件"
            end
            ctx.id = id
            ctx.app = app
        end
        if opts.capability and not auth.can(session, opts.capability) then
            return nil, 403, opts.denied_message or "当前账号没有执行此操作的权限"
        end
    end
    if opts.json then
        local body, bstatus, breason = read_json(request, opts.json, opts.allow_empty)
        if not body then
            return nil, bstatus, breason
        end
        ctx.body = body
    end
    if opts.revision then
        local rev, rstatus, rreason =
            parse_revision(request, opts.revision == "body" and ctx.body or nil)
        if rstatus then
            return nil, rstatus, rreason
        end
        ctx.revision = rev
    end
    return handler(request, ctx)
end

local function reply(handler, request, opts)
    local ok, result, status, reason, extra_headers
    if opts then
        ok, result, status, reason, extra_headers = pcall(run_guarded, opts, handler, request)
    else
        ok, result, status, reason, extra_headers = pcall(handler, request)
    end
    if not ok then
        log.error("请求处理失败: %s", tostring(result))
        audit.add("错误", "请求", "请求处理失败")
        return json_response(500, { error = "服务端处理失败" })
    end
    if not result then
        return json_response(
            status or 500,
            { error = reason or "服务端处理失败" },
            extra_headers
        )
    end
    return json_response(200, { protocol = "traaauth/2", data = result }, extra_headers)
end

-- 路由注册期一次性包装处理器：支持 http.handle(fn) 或声明式 http.handle(opts, fn)。
function http.handle(opts_or_fn, handler)
    if type(opts_or_fn) == "function" then
        return function(request)
            return reply(opts_or_fn, request)
        end
    end
    local opts = opts_or_fn
    return function(request)
        return reply(handler, request, opts)
    end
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
                            local hash = digest.sha256_hex(body):sub(1, 16)
                            local etag = '"' .. hash .. '"'
                            local gzip_body = COMPRESSIBLE_EXT[ext] and gzip_compress(body) or nil
                            local headers = {
                                ["content-type"] = content_type,
                                ["cache-control"] = cache_control,
                                ["etag"] = etag,
                                ["x-content-type-options"] = "nosniff",
                                ["x-frame-options"] = "DENY",
                            }
                            local item = {
                                etag = etag,
                                headers = headers,
                                body = body,
                            }
                            if gzip_body then
                                headers["vary"] = "Accept-Encoding"
                                local gz_etag = '"' .. hash .. '-gz"'
                                item.gzip_etag = gz_etag
                                item.gzip_body = gzip_body
                                item.gzip_headers = {
                                    ["content-type"] = content_type,
                                    ["content-encoding"] = "gzip",
                                    ["cache-control"] = cache_control,
                                    ["etag"] = gz_etag,
                                    ["vary"] = "Accept-Encoding",
                                    ["x-content-type-options"] = "nosniff",
                                    ["x-frame-options"] = "DENY",
                                }
                            end
                            static_cache[rel] = item
                        end
                    end
                end
            end
        end
    end
    walk(web_root, "")
end

local function read_static_file(web_root, req_path, if_none_match, accept_encoding)
    if not web_root then
        return nil
    end
    local clean = req_path == "" and "/index.html" or (req_path == "/" and "/index.html" or req_path)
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
    local use_gzip = item.gzip_body ~= nil
        and type(accept_encoding) == "string"
        and accept_encoding:lower():find("gzip", 1, true) ~= nil
    local etag = use_gzip and item.gzip_etag or item.etag
    local headers = use_gzip and item.gzip_headers or item.headers
    if if_none_match and if_none_match == etag then
        return {
            status = 304,
            headers = headers,
            body = "",
        }
    end
    return {
        status = 200,
        headers = headers,
        body = use_gzip and item.gzip_body or item.body,
    }
end

local function register_routes(listener, web_root)
    listener:route({ path = "/health", method = "GET" }, function()
        return json_response(200, { ok = true })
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
                return json_response(404, { error = "接口不存在" })
            end
            local res = read_static_file(
                web_root,
                path,
                request.headers["if-none-match"],
                request.headers["accept-encoding"]
            )
            if not res then
                return json_response(404, { error = "资源不存在" })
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
    local configured = env.str("TRAAUTH_WEB_DIR", nil)
    local candidate = configured and fio.abspath(configured) or fio.abspath("web")
    local idx = fio.lstat(candidate .. "/index.html")
    if idx and idx:is_reg() then
        return candidate
    end
    return nil
end

function http.start(host, port)
    trusted_proxies = env.trusted_proxies()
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
