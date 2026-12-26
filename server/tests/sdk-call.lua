local fio = require("fio")
assert(not fio.stat("data") and not fio.stat("resources"), "请使用空白测试目录")
assert(fio.mkdir("data"))
box.cfg({ app_threads = 2, memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
require("core.store").initialize()
local channel = require("core.channel")
channel.initialize()
require("core.workspace").initialize()
local apps = require("apps")
local sdk = require("sdk.lua.traaauth")
local app = assert(apps.handle({
    op = "create",
    name = "SDK call",
    settings = {
        description = "",
        free_mode = false,
        verify_interval = 1,
        session_timeout = 5,
        auto_update = true,
        version = "2.0",
        update_url = "https://example.test/update",
    },
}))
local function invoke(action, input)
    return assert(apps.handle({
        op = "invoke",
        id = app.id,
        revision = app.revision,
        action = action,
        input = input or {},
    }, app.id))
end
local path = "/resources/" .. app.id .. "/backend/main.lua"
local original = assert(apps.handle({ op = "read_resource", path = path }, app.id)).text
local source = original:gsub(
    "public = {",
    [[public = {
        echo = function(ctx)
            sessions.check(ctx)
            assert(ctx.input.session == nil)
            if ctx.input.deny then ctx.reject(403, '请重新登录') end
            if ctx.input.fail then error('test') end
            return { value = ctx.input.value, valid_for = 0, session = false, update = {} }
        end,]]
)
source = source:gsub(
    "manage.disconnect = activity.disconnect",
    [[%0
    manage.snapshot = function(ctx)
        local id = ctx.input.session_id
        return {
            {id=calls.request(ctx, id, 'snapshot', {seq=1})},
            {id=calls.request(ctx, id, 'snapshot', {seq=2})},
        }
    end]]
)
app = assert(
    apps.handle({ op = "save_source", path = path, expected = original, source = source }, app.id)
).app
local card = invoke("issue", { unbinds = 1 })

require("core.http").start_public("127.0.0.1", 8081, apps)
local socket = require("socket")
local fiber = require("fiber")
local stops, callbacks, notices, connections = 0, 0, 0, 0
local transport
local client = sdk.new(app.id, {
    host = "127.0.0.1",
    port = 8081,
    public_key = channel.pin,
    connect = function(host, port, timeout)
        transport = assert(socket.tcp_connect(host, port, timeout))
        connections = connections + 1
        return transport
    end,
    on_stop = function()
        stops = stops + 1
    end,
})
local updates = {}
client.on("update", function(params)
    updates[#updates + 1] = params
end)
client.on("app_version", function()
    return { version = "old" }
end)
client.on("app_version", function(params)
    callbacks = callbacks + 1
    assert(params.channel == "stable")
    return { version = "1.2.3" }
end)
client.on("broken", function()
    error("private diagnostic")
end)
client.on("notice", function()
    notices = notices + 1
end)
client.on("large", function(params)
    return { text = string.rep("x", params.size) }
end)
local function refused(action, input, expected)
    local result, reason = client.call(action, input)
    assert(result == nil and type(reason) == "string" and reason ~= "")
    if expected then
        assert(reason == expected)
    end
end
refused("echo")
assert(connections == 0 and not client.authorized())
assert(client.login(card.key, "sdk-call") and client.authorized())
for _, action in ipairs({ "login", "confirm", "reply", "unbind", "logout", "bad-name", 1 }) do
    refused(action)
end
refused("echo", false)
refused("echo", { 1 })
refused("echo", { session = false })
refused("echo", { value = string.rep("x", 16384) }, "参数无效或过大")
assert(not pcall(client.on, string.rep("a", 65), function() end))
assert(not pcall(client.on, "9version", function() end))
client.on(string.rep("a", 64), function()
    return {}
end)
assert(connections == 1 and client.authorized())
local input = { value = { n = 0, ok = false, text = "" } }
local result = assert(client.call("echo", input))
assert(result.value.n == 0 and result.value.ok == false and result.value.text == "")
assert(result.valid_for == 0 and result.session == false and result.update and not input.session)
refused("missing", nil, "接口不存在")
refused("echo", { deny = true }, "请重新登录")
refused("echo", { fail = true }, "软件处理失败")
assert(client.authorized() and stops == 0)
local function current()
    return invoke("activity", { mode = "sessions" }).items[1]
end
local first = current()
local function result_of(job)
    for _ = 1, 100 do
        fiber.sleep(0.01)
        local reply = invoke("client_result", { id = job.id })
        if reply.status ~= "pending" then
            return reply
        end
    end
    error("回调超时")
end
local function query(method)
    return result_of(
        invoke(
            "client_call",
            { session_id = first.id, method = method, params = { channel = "stable" } }
        )
    )
end
assert(query("app_version").result.version == "1.2.3" and callbacks == 1)
assert(
    #updates == 1
        and updates[1].version == "2.0"
        and updates[1].url == "https://example.test/update"
)
print("Lua SDK: update notification and replacement handler OK")
assert(query("unregistered").error == "未注册的函数")
assert(query("broken").error == "回调失败")
-- 每秒一次的自动确认可能落在查询窗口内，整秒跳变按确认跳过本次校验。
local touched = current().touched
assert(
    touched == first.touched or touched - first.touched > 0.9,
    "业务调用不应更新会话活动时间"
)
local shared = { nested = {} }
client.on("snapshot", function(params)
    shared.nested.seq = params.seq
    return shared
end)
local jobs = invoke("snapshot", { session_id = first.id })
local a, b = result_of(jobs[1]).result.nested.seq, result_of(jobs[2]).result.nested.seq
print("Lua SDK: shared result snapshots", a, b)
assert(a == 1 and b == 2)
-- 一次提交多条消息，两个大结果不能放进同一个 16 KiB 请求。
assert(invoke("client_send", { session_id = first.id, method = "notice", params = {} }).accepted)
local large = { session_id = first.id, method = "large", params = { size = 10000 } }
local one, two = invoke("client_call", large), invoke("client_call", large)
large.params.size = 17000
local over = invoke("client_call", large)
local tail = invoke(
    "client_call",
    { session_id = first.id, method = "app_version", params = { channel = "stable" } }
)
assert(#result_of(one).result.text == 10000 and #result_of(two).result.text == 10000)
assert(result_of(over).error == "回调结果无效或过大")
assert(result_of(tail).result.version == "1.2.3" and callbacks == 2 and notices == 1)
print(
    "Lua SDK: notification, large split replies, oversized result isolated and matching receipts OK"
)
fiber.sleep(1.1)
assert(current().touched > first.touched and client.authorized() and connections == 1)
assert(invoke("disconnect", { id = first.id }).closed)
fiber.sleep(0.05)
assert(not client.authorized() and stops == 1)
assert(client.login(card.key, "sdk-call") and client.logout())
refused("echo")
assert(stops == 2 and not client.authorized())
assert(client.login(card.key, "sdk-call"))
assert(client.unbind() == 0 and not client.authorized() and stops == 3)
assert(client.login(card.key, "sdk-call"))
transport:shutdown()
fiber.sleep(0.05)
refused("echo")
assert(not client.authorized() and stops == 4 and connections == 4)
print(
    "Lua SDK: one connection per login, encrypted calls, callbacks, automatic confirmation, "
        .. "disconnect, logout, unbind and offline OK"
)
os.exit(0)
