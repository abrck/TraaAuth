local fio = require("fio")
local utf8 = require("utf8")
local digest = require("digest")
local uuid = require("uuid")
local tree = require("core.tree")
local index = require("core.projects")
local read, visible = tree.read, tree.visible
local indexed_file, app_root = tree.indexed_file, index.root
local max_resource = 8 * 1024 * 1024

-- 根目录是服务器项目，不是 Linux 文件系统。只有各软件项目目录可写。
local writable = { "/resources/" }
local function editable(path)
    for _, root in ipairs(writable) do
        if path:sub(1, #root) == root then
            return root
        end
    end
    return false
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

local function read_ui_file(path)
    local file = indexed_file(path)[path]
    if file and fio.lstat(file).size <= 512 * 1024 then
        return read(file)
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
        return { path = path, size = size, large = true }
    end
    local bytes = read(file)
    if binary then
        return { path = path, source = digest.base64_encode(bytes, { nowrap = true }) }
    end
    if not utf8.len(bytes) or bytes:find("\0", 1, true) then
        return { path = path, size = size }
    end
    return { path = path, text = bytes }
end

-- 创建、改名和上传只接受桌面端也认可、且文件系统可承载的名称。
local function valid_name(name)
    return type(name) == "string" and #name <= 200 and visible(name)
end

local function validate_change(path, source)
    local id = owner(path)
    if not id or not path:match("%.lua$") then
        return true
    end
    local relative = path:sub(#app_root(id) + 1)
    return index.check(id, { [relative] = source })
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
        local handle = fio.open(file, { "O_WRONLY", "O_CREAT", "O_EXCL" }, tonumber("644", 8))
        if not handle then
            return nil, 422, "无法创建文件"
        end
        handle:close()
    end
    return { path = path .. (folder and "/" or "") }
end

local function protected(path)
    if path == "/resources/" then
        return true
    end
    local id = owner(path)
    if not id then
        return false
    end
    local relative = path:sub(#app_root(id) + 1)
    return relative == ""
        or relative == "backend/"
        or relative == "ui/"
        or relative == "backend/main.lua"
        or relative == "config/"
        or relative == "config/policy.lua"
        or relative == "config/settings.lua"
end

local function change(request, paths)
    local path = request.path
    local file = paths[path]
    if not file then
        return nil, 404, "资源不存在"
    end
    if not editable(path) or protected(path) then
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
        if not valid_name(name) then
            return nil, 400, "名称无效"
        end
        if folder and within(parent, path) then
            return nil, 400, "不能移入自身或子目录"
        end
        next_path = parent .. name .. (folder and "/" or "")
        if protected(next_path) or owner(next_path) ~= owner(path) then
            return nil, 403, "不能替换软件入口或根目录"
        end
        destination = paths[parent] .. "/" .. name
        if fio.lstat(destination) then
            return nil, 409, "名称已存在"
        end
    end
    local changes = {}
    local id = owner(path)
    local root = id and app_root(id)
    local function inspect(key)
        local entry = paths[key]
        if not entry or protected(key) then
            return nil, "目录包含受保护的资源"
        end
        if key:sub(-1) == "/" then
            for _, name in ipairs(assert(fio.listdir(entry))) do
                -- 外部写入的不可见项不发布也无需校验；目录移动/删除时随 fio.rmtree/rename 一并处理。
                if tree.visible(name) then
                    local child = key .. name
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
    if next(changes) then
        local valid, reason = index.check(id, changes)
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

local function replace(file, path, source)
    local valid, reason = validate_change(path, source)
    if not valid then
        return nil, 422, reason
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

local function save(request, paths)
    local path, source = request.path, request.source
    local file = paths[path]
    if not file or path:sub(-1) == "/" then
        return nil, 404, "找不到文件"
    end
    if not editable(path) then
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
    return replace(file, path, source)
end

return {
    max_size = max_resource,
    valid_name = valid_name,
    owner = owner,
    within = within,
    read_ui_file = read_ui_file,
    protected = protected,
    editable = editable,
    replace = replace,
    open = open_resource,
    save = save,
    create = create,
    change = change,
}
