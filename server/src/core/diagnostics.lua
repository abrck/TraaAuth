local clock = require("clock")
local utf8 = require("utf8")
local reject = require("core.sandbox").reject
local report = {}
local diagnostics = {}
local events = require("core.events")
local diagnostic_limit = 50

function report.clear(id)
    diagnostics[id] = nil
end

function report.list(id)
    return { items = diagnostics[id] or setmetatable({}, { __serialize = "seq" }) }
end

function report.remember(id, issue)
    local items = diagnostics[id] or {}
    issue.serial = items[1] and items[1].serial + 1 or 1
    issue.time = math.floor(clock.time())
    issue.first, issue.count = issue.time, 1
    for i, old in ipairs(items) do
        if
            old.action == issue.action
            and old.message == issue.message
            and old.revision == issue.revision
            and old.path == issue.path
            and old.line == issue.line
            and old.stamp == issue.stamp
        then
            issue.first, issue.count = old.first, old.count + 1
            table.remove(items, i)
            break
        end
    end
    table.insert(items, 1, issue)
    items[diagnostic_limit + 1] = nil
    diagnostics[id] = items
    events.add("错误", "业务", "Lua 业务执行失败，请在对应软件查看运行诊断")
end

function report.call(handler, ctx, env, files, issue)
    local ok, result = xpcall(handler, function(err)
        if type(err) == "table" and err.reject == reject then
            return err
        end
        -- 只认本次环境的出错帧：从出错处向调用方向找第一个业务帧，不解释自定义异常文本。
        -- 计数钩子、require 和数据访问由运行时或核心抛出，跳过这些帧仍可定位业务调用处。
        local frame, direct
        for level = 2, 8 do
            local info = debug.getinfo(level, "Slf")
            if not info then
                break
            end
            if info.what ~= "C" and getfenv(info.func) == env then
                frame, direct = info, level == 2
                break
            end
        end
        if not frame then
            return err
        end
        local path = frame.source:match("^@(.+)$")
        local item = files[path]
        if not item then
            return err
        end
        issue.message = "Lua 业务执行失败"
        if
            direct
            and type(err) == "string"
            and err:find("attempt to perform arithmetic on ", 1, true)
            and err:match("a nil value%)?$")
        then
            issue.message = "空值参与了算术运算"
        end
        if #path <= 1024 and utf8.len(path) and not path:find("[%c:\\]") then
            issue.path, issue.stamp = path, item.stamp
            if frame.currentline > 0 then
                issue.line = frame.currentline
            end
        end
        return err
    end, ctx)
    if not ok then
        error(result, 0)
    end
    return result
end

return report
