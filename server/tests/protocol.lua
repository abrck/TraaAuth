-- 仅用于服务端测试的 traaauth/3 客户端握手与加密帧收发辅助模块。
local socket = require("socket")
local clock = require("clock")
local json = require("json")
local errno = require("errno")
local digest = require("digest")
local wire = require("realtime.protocol")
local crypto = wire.crypto
local hpke = wire.hpke
local max_frame = 96 * 1024
local info = "TraaAuth/3 login"

local proto = {}

local function encode(bytes)
    return digest.base64_encode(bytes, { nowrap = true })
end

local function u32(n)
    return string.char(
        math.floor(n / 16777216),
        math.floor(n / 65536) % 256,
        math.floor(n / 256) % 256,
        n % 256
    )
end

local function advertisement(key, expires)
    assert(type(expires) == "number" and expires % 1 == 0 and expires > clock.time())
    return "TraaAuth/3 signing\0" .. key .. string.format("%.0f", expires)
end

function proto.decode(encoded, length)
    assert(type(encoded) == "string" and #encoded <= max_frame)
    local raw = digest.base64_decode(encoded)
    assert((not length or #raw == length) and encode(raw) == encoded)
    return raw
end

function proto.verify(pin, offer)
    local public = proto.decode(offer.key, 32)
    local message = advertisement(public, offer.expires)
    assert(crypto.verify(proto.decode(pin, 32), message, proto.decode(offer.signature, 64)))
    return public
end

local function direction(ctx, label, encrypt)
    local key = hpke.export(ctx, label, 32)
    local high, low = 0, 0
    return function(body)
        assert(high < 4294967296)
        local nonce = "\0\0\0\0" .. u32(high) .. u32(low)
        low = low + 1
        if low == 4294967296 then
            high, low = high + 1, 0
        end
        return crypto.aead(encrypt, key, nonce, label, body)
    end
end

local function codec(ctx, client)
    local c2s = direction(ctx, "TraaAuth/3 c2s", client)
    local s2c = direction(ctx, "TraaAuth/3 s2c", not client)
    local seal, open = client and c2s or s2c, client and s2c or c2s
    return {
        seal = function(message)
            return seal(json.encode(message))
        end,
        open = function(payload)
            local message = json.decode(open(payload))
            assert(type(message) == "table")
            return message
        end,
    }
end

function proto.login(pin, offer, id, input, action)
    action = action or "login"
    local public = proto.verify(pin, offer)
    local secret = crypto.secret("X25519", digest.urandom(32))
    local ctx = hpke.setup(crypto.dh(secret, public), secret.public, public, info)
    local message = { version = 3, id = id, action = action, input = input }
    local ciphertext = crypto.aead(true, ctx.key, ctx.nonce, "", json.encode(message))
    return { key = offer.key, enc = encode(secret.public), body = encode(ciphertext) },
        codec(ctx, true)
end

local function remaining(deadline)
    local seconds = deadline - clock.monotonic()
    assert(seconds > 0, "连接已超时")
    return seconds
end

local function read_bytes(link, n, deadline)
    while true do
        local seconds = deadline - clock.monotonic()
        if seconds <= 0 then
            return nil, "timeout"
        end
        local data = link.socket:read(n, seconds)
        if data and #data == n then
            return data
        end
        if data then
            assert(false, "连接已断开")
        end
        if link.socket.errno then
            local code = link.socket:errno()
            if
                code ~= 0
                and code ~= errno.ETIMEDOUT
                and code ~= errno.EINTR
                and code ~= errno.EAGAIN
            then
                assert(false, "连接已断开")
            end
        end
        if clock.monotonic() >= deadline then
            return nil, "timeout"
        end
    end
end

local function write_bytes(link, bytes, deadline)
    assert(link.socket:write(bytes, remaining(deadline)) == #bytes, "发送失败")
end

local function receive_frame(link, deadline)
    local header, err = read_bytes(link, 4, deadline)
    if not header then
        return nil, err
    end
    local payload = read_bytes(link, wire.length(header), deadline)
    assert(payload, "连接已断开")
    return payload
end

function proto.receive(link, deadline)
    local frame, err = receive_frame(link, deadline)
    if not frame then
        return nil, err
    end
    return link.codec.open(frame)
end

function proto.send(link, message, deadline)
    write_bytes(link, wire.pack(link.codec.seal(message)), deadline)
end

function proto.handshake(link, host, port, pin, app_id, input, deadline, action, extra_headers)
    link.socket = assert(socket.tcp_connect(host, port, remaining(deadline)))
    assert(link.socket:setsockopt("tcp", "TCP_NODELAY", true))
    local authority = host:find(":", 1, true) and "[" .. host .. "]" or host
    local req = "GET /api/realtime HTTP/1.1\r\nHost: "
        .. authority
        .. ":"
        .. port
        .. "\r\nConnection: Upgrade\r\nUpgrade: traaauth/3\r\n"
        .. (extra_headers or "")
        .. "\r\n"
    write_bytes(link, req, deadline)
    local headers, size = {}, 0
    while size < 8192 do
        local chunk = assert(read_bytes(link, 1, deadline), "连接已断开")
        headers[#headers + 1] = chunk
        size = size + 1
        if
            size >= 4
            and headers[#headers - 3] .. headers[#headers - 2] .. headers[#headers - 1] .. chunk == "\r\n\r\n"
        then
            break
        end
    end
    headers = table.concat(headers)
    assert(headers:sub(-4) == "\r\n\r\n", "协议升级失败")
    headers = headers:lower()
    assert(
        headers:match("^http/1%.1 101[%s]")
            and headers:match("\r\nupgrade:[ \t]*traaauth/3[ \t]*\r\n")
            and headers:match("\r\nconnection:[ \t]*upgrade[ \t]*\r\n"),
        "协议升级失败"
    )
    local frame = assert(receive_frame(link, deadline), "连接已断开")
    local decoded, offer = pcall(json.decode, frame)
    if not decoded then
        error("验证响应无效", 0)
    end
    local signed, envelope, client_codec = pcall(proto.login, pin, offer, app_id, input, action)
    if not signed then
        error("验证响应无效", 0)
    end
    link.codec = client_codec
    write_bytes(link, wire.pack(json.encode(envelope)), deadline)
    local received, result = pcall(proto.receive, link, deadline)
    if not received then
        if type(result) == "string" and result:find("连接已断开", 1, true) then
            error("连接已断开", 0)
        end
        error("验证响应无效", 0)
    end
    if not result then
        error("连接已超时", 0)
    end
    assert(result.id == 0, "验证响应无效")
    return result
end

function proto.preauth(port, app_id, pin, action, input, headers, timeout)
    local link = {}
    local deadline = clock.monotonic() + (timeout or 5)
    local ok, result = pcall(
        proto.handshake,
        link,
        "127.0.0.1",
        port,
        pin,
        app_id,
        input,
        deadline,
        action,
        headers
    )
    if link.socket then
        pcall(link.socket.close, link.socket)
    end
    if not ok then
        error(result, 0)
    end
    return result
end

return proto
