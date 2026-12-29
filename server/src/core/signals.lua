local fiber = require("fiber")
local signals, waiters, wakes = {}, {}, {}

-- 每次等待都在事务结束后开始。唤醒只提示重新读取，不携带业务数据；
-- 唤醒方可附带下一次检查的等待秒数（如确认续期后的间隔），等待方直接续等，省去一次空转 push。
-- 无人等待时保留一次唤醒，下一次 wait 立即返回，挑战帧发出后的快速确认或推送不会因先到而丢失。
function signals.wait(app, id, seconds)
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

function signals.wake(app, id, hint)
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
    -- 保留的唤醒按软件有界，超出时整体重置；丢失的项只会退回普通等待。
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
function signals.clear(app)
    local pending = waiters[app]
    if pending then
        for _, note in pairs(pending) do
            note.ready:signal()
        end
    end
    waiters[app] = nil
    wakes[app] = nil
end

return signals
