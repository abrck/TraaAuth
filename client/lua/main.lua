local host = require("traaauth")
local config = package.preload["traaauth.config"] and require("traaauth.config") or {}
assert(type(config) == "table", "workbench.lua 需要返回配置表")

local function status(context)
    return string.format(config.status or "已打开 %d", context.count)
end

local function configure(commands, menus)
    commands.manual = {
        label = "使用手册",
        run = function()
            if not host.open_manual() then
                error("无法打开使用手册", 0)
            end
        end,
    }

    commands.about = {
        label = "关于 TraaAuth",
        run = function()
            local text = "TraaAuth " .. host.version() .. "\nAGPL-3.0"
            return { kind = "message", text = text }
        end,
    }

    table.insert(menus, {
        label = "帮助",
        key = "h",
        items = { "manual", "-", "about" },
    })
end

return {
    configure = configure,
    status = status,
    indicators = config.indicators,
}
