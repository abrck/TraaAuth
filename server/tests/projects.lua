local apps = require("apps")
local projects = require("core.projects")
local runtime = require("core.runtime")

local alpha = assert(apps.create("Alpha"))
local beta = assert(apps.create("Beta"))
local function root(app)
    return "/resources/" .. app.id .. "/"
end
local function read(app, path)
    local response = assert(projects.read_file(app.id, path))
    assert(response.path == path)
    return response.text
end
local function inspect(app)
    local snap = assert(projects.snapshot(app.id, { index_only = true }))
    for _, file in ipairs({
        "ui/pages/README.md",
        "ui/pages/overview.tsx",
        "ui/pages/licenses.tsx",
        "ui/pages/devices.tsx",
        "ui/pages/settings.tsx",
        "ui/lib/format.ts",
        "ui/components/IssueLicenseDialog.tsx",
        "ui/components/FormFields.tsx",
        "backend/main.lua",
        "backend/auth.lua",
        "backend/calls.lua",
        "config.lua",
    }) do
        assert(snap.stamps[root(app) .. file], file)
    end
    assert(not snap.contents and not snap.config)
    for _, path in ipairs(snap.entries) do
        assert(path:sub(1, #root(app)) == root(app))
    end
    return snap
end
local a = inspect(alpha)
local b = inspect(beta)
do
    local listing = assert(apps.list())
    assert(#listing.apps == 2)
    assert(runtime.defaults())
end
local main = root(alpha) .. "backend/main.lua"
local current = read(alpha, main)
local lsn = box.info.lsn
local same = assert(projects.save_file(alpha.id, main, current, current))
assert(same.app.revision == alpha.revision and box.info.lsn == lsn)
assert(assert(projects.snapshot(alpha.id)).version == a.version)
local _, stale = projects.save_file(alpha.id, main, current, "stale")
assert(stale == 409)
print("Unchanged source retained version, revision and LSN, stale expected rejected")
-- 两个窗口等待 A 的同一次更新。B 独立等待，删除软件时立即结束等待。
do
    local fiber = require("fiber")
    local function subscribe(app, snap)
        local response = fiber.channel(1)
        fiber.create(function()
            local result, code =
                projects.snapshot(app.id, { version = snap.version, watch = true })
            response:put({ result = result, code = code })
        end)
        return response
    end
    local other = assert(apps.create("Watch project"))
    local unmodified = assert(projects.snapshot(other.id))
    local first, second, third =
        subscribe(alpha, a), subscribe(alpha, a), subscribe(other, unmodified)
    fiber.yield()
    assert(first:is_empty() and second:is_empty() and third:is_empty())
    local path = root(alpha) .. "ui/pages/README.md"
    local original = read(alpha, path)
    local source = original .. "\n"
    assert(projects.save_file(alpha.id, path, source, original))
    for _, response in ipairs({ first, second }) do
        local update = assert(response:get(1)).result
        assert(update.version ~= a.version and update.stamps[path] and not update.contents)
    end
    assert(third:is_empty())
    assert(apps.delete(other.id, other.revision))
    assert(assert(third:get(1)).code == 404)
    assert(projects.snapshot(alpha.id))
    print(
        "Both A listeners received project update. Other project stayed asleep until deletion."
    )
end
do
    local function modify(path, transform)
        path = root(alpha) .. path
        local old = read(alpha, path)
        local text = transform(old)
        assert(text ~= old)
        assert(projects.save_file(alpha.id, path, text, old))
    end
    modify("ui/pages/README.md", function(s)
        return s .. "\nAlpha 独立说明\n"
    end)
    modify("backend/auth.lua", function(s)
        return (s:gsub("请输入卡密", "Alpha 自定义规则"))
    end)
    local _, as, ae = apps.public(alpha.id, "login", {}, {})
    local _, bs, be = apps.public(beta.id, "login", {}, {})
    assert(as == 403 and bs == 403 and ae == "Alpha 自定义规则" and be == "请输入卡密")
    assert(read(alpha, root(alpha) .. "ui/pages/README.md"):find("Alpha 独立说明"))
    local beta_state = assert(projects.snapshot(beta.id, { version = b.version }))
    assert(not beta_state.entries and beta_state.version == b.version)
    print("Alpha new UI and rule active, Beta version and rule unchanged")
    local ok, status = projects.read_file(alpha.id, "/templates/ui/pages/README.md")
    assert(not ok and status == 403)
    print("Template inaccessible in software window")
    modify("config.lua", function(s)
        return (s:gsub("session_timeout = 30", "session_timeout = 120"))
    end)
    local function choose_interval(app)
        return apps.update(app.id, {
            name = app.name,
            revision = app.revision,
            settings = { description = "", verify_interval = 45 },
        })
    end
    assert(runtime.defaults(alpha.id).session_timeout == 120)
    alpha = assert(choose_interval(alpha))
    local unchanged, code = choose_interval(beta)
    assert(not unchanged and code == 400)
    local function issue(app)
        return apps.invoke(app.id, "issue", { card_type_id = "permanent" }, { revision = app.revision })
    end
    local card = assert(issue(alpha))
    local login =
        assert(apps.public(alpha.id, "login", { key = card.key, device = "projects-test" }, {}))
    assert(login.valid_for == 120 and alpha.settings.verify_interval == 45)
    modify("config.lua", function(s)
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
    local config_path = root(alpha) .. "config.lua"
    local saved = read(alpha, config_path)
    local rejected, bad = projects.save_file(alpha.id, config_path, "return {}", saved)
    assert(not rejected and bad == 422)
    assert(read(alpha, config_path) == saved)
    beta = assert(apps.update(beta.id, { revision = beta.revision, enabled = false }))
    local disabled, conflict = issue(beta)
    assert(not disabled and conflict == 409)
    print("Independent defaults, live project policy, invalid save and disabled issuance verified")
end
-- 模块从项目根目录按全名解析。同名文件不能遮蔽业务模块，缺少依赖时拒绝整次改动。
do
    local base = root(alpha)
    local function invalid_change(fn, expected)
        local version = assert(projects.snapshot(alpha.id)).version
        local result, code, reason = fn()
        assert(not result and code == expected, tostring(code) .. " " .. tostring(reason))
        assert(assert(projects.snapshot(alpha.id)).version == version)
    end
    invalid_change(function()
        return projects.delete_entry(alpha.id, base .. "config.lua")
    end, 403)
    local function create(parent, name, folder)
        return assert(projects.create_entry(alpha.id, parent, name, folder)).path
    end
    local shadow = create(base, "auth.lua", false)
    assert(projects.save_file(alpha.id, shadow, "return false", ""))
    local _, status, message = apps.public(alpha.id, "login", {}, {})
    assert(status == 403 and message == "Alpha 自定义规则")
    invalid_change(function()
        return projects.move_entry(alpha.id, base .. "backend/auth.lua", base, "other.lua")
    end, 422)
    local moved = assert(projects.move_entry(alpha.id, shadow, base, "main.lua"))
    assert(projects.delete_entry(alpha.id, moved.path))
    local folder = create(base, "custom", true)
    local module = create(folder, "value.lua", false)
    assert(projects.save_file(alpha.id, module, "return 'custom'", ""))
    local entry = base .. "backend/main.lua"
    local original = read(alpha, entry)
    for _, invalid in ipairs({
        "return { public = { login = function() return {} end } }",
        "return function() return 'old' end",
        (original:gsub("backend%.auth", "auth")),
    }) do
        invalid_change(function()
            return projects.save_file(alpha.id, entry, invalid, original)
        end, 422)
    end
    local custom = "assert(require('custom.value') == 'custom')\n" .. original
    alpha = assert(projects.save_file(alpha.id, entry, custom, original)).app
    invalid_change(function()
        return projects.move_entry(alpha.id, folder, base, "relocated")
    end, 422)
    invalid_change(function()
        return projects.delete_entry(alpha.id, folder)
    end, 422)
    alpha = assert(projects.save_file(alpha.id, entry, original, custom)).app
    moved = assert(projects.move_entry(alpha.id, folder, base, "relocated"))
    assert(projects.delete_entry(alpha.id, moved.path))
    assert(assert(projects.snapshot(beta.id)).version == b.version)
    print(
        "Protected entry 403, invalid dependencies and old entry 422, exact module paths and isolation OK"
    )
end
local auth = root(alpha) .. "backend/auth.lua"
local auth_source = read(alpha, auth)
for _, invalid in ipairs({ "return {", 'error("module error")', "return false" }) do
    local result, status = projects.save_file(alpha.id, auth, invalid, auth_source)
    assert(not result and status == 422)
    assert(read(alpha, auth) == auth_source)
end
local _, status, reason = apps.public(alpha.id, "login", {}, {})
assert(status == 403 and reason == "Alpha 自定义规则")
-- 磁盘上的错误版本必须可修复，同时不能取代当前运行实例。
do
    local function write(source)
        local file = assert(io.open(auth:sub(2), "wb"))
        assert(file:write(source) and file:close())
        projects.load(alpha.id)
    end
    write("return {")
    local _, code, issue = apps.public(alpha.id, "login", {}, {})
    print("After bad rescan", code, issue)
    assert(code == 403 and issue == "Alpha 自定义规则")
    assert(assert(projects.snapshot(alpha.id)).project_error)
    assert(read(alpha, auth) == "return {")
    local _, other_code, other_issue = apps.public(beta.id, "login", {}, {})
    assert(other_code == 403 and other_issue == "软件已停用")
    assert(assert(projects.snapshot(beta.id)).version == b.version)
    write((auth_source:gsub("Alpha 自定义规则", "修复后的规则")))
    local _, next_code, next_issue = apps.public(alpha.id, "login", {}, {})
    assert(next_code == 403 and next_issue == "修复后的规则")
    assert(not assert(projects.snapshot(alpha.id)).project_error)
    write(auth_source)
    print("Bad disk source remains editable, valid rescan replaced A, B unchanged")
end
local entry = root(alpha) .. "backend/main.lua"
local function refused(fn)
    local result, code = fn()
    assert(not result and code == 403)
end
refused(function()
    return projects.read_file(alpha.id, root(beta) .. "backend/main.lua")
end)
refused(function()
    return projects.move_entry(alpha.id, auth, root(beta), "new.lua")
end)
refused(function()
    return projects.delete_entry(alpha.id, entry)
end)
refused(function()
    return projects.delete_entry(alpha.id, root(alpha) .. "ui/")
end)
refused(function()
    return projects.save_file(alpha.id, "/templates/backend/main.lua", "return {}", "")
end)
do
    local template = "templates/ui/pages/overview.tsx"
    local module = "ui/pages/overview.tsx"
    local path = root(alpha) .. module
    local source = read(alpha, path)
    assert(read(beta, root(beta) .. module) == source)
    local edited, updated = source .. "\n", source .. "\n\n"
    assert(projects.save_file(alpha.id, path, edited, source))
    local template_file = assert(io.open(template, "wb"))
    assert(template_file:write(updated) and template_file:close())
    local fresh = assert(apps.create("New template"))
    assert(read(fresh, root(fresh) .. module) == updated)
    assert(read(alpha, path) == edited)
    assert(assert(projects.snapshot(beta.id)).version == b.version)
    template_file = assert(io.open(template, "wb"))
    assert(template_file:write(source) and template_file:close())
    assert(apps.delete(fresh.id, fresh.revision))
    print("Custom page template copied per software, template changes apply only to new software")
end
-- 普通资源只在传输完成后发布，并且不能绕过项目范围、冲突检查和 Lua 试装。
do
    local digest = require("digest")
    local path = root(alpha) .. "resources/image.bin"
    local block = string.rep("a\0", 128 * 1024)
    local function send(bytes, offset, transfer)
        return assert(projects.upload_chunk(alpha.id, {
            path = path,
            size = #block + 1,
            offset = offset,
            transfer = transfer,
            source = digest.base64_encode(bytes, { nowrap = true }),
        }))
    end
    local before = assert(projects.snapshot(alpha.id))
    local start = send(block, 0)
    assert(start.offset == #block and start.transfer)
    assert(assert(projects.snapshot(alpha.id)).version == before.version)
    assert(send("b", #block, start.transfer).path == path)
    local downloaded = assert(projects.read_file(alpha.id, path, true))
    assert(downloaded.path == path and digest.base64_decode(downloaded.source) == block .. "b")
    refused(function()
        return projects.upload_chunk(alpha.id, {
            path = root(beta) .. "resources/image.bin",
            source = "",
            offset = 0,
            size = 0,
        })
    end)
    local _, conflict =
        projects.upload_chunk(alpha.id, { path = path, source = "", offset = 0, size = 0 })
    assert(conflict == 409)
    local snapshot = assert(projects.snapshot(alpha.id, { index_only = true }))
    local _, invalid = projects.upload_chunk(alpha.id, {
        path = auth,
        expected = snapshot.stamps[auth],
        source = digest.base64_encode("return {", { nowrap = true }),
        size = 8,
        offset = 0,
    })
    assert(invalid == 422 and snapshot.version == assert(projects.snapshot(alpha.id)).version)
    local bytes = digest.base64_encode("\0", { nowrap = true })
    local payload = {
        offset = 0,
        size = 1,
        source = bytes,
        path = root(alpha) .. "ui/pages/Bad.tsx",
    }
    local _, bad = projects.upload_chunk(alpha.id, payload)
    assert(bad == 400)
    payload.path = root(alpha) .. "resources/Test.bin"
    assert(projects.upload_chunk(alpha.id, payload))
    local files = assert(projects.snapshot(alpha.id, { index_only = true }))
    assert(files.stamps[payload.path] and not files.contents)
    print(
        "Atomic import, binary download, software scope, conflicts, native modules and Lua validation verified"
    )
end
local new = assert(projects.create_entry(alpha.id, root(alpha) .. "resources/", "notes.txt", false))
assert(projects.save_file(alpha.id, new.path, "Alpha", ""))
local note_source =
    [[return { manage = { read_note = function(ctx) return { text = ctx.read_resource('resources/notes.txt') } end } }]]
local edited = assert(projects.save_file(alpha.id, entry, note_source, read(alpha, entry)))
assert(
    assert(apps.invoke(alpha.id, "read_note", {}, { revision = edited.app.revision })).text
        == "Alpha"
)
assert(read(alpha, entry) == note_source)
-- 服务启动时依赖 load_projects 从磁盘重建索引：改写磁盘文件后 invoke 必须读到新内容。
local note_file = root(alpha) .. "resources/notes.txt"
local handle = assert(require("fio").open(note_file:sub(2), { "O_WRONLY", "O_TRUNC" }))
assert(handle:write("Rebuilt") and handle:close())
apps.load_projects()
assert(
    assert(apps.invoke(alpha.id, "read_note", {}, { revision = edited.app.revision })).text
        == "Rebuilt"
)
assert(apps.delete(alpha.id, edited.app.revision))
assert(apps.delete(beta.id, beta.revision))
-- 外部写入的不可见名称不发布、不可读写，也不会影响同一项目的其他资源。
do
    local app = assert(apps.create("Unsafe names"))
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
    projects.load(app.id)
    local snapshot = assert(projects.snapshot(app.id, { index_only = true }))
    assert(snapshot.stamps[base .. "good.txt"], "可见文件应保留")
    for _, name in ipairs(names) do
        assert(not snapshot.stamps[base .. name], "不应发布不可见名称 " .. name)
        local _, code = projects.read_file(app.id, base .. name)
        assert(code == 404, name .. " " .. tostring(code))
        local created, create_status = projects.create_entry(app.id, base, name, false)
        assert(not created and create_status == 400, name .. " " .. tostring(create_status))
    end
    assert(read(app, base .. "good.txt") == "x")
    assert(apps.delete(app.id, app.revision))
end
-- 文件导入分块协议：大小上限、分块上限、代码文本约束、传输令牌与原文冲突。
do
    local digest = require("digest")
    local app = assert(apps.create("Uploads"))
    local base = root(app) .. "docs/"
    assert(projects.create_entry(app.id, root(app), "docs", true))
    local function chunk(bytes)
        return digest.base64_encode(bytes, { nowrap = true })
    end
    local function upload(fields)
        return projects.upload_chunk(app.id, fields)
    end
    local function rejected(expected, fields)
        local result, code = upload(fields)
        assert(not result and code == expected, tostring(fields.path) .. " " .. tostring(code))
    end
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
    local started = assert(upload({
        path = base .. "exact.bin",
        size = 8 * 1024 * 1024,
        offset = 0,
        source = chunk("x"),
    }))
    assert(started.transfer and started.offset == 1)
    local hello = assert(upload({
        path = base .. "hello.txt",
        size = 5,
        offset = 0,
        source = chunk("hello"),
    }))
    assert(hello.path == base .. "hello.txt")
    assert(read(app, base .. "hello.txt") == "hello")
    local part1 = assert(upload({
        path = base .. "blob.bin",
        size = 300 * 1024,
        offset = 0,
        source = chunk(string.rep("A", 200 * 1024)),
    }))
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
    local done = assert(upload({
        path = base .. "blob.bin",
        size = 300 * 1024,
        offset = 200 * 1024,
        source = chunk(string.rep("B", 100 * 1024)),
        transfer = part1.transfer,
    }))
    assert(done.path == base .. "blob.bin")
    local binary = assert(projects.read_file(app.id, base .. "blob.bin", true))
    assert(digest.base64_decode(binary.source) == string.rep("A", 200 * 1024) .. string.rep("B", 100 * 1024))
    local code_size = 512 * 1024 + 1
    local code1 = assert(upload({
        path = base .. "big.lua",
        size = code_size,
        offset = 0,
        source = chunk(string.rep("x", 256 * 1024)),
    }))
    local code2 = assert(upload({
        path = base .. "big.lua",
        size = code_size,
        offset = 256 * 1024,
        source = chunk(string.rep("x", 256 * 1024)),
        transfer = code1.transfer,
    }))
    rejected(413, {
        path = base .. "big.lua",
        size = code_size,
        offset = 512 * 1024,
        source = chunk("x"),
        transfer = code2.transfer,
    })
    local stamps = assert(projects.snapshot(app.id, { index_only = true })).stamps
    rejected(409, {
        path = base .. "hello.txt",
        size = 5,
        offset = 0,
        source = chunk("world"),
        expected = "stale",
    })
    local updated = assert(upload({
        path = base .. "hello.txt",
        size = 5,
        offset = 0,
        source = chunk("world"),
        expected = stamps[base .. "hello.txt"],
    }))
    assert(updated.path == base .. "hello.txt" and read(app, base .. "hello.txt") == "world")
    assert(apps.delete(app.id, app.revision))
    print("Chunked upload limits, transfer tokens, code checks and overwrite conflicts verified")
end
print("Invalid modules rejected, project reload, scoped resources and single main.lua verified")
