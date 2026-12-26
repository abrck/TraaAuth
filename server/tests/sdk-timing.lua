local clock = require("clock")
local fiber = require("fiber")
local socket = require("socket")
local sdk = require("sdk.lua.traaauth")
local device = "sdk-timing"
local connections = 0

local function connect(host, port, timeout)
    local sock = assert(socket.tcp_connect(host, port, timeout))
    connections = connections + 1
    return sock
end

local function fail(message)
    io.stderr:write(message, "\n")
    os.exit(1)
end

local function measure(group, action, fn, ...)
    local count = connections
    local start = clock.monotonic()
    local ok, result = pcall(fn, ...)
    local ms = (clock.monotonic() - start) * 1000
    if not ok or (action ~= "wait" and not result) then
        fail(group .. " " .. action .. " 失败")
    end
    local opened = connections - count
    assert(opened == (action == "login" and 1 or 0))
    print(("%s\t%s\t%.3f\t%d"):format(group, action, ms, opened))
    return result
end

local apps = require("apps")
assert(#assert(apps.handle({ op = "list" })).apps == 0, "请使用空白测试库")
local app = assert(apps.handle({ op = "create", name = "SDK timing" }))
local id = app.id
local pin = assert(apps.handle({ op = "signing_key" }, id)).public_key
local card = assert(
    apps.handle(
        { op = "invoke", id = id, revision = app.revision, action = "issue", input = {} },
        id
    )
).key

print("场景\t操作\t毫秒\t新建连接")
local options = {
    host = "127.0.0.1",
    port = tonumber(os.getenv("TRAAUTH_PUBLIC_PORT")) or 8081,
    public_key = pin,
    connect = connect,
}
local client = measure("初次", "sdk.new", sdk.new, id, options)
measure("初次", "login", client.login, card, device)
local function touched()
    local activity = assert(apps.handle({
        op = "invoke",
        id = id,
        revision = app.revision,
        action = "activity",
        input = { mode = "sessions" },
    }, id))
    return activity.items[1].touched
end
local before = touched()
measure("初次", "wait", fiber.sleep, 12)
local after = touched()
if not (after and after > before) then
    fail("自动验证失败")
end
if not client.authorized() then
    fail("自动验证失败")
end
measure("初次", "logout", client.logout)

measure("复用", "login", client.login, card, device)
measure("复用", "logout", client.logout)

local fresh = measure("新建", "sdk.new", sdk.new, id, options)
measure("新建", "login", fresh.login, card, device)
measure("新建", "logout", fresh.logout)
