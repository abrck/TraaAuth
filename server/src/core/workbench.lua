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

-- 返回给管理端的错误文本不携带内部源码绝对路径与行号；日志/诊断保留原文。
local function public_reason(value)
    return (tostring(value):gsub("/[%w_./%-]+%.lua:%d+: ", ""))
end

-- 同一服务器的主工作台和软件工作区使用同一份命令配置。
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
    snapshot.command_error = issue and public_reason(issue)
    return snapshot
end

local function only_keys(object, allowed, label)
    for key in pairs(object) do
        assert(allowed[key], (label or "对象") .. "包含未知字段 " .. tostring(key))
    end
end

local function valid_path(path)
    return type(path) == "string"
        and not path:find("[\\:%z]")
        and not ("/" .. path):find("/%.")
        and not ("/" .. path):find("//")
        and path:sub(-1) ~= "/"
end

local function text(value)
    return type(value) == "string" and value:find("%S") ~= nil
end

local function check_text(value, label, limit)
    assert(type(value) == "string" and value:find("%S") ~= nil, label .. "不能为空")
    assert(utf8.len(value), label .. "需要有效的 UTF-8 文本")
    if limit then
        assert(utf8.len(value) <= limit, label .. "过长")
    end
end

local function optional_text(value, label, limit)
    if value ~= nil then
        check_text(value, label, limit)
    end
end

local function optional_bool(value, label)
    if value ~= nil then
        assert(type(value) == "boolean", label .. "应为布尔值")
    end
end

local function check_pointer(value, label, allow_empty)
    if allow_empty and value == "" then
        return
    end
    -- 与桌面端 pointer_valid 一致：除根指针 "/" 外不能以斜杠结尾（"//" 也拒绝）。
    if
        type(value) ~= "string"
        or value:sub(1, 1) ~= "/"
        or value:find("//")
        or (value ~= "/" and value:sub(-1) == "/")
    then
        error(label .. "路径无效", 0)
    end
    for segment in value:gmatch("[^/]+") do
        if not segment:match("^[%w_%-]+$") then
            error(label .. "路径无效", 0)
        end
    end
end

local tones = { info = true, success = true, warning = true, danger = true }
local tag_tones = { default = true, info = true, success = true, warning = true, danger = true }
local styles = { default = true, primary = true, danger = true }
local formats = {
    text = true,
    code = true,
    time = true,
    date = true,
    bool = true,
    tag = true,
    secret = true,
    logtime = true,
    list = true,
}
local field_types = {
    text = true,
    number = true,
    textarea = true,
    toggle = true,
    select = true,
    password = true,
    json = true,
    file = true,
}

