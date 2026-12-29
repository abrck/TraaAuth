local http = require("http.client")
local json = require("json")
local uuid = require("uuid")
local base = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080")
local url = base .. "/api/manage"
local admin_user = assert(os.getenv("TRAAUTH_ADMIN_USER"))
local admin_pass = assert(os.getenv("TRAAUTH_ADMIN_PASS"))

local login_res = http.post(
    base .. "/api/auth/login",
    json.encode({ username = admin_user, password = admin_pass }),
    { timeout = 5, headers = { ["Content-Type"] = "application/json" } }
)
assert(login_res.status == 200, "login failed: HTTP " .. tostring(login_res.status))
local token = assert(json.decode(login_res.body).data.token)

local function call(message, status, credential, extra)
    local headers = { ["Content-Type"] = "application/json" }
    if credential ~= false then
        headers.Authorization = "Bearer " .. (credential or token)
    end
    for name, value in pairs(extra or {}) do
        headers[name] = value
    end
    local response = http.post(url, json.encode(message), { timeout = 5, headers = headers })
    assert(response.status == status, string.format("%s: HTTP %d", message.op, response.status))
    local body = json.decode(response.body)
    if status == 200 then
        assert(body.protocol == "traaauth/2")
        return body.data
    end
    assert(type(body.error) == "string")
    print(message.op, response.status, body.error)
end

-- 原始请求体用于畸形与超限输入，headers 默认携带有效令牌。
local function raw(body, status, headers)
    headers = headers
        or {
            ["Content-Type"] = "application/json",
            Authorization = "Bearer " .. token,
        }
    local response = http.post(url, body, { timeout = 5, headers = headers })
    assert(response.status == status, string.format("raw: HTTP %d", response.status))
    local decoded = json.decode(response.body)
    assert(type(decoded.error) == "string")
    return decoded
end

call({ op = "list" }, 401, "invalid")
-- 缺少 Authorization 头不能退化为完整管理权限。
local anonymous = raw("{}", 401, { ["Content-Type"] = "application/json" })
assert(anonymous.error == "登录已失效，请重新登录" and anonymous.data == nil)
-- 空体、非对象、缺少 op 与超过 512 KiB 的请求在进入业务前拒绝。
raw("", 413)
raw("null", 400)
raw("[]", 400)
raw('"text"', 400)
raw("{}", 400)
raw('{"op":"list","pad":"' .. string.rep("x", 512 * 1024) .. '"}', 413)
call({ op = "database_schema" }, 200)
call({ op = "server_logs" }, 200)
-- 未登记的软件作用域返回 404。
call({ op = "runtime_config" }, 404, nil, { ["x-traaauth-software"] = "maintenance" })
-- 省略软件头时写服务器文件拒绝。
call(
    { op = "save_source", path = "/templates/ui/pages/README.md", expected = "原文", source = "篡改" },
    403
)
call({ op = "workspace" }, 400)
local name = "test-" .. uuid.str()
local first = call({ op = "create", name = name }, 200)
local second = call({ op = "create", name = name .. "-2" }, 200)
call({ op = "create", name = name }, 409)
local input = "sample"
local headers = { ["x-traaauth-software"] = first.id }
local other = { ["x-traaauth-software"] = second.id }
local preview = { op = "run", id = second.id, input = input }
call(preview, 403)
call(preview, 403, token, headers)
call({ op = "runtime_config", id = second.id }, 403, token, headers)
local original = call(preview, 200, token, other)
local main = "/resources/" .. first.id .. "/backend/main.lua"
local saved = call({
    op = "save_source",
    path = main,
    expected = call({ op = "read_resource", path = main }, 200, token, headers).text,
    source = 'return { run = function(ctx) return "new " .. ctx.input end }',
}, 200, token, headers).app
call({
    op = "save_source",
    path = main,
    expected = call({ op = "read_resource", path = main }, 200, token, headers).text,
    source = "return function() return 'old' end",
}, 422, token, headers)
call({
    op = "save_source",
    path = main,
    expected = call({ op = "read_resource", path = main }, 200, token, headers).text,
    source = "while true do end",
}, 422, token, headers)
local changed = call({ op = "run", id = first.id, input = input }, 200, token, headers)
assert(changed.revision == saved.revision and changed.output == "new sample")
local unchanged = call(preview, 200, token, other)
assert(unchanged.revision == original.revision and unchanged.output == original.output)
print("independent software and last valid revision: OK")

