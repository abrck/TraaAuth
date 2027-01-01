-- 软件工作区文件原语：统一采用 Tarantool 协作非阻塞 fio（避免阻塞 TX 事件循环）、安全路径白名单与分片上传。
local fio = require("fio")
local digest = require("digest")
local utf8 = require("utf8")
local fiber = require("fiber")
local uuid = require("uuid")
local env = require("infra.env")
local schema = require("infra.schema")

local files = {}
local data_dir = fio.abspath(env.str("TRAAUTH_DATA", "data"))
local max_resource = 8 * 1024 * 1024
local uploads = {}

local startswith = rawget(string, "startswith")
local endswith = rawget(string, "endswith")

local function hidden(name)
    local lower = name:lower()
    return startswith(lower, ".")
        or startswith(lower, "id_")
        or endswith(lower, ".pem")
        or endswith(lower, ".key")
        or endswith(lower, ".p12")
        or endswith(lower, ".pfx")
end

local unicode_space_cp = {
    [0x0020] = true,
    [0x0085] = true,
    [0x00A0] = true,
    [0x1680] = true,
    [0x2000] = true,
    [0x2001] = true,
    [0x2002] = true,
    [0x2003] = true,
    [0x2004] = true,
    [0x2005] = true,
    [0x2006] = true,
    [0x2007] = true,
    [0x2008] = true,
    [0x2009] = true,
    [0x200A] = true,
    [0x2028] = true,
    [0x2029] = true,
    [0x202F] = true,
    [0x205F] = true,
    [0x3000] = true,
}

function files.visible(name)
    if type(name) ~= "string" or not utf8.len(name) or hidden(name) then
        return false
    end
    if endswith(name, " ") or endswith(name, ".") then
        return false
    end
    if name:find('[%c/\\:*?"<>|]') or name:find("\194[\128-\159]") then
        return false
    end
    local pos = 1
    while pos <= #name do
        local cp
        pos, cp = utf8.next(name, pos)
        if not cp then
            return false
        end
        if not unicode_space_cp[cp] then
            return true
        end
    end
    return false
end

function files.valid_name(name)
    return type(name) == "string" and #name <= 200 and files.visible(name)
end

function files.app_root(id)
    return "/resources/" .. id .. "/"
end

function files.owner(path)
    if type(path) ~= "string" then
        return nil
    end
    local id = path:match("^/resources/([%x%-]+)/")
    if id and #id == 36 then
        return id
    end
    return nil
end

function files.within(path, root)
    return type(path) == "string" and startswith(path, root)
end

function files.editable(path)
    return type(path) == "string" and startswith(path, "/resources/")
end

