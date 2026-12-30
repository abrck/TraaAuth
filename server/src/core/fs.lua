local fio = require("fio")
local digest = require("digest")
local utf8 = require("utf8")
local fiber = require("fiber")
local uuid = require("uuid")

local fs = {}
local data_dir = fio.abspath(os.getenv("TRAAUTH_DATA") or "data")
local max_resource = 8 * 1024 * 1024
local uploads = {}

fs.max_size = max_resource

local function hidden(name)
    local lower = name:lower()
    return lower:sub(1, 1) == "."
        or lower:sub(1, 3) == "id_"
        or lower:match("%.pem$")
        or lower:match("%.key$")
        or lower:match("%.p12$")
        or lower:match("%.pfx$")
end

-- 桌面端与服务端共用的文件名白名单规则；外部写入的非法名称不发布，避免拖垮整个工作区。
local unicode_spaces = {
    [" "] = true,
    ["\194\133"] = true,
    ["\194\160"] = true,
    ["\225\154\128"] = true,
    ["\226\128\128"] = true,
    ["\226\128\129"] = true,
    ["\226\128\130"] = true,
    ["\226\128\131"] = true,
    ["\226\128\132"] = true,
    ["\226\128\133"] = true,
    ["\226\128\134"] = true,
    ["\226\128\135"] = true,
    ["\226\128\136"] = true,
    ["\226\128\137"] = true,
    ["\226\128\138"] = true,
    ["\226\128\168"] = true,
    ["\226\128\169"] = true,
    ["\226\128\175"] = true,
    ["\226\129\159"] = true,
    ["\227\128\128"] = true,
}

function fs.visible(name)
    if type(name) ~= "string" or not utf8.len(name) or hidden(name) then
        return false
    end
    if name:sub(-1) == " " or name:sub(-1) == "." then
        return false
    end
    -- ASCII 控制字符、路径和通配符，以及 UTF-8 的 C1 控制字符。
    if name:find('[%c/\\:*?"<>|]') or name:find("\194[\128-\159]") then
        return false
    end
    for ch in name:gmatch("[%z\1-\127\194-\244][\128-\191]*") do
        if not unicode_spaces[ch] then
            return true
        end
    end
    return false
end

function fs.valid_name(name)
    return type(name) == "string" and #name <= 200 and fs.visible(name)
end

function fs.app_root(id)
    return "/resources/" .. id .. "/"
end

function fs.owner(path)
    if type(path) ~= "string" then
        return nil
    end
    local id = path:match("^/resources/([%x%-]+)/")
    if id and #id == 36 then
        return id
    end
    return nil
end

