local fiber = require("fiber")
local clock = require("clock")
local transport = require("sdk.lua.transport")
local json = require("json")
local realtime = require("sdk.lua.realtime")
local sdk = {}
local internal = { login = true, logout = true, unbind = true, confirm = true, reply = true }
local object = { __serialize = "map" }
local max_input = 16 * 1024

local function valid_name(name)
    return type(name) == "string" and #name <= 64 and name:match("^[%a_][%w_]*$")
end

-- JSON 对象或顶层键均为字符串的普通表；解码的数组（__serialize="seq"）与强制数组化的表不接受。
local function valid_object(value)
    if type(value) ~= "table" then
        return false
    end
    local mt = getmetatable(value)
    if
        type(mt) == "table"
        and rawget(mt, "__serialize") ~= nil
        and rawget(mt, "__serialize") ~= "map"
    then
        return false
    end
    for name in pairs(value) do
        if type(name) ~= "string" then
            return false
        end
    end
    return true
end

local function lease(link, data, start)
    local ttl = data and data.valid_for
    if type(ttl) ~= "number" or not (ttl > 0 and ttl <= 86400) then
        return false
    end
    link.deadline = start + ttl
    return link.deadline > clock.monotonic()
end

local function response(message)
    if type(message.status) ~= "number" then
        return nil, "验证响应无效"
    end
    if message.status ~= 200 then
        local reason = type(message.error) == "string" and message.error or "验证失败"
        return nil, reason, message.status
    end
    if type(message.data) ~= "table" then
        return nil, "验证响应无效"
    end
    return message.data, nil, 200
end

