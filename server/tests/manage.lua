local http = require("http.client")
local json = require("json")
local uuid = require("uuid")
local token = assert(os.getenv("TRAAUTH_TOKEN"))
local url = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080") .. "/api/manage"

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
assert(anonymous.error == "管理令牌无效" and anonymous.data == nil)
-- 空体、非对象、缺少 op 与超过 512 KiB 的请求在进入业务前拒绝。
raw("", 413)
raw("null", 400)
raw("[]", 400)
raw('"text"', 400)
raw("{}", 400)
raw('{"op":"list","pad":"' .. string.rep("x", 512 * 1024) .. '"}', 413)
call({ op = "database_schema" }, 200)
call({ op = "server_logs" }, 200)
-- 维护作用域仍需服务端开启 TRAAUTH_MAINTENANCE，测试实例默认未开启。
call({ op = "runtime_config" }, 403, nil, { ["x-traaauth-software"] = "maintenance" })
-- 省略软件头时写服务器文件同样受维护开关约束，不能绕过作用域改写模板。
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
