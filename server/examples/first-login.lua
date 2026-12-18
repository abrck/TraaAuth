local http = require('http.client').new()
local json = require('json')
local sdk = require('sdk.traaauth')

local base = os.getenv('TRAAUTH_URL') or 'http://127.0.0.1:8081'
local device = os.getenv('TRAAUTH_DEVICE') or 'first-login'
local function post(path, data, timeout)
    local body = next(data) and json.encode(data) or '{}'
    local response = http:post(base .. path, body, {
        keepalive_idle = 30, keepalive_interval = 10,
        timeout = timeout, follow_location = false, headers = {['Content-Type'] = 'application/json'},
    })
    return response.status, json.decode(response.body)
end

local function fail(message)
    io.stderr:write(message, '\n')
    os.exit(1)
end

local points = arg[1] == '--points'
if points then
    -- 避免标准输入预读后续命令，确保等待时能立即看到查询结果。
    io.stdin:setvbuf('no')
    io.stdout:setvbuf('line')
end

local id, pin, card = io.read('*l', '*l', '*l')
if not card or card == '' then fail('请依次输入软件 ID、签名公钥和卡密') end
local ok, client = pcall(sdk.new, id, post, {public_key = pin})
if not ok then fail('请检查软件 ID 和签名公钥') end

local function check(action, success, reason)
    if not success then fail(action .. '失败：' .. (reason or '验证失败')) end
    print(action .. '成功')
    return success
end

local query_failed = false
local function query_points()
    local result, reason = client.call('my_points', {})
    if not result or type(result.points) ~= 'number'
        or (result.unit ~= nil and type(result.unit) ~= 'string') then
        local message = '积分查询失败：' .. (reason or '积分格式不正确')
        if not client.authorized() then fail(message) end
        io.stderr:write(message, '\n')
        query_failed = true
        return
    end
    query_failed = false
    print('我的积分：' .. result.points .. (result.unit or ''))
end

client.on('app_version', function() return {version='1.2.3'} end)
check('登录', client.login(card, device))
if points then
    local socket = require('socket')
    query_points()
    print('按回车重新查询，输入 q 回车退出。')
    while client.authorized() do
        if socket.iowait(0, 'R', 0.25) == 'R' then
            local line = io.read('*l')
            if not line or line == 'q' then break end
            if line == '' then query_points() end
        end
    end
    if not client.authorized() then fail('授权已结束') end
end
check('退出', client.logout())
if query_failed then os.exit(1) end
