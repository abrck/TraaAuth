local fio = require("fio")
local env = require("infra.env")
local apps_store = require("storage.apps_store")
local audit = require("storage.audit")
local auth = require("admin.auth")
local apps = require("admin.apps_service")
local http = require("api.server")
local gateway = require("realtime.gateway")
local workspace = require("engine.workspace")

audit.add("信息", "启动", "开始初始化服务")

local host = env.str("TRAAUTH_HOST", "127.0.0.1")
local port = env.int("TRAAUTH_PORT", 8080, 1, 65535, "TRAAUTH_PORT 无效")
local public_port = env.int("TRAAUTH_PUBLIC_PORT", 8081, 1, 65535, "TRAAUTH_PUBLIC_PORT 无效")
assert(public_port ~= port, "业务与管理接口需要不同端口")

local app_threads = env.int("TRAAUTH_APP_THREADS", 4, 1, 64)
local net_msg_max = env.int("TRAAUTH_NET_MSG_MAX", 16384, 1024, 262144)

local wal_mode = env.str("TRAAUTH_WAL_MODE", "fsync")
assert(wal_mode == "fsync" or wal_mode == "write", "TRAAUTH_WAL_MODE 仅支持 fsync 或 write")

local memtx_mb_raw = env.str("TRAAUTH_MEMTX_MEMORY", "")
local memtx_memory
if memtx_mb_raw ~= "" then
    local mb = env.int(
        "TRAAUTH_MEMTX_MEMORY",
        0,
        64,
        131072,
        "TRAAUTH_MEMTX_MEMORY 需为 64–131072 之间的整数（MiB）"
    )
    memtx_memory = mb * 1024 * 1024
end

local directory = fio.abspath(env.str("TRAAUTH_DATA", "data"))
assert(fio.mktree(directory))
box.cfg({
    memtx_dir = directory,
    wal_dir = directory,
    vinyl_dir = directory,
    memtx_memory = memtx_memory,
    app_threads = app_threads,
    net_msg_max = net_msg_max,
    readahead = 64 * 1024,
    wal_mode = wal_mode,
    checkpoint_interval = 3600,
    checkpoint_count = 2,
})

local ready, reason = pcall(function()
    apps_store.initialize()
    audit.initialize()
    auth.initialize()
end)
if not ready then
    require("log").error("%s", reason)
    os.exit(1)
end

local reset_pass_file = env.str("TRAAUTH_RESET_PASS_FILE", nil)
local reset_pass = env.str("TRAAUTH_RESET_PASS", nil)
if reset_pass_file or reset_pass then
    local ok, result = pcall(function()
        local raw = env.secret("TRAAUTH_RESET_PASS", "TRAAUTH_RESET_PASS_FILE")
        return auth.reset_password_cli(os.getenv("TRAAUTH_RESET_USER"), raw)
    end)
    if not ok then
        io.stderr:write(tostring(result) .. "\n")
        os.exit(1)
    end
    io.stdout:write("已重置管理员密码：" .. tostring(result) .. "\n")
    os.exit(0)
end

gateway.initialize()
workspace.initialize()
apps.load_projects()
audit.add("信息", "启动", "存储与软件项目已加载")
http.start(host, port)
gateway.start(env.str("TRAAUTH_PUBLIC_HOST", "127.0.0.1"), public_port, apps)