function fs.within(path, root)
    return type(path) == "string" and path:sub(1, #root) == root
end

function fs.editable(path)
    return type(path) == "string" and path:sub(1, #"/resources/") == "/resources/"
end

function fs.protected(path)
    if path == "/resources/" then
        return true
    end
    local id = fs.owner(path)
    if not id then
        return false
    end
    local relative = path:sub(#fs.app_root(id) + 1)
    return relative == ""
        or relative == "backend/"
        or relative == "ui/"
        or relative == "backend/main.lua"
        or relative == "config.lua"
end

function fs.template_script(path)
    return path == "/templates/config.lua" or path:match("^/templates/backend/.+%.lua$") ~= nil
end

function fs.stamp(stat)
    return ("%s:%s:%.9f"):format(stat.ino, stat.size, stat.mtime)
end

function fs.scan(directory)
    local paths, entries = {}, {}
    local stamps = setmetatable({}, { __serialize = "map" })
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
                if fs.visible(child) then
                    visit(file .. "/" .. child, name .. child)
                end
            end
        elseif stat:is_reg() then
            stamps[name] = fs.stamp(stat)
        else
            return
        end
        paths[name] = file
        table.insert(entries, name)
    end
    visit(assert(directory))
    table.sort(entries)
    return paths, entries, stamps
end

function fs.read(path)
    local file = assert(io.open(path, "rb"))
    local contents = file:read("*a")
    file:close()
    return contents
end

-- 已索引的单文件操作只复核路径上的目录及文件，仍然拒绝符号链接。
function fs.indexed_file(path)
    local file = path:sub(2)
    for name in file:gmatch("[^/]+") do
        if not fs.visible(name) then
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

function fs.version(entries, stamps)
    local hashes = {}
    for i, path in ipairs(entries) do
        hashes[i] = path .. ":" .. (stamps[path] or "")
    end
    return digest.sha256_hex(table.concat(hashes, "\n"))
end

function fs.ensure_dir(path)
    local stat = fio.lstat(path)
    if stat then
        assert(stat:is_dir(), "项目目录已被占用 " .. path)
    else
        assert(fio.mkdir(path))
    end
end

function fs.copy_tree(from, to)
    fs.ensure_dir(to)
    for _, name in ipairs(assert(fio.listdir(from))) do
        local path, dest = from .. "/" .. name, to .. "/" .. name
        local stat = assert(fio.lstat(path))
        if fs.visible(name) then
            if stat:is_dir() then
                fs.copy_tree(path, dest)
            elseif stat:is_reg() and not fio.lstat(dest) then
                assert(fio.copyfile(path, dest))
            end
        end
    end
end

function fs.open(path, paths, binary)
    local file = paths[path]
    if not file or path:sub(-1) == "/" then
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
    local bytes = fs.read(file)
    if binary then
        return { path = path, source = digest.base64_encode(bytes, { nowrap = true }) }
    end
    if not utf8.len(bytes) or bytes:find("\0", 1, true) then
        return { path = path, size = size }
    end
    return { path = path, text = bytes }
end

function fs.create(parent, name, folder, paths)
    if type(parent) ~= "string" or parent:sub(-1) ~= "/" or type(folder) ~= "boolean" then
        return nil, 400, "请选择目录"
    end
    if not fs.valid_name(name) then
        return nil, 400, "名称无效"
    end
    if not fs.editable(parent) then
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

function fs.replace(file, path, source, validator)
    if validator then
        local valid, reason = validator(path, source)
        if not valid then
            return nil, 422, reason
        end
    end
    -- 隐藏前缀让崩溃遗留的临时文件不进入资源树；仍与目标同目录，rename 原子替换。
    local temp = fio.dirname(file) .. "/." .. fio.basename(file) .. "." .. uuid.str() .. ".tmp"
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
    return { path = path }
end

function fs.save(path, source, expected, paths, validator)
    local file = paths[path]
    if not file or path:sub(-1) == "/" then
        return nil, 404, "找不到文件"
    end
    if not fs.editable(path) then
        return nil, 403, "此文件只读"
    end
    if type(source) ~= "string" or not utf8.len(source) or source:find("\0", 1, true) then
        return nil, 400, "请保存 UTF-8 文本"
    end
    if fs.read(file) ~= expected then
        return nil, 409, "文件已在外部修改，请保留草稿后重新打开"
    end
    if source == expected then
        return { path = path, unchanged = true }
    end
    return fs.replace(file, path, source, validator)
end

function fs.change(op, path, parent, name, paths, check_fn)
    local file = paths[path]
    if not file then
        return nil, 404, "资源不存在"
    end
    if not fs.editable(path) or fs.protected(path) then
        return nil, 403, "不能修改根目录或入口"
    end
    local folder = path:sub(-1) == "/"
    local destination, next_path
    if op == "move" then
        if type(parent) ~= "string" or not paths[parent] or parent:sub(-1) ~= "/" then
            return nil, 400, "请选择目录"
        end
        if not fs.editable(parent) or fs.owner(parent) ~= fs.owner(path) then
            return nil, 403, "不能跨软件移动资源"
        end
        if not fs.valid_name(name) then
            return nil, 400, "名称无效"
        end
        if folder and fs.within(parent, path) then
            return nil, 400, "不能移入自身或子目录"
        end
        next_path = parent .. name .. (folder and "/" or "")
        if fs.protected(next_path) or fs.owner(next_path) ~= fs.owner(path) then
            return nil, 403, "不能替换软件入口或根目录"
        end
        destination = paths[parent] .. "/" .. name
        if fio.lstat(destination) then
            return nil, 409, "名称已存在"
        end
    end
    local changes = {}
    local id = fs.owner(path)
    local root = id and fs.app_root(id)
    local function inspect(key)
        local entry = paths[key]
        if not entry or fs.protected(key) then
            return nil, "目录包含受保护的资源"
        end
        if key:sub(-1) == "/" then
            for _, child_name in ipairs(assert(fio.listdir(entry))) do
                if fs.visible(child_name) then
                    local child = key .. child_name
                    local ok, issue = inspect(paths[child] and child or child .. "/")
                    if not ok then
                        return nil, issue
                    end
                end
            end
        else
            if root and key:match("%.lua$") then
                changes[key:sub(#root + 1)] = false
            end
            if next_path then
                local target = next_path .. key:sub(#path + 1)
                if root and target:match("%.lua$") then
                    changes[target:sub(#root + 1)] = fs.read(entry)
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
    return { path = next_path or path }
end

function fs.upload_cancel(id)
    local item = uploads[id]
    if item then
        uploads[id] = nil
        item.timer:cancel()
    end
end

-- 每款软件只保留一个未完成的分块上传，半成品不进入工作区。
function fs.upload_receive(id, request, validator)
    if not id then
        return nil, 403, "请先进入软件"
    end
    local path, size, offset = request.path, request.size, request.offset
    if type(path) ~= "string" then
        return nil, 400, "文件路径无效"
    end
    if fs.owner(path) ~= id then
        return nil, 403, "资源不属于当前软件"
    end
    local parent, name = path:match("^(.+/)([^/]+)$")
    if not fs.valid_name(name) then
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
        fs.upload_cancel(id)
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
        fs.upload_cancel(id)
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
        table.insert(item.parts, chunk)
        item.offset = offset + #chunk
        if item.offset < size then
            return { transfer = item.token, offset = item.offset }
        end
        fs.upload_cancel(id)
        chunk = table.concat(item.parts)
    end
    local root = fs.app_root(id)
    local paths = fs.scan(root:sub(2, -2))
    if not paths[parent] then
        return nil, 400, "请选择目录"
    end
    local file = paths[parent] .. "/" .. name
    local stat = fio.lstat(file)
    if
        (stat and (not stat:is_reg() or fs.stamp(stat) ~= request.expected))
        or (not stat and request.expected ~= nil)
    then
        return nil, 409, "文件已变化，请刷新后重新导入"
    end
    local rel = path:sub(#root + 1)
    if
        path:match("%.lua$")
        or rel:match("^ui/pages/.+%.tsx$")
        or rel:match("^ui/pages/.+%.jsx$")
        or rel:match("^ui/pages/.+%.html$")
    then
        if size > 512 * 1024 then
            return nil, 413, "代码不能超过 512 KiB"
        end
        if chunk:find("\0", 1, true) or not utf8.len(chunk) then
            return nil, 400, "代码必须是 UTF-8 文本"
        end
    end
    return fs.replace(file, path, chunk, validator)
end

return fs
