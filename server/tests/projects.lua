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
        "ui/pages/README.md",
        "ui/pages/overview.tsx",
        "ui/pages/licenses.tsx",
        "ui/pages/sessions.tsx",
        "ui/pages/devices.tsx",
        "ui/pages/audit.tsx",
        "ui/pages/settings.tsx",
        "ui/lib/format.ts",
        "ui/components/LicenseDialogs.tsx",
        "backend/main.lua",
        "backend/auth.lua",
        "backend/calls.lua",
        "config/settings.lua",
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
    local result, code = apps.handle({ op = "runtime_config" })
    assert(not result and code == 403)
    local listing = execute(alpha.id, "list")
    assert(#listing.apps == 1 and listing.apps[1].id == alpha.id and listing.software == alpha.id)
    assert(runtime.defaults())
end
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
    local path = root(alpha) .. "ui/pages/README.md"
    local original = read(alpha, path)
    local source = original .. "\n"
    execute(alpha.id, "save_source", { path = path, expected = original, source = source })
    for _, response in ipairs({ first, second }) do
        local update = assert(response:get(1)).result
        assert(update.version ~= a.version and update.stamps[path] and not update.contents)
    end
    assert(third:is_empty())
    execute(other.id, "delete", { id = other.id, revision = other.revision })
    assert(assert(third:get(1)).code == 404)
    a = execute(alpha.id, "runtime_config")
    print(
        "Both A listeners received project update. Other project stayed asleep until deletion."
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
    local beta_state = execute(beta.id, "runtime_config", { version = b.version })
    assert(not beta_state.entries and beta_state.version == b.version)
    print("Alpha new UI and rule active, Beta version and rule unchanged")
    local ok, status =
        apps.handle({ op = "read_resource", path = "/templates/ui/pages/README.md" }, alpha.id)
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
refused("read_resource", { path = root(beta) .. "backend/main.lua" })
refused("move_source", { path = auth, parent = root(beta), name = "new.lua" })
refused("delete_source", { path = entry })
refused("delete_source", { path = root(alpha) .. "ui/" })
refused("save_source", { path = "/templates/backend/main.lua", source = "return {}" })
do
    local template = "templates/ui/pages/overview.tsx"
    local module = "ui/pages/overview.tsx"
    local path = root(alpha) .. module
    local source = read(alpha, path)
    assert(read(beta, root(beta) .. module) == source)
    local edited, updated = source .. "\n", source .. "\n\n"
    execute(alpha.id, "save_source", { path = path, expected = source, source = edited })
    local template_file = assert(io.open(template, "wb"))
    assert(template_file:write(updated) and template_file:close())
    local fresh = execute(nil, "create", { name = "New template" })
    assert(read(fresh, root(fresh) .. module) == updated)
    assert(read(alpha, path) == edited)
    assert(execute(beta.id, "runtime_config").version == b.version)
    template_file = assert(io.open(template, "wb"))
    assert(template_file:write(source) and template_file:close())
    execute(fresh.id, "delete", { id = fresh.id, revision = fresh.revision })
    print("Custom page template copied per software, template changes apply only to new software")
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
        path = root(alpha) .. "ui/pages/Bad.tsx",
    }
    local _, bad = apps.handle(payload, alpha.id)
    assert(bad == 400)
    payload.path = root(alpha) .. "resources/Test.bin"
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
