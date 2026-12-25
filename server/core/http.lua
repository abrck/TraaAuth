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
        return nil, 413, "需要非空请求，最大 " .. (limit / 1024) .. " KiB"
    end
    local raw = request:read()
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
    return response(200, { protocol = "traaauth/1", data = result })
end

local function register_api(listener, authorization, handle, maintain)
    local function manage(request)
        -- 先验令牌再处理作用域，未认证请求不能探测维护模式。
        if authorization and request.headers.authorization ~= authorization then
            return nil, 401, "管理令牌无效"
        end
        local scope = request.headers["x-traaauth-software"]
        if scope == "maintenance" then
            if os.getenv("TRAAUTH_MAINTENANCE") ~= "1" then
                return nil,
                    403,
                    "此服务器未启用资源维护，请由管理员设置 TRAAUTH_MAINTENANCE=1 并重启服务"
            end
        end
        local message, status, reason = read_message(request, 512 * 1024)
        if not message then
            return nil, status, reason
        end
        if type(message.op) ~= "string" then
            return nil, 400, "请求格式无效"
        end
        -- 省略软件头的写操作按服务器范围处理，维护关闭时与 maintenance 作用域同样拒绝。
        if scope == nil and os.getenv("TRAAUTH_MAINTENANCE") ~= "1" then
            local op = message.op
            if
                op == "create_source"
                or op == "save_source"
                or op == "move_source"
                or op == "delete_source"
            then
                return nil,
                    403,
                    "此服务器未启用资源维护，请由管理员设置 TRAAUTH_MAINTENANCE=1 并重启服务"
            end
        end
        if message.op == "server_logs" then
            if not maintain or scope then
                return nil, 403, "请从服务器工作台查看日志"
            end
            return events.read(message)
        end
        if message.op == "database_schema" then
            -- 仅私有管理套接字的服务器上下文。软件窗口和资源维护作用域都不继承此能力。
            if not maintain or scope then
                return nil, 403, "请从服务器工作台查看数据库结构"
            end
            return require("core.store").database_schema()
        end
        if scope == "maintenance" then
            return maintain(message)
        end
        return handle(message, scope)
    end
    listener:route({ path = "/health", method = "GET" }, function()
        return response(200, { ok = true })
    end)
    listener:route({ path = "/api/manage", method = "POST" }, function(request)
        return reply(manage, request)
    end)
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
            client.ip = (request.headers["x-real-ip"] or peer.host):sub(1, 64)
        end
        channel.serve(request.s, client)
        return server.DETACHED
    end
    -- 独立监听，不经过管理路由。
    local listener = server.new(host, port, {
        log_requests = false,
        handler = invoke,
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
        local listener = server.new(host, port, { log_requests = false })
        -- 令牌是管理凭据，TCP 接口与私有套接字拥有相同能力，远程部署由 TLS 代理终止。
        register_api(listener, "Bearer " .. token, handle, require("core.workspace").maintenance)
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
    local private = server.new("unix/", socket_path, { log_requests = false })
    register_api(private, nil, handle, require("core.workspace").maintenance)
    assert(private:start())
    log.info("TraaAuth 桌面服务已启动 %s", socket_path)
    events.add("信息", "网络", "桌面管理通道已启动")
end

return http
