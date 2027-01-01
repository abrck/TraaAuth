-- Tarantool space / index 格式启动校验公共工具，消除各存储模块重复样板。
local schema = {}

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
            assert(
                idx.parts[i].fieldno == part[1] and idx.parts[i].type == part[2],
                unsupported
            )
        end
    end
    return space
end

return schema
