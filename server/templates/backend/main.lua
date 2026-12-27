local auth = require("backend.auth")
local sessions = require("backend.sessions")
local calls = require("backend.calls")

local function run(ctx)
    if ctx.input == "" then
        return ctx.name .. " 已就绪"
    end
    return ctx.name .. "：" .. ctx.input
end

local manage
local scope = require("traaauth").scope
if not scope or scope == "manage" then
    local activity = require("backend.activity")
    manage = require("backend.licenses")
    manage.devices = require("backend.devices").list
    manage.activity = activity.list
    manage.disconnect = activity.disconnect
    manage.client_call = function(ctx)
        local input = ctx.input
        return { id = calls.request(ctx, input.session_id, input.method, input.params) }
    end
    manage.client_send = function(ctx)
        local input = ctx.input
        local accepted, reason = calls.send(ctx, input.session_id, input.method, input.params)
        if not accepted then
            ctx.reject(409, reason == "busy" and "会话调用队列已满" or "会话已结束")
        end
        return { accepted = true }
    end
    manage.client_result = function(ctx)
        return calls.result(ctx, ctx.input.id)
    end
    manage.integration = require("backend.integration")
    manage.import_text_preview = require("backend.importer").preview
    manage.import_text = require("backend.importer").import
end

return {
    run = run,
    manage = manage,
    internal = { push = calls.push, close = sessions.close },
    public = {
        login = auth.login,
        confirm = calls.confirm,
        reply = calls.reply,
        logout = sessions.logout,
        unbind = auth.unbind,
    },
}
