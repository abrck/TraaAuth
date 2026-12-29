local apps = require("apps")
local json = require("json")

local function invoke(args, expected)
    local result, code, issue = apps.handle(args, "workbench")
    assert(
        (code or 200) == (expected or 200),
        tostring(args.op)
            .. " "
            .. tostring(args.path or args.parent)
            .. " "
            .. tostring(code)
            .. " "
            .. tostring(issue)
    )
    return result
end

local function save(path, original, text, status)
    return invoke({ op = "save_source", path = path, expected = original, source = text }, status)
end

local function snapshot()
    return invoke({ op = "runtime_config" })
end

local function read(path)
    return invoke({ op = "read_resource", path = path }).text
end

local first = snapshot()
assert(first.workbench and first.brand == "TraaAuth" and first.entries and first.stamps)
local same = invoke({ op = "runtime_config", version = first.version })
assert(same.workbench and same.version == first.version and not same.entries)
for _, key in ipairs(first.entries) do
    assert(key:match("^/workbench/"))
end

-- 验证 GET /api/login 品牌热更新、非法配置拦截、受保护文件与匿名 /api/manage 拒绝。
do
    local http = require("http.client")
    local url = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080") .. "/api/login"
    local path = "/workbench/ui/Login.json"
    local function get()
        local response = http.get(url, { timeout = 3 })
        assert(response.status == 200 and response.headers["cache-control"] == "no-store")
        local body = json.decode(response.body)
        assert(body.protocol == "traaauth/2" and type(body.data.brand) == "string")
        for key in pairs(body.data) do
            assert(key == "brand")
        end
        return body.data
    end
    local original = read(path)
    assert(get().brand == "TraaAuth")
    local changed = json.encode({ brand = "Login A" })
    save(path, original, changed)
    assert(get().brand == "Login A" and snapshot().brand == "Login A")
    for _, invalid in ipairs({
        "{}",
        '{"brand":""}',
        '{"brand":"   "}',
        '{"brand":"A","extra":true}',
        '{"brand":123}',
    }) do
        save(path, changed, invalid, 422)
    end
    invoke({ op = "delete_source", path = path }, 403)
    assert(get().brand == "Login A" and read(path) == changed)
    save(path, changed, original)
    assert(get().brand == "TraaAuth")
    local management = http.post(url:gsub("/login$", "/manage"), '{"op":"runtime_config"}', {
        timeout = 3,
        headers = { ["x-traaauth-software"] = "workbench" },
    })
    assert(management.status == 401)
    print("Login GET: brand hot reload, invalid saves rejected, anonymous management 401")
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
print("Workbench & custom page isolation verified")
