-- 环境变量解析、密钥文件读取、可信反代 IP 校验与公共格式辅助。
local ffi = require("ffi")
local fio = require("fio")
local digest = require("digest")

ffi.cdef([[
int inet_pton(int af, const char *src, void *dst);
]])

local AF_INET = 2
local AF_INET6 = ffi.os == "OSX" and 30 or (ffi.os == "Windows" and 23 or 10)
local ip_addr_buf = ffi.new("uint8_t[16]")

local env = {}

function env.str(name, fallback)
    local value = os.getenv(name)
    if value == nil or value == "" then
        return fallback
    end
    return value
end

function env.int(name, fallback, min_val, max_val, message)
    local raw = env.str(name, tostring(fallback))
    local n = tonumber(raw)
    assert(
        n and n >= min_val and n <= max_val and n % 1 == 0,
        message or (name .. " 需为 " .. min_val .. "–" .. max_val .. " 之间的整数")
    )
    return n
end

function env.secret(value_env, file_env)
    local path = os.getenv(file_env)
    if path and path ~= "" then
        local fh, err = fio.open(path, { "O_RDONLY" })
        assert(fh, file_env .. " 无法读取：" .. tostring(err))
        local raw = fh:read(256)
        fh:close()
        assert(type(raw) == "string", file_env .. " 读取失败")
        return raw:gsub("[\r\n]+$", "")
    end
    return os.getenv(value_env)
end

function env.valid_ip(value)
    if type(value) ~= "string" or #value == 0 or #value > 45 then
        return false
    end
    if value:find(":", 1, true) then
        return ffi.C.inet_pton(AF_INET6, value, ip_addr_buf) == 1
    end
    return ffi.C.inet_pton(AF_INET, value, ip_addr_buf) == 1
end

function env.trusted_proxies()
    local trusted = {}
    for host in (os.getenv("TRAAUTH_TRUSTED_PROXY") or ""):gmatch("[^,%s]+") do
        trusted[host] = true
    end
    return trusted
end

function env.client_ip(request, trusted)
    local peer = request and request.peer and request.peer.host or nil
    if not peer then
        return nil
    end
    if trusted and trusted[peer] then
        local forwarded = request.headers and request.headers["x-real-ip"]
        if env.valid_ip(forwarded) then
            return forwarded
        end
    end
    return peer
end

function env.valid_identifier(name)
    return type(name) == "string" and name:match("^[%a_][%w_]*$") ~= nil
end

function env.strict_b64_decode(encoded, max_len)
    if type(encoded) ~= "string" or (max_len and #encoded > max_len) then
        return nil
    end
    local ok, raw = pcall(digest.base64_decode, encoded)
    if not ok or raw == nil then
        return nil
    end
    if digest.base64_encode(raw, { nowrap = true }) ~= encoded then
        return nil
    end
    return raw
end

return env
