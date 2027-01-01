-- 在空白服务端测试目录运行，依次传入 example-login 和 sdk-parallel 的绝对路径。
local fio = require("fio")
local fiber = require("fiber")
local popen = require("popen")
local exe = assert(arg[1], "请指定 example-login 路径")
local parallel = assert(arg[2], "请指定 sdk-parallel 路径")
assert(not fio.stat("resources") and fio.mkdir("data"))
box.cfg({ app_threads = 2, memtx_dir = "data", wal_dir = "data", vinyl_dir = "data", log_level = 3 })
require("storage.apps_store").initialize()
require("realtime.gateway").initialize()
local projects = require("engine.workspace")
projects.initialize()
local apps = require("admin.apps_service")
require("realtime.gateway").start("127.0.0.1", 8081, apps)
local app = assert(apps.create("C11", {
    description = "",
    verify_interval = 1,
    session_timeout = 5,
}))
local path = "/resources/" .. app.id .. "/backend/main.lua"
local old = assert(projects.read_file(app.id, path)).text
local source = old:gsub(
    "public = {",
    [[public = {
        echo = function(ctx)
            require("backend.sessions").check(ctx)
            if ctx.input.deny == 1 then ctx.reject(403, ctx.input.value) end
            return {value=ctx.input.value}
        end,
        whoami = function(ctx)
            local _, live = require("backend.sessions").check(ctx)
            return {id=live.info.id}
        end,]]
)
app = assert(projects.save_file(app.id, path, source, old)).app
local function invoke(action, input)
    return assert(apps.invoke(app.id, action, input or {}, { revision = app.revision }))
end
local opts = {
    stdin = popen.opts.PIPE,
    stdout = popen.opts.PIPE,
    env = {
        TRAAUTH_APP_ID = app.id,
        TRAAUTH_DEVICE_ID = "sdk-c-test",
        TRAAUTH_URL = "http://127.0.0.1:8081",
        TRAAUTH_PUBLIC_KEY = require("realtime.gateway").pin,
    },
}
local function rejected(action, expected)
    local card = invoke("issue", { card_type_id = "permanent" })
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
assert(child:write(invoke("issue", { card_type_id = "permanent" }).key .. "\n"))
local line = assert(child:read({ timeout = 8 }))
assert(line:find("Online.", 1, true), "C 登录失败")
local function session()
    return invoke("sessions", {}).items[1]
end
local first = session()
assert(first.status == "online")
local function check_call()
    assert(child:write("whoami\n"))
    local reply = assert(child:read({ timeout = 5 }))
    assert(require("json").decode(reply).id == first.id)
end
check_call()
print("C11: encrypted login and authenticated call on the same session OK")
fiber.sleep(5.2)
local current = session()
assert(current.id == first.id and current.status == "online" and current.touched > first.touched)
check_call()
assert(child:write("\n"))
local status = assert(child:wait({ timeout = 8 }))
child:close()
assert(status.exit_code == 0 and session().status == "logout")
print("C11: encrypted login, renewal beyond 5s and logout OK")
local process = assert(popen.new({ parallel }, opts))
assert(process:write(invoke("issue", { card_type_id = "permanent" }).key .. "\n"))
assert(process:read({ timeout = 8 }) == "Ready\n")
local active
for _, row in ipairs(invoke("sessions", {}).items) do
    if row.online then
        active = row
    end
end
assert(active and active.id ~= first.id)
assert(process:write("\n"))
local done = assert(process:wait({ timeout = 12 }))
process:close()
assert(done.exit_code == 0)
print("C11: 8 threads x 16 calls with distinct successes and 403 errors, unbind OK")
os.exit(0)
