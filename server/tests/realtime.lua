local rt = require("sdk.lua.realtime")
local clock = require("clock")
local test = { port = tonumber(os.getenv("TRAAUTH_PUBLIC_PORT")) or 8081 }

function test.connect(id, pin, input)
    local link = { events = {}, id = 0 }
    local reply = rt.login(
        link,
        { host = "127.0.0.1", port = test.port, public_key = pin },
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

function test.request(link, action, input, expected)
    local deadline = clock.monotonic() + 5
    link.id = link.id + 1
    if not input or not next(input) then
        input = setmetatable({}, { __serialize = "map" })
    end
    rt.send(link, { id = link.id, action = action, input = input }, deadline)
    while true do
        local message = rt.receive(link, deadline)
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
        or rt.receive(link, clock.monotonic() + (timeout or 5))
end

-- 管理操作分次提交，推送可以合批也可以分帧。
-- 定时 verify 帧转入 link.deferred，由显式的 rt.event 消费，不打断批次读取。
function test.items(link, count)
    local items = {}
    repeat
        local event = table.remove(link.events, 1) or rt.receive(link, clock.monotonic() + 5)
        if event.type ~= "batch" then
            assert(event.type == "verify")
            link.deferred = link.deferred or {}
            table.insert(link.deferred, event)
        else
            assert(#event.items > 0 and #event.items <= 16)
            for _, item in ipairs(event.items) do
                table.insert(items, item)
            end
        end
    until #items >= count
    assert(#items == count)
    return items
end

function test.closed(link, timeout)
    local deadline = clock.monotonic() + (timeout or 1)
    local closed
    while true do
        local ok, message = pcall(rt.receive, link, deadline)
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
