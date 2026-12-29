local json = require("json")
local utf8 = require("utf8")
local workbench = {}
local login_path = "/workbench/ui/Login.json"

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

return workbench
