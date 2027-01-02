-- Tarantool space / index 统一声明校验与共享序列化元表工具。
local schema = {}

local SEQ_MT = { __serialize = "seq" }
local MAP_MT = { __serialize = "map" }

function schema.seq()
    return setmetatable({}, SEQ_MT)
end

function schema.map()
    return setmetatable({}, MAP_MT)
end

function schema.assert_space(name, opts)
    local space = box.space[name]
    if not space then
        return nil
    end
    local unsupported = "不支持此 " .. name .. " 格式，请使用原版本打开备份"
    local engine = opts.engine or "memtx"
    local temporary = opts.temporary == true
    assert(space.engine == engine and space.temporary == temporary, unsupported)

    local format = opts.format
    local saved = space:format()
    assert(#saved == #format, unsupported)
    for i, field in ipairs(format) do
        assert(saved[i].name == field.name and saved[i].type == field.type, unsupported)
    end

    for _, spec in ipairs(opts.indexes or {}) do
        local idx = space.index[spec.name]
        assert(idx ~= nil, unsupported)
        if spec.unique ~= nil then
            assert(idx.unique == spec.unique, unsupported)
        end
        assert(#idx.parts == #spec.parts, unsupported)
        for i, part in ipairs(spec.parts) do
            assert(idx.parts[i].fieldno == part[1] and idx.parts[i].type == part[2], unsupported)
        end
    end
    return space
end

-- 单一事实源建表与校验：已存在时校验格式与索引，不存在时自动创建；返回 space, existed。
function schema.ensure_space(name, opts)
    local existing = schema.assert_space(name, opts)
    if existing then
        return existing, true
    end
    local space = box.schema.space.create(name, {
        engine = opts.engine or "memtx",
        temporary = opts.temporary == true,
        format = opts.format,
        if_not_exists = true,
    })
    for _, spec in ipairs(opts.indexes or {}) do
        space:create_index(spec.name, {
            parts = spec.parts,
            unique = spec.unique,
            if_not_exists = true,
        })
    end
    return space, false
end

-- 多表声明式建表：先全量校验所有已存在空间，避免某张表格式不兼容时留下半成品新表。
function schema.ensure_spaces(specs)
    for _, item in ipairs(specs) do
        schema.assert_space(item.name, item)
    end
    local spaces = {}
    for i, item in ipairs(specs) do
        spaces[i] = schema.ensure_space(item.name, item)
    end
    return unpack(spaces)
end

return schema
