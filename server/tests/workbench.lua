local apps = require("apps")
local json = require("json")

-- 验证 GET /api/login 返回品牌与初始化状态、匿名 /api/manage 拒绝，以及软件页面隔离。
do
    local http = require("http.client")
    local url = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080") .. "/api/login"
    local response = http.get(url, { timeout = 3 })
    assert(response.status == 200 and response.headers["cache-control"] == "no-store")
    local body = json.decode(response.body)
    assert(body.protocol == "traaauth/2" and type(body.data.brand) == "string")
    assert(body.data.brand == "TraaAuth" and body.data.needs_setup == false)
    for key in pairs(body.data) do
        assert(key == "brand" or key == "needs_setup")
    end
    local management = http.post(url:gsub("/login$", "/manage"), '{"op":"list"}', {
        timeout = 3,
        headers = { ["Content-Type"] = "application/json" },
    })
    assert(management.status == 401)
    print("Login GET: brand returned, anonymous management 401")
end

-- 软件工作区快照、自定义页面创建与软件隔离验证。
local a = assert(apps.handle({ op = "create", name = "Desktop A" }))
local b = assert(apps.handle({ op = "create", name = "Desktop B" }))
local before_b = assert(apps.handle({ op = "runtime_config" }, b.id))
local page_dir = "/resources/" .. a.id .. "/ui/pages/"
local created = assert(
    apps.handle(
        { op = "create_source", parent = page_dir, name = "board.tsx", folder = false },
        a.id
    )
)
assert(created.path == page_dir .. "board.tsx")
assert(
    apps.handle({
        op = "save_source",
        path = created.path,
        expected = "",
        source = "// @title 看板\nexport default function Page() { return <div /> }",
    }, a.id)
)
local after_a = assert(apps.handle({ op = "runtime_config" }, a.id))
assert(after_a.stamps[created.path])
local after_b = assert(apps.handle({ op = "runtime_config", version = before_b.version }, b.id))
assert(not after_b.entries and after_b.version == before_b.version)
apps.handle({ op = "delete", id = a.id, revision = a.revision }, a.id)
apps.handle({ op = "delete", id = b.id, revision = b.revision }, b.id)
print("Custom page isolation verified")