-- 与桌面端 catalog::check_binding 一致：按绑定源限制段数与字符集。
local function check_binding(value, label)
    if value:sub(1, 1) == "$" then
        local parts = {}
        for part in (value:sub(2) .. "."):gmatch("(.-)%.") do
            parts[#parts + 1] = part
        end
        local source = parts[1]
        table.remove(parts, 1)
        local function valid_part(part)
            return #part > 0 and part:match("^[%w_%-]+$") ~= nil
        end
        local valid
        if source == "form" or source == "filter" then
            valid = #parts == 1 and valid_part(parts[1])
        elseif source == "selected" or source == "cursor" then
            valid = #parts == 0
        elseif source == "row" or source == "result" or source == "context" then
            valid = true
            for _, part in ipairs(parts) do
                if not valid_part(part) then
                    valid = false
                    break
                end
            end
        elseif source == "local" then
            valid = #parts > 0
            for _, part in ipairs(parts) do
                if not part:match("^%d+$") then
                    valid = false
                    break
                end
            end
        else
            valid = false
        end
        assert(valid, label .. "的绑定表达式无效：" .. value)
    end
end

local function check_value(value, label, depth)
    local kind = type(value)
    if kind == "string" then
        check_binding(value, label)
    elseif kind == "table" then
        assert(depth < 6, label .. "嵌套过深")
        local count = 0
        for key, item in pairs(value) do
            count = count + 1
            assert(count <= 128, label .. "参数过多")
            assert(
                (type(key) == "string" and key ~= "")
                    or (type(key) == "number" and key >= 1 and key % 1 == 0),
                label .. "的键名无效"
            )
            check_value(item, label, depth + 1)
        end
    elseif kind == "number" then
        assert(
            value == value and value ~= math.huge and value ~= -math.huge,
            label .. "数值无效"
        )
    elseif kind ~= "boolean" then
        error(label .. "的参数类型无效")
    end
end

local function check_request(request, label)
    assert(type(request) == "table", label .. "缺少请求")
    only_keys(request, { op = true, action = true, input = true }, label)
    check_text(request.op, label .. "缺少操作", 64)
    assert(request.op:match("^[%a_][%w_]*$"), label .. "的操作名无效")
    if request.action ~= nil then
        check_text(request.action, label .. "缺少操作名", 64)
        if request.action:sub(1, 1) == "$" then
            check_binding(request.action, label .. "的操作名")
        else
            assert(request.action:match("^[%a_][%w_]*$"), label .. "的操作名无效")
        end
    end
    if request.input ~= nil then
        if type(request.input) == "string" then
            assert(
                request.input:sub(1, 1) == "$",
                label .. "的参数应为对象或绑定表达式"
            )
            check_binding(request.input, label .. "的参数")
        else
            assert(type(request.input) == "table", label .. "的参数应为对象")
            check_value(request.input, label .. "的参数", 0)
        end
    end
end

local function check_options(options, label)
    assert(type(options) == "table" and #options > 0, label .. "缺少选项")
    for _, pair in ipairs(options) do
        assert(type(pair) == "table" and #pair == 2, label .. "选项格式无效")
        assert(pair[1] == "" or text(pair[1]), label .. "选项值应为字符串")
        check_text(pair[2], label .. "选项名称", 120)
    end
end

local function check_values(values, label)
    assert(type(values) == "table", label .. "的取值映射无效")
    for key, value in pairs(values) do
        assert(type(key) == "string", label .. "的取值映射键无效")
        if type(value) == "table" then
            assert(
                #value == 2 and text(value[1]) and tag_tones[value[2]],
                label .. "的取值映射标签无效"
            )
        else
            assert(text(value), label .. "的取值映射标签无效")
        end
    end
end

local function check_fields(fields, label)
    assert(type(fields) == "table" and #fields > 0, label .. "缺少字段")
    local names = {}
    for _, field in ipairs(fields) do
        assert(type(field) == "table", label .. "字段格式无效")
        only_keys(field, {
            name = true,
            label = true,
            type = true,
            default = true,
            placeholder = true,
            help = true,
            options = true,
            required = true,
            wide = true,
            readonly = true,
            keep_empty = true,
        }, label .. "字段")
        check_text(field.name, label .. "字段名称", 64)
        assert(field.name:match("^[%a_][%w_]*$"), label .. "字段名称无效")
        assert(not names[field.name], label .. "字段重复 " .. field.name)
        names[field.name] = true
        check_text(field.label, label .. "字段标签", 120)
        local kind = field.type or "text"
        assert(field_types[kind], label .. "字段类型无效")
        optional_text(field.placeholder, label .. "字段占位", 200)
        optional_text(field.help, label .. "字段说明", 500)
        optional_bool(field.required, label .. "字段必填")
        optional_bool(field.wide, label .. "字段宽度")
        optional_bool(field.readonly, label .. "字段只读")
        optional_bool(field.keep_empty, label .. "字段空值")
        if field.options ~= nil then
            assert(kind == "select", label .. "只有下拉字段可以设置选项")
            check_options(field.options, label .. "字段")
        end
        if field.default ~= nil then
            local value = field.default
            assert(
                type(value) == "string" or type(value) == "number" or type(value) == "boolean",
                label .. "字段初值类型无效"
            )
            if type(value) == "string" then
                check_binding(value, label .. "字段初值")
            end
        end
    end
end

local function check_column(column, label)
    assert(type(column) == "table", label .. "列格式无效")
    only_keys(column, {
        label = true,
        path = true,
        format = true,
        values = true,
        span = true,
        of = true,
        sep = true,
    }, label .. "列")
    check_text(column.label, label .. "列名", 80)
    check_pointer(column.path, label .. "列", true)
    local format = column.format or "text"
    assert(formats[format], label .. "列格式无效")
    if column.values ~= nil then
        check_values(column.values, label .. "列")
    end
    if column.span ~= nil then
        assert(column.span == 1 or column.span == 2, label .. "列跨度无效")
    end
    if format == "list" then
        assert(type(column.of) == "table" and #column.of > 0, label .. "列表列缺少子路径")
        for _, path in ipairs(column.of) do
            check_pointer(path, label .. "列")
        end
        if column.sep ~= nil then
            assert(
                type(column.sep) == "string" and utf8.len(column.sep) and #column.sep <= 8,
                label .. "列分隔无效"
            )
        end
    else
        assert(
            column.of == nil and column.sep == nil,
            label .. "只有列表列可以设置子路径"
        )
    end
end

local function check_info_fields(fields, label)
    assert(type(fields) == "table" and #fields > 0, label .. "缺少字段")
    for _, pair in ipairs(fields) do
        assert(type(pair) == "table" and #pair >= 2 and #pair <= 4, label .. "字段格式无效")
        check_pointer(pair[1], label .. "字段")
        check_text(pair[2], label .. "字段名称", 80)
        if pair[3] ~= nil then
            assert(formats[pair[3]] and pair[3] ~= "list", label .. "字段格式无效")
        end
        if pair[4] ~= nil then
            check_values(pair[4], label .. "字段")
        end
    end
end

local function check_filters(filters, label)
    assert(type(filters) == "table", label .. "筛选条件无效")
    for name, value in pairs(filters) do
        assert(text(name), label .. "筛选名称无效")
        assert(type(value) == "string", label .. "筛选值应为字符串")
        check_binding(value, label .. "筛选")
    end
end

-- 客户端分批提交：fields 是本命令表单里承载每批输入/文件的字段名。
local function check_batch(batch, command, label)
    assert(type(batch) == "table", label .. "批处理格式无效")
    only_keys(batch, {
        fields = true,
        max_items = true,
        max_bytes = true,
        max_total = true,
        sum = true,
        join = true,
    }, label .. "批处理")
    assert(
        command.form ~= nil and command.preflight ~= nil,
        label .. "批处理需要表单和预检请求"
    )
    assert(command.chunk == nil, label .. "批处理不能与分批提交同时使用")
    local names = {}
    for _, field in ipairs(command.form.fields or {}) do
        names[field.name] = true
    end
    assert(type(batch.fields) == "table" and #batch.fields > 0, label .. "批处理字段无效")
    local selected = {}
    for _, name in ipairs(batch.fields) do
        assert(
            type(name) == "string" and names[name] and not selected[name],
            label .. "批处理字段无效"
        )
        selected[name] = true
    end
    for _, key in ipairs({ "max_items", "max_bytes" }) do
        local value = batch[key]
        assert(
            type(value) == "number" and value > 0 and value % 1 == 0,
            label .. "批处理大小无效"
        )
    end
    if batch.max_total ~= nil then
        assert(
            type(batch.max_total) == "number" and batch.max_total > 0 and batch.max_total % 1 == 0,
            label .. "批处理总量无效"
        )
    end
    for _, key in ipairs({ "sum", "join" }) do
        local list = batch[key]
        if list ~= nil then
            assert(type(list) == "table" and #list > 0, label .. "批处理字段无效")
            for _, item in ipairs(list) do
                assert(type(item) == "string" and #item > 0, label .. "批处理字段无效")
            end
        end
    end
end

local function check_command(command, label)
    assert(type(command) == "table", label .. "格式无效")
    only_keys(command, {
        label = true,
        id = true,
        tone = true,
        icon = true,
        confirm = true,
        form = true,
        load = true,
        preflight = true,
        request = true,
        result = true,
        success = true,
        chunk = true,
        requires_selection = true,
        batch = true,
    }, label)
    optional_bool(command.requires_selection, label .. "选择条件")
    check_text(command.label, label .. "名称", 120)
    if command.id ~= nil then
        check_text(command.id, label .. " ID", 64)
        assert(command.id:match("^[%w-]+$"), label .. " ID 无效")
    end
    if command.tone ~= nil then
        assert(styles[command.tone], label .. "样式无效")
    end
    if command.icon ~= nil then
        assert(
            type(command.icon) == "string" and command.icon:match("^[%a][%w-]*$"),
            label .. "图标无效"
        )
    end
    optional_text(command.confirm, label .. "确认提示", 500)
    optional_text(command.success, label .. "成功提示", 200)
    if command.result ~= nil then
        assert(
            command.result == "sheet" or command.result == "toast" or command.result == "none",
            label .. "结果方式无效"
        )
    end
    if command.chunk ~= nil then
        assert(
            type(command.chunk) == "number"
                and command.chunk % 1 == 0
                and command.chunk >= 1
                and command.chunk <= 100,
            label .. "分批数量无效"
        )
    end
    if command.load ~= nil then
        check_request(command.load, label .. "加载")
        assert(
            command.load.action == nil or command.load.action:sub(1, 1) ~= "$",
            label .. "加载请求不能绑定操作名"
        )
    end
    if command.preflight ~= nil then
        assert(command.form ~= nil, label .. "预检请求需要表单")
        check_request(command.preflight, label .. "预检")
        assert(
            command.preflight.action == nil or command.preflight.action:sub(1, 1) ~= "$",
            label .. "预检请求不能绑定操作名"
        )
    end
    if command.form ~= nil then
        assert(type(command.form) == "table", label .. "表单格式无效")
        only_keys(
            command.form,
            { title = true, description = true, fields = true },
            label .. "表单"
        )
        optional_text(command.form.title, label .. "表单标题", 120)
        optional_text(command.form.description, label .. "表单说明", 500)
        check_fields(command.form.fields, label .. "表单")
    end
    if command.batch ~= nil then
        check_batch(command.batch, command, label)
    end
    check_request(command.request, label)
end

local function check_search(search)
    assert(type(search) == "table", "列表搜索格式无效")
    only_keys(search, { name = true, placeholder = true, mode = true }, "列表搜索")
    check_text(search.name, "列表搜索名称", 64)
    assert(search.name:match("^[%a_][%w_]*$"), "列表搜索名称无效")
    optional_text(search.placeholder, "列表搜索占位", 200)
    assert(
        search.mode == nil or search.mode == "local" or search.mode == "remote",
        "列表搜索模式无效"
    )
end

local function check_blocks(blocks, ids, state, depth)
    assert(type(blocks) == "table" and #blocks > 0, "页面缺少组件")
    assert(depth <= 8, "页面组件嵌套过深")
    for _, block in ipairs(blocks) do
        state.count = state.count + 1
        assert(state.count <= 512, "页面组件过多")
        assert(type(block) == "table", "页面组件格式无效")
        local kind = block.kind
        assert(type(kind) == "string", "页面组件缺少类型")
        if kind == "section" then
            only_keys(
                block,
                { kind = true, title = true, description = true, blocks = true },
                "分组"
            )
            optional_text(block.title, "分组标题", 120)
            optional_text(block.description, "分组说明", 500)
            check_blocks(block.blocks, ids, state, depth + 1)
        elseif kind == "row" then
            only_keys(block, { kind = true, blocks = true }, "行布局")
            check_blocks(block.blocks, ids, state, depth + 1)
        elseif kind == "split" then
            only_keys(block, { kind = true, main = true, side = true }, "分栏")
            check_blocks(block.main, ids, state, depth + 1)
            check_blocks(block.side, ids, state, depth + 1)
        elseif kind == "text" then
            only_keys(
                block,
                { kind = true, text = true, muted = true, selectable = true },
                "文本"
            )
            check_text(block.text, "文本内容", 4000)
            optional_bool(block.muted, "文本次要样式")
            optional_bool(block.selectable, "文本可选")
        elseif kind == "notice" then
            only_keys(block, { kind = true, text = true, tone = true }, "提示")
            check_text(block.text, "提示内容", 1000)
            if block.tone ~= nil then
                assert(tones[block.tone], "提示样式无效")
            end
        elseif kind == "link" then
            only_keys(block, { kind = true, label = true, page = true, filters = true }, "链接")
            check_text(block.label, "链接名称", 120)
            assert(ids[block.page], "链接指向的页面不存在")
            if block.filters ~= nil then
                check_filters(block.filters, "链接")
            end
        elseif kind == "image" then
            only_keys(block, { kind = true, path = true, description = true }, "图片")
            assert(
                valid_path(block.path) and block.path:match("^resources/"),
                "图片应在资源目录内"
            )
            optional_text(block.description, "图片说明", 200)
        elseif kind == "filter" then
            only_keys(block, {
                kind = true,
                name = true,
                label = true,
                type = true,
                options = true,
                default = true,
                placeholder = true,
                help = true,
            }, "筛选")
            check_text(block.name, "筛选名称", 64)
            assert(block.name:match("^[%a_][%w_]*$"), "筛选名称无效")
            check_text(block.label, "筛选标签", 120)
            local filter_type = block.type or "text"
            assert(filter_type == "text" or filter_type == "select", "筛选类型无效")
            optional_text(block.placeholder, "筛选占位", 200)
            optional_text(block.help, "筛选说明", 500)
            if block.default ~= nil then
                assert(type(block.default) == "string", "筛选初值应为字符串")
                check_binding(block.default, "筛选初值")
            end
            if filter_type == "select" then
                check_options(block.options, "筛选")
            else
                assert(block.options == nil, "文本筛选不需要选项")
            end
        elseif kind == "metrics" or kind == "description" then
            only_keys(block, { kind = true, title = true, data = true, fields = true }, kind)
            optional_text(block.title, "数据块标题", 120)
            check_request(block.data, "数据块")
            check_info_fields(block.fields, "数据块")
        elseif kind == "chart" then
            only_keys(block, {
                kind = true,
                title = true,
                data = true,
                type = true,
                points = true,
                label = true,
                series = true,
            }, "图表")
            optional_text(block.title, "图表标题", 120)
            check_request(block.data, "图表")
            local chart_type = block.type or "area"
            assert(chart_type == "area" or chart_type == "bar", "图表类型无效")
            if block.points ~= nil then
                check_pointer(block.points, "图表数据点")
            end
            if block.label ~= nil then
                check_pointer(block.label, "图表标签")
            end
            assert(type(block.series) == "table" and #block.series > 0, "图表缺少数据系列")
            for _, pair in ipairs(block.series) do
                assert(
                    type(pair) == "table" and #pair == 2 and text(pair[1]) and text(pair[2]),
                    "图表数据系列无效"
                )
                check_pointer(pair[1], "图表数据系列")
            end
        elseif kind == "code" then
            only_keys(
                block,
                { kind = true, title = true, data = true, path = true, copy = true },
                "代码块"
            )
            optional_text(block.title, "代码块标题", 120)
            check_request(block.data, "代码块")
            check_pointer(block.path, "代码块内容")
            optional_text(block.copy, "复制按钮名称", 60)
        elseif kind == "table" then
            only_keys(block, {
                kind = true,
                id = true,
                data = true,
                rows = true,
                id_path = true,
                columns = true,
                search = true,
                filters = true,
                actions = true,
                row_actions = true,
                row_open = true,
                row_detail = true,
                selectable = true,
                empty = true,
                exports = true,
            }, "列表")
            check_text(block.id, "列表 ID", 64)
            assert(block.id:match("^[%w-]+$"), "列表 ID 无效")
            assert(not state.tables[block.id], "同页列表 ID 重复 " .. block.id)
            state.tables[block.id] = true
            check_request(block.data, "列表")
            if block.rows ~= nil then
                check_pointer(block.rows, "列表行数据", true)
            end
            if block.id_path ~= nil then
                check_pointer(block.id_path, "列表行标识")
            end
            assert(type(block.columns) == "table" and #block.columns > 0, "列表缺少列")
            for _, column in ipairs(block.columns) do
                check_column(column, "列表")
            end
            optional_bool(block.selectable, "列表选择")
            optional_text(block.empty, "列表空状态", 200)
            if block.search ~= nil then
                check_search(block.search)
            end
            if block.filters ~= nil then
                assert(type(block.filters) == "table", "列表筛选格式无效")
                for _, filter in ipairs(block.filters) do
                    only_keys(
                        filter,
                        { name = true, label = true, options = true, default = true },
                        "列表筛选"
                    )
                    check_text(filter.name, "列表筛选名称", 64)
                    assert(filter.name:match("^[%a_][%w_]*$"), "列表筛选名称无效")
                    check_text(filter.label, "列表筛选标签", 120)
                    check_options(filter.options, "列表筛选")
                    if filter.default ~= nil then
                        assert(
                            type(filter.default) == "string",
                            "列表筛选初值应为字符串"
                        )
                    end
                end
            end
            if block.actions ~= nil then
                assert(type(block.actions) == "table", "列表操作格式无效")
                for _, command in ipairs(block.actions) do
                    check_command(command, "列表操作")
                end
            end
            if block.row_actions ~= nil then
                assert(type(block.row_actions) == "table", "行操作格式无效")
                for _, command in ipairs(block.row_actions) do
                    check_command(command, "行操作")
                end
            end
            if block.row_open ~= nil then
                check_command(block.row_open, "行主操作")
            end
            if block.row_detail ~= nil then
                only_keys(block.row_detail, { title = true, fields = true }, "行详情")
                optional_text(block.row_detail.title, "行详情标题", 120)
                check_info_fields(block.row_detail.fields, "行详情")
            end
            if block.exports ~= nil then
                assert(type(block.exports) == "table", "导出格式无效")
                for _, export in ipairs(block.exports) do
                    only_keys(
                        export,
                        { label = true, name = true, columns = true, scope = true },
                        "导出"
                    )
                    check_text(export.label, "导出按钮名称", 60)
                    check_text(export.name, "导出文件名", 100)
                    assert(valid_path(export.name), "导出文件名无效")
                    assert(
                        type(export.columns) == "table" and #export.columns > 0,
                        "导出缺少列"
                    )
                    for _, column in ipairs(export.columns) do
                        check_column(column, "导出")
                    end
                    local scope = export.scope or "page"
                    assert(
                        scope == "selected" or scope == "page" or scope == "all",
                        "导出范围无效"
                    )
                end
            end
        elseif kind == "list" then
            only_keys(block, {
                kind = true,
                id = true,
                data = true,
                rows = true,
                id_path = true,
                icon = true,
                title = true,
                subtitle = true,
                status = true,
                search = true,
                row_actions = true,
                row_open = true,
                empty = true,
            }, "条目列表")
            check_text(block.id, "列表 ID", 64)
            assert(block.id:match("^[%w-]+$"), "列表 ID 无效")
            assert(not state.tables[block.id], "同页列表 ID 重复 " .. block.id)
            state.tables[block.id] = true
            check_request(block.data, "列表")
            if block.rows ~= nil then
                check_pointer(block.rows, "列表行数据", true)
            end
            if block.id_path ~= nil then
                check_pointer(block.id_path, "列表行标识")
            end
            check_pointer(block.title, "条目列表标题")
            if block.subtitle ~= nil then
                check_pointer(block.subtitle, "条目列表副标题")
            end
            if block.icon ~= nil then
                assert(
                    type(block.icon) == "string" and block.icon:match("^[%a][%w-]*$"),
                    "条目列表图标无效"
                )
            end
            if block.status ~= nil then
                check_column(block.status, "条目列表状态")
            end
            optional_text(block.empty, "列表空状态", 200)
            if block.search ~= nil then
                check_search(block.search)
            end
            if block.row_actions ~= nil then
                assert(type(block.row_actions) == "table", "行操作格式无效")
                for _, command in ipairs(block.row_actions) do
                    check_command(command, "行操作")
                end
            end
            if block.row_open ~= nil then
                check_command(block.row_open, "行主操作")
            end
        elseif kind == "menu" then
            only_keys(block, { kind = true, items = true }, "操作菜单")
            assert(type(block.items) == "table" and #block.items > 0, "操作菜单缺少操作")
            for _, command in ipairs(block.items) do
                check_command(command, "菜单操作")
            end
        elseif kind == "button" then
            local command = {}
            for key, value in pairs(block) do
                if key ~= "kind" then
                    command[key] = value
                end
            end
            check_command(command, "按钮")
        elseif kind == "form" then
            only_keys(
                block,
                { kind = true, title = true, description = true, fields = true, submit = true },
                "表单"
            )
            optional_text(block.title, "表单标题", 120)
            optional_text(block.description, "表单说明", 500)
            check_fields(block.fields, "表单")
            assert(type(block.submit) == "table", "表单缺少提交按钮")
            check_command(block.submit, "表单提交")
            assert(
                block.submit.form == nil and block.submit.load == nil,
                "表单提交按钮不支持嵌套表单或加载"
            )
        elseif kind == "explorer" then
            -- 与客户端 catalog 一致：资源管理器只能是页面唯一的顶层组件，不能嵌套。
            assert(depth == 1, "资源管理器不能嵌套在其他组件中")
            assert(#blocks == 1, "资源管理器必须是页面唯一的顶层组件")
            only_keys(block, { kind = true }, "资源管理器")
        elseif kind == "preferences" then
            only_keys(
                block,
                { kind = true, title = true, system = true, light = true, dark = true },
                "偏好设置"
            )
            check_text(block.title, "偏好设置标题", 120)
            optional_text(block.system, "跟随系统主题名称", 60)
            check_text(block.light, "浅色主题名称", 60)
            check_text(block.dark, "深色主题名称", 60)
        elseif kind == "server_note" then
            only_keys(
                block,
                { kind = true, label = true, help = true, save = true },
                "服务器备注"
            )
            check_text(block.label, "服务器备注标签", 120)
            optional_text(block.help, "服务器备注说明", 500)
            optional_text(block.save, "服务器备注按钮", 60)
        else
            error("当前工作台未注册此组件 " .. tostring(kind))
        end
    end
end

-- 登录前只发布一个指定文件中的展示字段。没有任意路径、命令或软件数据。
local login_fields = {
    section = { kind = true, title = true, description = true, blocks = true },
    row = { kind = true, blocks = true },
    text = { kind = true, text = true, muted = true, selectable = true },
    notice = { kind = true, text = true, tone = true },
    credentials = { kind = true, label = true },
}

local function login_config(source)
    assert(type(source) == "string" and #source <= 16384, "登录页面缺失或超过 16 KiB")
    local page = json.decode(source)
    only_keys(page, { brand = true, blocks = true }, "登录页面")
    assert(
        text(page.brand) and #page.brand <= 96 and not page.brand:find("%c"),
        "品牌名称无效"
    )
    local credentials, count = 0, 0
    local function check(items, depth)
        assert(type(items) == "table" and #items > 0 and depth <= 4, "登录页面布局无效")
        for _, block in ipairs(items) do
            count = count + 1
            assert(count <= 32 and type(block) == "table", "登录组件列表无效")
            local kind = block.kind
            only_keys(
                block,
                assert(login_fields[kind], "登录页面不支持此组件"),
                "登录组件"
            )
            if kind == "credentials" then
                credentials = credentials + 1
                check_text(block.label, "连接按钮名称", 120)
            elseif kind == "section" or kind == "row" then
                if kind == "section" then
                    optional_text(block.title, "分组名称", 120)
                    optional_text(block.description, "分组说明", 500)
                end
                check(block.blocks, depth + 1)
            else
                check_text(block.text, "登录说明", 2000)
                if kind == "notice" and block.tone ~= nil then
                    assert(tones[block.tone], "提示样式无效")
                end
                optional_bool(block.muted, "文本次要样式")
                optional_bool(block.selectable, "文本可选")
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
    only_keys(page, { id = true, label = true, group = true, blocks = true }, "维护页面")
    assert(page.id == "resources" and text(page.label) and text(page.group), "维护页面无效")
    check_text(page.label, "维护页面名称", 120)
    check_text(page.group, "维护页面分组", 120)
    assert(
        #page.blocks == 1 and page.blocks[1].kind == "explorer",
        "维护页面需要资源管理器"
    )
    only_keys(page.blocks[1], { kind = true }, "资源管理器")
    return page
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
    only_keys(manifest, { home = true, pages = true }, "页面清单")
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
        only_keys(page, {
            id = true,
            group = true,
            label = true,
            icon = true,
            description = true,
            blocks = true,
        }, "页面")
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
        -- 页面名称与分组最多 120 个字符（与桌面端一致）。
        check_text(page.label, "页面名称", 120)
        check_text(page.group, "页面分组", 120)
        if page.icon ~= nil then
            assert(
                type(page.icon) == "string" and page.icon:match("^[%a][%w-]*$"),
                "页面图标无效 " .. page.id
            )
        end
        optional_text(page.description, "页面说明", 300)
        ids[page.id] = page
        navigation[i] = {
            id = page.id,
            label = page.label,
            group = page.group,
            icon = page.icon,
            description = page.description,
            path = path:sub(#root + 1),
        }
    end
    -- 入口变化可能引用先前未使用的文件，这时必须发送所有新绑定。
    local delta = previous ~= nil and previous[entry_path] == stamps[entry_path]
    local controls = setmetatable({}, { __serialize = "map" })
    for _, tab in ipairs(navigation) do
        local path = root .. tab.path
        if not delta or previous[path] ~= stamps[path] then
            local state = { count = 0, tables = {}, commands = {} }
            local ok, issue = pcall(check_blocks, ids[tab.id].blocks, ids, state, 1)
            assert(ok, tab.id .. "：" .. tostring(issue))
            controls[tab.id] = ids[tab.id].blocks
        end
    end
    assert(ids[manifest.home], "工作台缺少首页")
    return { home = manifest.home, navigation = navigation, bindings = controls, delta = delta }
end

function workbench.configure(result, read, project, stamps, previous)
    local ok, config = pcall(pages, read, project, stamps, previous)
    if ok then
        result.config = config
    else
        result.page_error = public_reason(config)
    end
    return result
end

function workbench.validate(read, path, source)
    if path == login_path or path == maintenance_path then
        local ok, result =
            pcall(path == login_path and login_config or workbench.maintenance, source)
        if not ok then
            return false, public_reason(result)
        end
        return true
    end
    if path == commands_path then
        local items, issue = command_table(source)
        return items ~= nil, issue and public_reason(issue)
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
        return nil, public_reason(issue)
    end
    return true
end

return workbench
