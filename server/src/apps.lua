local store = require("core.store")
local signals = require("core.signals")
local runtime = require("core.runtime")
local workspace = require("core.workspace")
local apps = { handle = require("core.management").handle }

function apps.load_projects()
    for _, app in ipairs(store.list()) do
        workspace.load(app.id)
    end
end

local function dispatch(id, scope, action, input, client, session)
    local app = store.get(id)
    if not app then
        return nil, 404, "软件不存在"
    end
    if not app.enabled then
        return nil, 403, "软件已停用"
    end
    return runtime.invoke(app, scope, action, input, client, session)
end

function apps.public(id, action, input, client, session)
    return dispatch(id, "public", action, input, client, session)
end

function apps.close(id, session, client)
    return dispatch(id, "internal", "close", {}, client, session)
end

function apps.push(id, session, client)
    return dispatch(id, "internal", "push", {}, client, session)
end

-- 唤醒可携带下一次等待秒数；连续提示时继续等待，普通唤醒或超时后回到 push。
-- 返回 false 表示同一会话已有等待方。
local function await(id, watch, resumed)
    while type(resumed) == "number" do
        resumed = signals.wait(id, watch, resumed)
        if resumed == false then
            break
        end
    end
    return resumed
end

-- follow 来自上一条事件随帧带回的等待计划，先按它等待再进入 push，避免挑战帧后空转一次 push。
function apps.next_event(id, session, client, follow)
    if follow then
        if await(id, follow.watch, signals.wait(id, follow.watch, follow.wait)) == false then
            return nil, 409, "会话已在等待消息"
        end
    end
    while true do
        local result, status, reason = apps.push(id, session, client)
        if not result or not result.wait then
            return result, status, reason
        end
        if await(id, result.watch, signals.wait(id, result.watch, result.wait)) == false then
            return nil, 409, "会话已在等待消息"
        end
    end
end

return apps
