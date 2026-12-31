local fio = require("fio")
local store = require("core.store")
local auth = require("core.auth")
local http = require("core.http")
local apps = require("apps")

local events = require("core.events")
events.add("信息", "启动", "开始初始化服务")

local host = os.getenv("TRAAUTH_HOST") or "127.0.0.1"
local port = tonumber(os.getenv("TRAAUTH_PORT") or "8080")
assert(port and port >= 1 and port <= 65535 and port % 1 == 0, "TRAAUTH_PORT 无效")

local public_port = tonumber(os.getenv("TRAAUTH_PUBLIC_PORT") or "8081")
assert(
    public_port and public_port >= 1 and public_port <= 65535 and public_port % 1 == 0,
    "TRAAUTH_PUBLIC_PORT 无效"
)
assert(public_port ~= port, "业务与管理接口需要不同端口")

local function env_str(name, fallback)
    local value = os.getenv(name)
    if value == nil or value == "" then
        return fallback
    end
    return value
end

local app_threads = tonumber(env_str("TRAAUTH_APP_THREADS", "4"))
assert(
    app_threads and app_threads >= 1 and app_threads <= 64 and app_threads % 1 == 0,
    "TRAAUTH_APP_THREADS 需为 1–64 之间的整数"
)

local net_msg_max = tonumber(env_str("TRAAUTH_NET_MSG_MAX", "16384"))
assert(
    net_msg_max and net_msg_max >= 1024 and net_msg_max <= 262144 and net_msg_max % 1 == 0,
    "TRAAUTH_NET_MSG_MAX 需为 1024–262144 之间的整数"
)

local wal_mode = env_str("TRAAUTH_WAL_MODE", "fsync")
assert(wal_mode == "fsync" or wal_mode == "write", "TRAAUTH_WAL_MODE 仅支持 fsync 或 write")

local memtx_mb_raw = env_str("TRAAUTH_MEMTX_MEMORY", "")
local memtx_memory
if memtx_mb_raw ~= "" then
    local mb = tonumber(memtx_mb_raw)
    assert(
        mb and mb >= 64 and mb <= 131072 and mb % 1 == 0,
        "TRAAUTH_MEMTX_MEMORY 需为 64–131072 之间的整数（MiB）"
    )
    memtx_memory = mb * 1024 * 1024
end

local directory = fio.abspath(os.getenv("TRAAUTH_DATA") or "data")
assert(fio.mktree(directory))
box.cfg({
    memtx_dir = directory,
    wal_dir = directory,
    vinyl_dir = directory,
    memtx_memory = memtx_memory,
    app_threads = app_threads,
    -- 每条连接有一个等待业务事件的跨线程调用；高并发在线部署可通过 TRAAUTH_NET_MSG_MAX 调大。
    net_msg_max = net_msg_max,
    readahead = 64 * 1024,
    wal_mode = wal_mode,
    checkpoint_interval = 3600,
    checkpoint_count = 2,
})
-- 受控退出让 Tarantool 正常关闭恢复时打开的 WAL。
local ready, reason = pcall(function()
    store.initialize()
    events.initialize()
    auth.initialize()
end)
if not ready then
    require("log").error("%s", reason)
    os.exit(1)
end

local reset_pass_file = os.getenv("TRAAUTH_RESET_PASS_FILE")
local reset_pass = os.getenv("TRAAUTH_RESET_PASS")
if (reset_pass_file and reset_pass_file ~= "") or (reset_pass and reset_pass ~= "") then
    local ok, result = pcall(function()
        local raw = reset_pass
        if reset_pass_file and reset_pass_file ~= "" then
            local fh, err = fio.open(reset_pass_file, { "O_RDONLY" })
            assert(fh, "无法读取密码文件：" .. tostring(err))
            raw = fh:read(256)
            fh:close()
            assert(type(raw) == "string", "密码文件读取失败")
            raw = raw:gsub("[\r\n]+$", "")
        end
        return auth.reset_password_cli(os.getenv("TRAAUTH_RESET_USER"), raw)
    end)
    if not ok then
        io.stderr:write(tostring(result) .. "\n")
        os.exit(1)
    end
    io.stdout:write("已重置管理员密码：" .. tostring(result) .. "\n")
    os.exit(0)
end

require("core.channel").initialize()
require("core.projects").initialize()
apps.load_projects()
events.add("信息", "启动", "存储与软件项目已加载")
http.start(host, port)
http.start_public(os.getenv("TRAAUTH_PUBLIC_HOST") or "127.0.0.1", public_port, apps)
