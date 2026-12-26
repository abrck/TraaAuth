local apps = require("apps")
local json = require("json")
local fio = require("fio")
local function invoke(args, expected)
    local result, code, issue = apps.handle(args, "workbench")
    assert(
        (code or 200) == (expected or 200),
        args.op .. " " .. tostring(code) .. " " .. tostring(issue)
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
assert(first.workbench and first.commands and #first.commands == 19, tostring(first.command_error))
assert(not first.contents and not first.stamps)
assert(not first.page_error, tostring(first.page_error))
local same = invoke({ op = "runtime_config", version = first.version })
assert(same.workbench and same.version == first.version and not same.contents and not same.entries)
local manifest = json.decode(read(entry))
assert(manifest.home == "start" and #manifest.pages == 5)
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
    assert(main.config.home == "start" and #main.config.navigation == 5)
    assert(main.config.bindings.servers[1].kind == "connection" and #main.commands == 19)
    assert(not same.config)
    local editor = config("workbench", { index_only = true, version = first.version })
    assert(editor.stamps[entry] and not editor.config and not editor.commands)
    local app = config(a.id)
    assert(app.software == a.id and #app.config.navigation == 10 and not app.config.delta)
    assert(app.config.navigation[1].path == "ui/Overview.json")
    assert(app.config.bindings.overview[3].blocks[1].kind == "trend")
    local listing = config(a.id, { index_only = true, version = app.version })
    assert(listing.stamps[root .. "App.json"] and not listing.config and not listing.commands)
    assert(not config(a.id, { version = app.version }).config)
    local _, missing_scope = apps.handle({ op = "runtime_config" })
    assert(missing_scope == 403)
    local card = root .. "Licenses.json"
    local old = file(card)
    local changed = old:gsub("卡密管理", "单卡查询")
        :gsub('"kind": "licenses"', '"kind": "licenses","note":"editor-only-marker"')
    assert(changed ~= old and changed:find("editor%-only%-marker"))
    put(card, changed)
    local update = config(a.id, { incremental = true, version = app.version })
    assert(update.config.delta and update.config.navigation[2].label == "单卡查询")
    assert(update.config.bindings.licenses and not update.config.bindings.overview)
    assert(not json.encode(update):find("editor%-only%-marker") and file(card) == changed)
    assert(config(b.id).config.navigation[2].label == "卡密管理")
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
                label = "表单",
                action = "apply",
                fields = {
                    { name = "enabled", label = "启用", value = false },
                    { name = "count", label = "数量", value = 0 },
                },
            },
            {
                kind = "sessions",
                actions = {
                    { label = "选择", action = "one", input = { card = "$row.license" } },
                },
            },
        },
    })
    put(form, json.encode(manifest_copy))
    local next_config = config(a.id).config.bindings.custom
    assert(next_config[1].fields[1].value == false and next_config[1].fields[2].value == 0)
    assert(next_config[2].actions[1].input.card == "$row.license")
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
    fields[2].name, fields[2].value = "count", -1
    reject_form()
    assert(config(a.id).config.bindings.custom[1].fields[2].value == 0)
    put(form, old_entry)
    print("Config only, 5 + 10 tabs, no sources, metadata, delta, forms and A/B isolation OK")
end
runtime_config()
local before_a = software(a.id)
local original = read(command)
local updated = original:gsub("ctrl%-shift%-o", "ctrl-shift-g")
assert(updated ~= original)
save(command, original, updated)
assert(snapshot().commands[1].keys == "ctrl-shift-g")
for _, id in ipairs({ a.id, b.id }) do
    local project = software(id)
    assert(project.commands[1].keys == "ctrl-shift-g")
    assert(not project.contents)
end
save(command, original, original, 409)
save(command, updated, "return os.getenv('HOME')", 422)
save(command, updated, "return {", 422)
save(command, updated, "while true do end", 422)
save(command, updated, (updated:gsub("ctrl%-shift%-g", "ctrl-s")), 422)
assert(read(command) == updated and snapshot().commands[1].keys == "ctrl-shift-g")
save(command, updated, original)
local first_text = read(entry)
local new_text = first_text:gsub("工作台资源", "主工作台文件")
assert(first_text ~= new_text)
save(entry, first_text, new_text)
assert(read(entry) == new_text and snapshot().version ~= first.version)
assert(config("workbench").config.navigation[3].label == "主工作台文件")
save(entry, new_text, "{", 422)
save(entry, new_text, '{"home":"servers","pages":["Missing.json"]}', 422)
save(entry, new_text, (new_text:gsub('"kind": "connection"', '"kind": "licenses"')), 422)
save(entry, new_text, (new_text:gsub('"kind": "explorer"', '"kind": "link","page":"missing"')), 422)
assert(read(entry) == new_text)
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
    "Server workbench: 5 pages, 19 commands, hot reload, conflict, last good version and A/B isolation OK"
)
