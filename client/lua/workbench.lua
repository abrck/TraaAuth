local app = require("main")
local commands = require("commands")
local remote = require("remote")

local menus = {
    {
        label = "文件",
        key = "f",
        items = {
            "new-file", "new-folder",
            "-",
            "save", "close-tab",
            "-",
            "settings",
        },
    },
    {
        label = "编辑",
        key = "e",
        items = { "cut", "copy", "paste", "-", "selectAll" },
    },
    {
        label = "查看",
        key = "v",
        items = { "explorer", "remote-explorer", "toggle-sidebar", "refresh", "-", "workspace-info" },
    },
}

local function get_command(id)
    return assert(commands[id], "未注册命令：" .. id)
end

local function build_keybindings()
    local bindings = {}
    for id, command in pairs(commands) do
        assert(type(id) == "string", "命令定义无效")
        assert(type(command.run) == "function", "命令定义无效")
        assert(type(command.label) == "string", "命令定义无效")

        for _, key in ipairs(command.keys or {}) do
            assert(not bindings[key], "快捷键冲突：" .. key)
            bindings[key] = id
        end
    end
    return bindings
end

local function build_menu_items(command_ids)
    local items = {}
    for index, id in ipairs(command_ids) do
        if id == "-" then
            items[index] = { separator = true }
        else
            local command = get_command(id)
            local primary_key = command.keys and command.keys[1]
            items[index] = {
                label = command.label,
                value = id,
                keybinding = primary_key or command.native,
            }
        end
    end
    return items
end

local function prepare_menus()
    local used_keys = {}
    for _, menu in ipairs(menus) do
        assert(type(menu.label) == "string", "菜单定义无效")
        assert(type(menu.key) == "string" and #menu.key == 1, "菜单定义无效")

        local key = menu.key:lower()
        assert(not used_keys[key], "菜单助记键冲突：" .. key)
        used_keys[key] = true

        menu.key = key
        menu.items = build_menu_items(menu.items)
    end
end

local function status_indicators()
    local defaults = { "position", "encoding", "lineEnding", "language" }
    local selected = app.indicators or defaults
    local available = {}
    for _, field in ipairs(defaults) do
        available[field] = true
    end
    for _, field in ipairs(selected) do
        assert(available[field], "未知或重复的状态栏字段：" .. tostring(field))
        available[field] = nil
    end

    return selected
end

-- 先让 main.lua 注册或修改命令，再用最终定义生成菜单和快捷键。
if app.configure then
    app.configure(commands, menus)
end

local bindings = build_keybindings()
prepare_menus()
local indicators = status_indicators()
local explorer = build_menu_items({ "new-file", "new-folder" })

local function describe(context)
    local status = app.status(context)
    assert(type(status) == "string", "状态栏内容必须是文本")

    -- status 可以改动字段列表。每次生成视图时再判断是否为空。
    return {
        menus = menus,
        bindings = bindings,
        status = status,
        explorer = explorer,
        indicators = #indicators > 0 and indicators or nil,
    }
end

local function execute(context)
    local command = get_command(context.id)
    return command.run(context)
end

return {
    describe = describe,
    execute = execute,
    server_target = remote.target,
    status = app.status,
}
