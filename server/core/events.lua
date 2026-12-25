local clock = require("clock")
local events = {}
local limit = 512
local started = math.floor(clock.time() * 1000)
local recent, serial = {}, 0

-- 只在核心调用处传入固定摘要。这里不收集原始异常、请求、路径或软件标识。
function events.add(level, source, message)
    serial = serial + 1
    recent[(serial - 1) % limit + 1] = {
        serial = serial,
        time = math.floor(clock.time() * 1000),
        level = level,
        source = source,
        message = message,
    }
end

function events.read(request)
    local after = request.after
    if type(after) == "nil" then
        after = 0
    end
    if type(after) ~= "number" or after < 0 or after % 1 ~= 0 then
        return nil, 400, "日志序号无效"
    end
    if request.started ~= started then
        after = 0
    end
    local first = math.max(1, serial - limit + 1)
    local items = setmetatable({}, { __serialize = "seq" })
    for i = math.max(after + 1, first), serial do
        table.insert(items, recent[(i - 1) % limit + 1])
    end
    return { started = started, first = first, items = items }
end

return events
