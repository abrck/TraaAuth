local auth = require('auth')
local sessions = require('sessions')
local calls = require('calls')

local function run(ctx)
    if ctx.input == "" then return ctx.name .. " 已就绪" end
    return ctx.name .. "：" .. ctx.input
end

local manage
if require('traaauth').scope ~= 'public' then
    local activity = require('activity')
    manage = require('licenses')
    manage.devices = require('devices').list
    manage.activity = activity.list
    manage.disconnect = activity.disconnect
    manage.client_call = function(ctx)
        local input = ctx.input
        return {id=calls.request(ctx, input.session_id, input.method, input.params)}
    end
    manage.client_result = function(ctx) return calls.result(ctx, ctx.input.id) end
end

return {
    run = run,
    manage = manage,
    public = {
        login = auth.login,
        poll = calls.poll,
        confirm = calls.confirm,
        reply = calls.reply,
        logout = sessions.logout,
        unbind = auth.unbind,
    },
}
