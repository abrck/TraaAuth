local fio = require("fio")
assert(
    os.getenv("TRAAUTH_PROJECT") == "project"
        and not fio.stat("project")
        and not fio.stat("data")
        and not fio.stat("resources"),
    "请使用空白测试目录并设置 TRAAUTH_PROJECT=project"
)
assert(fio.mktree("project/server/src/core"))
assert(fio.mktree("project/client/src/main"))
local host = assert(io.open("project/client/src/main/index.ts", "wb"))
assert(host:write("export const ok = true\n") and host:close())
for _, file in ipairs({ "init.lua", "apps.lua", "core/store.lua" }) do
    assert(fio.copyfile(file, "project/server/src/" .. file))
end
assert(fio.copyfile("apps.lua", "project/server/src/core/extra.lua"))
assert(fio.symlink("../apps.lua", "project/server/src/core/http.lua"))
assert(fio.symlink("../core", "templates/backend/linked"))
assert(fio.mkdir("data"))
box.cfg({ memtx_dir = "data", wal_dir = "data", vinyl_dir = "data" })
require("core.store").initialize()
local workspace = require("core.workspace")
workspace.initialize()
local apps = require("apps")
local runtime = require("core.runtime")

local function maintain(request, expected)
    local result, code, reason = workspace.maintenance(request)
    assert(
        (code or 200) == (expected or 200),
        request.op .. " " .. tostring(code) .. " " .. tostring(reason)
    )
    return result
end

local function read(path)
    return maintain({ op = "read_resource", path = path }).text
end

local function save(path, expected, source, status)
    return maintain(
        { op = "save_source", path = path, expected = expected, source = source },
        status
    )
end

local a = assert(apps.handle({ op = "create", name = "A" }))
local snap = maintain({ op = "runtime_config" })
assert(
    snap.maintenance
        and not snap.contents
        and table.concat(snap.writable, ",")
            == "/templates/ui/,/templates/backend/,/templates/config/"
)
assert(
    table.concat(snap.writableFiles, ",")
        == "/server/src/init.lua,/server/src/apps.lua,/server/src/core/store.lua,/client/src/main/index.ts"
)
local client_entry = "/client/src/main/index.ts"
local changed = "export const ok = false\n"
assert(save(client_entry, read(client_entry), changed).effect == "client_build")
assert(read(client_entry) == changed)
save(client_entry, "export const ok = true\n", changed, 409)
assert(not apps.handle({ op = "read_resource", path = client_entry }, a.id))
-- 默认运行应为 restart；rebuild 分支由 live.sh 带 -e TRAAUTH_REBUILD=1 启动同一套件验证。
if os.getenv("TRAAUTH_REBUILD") == "1" then
    assert(snap.coreEffect == "rebuild")
else
    assert(snap.coreEffect == "restart")
end
local locked = {}
for _, path in ipairs(snap.protected) do
    locked[path] = true
end
for _, path in ipairs({
    "/server/src/apps.lua",
    "/server/src/core/store.lua",
    "/templates/backend/main.lua",
    "/templates/config/",
    "/templates/config/policy.lua",
    "/templates/config/settings.lua",
}) do
    assert(locked[path], path)
    maintain({ op = "delete_source", path = path }, 403)
end
for _, path in ipairs({
    "/server/src/core/extra.lua",
    "/server/src/core/http.lua",
    "/templates/backend/linked/store.lua",
    "/resources/" .. a.id .. "/backend/main.lua",
    "/tests/maintenance.lua",
    "/sdk/c/.clang-format",
}) do
    assert(not snap.stamps[path])
    maintain({ op = "read_resource", path = path }, 404)
end
for _, path in ipairs({ "/sdk/lua/traaauth.lua", "/sdk/lua/transport.lua", "/sdk/lua/realtime.lua" }) do
    save(path, read(path), "", 403)
end
for _, op in ipairs({ "create", "list", "import_resource", "data_list" }) do
    maintain({ op = op }, 403)
