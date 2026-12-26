local fio = require("fio")
local digest = require("digest")
local data_dir = fio.abspath(os.getenv("TRAAUTH_DATA") or "data")
local project_path = os.getenv("TRAAUTH_PROJECT")
local project_dir = project_path and project_path ~= "" and fio.abspath(project_path)
local core_sources = {
    "/server/src/init.lua",
    "/server/src/apps.lua",
    "/server/src/core/channel.lua",
    "/server/src/core/data.lua",
    "/server/src/core/diagnostics.lua",
    "/server/src/core/events.lua",
    "/server/src/core/files.lua",
    "/server/src/core/http.lua",
    "/server/src/core/management.lua",
    "/server/src/core/projects.lua",
    "/server/src/core/runtime.lua",
    "/server/src/core/sandbox.lua",
    "/server/src/core/signals.lua",
    "/server/src/core/store.lua",
    "/server/src/core/tree.lua",
    "/server/src/core/uploads.lua",
    "/server/src/core/workbench.lua",
    "/server/src/core/workspace.lua",
}

local function hidden(name)
    local lower = name:lower()
    return lower:sub(1, 1) == "."
        or lower:sub(1, 3) == "id_"
        or lower:match("%.pem$")
        or lower:match("%.key$")
        or lower:match("%.p12$")
        or lower:match("%.pfx$")
end

local function file_stamp(stat)
    return ("%s:%s:%.9f"):format(stat.ino, stat.size, stat.mtime)
end

local function scan(directory, maintenance)
    local paths, entries = {}, {}
    -- 空表默认编码为 []，用 __serialize 固定为 JSON 对象，保持快照契约。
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
                if not hidden(child) then
                    visit(file .. "/" .. child, name .. child)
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
        visit("templates")
        visit("sdk")
        -- 只列入源码和构建输入。target、dist、偏好和部署目录均不进入维护树。
        if project_dir and directory_exists(project_dir) then
            if directory_exists(project_dir .. "/client") then
                local root = project_dir .. "/client"
                paths["/client/"] = root
                table.insert(entries, "/client/")
                for _, name in ipairs({
                    "src",
                    "assets",
                    "Cargo.toml",
                    "Cargo.lock",
                    "build.rs",
                    "app.rc",
                    "clippy.toml",
                    "deny.toml",
                }) do
                    local file = root .. "/" .. name
                    local stat = fio.lstat(file)
                    if stat and ((name == "src" or name == "assets") or stat:is_reg()) then
                        visit(file, "/client/" .. name)
                    end
                end
            end
            local service = project_dir .. "/server/src"
            if directory_exists(service) and directory_exists(service .. "/core") then
                paths["/server/"] = project_dir .. "/server"
                paths["/server/src/"] = service
                paths["/server/src/core/"] = service .. "/core"
                table.insert(entries, "/server/")
                table.insert(entries, "/server/src/")
                table.insert(entries, "/server/src/core/")
                for _, path in ipairs(core_sources) do
                    local file = project_dir .. path
                    local stat = fio.lstat(file)
                    if stat and stat:is_reg() then
                        visit(file, path)
                    end
                end
            end
        end
    else
        visit(assert(directory))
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

-- 已索引的单文件操作只复核路径上的目录及文件，仍然拒绝符号链接。
local function indexed_file(path)
    local file = path:sub(2)
    for name in file:gmatch("[^/]+") do
        if name == "." or name == ".." or hidden(name) then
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

local function snapshot_version(entries, stamps)
    local hashes = {}
    for i, path in ipairs(entries) do
        hashes[i] = path .. ":" .. (stamps[path] or "")
    end
    return digest.sha256_hex(table.concat(hashes, "\n"))
end

return {
    core_sources = core_sources,
    template_roots = { "/templates/ui/", "/templates/backend/", "/templates/config/" },
    hidden = hidden,
    template_script = function(path)
        return path:match("^/templates/backend/.+%.lua$")
            or path:match("^/templates/config/.+%.lua$")
    end,
    scan = scan,
    read = read,
    indexed_file = indexed_file,
    stamp = file_stamp,
    version = snapshot_version,
}
