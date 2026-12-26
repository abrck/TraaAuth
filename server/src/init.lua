local fio = require("fio")
local store = require("core.store")
local http = require("core.http")
local apps = require("apps")

local events = require("core.events")
events.add("信息", "启动", "开始初始化服务")

local token = os.getenv("TRAAUTH_TOKEN")
if token then
    -- 令牌放进 Authorization 请求头，只接受可见 ASCII，客户端与代理才能原样传递。
    assert(
        #token >= 24 and token:find("^[!-~]+$"),
        "请设置至少 24 个可见 ASCII 字符的 TRAAUTH_TOKEN"
    )
end
local host = os.getenv("TRAAUTH_HOST") or "127.0.0.1"
local port = tonumber(os.getenv("TRAAUTH_PORT") or "8080")
assert(port and port >= 1 and port <= 65535 and port % 1 == 0, "TRAAUTH_PORT 无效")

local public_port = tonumber(os.getenv("TRAAUTH_PUBLIC_PORT") or "8081")
assert(
    public_port and public_port >= 1 and public_port <= 65535 and public_port % 1 == 0,
    "TRAAUTH_PUBLIC_PORT 无效"
)
assert(not token or public_port ~= port, "业务与管理接口需要不同端口")

local directory = fio.abspath(os.getenv("TRAAUTH_DATA") or "data")
assert(fio.mktree(directory))
box.cfg({
    memtx_dir = directory,
    wal_dir = directory,
    vinyl_dir = directory,
    app_threads = 4,
    -- 每条连接有一个等待业务事件的跨线程调用。
    net_msg_max = 16384,
    readahead = 64 * 1024,
    wal_mode = "fsync",
    checkpoint_interval = 3600,
    checkpoint_count = 2,
})
-- 受控退出让 Tarantool 正常关闭恢复时打开的 WAL。
local ready, reason = pcall(store.initialize)
if not ready then
    require("log").error("%s", reason)
    os.exit(1)
end
require("core.channel").initialize()
require("core.workspace").initialize()
apps.load_projects()
events.add("信息", "启动", "存储与软件项目已加载")
http.start(host, port, token, apps.handle)
http.start_public(os.getenv("TRAAUTH_PUBLIC_HOST") or "127.0.0.1", public_port, apps)
