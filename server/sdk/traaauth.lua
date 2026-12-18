-- post(path, body, timeout) 在当前 fiber 内返回 HTTP 状态码和解码后的 JSON。
local fiber = require('fiber')
local clock = require('clock')
local sdk = {}
local internal = {login=true, logout=true, unbind=true, poll=true, confirm=true, reply=true}
local function valid_name(name)
    return type(name) == 'string' and #name <= 64 and name:match('^[%a_][%w_]*$')
end

function sdk.new(app_id, post, options)
    assert(type(app_id) == 'string' and app_id:match('^[%x%-]+$'), '软件 ID 无效')
    assert(type(post) == 'function', '请提供网络请求函数')
    local exchange = require('sdk.transport').client(assert(options.public_key, '请预置服务端签名公钥'), post)
    local client, handlers = {}, {}
    local session, deadline, worker

    local function stop(reason)
        if not session then return nil, reason end
        local running = worker
        session, worker = nil, nil
        if running and running ~= fiber.self() and running:status() ~= 'dead' then running:cancel() end
        if options.on_stop then options.on_stop(reason) end
        return nil, reason
    end

    function client.authorized()
        if session and clock.monotonic() >= deadline then stop('会话已到期') end
        return session ~= nil
    end

    local function request(action, input)
        local timeout = action == 'poll' and 25 or 5
        if input.session and action ~= 'logout' then
            timeout = math.min(timeout, deadline - clock.monotonic())
            if timeout <= 0 then return nil, '会话已到期' end
        end
        local ok, status, body = pcall(exchange, app_id, action, input, timeout)
        if not ok or type(body) ~= 'table' then return nil, '无法连接验证服务器' end
        if status ~= 200 then return nil, body.error or '验证失败', status end
        if body.protocol ~= 'traaauth/1' or type(body.data) ~= 'table' then return nil, '验证响应无效' end
        return body.data
    end

    local function lease(data, start)
        local ttl = data.valid_for
        if type(ttl) ~= 'number' or not (ttl > 0 and ttl <= 86400) then return false end
        deadline = start + ttl
        return deadline > clock.monotonic()
    end

    local function listen(token)
        while session == token and client.authorized() do
            local msg, reason = request('poll', {session=token})
            if session ~= token or not client.authorized() then return end
            if not msg then return stop(reason) end
            if msg.type == 'verify' and type(msg.challenge) == 'string' then
                local start = clock.monotonic()
                local data, err = request('confirm', {session=token, challenge=msg.challenge})
                if session ~= token or not client.authorized() then return end
                if not data or not lease(data, start) then return stop(err or '验证响应无效') end
            elseif msg.type == 'call' and type(msg.id) == 'string' and valid_name(msg.method) and type(msg.params) == 'table' then
                local reply = {session=token, id=msg.id}
                local handler = handlers[msg.method]
                if handler then
                    local ok, result = pcall(handler, msg.params)
                    if ok and type(result) == 'table' then reply.result = result
                    else reply.error = '回调失败' end
                else reply.error = '未注册的函数' end
                if session ~= token or not client.authorized() then return end
                local ack, err, status = request('reply', reply)
                if session ~= token then return end
                if status ~= 409 and (not ack or not ack.accepted) then return stop(err or '回执无效') end
            elseif msg.type ~= 'idle' then return stop('验证响应无效') end
        end
    end

    function client.on(name, fn)
        assert(valid_name(name) and type(fn) == 'function', '请提供函数名和回调')
        handlers[name] = fn
    end

    function client.login(key, device)
        if client.authorized() then return nil, '请先退出当前会话' end
        local start = clock.monotonic()
        local data, reason = request('login', {key=key, device=device})
        if not data then return nil, reason end
        if type(data.session) ~= 'string' or data.session == '' or not lease(data,start) then return nil, '验证响应无效' end
        session = data.session
        worker = fiber.new(function(token)
            local ok = pcall(listen, token)
            if not ok and token == session then stop('接收消息失败') end
        end, session)
        if data.update and options.on_update then options.on_update(data.update.version, data.update.url) end
        return true
    end

    function client.call(action, input)
        if not client.authorized() then return nil, '请重新登录' end
        if not valid_name(action) or internal[action] then return nil, '操作名无效或已保留' end
        if input == nil then input = {} end
        if type(input) ~= 'table' then return nil, '请提供参数表' end
        local fields = {session=session}
        for k,v in pairs(input) do
            if type(k) ~= 'string' or k == 'session' then return nil, '参数名无效或已保留' end
            fields[k] = v
        end
        local data, reason, status = request(action, fields)
        if session ~= fields.session or not client.authorized() then return nil, '请重新登录' end
        if not data and (not status or status == 401) then return stop(reason) end
        return data, reason
    end

    function client.unbind()
        if not client.authorized() then return nil, '请重新登录' end
        local token = session
        local result, reason, status = request('unbind', {session=token})
        if token == session and (result or not status or status == 401) then stop(reason or '设备已解绑') end
        if not result then return nil, reason end
        return result.remaining
    end

    function client.logout()
        if not session then return true end
        local token = session
        stop('已退出')
        local result, reason = request('logout', {session=token})
        if not result then return nil, reason end
        return result.logged_out == true
    end
    return client
end

return sdk
