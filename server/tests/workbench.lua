local apps = require("apps")
local projects = require("core.projects")
local json = require("json")

-- 验证 GET /api/login 返回品牌与初始化状态、匿名管理端点拒绝、旧 /api/manage 已移除，以及软件页面隔离。
do
    local http = require("http.client")
    local base = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080")
    local response = http.get(base .. "/api/login", { timeout = 3 })
    assert(response.status == 200 and response.headers["cache-control"] == "no-store")
    local body = json.decode(response.body)
    assert(body.protocol == "traaauth/2" and type(body.data.brand) == "string")
    assert(body.data.brand == "TraaAuth" and body.data.needs_setup == false)
    for key in pairs(body.data) do
        assert(key == "brand" or key == "needs_setup")
    end
    local anonymous = http.get(base .. "/api/apps", { timeout = 3 })
    assert(anonymous.status == 401)
    local legacy = http.post(base .. "/api/manage", '{"op":"list"}', {
        timeout = 3,
        headers = { ["Content-Type"] = "application/json" },
    })
    assert(legacy.status == 404)
    print("Login GET: brand returned, anonymous /api/apps 401, legacy /api/manage 404")
end

-- 软件工作区快照、自定义页面创建与软件隔离验证。
local a = assert(apps.create("Desktop A"))
local b = assert(apps.create("Desktop B"))
local before_b = assert(projects.snapshot(b.id))
local page_dir = "/resources/" .. a.id .. "/ui/pages/"
local created = assert(projects.create_entry(a.id, page_dir, "board.tsx", false))
assert(created.path == page_dir .. "board.tsx")
assert(
    projects.save_file(
        a.id,
        created.path,
        "// @title 看板\nexport default function Page() { return <div /> }",
        ""
    )
)
local after_a = assert(projects.snapshot(a.id))
assert(after_a.stamps[created.path])
local after_b = assert(projects.snapshot(b.id, { version = before_b.version }))
assert(not after_b.entries and after_b.version == before_b.version)
assert(apps.delete(a.id, a.revision))
assert(apps.delete(b.id, b.revision))
print("Custom page isolation verified")
