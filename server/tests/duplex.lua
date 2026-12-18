-- 在隔离的服务端实例运行，公开请求均经实际加密 HTTP 通道。
local apps = require('apps')
local http = require('http.client')
local json = require('json')
local fiber = require('fiber')
local clock = require('clock')
local digest = require('digest')
local app = assert(apps.handle{op='create', name='Duplex', settings={
    description='', free_mode=false, verify_interval=1, session_timeout=5,
}})
local other = assert(apps.handle{op='create', name='Other'})
local function invoke(action, input, expected, target)
    target = target or app
    local result, code, reason = apps.handle({op='invoke', id=target.id, revision=target.revision,
        action=action, input=input or {}}, target.id)
    assert((code or 200) == (expected or 200), reason or action)
    return result
end
local endpoint = 'http://127.0.0.1:' .. (os.getenv('TRAAUTH_PUBLIC_PORT') or '8081')
local exchange = require('sdk.transport').client(require('core.channel').pin, function(path, data, timeout)
    local response = http.post(endpoint .. path, next(data) and json.encode(data) or '{}', {
        timeout=timeout, headers={['Content-Type']='application/json'},
    })
    return response.status, json.decode(response.body)
end)
local function public(action, input, expected)
    local status, reply = exchange(app.id, action, input)
    assert(status == (expected or 200), action .. ' ' .. tostring(status))
    return reply.data
end
local card = invoke('issue', {max_devices=2})
local function login(device)
    return public('login', {key=card.key, device=device}).session
end
local function current(device)
    for _, row in ipairs(invoke('activity', {mode='sessions'}).items) do
        if row.device == digest.sha256_hex(device) and row.online then return row end
    end
end
local a, b = login('A'), login('B')
local first, second = current('A'), current('B')
assert(first.id ~= second.id)
public('heartbeat', {session=a}, 404)
local call = {session_id=first.id, method='app_version', params={channel='stable'}}
invoke('client_call', call, 409, other)
local job = invoke('client_call', call)
invoke('client_call', call, 409)
assert(invoke('client_result', job, 200, other).status == 'expired')
local msg = public('poll', {session=a})
assert(msg.type == 'call' and msg.id == job.id and msg.params.channel == 'stable')
public('reply', {session=b, id=job.id, result={version='B'}}, 409)
assert(invoke('client_result', job).status == 'pending')
local answer = {session=a, id=job.id, result={version='A'}}
assert(public('reply', answer).accepted)
public('reply', answer, 409)
assert(invoke('client_result', job).result.version == 'A')
assert(current('A').deadline == first.deadline)
print('Two devices and two apps: targeted delivery, one outstanding call, unique receipt, unchanged deadline OK')
local challenge = public('poll', {session=a})
assert(challenge.type == 'verify')
assert(public('poll', {session=a}).challenge == challenge.challenge)
local waiting = current('A')
assert(waiting.deadline == first.deadline and not waiting.challenge)
public('confirm', {session=a, challenge='invalid'}, 409)
public('confirm', {session=b, challenge=challenge.challenge}, 409)
local confirm = {session=a, challenge=challenge.challenge}
assert(public('confirm', confirm).valid_for == 5)
public('confirm', confirm, 409)
assert(current('A').deadline > first.deadline)
call.params = {}
local pending = invoke('client_call', call)
local empty = public('poll', {session=a})
assert(empty.type == 'call' and json.encode(empty.params) == '{}')
assert(public('logout', {session=a}).logged_out)
assert(invoke('client_result', pending).status == 'expired')
local fresh = login('A')
invoke('client_call', call, 409)
public('reply', {session=fresh, id=pending.id, result={}}, 409)
local wait = fiber.channel(1)
fiber.create(function()
    local status = exchange(app.id, 'poll', {session=fresh})
    wait:put(status)
end)
fiber.sleep(0.05)
assert(invoke('disconnect', {id=current('A').id}).closed)
assert(wait:get(0.6) == 401)
print('One-use confirmation, previous login invalidated, pending call cleared, sleeping poll woken OK')
local abandoned = public('poll', {session=b})
assert(abandoned.type == 'verify')
fiber.sleep(math.max(0, second.deadline - clock.time()) + 0.05)
public('confirm', {session=b, challenge=abandoned.challenge}, 401)
assert(not current('B'))
print('No confirmation: expired on the original server deadline OK')

-- 挑战发出后到达的调用，和确认后唤醒的调用都不能等到下个确认周期。
local token = login('A')
local target = current('A').id
local verify = public('poll', {session=token})
local request = {session_id=target, method='app_version', params={}}
local queued = invoke('client_call', request)
assert(public('confirm', {session=token, challenge=verify.challenge}).valid_for == 5)
local message = public('poll', {session=token})
assert(message.type == 'call' and message.id == queued.id)
assert(public('reply', {session=token, id=message.id, result={}}).accepted)
verify = public('poll', {session=token})
assert(public('confirm', {session=token, challenge=verify.challenge}).valid_for == 5)
local received = fiber.channel(1)
fiber.create(function() received:put(public('poll', {session=token})) end)
fiber.sleep(0.05)
local pushed = invoke('client_call', request)
message = assert(received:get(0.6))
assert(message.type == 'call' and message.id == pushed.id)
assert(public('logout', {session=token}).logged_out)
print('Queued and newly pushed callbacks after confirmation OK')

-- 同卡的并发登录只能产生一个名额，失败的事务不能重复写审查记录。
local single = invoke('issue', {days=1, max_devices=1})
local done = fiber.channel(16)
for i = 1, 16 do
    fiber.create(function()
        local status, reply = exchange(app.id, 'login', {key=single.key, device='one'})
        done:put({status=status, reply=reply})
    end)
end
local winner
for i = 1, 16 do
    local result = assert(done:get(5))
    if result.status == 200 then
        assert(not winner)
        winner = result.reply.data.session
    else
        assert(result.status == 409)
    end
end
assert(winner)
local logins = 0
for _, item in ipairs(invoke('activity', {mode='audit'}).items) do
    if item.key == single.key and item.action == '登录' then logins = logins + 1 end
end
assert(logins == 1)
assert(public('logout', {session=winner}).logged_out)
print('Concurrent single-card login: one session, one audit record, 15 expected conflicts OK')
