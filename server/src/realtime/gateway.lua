-- 公开实时授权网关（运行于 app_threads 与 TX 桥接层）：
-- 负责长期签名身份、短期 X25519 密钥轮换、SO_REUSEPORT Upgrade 监听、本地定时推送与帧收发。
local ffi = require("ffi")
local digest = require("digest")
local clock = require("clock")
local json = require("json")
local log = require("log")
local fiber = require("fiber")
local socket = require("socket")
local threads = require("threads")
local server = require("http.server")
local schema = require("infra.schema")
local throttle = require("infra.throttle")
local protocol = require("realtime.protocol")
local session_bus = require("realtime.session_bus")
local audit = require("storage.audit")
local crypto = protocol.crypto

ffi.cdef([[
int inet_pton(int af, const char *src, void *dst);
]])
local AF_INET, AF_INET6 = 2, 10
local ip_addr_buf = ffi.new("uint8_t[16]")

local gateway = {}
local signer, current, previous

local identity_format = {
    { name = "kind", type = "string" },
    { name = "secret", type = "string" },
}

function gateway.initialize()
    local keys = schema.assert_space("service_identity", {
        temporary = false,
        format = identity_format,
        indexes = { { name = "primary", parts = { { 1, "string" } } } },
    })
    if not keys then
        keys = box.schema.space.create("service_identity", { format = identity_format })
        keys:create_index("primary", { parts = { 1, "string" } })
    end
    local row = keys:get("ed25519") or keys:insert({ "ed25519", digest.urandom(32) })
    signer = crypto.secret("ED25519", row[2])
    gateway.pin = digest.base64_encode(signer.public, { nowrap = true })
end

local function rotate()
    local now = clock.time()
    if previous and previous.offer.expires <= now then
        previous = nil
    end
    if current and current.offer.expires - now > 30 then
        return
    end
    local seed = digest.urandom(32)
    local secret = crypto.secret("X25519", seed)
    previous = current
    current = {
        offer = protocol.publish(signer, secret, math.floor(now) + 60),
        seed = seed,
        seen = {},
        count = 0,
    }
end

function gateway.bind(apps)
    local source_limit =
        throttle.parse(os.getenv("TRAAUTH_LOGIN_LIMIT"), { burst = 256, rate = 20 })
    assert(
        source_limit,
        "TRAAUTH_LOGIN_LIMIT 需为 <突发次数>/<每秒补充次数>，如 256/20"
    )
    local global_limit =
        throttle.parse(os.getenv("TRAAUTH_LOGIN_GLOBAL_LIMIT"), { burst = 1000, rate = 100 })
    assert(
        global_limit,
        "TRAAUTH_LOGIN_GLOBAL_LIMIT 需为 <突发次数>/<每秒补充次数>，如 1000/100"
    )
    local window_max_raw = os.getenv("TRAAUTH_LOGIN_WINDOW_MAX")
    local window_max =
        tonumber(window_max_raw and window_max_raw ~= "" and window_max_raw or "65536")
    assert(
        window_max and window_max >= 1024 and window_max <= 1000000 and window_max % 1 == 0,
        "TRAAUTH_LOGIN_WINDOW_MAX 需为 1024–1000000 之间的整数"
    )
    local global_bucket = throttle.new(global_limit.burst, global_limit.rate)
    local source_buckets, source_count = {}, 0
    local function admitted(client, now)
        local host = client and client.ip or "?"
        local bucket = source_buckets[host]
        if not bucket then
            if source_count >= 65536 then
                source_buckets, source_count = {}, 0
            end
            source_count = source_count + 1
            bucket = throttle.new(source_limit.burst, source_limit.rate)
            source_buckets[host] = bucket
        end
        return throttle.allow(bucket, now) and throttle.allow(global_bucket, now)
    end

    threads.export("traaauth.keys", function()
        rotate()
        local keys = { { offer = current.offer, seed = current.seed } }
        if previous then
            keys[2] = { offer = previous.offer, seed = previous.seed }
        end
        return keys
    end)

    local login_opts = { trusted_input = true }
    local invoke_opts = { trusted_input = true, return_json = true }

    threads.export("traaauth.login", function(key, enc, message, client)
        local slot = current.offer.key == key and current or previous
        if not slot or slot.offer.key ~= key or slot.offer.expires <= clock.time() then
            return { refused = 400 }
        end
        if not admitted(client, clock.monotonic()) then
            return { refused = 429 }
        end
        if slot.count >= window_max then
            return { refused = 503 }
        end
        if slot.seen[enc] then
            return { refused = 409 }
        end
        slot.seen[enc] = true
        slot.count = slot.count + 1
        local action = message.action or "login"
        local data, status, reason =
            apps.public(message.id, action, message.input, client, nil, login_opts)
        return { id = 0, status = status or 200, data = data, error = reason }
    end)
    threads.export("traaauth.invoke", function(id, session, message, client)
        local raw_data, status, reason =
            apps.public(id, message.action, message.input, client, session, invoke_opts)
        if raw_data then
            return { id = message.id, status = 200, raw_data = raw_data }
        end
        return { id = message.id, status = status or 500, error = reason }
    end)
    threads.export("traaauth.poll_wakes", function(since_seq)
        return session_bus.poll(since_seq, 30)
    end)
    threads.export("traaauth.wake_seq", function()
        return session_bus.seq()
    end)
    threads.export("traaauth.push_step", function(id, session, client)
        local start_seq = session_bus.seq()
        local result, status, reason = apps.push(id, session, client)
        if result then
            return { event = result, seq = start_seq }
        end
        if status == 401 or status == 403 or status == 404 then
            return {
                event = { type = "closed", status = status, error = reason },
                seq = start_seq,
            }
        end
        return { event = false, seq = start_seq }
    end)
    threads.export("traaauth.close", function(id, session, client)
        apps.close(id, session, client)
    end)