function files.protected(path)
    if path == "/resources/" then
        return true
    end
    local id = files.owner(path)
    if not id then
        return false
    end
    local relative = path:sub(#files.app_root(id) + 1)
    return relative == ""
        or relative == "backend/"
        or relative == "ui/"
        or relative == "backend/main.lua"
        or relative == "config.lua"
end

function files.template_script(path)
    return path == "/templates/config.lua"
        or (startswith(path, "/templates/backend/") and endswith(path, ".lua"))
end

function files.stamp(stat)
    return ("%s:%s:%.9f"):format(stat.ino, stat.size, stat.mtime)
end

function files.scan(directory)
    local paths, entries, sizes = {}, {}, {}
    local stamps = schema.map()
    local function visit(file, alias)
        if fio.abspath(file) == data_dir then
            return
        end
        local stat = fio.lstat(file)
        if not stat then
            return
        end
        local name = alias or "/" .. file
        if stat:is_dir() then
            name = name .. "/"
            for _, child in ipairs(assert(fio.listdir(file))) do
                if files.visible(child) then
                    visit(file .. "/" .. child, name .. child)
                end
            end
        elseif stat:is_reg() then
            stamps[name] = files.stamp(stat)
            sizes[name] = stat.size
        else
            return
        end
        paths[name] = file
        entries[#entries + 1] = name
    end
    visit(assert(directory))
    table.sort(entries)
    return paths, entries, stamps, sizes
end

function files.read(path, known_size)
    local fh = assert(fio.open(path, { "O_RDONLY" }))
    local size = known_size
    if not size then
        local stat = fh:stat()
        size = stat and stat.size or 0
    end
    local contents = size > 0 and fh:read(size) or ""
    fh:close()
    assert(contents ~= nil, "读取文件失败")
    return contents
end

function files.indexed_file(path)
    local file = path:sub(2)
    for name in file:gmatch("[^/]+") do
        if not files.visible(name) then
            return {}
        end
    end
    for pos in file:gmatch("()/") do
        local stat = fio.lstat(file:sub(1, pos - 1))
        if not stat or not stat:is_dir() or fio.abspath(file:sub(1, pos - 1)) == data_dir then
            return {}
        end
    end
    local stat = fio.lstat(file)
    if stat and stat:is_reg() then
        return { [path] = file }
    end
    return {}
end

function files.version(entries, stamps)
    local hashes = {}
    for i, path in ipairs(entries) do
        hashes[i] = path .. ":" .. (stamps[path] or "")
    end
    return digest.sha256_hex(table.concat(hashes, "\n"))
end

function files.ensure_dir(path)
    local stat = fio.lstat(path)
    if stat then
        assert(stat:is_dir(), "项目目录已被占用 " .. path)
    else
        assert(fio.mkdir(path))
    end
end

function files.copy_tree(from, to)
    files.ensure_dir(to)
    for _, name in ipairs(assert(fio.listdir(from))) do
        local path, dest = from .. "/" .. name, to .. "/" .. name
        local stat = assert(fio.lstat(path))
        if files.visible(name) then
            if stat:is_dir() then
                files.copy_tree(path, dest)
            elseif stat:is_reg() and not fio.lstat(dest) then
                assert(fio.copyfile(path, dest))
            end
        end
    end
end

function files.open(path, paths, binary)
    local file = paths[path]
    if not file or endswith(path, "/") then
        return nil, 404, "找不到文件"
    end
    local stat = fio.lstat(file)
    if not stat or not stat:is_reg() then
        return nil, 404, "找不到文件"
    end
    local size = stat.size
    if size > max_resource then
        if binary then
            return nil, 413, "文件不能超过 8 MiB"
        end
        return { path = path, size = size, large = true }
    end
    local bytes = files.read(file, size)
    if binary then
        return { path = path, source = digest.base64_encode(bytes, { nowrap = true }) }
    end
    if not utf8.len(bytes) or bytes:find("\0", 1, true) then
        return { path = path, size = size }
    end
    return { path = path, text = bytes }
end

function files.create(parent, name, folder, paths)
    if type(parent) ~= "string" or not endswith(parent, "/") or type(folder) ~= "boolean" then
        return nil, 400, "请选择目录"
    end
    if not files.valid_name(name) then
        return nil, 400, "名称无效"
    end
    if not files.editable(parent) then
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
        local handle = fio.open(file, { "O_WRONLY", "O_CREAT", "O_EXCL" }, tonumber("644", 8))
        if not handle then
            return nil, 422, "无法创建文件"
        end
        handle:close()
    end
    return { path = path .. (folder and "/" or "") }
end

function files.replace(file, path, source, validator)
    if validator then
        local valid, reason = validator(path, source)
        if not valid then
            return nil, 422, reason
        end
    end
    local temp = fio.dirname(file) .. "/." .. fio.basename(file) .. "." .. uuid.str() .. ".tmp"
    local out = fio.open(temp, { "O_WRONLY", "O_CREAT", "O_TRUNC" }, tonumber("644", 8))
    if not out then
        return nil, 422, "无法写入目录"
    end
    local written = #source == 0 or out:write(source)
    local closed = out:close()
    if not written or not closed or not fio.rename(temp, file) then
        fio.unlink(temp)
        return nil, 422, "保存失败，原文件未替换"
    end
    return { path = path }
end

function files.save(path, source, expected, paths, validator)
    local file = paths[path]
    if not file or endswith(path, "/") then
        return nil, 404, "找不到文件"
    end
    if not files.editable(path) then
        return nil, 403, "此文件只读"
    end
    if type(source) ~= "string" or not utf8.len(source) or source:find("\0", 1, true) then
        return nil, 400, "请保存 UTF-8 文本"
    end
    if files.read(file) ~= expected then
        return nil, 409, "文件已在外部修改，请保留草稿后重新打开"
    end
    if source == expected then
        return { path = path, unchanged = true }
    end
    return files.replace(file, path, source, validator)
end

function files.change(op, path, parent, name, paths, check_fn)
    local file = paths[path]
    if not file then
        return nil, 404, "资源不存在"
    end
    if not files.editable(path) or files.protected(path) then
        return nil, 403, "不能修改根目录或入口"
    end
    local folder = endswith(path, "/")
    local destination, next_path
    if op == "move" then
        if type(parent) ~= "string" or not paths[parent] or not endswith(parent, "/") then
            return nil, 400, "请选择目录"
        end
        if not files.editable(parent) or files.owner(parent) ~= files.owner(path) then
            return nil, 403, "不能跨软件移动资源"
        end
        if not files.valid_name(name) then
            return nil, 400, "名称无效"
        end
        if folder and files.within(parent, path) then
            return nil, 400, "不能移入自身或子目录"
        end
        next_path = parent .. name .. (folder and "/" or "")
        if files.protected(next_path) or files.owner(next_path) ~= files.owner(path) then
            return nil, 403, "不能替换软件入口或根目录"
        end
        destination = paths[parent] .. "/" .. name
        if fio.lstat(destination) then
            return nil, 409, "名称已存在"
        end
    end
    local changes = {}
    local id = files.owner(path)
    local root = id and files.app_root(id)
    local function inspect(key)
        local entry = paths[key]
        if not entry or files.protected(key) then
            return nil, "目录包含受保护的资源"
        end
        if endswith(key, "/") then
            for _, child_name in ipairs(assert(fio.listdir(entry))) do
                if files.visible(child_name) then
                    local child = key .. child_name
                    local ok, issue = inspect(paths[child] and child or child .. "/")
                    if not ok then
                        return nil, issue
                    end
                end
            end
        else
            if root and endswith(key, ".lua") then
                changes[key:sub(#root + 1)] = false
            end
            if next_path then
                local target = next_path .. key:sub(#path + 1)
                if root and endswith(target, ".lua") then
                    changes[target:sub(#root + 1)] = files.read(entry)
                end
            end
        end
        return true
    end
    local ok, issue = inspect(path)
    if not ok then
        return nil, 422, issue
    end
    if next(changes) and check_fn then
        local valid, reason = check_fn(id, changes)
        if not valid then
            return nil, 422, reason
        end
    end
    if destination then
        if not fio.rename(file, destination) then
            return nil, 422, "无法移动资源"
        end
    elseif folder then
        if not fio.rmtree(file) then
            return nil, 422, "无法删除目录"
        end
    elseif not fio.unlink(file) then
        return nil, 422, "无法删除文件"
    end
    return { path = next_path or path }
end

function files.upload_cancel(id)
    local item = uploads[id]
    if item then
        uploads[id] = nil
        item.timer:cancel()
    end
end

function files.upload_receive(id, request, validator)
    if not id then
        return nil, 403, "请先进入软件"
    end
    local path, size, offset = request.path, request.size, request.offset
    if type(path) ~= "string" then
        return nil, 400, "文件路径无效"
    end
    if files.owner(path) ~= id then
        return nil, 403, "资源不属于当前软件"
    end
    local parent, name = path:match("^(.+/)([^/]+)$")
    if not files.valid_name(name) then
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
    local chunk = env.strict_b64_decode(request.source)
    if
        not chunk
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
        files.upload_cancel(id)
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
    else
        files.upload_cancel(id)
        item = nil
    end
    if item then
        if item.timer then
            item.timer:cancel()
        end
        local token = item.token
        item.timer = fiber.create(function()
            fiber.sleep(180)
            if uploads[id] and uploads[id].token == token then
                uploads[id] = nil
            end
        end)
        item.parts[#item.parts + 1] = chunk
        item.offset = offset + #chunk
        if item.offset < size then
            return { transfer = item.token, offset = item.offset }
        end
        files.upload_cancel(id)
        chunk = table.concat(item.parts)
    end
    local root = files.app_root(id)
    local paths = files.scan(root:sub(2, -2))
    if not paths[parent] then
        return nil, 400, "请选择目录"
    end
    local file = paths[parent] .. "/" .. name
    local stat = fio.lstat(file)
    if
        (stat and (not stat:is_reg() or files.stamp(stat) ~= request.expected))
        or (not stat and request.expected ~= nil)
    then
        return nil, 409, "文件已变化，请刷新后重新导入"
    end
    local rel = path:sub(#root + 1)
    if
        endswith(path, ".lua")
        or (startswith(rel, "ui/pages/") and (endswith(rel, ".tsx") or endswith(rel, ".jsx")))
    then
        if size > 512 * 1024 then
            return nil, 413, "代码不能超过 512 KiB"
        end
        if chunk:find("\0", 1, true) or not utf8.len(chunk) then
            return nil, 400, "代码必须是 UTF-8 文本"
        end
    end
    return files.replace(file, path, chunk, validator)
end

return files
