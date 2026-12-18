-- 在没有 data 和 resources 的独立服务端副本中执行，见 README。
local fio = require('fio')
local fiber = require('fiber')
local clock = require('clock')
assert(not fio.stat('data') and not fio.stat('resources'), '请使用空白测试目录')
assert(fio.mkdir('data'))
box.cfg({ memtx_dir = 'data', wal_dir = 'data', vinyl_dir = 'data' })
require('core.store').initialize()
require('core.workspace').initialize()
local apps = require('apps')

local function create(name)
    return assert(apps.handle({ op = 'create', name = name, settings = {
        description = '', free_mode = false, verify_device = true, verify_interval = 1, session_timeout = 15,
    } }))
end

local function invoke(app, action, input)
    return apps.handle({ op = 'invoke', id = app.id, revision = app.revision,
        action = action, input = input or {} }, app.id)
end

local client = { ip = '192.0.2.1' }
local function login(app, card, device)
    local result = assert(apps.public(app.id, 'login', { key = card.key, device = device }, client))
    return { session = result.session }
end

local function sessions(app, expected)
    local rows = assert(invoke(app, 'activity', { mode = 'sessions' })).items
    assert(#rows == expected)
    local by_id = {}
    for _, row in ipairs(rows) do
        assert(row.id and not by_id[row.id] and not row.slot and not row.digest and not row.session)
        by_id[row.id] = row
    end
    return by_id
end

-- 直接读业务返回的等待时长，避免把网络调度误差算进首次确认。
do
    local app = assert(apps.handle({op='create', name='Stagger'}))
    local input = login(app, assert(invoke(app, 'issue')), 'client')
    local runtime = require('core.runtime')
    local start = clock.time()
    local first = assert(runtime.invoke(app, 'public', 'poll', input, client))
    assert(first.wait >= 5 - (clock.time() - start) and first.wait <= 10)
    local again = assert(runtime.invoke(app, 'public', 'poll', input, client))
    assert(again.wait <= first.wait and first.watch == again.watch)
    assert(apps.public(app.id, 'logout', input, client))
end

local a, b = create('Activity A'), create('Activity B')
local card = assert(invoke(a, 'issue', { max_devices = 2, days = 1, unbinds = 3 }))
local other = login(b, assert(invoke(b, 'issue')), 'first')
local first = login(a, card, 'first')
local first_id, initial = next(sessions(a, 1))
assert(initial.online and initial.status == 'online' and initial.timeout == 15 and initial.verify_interval == 1)
assert(initial.started == initial.touched and initial.key == card.key and initial.license == card.id)
fiber.sleep(0.05)
local verify = assert(apps.public(a.id, 'poll', first, client))
assert(verify.type == 'verify')
local proof = {session=first.session, challenge=verify.challenge}
assert(apps.public(a.id, 'confirm', proof, client).valid_for == 15)
local repeated, conflict = apps.public(a.id, 'confirm', proof, client)
assert(not repeated and conflict == 409)
local renewed = sessions(a, 1)[first_id]
assert(renewed.started == initial.started and renewed.touched > initial.touched)
assert(renewed.deadline > initial.deadline and math.abs(renewed.deadline - renewed.touched - 15) < 0.01)
assert(math.abs(renewed.retained_until - renewed.deadline - 300) < 0.01)

local second = login(a, card, 'second')
local both = sessions(a, 2)
both[first_id] = nil
local second_id = next(both)
assert(invoke(a, 'overview').sessions == 2)
assert(apps.public(a.id, 'logout', first, client).logged_out)
local exited = sessions(a, 2)[first_id]
assert(not exited.online and exited.status == 'logout' and exited.ended >= renewed.touched)
assert(exited.touched == renewed.touched and exited.retained_until == renewed.retained_until)
assert(invoke(a, 'overview').sessions == 1)

local again = login(a, card, 'first')
local function already_ended(id)
    local result, code = invoke(a, 'disconnect', { id = id })
    assert(not result and code == 409)
end
already_ended(first_id)
assert(invoke(a, 'disconnect', { id = second_id }).closed)
already_ended(second_id)
local result, code = apps.public(a.id, 'poll', second, client)
assert(not result and code == 401)
assert(apps.public(a.id, 'poll', again, client))
assert(apps.public(b.id, 'poll', other, client))
assert(invoke(a, 'overview').sessions == 1 and invoke(b, 'overview').sessions == 1)
local state = sessions(a, 3)
assert(state[first_id].status == 'logout' and state[first_id].ended == exited.ended)
assert(state[second_id].status == 'disconnected' and not state[second_id].online)
local license = invoke(a, 'licenses').items[1]
assert(license.bound == 2 and license.sessions == 1 and license.unbinds == 3)
assert(license.expires == renewed.license_expires)
local devices = invoke(a, 'devices').items
assert(#devices == 2 and devices[1].online and not devices[2].online)
local events = invoke(a, 'activity', { mode = 'audit' }).items
local ends = { [first_id] = '退出', [second_id] = '结束会话' }
for _, event in ipairs(events) do
    if event.action ~= '登录' then
        assert(ends[event.session_id] == event.action and event.time == state[event.session_id].ended)
        ends[event.session_id] = nil
    end
end
assert(#events == 5 and not next(ends))
print('同卡双设备、定向验证续期、退出重登、单次结束、审查关联与跨软件隔离通过')

-- 缺少截止时间的临时记录只展示已知内容，不再从审查表推算状态。
local _, live = require('core.data').open(a.id, clock.time())
local info = live.get('recent:' .. first_id)
info.deadline, info.timeout, info.license_expires, info.status, info.ended = nil, nil, nil, nil, nil
live.set('recent:' .. first_id, info, 300)
local old = sessions(a, 3)[first_id]
assert(not old.online and old.status == 'offline' and not old.ended and not old.deadline)
assert(#invoke(a, 'activity', { mode = 'audit' }).items == 5)
print('缺少截止时间时保留未知原因，不改审查记录')

-- 导入即将到期的测试卡，不改服务器时钟或会话期限。
local c = create('Activity C')
local short = { key = require('uuid').str(), expires = clock.time() + 2 }
assert(invoke(c, 'import_cards', { items = { short } }).count == 1)
local current = login(c, short, 'third')
local id, before = next(sessions(c, 1))
assert(before.online and before.license_expires < before.deadline)
fiber.sleep(math.max(0, before.license_expires - clock.time()) + 0.05)
local expired = sessions(c, 1)[id]
assert(not expired.online and expired.status == 'expired' and expired.ended == before.license_expires)
assert(invoke(c, 'overview').sessions == 0 and invoke(c, 'licenses').items[1].sessions == 0)
assert(not invoke(c, 'devices').items[1].online)
local ok, status, reason = apps.public(c.id, 'poll', current, client)
assert(not ok and status == 403 and reason == '授权已到期')
print('卡密先到期后，概览、卡密、会话、设备与终端结果一致')
os.exit(0)