end
maintain(
    { op = "create_source", parent = "/server/src/core/", name = "extra", folder = false },
    403
)
maintain({
    op = "move_source",
    path = "/server/src/apps.lua",
    parent = "/templates/backend/",
    name = "old.lua",
}, 403)
local folder =
    maintain({ op = "create_source", parent = "/templates/ui/", name = "docs", folder = true }).path
local note =
    maintain({ op = "create_source", parent = folder, name = "README", folder = false }).path
assert(save(note, "", "test").effect == "new")
maintain({ op = "move_source", path = note, parent = "/templates/backend/", name = "notes" }, 403)
maintain(
    { op = "move_source", path = "/templates/backend/auth.lua", parent = folder, name = "auth.lua" },
    403
)
local moved = maintain({ op = "move_source", path = note, parent = folder, name = "notes" }).path
assert(read(moved) == "test")
maintain({ op = "delete_source", path = folder })

local core = read("/server/src/apps.lua")
assert(os.rename("project", "project-away"))
assert(#maintain({ op = "runtime_config" }).writableFiles == 0)
save("/server/src/apps.lua", core, "", 404)
assert(os.rename("project-away", "project"))
local request = {
    op = "save_source",
    path = "/server/src/apps.lua",
    expected = core,
    source = "",
    maintenance = true,
}
local _, unscoped = apps.handle(request)
local _, scoped = apps.handle(request, a.id)
assert(unscoped == 403 and scoped == 403)
save("/server/src/apps.lua", core, "return {", 422)
local candidate = "error('must not run')"
assert(save("/server/src/apps.lua", core, candidate).effect == snap.coreEffect)
assert(
    read("/server/src/apps.lua") == candidate
        and not apps.handle({ op = "read_resource", path = "/server/src/apps.lua" })
)
save("/server/src/apps.lua", core, "", 409)
assert(read("/server/src/apps.lua") == candidate)

local auth = "/templates/backend/auth.lua"
local original = read(auth)
maintain(
    { op = "move_source", path = auth, parent = "/templates/backend/", name = "renamed.lua" },
    422
)
maintain({ op = "delete_source", path = auth }, 422)
save(auth, original, "return false", 422)
assert(read(auth) == original)
local extra = maintain({
    op = "create_source",
    parent = "/templates/backend/",
    name = "extra.lua",
    folder = false,
}).path
assert(save(extra, "", "return true").effect == "new")
local renamed = maintain({
    op = "move_source",
    path = extra,
    parent = "/templates/backend/",
    name = "renamed.lua",
}).path
maintain({ op = "delete_source", path = renamed })

local ui, main = "/templates/ui/pages/README.md", "/templates/backend/main.lua"
local before, source = read(ui), read(main)
local after = before .. "\n<!-- custom -->\n"
assert(before ~= after and save(ui, before, after).effect == "new")
save(ui, before, "", 409)
save(main, source, "return {", 422)
assert(save(main, source, (source:gsub("已就绪", "准备完成"))).effect == "new")
local settings = "/templates/config/settings.lua"
local old = read(settings)
save(settings, old, "return {session_timeout=5, verify_interval=10}", 422)
local policy = "/templates/config/policy.lua"
save(policy, read(policy), "return {}", 422)
assert(read(settings) == old and runtime.defaults().session_timeout == 30)
assert(
    save(settings, old, (old:gsub("session_timeout = 30", "session_timeout = 40"))).effect == "new"
)
assert(runtime.defaults().session_timeout == 40)
local c = assert(apps.handle({ op = "create", name = "C" }))
assert(runtime.defaults(a.id).session_timeout == 30)
assert(runtime.defaults(c.id).session_timeout == 40)
local function verify(app, readme, output)
    local path = "/resources/" .. app.id .. "/ui/pages/README.md"
    assert(apps.handle({ op = "read_resource", path = path }, app.id).text == readme)
    assert(apps.handle({ op = "run", id = app.id, input = "" }, app.id).output == output)
end
verify(a, before, "A 已就绪")
verify(c, after, "C 准备完成")
workspace.initialize()
assert(runtime.defaults().session_timeout == 40)
print(
    "Maintenance scope, "
        .. snap.coreEffect
        .. ", template dependencies, conflicts and isolation verified"
)
os.exit(0)