function sdk.new(app_id, options)
    assert(
        type(app_id) == "string" and #app_id == 36 and app_id:match("^[%x%-]+$"),
        "软件 ID 无效"
    )
    assert(
        type(options.host) == "string" and options.host:match("^[%w_.:%-]+$"),
        "服务器地址无效"
    )
    assert(
        type(options.port) == "number"
            and options.port % 1 == 0
            and options.port >= 1
            and options.port <= 65535,
        "端口无效"
    )
    assert(pcall(transport.decode, options.public_key, 32), "请预置服务端签名公钥")
    local client, handlers = {}, {}
    local current, connecting, last_stop

    local function stop(link, reason)
        if current ~= link then
            return
        end
        current = nil
        link.stop_reason = reason
        -- 正常结束清空；异常结束保留原因，供之后的无会话 logout 报告（与 C 的终止原因一致）。
        if reason == "已退出" or reason == "设备已解绑" then
            last_stop = nil
        else
            last_stop = reason
        end
        -- listen 阻塞在 socket 读取上，close 不会唤醒它；取消该 fiber 使其退出并释放旧连接。
        if link.listen and link.listen:id() ~= fiber.id() then
            pcall(link.listen.cancel, link.listen)
        end
        pcall(link.socket.close, link.socket)
        link.events:close()
        for _, pending in pairs(link.pending) do
            pending.channel:close()
        end
        if options.on_stop then
            pcall(options.on_stop, reason)
        end
    end

    function client.authorized()
        if current and clock.monotonic() >= current.deadline then
            stop(current, "会话已到期")
        end
        return current ~= nil
    end

    local function request(link, action, input)
        if current ~= link or not client.authorized() then
            return nil, "请重新登录"
        end
        local started = clock.monotonic()
        local deadline = math.min(link.deadline, started + 5)
        -- 序号分配、加密和整帧写入共用一把锁。等待应答时释放，供其他 fiber 发包。
        if not link.writer:get(math.max(0, deadline - clock.monotonic())) then
            stop(link, "发送超时")
            return nil, "发送超时"
        end
        if current ~= link then
            link.writer:put(true)
            return nil, "请重新登录"
        end
        local id = link.next_id
        link.next_id = id % 2147483647 + 1
        local pending = fiber.channel(1)
        link.pending[id] = { channel = pending, action = action }
        local ok = pcall(realtime.send, link, { id = id, action = action, input = input }, deadline)
        link.writer:put(true)
        local message
        if ok then
            while true do
                -- confirm 可能续期租约：每次按当前租约截止和发起后 5 秒重算等待上限。
                local wait_until = math.min(link.deadline, started + 5)
                local now = clock.monotonic()
                if wait_until <= now then
                    break
                end
                message = pending:get(wait_until - now)
                if message or current ~= link then
                    break
                end
            end
        end
        if not message then
            link.pending[id] = nil
            if current ~= link then
                return nil, link.stop_reason or "请重新登录"
            end
            stop(link, "无法连接验证服务器")
            return nil, "无法连接验证服务器"
        end
        local data, reason, status = response(message)
        if
            not data
            and (not status or status == 401 or status % 1 ~= 0 or status < 400 or status > 599)
        then
            stop(link, reason)
        end
        return data, reason, status
    end

    local function send_replies(link, replies)
        local ack, err, status = request(link, "reply", { items = replies })
        if status ~= 409 and (not ack or ack.accepted ~= true) then
            stop(link, err or "回执无效")
        end
        return current == link
    end

    local function dispatch(link, items)
        assert(type(items) == "table" and #items >= 1 and #items <= 16)
        local replies = {}
        local overhead = #'{"items":[]}'
        local bytes = overhead
        for _, item in ipairs(items) do
            assert(
                type(item) == "table"
                    and valid_name(item.method)
                    and valid_object(item.params)
                    and (
                        item.type == "notify" or (item.type == "call" and type(item.id) == "string")
                    )
            )
            local handler = handlers[item.method]
            local ok, result
            if handler then
                ok, result = pcall(handler, item.params)
            end
            if current ~= link or not client.authorized() then
                return
            end
            if item.type == "call" then
                local reply = { id = item.id }
                if not handler then
                    reply.error = "未注册的函数"
                elseif ok and valid_object(result) then
                    reply.result = result
                elseif ok then
                    -- 结果不是具名字段的表时只回错误，避免服务端拒绝整批回执并结束会话。
                    reply.error = "回调结果无效或过大"
                else
                    reply.error = "回调失败"
                end
                local encoded, text = pcall(json.encode, reply)
                if not encoded or #text + overhead > max_input then
                    reply = { id = item.id, error = "回调结果无效或过大" }
                    text = json.encode(reply)
                end
                if bytes + #text > max_input then
                    if not send_replies(link, replies) then
                        return
                    end
                    replies, bytes = {}, overhead
                end
                -- 回调可能复用并修改同一张表，按本次编码保留快照。
                replies[#replies + 1] = json.decode(text)
                bytes = bytes + #text + 1
            end
        end
        if #replies > 0 then
            send_replies(link, replies)
        end
    end

    local function listen(link)
        while current == link and client.authorized() do
            local msg, err = realtime.receive(link, link.deadline)
            if current ~= link then
                return
            end
            if not msg then
                -- 读到截止时间仍无数据：confirm 可能刚续期租约，回到循环按新截止时间重试；确已到期由 authorized() 停止。
                assert(err == "timeout")
            elseif msg.id ~= nil then
                local pending = assert(link.pending[msg.id])
                link.pending[msg.id] = nil
                pending.channel:put(msg)
                -- 成功退出或解绑后服务端立即断开，交给发起方报告正常结束。
                if
                    msg.status == 200 and (pending.action == "logout" or pending.action == "unbind")
                then
                    return
                end
                -- 401 后服务端随即断开；由接收方按服务端原因结束会话，避免先读到 EOF 报成接收失败。
                if msg.status == 401 then
                    local _, reason = response(msg)
                    stop(link, reason)
                    return
                end
            elseif msg.type == "closed" then
                -- 服务端主动终止会话的终态帧：按原因结束，不再当作网络错误。
                stop(link, type(msg.error) == "string" and msg.error or "会话已结束")
                return
            else
                assert(msg.type == "batch" or msg.type == "verify")
                -- 队列满时等待处理 fiber 消化，避免把本地背压误判为断线。
                if
                    not link.events:put(
                        msg,
                        math.max(0, math.min(5, link.deadline - clock.monotonic()))
                    )
                then
                    -- 回调长时间占用处理 fiber 时明确以积压停止，避免静默拖到请求超时。
                    stop(link, "回调积压")
                    return
                end
            end
        end
    end

    local function handle(link)
        while current == link do
            local msg = link.events:get()
            if not msg or current ~= link then
                return
            end
            if msg.type == "verify" then
                if
                    type(msg.challenge) ~= "string"
                    or #msg.challenge < 1
                    or #msg.challenge > 64
                    or not msg.challenge:match("^%x+$")
                then
                    return stop(link, "验证响应无效")
                end
                local start = clock.monotonic()
                local data, err = request(link, "confirm", { challenge = msg.challenge })
                if not lease(link, data, start) then
                    return stop(link, err or "验证响应无效")
                end
            else
                dispatch(link, msg.items)
            end
        end
    end

    function client.on(name, fn)
        assert(valid_name(name) and type(fn) == "function", "请提供函数名和回调")
        handlers[name] = fn
    end

    function client.login(key, device)
        if client.authorized() then
            return nil, "请先退出当前会话"
        end
        if connecting then
            return nil, "正在登录"
        end
        -- 网络让出期间禁止并发登录，避免建立多条连接互相覆盖。
        connecting = true
        last_stop = nil
        -- 连接前编码输入并检查上限（与 C SDK 一致），避免大输入触发服务端断连。
        local input = { key = key, device = device }
        local encoded, text = pcall(json.encode, input)
        if not encoded or #text > max_input then
            connecting = false
            return nil, "参数无效或过大"
        end
        local link, start = {}, clock.monotonic()
        local ok, msg = pcall(realtime.login, link, options, app_id, input, start + 5)
        local data, err
        if ok then
            data, err = response(msg)
        end
        if not data or data.session ~= nil or not lease(link, data, start) then
            connecting = false
            if link.socket then
                pcall(link.socket.close, link.socket)
            end
            local reason = err
            if not reason then
                if ok then
                    reason = "验证响应无效"
                elseif type(msg) == "string" and msg:find("协议升级失败", 1, true) then
                    reason = "协议升级失败"
                elseif type(msg) == "string" and msg:find("验证响应无效", 1, true) then
                    reason = "验证响应无效"
                else
                    reason = "无法连接验证服务器"
                end
            end
            return nil, reason
        end
        link.writer, link.events = fiber.channel(1), fiber.channel(16)
        link.writer:put(true)
        link.pending, link.next_id = {}, 1
        current = link
        connecting = false
        local function spawn(run)
            return fiber.new(function(fn)
                if not pcall(fn, link) then
                    stop(link, "接收消息失败")
                end
            end, run)
        end
        link.listen = spawn(listen)
        spawn(handle)
        return true
    end

    function client.call(action, input)
        if not valid_name(action) or internal[action] then
            return nil, "操作名无效或已保留"
        end
        if input == nil then
            input = {}
        end
        if type(input) ~= "table" then
            return nil, "请提供参数表"
        end
        local fields = setmetatable({}, object)
        for k, v in pairs(input) do
            if type(k) ~= "string" or k == "session" then
                return nil, "参数名无效或已保留"
            end
            fields[k] = v
        end
        local ok, encoded = pcall(json.encode, fields)
        if not ok or #encoded > max_input then
            return nil, "参数无效或过大"
        end
        if not client.authorized() then
            return nil, "请重新登录"
        end
        local data, reason, status = request(current, action, fields)
        return data, reason, status
    end

    function client.unbind()
        if not client.authorized() then
            return nil, "请重新登录"
        end
        local link = current
        local result, reason, status = request(link, "unbind", setmetatable({}, object))
        if not result then
            return nil, reason, status
        end
        if
            result.unbound ~= true
            or type(result.remaining) ~= "number"
            or result.remaining < 0
            or result.remaining % 1 ~= 0
        then
            stop(link, "验证响应无效")
            return nil, "验证响应无效", status
        end
        stop(link, "设备已解绑")
        return result.remaining, nil, status
    end

    function client.logout()
        if not current then
            if last_stop then
                return nil, last_stop
            end
            return true
        end
        local link = current
        local result, reason, status = request(link, "logout", setmetatable({}, object))
        if not result then
            stop(link, reason or "已退出")
            return nil, reason, status
        end
        if result.logged_out ~= true then
            stop(link, "验证响应无效")
            return nil, "验证响应无效", status
        end
        stop(link, "已退出")
        return true, nil, status
    end
    return client
end

return sdk
