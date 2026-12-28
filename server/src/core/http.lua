local server = require("http.server")
local json = require("json")
local log = require("log")
local fio = require("fio")
local ffi = require("ffi")
local bit = require("bit")
local events = require("core.events")
local http = {}
local channel = require("core.channel")
local threads = require("threads")
local socket = require("socket")
local clock = require("clock")

ffi.cdef([[unsigned int geteuid(void);]])

local function response(status, body)
    return {
        status = status,
        headers = {
            ["content-type"] = "application/json; charset=utf-8",
            ["cache-control"] = "no-store",
        },
        body = json.encode(body),
    }
end

local function read_message(request, limit)
    local length = tonumber(request.headers["content-length"])
    if not length or length <= 0 or length > limit then
        -- 声明长度不可信时不读取，也不让 http rock 在响应后无超时排空请求体。
        request._remaining = 0
        return nil, 413, "需要非空请求，最大 " .. (limit / 1024) .. " KiB"
    end
    -- 已认证请求体也要在限时内读完；半截请求不能长期占用连接或阻塞排空。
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
    local ok, result, status, reason = pcall(handler, request)
    if not ok then
        log.error("请求处理失败")
        request_error()
        return response(500, { error = "服务端处理失败" })
    end
    if not result then
        return response(status, { error = reason })
    end
    return response(200, { protocol = "traaauth/2", data = result })
end

-- 认证失败按对端地址做粗粒度限速，避免在线暴力尝试；成功一次即清除计数。
local same_secret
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

local function register_api(listener, authorization, handle)
    local function manage(request)
        -- 先验证令牌，再解析管理请求；比较不因前缀不同提前返回。
        local host = request.peer and request.peer.host or "local"
        if authorization then
            if not same_secret(request.headers.authorization, authorization) then
                if failed_login(host) then
                    return nil, 429, "管理令牌尝试过于频繁，请稍后再试"
                end
                return nil, 401, "管理令牌无效"
            end
            failures[host] = nil
        end
        local scope = request.headers["x-traaauth-software"]
        local message, status, reason = read_message(request, 512 * 1024)
        if not message then
            return nil, status, reason
        end
        if type(message.op) ~= "string" then
            return nil, 400, "请求格式无效"
        end
        return handle(message, scope)
    end
    listener:route({ path = "/health", method = "GET" }, function()
        return response(200, { ok = true })
    end)
    if authorization then
        local workbench = require("core.workbench")
        local files = require("core.files")
        listener:route({ path = "/api/login", method = "GET" }, function(request)
            return reply(function()
                return workbench.login(files.read_ui_file)
            end, request)
        end)
    end
    listener:route({ path = "/api/manage", method = "POST" }, function(request)
        return reply(manage, request)
    end)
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
    -- IPv6（含压缩写法和内嵌 IPv4）：只接受十六进制、点与冒号，至多一个 "::"。
    if #value > 45 or not value:find(":", 1, true) or not value:match("^[%x:%.]+$") then
        return false
    end
    local _, doubled = value:gsub("::", "")
    return doubled <= 1
end

same_secret = function(left, right)
    if type(left) ~= "string" or type(right) ~= "string" then
        return false
    end
    local diff = 0
    local length = math.max(#left, #right)
    for i = 1, length do
        local a = left:byte(i) or 0
        local b = right:byte(i) or 0
        if a ~= b then
            diff = diff + 1
        end
    end
    return diff == 0 and #left == #right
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
            -- 只采信合法的 IPv4/IPv6 字面量，代理配置不当时仍记录真实对端地址。
            local forwarded = request.headers["x-real-ip"]
            if type(forwarded) == "string" and valid_ip(forwarded) then
                client.ip = forwarded
            end
        end
        channel.serve(request.s, client)
        return server.DETACHED
    end
    -- 独立监听，不经过管理路由。
    local listener = server.new(host, port, {
        log_requests = false,
        handler = invoke,
        idle_timeout = 20,
    })
    -- 同一端口按连接分配给网络线程。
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

function http.start(host, port, token, handle)
    if token then
        local listener = server.new(host, port, { log_requests = false, idle_timeout = 20 })
        -- 令牌是管理凭据，TCP 接口与私有套接字拥有相同能力，远程部署由 TLS 代理终止。
        register_api(listener, "Bearer " .. token, handle)
        assert(listener:start())
        log.info("TraaAuth 正在监听 %s:%d", host, port)
        events.add("信息", "网络", "TCP 管理接口已启动")
    end

    local socket_path = os.getenv("TRAAUTH_SOCKET") or "/run/traaauth/manager.sock"
    -- 桌面接口只允许服务账户通过私有目录访问。
    local directory = fio.stat(fio.dirname(socket_path))
    assert(
        directory
            and directory:is_dir()
            and directory.uid == ffi.C.geteuid()
            and bit.band(directory.mode, 511) == tonumber("700", 8),
        "请为运行服务的账户准备权限为 700 的套接字目录"
    )
    local private = server.new("unix/", socket_path, { log_requests = false, idle_timeout = 20 })
    register_api(private, nil, handle)
    assert(private:start())
    log.info("TraaAuth 桌面服务已启动 %s", socket_path)
    events.add("信息", "网络", "桌面管理通道已启动")
end

return http
