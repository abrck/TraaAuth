-- 仅用于使用默认验证间隔的隔离软件。标准输入依次为软件 ID、签名公钥和测试卡密，每行一项。
local clock = require('clock')
local fiber = require('fiber')
local http = require('http.client').new()
local json = require('json')
local sdk = require('sdk.traaauth')
local device = 'sdk-timing'
local requests

local function post(path, data, timeout)
    local body = next(data) and json.encode(data) or '{}'
    requests[path] = requests[path] + 1
    local response = http:post('http://127.0.0.1:8081' .. path, body, {
        keepalive_idle = 30, keepalive_interval = 10,
        timeout = timeout, follow_location = false, no_proxy = '*',
        headers = {['Content-Type'] = 'application/json'},
    })
    return response.status, json.decode(response.body)
end

local function fail(message)
    io.stderr:write(message, '\n')
    os.exit(1)
end

local function measure(group, action, fn, ...)
    requests = {['/api/key'] = 0, ['/api/call'] = 0}
    local start = clock.monotonic()
    local ok, result = pcall(fn, ...)
    local ms = (clock.monotonic() - start) * 1000
    if not ok or (action ~= 'wait' and not result) then fail(group .. ' ' .. action .. ' 失败') end
    -- 没有会话时 SDK 也会返回退出成功。
    if action == 'logout' and requests['/api/call'] == 0 then fail('退出未发送业务请求') end
    print(('%s\t%s\t%.3f\t%d\t%d'):format(group, action, ms, requests['/api/key'], requests['/api/call']))
    return result
end

local id, pin, card = io.read('*l', '*l', '*l')
if not card or id == '' or pin == '' or card == '' then fail('请输入软件 ID、签名公钥和测试卡密') end

print('场景\t操作\t毫秒\t/api/key\t/api/call')
local client = measure('初次', 'sdk.new', sdk.new, id, post, {public_key = pin})
measure('初次', 'login', client.login, card, device)
measure('初次', 'wait', fiber.sleep, 11)
if not client.authorized() then fail('自动验证失败') end
measure('初次', 'logout', client.logout)

measure('复用', 'login', client.login, card, device)
measure('复用', 'logout', client.logout)

local fresh = measure('新建', 'sdk.new', sdk.new, id, post, {public_key = pin})
measure('新建', 'login', fresh.login, card, device)
measure('新建', 'logout', fresh.logout)
