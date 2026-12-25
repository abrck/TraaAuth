local fio = require("fio")
local utf8 = require("utf8")
local digest = require("digest")
local uuid = require("uuid")
local runtime = require("core.runtime")
local store = require("core.store")
local fiber = require("fiber")
local workspace = {}
local max_resource = 8 * 1024 * 1024
local uploads = {}

-- 根目录是服务器项目，不是 Linux 文件系统。只发布项目目录，数据与依赖不参与扫描。
local writable = { "/native/", "/templates/", "/resources/" }
local data_dir = fio.abspath(os.getenv("TRAAUTH_DATA") or "data")
local project_path = os.getenv("TRAAUTH_PROJECT")
local project_dir = project_path and project_path ~= "" and fio.abspath(project_path)
local core_effect = os.getenv("TRAAUTH_REBUILD") == "1" and "rebuild" or "restart"
local core_sources = {
    "/init.lua",
    "/apps.lua",
    "/core/channel.lua",
    "/core/data.lua",
    "/core/events.lua",
    "/core/http.lua",
    "/core/runtime.lua",
    "/core/store.lua",
    "/core/workspace.lua",
}

local function editable(path)
    for _, root in ipairs(writable) do
        if path:sub(1, #root) == root then
            return root
        end
    end
    return false
end

local function hidden(name)
    local lower = name:lower()
    return lower == ".gitkeep"
        or lower == ".cache"
        or lower == ".git"
        or lower == ".rocks"
        or lower == ".ssh"
        or lower == ".env"
        or lower:match("^%.env%.")
        or lower:match("%.pem$")
        or lower:match("%.key$")
        or lower:match("%.p12$")
        or lower:match("%.pfx$")
        or lower:match("^id_[%w]+$")
end

local function script(path)
    return path:match("^/templates/.+%.lua$")
end

local function native_module(relative)
    return relative:match("^frontend/native/.+%.json$")
end

local function file_stamp(stat)
    return ("%s:%s:%.9f"):format(stat.ino, stat.size, stat.mtime)
end

local function scan(directory, maintenance)
    local paths, entries = {}, {}
    -- 空表默认编码为 []，用 __serialize 固定为 JSON 对象，保持快照契约。
    local stamps = setmetatable({}, { __serialize = "map" })
    local function visit(file)
        if fio.abspath(file) == data_dir then
            return
        end
        local stat = fio.lstat(file)
        if not stat then
            return
        end
        local name = "/" .. file
        if stat:is_dir() then
            name = name .. "/"
            for _, child in ipairs(assert(fio.listdir(file))) do
                if not hidden(child) then
                    visit(file .. "/" .. child)
                end
            end
        elseif stat:is_reg() then
            stamps[name] = file_stamp(stat)
        else
            return
        end
        paths[name] = file
        table.insert(entries, name)
    end
    if maintenance then
        local function directory_exists(file)
            local stat = fio.lstat(file)
            return stat and stat:is_dir() and fio.abspath(file) ~= data_dir
        end
        visit("native")
        visit("templates")
        visit("sdk")
        -- 仅核心源码来自持久项目目录，不递归扫描挂载点或跟随 core 链接。
        if project_dir and directory_exists(project_dir) then
            if directory_exists(project_dir .. "/core") then
                paths["/core/"] = project_dir .. "/core"
                table.insert(entries, "/core/")
            end
            for _, path in ipairs(core_sources) do
                if not path:match("^/core/") or paths["/core/"] then
                    local file = project_dir .. path
                    local stat = fio.lstat(file)
                    if stat and stat:is_reg() and file ~= data_dir then
                        paths[path], stamps[path] = file, file_stamp(stat)
                        table.insert(entries, path)
                    end
                end
            end
        end
    elseif directory then
        visit(directory)
    else
        for _, name in ipairs(assert(fio.listdir("."))) do
            if not hidden(name) and name ~= "data" and name ~= "logs" and name ~= "dist" then
                visit(name)
            end
        end
    end
    table.sort(entries)
    return paths, entries, stamps
end

local function read(path)
    local file = assert(io.open(path, "rb"))
    local contents = file:read("*a")
    file:close()
    return contents
end

local function app_root(id)
    return "/resources/" .. id .. "/"
end

local function within(path, root)
    return type(path) == "string" and path:sub(1, #root) == root
end

local function owner(path)
    if type(path) ~= "string" then
        return
    end
    local id = path:match("^/resources/([%x%-]+)/")
    if id and #id == 36 then
        return id
    end
end

-- 仅在项目写入、启动和外部文件刷新时重建索引。授权请求不访问磁盘。
local projects = {}
local clock = require("clock")
local events = require("core.events")

local function snapshot_version(entries, stamps)
    local hashes = {}
    for i, path in ipairs(entries) do
        hashes[i] = path .. ":" .. (stamps[path] or "")
    end
    return digest.sha256_hex(table.concat(hashes, "\n"))
end

local function publish(id, entries, stamps, files, checked)
    local old = projects[id]
    local version = snapshot_version(entries, stamps)
    if old and old.version == version then
        old.checked = checked
        return old
    end
    local project = {
        entries = entries,
        stamps = stamps,
        files = files,
        version = version,
        checked = checked,
        previous = old and old.version,
        previous_stamps = old and old.stamps,
        changed = old and old.changed or fiber.cond(),
    }
    projects[id] = project
    runtime.index(id, files)
    if old then
        project.changed:broadcast()
    end
    return project
end

function workspace.load(id)
    local root = app_root(id)
    local paths, entries, stamps = scan(root:sub(2, -2))
    local old, files = projects[id], {}
    for _, path in ipairs(entries) do
        local stamp = stamps[path]
        if stamp then
            local relative = path:sub(#root + 1)
            local item = old and old.files[relative]
            if not item or item.stamp ~= stamp then
                item = { stamp = stamp }
                if fio.lstat(paths[path]).size <= 512 * 1024 then
                    local text = read(paths[path])
                    if not text:find("\0", 1, true) and utf8.len(text) then
                        item.text = text
                    end
                end
            end
            files[relative] = item
        end
    end
    return publish(id, entries, stamps, files, clock.monotonic())
end

-- 已索引的单文件操作只复核路径上的目录及文件，仍然拒绝符号链接。
local function indexed_file(path)
    local file = path:sub(2)
    for pos in file:gmatch("()/") do
        local stat = fio.lstat(file:sub(1, pos - 1))
        if not stat or not stat:is_dir() then
            return {}
        end
    end
    local stat = fio.lstat(file)
    if stat and stat:is_reg() then
        return { [path] = file }
    end
    return {}
end

local function publish_saved(id, path, source)
    local old = projects[id]
    local stat = fio.lstat(path:sub(2))
    if not old or not old.stamps[path] or not stat or not stat:is_reg() then
        return workspace.load(id)
    end
    local stamps, files = table.copy(old.stamps), table.copy(old.files)
    stamps[path] = file_stamp(stat)
    files[path:sub(#app_root(id) + 1)] =
        { stamp = stamps[path], text = #source <= 512 * 1024 and source or nil }
    -- 单文件保存不推迟外部变动的下一次全量检查。
    return publish(id, old.entries, stamps, files, old.checked)
end

function workspace.unload(id)
    uploads[id] = nil
    if projects[id] then
        projects[id].changed:broadcast()
    end
    projects[id] = nil
    runtime.remove(id)
end

local function snapshot(known, scope, incremental, watch)
    if scope then
        local root, project = app_root(scope), projects[scope]
        if watch == true and project and known == project.version then
            -- 仅等待本软件的资源变化，超时复查在工作台外修改的文件。
            project.changed:wait(4)
            project = projects[scope]
            if not project then
                return nil, 404, "软件不存在或已删除"
            end
        end
        if not project or clock.monotonic() - project.checked >= 3 then
            project = workspace.load(scope)
        end
        if known == project.version then
            return { version = known, software = scope, watch = true }
        end
        local delta = incremental == true and known ~= nil and project.previous == known
        local contents = setmetatable({}, { __serialize = "map" })
        for relative, item in pairs(project.files) do
            if native_module(relative) then
                local path = root .. relative
                if not delta or project.previous_stamps[path] ~= item.stamp then
                    contents[path] = item.text or box.NULL
                end
            end
        end
        return {
            version = project.version,
            entries = project.entries,
            contents = contents,
            delta = delta,
            stamps = project.stamps,
            writable = { root },
            software = scope,
            watch = true,
        }
    end
    local paths, entries, stamps = scan()
    local version = snapshot_version(entries, stamps)
    if version == known then
        return { version = version }
    end
    local contents = setmetatable({}, { __serialize = "map" })
    for _, path in ipairs(entries) do
        if path:match("^/native/.+%.json$") then
            contents[path] = read(paths[path])
        end
    end
    return {
        version = version,
        entries = entries,
        contents = contents,
        stamps = stamps,
        writable = writable,
    }
end

local function image_type(bytes)
    if bytes:sub(1, 8) == "\137PNG\r\n\26\n" then
        return "png"
    end
    if bytes:sub(1, 3) == "\255\216\255" then
        return "jpeg"
    end
    if bytes:match("^GIF8[79]a") then
        return "gif"
    end
    if bytes:sub(1, 4) == "RIFF" and bytes:sub(9, 12) == "WEBP" then
        return "webp"
    end
end

local function open_resource(path, paths, binary)
    local file = paths[path]
    if not file or path:sub(-1) == "/" then
        return nil, 404, "找不到文件"
    end
    local stat = fio.lstat(file)
    local size = stat.size
    if size > max_resource then
        if binary then
            return nil, 413, "文件不能超过 8 MiB"
        end
        return { size = size, large = true }
    end
    local bytes = read(file)
    if binary then
        return { source = digest.base64_encode(bytes, { nowrap = true }) }
    end
    local kind = image_type(bytes)
    if kind then
        local encoded = digest.base64_encode(bytes, { nowrap = true })
        return { size = size, image = "data:image/" .. kind .. ";base64," .. encoded }
    end
    if not utf8.len(bytes) or bytes:find("\0", 1, true) then
        return { size = size }
    end
    return { text = bytes }
end

local function valid_name(name)
    if
        type(name) ~= "string"
        or not utf8.len(name)
        or #name > 200
        or not name:find("%S")
        or name:find('[%c/\\:*?"<>|]')
        or name:find("[. ]$")
    then
        return false
    end
    return not hidden(name)
end

local function check_lua(path, source)
    if script(path) then
        local install, reason = runtime.prepare({ [path] = source })
        return install ~= nil, reason, install
    end
    local id = owner(path)
    if not id or not path:match("%.lua$") then
        return true
    end
    local relative = path:sub(#app_root(id) + 1)
    return runtime.check_change(store.get(id), { [relative] = source })
end

local function create(request, paths)
    local parent, name, folder = request.parent, request.name, request.folder
    if type(parent) ~= "string" or parent:sub(-1) ~= "/" or type(folder) ~= "boolean" then
        return nil, 400, "请选择目录"
    end
    if not valid_name(name) then
        return nil, 400, "名称无效"
    end
    if not editable(parent) then
        return nil, 403, "此目录只读"
    end
    if not paths[parent] then
        return nil, 400, "请选择目录"
    end
    local path, file = parent .. name, paths[parent] .. "/" .. name
    if fio.lstat(file) then
        return nil, 409, "名称已存在"
    end
    if folder then
        if not fio.mkdir(file) then
            return nil, 422, "无法创建文件夹"
        end
    else
        local valid, issue, install = check_lua(path, "")
        if not valid then
            return nil, 422, issue
        end
        local handle = fio.open(file, { "O_WRONLY", "O_CREAT", "O_EXCL" }, tonumber("644", 8))
        if not handle then
            return nil, 422, "无法创建文件"
        end
        handle:close()
        if install then
            install()
        end
    end
    return { path = path .. (folder and "/" or "") }
end

local function protected(path, maintenance)
    if
        maintenance
        and (
            path == "/templates/config/"
            or path == "/templates/config/policy.lua"
            or path == "/templates/config/settings.lua"
        )
    then
        return true
    end
    if path == "/native/App.json" or path == "/templates/main.lua" then
        return true
    end
    for _, root in ipairs(writable) do
        if path == root then
            return true
        end
    end
    local id = owner(path)
    if not id then
        return false
    end
    local relative = path:sub(#app_root(id) + 1)
    return relative == ""
        or relative == "backend/"
        or relative == "frontend/"
        or relative == "frontend/native/"
        or relative == "frontend/native/App.json"
        or relative == "backend/main.lua"
        or relative == "config/"
        or relative == "config/policy.lua"
end

local function change(request, paths, maintenance)
    local path = request.path
    local file = paths[path]
    if not file then
        return nil, 404, "资源不存在"
    end
    if not editable(path) or protected(path, maintenance) then
        return nil, 403, "不能修改根目录或入口"
    end
    local folder = path:sub(-1) == "/"
    local destination, next_path
    if request.op == "move_source" then
        local parent, name = request.parent, request.name
        if not paths[parent] or parent:sub(-1) ~= "/" then
            return nil, 400, "请选择目录"
        end
        if not editable(parent) or owner(parent) ~= owner(path) then
            return nil, 403, "不能跨软件移动资源"
        end
        if maintenance and editable(parent) ~= editable(path) then
            return nil, 403, "不能在前端与业务模板之间移动资源"
        end
        if not valid_name(name) then
            return nil, 400, "名称无效"
        end
        if folder and within(parent, path) then
            return nil, 400, "不能移入自身或子目录"
        end
        next_path = parent .. name .. (folder and "/" or "")
        if
            protected(next_path, maintenance)
            or owner(next_path) ~= owner(path)
            or next_path:match("^/resources/[^/]+/main%.lua/?$")
        then
            return nil, 403, "不能替换软件入口或根目录"
        end
        destination = paths[parent] .. "/" .. name
        if fio.lstat(destination) then
            return nil, 409, "名称已存在"
        end
    end
    local templates, changes = {}, {}
    local id = owner(path)
    local root = id and app_root(id)
    local function inspect(key)
        local entry = paths[key]
        if not entry or protected(key, maintenance) then
            return nil, "目录包含受保护的资源"
        end
        if key:sub(-1) == "/" then
            for _, name in ipairs(assert(fio.listdir(entry))) do
                local child = key .. name
                local ok, issue = inspect(paths[child] and child or child .. "/")
                if not ok then
                    return nil, issue
                end
            end
        else
            if script(key) then
                templates[key] = false
            end
            if root and key:match("%.lua$") then
                changes[key:sub(#root + 1)] = false
            end
            if next_path then
                local target = next_path .. key:sub(#path + 1)
                if script(target) then
                    templates[target] = read(entry)
                elseif root and target:match("%.lua$") then
                    changes[target:sub(#root + 1)] = read(entry)
                end
            end
        end
        return true
    end
    local ok, issue = inspect(path)
    if not ok then
        return nil, 422, issue
    end
    local install
    if next(templates) then
        install, issue = runtime.prepare(templates)
        if not install then
            return nil, 422, issue
        end
    elseif next(changes) then
        local valid, reason = runtime.check_change(store.get(id), changes)
        if not valid then
            return nil, 422, reason
        end
    end
    if destination then
        if not os.rename(file, destination) then
            return nil, 422, "无法移动资源"
        end
    elseif folder then
        if not fio.rmtree(file) then
            return nil, 422, "无法删除目录"
        end
    elseif not os.remove(file) then
        return nil, 422, "无法删除文件"
    end
    if install then
        install()
    end
    return { path = next_path or path }
end

local function replace(file, path, source)
    local valid, reason, install = check_lua(path, source)
    if not valid then
        return nil, 422, reason
    end
    local temp = file .. "." .. uuid.str() .. ".tmp"
    local out = io.open(temp, "wb")
    if not out then
        return nil, 422, "无法写入目录"
    end
    local written = out:write(source)
    local closed = out:close()
    if not written or not closed or not os.rename(temp, file) then
        os.remove(temp)
        return nil, 422, "保存失败，原文件未替换"
    end
    if install then
        install()
    end
    return { path = path }
end

local function save(request, paths, core)
    local path, source = request.path, request.source
    local file = paths[path]
    if not file or path:sub(-1) == "/" then
        return nil, 404, "找不到文件"
    end
    if not core and not editable(path) then
        return nil, 403, "此文件只读"
    end
    if type(source) ~= "string" or not utf8.len(source) or source:find("\0", 1, true) then
        return nil, 400, "请保存 UTF-8 文本"
    end
    if read(file) ~= request.expected then
        return nil, 409, "文件已在外部修改，请保留草稿后重新打开"
    end
    if source == request.expected then
        return { path = path, unchanged = true }
    end
    if core then
        local chunk, reason = load(source, "@" .. path, "t", {})
        if not chunk then
            return nil, 422, reason
        end
    end
    return replace(file, path, source)
end

-- 通过现有管理通道分块传输。每款软件只保留一个未完成的文件，半成品不进入工作区。
local function import_resource(request, id)
    if not id then
        return nil, 403, "请先进入软件"
    end
    local path, size, offset = request.path, request.size, request.offset
    local parent, name = path:match("^(.+/)([^/]+)$")
    if not valid_name(name) then
        return nil, 400, "名称无效"
    end
    if
        type(size) ~= "number"
        or size < 0
        or size % 1 ~= 0
        or type(offset) ~= "number"
        or offset < 0
        or offset % 1 ~= 0
        or type(request.source) ~= "string"
    then
        return nil, 400, "文件参数无效"
    end
    if size > max_resource then
        return nil, 413, "文件不能超过 8 MiB"
    end
    local ok, chunk = pcall(digest.base64_decode, request.source)
    if
        not ok
        or not chunk
        or digest.base64_encode(chunk, { nowrap = true }) ~= request.source
        or #chunk > 256 * 1024
        or offset + #chunk > size
        or (#chunk == 0 and size ~= 0)
    then
        return nil, 400, "文件分块无效"
    end
    local item = uploads[id]
    if request.transfer then
        if
            not item
            or item.token ~= request.transfer
            or item.path ~= path
            or item.offset ~= offset
            or item.size ~= size
            or item.expected ~= request.expected
        then
            return nil, 409, "请重新导入文件"
        end
    elseif offset ~= 0 then
        return nil, 409, "请重新导入文件"
    elseif #chunk < size then
        local token = uuid.str()
        item = {
            token = token,
            path = path,
            size = size,
            offset = 0,
            expected = request.expected,
            parts = {},
        }
        uploads[id] = item
        fiber.create(function()
            fiber.sleep(180)
            if uploads[id] and uploads[id].token == token then
                uploads[id] = nil
            end
        end)
    else
        item = nil
    end
    if item then
        table.insert(item.parts, chunk)
        item.offset = offset + #chunk
        if item.offset < size then
            return { transfer = item.token, offset = item.offset }
        end
        uploads[id] = nil
        chunk = table.concat(item.parts)
    end
    local root = app_root(id)
    local paths = scan(root:sub(2, -2))
    if not paths[parent] then
        return nil, 400, "请选择目录"
    end
    local file = paths[parent] .. "/" .. name
    local stat = fio.lstat(file)
    if
        (stat and (not stat:is_reg() or file_stamp(stat) ~= request.expected))
        or (not stat and request.expected ~= nil)
    then
        return nil, 409, "文件已变化，请刷新后重新导入"
    end
    if native_module(path:sub(#root + 1)) or path:match("%.lua$") then
        if size > 512 * 1024 then
            return nil, 413, "代码不能超过 512 KiB"
        end
        if chunk:find("\0", 1, true) or not utf8.len(chunk) then
            return nil, 400, "代码必须是 UTF-8 文本"
        end
    end
    return replace(file, path, chunk)
end

local function ensure_directory(path)
    local stat = fio.lstat(path)
    if stat then
        assert(stat:is_dir(), "项目目录已被占用 " .. path)
    else
        assert(fio.mkdir(path))
    end
end

local function seed(id)
    local root = "resources/" .. id
    ensure_directory(root)
    local function copy_tree(from, to)
        ensure_directory(to)
        for _, name in ipairs(assert(fio.listdir(from))) do
            local path, dest = from .. "/" .. name, to .. "/" .. name
            local stat = assert(fio.lstat(path))
            if not hidden(name) and path ~= "templates/config" then
                if stat:is_dir() then
                    copy_tree(path, dest)
                elseif stat:is_reg() and not fio.lstat(dest) then
                    assert(fio.copyfile(path, dest))
                end
            end
        end
    end
    ensure_directory(root .. "/frontend")
    copy_tree("native", root .. "/frontend/native")
    copy_tree("templates", root .. "/backend")
    copy_tree("templates/config", root .. "/config")
    ensure_directory(root .. "/resources")
end

function workspace.create_project(name, options)
    local id = uuid.str()
    local ok, result, status, reason = pcall(function()
        seed(id)
        workspace.load(id)
        local valid, issue = runtime.validate(runtime.source(id), name, id)
        if not valid then
            return nil, 422, issue
        end
        return store.create(id, name, options)
    end)
    if not ok or not result then
        workspace.unload(id)
        fio.rmtree("resources/" .. id)
        if not ok then
            return nil, 422, "创建项目失败 " .. tostring(result)
        end
    end
    return result, status, reason
end

function workspace.initialize()
    ensure_directory("resources")
    local paths, templates = scan("templates"), {}
    for path, file in pairs(paths) do
        if script(path) then
            templates[path] = read(file)
        end
    end
    assert(runtime.prepare(templates, true))()
end

-- 仅由私有管理监听器调用。普通工作区不根据请求字段切换权限。
function workspace.maintenance(request)
    local op = request.op
    if
        op ~= "workspace"
        and op ~= "read_resource"
        and op ~= "save_source"
        and op ~= "create_source"
        and op ~= "move_source"
        and op ~= "delete_source"
    then
        return nil, 403, "服务器资源维护不支持此操作"
    end
    local paths, entries, stamps = scan(nil, true)
    if op == "workspace" then
        local files, locked = {}, {}
        for _, path in ipairs(core_sources) do
            if paths[path] then
                table.insert(files, path)
            end
        end
        for _, path in ipairs(entries) do
            if not editable(path) or protected(path, true) then
                table.insert(locked, path)
            end
        end
        return {
            maintenance = true,
            entries = entries,
            stamps = stamps,
            writable = { "/native/", "/templates/" },
            writableFiles = files,
            protected = locked,
            coreEffect = core_effect,
        }
    end
    if op == "read_resource" then
        return open_resource(request.path, paths, request.binary == true)
    end
    if op == "create_source" then
        local result, status, reason = create(request, paths)
        if result then
            events.add("信息", "维护", "服务器资源已创建")
        end
        return result, status, reason
    end
    if op == "save_source" then
        local core = false
        for _, path in ipairs(core_sources) do
            if path == request.path then
                core = true
                break
            end
        end
        local result, status, reason = save(request, paths, core)
        if result then
            result.effect = core and core_effect or "new"
            events.add(
                "信息",
                "维护",
                core and "服务器核心已保存，需重启或重建后生效"
                    or "服务器模板已保存，仅用于新建软件"
            )
        elseif status == 422 or status == 409 then
            events.add("警告", "维护", "服务器资源保存未通过检查，保留原版本")
        end
        return result, status, reason
    end
    local result, status, reason = change(request, paths, true)
    if result then
        events.add(
            "信息",
            "维护",
            request.op == "move_source" and "服务器资源已移动" or "服务器资源已删除"
        )
    end
    return result, status, reason
end

function workspace.handle(request, scope)
    local op = request.op
    if op == "workspace" then
        return snapshot(request.version, scope, request.incremental, request.watch)
    end
    local path = op == "create_source" and request.parent or request.path
    local id = owner(path)
    if scope and (id ~= scope or (op == "move_source" and owner(request.parent) ~= scope)) then
        return nil, 403, "资源不属于当前软件"
    end
    -- apps.handle 已确认当前软件存在。无作用域的请求才需要按路径查找软件。
    if id and not scope and not store.get(id) then
        return nil, 404, "软件不存在"
    end
    local result, status, reason
    if op == "import_resource" then
        result, status, reason = import_resource(request, id)
        if not result or not result.path then
            return result, status, reason
        end
    else
        local paths
        if
            (op == "read_resource" or op == "save_source")
            and projects[id]
            and projects[id].stamps[path]
        then
            paths = indexed_file(path)
        else
            paths = id and scan(app_root(id):sub(2, -2)) or scan()
        end
        if op == "read_resource" then
            return open_resource(path, paths, request.binary == true)
        end
        local modify = op == "create_source" and create or op == "save_source" and save or change
        result, status, reason = modify(request, paths)
    end
    if result and result.unchanged then
        if id and path == app_root(id) .. "backend/main.lua" then
            result.app = store.get(id)
        end
        return result
    end
    if op == "save_source" and status == 422 then
        events.add("警告", "项目", "软件源码检查未通过，保留原版本")
    end
    if result and id then
        if op == "save_source" then
            publish_saved(id, path, request.source)
            events.add("信息", "项目", "软件项目文件已保存")
        else
            workspace.load(id)
        end
        if path == app_root(id) .. "backend/main.lua" then
            result.app = store.write(store.get(id))
        end
    end
    return result, status, reason
end

return workspace
