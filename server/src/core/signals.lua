local fiber = require("fiber")
local signals, waiters = {}, {}

-- 每次等待都在事务结束后开始。唤醒只提示重新读取，不携带业务数据。
function signals.wait(app, id, seconds)
    local pending = waiters[app] or {}
    if pending[id] then
        return false
    end
    waiters[app] = pending
    local ready = fiber.cond()
    pending[id] = ready
    local ok, reason = pcall(ready.wait, ready, seconds)
    pending[id] = nil
    if not next(pending) then
        waiters[app] = nil
    end
    if not ok then
        error(reason, 0)
    end
    return true
end

function signals.wake(app, id)
    local pending = waiters[app]
    if not pending then
        return
    end
    if not id then
        for _, ready in pairs(pending) do
            ready:signal()
        end
    elseif pending[id] then
        pending[id]:signal()
    end
end
return signals
