local http = require("http.client")
local json = require("json")
local uuid = require("uuid")
local token = assert(os.getenv("TRAAUTH_TOKEN"))
local url = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080") .. "/api/manage"

local function call(message, status, credential, extra)
    local headers = {
        ["Content-Type"] = "application/json",
        Authorization = "Bearer " .. (credential or token),
    }
    for name, value in pairs(extra or {}) do headers[name] = value end
    local response = http.post(url, json.encode(message), { timeout = 5, headers = headers })
    assert(response.status == status, string.format("%s: HTTP %d", message.op, response.status))
    local body = json.decode(response.body)
    if status == 200 then
        assert(body.protocol == "traaauth/1")
        return body.data
    end
    assert(type(body.error) == "string")
    print(message.op, response.status, body.error)
end

call({ op = "list" }, 401, "invalid")
call({ op = "database_schema" }, 200)
call({ op = "server_logs" }, 200)
-- 维护作用域仍需服务端开启 TRAAUTH_MAINTENANCE，测试实例默认未开启。
call({ op = "workspace" }, 403, nil, { ["x-traaauth-software"] = "maintenance" })
local name = "test-" .. uuid.str()
local first = call({ op = "create", name = name }, 200)
local second = call({ op = "create", name = name .. "-2" }, 200)
call({ op = "create", name = name }, 409)
local input = "sample"
local original = call({ op = "run", id = second.id, input = input }, 200)
local updated = call({
    op = "save", id = first.id, revision = first.revision,
    source = 'return function(ctx) return "new " .. ctx.input end',
}, 200)
call({ op = "save", id = first.id, revision = updated.revision, source = "return false" }, 422)
call({ op = "save", id = first.id, revision = updated.revision, source = "while true do end" }, 422)
local changed = call({ op = "run", id = first.id, input = input }, 200)
assert(changed.revision == updated.revision and changed.output == "new sample")
local unchanged = call({ op = "run", id = second.id, input = input }, 200)
assert(unchanged.revision == original.revision and unchanged.output == original.output)
print("independent software and last valid revision: OK")
for _, app in ipairs({ updated, second }) do
    call({ op = "delete", id = app.id, revision = app.revision }, 200)
    call({ op = "open", id = app.id }, 404)
end
print("delete: OK")
