local digest = require('digest')
local clock = require('clock')
local crypto = require('sdk.openssl')
local wire = require('sdk.transport')
local threads = require('threads')
local channel = {}
local fiber = require('fiber')
local signer, current, previous

function channel.initialize()
    local keys = box.schema.space.create('service_identity', { if_not_exists = true })
    keys:create_index('primary', { parts = { 1, 'string' }, if_not_exists = true })
    local row = keys:get('ed25519') or keys:insert({ 'ed25519', digest.urandom(32) })
    signer = crypto.secret('ED25519', row[2])
    channel.pin = digest.base64_encode(signer.public, { nowrap = true })
end

-- 短期接收密钥和已接收的封装一起轮换。重启后旧信封无法解密。
local function rotate()
    local now = clock.time()
    if previous and previous.offer.expires <= now then previous = nil end
    if current and current.offer.expires - now > 30 then return end
    local seed = digest.urandom(32)
    local secret = crypto.secret('X25519', seed)
    previous = current
    current = {
        offer = wire.publish(signer, secret, math.floor(now) + 60),
        seed = seed, seen = {}, count = 0,
    }
end

-- 长期签名密钥、重放记录和业务事务只在 TX 线程中使用。
function channel.bind(handle)
    threads.export('traaauth.keys', function()
        rotate()
        local keys = {{offer=current.offer, seed=current.seed}}
        if previous then keys[2] = {offer=previous.offer, seed=previous.seed} end
        return keys
    end)
    threads.export('traaauth.invoke', function(key, enc, message, client)
        local slot = current.offer.key == key and current or previous
        if not slot or slot.offer.key ~= key or slot.offer.expires <= clock.time() then
            return {status=400, error='无效或过期的信封'}
        end
        if slot.count >= 131072 then return {status=503, error='请求过多'} end
        if slot.seen[enc] then return {status=409, error='重复请求'} end
        slot.seen[enc] = true
        slot.count = slot.count + 1
        local result, status, reason = handle(message.id, message.action, message.input, client)
        return {status=status or 200, data=result, error=reason, protocol='traaauth/1'}
    end)
end

-- 每个网络线程只在轮换时取一次短期密钥。对外只返回已签名的公钥。
local offer, receivers
function channel.offer()
    if not offer or offer.expires - clock.time() <= 30 then
        local keys = threads.call('tx', 'traaauth.keys')[1][1]
        receivers = {}
        for _, item in ipairs(keys) do
            receivers[item.offer.key] = crypto.secret('X25519', item.seed)
        end
        offer = keys[1].offer
    end
    return offer
end

-- 限制未提交的登录事务，避免一批激活挤占 WAL 完成通知和会话续期。
local logins = fiber.channel(48)
local function invoke(envelope, message, client)
    return threads.call('tx', 'traaauth.invoke', {envelope.key, envelope.enc, message, client})[1][1]
end

function channel.call(envelope, client)
    channel.offer()
    local receiver = receivers[envelope.key]
    if not receiver then return nil, 400, '无效或过期的信封' end
    -- 登录占用名额直到提交。先排队再解密，避免集中登录时堆积明文请求。
    logins:put(true)
    local ok, message, seal = pcall(wire.receive, receiver, envelope)
    local reply
    if ok and message.action == 'login' then
        ok, reply = pcall(invoke, envelope, message, client)
        logins:get()
        if not ok then error(reply, 0) end
    else
        logins:get()
        if not ok then return nil, 400, '无效或过期的信封' end
        -- 轮询让已排队的请求先提交，等待消息期间不持有名额。
        if message.action == 'poll' and logins:is_full() then
            logins:put(true)
            logins:get()
        end
        reply = invoke(envelope, message, client)
    end
    if not reply.protocol then return nil, reply.status, reply.error end
    return seal(reply)
end

return channel