end

-- 每个 app 线程仅启动 1 个唤醒接收协程订阅 TX 唤醒总线，所有长连接在本地 app 线程休眠等待。
local links_by_app = {}
local recent_session_wakes, recent_session_count = {}, 0
local recent_app_wakes = {}
local wake_pump_started = false

local function wake_link(link, ev_seq, hint)
    link.woken_seq = ev_seq
    link.wake_hint = hint
    if link.wake_cond then
        link.wake_cond:signal()
    end
end

local function ensure_wake_pump()
    if wake_pump_started then
        return
    end
    wake_pump_started = true
    fiber.create(function()
        local ok_init, init_seq = pcall(function()
            return threads.call("tx", "traaauth.wake_seq")[1][1]
        end)
        local cursor = ok_init and tonumber(init_seq) or 0
        while true do
            local ok, batch = pcall(function()
                return threads.call("tx", "traaauth.poll_wakes", { cursor })[1][1]
            end)
            if ok and type(batch) == "table" then
                cursor = batch.seq or cursor
                if batch.reset then
                    for app_id, by_watch in pairs(links_by_app) do
                        recent_app_wakes[app_id] = cursor
                        for _, link in pairs(by_watch) do
                            wake_link(link, cursor, nil)
                        end
                    end
                elseif type(batch.events) == "table" then
                    for i = 1, #batch.events do
                        local ev = batch.events[i]
                        local app_id, watch_id, ev_seq, hint = ev.app, ev.id, ev.seq, ev.hint
                        local by_watch = links_by_app[app_id]
                        if not watch_id then
                            recent_app_wakes[app_id] = ev_seq
                            if by_watch then
                                for _, link in pairs(by_watch) do
                                    wake_link(link, ev_seq, nil)
                                end
                            end
                        else
                            local rkey = app_id .. "\0" .. watch_id
                            if recent_session_wakes[rkey] == nil then
                                if recent_session_count >= 4096 then
                                    recent_session_wakes, recent_session_count = {}, 0
                                end
                                recent_session_count = recent_session_count + 1
                            end
                            recent_session_wakes[rkey] = { seq = ev_seq, hint = hint }
                            local target = by_watch and by_watch[watch_id]
                            if target then
                                wake_link(target, ev_seq, hint)
                            end
                        end
                    end
                end
            else
                fiber.sleep(0.05)
            end
        end
    end)
end

local offer, receivers, upgrade_response
function gateway.offer()
    ensure_wake_pump()
    if not offer or offer.expires - clock.time() <= 30 then
        local keys = threads.call("tx", "traaauth.keys")[1][1]
        receivers = {}
        for _, item in ipairs(keys) do
            receivers[item.offer.key] = crypto.secret("X25519", item.seed)
        end
        offer = keys[1].offer
        upgrade_response = "HTTP/1.1 101 Switching Protocols\r\n"
            .. "Connection: Upgrade\r\n"
            .. "Upgrade: traaauth/3\r\n\r\n"
            .. protocol.pack(json.encode(offer))
    end
    return offer
