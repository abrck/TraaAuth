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
