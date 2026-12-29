local json = require("json")
local utf8 = require("utf8")
local workbench = {}
local login_path = "/workbench/ui/Login.json"

function workbench.protected(path)
    return path == "/workbench/" or path == "/workbench/ui/" or path == login_path
end

local function public_reason(value)
    return (tostring(value):gsub("/[%w_./%-]+%.lua:%d+: ", ""))
end

local function parse_login(source)
    assert(type(source) == "string" and #source <= 16 * 1024, "登录配置超过 16 KiB")
    local ok, page = pcall(json.decode, source)
    assert(ok and type(page) == "table", "登录配置必须是 JSON 对象")
    for key in pairs(page) do
        assert(key == "brand", "登录配置包含未知字段 " .. tostring(key))
    end
    assert(
        type(page.brand) == "string"
            and page.brand:find("%S") ~= nil
            and utf8.len(page.brand) ~= nil
            and utf8.len(page.brand) <= 96,
        "品牌名称需为 1–96 个字符的 UTF-8 文本"
    )
    return { brand = page.brand }
end

function workbench.login(read)
    local source = read(login_path)
    if not source then
        return nil, 503, "登录配置缺失"
    end
    local ok, result = pcall(parse_login, source)
    if not ok then
        return nil, 503, "登录配置无效"
    end
    return result
end

function workbench.attach(snapshot, read)
    local login = workbench.login(read)
    if login then
        snapshot.brand = login.brand
    end
    return snapshot
end

function workbench.validate(_read, path, source)
    if path == login_path then
        if source == nil then
            return false, "不能删除登录配置"
        end
        local ok, result = pcall(parse_login, source)
        if not ok then
            return false, public_reason(result)
        end
    end
    return true
end

return workbench
