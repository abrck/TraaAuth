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
    assert(apps.handle({
        op = "save_source",
        path = card,
        expected = changed,
        source = (changed:gsub('"kind": "table"', '"kind": "licenses"')),
    }, a.id) == nil)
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
local new_text = first_text:gsub("Resources.json", "Resources.json")
assert(new_text == first_text)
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
assert(not apps.handle({ op = "runtime_config" }))
assert(not apps.handle({ op = "workspace" }, a.id))
assert(not apps.handle({ op = "read_resource", path = command }))
assert(
    not apps.handle({ op = "read_resource", path = "/resources/" .. a.id .. "/backend/main.lua" })
)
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

    local imports = create("Template Import")
    local csv = "key,note,hours,max_devices,unbinds\nCsv-A,备注A,24,2,3\nCsv-B,,48,1,0"
    local preview = checked(imports, "import_text_preview", { text = csv })
    assert(preview.count == 2 and preview.skipped == 0 and preview.plan == "11")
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
    checked(imports, "import_text", { text = "卡密\t备注\nTsv-A\t说明", plan = "1" })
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
    assert(spaced.count == 1 and spaced.plan == "1")
    checked(imports, "import_text", { text = spaced_text, plan = spaced.plan })
    local spaced_row = checked(imports, "licenses", { search = "Csv-W" }).items[1]
    assert(spaced_row and spaced_row.key == "Csv-W" and spaced_row.note == "备注W")
    local plain = checked(imports, "import_text_preview", { text = "Plain-A\nPlain-B" })
    assert(plain.count == 2 and plain.plan == "11")

    local plan_app = create("Template Plan")
    local plan_text = "Plan-A\nPlan-B"
    assert(checked(plan_app, "import_text_preview", { text = plan_text }).plan == "11")
    checked(plan_app, "issue", { key = "Plan-A" })
    rejected(
        plan_app,
        "import_text",
        { text = plan_text, plan = "11" },
        409,
        "可导入的卡密已变化，请重新预估"
    )
    assert(#checked(plan_app, "licenses", { search = "Plan-B" }).items == 0)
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
    assert(batch_plan.count == 101 and batch_plan.plan == string.rep("1", 101))
    rejected(
        plan_app,
        "import_text",
        { text = batch_text, plan = batch_plan.plan:sub(1, 100) .. "0" },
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
    assert(limit_plan.count == 1000 and limit_plan.plan == string.rep("1", 1000))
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
    local long_key = string.rep('"', 128)
    local big = checked(device_app, "issue", {
        key = long_key,
        max_devices = 500,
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
    print(
        "Template import formats/limits, disabled guard, public input limit and devices cursor OK"
    )
end
