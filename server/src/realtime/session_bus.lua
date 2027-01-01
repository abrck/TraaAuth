-- 实时会话唤醒总线：TX 线程维护环形唤醒队列并广播给各 app_threads 监听协程，
-- 彻底解放每条连接对 TX 协程与 net_msg_max 槽位的长期占用。
local fiber = require("fiber")
local table_new = require("table.new")
local bus = {}

local RING_SIZE = 8192
local ring = {}
local seq = 0
local bus_cond = fiber.cond()

local function publish(app, id, hint)
    seq = seq + 1
    ring[(seq - 1) % RING_SIZE + 1] = { seq = seq, app = app, id = id, hint = hint }
    bus_cond:broadcast()
end

function bus.seq()
    return seq
end

function bus.poll(since_seq, timeout)
    local cursor = tonumber(since_seq) or 0
    if cursor == seq then
        bus_cond:wait(timeout or 30)
    end
    if cursor == seq then
        return { seq = seq, events = {} }
    end
    if cursor < 0 or seq - cursor > RING_SIZE then
        return { seq = seq, reset = true }
    end
    local events = table_new(seq - cursor, 0)
    for s = cursor + 1, seq do
        events[#events + 1] = ring[(s - 1) % RING_SIZE + 1]
    end
    return { seq = seq, events = events }
end

function bus.wake(app, id, hint)
    publish(app, id, hint)
end

function bus.clear(app)
    publish(app, nil, nil)
end

return bus
