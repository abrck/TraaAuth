local host = require("traaauth")

-- 设置页等非文件标签没有以 / 开头的工作区路径。
local function is_resource_path(path)
    return path:sub(1, 1) == "/"
end

local function count_files(entries)
    local file_count = 0
    local lua_count = 0

    for _, path in ipairs(entries) do
        if path:sub(-1) ~= "/" then
            file_count = file_count + 1
            if path:sub(-4) == ".lua" then
                lua_count = lua_count + 1
            end
        end
    end

    return file_count, lua_count
end

local function file_details(path, dirty)
    local label = path
    if dirty then
        label = label .. "（未保存）"
    end

    local content, reason = host.read_resource(path)
    if not content then
        return label .. "\n" .. reason
    end

    -- Lua 的字符串长度是字节数，读取的是磁盘内容，不含编辑器草稿。
    return string.format("%s\n磁盘大小：%d 字节", label, #content)
end

local function workspace_info(context)
    local workspace, reason = host.workspace()
    if not workspace then
        return { kind = "message", text = reason }
    end

    local file_count, lua_count = count_files(workspace.entries)
    local refresh = workspace.watching and "自动刷新" or "手动刷新"
    local text = string.format("文件：%d（Lua：%d）\n%s", file_count, lua_count, refresh)

    if is_resource_path(context.active) then
        text = text .. "\n\n" .. file_details(context.active, context.dirty)
    end

    return { kind = "message", text = text }
end

local function action(kind)
    return function()
        return { kind = kind }
    end
end

local function edit(operation)
    return function()
        return { kind = "edit", operation = operation }
    end
end

local function cycle_editor(step)
    return function(context)
        if context.count == 0 then
            return
        end

        -- 标签下标来自前端，从 0 开始。
        local index = (context.selected + step) % context.count
        return { kind = "select", index = index }
    end
end

return {
    ["new-file"] = {
        label = "新建文件",
        keys = { "Ctrl+N" },
        run = function()
            return { kind = "create", folder = false }
        end,
    },
    ["new-folder"] = {
        label = "新建文件夹",
        keys = { "Ctrl+Shift+N" },
        run = function()
            return { kind = "create", folder = true }
        end,
    },
    save = {
        label = "保存",
        keys = { "Ctrl+S" },
        run = function(context)
            if context.dirty and not context.saving then
                return { kind = "save" }
            end
        end,
    },
    ["close-tab"] = {
        label = "关闭编辑器",
        keys = { "Ctrl+W" },
        run = function(context)
            if context.active ~= "" then
                return { kind = "close" }
            end
        end,
    },
    settings = {
        label = "设置",
        keys = { "Ctrl+," },
        run = action("settings"),
    },

    -- native 只用于菜单提示，按键交给当前获得焦点的控件处理。
    cut = {
        label = "剪切",
        native = "Ctrl+X",
        run = edit("cut"),
    },
    copy = {
        label = "复制",
        native = "Ctrl+C",
        run = edit("copy"),
    },
    paste = {
        label = "粘贴",
        native = "Ctrl+V",
        run = edit("paste"),
    },
    selectAll = {
        label = "全选",
        native = "Ctrl+A",
        run = edit("selectAll"),
    },

    explorer = {
        label = "资源管理器",
        run = function(context)
            local path = context.active
            if not is_resource_path(path) then
                path = "/resources/"
            end
            return { kind = "reveal", path = path }
        end,
    },
    ["remote-explorer"] = {
        label = "远程资源管理器",
        run = action("remote"),
    },
    ["toggle-sidebar"] = {
        label = "切换侧栏",
        keys = { "Ctrl+B" },
        run = function(context)
            return { kind = "sidebar", visible = not context.visible }
        end,
    },
    refresh = {
        label = "刷新",
        run = action("refresh"),
    },
    ["workspace-info"] = {
        label = "工作区信息",
        run = workspace_info,
    },

    next = {
        label = "下一个编辑器",
        keys = { "Ctrl+Tab", "Ctrl+PageDown" },
        run = cycle_editor(1),
    },
    previous = {
        label = "上一个编辑器",
        keys = { "Ctrl+Shift+Tab", "Ctrl+PageUp" },
        run = cycle_editor(-1),
    },
    ["go-to-line"] = {
        label = "转到行",
        run = action("go-to-line"),
    },
}
