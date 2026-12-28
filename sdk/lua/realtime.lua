local socket = require("socket")
local clock = require("clock")
local json = require("json")
local errno = require("errno")
local wire = require("sdk.lua.transport")
local realtime = {}

local function remaining(deadline)
    local seconds = deadline - clock.monotonic()
    assert(seconds > 0, "连接已超时")
    return seconds
end

local function read(link, n, deadline)
    while true do
        local seconds = deadline - clock.monotonic()
        if seconds <= 0 then
            return nil, "timeout"
        end
        local data = link.socket:read(n, seconds)
        if data and #data == n then
            return data
        end
        -- 空串或不足 n 字节是关闭；nil 是超时，可能略早于 clock 截止，回到循环重读。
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

local function receive(link, deadline)
    local header, err = read(link, 4, deadline)
    if not header then
        return nil, err
    end
    local payload = read(link, wire.length(header), deadline)
    -- 帧头已读入后超时或断线说明流已错位，无法续读，按断线处理。
    assert(payload, "连接已断开")
    return payload
end

local function write(link, bytes, deadline)
    assert(link.socket:write(bytes, remaining(deadline)) == #bytes, "发送失败")
end

function realtime.login(link, options, app_id, input, deadline)
    local host, port = options.host, options.port
    local connect = options.connect or socket.tcp_connect
    link.socket = assert(connect(host, port, remaining(deadline)))
    if not options.connect then
        assert(link.socket:setsockopt("tcp", "TCP_NODELAY", true))
    end
    local authority = host:find(":", 1, true) and "[" .. host .. "]" or host
    write(
        link,
        "GET /api/realtime HTTP/1.1\r\nHost: "
            .. authority
            .. ":"
            .. port
            .. "\r\nConnection: Upgrade\r\nUpgrade: traaauth/3\r\n\r\n",
        deadline
    )
    -- 升级响应头限 8 KiB：分隔符读取没有总长度上限，逐字节累计使异常端点无法在
    -- 截止时间内撑大内存。收集进表最后拼接，避免逐字节复制整个已读头部。
    local headers, size = {}, 0
    while size < 8192 do
        local chunk = assert(read(link, 1, deadline), "连接已断开")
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
    local frame = assert(receive(link, deadline), "连接已断开")
    local decoded, offer = pcall(json.decode, frame)
    if not decoded then
        error("验证响应无效", 0)
    end
    -- 验签、信封封装失败属于协议/验证失败，与连接或读写失败区分。
    local signed, envelope, codec = pcall(wire.login, options.public_key, offer, app_id, input)
    if not signed then
        error("验证响应无效", 0)
    end
    link.codec = codec
    write(link, wire.pack(json.encode(envelope)), deadline)
    local received, result = pcall(realtime.receive, link, deadline)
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

function realtime.receive(link, deadline)
    local frame, err = receive(link, deadline)
    if not frame then
        return nil, err
    end
    return link.codec.open(frame)
end

function realtime.send(link, message, deadline)
    write(link, wire.pack(link.codec.seal(message)), deadline)
end

return realtime
