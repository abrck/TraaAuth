local apps = require("apps")
local runtime = require("core.runtime")
local function execute(scope, op, args)
    args = args or {}
    args.op = op
    local result, status, reason = apps.handle(args, scope)
    assert(result, tostring(status) .. " " .. tostring(reason))
    return result
end
local alpha = execute(nil, "create", { name = "Alpha" })
local beta = execute(nil, "create", { name = "Beta" })
local function root(app)
    return "/resources/" .. app.id .. "/"
end
local function read(app, path)
    local response = execute(app.id, "read_resource", { path = path })
    assert(response.path == path)
    return response.text
end
local function inspect(app)
    local snap = execute(app.id, "runtime_config", { index_only = true })
    for _, file in ipairs({
        "ui/App.json",
        "ui/Overview.json",
        "ui/Licenses.json",
        "backend/main.lua",
        "backend/auth.lua",
        "backend/calls.lua",
        "config/settings.lua",
    }) do
        assert(snap.stamps[root(app) .. file], file)
    end
    local entry = require("json").decode(read(app, root(app) .. "ui/App.json"))
    local blocks = {}
    local function kinds(page, out)
        for _, block in ipairs(page.blocks) do
            out[block.kind] = true
            if block.blocks then
                kinds(block, out)
            end
        end
    end
    for _, page in ipairs(entry.pages) do
        if type(page) == "string" then
            page = require("json").decode(read(app, root(app) .. "ui/" .. page))
        end
        local found = {}
        kinds(page, found)
        blocks[page.id] = found
    end
    assert(blocks.resources.explorer and blocks.sessions.table)
    assert(blocks.devices.table and blocks.audit.table and blocks.overview.metrics)
    assert(not snap.contents and not snap.config)
    for _, path in ipairs(snap.entries) do
        assert(path:sub(1, #root(app)) == root(app))
    end
    return snap
end
local a = inspect(alpha)
local b = inspect(beta)
do
    local result, code = apps.handle({ op = "runtime_config" })
    assert(not result and code == 403)
    local listing = execute(alpha.id, "list")
    assert(#listing.apps == 1 and listing.apps[1].id == alpha.id and listing.software == alpha.id)
    assert(runtime.defaults())
end
-- 通过管理入口修改已引用的文件时，必须先验证完整候选，拒绝后原文与版本均不变。
for _, scope in ipairs({ alpha.id, "maintenance" }) do
    local ui = scope == "maintenance" and "/templates/ui/" or root(alpha) .. "ui/"
    local path = ui .. "Overview.json"
    local original = execute(scope, "read_resource", { path = path }).text
    local listing = execute(scope, "runtime_config", { index_only = true })
    assert(listing.stamps[path] and not listing.commands and not listing.config)
    local function reject(request)
        request.path = path
        local result, code = apps.handle(request, scope)
        assert(not result and code == 422, request.op .. " " .. tostring(code))
    end
    reject({ op = "save_source", expected = original, source = "{" })
    reject({ op = "move_source", parent = ui, name = "Other.json" })
    reject({ op = "delete_source" })
    if scope == alpha.id then
        reject({
            op = "import_resource",
            expected = listing.stamps[path],
            source = require("digest").base64_encode("{"),
            size = 1,
            offset = 0,
        })
    end
    assert(execute(scope, "read_resource", { path = path }).text == original)
end
assert(execute(alpha.id, "runtime_config").version == a.version)
assert(execute(beta.id, "runtime_config").version == b.version)
print("Invalid UI save/import, referenced move/delete rejected. Project A, B and template intact")
local main = root(alpha) .. "backend/main.lua"
local current = execute(alpha.id, "read_resource", { path = main }).text
local lsn = box.info.lsn
local same = execute(alpha.id, "save_source", { path = main, source = current, expected = current })
assert(same.app.revision == alpha.revision and box.info.lsn == lsn)
assert(execute(alpha.id, "runtime_config").version == a.version)
local _, stale =
    apps.handle({ op = "save_source", path = main, source = current, expected = "stale" }, alpha.id)
assert(stale == 409)
print("Unchanged source retained version, revision and LSN, stale expected rejected")
-- 两个窗口等待 A 的同一次更新。B 独立等待，删除软件时立即结束等待。
do
    local fiber = require("fiber")
    local function subscribe(app, snap)
        local response = fiber.channel(1)
        fiber.create(function()
            local result, code = apps.handle(
                { op = "runtime_config", version = snap.version, incremental = true, watch = true },
                app.id
            )
            response:put({ result = result, code = code })
        end)
        return response
    end
    local other = execute(nil, "create", { name = "Watch project" })
    local unmodified = execute(other.id, "runtime_config")
    local first, second, third =
        subscribe(alpha, a), subscribe(alpha, a), subscribe(other, unmodified)
    fiber.yield()
    assert(first:is_empty() and second:is_empty() and third:is_empty())
    local path = root(alpha) .. "ui/Overview.json"
    local original = read(alpha, path)
    local source = original .. "\n"
    execute(alpha.id, "save_source", { path = path, expected = original, source = source })
    for _, response in ipairs({ first, second }) do
        local update = assert(response:get(1)).result
        assert(
            update.config.delta
                and update.config.bindings.overview
                and not update.config.bindings.licenses
                and not update.contents
        )
    end
    assert(third:is_empty())
    execute(other.id, "delete", { id = other.id, revision = other.revision })
    assert(assert(third:get(1)).code == 404)
    a = execute(alpha.id, "runtime_config")
    print(
        "Both A listeners received only the changed module. Other project stayed asleep until deletion."
    )
end
do
    local function modify(path, transform)
        path = root(alpha) .. path
        local old = execute(alpha.id, "read_resource", { path = path }).text
        local text = transform(old)
        assert(text ~= old)
        execute(alpha.id, "save_source", { path = path, expected = old, source = text })
    end
    modify("ui/Overview.json", function(s)
        return (s:gsub("总卡密", "Alpha 独立概览"))
    end)
    local delta = execute(alpha.id, "runtime_config", { version = a.version, incremental = true })
    assert(delta.config.delta and delta.config.bindings.overview)
    assert(not delta.contents and not delta.config.bindings.licenses)
    modify("backend/auth.lua", function(s)
        return (s:gsub("请输入卡密", "Alpha 自定义规则"))
    end)
    local _, as, ae = apps.public(alpha.id, "login", {}, {})
    local _, bs, be = apps.public(beta.id, "login", {}, {})
    assert(as == 403 and bs == 403 and ae == "Alpha 自定义规则" and be == "请输入卡密")
    assert(read(alpha, root(alpha) .. "ui/Overview.json"):find("Alpha 独立概览"))
    local beta_state = execute(beta.id, "runtime_config", { version = b.version })
    assert(not beta_state.entries and beta_state.version == b.version)
    print("Alpha new UI and rule active, Beta version and rule unchanged")
    local ok, status =
        apps.handle({ op = "read_resource", path = "/templates/ui/App.json" }, alpha.id)
    assert(not ok and status == 403)
    print("Template inaccessible in software window")
    modify("config/settings.lua", function(s)
        return (s:gsub("session_timeout = 30", "session_timeout = 120"))
    end)
    local function choose_interval(app)
        return apps.handle({
            op = "edit",
            name = app.name,
            id = app.id,
            revision = app.revision,
            settings = { description = "", free_mode = false, verify_interval = 45 },
        }, app.id)
    end
    assert(runtime.defaults(alpha.id).session_timeout == 120)
    alpha = assert(choose_interval(alpha))
    local unchanged, code = choose_interval(beta)
    assert(not unchanged and code == 400)
    local function issue(app)
        return apps.handle(
            { op = "invoke", action = "issue", id = app.id, revision = app.revision, input = {} },
            app.id
        )
    end
    local card = assert(issue(alpha))
    local login =
        assert(apps.public(alpha.id, "login", { key = card.key, device = "projects-test" }, {}))
    assert(login.valid_for == 120 and alpha.settings.verify_interval == 45)
    modify("config/policy.lua", function(s)
        return (
            s:gsub(
                "local action = ctx.action",
                "local action = ctx.action\n    if action == 'issue' then ctx.reject(409, '暂停发卡') end"
            )
        )
    end)
    local blocked, blocked_code, reason = issue(alpha)
    assert(not blocked and blocked_code == 409 and reason == "暂停发卡")
    assert(#assert(issue(beta)).key == 16)
    local policy_path = root(alpha) .. "config/policy.lua"
    local saved = execute(alpha.id, "read_resource", { path = policy_path }).text
    local rejected, bad = apps.handle(
        { op = "save_source", path = policy_path, expected = saved, source = "return {}" },
        alpha.id
    )
    assert(not rejected and bad == 422)
    assert(execute(alpha.id, "read_resource", { path = policy_path }).text == saved)
    beta = execute(beta.id, "enable", { id = beta.id, revision = beta.revision, enabled = false })
    local disabled, conflict = issue(beta)
    assert(not disabled and conflict == 409)
    print("Independent defaults, live project policy, invalid save and disabled issuance verified")
end
-- 模块从项目根目录按全名解析。同名文件不能遮蔽业务模块，缺少依赖时拒绝整次改动。
do
    local base = root(alpha)
    local function invalid_change(request, expected)
        local version = execute(alpha.id, "runtime_config").version
        local result, code, reason = apps.handle(request, alpha.id)
        assert(not result and code == expected, tostring(code) .. " " .. tostring(reason))
        assert(execute(alpha.id, "runtime_config").version == version)
    end
    invalid_change({ op = "delete_source", path = base .. "config/settings.lua" }, 403)
    local function create(parent, name, folder)
        return execute(alpha.id, "create_source", { parent = parent, name = name, folder = folder }).path
    end
    local shadow = create(base, "auth.lua", false)
    execute(alpha.id, "save_source", { path = shadow, expected = "", source = "return false" })
    local _, status, message = apps.public(alpha.id, "login", {}, {})
    assert(status == 403 and message == "Alpha 自定义规则")
    invalid_change({
        op = "move_source",
        path = base .. "backend/auth.lua",
        parent = base,
        name = "other.lua",
    }, 422)
    local moved =
        execute(alpha.id, "move_source", { path = shadow, parent = base, name = "main.lua" })
    execute(alpha.id, "delete_source", { path = moved.path })
    local folder = create(base, "custom", true)
    local module = create(folder, "value.lua", false)
    execute(alpha.id, "save_source", { path = module, expected = "", source = "return 'custom'" })
    local entry = base .. "backend/main.lua"
    local original = read(alpha, entry)
    for _, invalid in ipairs({
        "return { public = {} }",
        "return function() return 'old' end",
        (original:gsub("backend%.auth", "auth")),
    }) do
        invalid_change(
            { op = "save_source", path = entry, expected = original, source = invalid },
            422
        )
    end
    local custom = "assert(require('custom.value') == 'custom')\n" .. original
    alpha =
        execute(alpha.id, "save_source", { path = entry, expected = original, source = custom }).app
    invalid_change({ op = "move_source", path = folder, parent = base, name = "relocated" }, 422)
    invalid_change({ op = "delete_source", path = folder }, 422)
    alpha =
        execute(alpha.id, "save_source", { path = entry, expected = custom, source = original }).app
    moved = execute(alpha.id, "move_source", { path = folder, parent = base, name = "relocated" })
    execute(alpha.id, "delete_source", { path = moved.path })
    assert(execute(beta.id, "runtime_config").version == b.version)
    print(
        "Protected entry 403, invalid dependencies and old entry 422, exact module paths and isolation OK"
    )
end
local auth = root(alpha) .. "backend/auth.lua"
local auth_source = execute(alpha.id, "read_resource", { path = auth }).text
for _, invalid in ipairs({ "return {", 'error("module error")', "return false" }) do
    local result, status = apps.handle(
        { op = "save_source", path = auth, expected = auth_source, source = invalid },
        alpha.id
    )
    assert(not result and status == 422)
    assert(execute(alpha.id, "read_resource", { path = auth }).text == auth_source)
end
local _, status, reason = apps.public(alpha.id, "login", {}, {})
assert(status == 403 and reason == "Alpha 自定义规则")
-- 磁盘上的错误版本必须可修复，同时不能取代当前运行实例。
do
    local workspace = require("core.workspace")
    local function write(source)
        local file = assert(io.open(auth:sub(2), "wb"))
        assert(file:write(source) and file:close())
        workspace.load(alpha.id)
    end
    write("return {")
    local _, code, issue = apps.public(alpha.id, "login", {}, {})
    print("After bad rescan", code, issue)
    assert(code == 403 and issue == "Alpha 自定义规则")
    assert(execute(alpha.id, "runtime_config").project_error)
    assert(execute(alpha.id, "read_resource", { path = auth }).text == "return {")
    local _, other_code, other_issue = apps.public(beta.id, "login", {}, {})
    assert(other_code == 403 and other_issue == "软件已停用")
    assert(execute(beta.id, "runtime_config").version == b.version)
    write((auth_source:gsub("Alpha 自定义规则", "修复后的规则")))
    local _, next_code, next_issue = apps.public(alpha.id, "login", {}, {})
    assert(next_code == 403 and next_issue == "修复后的规则")
    assert(not execute(alpha.id, "runtime_config").project_error)
    write(auth_source)
    print("Bad disk source remains editable, valid rescan replaced A, B unchanged")
end
local entry = root(alpha) .. "backend/main.lua"
local function refused(op, fields)
    fields.op = op
    local result, code = apps.handle(fields, alpha.id)
    assert(not result and code == 403)
end
refused("read_resource", { path = root(beta) .. "ui/App.json" })
refused("move_source", { path = auth, parent = root(beta), name = "new.lua" })
refused("delete_source", { path = entry })
refused("delete_source", { path = root(alpha) .. "ui/" })
refused("delete_source", { path = root(alpha) .. "ui/App.json" })
refused(
    "move_source",
    { path = root(alpha) .. "ui/App.json", parent = root(alpha), name = "other.json" }
)
refused("save_source", { path = "/templates/backend/main.lua", source = "return {}" })
do
    local template = "/templates/ui/App.json"
    local module = "ui/App.json"
    local path = root(alpha) .. module
    local source = read(alpha, path)
    assert(read(beta, root(beta) .. module) == source)
    local edited, updated = source .. "\n", source .. "\n\n"
    execute(alpha.id, "save_source", { path = path, expected = source, source = edited })
    execute("maintenance", "save_source", { path = template, expected = source, source = updated })
    local fresh = execute(nil, "create", { name = "New template" })
    assert(read(fresh, root(fresh) .. module) == updated)
    assert(read(alpha, path) == edited)
    assert(execute(beta.id, "runtime_config").version == b.version)
    execute("maintenance", "save_source", { path = template, expected = updated, source = source })
    execute(fresh.id, "delete", { id = fresh.id, revision = fresh.revision })
    print("Native UI copied per software, template changes apply only to new software")
end
-- 普通资源只在传输完成后发布，并且不能绕过项目范围、冲突检查和 Lua 试装。
do
    local digest = require("digest")
    local path = root(alpha) .. "resources/image.bin"
    local block = string.rep("a\0", 128 * 1024)
    local function send(bytes, offset, transfer)
        return execute(alpha.id, "import_resource", {
            path = path,
            size = #block + 1,
            offset = offset,
            transfer = transfer,
            source = digest.base64_encode(bytes, { nowrap = true }),
        })
    end
    local before = execute(alpha.id, "runtime_config")
    local start = send(block, 0)
    assert(start.offset == #block and start.transfer)
    assert(execute(alpha.id, "runtime_config").version == before.version)
    assert(send("b", #block, start.transfer).path == path)
    local downloaded = execute(alpha.id, "read_resource", { path = path, binary = true })
    assert(downloaded.path == path and digest.base64_decode(downloaded.source) == block .. "b")
    refused(
        "import_resource",
        { path = root(beta) .. "resources/image.bin", source = "", offset = 0, size = 0 }
    )
    local _, conflict = apps.handle(
        { op = "import_resource", path = path, source = "", offset = 0, size = 0 },
        alpha.id
    )
    assert(conflict == 409)
    local snapshot = execute(alpha.id, "runtime_config", { index_only = true })
    local _, invalid = apps.handle({
        op = "import_resource",
        path = auth,
        expected = snapshot.stamps[auth],
        source = digest.base64_encode("return {", { nowrap = true }),
        size = 8,
        offset = 0,
    }, alpha.id)
    assert(invalid == 422 and snapshot.version == execute(alpha.id, "runtime_config").version)
    local bytes = digest.base64_encode("\0", { nowrap = true })
    local payload = {
        op = "import_resource",
        offset = 0,
        size = 1,
        source = bytes,
        path = root(alpha) .. "ui/Test.json",
    }
    local _, bad = apps.handle(payload, alpha.id)
    assert(bad == 400)
    payload.path = root(alpha) .. "resources/Test.json"
    assert(apps.handle(payload, alpha.id))
    local files = execute(alpha.id, "runtime_config", { index_only = true })
    assert(files.stamps[payload.path] and not files.contents)
    print(
        "Atomic import, binary download, software scope, conflicts, native modules and Lua validation verified"
    )
end
local new = execute(
    alpha.id,
    "create_source",
    { parent = root(alpha) .. "resources/", name = "notes.txt", folder = false }
)
execute(alpha.id, "save_source", { path = new.path, source = "Alpha", expected = "" })
local edited = execute(alpha.id, "save_source", {
    path = entry,
    expected = execute(alpha.id, "read_resource", { path = entry }).text,
    source = [[return { run = function(ctx) return ctx.read_resource('resources/notes.txt') end }]],
})
assert(execute(alpha.id, "run", { id = alpha.id, input = "" }).output == "Alpha")
assert(
    execute(alpha.id, "read_resource", { path = entry }).text
        == [[return { run = function(ctx) return ctx.read_resource('resources/notes.txt') end }]]
)
-- 服务启动时依赖 load_projects 从磁盘重建索引：改写磁盘文件后 run 必须读到新内容。
local note_file = root(alpha) .. "resources/notes.txt"
local handle = assert(require("fio").open(note_file:sub(2), { "O_WRONLY", "O_TRUNC" }))
assert(handle:write("Rebuilt") and handle:close())
apps.load_projects()
assert(execute(alpha.id, "run", { id = alpha.id, input = "" }).output == "Rebuilt")
execute(alpha.id, "delete", { id = alpha.id, revision = edited.app.revision })
execute(beta.id, "delete", { id = beta.id, revision = beta.revision })
-- 外部写入的不可见名称不发布、不可读写，也不会影响同一项目的其他资源。
do
    local app = execute(nil, "create", { name = "Unsafe names" })
    local base = root(app) .. "resources/"
    local names = {
        "notes:1.txt",
        "trail ",
        "trail.",
        "line\194\133.txt",
        "\194\160",
        "id_hidden",
        "secret.pem",
        "tab\tname.txt",
    }
    for _, name in ipairs(names) do
        local file = assert(io.open(base:sub(2) .. name, "wb"))
        assert(file:write("x") and file:close())
    end
    local good = assert(io.open(base:sub(2) .. "good.txt", "wb"))
    assert(good:write("x") and good:close())
    require("core.workspace").load(app.id)
    local snapshot = execute(app.id, "runtime_config", { index_only = true })
    assert(snapshot.stamps[base .. "good.txt"], "可见文件应保留")
    for _, name in ipairs(names) do
        assert(not snapshot.stamps[base .. name], "不应发布不可见名称 " .. name)
        local _, code = apps.handle({ op = "read_resource", path = base .. name }, app.id)
        assert(code == 404, name .. " " .. tostring(code))
        local created, create_status = apps.handle({
            op = "create_source",
            parent = base,
            name = name,
            folder = false,
        }, app.id)
        assert(not created and create_status == 400, name .. " " .. tostring(create_status))
    end
    assert(execute(app.id, "read_resource", { path = base .. "good.txt" }).text == "x")
    execute(app.id, "delete", { id = app.id, revision = app.revision })
end
-- 命令的客户端分批声明：合法 batch 通过，非法结构在保存页面时被拒绝。
do
    local json = require("json")
    local app = execute(nil, "create", { name = "Batch page" })
    local form = {
        fields = {
            { name = "file", label = "文件", type = "file" },
            { name = "text", label = "文本", type = "textarea" },
        },
    }
    local button = {
        label = "导入卡密",
        form = form,
        preflight = { op = "invoke", action = "import_text_preview", input = {} },
        request = { op = "invoke", action = "import_text", input = {} },
        batch = {
            fields = { "file", "text" },
            max_items = 1000,
            max_bytes = 24576,
            max_total = 2097152,
            sum = { "count", "skipped" },
            join = { "plan" },
        },
    }
    local batch_entry = root(app) .. "ui/App.json"
    local original = execute(app.id, "read_resource", { path = batch_entry }).text
    local manifest = json.decode(original)
    manifest.pages[#manifest.pages + 1] = {
        id = "batch-page",
        group = "测试",
        label = "分批",
        blocks = {
            {
                kind = "button",
                label = button.label,
                form = button.form,
                preflight = button.preflight,
                request = button.request,
                batch = button.batch,
            },
        },
    }
    local page = json.encode(manifest)
    execute(app.id, "save_source", { path = batch_entry, expected = original, source = page })
    local function reject(edit, fragment)
        local copy = json.decode(page)
        edit(copy.pages[#copy.pages].blocks[1])
        local result, code, message = apps.handle({
            op = "save_source",
            path = batch_entry,
            expected = page,
            source = json.encode(copy),
        }, app.id)
        assert(not result and code == 422, tostring(code) .. " " .. tostring(message))
        assert(tostring(message):find(fragment, 1, true), tostring(message))
        assert(execute(app.id, "read_resource", { path = batch_entry }).text == page)
    end
    reject(function(target)
        target.batch = "x"
    end, "批处理格式无效")
    reject(function(target)
        target.batch.extra = true
    end, "批处理包含未知字段")
    reject(function(target)
        target.batch.fields = {}
    end, "批处理字段无效")
    reject(function(target)
        target.batch.fields = { "missing" }
    end, "批处理字段无效")
    reject(function(target)
        target.batch.fields = { "file", "file" }
    end, "批处理字段无效")
    reject(function(target)
        target.batch.fields = { 1 }
    end, "批处理字段无效")
    reject(function(target)
        target.batch.max_items = 0
    end, "批处理大小无效")
    reject(function(target)
        target.batch.max_items = nil
    end, "批处理大小无效")
    reject(function(target)
        target.batch.max_bytes = 1.5
    end, "批处理大小无效")
    reject(function(target)
        target.batch.max_total = 0
    end, "批处理总量无效")
    reject(function(target)
        target.batch.sum = {}
    end, "批处理字段无效")
    reject(function(target)
        target.batch.sum = { "count", 1 }
    end, "批处理字段无效")
    reject(function(target)
        target.batch.join = { "" }
    end, "批处理字段无效")
    reject(function(target)
        target.preflight = nil
    end, "批处理需要表单和预检请求")
    reject(function(target)
        target.form = nil
        target.preflight = nil
    end, "批处理需要表单和预检请求")
    reject(function(target)
        target.chunk = 20
    end, "批处理不能与分批提交同时使用")
    execute(app.id, "delete", { id = app.id, revision = app.revision })
end
-- 保存的临时文件使用隐藏前缀且与目标同目录；崩溃遗留的临时文件不进入资源树。
do
    local app = execute(nil, "create", { name = "Temp files" })
    local base = root(app) .. "resources/"
    execute(app.id, "create_source", { parent = base, name = "notes.txt", folder = false })
    local path = base .. "notes.txt"
    local rename = rawget(os, "rename")
    local captured
    rawset(os, "rename", function(from, to)
        captured = { from = from, to = to }
        return rename(from, to)
    end)
    local ok, result =
        pcall(execute, app.id, "save_source", { path = path, expected = "", source = "first" })
    rawset(os, "rename", rename)
    assert(ok, tostring(result))
    assert(captured and captured.to == path:sub(2), "rename 应直接替换目标文件")
    local from_dir, from_name = captured.from:match("^(.*)/([^/]+)$")
    local to_dir = captured.to:match("^(.*)/([^/]+)$")
    assert(from_dir == to_dir and from_name:sub(1, 1) == ".", "临时文件应隐藏且同目录")
    assert(execute(app.id, "read_resource", { path = path }).text == "first")
    local name = ".notes.txt.00000000-0000-0000-0000-000000000000.tmp"
    local temp_handle = assert(io.open(base:sub(2) .. name, "wb"))
    assert(temp_handle:write("partial") and temp_handle:close())
    local temp_path = base .. name
    local _, entries, stamps = require("core.tree").scan("resources/" .. app.id)
    assert(not stamps[temp_path], "遗留临时文件不应进入索引")
    for _, listed in ipairs(entries) do
        assert(listed ~= temp_path, listed)
    end
    local _, missing = apps.handle({ op = "read_resource", path = temp_path }, app.id)
    assert(missing == 404, tostring(missing))
    execute(app.id, "delete", { id = app.id, revision = app.revision })
end
-- 列/字段的 JSON 指针：与桌面端一致，除根指针 "/" 外不接受尾斜杠。
do
    local json = require("json")
    local app = execute(nil, "create", { name = "Pointer page" })
    local pointer_entry = root(app) .. "ui/App.json"
    local original = execute(app.id, "read_resource", { path = pointer_entry }).text
    local manifest = json.decode(original)
    manifest.pages[#manifest.pages + 1] = {
        id = "pointer-page",
        group = "测试",
        label = "指针",
        blocks = {
            {
                kind = "table",
                id = "rows",
                data = { op = "list" },
                columns = { { label = "名称", path = "/name" } },
            },
        },
    }
    local valid = json.encode(manifest)
    execute(app.id, "save_source", { path = pointer_entry, expected = original, source = valid })
    local function variant(path_value)
        local copy = json.decode(valid)
        copy.pages[#copy.pages].blocks[1].columns[1].path = path_value
        return json.encode(copy)
    end
    for _, bad in ipairs({ "/name/", "//name", "/a//b" }) do
        local result, code, message = apps.handle({
            op = "save_source",
            path = pointer_entry,
            expected = valid,
            source = variant(bad),
        }, app.id)
        assert(not result and code == 422, bad .. " " .. tostring(code) .. " " .. tostring(message))
        assert(tostring(message):find("路径无效", 1, true), tostring(message))
        assert(execute(app.id, "read_resource", { path = pointer_entry }).text == valid)
    end
    -- 根指针 "/" 合法；空路径列（行本身）也合法。
    local root_source = variant("/")
    execute(app.id, "save_source", { path = pointer_entry, expected = valid, source = root_source })
    assert(execute(app.id, "read_resource", { path = pointer_entry }).text == root_source)
    local empty_source = variant("")
    execute(
        app.id,
        "save_source",
        { path = pointer_entry, expected = root_source, source = empty_source }
    )
    execute(app.id, "delete", { id = app.id, revision = app.revision })
end
-- 外部不可见项不妨碍目录删除/移动；页面引用暂时缺失时仍可新建普通文件与新页面。
do
    local fio = require("fio")
    local app = execute(nil, "create", { name = "Hidden entries" })
    local base = root(app)
    local folder =
        execute(app.id, "create_source", { parent = base, name = "custom", folder = true })
    local hidden = assert(io.open(base:sub(2) .. "custom/.DS_Store", "wb"))
    assert(hidden:write("x") and hidden:close())
    execute(app.id, "delete_source", { path = folder.path })
    assert(not fio.lstat(base:sub(2) .. "custom"), "删除目录应连同不可见项一并清理")
    local other =
        execute(app.id, "create_source", { parent = base, name = "custom2", folder = true })
    local hidden2 = assert(io.open(base:sub(2) .. "custom2/.hidden", "wb"))
    assert(hidden2:write("x") and hidden2:close())
    execute(app.id, "move_source", { path = other.path, parent = base, name = "custom3" })
    assert(
        fio.lstat(base:sub(2) .. "custom3/.hidden"),
        "移动目录应连同不可见项一并移动"
    )
    -- 删掉被引用的页面文件，制造“找不到桌面页面”的坏项目状态。
    local overview = base:sub(2) .. "ui/Overview.json"
    assert(os.remove(overview))
    require("core.workspace").load(app.id)
    execute(
        app.id,
        "create_source",
        { parent = base .. "ui/", name = "Draft.json", folder = false }
    )
    execute(app.id, "create_source", { parent = base .. "ui/", name = "Notes.txt", folder = false })
    print("Hidden directory entries and creation during broken page references OK")
    execute(app.id, "delete", { id = app.id, revision = app.revision })
end
-- 管理端收到的错误与 page_error 不带内部源码绝对路径/行号。
do
    local app = execute(nil, "create", { name = "Sanitized errors" })
    local bad_entry = root(app) .. "ui/App.json"
    local original = execute(app.id, "read_resource", { path = bad_entry }).text
    local broken = original:gsub('"Overview.json"', '"Missing.json"')
    assert(broken ~= original)
    local result, code, why = apps.handle({
        op = "save_source",
        path = bad_entry,
        expected = original,
        source = broken,
    }, app.id)
    assert(not result and code == 422, tostring(code) .. " " .. tostring(why))
    assert(
        not tostring(why):find("/work/", 1, true)
            and not tostring(why):find("workbench.lua", 1, true),
        tostring(why)
    )
    local page_handle = assert(io.open("resources/" .. app.id .. "/ui/App.json", "wb"))
    assert(page_handle:write(broken) and page_handle:close())
    require("core.workspace").load(app.id)
    local snap = execute(app.id, "runtime_config", {})
    assert(
        snap.page_error
            and not snap.page_error:find("/work/", 1, true)
            and not snap.page_error:find("workbench.lua", 1, true),
        tostring(snap.page_error)
    )
    apps.handle({ op = "delete", id = app.id, revision = app.revision }, app.id)
    print("Management-visible errors contain no internal source paths")
end
-- explorer（资源管理器）只能是页面唯一的顶层组件，与桌面端页面校验一致。
do
    local json = require("json")
    local app = execute(nil, "create", { name = "Explorer page" })
    local page_entry = root(app) .. "ui/App.json"
    local original = execute(app.id, "read_resource", { path = page_entry }).text
    local manifest = json.decode(original)
    manifest.pages[#manifest.pages + 1] = {
        id = "explorer-page",
        group = "测试",
        label = "资源",
        blocks = { { kind = "explorer" } },
    }
    local valid = json.encode(manifest)
    execute(app.id, "save_source", { path = page_entry, expected = original, source = valid })
    local function reject(blocks, fragment)
        local copy = json.decode(valid)
        copy.pages[#copy.pages].blocks = blocks
        local result, code, message = apps.handle({
            op = "save_source",
            path = page_entry,
            expected = valid,
            source = json.encode(copy),
        }, app.id)
        assert(not result and code == 422, tostring(code) .. " " .. tostring(message))
        assert(tostring(message):find(fragment, 1, true), tostring(message))
        assert(execute(app.id, "read_resource", { path = page_entry }).text == valid)
    end
    reject({
        { kind = "explorer" },
        { kind = "text", text = "并列组件" },
    }, "唯一的顶层组件")
    reject({
        {
            kind = "section",
            title = "嵌套",
            blocks = { { kind = "explorer" } },
        },
    }, "不能嵌套")
    reject({
        { kind = "explorer" },
        { kind = "explorer" },
    }, "唯一的顶层组件")
    execute(app.id, "delete", { id = app.id, revision = app.revision })
    print("Explorer must be the only top-level page block")
end
-- 绑定表达式与页面名称/分组长度：与桌面端 catalog 规则一致。
do
    local json = require("json")
    local app = execute(nil, "create", { name = "Binding page" })
    local binding_entry = root(app) .. "ui/App.json"
    local original = execute(app.id, "read_resource", { path = binding_entry }).text
    local manifest = json.decode(original)
    local page = {
        id = "binding-page",
        group = "测试",
        label = "绑定",
        blocks = {
            {
                kind = "button",
                label = "执行",
                request = {
                    op = "invoke",
                    action = "run",
                    input = {
                        a = "$row.id",
                        b = "$result.count",
                        c = "$context.app.name",
                        d = "$filter.status",
                        e = "$form.note",
                        f = "$selected",
                        g = "$cursor",
                        h = "$local.0.1",
                        i = "plain",
                    },
                },
            },
        },
    }
    manifest.pages[#manifest.pages + 1] = page
    local valid = json.encode(manifest)
    execute(app.id, "save_source", { path = binding_entry, expected = original, source = valid })
    local function reject(edit, fragment)
        local copy = json.decode(valid)
        edit(copy.pages[#copy.pages])
        local result, code, message = apps.handle({
            op = "save_source",
            path = binding_entry,
            expected = valid,
            source = json.encode(copy),
        }, app.id)
        assert(not result and code == 422, tostring(code) .. " " .. tostring(message))
        assert(tostring(message):find(fragment, 1, true), tostring(message))
        assert(execute(app.id, "read_resource", { path = binding_entry }).text == valid)
    end
    for _, binding in ipairs({
        "$unknown.x",
        "$form",
        "$form.x.y",
        "$filter",
        "$selected.x",
        "$cursor.0",
        "$row..id",
        "$row.",
        "$row",
        "$local",
        "$local.x",
        "$local.0.",
    }) do
        if binding ~= "$row" then
            reject(function(target)
                target.blocks[1].request.input.a = binding
            end, "绑定表达式无效")
        end
    end
    reject(function(target)
        target.label = string.rep("长", 121)
    end, "页面名称过长")
    reject(function(target)
        target.group = string.rep("长", 121)
    end, "页面分组过长")
    execute(app.id, "delete", { id = app.id, revision = app.revision })
    print("Binding grammar and page label/group limits match the desktop")
end
-- 文件导入分块协议：大小上限、分块上限、代码文本约束、传输令牌与原文冲突。
do
    local digest = require("digest")
    local app = execute(nil, "create", { name = "Uploads" })
    local base = root(app) .. "docs/"
    execute(app.id, "create_source", { parent = root(app), name = "docs", folder = true })
    local function chunk(bytes)
        return digest.base64_encode(bytes, { nowrap = true })
    end
    local function upload(fields)
        fields.op = "import_resource"
        return apps.handle(fields, app.id)
    end
    local function rejected(status, fields)
        local result, code = upload(fields)
        assert(not result and code == status, tostring(fields.path) .. " " .. tostring(code))
    end
    -- 上限按原始字节计：8 MiB 整体上限、单块 256 KiB、代码 512 KiB。
    rejected(413, { path = base .. "big.bin", size = 8 * 1024 * 1024 + 1, offset = 0, source = chunk("x") })
    rejected(400, { path = base .. "neg.bin", size = -1, offset = 0, source = chunk("x") })
    rejected(400, { path = base .. "fraction.bin", size = 1.5, offset = 0, source = chunk("x") })
    rejected(400, {
        path = base .. "wide.bin",
        size = 256 * 1024 + 1,
        offset = 0,
        source = chunk(string.rep("x", 256 * 1024 + 1)),
    })
    rejected(400, { path = base .. "over.bin", size = 2, offset = 0, source = chunk("abc") })
    rejected(400, { path = base .. "empty.bin", size = 2, offset = 0, source = "" })
    rejected(400, { path = base .. "loose.bin", size = 1, offset = 0, source = "eA" })
    rejected(400, { path = base .. "a:b.txt", size = 1, offset = 0, source = chunk("x") })
    rejected(400, { path = root(app) .. "missing/a.txt", size = 1, offset = 0, source = chunk("x") })
    rejected(409, { path = base .. "mid.bin", size = 3, offset = 1, source = chunk("x") })
    rejected(400, { path = base .. "bad.lua", size = 1, offset = 0, source = chunk("\255") })
    rejected(400, { path = base .. "nul.lua", size = 1, offset = 0, source = chunk("\0") })
    -- 8 MiB 恰好允许开始传输；随后小文件单块上传会取消这次未完成的传输。
    local started = execute(app.id, "import_resource", {
        path = base .. "exact.bin",
        size = 8 * 1024 * 1024,
        offset = 0,
        source = chunk("x"),
    })
    assert(started.transfer and started.offset == 1)
    local hello = execute(app.id, "import_resource", {
        path = base .. "hello.txt",
        size = 5,
        offset = 0,
        source = chunk("hello"),
    })
    assert(hello.path == base .. "hello.txt")
    assert(read(app, base .. "hello.txt") == "hello")
    -- 分块续传：令牌与偏移必须一致，完成后原子替换并重新索引。
    local part1 = execute(app.id, "import_resource", {
        path = base .. "blob.bin",
        size = 300 * 1024,
        offset = 0,
        source = chunk(string.rep("A", 200 * 1024)),
    })
    assert(part1.transfer and part1.offset == 200 * 1024)
    rejected(409, {
        path = base .. "blob.bin",
        size = 300 * 1024,
        offset = 200 * 1024,
        source = chunk(string.rep("B", 100 * 1024)),
        transfer = "wrong",
    })
    rejected(409, {
        path = base .. "blob.bin",
        size = 300 * 1024,
        offset = 199 * 1024,
        source = chunk(string.rep("B", 100 * 1024)),
        transfer = part1.transfer,
    })
    local done = execute(app.id, "import_resource", {
        path = base .. "blob.bin",
        size = 300 * 1024,
        offset = 200 * 1024,
        source = chunk(string.rep("B", 100 * 1024)),
        transfer = part1.transfer,
    })
    assert(done.path == base .. "blob.bin")
    local binary = execute(app.id, "read_resource", { path = base .. "blob.bin", binary = true })
    assert(digest.base64_decode(binary.source) == string.rep("A", 200 * 1024) .. string.rep("B", 100 * 1024))
    -- 多块代码文件按总大小检查 512 KiB 上限。
    local code_size = 512 * 1024 + 1
    local code1 = execute(app.id, "import_resource", {
        path = base .. "big.lua",
        size = code_size,
        offset = 0,
        source = chunk(string.rep("x", 256 * 1024)),
    })
    local code2 = execute(app.id, "import_resource", {
        path = base .. "big.lua",
        size = code_size,
        offset = 256 * 1024,
        source = chunk(string.rep("x", 256 * 1024)),
        transfer = code1.transfer,
    })
    rejected(413, {
        path = base .. "big.lua",
        size = code_size,
        offset = 512 * 1024,
        source = chunk("x"),
        transfer = code2.transfer,
    })
    -- 覆盖已有文件必须携带当前版本标识。
    local stamps = execute(app.id, "runtime_config", { index_only = true }).stamps
    rejected(409, {
        path = base .. "hello.txt",
        size = 5,
        offset = 0,
        source = chunk("world"),
        expected = "stale",
    })
    local updated = execute(app.id, "import_resource", {
        path = base .. "hello.txt",
        size = 5,
        offset = 0,
        source = chunk("world"),
        expected = stamps[base .. "hello.txt"],
    })
    assert(updated.path == base .. "hello.txt" and read(app, base .. "hello.txt") == "world")
    execute(app.id, "delete", { id = app.id, revision = app.revision })
    print("Chunked upload limits, transfer tokens, code checks and overwrite conflicts verified")
end
print("Invalid modules rejected, project reload, scoped resources and single main.lua verified")
