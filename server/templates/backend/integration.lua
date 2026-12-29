-- SDK 接入示例只使用公开字段，由服务端按当前软件和授权地址生成。
local function uuid(value)
    return type(value) == "string"
        and #value == 36
        and value:match(
                "^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$"
            )
            ~= nil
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
    local invalid = "请填写 HTTPS 授权域名或 http://127.0.0.1:本机授权端口"
    if type(address) ~= "string" then
        ctx.reject(400, invalid)
    end
    local url = address:match("^%s*(.-)%s*$"):gsub("/+$", "")
    local scheme, origin = url:match("^([%a]+)://(.+)$")
    if not scheme then
        ctx.reject(400, invalid)
    end
    local host, digits = origin:match("^([^:]+):(.+)$")
    local port
    if host then
        if not digits:match("^%d+$") then
            ctx.reject(400, "授权端口应为 1 到 65535 之间的数字")
        end
        port = tonumber(digits)
        if not port or port < 1 or port > 65535 then
            ctx.reject(400, "授权端口应为 1 到 65535 之间的数字")
        end
    elseif scheme == "https" then
        host, port = origin, 443
    else
        ctx.reject(400, invalid)
    end
    local tls = ""
    if scheme == "http" and host == "127.0.0.1" then
        if ctx.input.management_port == port then
            ctx.reject(400, "请填写授权端口，不能使用当前管理端口")
        end
    elseif scheme == "https" and domain(host) then
        tls = "\n    connect = assert(connect_tls),"
    else
        ctx.reject(400, invalid)
    end
    return {
        url = url,
        c11 = string.format(
            "export TRAAUTH_URL='%s'\nexport TRAAUTH_APP_ID='%s'\nexport TRAAUTH_PUBLIC_KEY='%s'",
            url,
            id,
            key
        ),
        lua = string.format(
            "local sdk = require('sdk.lua.traaauth')\nlocal client = sdk.new('%s', {\n"
                .. "    host = '%s', port = %d,\n    public_key = '%s',%s\n"
                .. "    on_stop = assert(on_stop),\n})",
            id,
            host,
            port,
            key,
            tls
        ),
    }
end
