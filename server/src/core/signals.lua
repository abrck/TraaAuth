local fiber = require("fiber")
local signals, waiters = {}, {}

-- 每次等待都在事务结束后开始。唤醒只提示重新读取，不携带业务数据；
-- 唤醒方可附带下一次检查的等待秒数（如确认续期后的间隔），等待方直接续等，省去一次空转 push。
function signals.wait(app, id, seconds)
    local pending = waiters[app] or {}
    if pending[id] then
        return false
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
    if not pending then
        return
    end
    if not id then
        for _, note in pairs(pending) do
            note.ready:signal()
        end
    elseif pending[id] then
        pending[id].hint = hint
        pending[id].ready:signal()
    end
end
return signals
