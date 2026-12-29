local digest = require("digest")
local fio = require("fio")
local utf8 = require("utf8")
local fiber = require("fiber")
local uuid = require("uuid")
local tree = require("core.tree")
local index = require("core.projects")
local files = require("core.files")
local uploads = {}
local transfer = {}

function transfer.cancel(id)
    local item = uploads[id]
    if item then
        uploads[id] = nil
        item.timer:cancel()
    end
end

-- 通过现有管理通道分块传输。每款软件只保留一个未完成的文件，半成品不进入工作区。
function transfer.receive(request, id)
    if not id then
        return nil, 403, "请先进入软件"
    end
    local path, size, offset = request.path, request.size, request.offset
    if type(path) ~= "string" then
        return nil, 400, "文件路径无效"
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
    if size > files.max_size then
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
        transfer.cancel(id)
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
        transfer.cancel(id)
        item = nil
    end
    if item then
        -- 空闲超时按最近一次接受的块重新计时，慢速大文件不会在上传中途突然过期。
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
        transfer.cancel(id)
        chunk = table.concat(item.parts)
    end
    local root = index.root(id)
    local paths = tree.scan(root:sub(2, -2))
    if not paths[parent] then
        return nil, 400, "请选择目录"
    end
    local file = paths[parent] .. "/" .. name
    local stat = fio.lstat(file)
    if
        (stat and (not stat:is_reg() or tree.stamp(stat) ~= request.expected))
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
    return files.replace(file, path, chunk)
end

return transfer
