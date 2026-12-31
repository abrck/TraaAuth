local digest = require("digest")
local clock = require("clock")
local wire = require("core.wire")
local crypto = wire.crypto
local json = require("json")
local threads = require("threads")
local throttle = require("core.throttle")
local channel = {}
local fiber = require("fiber")
local signer, current, previous

function channel.initialize()
    local unsupported = "不支持此 service_identity 格式，请使用原版本打开备份"
    local format = {
        { name = "kind", type = "string" },
        { name = "secret", type = "string" },
    }
    local keys = box.space.service_identity
    if keys then
        assert(keys.engine == "memtx" and keys.temporary == false, unsupported)
        local saved = keys:format()
        assert(#saved == #format, unsupported)
        for i, field in ipairs(format) do
            assert(saved[i].name == field.name and saved[i].type == field.type, unsupported)
        end
        local primary = keys.index.primary
        assert(
            primary
                and #primary.parts == 1
                and primary.parts[1].fieldno == 1
                and primary.parts[1].type == "string",
            unsupported
        )
    else
        keys = box.schema.space.create("service_identity", { format = format })
        keys:create_index("primary", { parts = { 1, "string" } })
    end
    local row = keys:get("ed25519") or keys:insert({ "ed25519", digest.urandom(32) })
    signer = crypto.secret("ED25519", row[2])
    channel.pin = digest.base64_encode(signer.public, { nowrap = true })
end

-- 短期接收密钥和已接收的封装一起轮换。重启后旧信封无法解密。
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
        offer = wire.publish(signer, secret, math.floor(now) + 60),
        seed = seed,
        seen = {},
        count = 0,
    }
end

-- 长期签名密钥、重放记录和业务事务只在 TX 线程中使用。
function channel.bind(apps)
    -- 未认证登录按来源与全局各设一个令牌桶。突发容量允许重启后整批终端同时重连；
    -- 每秒补充限制持续洪泛，避免大量登录事务挤占 TX。默认值可用环境变量调整。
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
                -- 来源表有界：超出时整体清空重新计数，内存不随来源数无限增长。
                source_buckets, source_count = {}, 0
            end
            source_count = source_count + 1
            bucket = throttle.new(source_limit.burst, source_limit.rate)
            source_buckets[host] = bucket
        end
        -- 来源超限时不消耗全局令牌；全局超限时来源令牌已扣减，持续洪泛的来源不会更宽松。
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
        local data, status, reason = apps.public(message.id, action, message.input, client)
        return { id = 0, status = status or 200, data = data, error = reason }
    end)
    threads.export("traaauth.invoke", function(id, session, message, client)
        local data, status, reason = apps.public(id, message.action, message.input, client, session)
        return { id = message.id, status = status or 200, data = data, error = reason }
    end)
    threads.export("traaauth.next_event", function(id, session, client, follow)
        local result, status, reason = apps.next_event(id, session, client, follow)
        if result then
            return result
        end
        -- 会话被服务端终止（授权失效、设备封禁、软件停用或删除）时先回传终态帧，
        -- SDK 才能按服务端原因停止，而不是把主动断开当成本地网络错误。
        if status == 401 or status == 403 or status == 404 then
            return { type = "closed", status = status, error = reason }
        end
        return false
    end)
    threads.export("traaauth.close", function(id, session, client)
        apps.close(id, session, client)
    end)
end

-- 每个网络线程只在轮换时取一次短期密钥。对外只返回已签名的公钥。
local offer, receivers
function channel.offer()
    if not offer or offer.expires - clock.time() <= 30 then
        local keys = threads.call("tx", "traaauth.keys")[1][1]
        receivers = {}
        for _, item in ipairs(keys) do
            receivers[item.offer.key] = crypto.secret("X25519", item.seed)
        end
        offer = keys[1].offer
    end
    return offer
end

-- 限制未提交的登录事务，避免一批激活挤占 WAL 完成通知和会话续期。
local logins = fiber.channel(256)
local function login(receiver, envelope, client)
    local message, codec = wire.receive(receiver, envelope)
    local reply =
        threads.call("tx", "traaauth.login", { envelope.key, envelope.enc, message, client })[1][1]
    -- 同一信封的响应密钥和序号也相同，拒绝重放时绝不能再生成加密响应。
    if reply.refused then
        return nil, reply.refused
    end
    return reply, reply.status, codec, message.id, message.action
end

function channel.login(envelope, client, advertised)
    advertised = advertised or channel.offer()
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
    local n = wire.length(assert(sock:read(4, timeout)), limit)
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
    link.sock:shutdown()
end

local function transmit(link, message)
    write(link.sock, wire.pack(link.codec.seal(message)))
end

-- 加密计数和写入顺序必须一致，推送和请求应答共用同一写锁。
local function send(link, message)
    link.writer:put(true)
    if not link.closed and not pcall(transmit, link, message) then
        stop(link)
    end
    link.writer:get()
end

local function push(link)
    while not link.closed do
        local event = threads.call(
            "tx",
            "traaauth.next_event",
            { link.id, link.session, link.client, link.follow }
        )[1][1]
        -- 随帧带回的等待计划不进线协议，仅用于下一次 next_event 先等待再检查。
        local follow = event and event.follow
        if follow then
            event.follow = nil
        end
        link.follow = follow
        if not event then
            return
        end
        -- 退出/解绑会同时唤醒推送并使会话失效；此时由请求应答负责结束连接，
        -- 不能再发 closed 帧抢占应答的写入顺序（否则客户端先收到 401 而误报）。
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
    local advertised = channel.offer()
    write(
        sock,
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: traaauth/3\r\n\r\n"
            .. wire.pack(json.encode(advertised))
    )
    local envelope = json.decode(read(sock, 5, 26 * 1024))
    local reply, status, codec, id, action = channel.login(envelope, link.client, advertised)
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
        -- 退出或解绑提交会同时唤醒推送，先由发起该操作的请求写完应答。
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

function channel.serve(sock, client)
    local link = { sock = sock, client = client }
    pcall(serve, link)
    stop(link)
    -- shutdown 唤醒读写，回调返回后由 socket.tcp_server 关闭连接。
    if link.session then
        threads.call("tx", "traaauth.close", { link.id, link.session, client })
    end
end

return channel
