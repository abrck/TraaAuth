-- 在 tests/data.lua 的空白测试目录中额外复制 sdk/，脚本自行启动本机授权接口。
local fio = require('fio')
assert(not fio.stat('data') and not fio.stat('resources'), '请使用空白测试目录')
assert(fio.mkdir('data'))
box.cfg({ app_threads=2, memtx_dir = 'data', wal_dir = 'data', vinyl_dir = 'data' })
require('core.store').initialize()
local channel = require('core.channel')
channel.initialize()
require('core.workspace').initialize()
local apps = require('apps')
local sdk = require('sdk.traaauth')
local app = assert(apps.handle({ op = 'create', name = 'SDK call',
    settings = {description='', free_mode=false, verify_interval=1, session_timeout=5} }))
local function invoke(action, input)
    return assert(apps.handle({ op = 'invoke', id = app.id, revision = app.revision,
        action = action, input = input or {} }, app.id))
end
local path = '/resources/' .. app.id .. '/backend/main.lua'
local original = assert(apps.handle({ op = 'read_resource', path = path }, app.id)).text
local source = original:gsub('public = {', [[public = {
        echo = function(ctx)
            sessions.check(ctx)
            if ctx.input.deny then ctx.reject(403, '请重新登录') end
            if ctx.input.fail then error('test') end
            return { value = ctx.input.value, valid_for = 0, session = false, update = {} }
        end,]])
app = assert(apps.handle({ op = 'save_source', path = path, expected = original, source = source }, app.id)).app
local card = invoke('issue', {unbinds=1})

require('core.http').start_public('127.0.0.1', 8081, apps.public)
local http, json = require('http.client'), require('json')
local keys, calls, offline = 0, 0, false
local function post(path, body, timeout)
    if path == '/api/key' then keys = keys + 1
    else
        assert(path == '/api/call')
        calls = calls + 1
        if offline then error('offline') end
    end
    local response = http.post('http://127.0.0.1:8081' .. path, json.encode(body), {timeout=timeout})
    return response.status, json.decode(response.body)
end
local fiber = require('fiber')
local stops, callbacks = 0, 0
local client = sdk.new(app.id, post, {
    public_key = channel.pin,
    on_stop = function() stops = stops + 1 end,
    on_update = function() error('unexpected update') end,
})
client.on('app_version', function(params)
    callbacks = callbacks + 1
    assert(params.channel == 'stable')
    return {version='1.2.3'}
end)
client.on('broken', function() error('private diagnostic') end)
local function refused(action, input, expected)
    local result, reason = client.call(action, input)
    assert(result == nil and type(reason) == 'string' and reason ~= '')
    if expected then assert(reason == expected) end
end
refused('echo')
assert(keys == 0 and calls == 0 and not client.authorized())
assert(client.login(card.key, 'sdk-call') and client.authorized())
local before = calls
for _, action in ipairs({'login', 'poll', 'confirm', 'reply', 'unbind', 'logout', 'bad-name', 1}) do refused(action) end
refused('echo', false)
refused('echo', {1})
refused('echo', {session=false})
assert(calls == before)
local input = {value={n=0, ok=false, text=''}}
local result = assert(client.call('echo', input))
assert(result.value.n == 0 and result.value.ok == false and result.value.text == '')
assert(result.valid_for == 0 and result.session == false and result.update and not input.session)
refused('missing', nil, '接口不存在')
refused('echo', {deny=true}, '请重新登录')
refused('echo', {fail=true}, '软件处理失败')
assert(client.authorized() and stops == 0)
local function current() return invoke('activity', {mode='sessions'}).items[1] end
local first = current()
local function query(method)
    local job = invoke('client_call', {session_id=first.id, method=method, params={channel='stable'}})
    for _ = 1, 100 do
        fiber.sleep(0.01)
        local reply = invoke('client_result', {id=job.id})
        if reply.status ~= 'pending' then return reply end
    end
    error('回调超时')
end
assert(query('app_version').result.version == '1.2.3' and callbacks == 1)
assert(query('unregistered').error == '未注册的函数')
assert(query('broken').error == '回调失败')
assert(current().touched == first.touched)
fiber.sleep(1.1)
assert(current().touched > first.touched and client.authorized())
assert(invoke('disconnect', {id=first.id}).closed)
fiber.sleep(0.05)
assert(not client.authorized() and stops == 1)
assert(client.login(card.key, 'sdk-call') and client.logout())
refused('echo')
assert(stops == 2 and not client.authorized())
assert(client.login(card.key, 'sdk-call'))
assert(client.unbind() == 0 and not client.authorized() and stops == 3)
assert(client.login(card.key, 'sdk-call'))
offline = true
refused('echo', nil, '无法连接验证服务器')
assert(not client.authorized() and stops == 4 and keys == 1)
print('Lua SDK: shared key, encrypted calls, callbacks, automatic confirmation, disconnect, logout, unbind and offline OK')
os.exit(0)
