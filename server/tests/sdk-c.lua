-- 在空白服务端测试目录运行，依次传入 first-login 和 sdk-parallel 的绝对路径。
local fio = require("fio")
local fiber = require("fiber")
local clock = require("clock")
local popen = require("popen")
local exe = assert(arg[1], "请指定 first-login 路径")
local parallel = assert(arg[2], "请指定 sdk-parallel 路径")
assert(not fio.stat("resources") and fio.mkdir("data"))
box.cfg({ app_threads = 2, memtx_dir = "data", wal_dir = "data", vinyl_dir = "data", log_level = 3 })
require("core.store").initialize()
require("core.channel").initialize()
require("core.workspace").initialize()
local apps = require("apps")
require("core.http").start_public("127.0.0.1", 8081, apps)
local app = assert(apps.handle({
    op = "create",
    name = "C11",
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
local path = "/resources/" .. app.id .. "/backend/main.lua"
local old = assert(apps.handle({ op = "read_resource", path = path }, app.id)).text
local source = old:gsub(
    "public = {",
    [[public = {
        echo = function(ctx)
            sessions.check(ctx)
            if ctx.input.deny == 1 then ctx.reject(403, ctx.input.value) end
            return {value=ctx.input.value}
        end,
        whoami = function(ctx)
            local _, live = sessions.check(ctx)
            return {id=live.info.id}
        end,]]
)
app = assert(
    apps.handle({ op = "save_source", path = path, expected = old, source = source }, app.id)
).app
local function invoke(action, input)
    return assert(apps.handle({
        op = "invoke",
        id = app.id,
        revision = app.revision,
        action = action,
        input = input or {},
    }, app.id))
end
local opts = {
    stdin = popen.opts.PIPE,
    stdout = popen.opts.PIPE,
    env = {
        TRAAUTH_APP_ID = app.id,
        TRAAUTH_DEVICE_ID = "sdk-c-test",
        TRAAUTH_URL = "http://127.0.0.1:8081",
        TRAAUTH_PUBLIC_KEY = assert(apps.handle({ op = "signing_key" }, app.id)).public_key,
    },
}
local function rejected(action, expected)
    local card = invoke("issue")
    invoke(action, { id = card.id })
    local process = assert(popen.new({ exe }, {
        stdin = popen.opts.PIPE,
        stderr = popen.opts.PIPE,
        env = opts.env,
    }))
    assert(process:write(card.key .. "\n"))
    local status = assert(process:wait({ timeout = 8 }))
    local message = assert(process:read({ stderr = true, stdout = false, timeout = 8 }))
    process:close()
    assert(status.exit_code == 1 and message == "TraaAuth: 403 " .. expected .. "\n")
end
rejected("freeze", "卡密已冻结")
rejected("ban", "卡密已封禁")
local child = assert(popen.new({ exe }, opts))
assert(child:write(invoke("issue").key .. "\n"))
local line = assert(child:read({ timeout = 8 }))
assert(line:find("Online.", 1, true), "C 登录失败")
local function session()
    return invoke("activity", { mode = "sessions" }).items[1]
end
local first = session()
assert(first.status == "online")
local function check_call()
    assert(child:write("whoami\n"))
    local reply = assert(child:read({ timeout = 5 }))
    assert(require("json").decode(reply).id == first.id)
end
check_call()
local function result_of(job)
    local until_time = clock.monotonic() + 3
    repeat
        fiber.sleep(0.02)
        local response = invoke("client_result", { id = job.id })
        if response.status ~= "pending" then
            return response
        end
    until clock.monotonic() > until_time
    error("C 回调超时")
end
local function query(method)
    return result_of(invoke("client_call", { session_id = first.id, method = method, params = {} }))
end
assert(query("unregistered").status == "error")
assert(query("app_version").result.version == "1.2.3")
local version = { session_id = first.id, method = "app_version", params = {} }
assert(invoke("client_send", version).accepted)
local head = invoke("client_call", version)
local unknown =
    invoke("client_call", { session_id = first.id, method = "unregistered", params = {} })
local tail = invoke("client_call", version)
check_call()
assert(result_of(tail).result.version == "1.2.3")
assert(result_of(unknown).status == "error" and result_of(head).result.version == "1.2.3")
print(
    "C11: foreground calls on the same session, notification and matching results for mixed callbacks OK"
)
fiber.sleep(5.2)
local current = session()
assert(current.id == first.id and current.status == "online" and current.touched > first.touched)
assert(query("app_version").result.version == "1.2.3")
assert(child:write("\n"))
local status = assert(child:wait({ timeout = 8 }))
child:close()
assert(status.exit_code == 0 and session().status == "logout")
print(
    "C11: encrypted login, unregistered callback rejected, app_version=1.2.3, renewal beyond 5s and logout OK"
)
local process = assert(popen.new({ parallel }, opts))
assert(process:write(invoke("issue", { unbinds = 1 }).key .. "\n"))
assert(process:read({ timeout = 8 }) == "Ready\n")
local active
for _, row in ipairs(invoke("activity", { mode = "sessions" }).items) do
    if row.online then
        active = row
    end
end
assert(active and active.id ~= first.id)
local job = invoke("client_call", { session_id = active.id, method = "app_version", params = {} })
assert(result_of(job).result.version == "new")
assert(process:write("\n"))
local done = assert(process:wait({ timeout = 12 }))
process:close()
assert(done.exit_code == 0)
print(
    "C11: update, post-login replacement, 8 threads x 16 calls with distinct successes and 403 errors, unbind OK"
)
os.exit(0)
