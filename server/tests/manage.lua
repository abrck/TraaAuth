local http = require("http.client")
local json = require("json")
local uuid = require("uuid")
local base = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080")
local admin_user = assert(os.getenv("TRAAUTH_ADMIN_USER"))
local admin_pass = assert(os.getenv("TRAAUTH_ADMIN_PASS"))

local function urlencode(value)
    return (tostring(value):gsub("([^%w%-_.~])", function(c)
        return string.format("%%%02X", c:byte())
    end))
end

local login_res = http.post(
    base .. "/api/auth/login",
    json.encode({ username = admin_user, password = admin_pass }),
    { timeout = 5, headers = { ["Content-Type"] = "application/json" } }
)
assert(login_res.status == 200, "login failed: HTTP " .. tostring(login_res.status))
local token = assert(json.decode(login_res.body).data.token)

local function req(method, path, payload, status, credential, extra)
    local headers = {}
    if credential ~= false then
        headers.Authorization = "Bearer " .. (credential or token)
    end
    for name, value in pairs(extra or {}) do
        headers[name] = value
    end
    local body
    if payload ~= nil then
        headers["Content-Type"] = "application/json"
        if type(payload) == "string" then
            body = payload
        elseif next(payload) == nil then
            body = "{}"
        else
            body = json.encode(payload)
        end
    end
    local response = http.request(method, base .. path, body, { timeout = 5, headers = headers })
    assert(
        response.status == status,
        string.format("%s %s: expected %d got %d (%s)", method, path, status, response.status, response.body or "")
    )
    local decoded = json.decode(response.body)
    if status == 200 then
        assert(decoded.protocol == "traaauth/2")
        return decoded.data
    end
    assert(type(decoded.error) == "string")
    return decoded
end

-- 认证与请求体边界检查
req("GET", "/api/apps", nil, 401, "invalid")
local anonymous = req("GET", "/api/apps", nil, 401, false)
assert(anonymous.error == "登录已失效，请重新登录" and anonymous.data == nil)
-- 旧 RPC 端点已彻底移除
assert(http.post(base .. "/api/manage", '{"op":"list"}', {
    timeout = 5,
    headers = { ["Content-Type"] = "application/json", Authorization = "Bearer " .. token },
}).status == 404)

-- 空体、非对象、超限 JSON 拒绝
req("POST", "/api/apps", "", 413)
req("POST", "/api/apps", "null", 400)
req("POST", "/api/apps", "[]", 400)
req("POST", "/api/apps", '"text"', 400)
req("POST", "/api/apps", '{"name":"x","pad":"' .. string.rep("x", 64 * 1024) .. '"}', 413)

-- 系统接口：日志、设置、签名公钥、当前用户
req("GET", "/api/auth/me", nil, 200)
req("GET", "/api/system/logs", nil, 200)
assert(type(req("GET", "/api/system/signing-key", nil, 200).public_key) == "string")
assert(req("GET", "/api/system/settings", nil, 200).brand == "TraaAuth")
assert(req("PUT", "/api/system/settings", { brand = "AcmeAuth" }, 200).brand == "AcmeAuth")
do
    local desc = http.get(base .. "/api/login", { timeout = 5 })
    assert(desc.status == 200 and json.decode(desc.body).data.brand == "AcmeAuth")
    assert(req("PUT", "/api/system/settings", { brand = "TraaAuth" }, 200).brand == "TraaAuth")
end

-- 不存在的软件返回 404
req("GET", "/api/apps/maintenance/files", nil, 404)

