-- 实时会话唤醒总线：TX 线程维护环形唤醒队列并广播给各 app_threads 监听协程，
-- 彻底解放每条连接对 TX 协程与 net_msg_max 槽位的长期占用；同时保留同线程本地 wait 供单测使用。
local fiber = require("fiber")
local bus, waiters, wakes = {}, {}, {}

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
    local events = {}
    for s = cursor + 1, seq do
        events[#events + 1] = ring[(s - 1) % RING_SIZE + 1]
    end
    return { seq = seq, events = events }
end

function bus.wait(app, id, seconds)
    local pending = waiters[app] or {}
    if pending[id] then
        return false
    end
    local queued = wakes[app]
    local hint = queued and queued.items[id]
    if hint ~= nil then
        queued.items[id] = nil
        queued.count = queued.count - 1
        if queued.count == 0 then
            wakes[app] = nil
        end
        return hint
    end
    waiters[app] = pending
    local note = { ready = fiber.cond(), hint = nil }
    pending[id] = note
    local ok, reason = pcall(note.ready.wait, note.ready, seconds)
    pending[id] = nil
    if not next(pending) then
        waiters[app] = nil
    end
    if not ok then
        error(reason, 0)
    end
    return note.hint or true
end

function bus.wake(app, id, hint)
    publish(app, id, hint)
    local pending = waiters[app]
    if not id then
        if pending then
            for _, note in pairs(pending) do
                note.ready:signal()
            end
        end
        return
    end
    if pending and pending[id] then
        pending[id].hint = hint
        pending[id].ready:signal()
        return
    end
    local queued = wakes[app]
    if not queued or queued.count >= 4096 then
        queued = { items = {}, count = 0 }
        wakes[app] = queued
    end
    if queued.items[id] == nil then
        queued.count = queued.count + 1
    end
    queued.items[id] = hint or true
end

function bus.clear(app)
    publish(app, nil, nil)
    local pending = waiters[app]
    if pending then
        for _, note in pairs(pending) do
            note.ready:signal()
        end
    end
    waiters[app] = nil
    wakes[app] = nil
end

return bus