-- 成员权限：无 capabilities 的成员不能通过 invoke 调用任何授权/会话/设置动作，仅允许只读概览动作。
do
    local member_name = "lim-" .. uuid.str():gsub("-", ""):sub(1, 12)
    local member_pass = "MemberPass1234!"
    call({
        op = "admin_create",
        input = {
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
        },
    }, 200)
    local login_res = http.post(
        base .. "/api/auth/login",
        json.encode({ username = member_name, password = member_pass }),
        { timeout = 5, headers = { ["Content-Type"] = "application/json" } }
    )
    assert(login_res.status == 200, "member login failed")
    local member_token = assert(json.decode(login_res.body).data.token)
    local function member_call(action, input, expected)
        local res = http.post(
            url,
            json.encode({
                op = "invoke",
                id = second.id,
                revision = second.revision,
                action = action,
                input = input or {},
            }),
            {
                timeout = 5,
                headers = {
                    ["Content-Type"] = "application/json",
                    Authorization = "Bearer " .. member_token,
                    ["x-traaauth-software"] = second.id,
                },
            }
        )
        assert(
            res.status == expected,
            string.format("member %s: expected %d got %d (%s)", action, expected, res.status, res.body)
        )
    end
    for _, action in ipairs({
        "licenses",
        "catalog",
        "preview_license",
        "issue",
        "issue_many",
        "edit_license",
        "import_cards",
        "import_preview",
        "import_text",
        "import_text_preview",
        "ban",
        "freeze",
        "unban",
        "thaw",
        "revoke",
        "devices",
        "activity",
        "disconnect",
        "client_call",
        "client_send",
        "client_result",
        "integration",
        "policy_defaults",
    }) do
        member_call(action, {}, 403)
    end
    member_call("dashboard", { days = 7 }, 200)
    member_call("overview", { start_day = 0, end_day = 0 }, 200)
    -- 无 resource 权限的成员仍需加载业务页面及其 ui/ 依赖模块，但不能读取后端或写入源码。
    local member_headers = { ["x-traaauth-software"] = second.id }
    call({ op = "runtime_config", id = second.id }, 200, member_token, member_headers)
    local page_path = "/resources/" .. second.id .. "/ui/pages/overview.tsx"
    for _, rel in ipairs({
        "ui/pages/overview.tsx",
        "ui/lib/format.ts",
        "ui/components/LicenseDialogs.tsx",
    }) do
        local res = call(
            { op = "read_resource", path = "/resources/" .. second.id .. "/" .. rel },
            200,
            member_token,
            member_headers
        )
        assert(type(res.text) == "string" and #res.text > 0, rel)
    end
    call(
        { op = "read_resource", path = "/resources/" .. second.id .. "/backend/main.lua" },
        403,
        member_token,
        member_headers
    )
    call(
        { op = "save_source", path = page_path, expected = "", source = "x" },
        403,
        member_token,
        member_headers
    )
    print("member permission denials and allowed read-only actions: OK")
end

-- 畸形 import_resource 返回 400 而不是抛出 Lua 错误。
local uploads = require("core.uploads")
local bad_upload, bad_code = uploads.receive({ size = 0, offset = 0, source = "" }, first.id)
assert(not bad_upload and bad_code == 400)

for _, app in ipairs({ saved, second }) do
    call(
        { op = "delete", id = app.id, revision = app.revision },
        200,
        token,
        { ["x-traaauth-software"] = app.id }
    )
    call(
        { op = "read_resource", path = "/resources/" .. app.id .. "/backend/main.lua" },
        404,
        token,
        { ["x-traaauth-software"] = app.id }
    )
end
print("delete: OK")
