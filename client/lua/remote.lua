local remote = {}

local function trim(text)
    return text:match("^%s*(.-)%s*$")
end

-- 只返回可持久化的目标信息，凭据由连接窗口单独处理。
function remote.target(input)
    local host = trim(input.host)
    local user = trim(input.user)
    local port = tonumber(input.port)
    if host:match("^%[.+%]$") then
        host = host:sub(2, -2)
    end
    if host == "" or host:find("[%s/@%c]") then
        error("请输入主机名或 IP 地址", 0)
    end
    if user == "" or user:find("[%s@%c]") then
        error("请输入用户名", 0)
    end
    if not port or port < 1 or port > 65535 or port % 1 ~= 0 then
        error("端口应为 1 到 65535 之间的整数", 0)
    end
    if input.method ~= "password" and input.method ~= "key" then
        error("请选择认证方式", 0)
    end

    return {
        id = input.id,
        host = host,
        user = user,
        port = port,
        method = input.method,
    }
end

return remote
