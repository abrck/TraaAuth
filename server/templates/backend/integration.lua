local function uuid(value)
    return type(value) == "string"
        and #value == 36
        and value:match(
                "^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$"
            )
            ~= nil
end

local function ipv4(host)
    local a, b, c, d = host:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
    if not a then
        return false
    end
    for _, part in ipairs({ a, b, c, d }) do
        local n = tonumber(part)
        if not n or n > 255 or (#part > 1 and part:sub(1, 1) == "0") then
            return false
        end
    end
    return true
end

local function domain(host)
    if #host > 253 or host:sub(-1) == "." or host:find("%.") == nil or host:find("%.%.") then
        return false
    end
    for label in host:gmatch("[^%.]+") do
        if
            #label > 63
            or label:match("^%-")
            or label:match("%-$")
            or not label:match("^[%w%-]+$")
        then
            return false
        end
    end
    return true
end

return function(ctx)
    local id, key = ctx.id, ctx.public_key
    if not uuid(id) then
        ctx.reject(409, "软件 ID 无效，请刷新软件")
    end
    if type(key) ~= "string" or #key ~= 44 then
        ctx.reject(503, "签名公钥不可用，请检查服务端部署")
    end
    local address = ctx.input.address
    local invalid =
        "请填写 http://授权主机:端口（例如 http://127.0.0.1:8081 或 http://auth.example.com:8081）"
    if type(address) ~= "string" then
        ctx.reject(400, invalid)
    end
    local url = address:match("^%s*(.-)%s*$"):gsub("/+$", "")
    local scheme, origin = url:match("^([%a]+)://(.+)$")
    if not scheme then
        ctx.reject(400, invalid)
    end
    local host, digits = origin:match("^([^:]+):(.+)$")
    if host then
        if not digits:match("^%d+$") then
            ctx.reject(400, "授权端口应为 1 到 65535 之间的数字")
        end
        local port = tonumber(digits)
        if not port or port < 1 or port > 65535 then
            ctx.reject(400, "授权端口应为 1 到 65535 之间的数字")
        end
    elseif scheme == "http" then
        host = origin
    elseif scheme ~= "https" then
        ctx.reject(400, invalid)
    end
    if scheme == "http" and (host == "localhost" or ipv4(host) or domain(host)) then
        if
            (host == "127.0.0.1" or host == "localhost")
            and ctx.input.management_port == tonumber(digits or 80)
        then
            ctx.reject(400, "请填写授权端口，不能使用当前管理端口")
        end
    elseif scheme ~= "https" or not domain(host) then
        ctx.reject(400, invalid)
    end
    local c11_url = scheme == "http" and url or string.format("http://%s:8081", host)
    return {
        c11 = string.format(
            "#define TRAAAUTH_IMPLEMENTATION\n"
                .. '#include "traaauth.h"\n\n'
                .. "traa_client* client = traa_create(&(traa_config){\n"
                .. '    .url        = "%s",\n'
                .. '    .app_id     = "%s",\n'
                .. '    .public_key = "%s",\n'
                .. "}, NULL);\n"
                .. 'traa_login(client, &(traa_login_opts){ .card = "YOUR-LICENSE-KEY" });',
            c11_url,
            id,
            key
        ),
    }
end