-- 软件 CRUD、重名冲突与热重载隔离
local name = "test-" .. uuid.str()
local first = req("POST", "/api/apps", { name = name }, 200)
local second = req("POST", "/api/apps", { name = name .. "-2" }, 200)
req("POST", "/api/apps", { name = name }, 409)
local detail = req("GET", "/api/apps/" .. second.id, nil, 200)
assert(detail.id == second.id and type(detail.actions) == "table" and #detail.actions.public >= 9)

-- 跨软件写入模板或另一软件的文件拒绝 403
req("PUT", "/api/apps/" .. first.id .. "/files/content", {
    path = "/templates/ui/pages/README.md",
    expected = "原文",
    source = "篡改",
}, 403)
req(
    "GET",
    "/api/apps/"
        .. first.id
        .. "/files/content?path="
        .. urlencode("/resources/" .. second.id .. "/backend/main.lua"),
    nil,
    403
)

local original = req("POST", "/api/apps/" .. second.id .. "/invoke/dashboard", {}, 200)
local main = "/resources/" .. first.id .. "/backend/main.lua"
local function read_text(app_id, path)
    return req("GET", "/api/apps/" .. app_id .. "/files/content?path=" .. urlencode(path), nil, 200).text
end
local saved = req("PUT", "/api/apps/" .. first.id .. "/files/content", {
    path = main,
    expected = read_text(first.id, main),
    source = [[return {
        manage = {
            echo = function(ctx) return { out = "new " .. tostring(ctx.input.v) } end,
            custom_open = function() return { ok = true } end,
            custom_owner = function() return { secret = true } end,
        },
        permissions = {
            echo = "licenses",
            custom_open = "public",
        },
    }]],
}, 200).app
req("PUT", "/api/apps/" .. first.id .. "/files/content", {
    path = main,
    expected = read_text(first.id, main),
    source = "return function() return 'old' end",
}, 422)
req("PUT", "/api/apps/" .. first.id .. "/files/content", {
    path = main,
    expected = read_text(first.id, main),
    source = "while true do end",
}, 422)
-- 非法权限声明在保存时即被 422 拦截
req("PUT", "/api/apps/" .. first.id .. "/files/content", {
    path = main,
    expected = read_text(first.id, main),
    source = 'return { manage = { a = function() return {} end }, permissions = { a = "unknown_perm" } }',
}, 422)
local changed = req(
    "POST",
    "/api/apps/" .. first.id .. "/invoke/echo?revision=" .. saved.revision,
    { v = "sample" },
    200
)
assert(changed.out == "new sample")
-- 修订冲突返回 409
req("POST", "/api/apps/" .. first.id .. "/invoke/echo?revision=" .. (saved.revision - 1), { v = "stale" }, 409)
local unchanged = req("POST", "/api/apps/" .. second.id .. "/invoke/dashboard", {}, 200)
assert(unchanged.total == original.total)
print("independent software, declarative permissions validation and last valid revision: OK")

-- 成员权限：无 capabilities 的成员不能调用受限动作，但能调用声明为 public 的动作；未声明自定义动作仅 owner 可调。
do
    local member_name = "lim-" .. uuid.str():gsub("-", ""):sub(1, 12)
    local member_pass = "MemberPass1234!"
    local created_member = req("POST", "/api/system/admins", {
        username = member_name,
        password = member_pass,
        role = "admin",
        permissions = {
            all_apps = true,
            licenses = false,
            sessions = false,
            settings = false,
            resources = false,
            software_manage = false,
        },
    }, 200)
    assert(created_member.username == member_name)
    local mlogin = http.post(
        base .. "/api/auth/login",
        json.encode({ username = member_name, password = member_pass }),
        { timeout = 5, headers = { ["Content-Type"] = "application/json" } }
    )
    assert(mlogin.status == 200, "member login failed")
    local member_token = assert(json.decode(mlogin.body).data.token)

    for _, action in ipairs({
        "licenses",
        "preview_license",
        "issue",
        "issue_many",
        "edit_license",
        "ban",
        "freeze",
        "unban",
        "thaw",
        "revoke",
        "devices",
        "sessions",
        "disconnect",
        "integration",
        "policy_defaults",
    }) do
        req("POST", "/api/apps/" .. second.id .. "/invoke/" .. action, {}, 403, member_token)
    end
    req("POST", "/api/apps/" .. second.id .. "/invoke/dashboard", {}, 200, member_token)

    -- 声明式自定义权限动态生效验证：first 的 custom_open=public 放行，echo=licenses 和未声明的 custom_owner 拒绝 403
    assert(req("POST", "/api/apps/" .. first.id .. "/invoke/custom_open", {}, 200, member_token).ok)
    req("POST", "/api/apps/" .. first.id .. "/invoke/echo", { v = "1" }, 403, member_token)
    req("POST", "/api/apps/" .. first.id .. "/invoke/custom_owner", {}, 403, member_token)
    -- 超级管理员可调用未声明权限的自定义动作
    assert(req("POST", "/api/apps/" .. first.id .. "/invoke/custom_owner", {}, 200).secret)

    -- 通过 PUT /api/system/admins/:username 授予 licenses 权限后，member 可调用 echo
    req("PUT", "/api/system/admins/" .. member_name, {
        permissions = { all_apps = true, licenses = true },
    }, 200)
    assert(req("POST", "/api/apps/" .. first.id .. "/invoke/echo", { v = "ok" }, 200, member_token).out == "new ok")

    req("PUT", "/api/system/settings", { brand = "Hijack" }, 403, member_token)
    -- 无 resource 权限的成员仍需加载业务页面及其 ui/ 依赖模块，但不能读取后端或写入源码。
    req("GET", "/api/apps/" .. second.id .. "/files", nil, 200, member_token)
    local page_path = "/resources/" .. second.id .. "/ui/pages/overview.tsx"
    for _, rel in ipairs({
        "ui/pages/overview.tsx",
        "ui/lib/format.ts",
        "ui/components/IssueLicenseDialog.tsx",
    }) do
        local res = req(
            "GET",
            "/api/apps/" .. second.id .. "/files/content?path=" .. urlencode("/resources/" .. second.id .. "/" .. rel),
            nil,
            200,
            member_token
        )
        assert(type(res.text) == "string" and #res.text > 0, rel)
    end
    req(
        "GET",
        "/api/apps/"
            .. second.id
            .. "/files/content?path="
            .. urlencode("/resources/" .. second.id .. "/backend/main.lua"),
        nil,
        403,
        member_token
    )
    req(
        "PUT",
        "/api/apps/" .. second.id .. "/files/content",
        { path = page_path, expected = "", source = "x" },
        403,
        member_token
    )
    req("GET", "/api/system/audit", nil, 403, member_token)

    -- 成员改密与删除成员（按 :username）
    req("POST", "/api/system/admins/password", {
        current_password = member_pass,
        new_password = "NewMemberPass5678!",
    }, 200, member_token)
    req("DELETE", "/api/system/admins/" .. member_name, nil, 200)
    print("member permission denials, declarative custom actions and admin CRUD: OK")
end

-- P3: 结构化安全审计日志（GET /api/system/audit）过滤与游标分页
do
    -- 触发一次登录失败以便校验 failure 审计记录
    local bad_login = http.post(
        base .. "/api/auth/login",
        json.encode({ username = admin_user, password = "WrongPassword999!" }),
        { timeout = 5, headers = { ["Content-Type"] = "application/json" } }
    )
    assert(bad_login.status == 401)

    req("GET", "/api/system/audit?after=bad", nil, 400)

    local all_audit = req("GET", "/api/system/audit", nil, 200)
    assert(type(all_audit.first) == "number" and #all_audit.items >= 8)

    local auth_audit = req("GET", "/api/system/audit?category=auth", nil, 200)
    local saw_ok, saw_fail, saw_pw = false, false, false
    for _, item in ipairs(auth_audit.items) do
        assert(item.category == "auth")
        if item.action == "login" and item.result == "success" then
            saw_ok = true
        elseif item.action == "login" and item.result == "failure" then
            saw_fail = true
        elseif item.action == "change_password" and item.result == "success" then
            saw_pw = true
        end
    end
    assert(saw_ok and saw_fail and saw_pw, "应记录登录成功/失败与修改密码审计")

    local admin_audit = req(
        "GET",
        "/api/system/audit?category=admin&actor=" .. urlencode(admin_user),
        nil,
        200
    )
    local admin_actions = {}
    for _, item in ipairs(admin_audit.items) do
        assert(item.category == "admin" and item.actor == admin_user)
        admin_actions[item.action] = true
    end
    assert(admin_actions.create and admin_actions.update and admin_actions.delete)

    local sys_audit = req("GET", "/api/system/audit?category=system", nil, 200)
    assert(#sys_audit.items >= 1 and sys_audit.items[1].action == "update_brand")

    local app_audit = req("GET", "/api/system/audit?category=app", nil, 200)
    assert(#app_audit.items >= 2 and app_audit.items[1].action == "create")

    -- 游标 after 严格递增过滤
    local pivot = all_audit.items[1].serial
    local newer = req("GET", "/api/system/audit?after=" .. pivot, nil, 200)
    for _, item in ipairs(newer.items) do
        assert(item.serial > pivot)
    end
    print("structured security audit log and filtering: OK")
end

-- 畸形上传返回 400 而不是抛出 Lua 错误。
req("POST", "/api/apps/" .. first.id .. "/files/upload", { size = 0, offset = 0, source = "" }, 400)

-- 诊断 REST 端点烟雾测试
assert(#req("GET", "/api/apps/" .. second.id .. "/diagnostics", nil, 200).items == 0)
assert(req("DELETE", "/api/apps/" .. second.id .. "/diagnostics", nil, 200).cleared == true)

for _, app in ipairs({ saved, second }) do
    req("DELETE", "/api/apps/" .. app.id .. "?revision=" .. app.revision, nil, 200)
    req(
        "GET",
        "/api/apps/" .. app.id .. "/files/content?path=" .. urlencode("/resources/" .. app.id .. "/backend/main.lua"),
        nil,
        404
    )
end
print("delete: OK")
