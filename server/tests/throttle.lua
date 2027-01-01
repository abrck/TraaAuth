-- 登录握手令牌桶：来源与全局各自限速，超限时与拒绝信封一样直接断开连接。
local apps = require("admin.apps_service")
local json = require("json")
local socket = require("socket")
local uuid = require("uuid")
local wire = require("realtime.protocol")
local proto = require("tests.protocol")
local throttle = require("infra.throttle")
local test = require("tests.realtime")

-- 令牌桶补充、积攒上限与 env 解析（TRAAUTH_LOGIN_LIMIT / TRAAUTH_LOGIN_GLOBAL_LIMIT 使用同一规则）。
do
    local bucket = throttle.new(2, 2)
    assert(throttle.allow(bucket, 100) and throttle.allow(bucket, 100.1))
    assert(not throttle.allow(bucket, 100.2))
    assert(throttle.allow(bucket, 100.6), "0.4 秒补充 0.8 个令牌后应恢复一次")
    assert(not throttle.allow(bucket, 100.9))
    assert(throttle.allow(bucket, 200.5), "长时间空闲最多积攒到突发上限")
    assert(throttle.allow(bucket, 200.5), "令牌最多积攒到突发上限")
    assert(not throttle.allow(bucket, 200.5))
    local parsed = assert(throttle.parse("5/0", nil))
    assert(parsed.burst == 5 and parsed.rate == 0)
    assert(throttle.parse(nil, parsed) == parsed and throttle.parse("", parsed) == parsed)
    assert(not throttle.parse("0/1", nil) and not throttle.parse("5/-1", nil))
    assert(not throttle.parse("5/", nil) and not throttle.parse("x/y", nil))
end

local app = assert(apps.create("Throttle"))
local pin = require("realtime.gateway").pin
local port = test.port

-- 原始握手以便附带 X-Real-IP 模拟不同来源（本套件配置 TRAAUTH_TRUSTED_PROXY=127.0.0.1）。
local function attempt(ip, key)
    local sock = assert(socket.tcp_connect("127.0.0.1", port, 5))
    assert(sock:setsockopt("tcp", "TCP_NODELAY", true))
    local request = "GET /api/realtime HTTP/1.1\r\nHost: 127.0.0.1\r\n"
        .. "Connection: Upgrade\r\nUpgrade: traaauth/3\r\n"
    if ip then
        request = request .. "X-Real-IP: " .. ip .. "\r\n"
    end
    request = request .. "\r\n"
    assert(sock:write(request, 5) == #request)
    local head = ""
    while not head:find("\r\n\r\n", 1, true) do
        local byte = sock:read(1, 5)
        assert(type(byte) == "string" and #byte == 1, "升级响应不完整")
        head = head .. byte
    end
    assert(head:match("^HTTP/1.1 101"), head)
    local offer = json.decode(assert(sock:read(wire.length(assert(sock:read(4, 5))), 5)))
    local envelope, codec = proto.login(pin, offer, app.id, { key = key, device = "throttle" })
    local payload = wire.pack(json.encode(envelope))
    assert(sock:write(payload, 5) == #payload)
    local header = sock:read(4, 5)
    local reply
    if type(header) == "string" and #header == 4 then
        reply = codec.open(assert(sock:read(wire.length(header), 5)))
    end
    sock:close()
    return reply
end

-- 本套件以 TRAAUTH_LOGIN_LIMIT=5/0、TRAAUTH_LOGIN_GLOBAL_LIMIT=20/0 启动：不补充，便于精确计数。
local function accepted(ip)
    local reply =
        assert(attempt(ip, uuid.str()), "未超过限额的登录应到达业务并返回拒绝帧")
    -- 随机卡密按业务拒绝返回 403 帧，与限流后的直接断开放区分。
    assert(reply.id == 0 and reply.status == 403, tostring(reply.status))
end

for _ = 1, 5 do
    accepted(nil)
end
assert(attempt(nil, uuid.str()) == nil, "同一来源超过突发后应断开")
-- 其他来源的配额独立于已耗尽来源，各自用满 5 次，恰好耗尽全局 20 次突发。
for _, ip in ipairs({ "10.0.0.1", "10.0.0.2", "10.0.0.3" }) do
    for _ = 1, 5 do
        accepted(ip)
    end
    assert(attempt(ip, uuid.str()) == nil, "该来源超过突发后应断开")
end
assert(attempt("10.0.0.4", uuid.str()) == nil, "全局突发耗尽后全新来源也应断开")
print("Login handshake token buckets per source and global OK")
