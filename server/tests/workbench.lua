local apps = require("apps")
local json = require("json")
local fio = require("fio")
local function invoke(args, expected)
    local result, code, issue = apps.handle(args, "workbench")
    assert(
        (code or 200) == (expected or 200),
        tostring(args.op)
            .. " "
            .. tostring(args.path or args.parent)
            .. " "
            .. tostring(code)
            .. " "
            .. tostring(issue)
    )
    return result
end

local function save(path, original, text, status)
    return invoke({ op = "save_source", path = path, expected = original, source = text }, status)
end

local function snapshot()
    return invoke({ op = "runtime_config" })
end

local function read(path)
    return invoke({ op = "read_resource", path = path }).text
end

local first = snapshot()
local entry, command = "/workbench/ui/App.json", "/workbench/commands/main.lua"
assert(first.workbench and first.commands and #first.commands == 4, tostring(first.command_error))
assert(not first.contents and not first.stamps)
assert(not first.page_error, tostring(first.page_error))
local same = invoke({ op = "runtime_config", version = first.version })
assert(same.workbench and same.version == first.version and not same.contents and not same.entries)
local manifest = json.decode(read(entry))
assert(manifest.home == "software" and #manifest.pages == 7)
for _, key in ipairs(first.entries) do
    assert(key:match("^/workbench/"))
end
local function check_login()
    local http = require("http.client")
    local url = "http://127.0.0.1:" .. (os.getenv("TRAAUTH_PORT") or "8080") .. "/api/login"
    local path = "/workbench/ui/Login.json"
    local function get()
        local response = http.get(url, { timeout = 3 })
        assert(response.status == 200 and response.headers["cache-control"] == "no-store")
        local body = json.decode(response.body)
        local data = body.data
        assert(body.protocol == "traaauth/2" and data.brand and data.blocks)
        for key in pairs(data) do
            assert(key == "brand" or key == "blocks")
        end
        return data
    end
    local original = read(path)
    assert(get().brand == "TraaAuth" and first.brand == "TraaAuth")
    local page = json.decode(original)
    page.brand = "Login A"
    local change = json.encode(page)
    save(path, original, change)
    assert(get().brand == "Login A" and snapshot().brand == "Login A")
    for _, invalid in ipairs({
        "{}",
        '{"brand":"A","blocks":[{"kind":"credentials","label":"OK","url":"other"}]}',
        '{"brand":"A","blocks":[{"kind":"credentials","label":"OK"},{"kind":"credentials","label":"OK"}]}',
        '{"brand":"A","blocks":[{"kind":"link","page":"servers"}]}',
        '{"brand":"A","blocks":[{"kind":"text","text":"none"}]}',
        '{"brand":"A","blocks":[{"kind":"form","fields":[]}]}',
        '{"brand":"A","blocks":[{"kind":"image","path":"other"}]}',
        '{"brand":"A","blocks":[{"kind":"section","title":"分组","blocks":['
            .. '{"kind":"credentials","label":"OK"},{"kind":"table","id":"x"}]}]}',
    }) do
        save(path, change, invalid, 422)
    end
    invoke({ op = "delete_source", path = path }, 403)
    assert(get().brand == "Login A" and read(path) == change)
    save(path, change, original)
    assert(get().brand == "TraaAuth")
    local management = http.post(url:gsub("/login$", "/manage"), '{"op":"runtime_config"}', {
        timeout = 3,
        headers = { ["x-traaauth-software"] = "workbench" },
    })
    assert(management.status == 401)
    print("Login GET: isolated UI, hot reload, invalid saves rejected, anonymous management 401")
end

check_login()
local a = assert(apps.handle({ op = "create", name = "Desktop A" }))
local b = assert(apps.handle({ op = "create", name = "Desktop B" }))
local function software(id)
    return assert(apps.handle({ op = "runtime_config" }, id))
end
local before_b = software(b.id)
-- 正常连接、同版本刷新和导入预检都不能取得源码快照。
local function config(id, args)
    args = args or {}
    args.op = "runtime_config"
    local result = assert(apps.handle(args, id))
    assert(result.contents == nil)
    return result
end
local root = "/resources/" .. a.id .. "/ui/"
local function file(path)
    return assert(apps.handle({ op = "read_resource", path = path }, a.id)).text
end
local function put(path, text)
    assert(
        apps.handle({ op = "save_source", path = path, expected = file(path), source = text }, a.id)
    )
end
local function runtime_config()
    local main = first
    assert(main.config.home == "software" and #main.config.navigation == 7)
    assert(
        main.config.navigation[1].icon == "layout-dashboard"
            and main.config.navigation[1].description
                == "选择软件进入工作台，或新建软件"
    )
    local home = main.config.bindings.software[1]
    assert(home.kind == "split" and home.main[1].kind == "list" and home.side[1].kind == "menu")
    assert(home.main[1].id == "software" and #home.side[1].items == 7 and #main.commands == 4)
    assert(not same.config)
    local editor = config("workbench", { index_only = true, version = first.version })
    assert(editor.stamps[entry] and not editor.config and not editor.commands)
    local app = config(a.id)
    assert(app.config, tostring(app.page_error) .. " " .. tostring(app.command_error))
    assert(app.software == a.id and #app.config.navigation == 11 and not app.config.delta)
    assert(not app.page_error, tostring(app.page_error))
    assert(app.config.navigation[1].path == "ui/Overview.json")
    assert(app.config.navigation[1].icon == "layout-dashboard")
    assert(app.config.navigation[1].description == "软件运行概况与卡密趋势")
    assert(app.config.navigation[2].icon == "gallery-vertical-end")
    assert(app.config.bindings.overview[3].blocks[1].kind == "filter")
    assert(app.config.bindings.overview[3].blocks[2].kind == "chart")
    assert(app.config.bindings.licenses[1].kind == "table")
    assert(app.config.bindings.licenses[1].actions[1].label == "生成卡密")
    local listing = config(a.id, { index_only = true, version = app.version })
    assert(listing.stamps[root .. "App.json"] and not listing.config and not listing.commands)
    assert(not config(a.id, { version = app.version }).config)
    local _, missing_scope = apps.handle({ op = "runtime_config" })
    assert(missing_scope == 403)
    local card = root .. "Licenses.json"
    local old = file(card)
    local changed = old:gsub("卡密管理", "单卡查询")
    assert(changed ~= old)
    put(card, changed)
    local update = config(a.id, { incremental = true, version = app.version })
    assert(update.config.delta and update.config.navigation[2].label == "单卡查询")
    assert(update.config.bindings.licenses and not update.config.bindings.overview)
    assert(file(card) == changed)
    assert(config(b.id).config.navigation[2].label == "卡密管理")
    -- 旧版页面组件不再兼容，保存时直接拒绝。
    local stale, stale_status, stale_reason = apps.handle({
        op = "save_source",
        path = card,
        expected = changed,
        source = (changed:gsub('"kind": "table"', '"kind": "licenses"')),
    }, a.id)
    assert(
        stale == nil and stale_status == 422 and type(stale_reason) == "string",
        tostring(stale_status) .. " " .. tostring(stale_reason)
    )
    put(card, old)
    local unused = assert(
        apps.handle(
            { op = "create_source", parent = root, name = "Unused.json", folder = false },
            a.id
        )
    ).path
    put(unused, "unreferenced-page-marker")
    assert(not json.encode(config(a.id)):find("unreferenced%-page%-marker"))
    assert(apps.handle({ op = "delete_source", path = unused }, a.id))
    local form = root .. "App.json"
    local old_entry = file(form)
    local manifest_copy = json.decode(old_entry)
    table.insert(manifest_copy.pages, {
        id = "custom",
        group = "测试",
        label = "测试",
        blocks = {
            {
                kind = "form",
                fields = {
                    { name = "enabled", label = "启用", type = "toggle", default = false },
                    { name = "count", label = "数量", type = "number", default = 0 },
                },
                submit = {
                    label = "提交",
                    request = { op = "run", input = { input = "$form.count" } },
                },
            },
            {
                kind = "table",
                id = "custom",
                data = { op = "list" },
                columns = { { label = "名称", path = "/name" } },
                row_actions = {
                    {
                        label = "处理",
                        request = {
                            op = "invoke",
                            action = "unknown",
                            input = { ids = { "$row.id" } },
                        },
                    },
                },
            },
        },
    })
    put(form, json.encode(manifest_copy))
    local next_config = config(a.id).config.bindings.custom
    assert(next_config[1].fields[1].default == false and next_config[1].fields[2].default == 0)
    assert(next_config[2].row_actions[1].request.input.ids[1] == "$row.id")
    local function reject_form()
        local _, status = apps.handle({
            op = "save_source",
            path = form,
            expected = file(form),
            source = json.encode(manifest_copy),
        }, a.id)
        assert(status == 422)
    end
    local fields = manifest_copy.pages[#manifest_copy.pages].blocks[1].fields
    fields[2].name = fields[1].name
    reject_form()
    fields[2].name, fields[2].default = "count", -1
    -- 负数初值仍是合法数值，换成未知字段类型才会被拒绝。
    fields[2].type = "color"
    reject_form()
    fields[2].type, fields[2].default = "number", 0
    local table_block = manifest_copy.pages[#manifest_copy.pages].blocks[2]
    table_block.data = { op = "list", extra = true }
    reject_form()
    table_block.data = { op = "list" }
    table_block.columns[1].path = "name"
    reject_form()
    assert(config(a.id).config.bindings.custom[1].fields[2].default == 0)
    put(form, old_entry)
    print("Config only, 7 + 11 tabs, no sources, invalid pages, delta and A/B isolation OK")
end
runtime_config()
local before_a = software(a.id)
local original = read(command)
local updated = original:gsub("ctrl%-r", "ctrl-shift-r")
assert(updated ~= original)
save(command, original, updated)
assert(snapshot().commands[1].keys == "ctrl-shift-r")
for _, id in ipairs({ a.id, b.id }) do
    local project = software(id)
    assert(project.commands[1].keys == "ctrl-shift-r")
    assert(not project.contents)
end
save(command, original, original, 409)
save(command, updated, "return os.getenv('HOME')", 422)
save(command, updated, "return {", 422)
save(command, updated, "while true do end", 422)
save(command, updated, (updated:gsub('"f1"', '"ctrl-shift-r"')), 422)
assert(read(command) == updated and snapshot().commands[1].keys == "ctrl-shift-r")
save(command, updated, original)
local first_text = read(entry)
local software_page = read("/workbench/ui/Software.json")
local software_text = software_page:gsub("管理软件", "主工作台文件")
save("/workbench/ui/Software.json", software_page, software_text)
assert(snapshot().version ~= first.version)
assert(config("workbench").config.navigation[1].label == "主工作台文件")
local function bad_home(edit)
    local page = json.decode(software_page)
    edit(page.blocks[1])
    save("/workbench/ui/Software.json", software_text, json.encode(page), 422)
end
bad_home(function(split)
    split.main[1].title = nil
end)
bad_home(function(split)
    split.main[1].row_open = { label = "进入", request = { op = "open_software" }, extra = true }
end)
bad_home(function(split)
    split.side[1].items = {}
end)
bad_home(function(split)
    split.side = nil
end)
local function bad_page(edit)
    local page = json.decode(software_page)
    edit(page)
    save("/workbench/ui/Software.json", software_text, json.encode(page), 422)
end
bad_page(function(page)
    page.icon = "1bad"
end)
bad_page(function(page)
    page.description = "  "
end)
bad_page(function(page)
    page.description = string.rep("长", 301)
end)
save("/workbench/ui/Software.json", software_text, "{", 422)
save(entry, first_text, '{"home":"software","pages":["Missing.json"]}', 422)
save(
    entry,
    first_text,
    (
        first_text:gsub(
            '"Software.json"',
            '{"id":"software","label":"中心","group":"工作台","blocks":[{"kind":"connection"}]}'
        )
    ),
    422
)
save(
    entry,
    first_text,
    (
        first_text:gsub(
            '"Resources.json"',
            '{"id":"resources","label":"资源","group":"服务器","blocks":[{"kind":"link","page":"missing"}]}'
        )
    ),
    422
)
save(entry, first_text, (first_text:gsub('"Software.json",', "")), 422)
assert(read(entry) == first_text)
local _, no_scope = apps.handle({ op = "runtime_config" })
assert(no_scope == 403, tostring(no_scope))
local _, unknown_workspace = apps.handle({ op = "workspace" }, a.id)
assert(unknown_workspace == 403, tostring(unknown_workspace))
local _, workbench_no_scope = apps.handle({ op = "read_resource", path = command })
assert(workbench_no_scope == 403, tostring(workbench_no_scope))
local _, project_no_scope =
    apps.handle({ op = "read_resource", path = "/resources/" .. a.id .. "/backend/main.lua" })
assert(project_no_scope == 403, tostring(project_no_scope))
assert(software(a.id).version == before_a.version and software(b.id).version == before_b.version)
invoke({ op = "delete_source", path = entry }, 403)
invoke({ op = "move_source", path = command, parent = "/workbench/", name = "main.lua" }, 403)
invoke({ op = "runtime_config", id = a.id }, 403)
invoke({ op = "read_resource", path = "/resources/" .. a.id .. "/backend/main.lua" }, 403)
invoke({ op = "read_resource", path = "/client/src/main.rs" }, 403)
invoke({ op = "read_resource", path = "/workbench/../core/store.lua" }, 404)
local _, code = apps.handle({ op = "read_resource", path = entry }, b.id)
assert(code == 403)
local memo =
    invoke({ op = "create_source", parent = "/workbench/", name = "note.xyz", folder = false })
save(memo.path, "", "text")
assert(read(memo.path) == "text")
invoke({ op = "delete_source", path = memo.path })
assert(fio.stat("workbench/resources"):is_dir())
print(
    "Server workbench: 7 pages, 4 commands, hot reload, conflict, last good version and A/B isolation OK"
)

-- 默认模板业务：导入格式/计划/上限、停用拦截、公开输入限制、概览规模和设备游标。
do
    local function create(name)
        return assert(apps.handle({ op = "create", name = name }))
    end
    local function call(app, action, input)
        return apps.handle({
            op = "invoke",
            id = app.id,
            revision = app.revision,
            action = action,
            input = input or {},
        }, app.id)
    end
    local function checked(app, action, input)
        local result, status, reason = call(app, action, input)
        assert(result, action .. " " .. tostring(status) .. " " .. tostring(reason))
        return result
    end
    local function rejected(app, action, input, expected, message)
        local result, status, reason = call(app, action, input)
        assert(
            not result and status == expected,
            action .. " " .. tostring(status) .. " " .. tostring(reason)
        )
        if message then
            assert(reason == message, tostring(reason))
        end
    end
    local function decisions(plan)
        local value = type(plan) == "string" and plan:match("^([01]+):[0-9a-f]+$")
        assert(value, "计划格式异常: " .. tostring(plan))
        return value
    end
    local function find_card(app, key)
        local after
        repeat
            local page = checked(app, "licenses", { search = key, after = after })
            for _, item in ipairs(page.items) do
                if item.key == key then
                    return item
                end
            end
            after = page.after
        until not after
    end

    local imports = create("Template Import")
    local csv = "key,note,hours,max_devices,unbinds\nCsv-A,备注A,24,2,3\nCsv-B,,48,1,0"
    local preview = checked(imports, "import_text_preview", { text = csv })
    assert(preview.count == 2 and preview.skipped == 0 and decisions(preview.plan) == "11")
    local imported = checked(imports, "import_text", { text = csv, plan = preview.plan })
    assert(imported.count == 2 and imported.skipped == 0)
    local row = checked(imports, "licenses", { search = "Csv-A" }).items[1]
    assert(
        row
            and row.key == "Csv-A"
            and row.note == "备注A"
            and row.hours == 24
            and row.max_devices == 2
            and row.unbinds == 3
    )
    local empty = checked(imports, "licenses", { search = "Csv-B" }).items[1]
    assert(empty and empty.key == "Csv-B" and not empty.note and empty.hours == 48)
    local tsv = checked(imports, "import_text_preview", { text = "卡密\t备注\nTsv-A\t说明" })
    assert(decisions(tsv.plan) == "1")
    checked(imports, "import_text", { text = "卡密\t备注\nTsv-A\t说明", plan = tsv.plan })
    assert(checked(imports, "licenses", { search = "Tsv-A" }).items[1].note == "说明")
    rejected(
        imports,
        "import_text_preview",
        { text = "abc,def\nghi,jkl" },
        400,
        "详细 TXT 或 CSV 第一行须包含 key 或卡密列名"
    )
    -- 首个非空行是表头，前面只有空白行时也不能把表头当卡密。
    local spaced_text = "   \nkey,note\nCsv-W,备注W"
    local spaced = checked(imports, "import_text_preview", { text = spaced_text })
    assert(spaced.count == 1 and decisions(spaced.plan) == "1")
    checked(imports, "import_text", { text = spaced_text, plan = spaced.plan })
    local spaced_row = checked(imports, "licenses", { search = "Csv-W" }).items[1]
    assert(spaced_row and spaced_row.key == "Csv-W" and spaced_row.note == "备注W")
    local plain = checked(imports, "import_text_preview", { text = "Plain-A\nPlain-B" })
    assert(plain.count == 2 and decisions(plain.plan) == "11")
    -- JSON 数组和带顶层选项的对象都按批独立解析。
    local json_text = '["Json-A","Json-B"]'
    local json_preview = checked(imports, "import_text_preview", { text = json_text })
    assert(json_preview.count == 2 and decisions(json_preview.plan) == "11")
    local json_done =
        checked(imports, "import_text", { text = json_text, plan = json_preview.plan })
    assert(json_done.count == 2 and json_done.skipped == 0)
    assert(checked(imports, "licenses", { search = "Json-A" }).items[1].key == "Json-A")
    local json_object =
        '{"items":[{"key":"Json-C"},{"key":"Json-D","days":2}],"hours":3,"note":"批量"}'
    local object_preview = checked(imports, "import_text_preview", { text = json_object })
    assert(object_preview.count == 2 and decisions(object_preview.plan) == "11")
    checked(imports, "import_text", { text = json_object, plan = object_preview.plan })
    local json_c = checked(imports, "licenses", { search = "Json-C" }).items[1]
    assert(json_c and json_c.hours == 3 and json_c.note == "批量")
    local json_d = checked(imports, "licenses", { search = "Json-D" }).items[1]
    assert(json_d and json_d.days == 2 and not json_d.hours and json_d.note == "批量")
    for _, bad in ipairs({ '{"items":[', '["\\ud83d"]', '["\\udc00"]', '["ok",]' }) do
        rejected(imports, "import_text_preview", { text = bad }, 400, "导入 JSON 格式错误")
    end

    -- 严格导入解析：未知字段、布尔选项、列数、记录号、空值、数字语法与公式还原。
    local edge = create("Template Edge")
    rejected(
        edge,
        "import_text_preview",
        { text = '{"items":[{"key":"BadOpt"}],"max_device":2}' },
        400,
        "不支持的导入选项：max_device"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = '{"items":[{"key":"BadField","expire":1}]}' },
        400,
        "第 1 条记录包含不支持的字段：expire"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = '{"items":["Bool-A"],"include_expired":"false"}' },
        400,
        "包含已过期卡密需为布尔值"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = '{"items":["Bool-B"],"infer":0}' },
        400,
        "推算激活时间需为布尔值"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = '["Null-A",null,"Null-B"]' },
        400,
        "第 2 条记录缺少卡密"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = '[null,"X"]' },
        400,
        "第 1 条记录缺少卡密"
    )
    for _, bad in ipairs({
        '[{"key":"N1","days":01}]',
        '[{"key":"N2","days":1.}]',
        '[{"key":"N3","days":1e}]',
        '[{"key":"N4","days":+1}]',
    }) do
        rejected(edge, "import_text_preview", { text = bad }, 400, "导入 JSON 格式错误")
    end
    rejected(
        edge,
        "import_text_preview",
        { text = "key,note\nExtra-A,x,y" },
        400,
        "第 1 条记录列数多于表头"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = "key,hours\n\nGood,24\nBad,abc" },
        400,
        "第 2 条记录的 hours 请填非负整数"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = "key,hours\nSci,1e2" },
        400,
        "第 1 条记录的 hours 请填非负整数"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = "key,expires\nHex,0x10" },
        400,
        "第 1 条记录的 expires 请填 Unix 秒"
    )
    rejected(
        edge,
        "import_text_preview",
        { text = "\255BadUtf8" },
        400,
        "导入内容需要为 UTF-8 文本"
    )
    -- 单列 TXT 首行恰为表头时跳过；以 {/[ 开头的多行纯文本卡密在 JSON 失败后按文本导入。
    local headed = checked(edge, "import_text_preview", { text = "key\nHead-A\nHead-B" })
    assert(headed.count == 2)
    local brace = checked(edge, "import_text_preview", { text = "{AAA}\n{BBB}" })
    assert(brace.count == 2 and decisions(brace.plan) == "11")
    checked(edge, "import_text", { text = "{AAA}\n{BBB}", plan = brace.plan })
    assert(find_card(edge, "{AAA}") and find_card(edge, "{BBB}"))
    rejected(edge, "import_text_preview", { text = "{AAA}" }, 400, "导入 JSON 格式错误")
    -- CSV 公式防护对称还原：''=x -> '=x，'=x -> =x，''普通 -> '普通；普通值不变。
    local formula = "key,note\n'=2+2,'=note\n''=x,''=xnote\n''普通,''普通note\n普通,普通\n"
    local formula_preview = checked(edge, "import_text_preview", { text = formula })
    assert(formula_preview.count == 4)
    checked(edge, "import_text", { text = formula, plan = formula_preview.plan })
    for _, pair in ipairs({
        { "=2+2", "=note" },
        { "'=x", "'=xnote" },
        { "'普通", "'普通note" },
        { "普通", "普通" },
    }) do
        local found_row = find_card(edge, pair[1])
        assert(
            found_row and found_row.key == pair[1] and found_row.note == pair[2],
            tostring(pair[1])
        )
    end

    local plan_app = create("Template Plan")
    local plan_text = "Plan-A\nPlan-B"
    local plan_preview = checked(plan_app, "import_text_preview", { text = plan_text })
    assert(decisions(plan_preview.plan) == "11")
    checked(plan_app, "issue", { key = "Plan-A" })
    -- 导入时已存在的卡密按跳过处理，不覆盖也不报 409（跨批重复依赖此语义）。
    local skipped_existing =
        checked(plan_app, "import_text", { text = plan_text, plan = plan_preview.plan })
    assert(
        skipped_existing.count == 1
            and skipped_existing.skipped == 1
            and decisions(skipped_existing.plan) == "01"
    )
    assert(checked(plan_app, "licenses", { search = "Plan-B" }).items[1].key == "Plan-B")
    -- 内容变化但决策偶合时，摘要不匹配仍拒绝整批。
    local change_preview = checked(plan_app, "import_text_preview", { text = "Change-A\nChange-B" })
    rejected(
        plan_app,
        "import_text",
        { text = "Change-A\nChange-C", plan = change_preview.plan },
        409,
        "可导入的卡密已变化，请重新预估"
    )
    assert(#checked(plan_app, "licenses", { search = "Change-C" }).items == 0)
    -- 单行内容不能套用多行计划，计划末尾多余字符也算不匹配。
    local one_preview = checked(plan_app, "import_text_preview", { text = "One-A" })
    rejected(
        plan_app,
        "import_text",
        { text = "One-A", plan = one_preview.plan .. "x" },
        409,
        "可导入的卡密已变化，请重新预估"
    )
    assert(#checked(plan_app, "licenses", { search = "One-A" }).items == 0)
    -- 预检时跳过（已存在）的记录若在导入前被删除、变为可导入，则拒绝整批。
    checked(plan_app, "issue", { key = "Gone-A" })
    local gone_preview = checked(plan_app, "import_text_preview", { text = "Gone-A\nGone-B" })
    assert(decisions(gone_preview.plan) == "01")
    local gone = checked(plan_app, "licenses", { search = "Gone-A" }).items[1]
    checked(plan_app, "revoke", { id = gone.id })
    rejected(
        plan_app,
        "import_text",
        { text = "Gone-A\nGone-B", plan = gone_preview.plan },
        409,
        "可导入的卡密已变化，请重新预估"
    )
    assert(#checked(plan_app, "licenses", { search = "Gone-B" }).items == 0)
    -- 预览时可导入、导入前到期而跳过的记录不允许按“已存在”放行。
    local fiber, clock = require("fiber"), require("clock")
    local expiring =
        string.format('{"items":[{"key":"Soon-A","expires":%.3f}]}', clock.time() + 0.3)
    local soon_preview = checked(plan_app, "import_text_preview", { text = expiring })
    assert(decisions(soon_preview.plan) == "1")
    fiber.sleep(0.4)
    rejected(
        plan_app,
        "import_text",
        { text = expiring, plan = soon_preview.plan },
        409,
        "可导入的卡密已变化，请重新预估"
    )
    assert(#checked(plan_app, "licenses", { search = "Soon-A" }).items == 0)
    local tampered = "Tamper-A\nTamper-B"
    rejected(
        plan_app,
        "import_text",
        { text = tampered, plan = "10" },
        409,
        "可导入的卡密已变化，请重新预估"
    )
    assert(#checked(plan_app, "licenses", { search = "Tamper-A" }).items == 0)
    -- 第二批计划不符时，第一批写入的 100 张也要随整次导入回滚。
    local batch_keys = {}
    for i = 1, 101 do
        batch_keys[i] = string.format("Batch-%03d", i)
    end
    local batch_text = table.concat(batch_keys, "\n")
    local batch_plan = checked(plan_app, "import_text_preview", { text = batch_text })
    assert(batch_plan.count == 101 and #batch_plan.plan > 101)
    local first_token, second_token = batch_plan.plan:match("^([^|]+)|(.+)$")
    assert(first_token and second_token and second_token:sub(1, 1) == "1")
    rejected(
        plan_app,
        "import_text",
        { text = batch_text, plan = first_token .. "|0" .. second_token:sub(2) },
        409,
        "可导入的卡密已变化，请重新预估"
    )
    assert(#checked(plan_app, "licenses", { search = "Batch-001" }).items == 0)
    local done = checked(plan_app, "import_text", { text = batch_text, plan = batch_plan.plan })
    assert(done.count == 101 and done.skipped == 0)
    local found, after
    repeat
        local page = checked(plan_app, "licenses", { search = "Batch-101", after = after })
        found, after = page.items[1], page.after
    until found or not after
    assert(found and found.key == "Batch-101")
    -- 单次导入边界：1000 条可预览并导入，超过 1000 条或 24 KiB 时提示分批。
    local limit_keys = {}
    for i = 1, 1000 do
        limit_keys[i] = string.format("Limit-%04d", i)
    end
    local limit_text = table.concat(limit_keys, "\n")
    local limit_plan = checked(plan_app, "import_text_preview", { text = limit_text })
    assert(limit_plan.count == 1000 and #limit_plan.plan > 1000)
    local limit_done = checked(plan_app, "import_text", {
        text = limit_text,
        plan = limit_plan.plan,
    })
    assert(limit_done.count == 1000 and limit_done.skipped == 0)
    local over_keys = {}
    for i = 1, 1001 do
        over_keys[i] = string.format("Over-%04d", i)
    end
    local over_text = table.concat(over_keys, "\n")
    rejected(
        plan_app,
        "import_text_preview",
        { text = over_text },
        413,
        "单次最多导入 1000 条，请分批"
    )
    rejected(
        plan_app,
        "import_text",
        { text = over_text, plan = string.rep("1", 1001) },
        413,
        "单次最多导入 1000 条，请分批"
    )
    rejected(
        plan_app,
        "import_text_preview",
        { text = string.rep("a", 24 * 1024 + 1) },
        413,
        "单次导入内容不能超过 24 KiB，请分批导入"
    )
    -- 同一原始文件跨批：两批都先预检，后批的重复卡密在导入时已存在，按跳过处理。
    local batch_app = create("Template Batch")
    local cross_first, cross_second = "Cross-A\nCross-B", "Cross-A\nCross-C"
    local first_plan = checked(batch_app, "import_text_preview", { text = cross_first })
    local second_plan = checked(batch_app, "import_text_preview", { text = cross_second })
    assert(decisions(first_plan.plan) == "11" and decisions(second_plan.plan) == "11")
    assert(
        checked(batch_app, "import_text", { text = cross_first, plan = first_plan.plan }).count == 2
    )
    local merged =
        checked(batch_app, "import_text", { text = cross_second, plan = second_plan.plan })
    assert(merged.count == 1 and merged.skipped == 1 and decisions(merged.plan) == "01")
    assert(checked(batch_app, "import_text_preview", { text = "Cross-C" }).skipped == 1)

    -- 软件选项的布尔/字符串类型不能被 or/==true 静默改写。
    local policy_app = create("Template Policy")
    for _, bad in ipairs({
        { auto_update = "true", version = "2.0", update_url = "https://example.test/update" },
        { unbind_policy = false },
        { unbind_hours = false },
        { version = false },
        { update_url = false },
    }) do
        local result, status, reason = apps.handle({
            op = "edit",
            id = policy_app.id,
            revision = policy_app.revision,
            name = policy_app.name,
            settings = bad,
        }, policy_app.id)
        assert(
            not result and status == 400 and reason == "软件选项无效",
            tostring(status) .. " " .. tostring(reason)
        )
    end
    local valid_policy = assert(apps.handle({
        op = "edit",
        id = policy_app.id,
        revision = policy_app.revision,
        name = policy_app.name,
        settings = {
            auto_update = true,
            version = "2.0",
            update_url = "https://example.test/update",
        },
    }, policy_app.id))
    assert(valid_policy.settings.auto_update == true and valid_policy.settings.version == "2.0")
    policy_app = valid_policy
    local effective_defaults = checked(policy_app, "policy_defaults", {})
    assert(effective_defaults.verify_interval == 10 and effective_defaults.session_timeout == 30)

    local paused = create("Template Paused")
    local disabled = apps.handle({
        op = "enable",
        id = paused.id,
        revision = paused.revision,
        enabled = false,
    }, paused.id)
    assert(disabled and not disabled.enabled)
    paused = disabled
    rejected(paused, "import_text_preview", { text = "Paused-A" }, 409, "软件已停用")
    rejected(paused, "import_text", { text = "Paused-A", plan = "1" }, 409, "软件已停用")

    local reply_app = create("Template Reply")
    local card = checked(reply_app, "issue", {})
    local client = { ip = "192.0.2.10" }
    local session = assert(
        apps.public(reply_app.id, "login", { key = card.key, device = "device" }, client)
    ).session
    local sid = checked(reply_app, "activity", { mode = "sessions" }).items[1].id
    local job = checked(reply_app, "client_call", {
        session_id = sid,
        method = "echo",
        params = {},
    })
    local delivered = assert(apps.push(reply_app.id, session, client))
    assert(delivered.type == "batch" and delivered.items[1].id == job.id)
    local refused, status, reason = apps.public(reply_app.id, "reply", {
        items = { { id = job.id, result = { blob = string.rep("x", 17000) } } },
    }, client, session)
    assert(
        not refused and status == 400 and tostring(reason):find("16 KiB", 1, true),
        tostring(status) .. " " .. tostring(reason)
    )
    assert(checked(reply_app, "client_result", { id = job.id }).status == "pending")
    assert(apps.public(reply_app.id, "reply", {
        items = { { id = job.id, result = { ok = true } } },
    }, client, session).accepted)
    assert(checked(reply_app, "client_result", { id = job.id }).result.ok == true)

    -- 管理侧 200 万指令预算下，概览单次扫描可覆盖数千张卡密。
    local scale = create("Template Dashboard")
    for _ = 1, 30 do
        assert(#checked(scale, "issue_many", { count = 100 }).items == 100)
    end
    local board = checked(scale, "dashboard", { days = 30 })
    local created = 0
    for _, day in ipairs(board.items) do
        created = created + day.created
    end
    assert(board.total == 3000 and created == 3000)
    local daily_items = checked(scale, "dashboard_items", { days = 30 })
    assert(#daily_items.items == #board.items)
    local daily_created = 0
    for _, day in ipairs(daily_items.items) do
        daily_created = daily_created + day.created
    end
    assert(daily_created == 3000)

    -- 设备列表在卡内和跨卡共用一种游标，单页不超过 64 KiB。
    local device_app = assert(apps.handle({
        op = "create",
        name = "Template Devices",
        settings = {
            description = "",
            free_mode = false,
            verify_interval = 30,
            session_timeout = 120,
            unbind_policy = "reset",
        },
    }))
    rejected(
        device_app,
        "issue",
        { max_devices = 201 },
        400,
        "设备上限需为 1–200 的整数"
    )
    local long_key = string.rep('"', 128)
    local big = checked(device_app, "issue", {
        key = long_key,
        max_devices = 200,
        max_sessions = 500,
    })
    local small = checked(device_app, "issue", { days = 1 })
    local device_client = { ip = string.rep("i", 64) }
    for i = 1, 130 do
        assert(
            apps.public(
                device_app.id,
                "login",
                { key = big.key, device = "dev-" .. i },
                device_client
            )
        )
    end
    assert(
        apps.public(device_app.id, "login", { key = small.key, device = "small" }, device_client)
    )
    local function collect_devices(fields)
        local items, cursor, pages, seen = {}, nil, 0, {}
        repeat
            fields.after = cursor
            local page = checked(device_app, "devices", fields)
            assert(#json.encode(page) <= 65536, "devices page exceeds 64 KiB")
            pages = pages + 1
            for _, item in ipairs(page.items) do
                assert(item.device and not seen[item.device], "duplicate device item")
                seen[item.device] = true
                items[#items + 1] = item
            end
            cursor = page.after
            if cursor then
                assert(
                    cursor:match("^license:[0-9a-f]+:%d+$"),
                    "设备游标格式不符: " .. cursor
                )
            end
        until not cursor
        return items, pages
    end
    local all, all_pages = collect_devices({})
    assert(#all == 131 and all_pages > 1, #all .. " devices in " .. all_pages .. " pages")
    local card_items, card_pages = collect_devices({ license = big.id })
    assert(#card_items == 130 and card_pages > 1)
    assert(
        card_items[1].key == long_key
            and card_items[1].license == big.id
            and card_items[1].online
            and card_items[1].unbind_effect:find("重置", 1, true)
    )
    local small_items = collect_devices({ license = small.id })
    assert(#small_items == 1 and small_items[1].key == small.key)
    local first_page = checked(device_app, "devices", {})
    assert(first_page.after)
    rejected(device_app, "devices", { after = "license:" .. big.id }, 400, "分页位置无效")
    rejected(device_app, "devices", { after = "garbage" }, 400, "分页位置无效")
    rejected(
        device_app,
        "devices",
        { after = "license:" .. big.id .. ":00" },
        400,
        "分页位置无效"
    )
    rejected(
        device_app,
        "devices",
        { after = "license:" .. big.id .. ":1234567" },
        400,
        "分页位置无效"
    )
    rejected(
        device_app,
        "devices",
        { license = small.id, after = first_page.after },
        400,
        "分页位置无效"
    )

    -- 预算保护与大列表扫描：自助解绑会话过多时明确 409；批量失效超阈值整笔拒绝；
    -- 设备列表无结果时按卡密扫描游标分页，不再单请求全表扫描。
    local core_data = require("core.data")
    local function seed_live(app, target, count)
        local _, live = core_data.open(app.id, clock.time())
        local now = clock.time()
        for i = 1, count do
            local session_id = string.format("%016x", i)
            local slot = target.id .. "." .. session_id
            live.set(slot, {
                digest = "00",
                info = {
                    id = session_id,
                    license = target.id,
                    device = "seed",
                    ip = "192.0.2.1",
                    started = now,
                    slot = slot,
                    deadline = now + 300,
                    touched = now,
                    timeout = 300,
                    verify_interval = 30,
                },
            }, 300)
        end
    end
    local budget_client = { ip = "192.0.2.1" }
    local self_app = create("Template Self Unbind")
    local self_card = checked(self_app, "issue", {
        days = 1,
        max_devices = 2,
        max_sessions = 1000,
        unbinds = 2,
    })
    local self_login = assert(
        apps.public(
            self_app.id,
            "login",
            { key = self_card.key, device = "self-dev" },
            budget_client
        )
    )
    seed_live(self_app, self_card, 500)
    local unbound, unbind_status, unbind_reason =
        apps.public(self_app.id, "unbind", {}, budget_client, self_login.session)
    assert(
        not unbound
            and unbind_status == 409
            and unbind_reason == "当前在线会话过多，请由管理员后台解绑",
        tostring(unbind_status) .. " " .. tostring(unbind_reason)
    )
    local self_row = find_card(self_app, self_card.key)
    assert(self_row.bound == 1 and self_row.unbinds == 2)

    local bulk_app = create("Template Invalidate Budget")
    local bulk_cards = {}
    for i = 1, 2 do
        bulk_cards[i] = checked(bulk_app, "issue", { days = 1 })
        seed_live(bulk_app, bulk_cards[i], 10001)
    end
    rejected(
        bulk_app,
        "ban",
        { ids = { bulk_cards[1].id, bulk_cards[2].id } },
        409,
        "所选卡密的在线会话数过多，请分批操作或先结束会话"
    )
    for i = 1, 2 do
        assert(find_card(bulk_app, bulk_cards[i].key).status == "unused")
    end

    local scan_app = create("Template Device Scan")
    for _ = 1, 20 do
        assert(#checked(scan_app, "issue_many", { count = 100 }).items == 100)
    end
    local scan_card = checked(scan_app, "issue", { days = 1 })
    assert(apps.public(scan_app.id, "login", {
        key = scan_card.key,
        device = "scan-dev",
    }, budget_client))
    local found_devices, scan_cursor, scan_pages = 0, nil, 0
    repeat
        local page = checked(scan_app, "devices", { after = scan_cursor })
        scan_pages = scan_pages + 1
        found_devices = found_devices + #page.items
        scan_cursor = page.after
    until not scan_cursor
    assert(
        found_devices == 1 and scan_pages >= 2,
        found_devices .. " devices in " .. scan_pages .. " pages"
    )
    print(
        "Template import formats/limits, disabled guard, public input limit and devices cursor OK"
    )
end
