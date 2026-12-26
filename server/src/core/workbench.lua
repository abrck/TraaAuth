local json = require("json")
local sandbox = require("core.sandbox")
local utf8 = require("utf8")
local workbench = {}
local entry = "/workbench/ui/App.json"
local login_path = "/workbench/ui/Login.json"
local maintenance_path = "/workbench/ui/Maintenance.json"
local commands_path = "/workbench/commands/main.lua"
local cached_source, cached_commands

function workbench.protected(path)
    return path == "/workbench/"
        or path == "/workbench/ui/"
        or path == "/workbench/commands/"
        or path == login_path
        or path == maintenance_path
        or path == entry
        or path == commands_path
end

-- 桌面只收到命令描述。命令脚本没有软件、存储、文件或网络能力。
local function parse_commands(source)
    local chunk, reason = sandbox.compile(source, "workbench/commands/main.lua")
    if not chunk then
        return nil, reason
    end
    setfenv(chunk, {
        assert = assert,
        ipairs = ipairs,
        pairs = pairs,
        type = type,
        table = table.copy(table),
        math = table.copy(math),
        string = table.copy(string),
        tonumber = tonumber,
        tostring = tostring,
    })
    local ok, result = pcall(sandbox.limited, function()
        local rows = chunk()
        assert(type(rows) == "table" and #rows > 0, "请提供命令列表")
        local ids, keys, commands = {}, {}, {}
        for index, row in ipairs(rows) do
            assert(type(row) == "table", "命令格式无效")
            local item = {}
            for _, name in ipairs({ "menu", "id", "title", "keys" }) do
                local field = row[name]
                assert(
                    type(field) == "string"
                        and utf8.len(field)
                        and (name == "keys" or field:find("%S")),
                    "命令字段无效 " .. name
                )
                item[name] = field
            end
            local shortcut = item.keys:lower()
            assert(not ids[item.id] and not keys[shortcut], "命令或快捷键重复")
            ids[item.id] = true
            if shortcut ~= "" then
                keys[shortcut] = true
            end
            commands[index] = item
        end
        assert(#json.encode(commands) <= 65536, "命令表超过 64 KiB")
        return commands
    end)
    if not ok then
        return nil, tostring(result)
    end
    return result
end

local function command_table(source)
    if source and source == cached_source then
        return cached_commands
    end
    local items, issue = parse_commands(source)
    if items then
        cached_source, cached_commands = source, items
    end
    return items, issue
end

-- 同一服务器的主工作台和软件窗口使用同一份命令配置。
function workbench.attach(snapshot, read)
    local login = workbench.login(read)
    if login then
        snapshot.brand = login.brand
    end
    if snapshot.maintenance then
        local ok, page = pcall(workbench.maintenance, read(maintenance_path))
        if ok then
            snapshot.page = page
        else
            snapshot.page_error =
                "维护页面无效，请在主工作台修复 ui/Maintenance.json"
        end
    end
    local items, issue = command_table(read(commands_path))
    snapshot.commands = items
    snapshot.command_error = issue
    return snapshot
end

local function only_keys(object, allowed)
    for key in pairs(object) do
        assert(allowed[key], "未知的工作台字段 " .. tostring(key))
    end
end

local function valid_path(path)
    return type(path) == "string"
        and not path:find("[\\:%z]")
        and not ("/" .. path):find("/%.")
        and not ("/" .. path):find("//")
        and path:sub(-1) ~= "/"
end

-- 只转发原生控件实际消费的选项。文件属性和自定义注释只留在编辑器。
local shared = {
    explorer = {},
    preferences = {},
    row = {},
    group = { "title" },
    text = { "text" },
    notice = { "text" },
    link = { "page", "label" },
    image = { "path", "description" },
}
local main_widgets = {
    connection = { "disconnect" },
    app_tools = { "search", "create" },
    app_list = { "open" },
    recent = { "title" },
}
local software_widgets = {
    software = {},
    settings = {},
    modules = {},
    data = {},
    diagnostics = {},
    metrics = { "title" },
    details = { "title" },
    distribution = { "title" },
    trend = { "title", "series" },
    devices = {},
    audit = {},
    licenses = {},
    sessions = {},
    form = { "id", "label", "action" },
    action = { "id", "label", "action" },
}

local function columns(items)
    assert(type(items) == "table", "字段列表格式无效")
    local result = {}
    for i, pair in ipairs(items) do
        assert(
            type(pair) == "table" and type(pair[1]) == "string" and type(pair[2]) == "string",
            "字段绑定无效"
        )
        result[i] = { pair[1], pair[2] }
    end
    return result
end

local function text(value)
    return type(value) == "string" and value:find("%S")
end

-- 登录前只发布一个指定文件中的展示字段。没有任意路径、命令、目标地址或软件数据。
local login_fields = {
    group = { kind = true, title = true, blocks = true },
    row = { kind = true, blocks = true },
    text = { kind = true, text = true },
    notice = { kind = true, text = true },
    credentials = { kind = true, label = true },
}

local function login_config(source)
    assert(type(source) == "string" and #source <= 16384, "登录页面缺失或超过 16 KiB")
    local page = json.decode(source)
    only_keys(page, { brand = true, blocks = true })
    assert(
        text(page.brand) and #page.brand <= 96 and not page.brand:find("%c"),
        "品牌名称无效"
    )
    local credentials, count = 0, 0
    local function check(items, depth)
        assert(type(items) == "table" and #items > 0 and depth <= 4, "登录页面布局无效")
        for key, block in pairs(items) do
            count = count + 1
            assert(
                type(key) == "number" and key >= 1 and key <= #items and count <= 32,
                "登录组件列表无效"
            )
            local kind = block.kind
            only_keys(block, assert(login_fields[kind], "登录页面不支持此组件"))
            if kind == "credentials" then
                credentials = credentials + 1
                assert(text(block.label), "请填写连接按钮名称")
            elseif kind == "group" or kind == "row" then
                assert(kind == "row" or text(block.title), "请填写分组名称")
                check(block.blocks, depth + 1)
            else
                assert(text(block.text), "请填写登录说明")
            end
        end
    end
    check(page.blocks, 1)
    assert(credentials == 1, "登录页面必须包含且仅包含一个凭据控件")
    return page
end

function workbench.login(read)
    local ok, page = pcall(login_config, read(login_path))
    if ok then
        return page
    end
    return nil, 503, "登录界面不可用，请联系服务器管理员"
end

function workbench.maintenance(source)
    local page = json.decode(source)
    only_keys(page, { id = true, label = true, group = true, blocks = true })
    assert(page.id == "resources" and text(page.label) and text(page.group), "维护页面无效")
    assert(
        #page.blocks == 1 and page.blocks[1].kind == "explorer",
        "维护页面需要资源管理器"
    )
    only_keys(page.blocks[1], { kind = true })
    return page
end

local function bindings(blocks, ids, widgets, forms)
    assert(type(blocks) == "table" and #blocks > 0, "页面缺少组件")
    local result = {}
    for i, block in ipairs(blocks) do
        assert(type(block) == "table", "页面组件格式无效")
        local kind = block.kind
        local options = assert(shared[kind] or widgets[kind], "当前工作台未注册此组件")
        local item = { kind = kind }
        for _, name in ipairs(options) do
            assert(
                (main_widgets[kind] and text(block[name]))
                    or (
                        not main_widgets[kind]
                        and (block[name] == nil or type(block[name]) == "string")
                    ),
                "组件选项格式无效 " .. name
            )
            item[name] = block[name]
        end
        if kind == "group" or kind == "row" then
            item.blocks = bindings(block.blocks, ids, widgets, forms)
        elseif kind == "link" then
            assert(ids[block.page], "链接指向的页面不存在")
        elseif kind == "image" then
            assert(
                valid_path(block.path) and block.path:match("^resources/"),
                "图片应在资源目录内"
            )
        elseif kind == "form" or kind == "action" then
            assert(text(item.label) and text(item.action), "管理操作缺少标签或操作名")
            assert(item.id == nil or text(item.id), "管理操作 ID 不能为空")
            local key = json.encode({ item.action, item.id or item.label })
            assert(not forms[key], "同页管理操作重复，请指定不同的 id")
            forms[key] = true
            if kind == "form" or block.fields ~= nil then
                assert(type(block.fields) == "table" and #block.fields > 0, "表单缺少字段")
                local names = {}
                item.fields = {}
                for n, field in ipairs(block.fields) do
                    local value = field.value
                    assert(
                        text(field.name) and text(field.label),
                        "表单字段缺少名称或标签"
                    )
                    assert(not names[field.name], "表单字段重复 " .. field.name)
                    names[field.name] = true
                    assert(
                        type(value) == "boolean"
                            or type(value) == "string"
                            or (type(value) == "number" and value >= 0 and value % 1 == 0),
                        "表单初值应为字符串、布尔值或非负整数"
                    )
                    item.fields[n] = { name = field.name, label = field.label, value = value }
                end
            end
        elseif kind == "metrics" or kind == "details" or kind == "distribution" then
            if block.fields ~= nil then
                item.fields = columns(block.fields)
            end
        elseif
            kind == "licenses"
            or kind == "sessions"
            or kind == "devices"
            or kind == "audit"
            or kind == "data"
            or kind == "diagnostics"
        then
            if block.columns ~= nil then
                item.columns = columns(block.columns)
            end
            if (kind == "licenses" or kind == "sessions") and block.actions ~= nil then
                item.actions = {}
                for n, action in ipairs(block.actions) do
                    assert(
                        text(action.label) and text(action.action) and type(action.input) == "table",
                        "行操作格式无效"
                    )
                    local input = setmetatable({}, { __serialize = "map" })
                    for name, value in pairs(action.input) do
                        assert(
                            text(name)
                                and (
                                    value == "$row.id"
                                    or (kind == "sessions" and value == "$row.license")
                                ),
                            "行参数绑定无效"
                        )
                        input[name] = value
                    end
                    item.actions[n] =
                        { label = action.label, action = action.action, input = input }
                end
            end
        end
        result[i] = item
    end
    return result
end

local function pages(read, project, stamps, previous)
    local root = project or "/workbench/"
    local prefix = root .. "ui/"
    local function page_file(path)
        local source = read(path)
        assert(source, "找不到桌面页面 " .. path)
        assert(#source <= 512 * 1024, "桌面页面超过 512 KiB")
        local ok, page = pcall(json.decode, source)
        assert(ok and type(page) == "table", "页面 JSON 格式错误 " .. path)
        return page
    end
    local entry_path = prefix .. "App.json"
    local manifest = page_file(entry_path)
    only_keys(manifest, { home = true, pages = true })
    local ids, navigation = {}, {}
    assert(type(manifest.pages) == "table" and #manifest.pages > 0, "请提供工作台页面")
    for i, item in ipairs(manifest.pages) do
        local page, path = item, entry_path
        if type(item) == "string" then
            assert(valid_path(item) and item:match("%.json$"), "桌面页面路径无效")
            path = prefix .. item
            page = page_file(path)
        end
        assert(type(page) == "table", "请提供页面对象")
        only_keys(page, { id = true, group = true, label = true, blocks = true })
        assert(
            type(page.id) == "string"
                and page.id:match("^[%w-]+$")
                and not ids[page.id]
                and type(page.label) == "string"
                and page.label:find("%S")
                and type(page.group) == "string"
                and page.group:find("%S"),
            "桌面页面格式不正确或标识重复"
        )
        ids[page.id] = page
        navigation[i] =
            { id = page.id, label = page.label, group = page.group, path = path:sub(#root + 1) }
    end
    -- 入口变化可能引用先前未使用的文件，这时必须发送所有新绑定。
    local delta = previous ~= nil and previous[entry_path] == stamps[entry_path]
    local controls = setmetatable({}, { __serialize = "map" })
    for _, tab in ipairs(navigation) do
        local path = root .. tab.path
        if not delta or previous[path] ~= stamps[path] then
            controls[tab.id] =
                bindings(ids[tab.id].blocks, ids, project and software_widgets or main_widgets, {})
        end
    end
    assert(ids[manifest.home], "工作台缺少首页")
    if not project then
        local seen = {}
        for _, block in ipairs(controls.servers or {}) do
            if main_widgets[block.kind] then
                assert(not seen[block.kind], "服务器页面组件重复")
                seen[block.kind] = true
            end
        end
        assert(
            seen.connection and seen.app_tools and seen.app_list,
            "服务器页面缺少连接、工具栏或列表"
        )
    end
    return { home = manifest.home, navigation = navigation, bindings = controls, delta = delta }
end

function workbench.configure(result, read, project, stamps, previous)
    local ok, config = pcall(pages, read, project, stamps, previous)
    if ok then
        result.config = config
    else
        result.page_error = tostring(config)
    end
    return result
end

function workbench.validate(read, path, source)
    if path == login_path or path == maintenance_path then
        local ok, result =
            pcall(path == login_path and login_config or workbench.maintenance, source)
        if not ok then
            return false, tostring(result)
        end
        return true
    end
    if path == commands_path then
        local items, issue = command_table(source)
        return items ~= nil, issue
    end
    -- 用候选文件替代磁盘版本。只解析入口实际引用的页面，普通资源仍可独立编辑。
    local root = path:match("^(/resources/[^/]+/)ui/") or path:match("^(/templates/)ui/")
    if not root and not path:match("^/workbench/ui/") then
        return true
    end
    local folder = path:sub(-1) == "/"
    if not folder and not path:match("%.json$") then
        return true
    end
    local ok, issue = pcall(pages, function(key)
        if key == path then
            return source
        end
        if folder and key:sub(1, #path) == path then
            return nil
        end
        return read(key)
    end, root)
    if not ok then
        return nil, tostring(issue)
    end
    return true
end

return workbench
