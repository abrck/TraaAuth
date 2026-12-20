local remote = {}

local function trim(text)
    return text:match("^%s*(.-)%s*$")
end

-- 只返回可持久化的目标信息，令牌由连接窗口单独处理。
function remote.target(input)
    local host = trim(input.host)
    local port = tonumber(input.port)
    if host:match("^%[.+%]$") then
        host = host:sub(2, -2)
    end
    if host == "" or host:find("[%s/@%c]") then
        error("请输入主机名或 IP 地址", 0)
    end
    if not port or port < 1 or port > 65535 or port % 1 ~= 0 then
        error("端口应为 1 到 65535 之间的整数", 0)
    end

    return {
        id = input.id,
        host = host,
        port = port,
    }
end

return remote
