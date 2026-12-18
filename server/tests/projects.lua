local apps = require('apps')
local function execute(scope, op, args)
    args = args or {}
    args.op = op
    local result, status, reason = apps.handle(args, scope)
    assert(result, tostring(status)..' '..tostring(reason))
    return result
end
local alpha = execute(nil, 'create', {name='Alpha'})
local beta = execute(nil, 'create', {name='Beta'})
local function root(app) return '/resources/'..app.id..'/' end
local function inspect(app)
    local snap = execute(app.id, 'workspace')
    local n = 0
    for _, file in ipairs({'frontend/App.svelte','frontend/Overview.svelte','frontend/ActivityBar.svelte', 'frontend/Licenses.svelte','frontend/Sessions.svelte','backend/main.lua','backend/auth.lua','backend/calls.lua','config/settings.lua'}) do
        if snap.stamps[root(app)..file] then n=n+1 end
    end
    print(app.name..' project entries: '..n..'/9, shared UI in snapshot: '..tostring(snap.contents['/ui/src/App.svelte']~=nil))
    assert(n == 9 and snap.contents['/ui/src/App.svelte'] == nil)
    for _, path in ipairs(snap.entries) do assert(path:sub(1,#root(app)) == root(app)) end
    return snap
end
local a = inspect(alpha)
local b = inspect(beta)
do
    local shared = execute(nil, 'workspace')
    assert(shared.contents['/ui/src/App.svelte'])
    local same = execute(nil, 'workspace', {version=shared.version})
    assert(same.version == shared.version and not same.contents and not same.entries)
    local listing = execute(alpha.id, 'list')
    assert(#listing.apps == 1 and listing.apps[1].id == alpha.id and listing.software == alpha.id)
    assert(execute(nil, 'options').defaults)
    local _, wrong = apps.handle({op='options', id=beta.id}, alpha.id)
    assert(wrong == 403)
end
local main = root(alpha) .. 'backend/main.lua'
local current = execute(alpha.id, 'read_resource', { path = main }).text
local lsn = box.info.lsn
local same = execute(alpha.id, 'save_source', { path = main, source = current, expected = current })
assert(same.app.revision == alpha.revision and box.info.lsn == lsn)
assert(execute(alpha.id, 'workspace').version == a.version)
local _, stale = apps.handle({op='save_source', path=main, source=current, expected='stale'}, alpha.id)
assert(stale == 409)
print('Unchanged source retained version, revision and LSN, stale expected rejected')
-- 两个窗口等待 A 的同一次更新。B 独立等待，删除软件时立即结束等待。
do
    local fiber = require('fiber')
    local function subscribe(app, snap)
        local response = fiber.channel(1)
        fiber.create(function()
            local result, code = apps.handle({op='workspace', version=snap.version, incremental=true, watch=true}, app.id)
            response:put({ result=result, code=code })
        end)
        return response
    end
    local other = execute(nil, 'create', {name='Watch project'})
    local unmodified = execute(other.id, 'workspace')
    local first, second, third = subscribe(alpha, a), subscribe(alpha, a), subscribe(other, unmodified)
    fiber.yield()
    assert(first:is_empty() and second:is_empty() and third:is_empty())
    local path = root(alpha)..'frontend/Overview.svelte'
    local source = a.contents[path]..'\n'
    execute(alpha.id, 'save_source', {path=path, expected=a.contents[path], source=source})
    for _, response in ipairs({first, second}) do
        local update = assert(response:get(1)).result
        assert(update.delta and update.contents[path] == source and not update.contents[root(alpha)..'frontend/App.svelte'])
    end
    assert(third:is_empty())
    execute(other.id, 'delete', {id=other.id,revision=other.revision})
    assert(assert(third:get(1)).code == 404)
    a = execute(alpha.id, 'workspace')
    print('Both A listeners received only the changed module. Other project stayed asleep until deletion.')
end
do
    local function modify(path,transform)
        path = root(alpha)..path
        local old = execute(alpha.id,'read_resource',{path=path}).text
        local text = transform(old)
        assert(text ~= old)
        execute(alpha.id,'save_source',{path=path,expected=old,source=text})
    end
    modify('frontend/Overview.svelte',function(s) return (s:gsub('总卡密','Alpha 独立概览')) end)
    local delta = execute(alpha.id, 'workspace', { version = a.version, incremental = true })
    assert(delta.delta and delta.contents[root(alpha)..'frontend/Overview.svelte'])
    assert(not delta.contents[root(alpha)..'frontend/App.svelte'])
    modify('backend/auth.lua',function(s) return (s:gsub('请输入卡密','Alpha 自定义规则')) end)
    local _,as,ae=apps.public(alpha.id,'login',{}, {})
    local _,bs,be=apps.public(beta.id,'login',{}, {})
    assert(as==403 and bs==403 and ae=='Alpha 自定义规则' and be=='请输入卡密')
    assert(execute(alpha.id,'workspace').contents[root(alpha)..'frontend/Overview.svelte']:find('Alpha 独立概览'))
    local same=execute(beta.id,'workspace',{version=b.version})
    assert(not same.entries and same.version == b.version)
    print('Alpha new UI and rule active, Beta version and rule unchanged')
    local ok,status=apps.handle({op='read_resource',path='/ui/src/App.svelte'},alpha.id)
    assert(not ok and status==403)
    print('Shared source inaccessible in software window')
    modify('config/settings.lua', function(s) return (s:gsub('session_timeout = 30', 'session_timeout = 120')) end)
    local function choose_interval(app)
        return apps.handle({op='edit', name=app.name, id=app.id, revision=app.revision,
            settings={description='',free_mode=false,verify_interval=45}},app.id)
    end
    local options = execute(alpha.id,'options',{id=alpha.id})
    assert(options.defaults.session_timeout == 120 and options.app.source == nil)
    alpha = assert(choose_interval(alpha))
    local unchanged, code = choose_interval(beta)
    assert(not unchanged and code == 400)
    local function issue(app)
        return apps.handle({op='invoke',action='issue',id=app.id,revision=app.revision,input={}},app.id)
    end
    local card = assert(issue(alpha))
    local login = assert(apps.public(alpha.id,'login',{key=card.key,device='projects-test'},{}))
    assert(login.valid_for == 120 and alpha.settings.verify_interval == 45)
    modify('config/policy.lua',function(s)
        return (s:gsub('local action = ctx.action',"local action = ctx.action\n    if action == 'issue' then ctx.reject(409, '暂停发卡') end"))
    end)
    local blocked, status, reason = issue(alpha)
    assert(not blocked and status == 409 and reason == '暂停发卡')
    assert(#assert(issue(beta)).key == 16)
    local policyPath = root(alpha)..'config/policy.lua'
    local saved = execute(alpha.id, 'read_resource', { path = policyPath }).text
    local rejected, bad = apps.handle({op='save_source',path=policyPath,expected=saved,source='return {}'},alpha.id)
    assert(not rejected and bad == 422)
    assert(execute(alpha.id,'read_resource',{path=policyPath}).text == saved)
    beta = execute(beta.id, 'enable', {id=beta.id,revision=beta.revision,enabled=false})
    local disabled, conflict = issue(beta)
    assert(not disabled and conflict == 409)
    print('Independent defaults, live project policy, invalid save and disabled issuance verified')
end
-- 目录改名、删除和同名文件不能让下一个请求缺少启动依赖。
do
    local base = root(alpha)
    local function invalid_change(request)
        local version = execute(alpha.id, 'workspace').version
        local result, code = apps.handle(request, alpha.id)
        assert(not result and code == 422)
        assert(execute(alpha.id, 'workspace').version == version)
    end
    invalid_change({op='delete_source', path=base..'config/settings.lua'})
    invalid_change({op='move_source', path=base..'backend/auth.lua', parent=base, name='other.lua'})
    invalid_change({op='create_source', parent=base, name='auth.lua', folder=false})

    local folder = execute(alpha.id, 'create_source', {parent=base, name='custom', folder=true}).path
    local module = execute(alpha.id, 'create_source', {parent=folder, name='value.lua', folder=false}).path
    execute(alpha.id, 'save_source', {path=module, expected='', source="return 'custom'"})
    local draft = execute(alpha.id, 'create_source', {parent=base, name='draft.lua', folder=false}).path
    invalid_change({op='move_source', path=draft, parent=base, name='auth.lua'})
    local source = [[
        local override = require('backend.auth')
        local value = require('custom.value')
        override.login = function(ctx) ctx.reject(403, value) end
        return override
    ]]
    execute(alpha.id, 'save_source', {path=draft, expected='', source=source})
    local active = execute(alpha.id, 'move_source', {path=draft, parent=base, name='auth.lua'}).path
    invalid_change({op='move_source', path=folder, parent=base, name='relocated'})
    invalid_change({op='delete_source', path=folder})
    local _, status, message = apps.public(alpha.id, 'login', {}, {})
    assert(status == 403 and message == 'custom')
    execute(alpha.id, 'delete_source', {path=active})
    local moved = execute(alpha.id, 'move_source', {path=folder, parent=base, name='relocated'})
    execute(alpha.id, 'delete_source', {path=moved.path})
    local _, restored, reason = apps.public(alpha.id, 'login', {}, {})
    assert(restored == 403 and reason == 'Alpha 自定义规则')
    assert(execute(beta.id, 'workspace').version == b.version)
    print('Rejected broken Lua dependencies, allowed valid override, fallback and unused folder moves')
end
local auth = root(alpha)..'backend/auth.lua'
local current = execute(alpha.id,'read_resource',{path=auth}).text
for _, invalid in ipairs({'return {','error("module error")','return false'}) do
    local result, status = apps.handle({op='save_source', path=auth,expected=current,source=invalid},alpha.id)
    assert(not result and status==422)
    assert(execute(alpha.id,'read_resource',{path=auth}).text == current)
end
local _, status, reason = apps.public(alpha.id,'login',{}, {})
assert(status==403 and reason=='Alpha 自定义规则')
local entry = root(alpha)..'backend/main.lua'
local function refused(op, fields)
    fields.op = op
    local result, code = apps.handle(fields,alpha.id)
    assert(not result and code == 403)
end
refused('read_resource',{path=root(beta)..'frontend/App.svelte'})
refused('options',{id=beta.id})
refused('move_source',{path=auth,parent=root(beta),name='new.lua'})
refused('delete_source',{path=entry})
refused('delete_source',{path=root(alpha)..'frontend/'})
refused('save_source',{path='/templates/main.lua',source='return {}'})
do
    local template = '/ui/src/shared/workbench/MenuBar.svelte'
    local module = 'frontend/shared/workbench/MenuBar.svelte'
    local path = root(alpha)..module
    local source = assert(a.contents[path])
    assert(b.contents[root(beta)..module] == source)
    assert(a.contents[root(alpha)..'frontend/shared/editor/config.ts'])
    assert(a.contents[root(alpha)..'frontend/shared/theme.ts'])
    assert(not a.contents[root(alpha)..'frontend/shared/loader/compiler.ts'])
    execute(alpha.id, 'save_source', {path=path, expected=source, source=source..'<!-- Alpha -->'})
    local updated = source..'<!-- New -->'
    execute(nil, 'save_source', {path=template, expected=source, source=updated})
    local fresh = execute(nil, 'create', {name='New template'})
    assert(execute(fresh.id, 'workspace').contents[root(fresh)..module] == updated)
    assert(execute(alpha.id, 'workspace').contents[path] == source..'<!-- Alpha -->')
    assert(execute(beta.id, 'workspace').version == b.version)
    execute(nil, 'save_source', {path=template, expected=updated, source=source})
    execute(fresh.id, 'delete', {id=fresh.id, revision=fresh.revision})
    print('Shared UI copied per software, template changes apply only to new software')
end
-- 普通资源只在传输完成后发布，并且不能绕过项目范围、冲突检查和 Lua 试装。
do
    local digest = require('digest')
    local path = root(alpha)..'resources/image.bin'
    local block = string.rep('a\0', 128 * 1024)
    local function send(bytes, offset, transfer)
        return execute(alpha.id, 'import_resource', {path=path, size=#block+1, offset=offset,
            transfer=transfer, source=digest.base64_encode(bytes, {nowrap=true})})
    end
    local before = execute(alpha.id, 'workspace')
    local start = send(block, 0)
    assert(start.offset == #block and start.transfer)
    assert(execute(alpha.id, 'workspace').version == before.version)
    assert(send('b', #block, start.transfer).path == path)
    local downloaded = execute(alpha.id, 'read_resource', {path=path, binary=true})
    assert(digest.base64_decode(downloaded.source) == block..'b')
    refused('import_resource', {path=root(beta)..'resources/image.bin', source='', offset=0, size=0})
    local _, conflict = apps.handle({op='import_resource', path=path, source='', offset=0, size=0}, alpha.id)
    assert(conflict == 409)
    local snapshot = execute(alpha.id, 'workspace')
    local _, invalid = apps.handle({op='import_resource', path=auth, expected=snapshot.stamps[auth],
        source=digest.base64_encode('return {', {nowrap=true}), size=8, offset=0}, alpha.id)
    assert(invalid == 422 and snapshot.version == execute(alpha.id, 'workspace').version)
    print('Atomic import, binary download, software scope, conflicts and Lua validation verified')
end
local new = execute(alpha.id,'create_source',{parent=root(alpha)..'resources/',name='notes.txt',folder=false})
execute(alpha.id,'save_source',{path=new.path,source='Alpha',expected=''})
local doc = execute(alpha.id,'open',{id=alpha.id})
local edited = execute(alpha.id,'save',{id=alpha.id,revision=doc.revision,
    source=[[return function(ctx) return ctx.read_resource('resources/notes.txt') end]]})
assert(execute(alpha.id,'run',{id=alpha.id,input=''}).output == 'Alpha')
assert(execute(alpha.id,'read_resource',{path=entry}).text == execute(alpha.id,'open',{id=alpha.id}).source)
apps.load_projects()
assert(execute(alpha.id,'run',{id=alpha.id,input=''}).output == 'Alpha')
execute(alpha.id,'delete',{id=alpha.id,revision=edited.revision})
execute(beta.id,'delete',{id=beta.id,revision=beta.revision})
print('Invalid modules rejected, project reload, scoped resources and single main.lua verified')
