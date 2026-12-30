local proto = require("tests.protocol")
local clock = require("clock")
local test = { port = tonumber(os.getenv("TRAAUTH_PUBLIC_PORT")) or 8081 }

function test.connect(id, pin, input)
    local link = { events = {}, id = 0 }
    local reply = proto.handshake(
        link,
        "127.0.0.1",
        test.port,
        pin,
        id,
        input,
        clock.monotonic() + 5
    )
    if reply.status ~= 200 then
        link.socket:close()
    end
    return link, reply
end

local function check(action, reply, expected)
    assert(
        reply.status == (expected or 200),
        action .. " " .. tostring(reply.status) .. " " .. tostring(reply.error)
    )
    if reply.status ~= 200 then
        return assert(reply.error)
    end
    return assert(reply.data)
end

function test.login(id, pin, input, expected)
    local link, reply = test.connect(id, pin, input)
    local data = check("login", reply, expected)
    if reply.status == 200 then
        assert(not data.session)
    end
    return link, data
end

function test.preauth(id, pin, action, input, expected)
    local reply = proto.preauth(test.port, id, pin, action, input)
    return check(action, reply, expected)
end

function test.request(link, action, input, expected)
    local deadline = clock.monotonic() + 5
    link.id = link.id + 1
    if not input or not next(input) then
        input = setmetatable({}, { __serialize = "map" })
    end
    proto.send(link, { id = link.id, action = action, input = input }, deadline)
    while true do
        local message = proto.receive(link, deadline)
        if message.id then
            assert(message.id == link.id)
            return check(action, message, expected)
        end
        table.insert(link.events, message)
    end
end

function test.event(link, timeout)
    return table.remove(link.events, 1)
        or table.remove(link.deferred or {}, 1)
        or proto.receive(link, clock.monotonic() + (timeout or 5))
end

function test.closed(link, timeout)
    local deadline = clock.monotonic() + (timeout or 1)
    local closed
    while true do
        local ok, message = pcall(proto.receive, link, deadline)
        if not ok then
            assert(tostring(message):find("连接已断开", 1, true), tostring(message))
            break
        end
        assert(message, "未收到断开通知")
        assert(clock.monotonic() <= deadline, "未收到断开通知")
        if message.type == "closed" then
            closed = message
        end
    end
    link.socket:close()
    return closed
end

return test