end

local logins = fiber.channel(256)
local function login(receiver, envelope, client)
    local message, codec = protocol.receive(receiver, envelope)
    local reply =
        threads.call("tx", "traaauth.login", { envelope.key, envelope.enc, message, client })[1][1]
    if reply.refused then
        return nil, reply.refused
    end
    return reply, reply.status, codec, message.id, message.action
end

function gateway.login(envelope, client, advertised)
    advertised = advertised or gateway.offer()
    if type(envelope) ~= "table" or envelope.key ~= advertised.key then
        return nil, 400
    end
    local receiver = receivers[envelope.key]
    if not receiver then
        return nil, 400
    end
    logins:put(true)
    local ok, reply, status, codec, id, action = pcall(login, receiver, envelope, client)
    logins:get()
    if not ok then
        return nil, 400
    end
    return reply, status, codec, id, action
end

local function read(sock, timeout, limit)
    local n = protocol.length(assert(sock:read(4, timeout)), limit)
    local bytes = sock:read(n, timeout)
    assert(bytes and #bytes == n)
    return bytes
end

local function write(sock, bytes)
    assert(sock:write(bytes, 5) == #bytes)
end

local function stop(link)
    if link.closed then
        return
    end
    link.closed = true
    if link.wake_cond then
        link.wake_cond:signal()
    end
    link.sock:shutdown()
end

local function transmit(link, message)
    if message.raw_data then
        local id_str = type(message.id) == "number" and tostring(message.id)
            or json.encode(message.id)
        local body = '{"id":'
            .. id_str
            .. ',"status":'
            .. message.status
            .. ',"data":'
            .. message.raw_data
            .. "}"
        write(link.sock, protocol.pack(link.codec.seal_raw(body)))
        return
    end
    write(link.sock, protocol.pack(link.codec.seal(message)))
end

local function send(link, message)
    link.writer:put(true)
    if not link.closed and not pcall(transmit, link, message) then
        stop(link)
    end
    link.writer:get()
end

local function wait_locally(link, watch, wait_sec, start_seq)
    if type(watch) ~= "string" or type(wait_sec) ~= "number" or wait_sec <= 0 then
        return
    end
    local app_id = link.id
    local by_watch = links_by_app[app_id]
    if not by_watch then
        by_watch = {}
        links_by_app[app_id] = by_watch
    end
    by_watch[watch] = link
    local rkey = app_id .. "\0" .. watch
    local current_seq = start_seq or 0
    local seconds = wait_sec
    while not link.closed and type(seconds) == "number" and seconds > 0 do
        local app_wake = recent_app_wakes[app_id]
        if app_wake and app_wake > current_seq then
            break
        end
        local recent = recent_session_wakes[rkey]
        if recent and recent.seq > current_seq then
            current_seq = recent.seq
            if type(recent.hint) == "number" then
                seconds = recent.hint
            else
                break
            end
        end
        link.woken_seq = nil
        link.wake_hint = nil
        link.wake_cond:wait(seconds)
        if link.closed then
            break
        end
        if link.woken_seq and link.woken_seq > current_seq then
            current_seq = link.woken_seq
            if type(link.wake_hint) == "number" then
                seconds = link.wake_hint
            else
                break
            end
        else
            break
        end
    end
    if by_watch[watch] == link then
        by_watch[watch] = nil
        if not next(by_watch) then
            links_by_app[app_id] = nil
        end
    end
end

local function push(link)
    link.wake_cond = fiber.cond()
    while not link.closed do
        if link.follow then
            local f = link.follow
            link.follow = nil
            wait_locally(link, f.watch, f.wait, f.seq)
            if link.closed then
                return
            end
        end
        local step = threads.call(
            "tx",
            "traaauth.push_step",
            { link.id, link.session, link.client }
        )[1][1]
        local event = step and step.event
        if not event then
            return
        end
        if event.wait then
            wait_locally(link, event.watch, event.wait, step.seq)
        else
            local follow = event.follow
            if follow then
                event.follow = nil
                follow.seq = step.seq
            end
            link.follow = follow
            if link.ending and event.type == "closed" then
                return
            end
            send(link, event)
            if event.type == "closed" then
                link.session = nil
                stop(link)
                return
            end
        end
    end
end

local function invoke(link, message)
    if
        message.action == "login"
        or type(message.input) ~= "table"
        or message.input.session ~= nil
    then
        return { id = message.id, status = 400, error = "请求参数无效" }
    end
    return threads.call("tx", "traaauth.invoke", { link.id, link.session, message, link.client })[1][1]
end

local function respond(link, message)
    local ok, reply = pcall(invoke, link, message)
    if not ok then
        return stop(link)
    end
    send(link, reply)
    if
        reply.status == 401
        or (
            link.ending
            and reply.status == 200
            and (message.action == "logout" or message.action == "unbind")
        )
    then
        link.session = nil
        stop(link)
    end
end

local function serve(link)
    local sock = link.sock
    assert(sock:setsockopt("tcp", "TCP_NODELAY", true))
    local advertised = gateway.offer()
    write(sock, upgrade_response)
    local envelope = json.decode(read(sock, 5, 26 * 1024))
    local reply, status, codec, id, action = gateway.login(envelope, link.client, advertised)
    if not reply then
        return
    end
    link.codec, link.id = codec, id
    if status == 200 and action == "login" then
        assert(type(reply.data.session) == "string" and reply.data.session ~= "")
        link.session, reply.data.session = reply.data.session, nil
    end
    transmit(link, reply)
    if not link.session then
        return
    end

    link.writer = fiber.channel(1)
    fiber.create(function()
        pcall(push, link)
        if not link.ending then
            stop(link)
        end
    end)
    local slots, pending = fiber.channel(16), {}
    while not link.closed do
        local message = codec.open(read(sock))
        local number = message.id
        assert(
            type(number) == "number"
                and number % 1 == 0
                and number >= 1
                and number <= 2147483647
                and not pending[number]
                and type(message.action) == "string"
        )
        if message.action == "logout" or message.action == "unbind" then
            link.ending = true
            respond(link, message)
            link.ending = false
        else
            slots:put(true)
            pending[number] = true
            fiber.create(function()
                respond(link, message)
                pending[number] = nil
                slots:get()
            end)
        end
    end
end

function gateway.serve(sock, client)
    local link = { sock = sock, client = client }
    pcall(serve, link)
    stop(link)
    if link.session then
        threads.call("tx", "traaauth.close", { link.id, link.session, client })
    end
end

local function valid_ip(value)
    if type(value) ~= "string" or #value == 0 or #value > 45 then
        return false
    end
    return ffi.C.inet_pton(AF_INET, value, ip_addr_buf) == 1
        or ffi.C.inet_pton(AF_INET6, value, ip_addr_buf) == 1
end

local function json_response(status, body)
    return {
        status = status,
        headers = {
            ["content-type"] = "application/json; charset=utf-8",
            ["cache-control"] = "no-store",
            ["x-content-type-options"] = "nosniff",
        },
        body = json.encode(body),
    }
end

function gateway.start(host, port, apps)
    gateway.bind(apps)
    threads.eval("app", [[require('realtime.gateway').listen(...)]], { host, port })
    log.info("TraaAuth 软件接口正在监听 %s:%d", host, port)
    audit.add("信息", "网络", "软件接口已启动")
end

function gateway.listen(host, port)
    gateway.offer()
    local proxy = os.getenv("TRAAUTH_TRUSTED_PROXY")
    local function invoke_http(_, request)
        if request.method == "GET" and request.path == "/health" then
            return json_response(200, { ok = true })
        end
        if request.method ~= "GET" or request.path ~= "/api/realtime" then
            return json_response(404, { error = "接口不存在" })
        end
        local headers = request.headers
        if
            (headers.upgrade or ""):lower() ~= "traaauth/3"
            or not ("," .. (headers.connection or ""):lower() .. ","):match(",%s*upgrade%s*,")
            or headers["transfer-encoding"]
            or tonumber(headers["content-length"] or "0") ~= 0
        then
            return json_response(400, { error = "请升级实时连接" })
        end
        local peer = request.peer or {}
        local client = { ip = peer.host }
        if proxy and proxy ~= "" and peer.host == proxy then
            local forwarded = request.headers["x-real-ip"]
            if type(forwarded) == "string" and valid_ip(forwarded) then
                client.ip = forwarded
            end
        end
        gateway.serve(request.s, client)
        return server.DETACHED
    end
    local listener = server.new(host, port, {
        log_requests = false,
        handler = invoke_http,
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

return gateway
