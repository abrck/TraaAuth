local apps = require('apps')
local function manage(op, fields)
    fields.op = op
    local result,status,reason = apps.handle(fields)
    assert(result,tostring(status)..' '..tostring(reason))
    return result
end
local opts={description='',free_mode=false,verify_device=true,session_timeout=120,verify_interval=1,
    unbind_policy='add',unbind_hours=8,
    auto_update=true,version='2.0',update_url='https://example.test/update'}
for _, interval in ipairs({0, false, 1.5, 120}) do
    local invalid = table.copy(opts)
    invalid.verify_interval = interval
    local result, code = apps.handle{op='create', name='Invalid settings', settings=invalid}
    assert(not result and code == 400)
end
local app=manage('create',{name='Integration',settings=opts})
local function invoke(action,input)
    return apps.handle({op='invoke',id=app.id,revision=app.revision,action=action,input=input or {}})
end
local function checked(action,input)
    local result,status,reason=invoke(action,input)
    assert(result,action..' '..tostring(status)..' '..tostring(reason))
    return result
end
for _, action in ipairs({'preview_license', 'edit_license'}) do
    for _, id in ipairs({'invalid', string.rep('0', 64)}) do
        local result, status, reason = invoke(action, {id=id, note='sample'})
        assert(not result and status == 404 and reason == '卡密不存在')
    end
end
local here={ip='192.0.2.10'}
local away={ip='2001:db8::2'}
local function public(action, input, client) return apps.public(app.id,action,input,client or here) end
local one=checked('issue',{length=8,prefix='P-',charset='digits',hours=24,max_devices=2,unbinds=1})
assert(one.key:match('^P%-%d%d%d%d%d%d$'))
assert(not invoke('issue',{length=7}) and not invoke('issue',{length=65}))
local custom=checked('issue',{length=20,prefix='QA-',charset='upper',days=7})
local custom_login=assert(public('login',{key=custom.key,device='old'}))
assert(public('logout',{session=custom_login.session}))
local first=assert(public('login',{key=one.key,device='a'}))
assert(first.valid_for==120 and first.update.version=='2.0')
local second=assert(public('login',{key=one.key,device='b'},away))
local function first_ip()
    return checked('licenses',{search=one.key}).items[1].first.ip
end
assert(first_ip()==here.ip)
assert(not public('login',{key=one.key,device='c'}))
assert(public('unbind',{session=first.session},away).remaining==0)
assert(not public('poll',{session=second.session}))
local third=assert(public('login',{key=one.key,device='c'}))
assert(math.abs(third.expires-first.expires-8*3600)<0.01)
assert(not public('unbind',{session=third.session}))
checked('freeze',{id=one.id})
assert(not public('login',{key=one.key,device='c'}))
assert(not public('poll',{session=third.session}))
checked('thaw',{id=one.id})
checked('edit_license',{id=one.id,adjust='add',amount=2,note='test'})
checked('reset_first',{id=one.id})
local live=assert(public('login',{key=one.key,device='c'},away))
assert(first_ip()==away.ip)
assert(live.expires-first.expires>=36000-0.01)
local sessions=checked('activity',{mode='sessions'}).items
for _,row in ipairs(sessions) do
    assert(not row.slot and not row.digest and not row.session)
    if row.online then checked('disconnect',{id=row.id}) end
end
assert(not public('poll',{session=live.session}))
print('8/16/20/64, device cap, first IP, cross-IP login and unbind, update, poll, self unbind, session end, freeze and time edit OK')
local data={items={{key='ImportA'},{key='ImportB'},{key='ImportA'},{key='Expired',expires=100}},days=1}
local plan=checked('import_preview',data)
assert(plan.count==2 and plan.skipped==2)
local imported=checked('import_cards',data)
assert(imported.count==2 and checked('import_cards',data).count==0)
local old=string.rep('a',64)
assert(checked('import_cards',{items={{key=old}}}).count==1)
assert(public('login',{key=old,device='legacy'}))
print('Import preview, duplicate and expired skips, legacy 64-character login OK')

do
    local clock = require('clock')
    local function read(card)
        for _,row in ipairs(checked('catalog').items) do if row.id==card.id then return row end end
        error('卡密未找到')
    end
    local function renew(card, hours)
        local input = {id=card.id,adjust='add',amount=hours}
        local before = box.info.lsn
        local preview = checked('preview_license',input)
        assert(preview.changed and box.info.lsn == before)
        assert(checked('edit_license',input).changed==1)
        local row = read(card)
        assert(row.days==preview.days and row.hours==preview.hours and row.expires==preview.expires)
        return row
    end
    local named = checked('issue',{key='test-named-15',days=5})
    assert(named.key=='test-named-15' and read(named).unbinds==1 and read(named).origin=='generate')
    local lsn = box.info.lsn
    local duplicate,code = invoke('issue',{key=named.key})
    assert(not duplicate and code==409 and box.info.lsn==lsn)
    assert(not invoke('issue_many',{key='single-only',count=2}))
    for _,key in ipairs({'', 'bad key', 'bad,key', string.rep('x',129)}) do
        assert(not invoke('issue',{key=key}) and not invoke('import_preview',{items={{key=key}}}))
    end
    assert(checked('revoke',{id=named.id}).changed==1)
    local monthly = checked('issue',{days=30,unbinds=0})
    local login = assert(public('login',{key=monthly.key,device='a'}))
    local session = {session=login.session}
    local before = box.info.lsn
    assert(checked('edit_license',{id=monthly.id,adjust='keep',max_devices=1,unbinds=0,note=''}).changed==0)
    assert(box.info.lsn==before and read(monthly).sessions==1)
    assert(checked('edit_license',{id=monthly.id,note='retained'}).changed==1)
    assert(public('poll',session) and read(monthly).note=='retained')
    local row = renew(monthly,24)
    assert(row.days==30 and not row.hours and row.bound==1 and row.sessions==1)
    assert(math.abs(row.expires-login.expires-86400)<0.01 and public('poll',session))
    checked('ban',{id=monthly.id})
    assert(not public('poll',session) and not public('login',{key=monthly.key,device='a'}))
    local unused = checked('issue',{days=30})
    assert(renew(unused,24).days==31 and not read(unused).activated)
    local custom = checked('issue',{days=5})
    assert(renew(custom,2).hours==122)
    local permanent = checked('issue')
    assert(not invoke('edit_license',{id=permanent.id,adjust='add',amount=24}))
    assert(not invoke('edit_license',{id=monthly.id,adjust='permanent'}))
    local forever = assert(public('login',{key=permanent.key,device='a'}))
    assert(not forever.expires and public('logout',{session=forever.session}))
    local past = math.floor(clock.time())-3600
    local batch = {days=1,max_devices=1,unbinds=0,include_expired=true,items={
        {key=unused.key}, {key='ExamplePast',days=30,expires=past,max_devices=3,unbinds=2},
        {key='ExampleForever',permanent=true}, {key='ExampleFixed',fixed=true,expires=past+7200},
    }}
    before = box.info.lsn
    local preview = checked('import_preview',batch)
    assert(box.info.lsn==before and preview.plan=='0111')
    batch.plan='1111'
    local failed,status=invoke('import_cards',batch)
    assert(not failed and status==409 and box.info.lsn==before)
    batch.plan=preview.plan
    assert(checked('import_cards',batch).count==3)
    local expired = checked('licenses',{search='ExamplePast'}).items[1]
    assert(expired.status=='expired' and expired.limit==3 and expired.unbinds==2)
    local extended = renew(expired,24)
    assert(extended.days==30 and extended.expires==past+86400 and extended.status=='active')
    local fixed = checked('licenses',{search='ExampleFixed'}).items[1]
    assert(not fixed.days and not fixed.hours and renew(fixed,1).expires==past+10800)
    assert(not checked('licenses',{search='ExampleForever'}).items[1].days)
    print('Unchanged, note, poll, ban, renewal preview, unused, active, expired, permanent, custom, fixed expiry and import conflict OK')
end

-- 解绑前两个入口的提示，应与同一软件实际执行的策略一致。
do
    local original = app
    app = manage('create',{name='Unbind',settings=opts})
    local function verify(policy, days, effect, delta)
        opts.unbind_policy = policy
        app = manage('edit',{id=app.id,revision=app.revision,name='Unbind',settings=opts})
        local card = checked('issue',{days=days,max_devices=2,unbinds=2})
        local function read() return checked('licenses',{search=card.key}).items[1] end
        local first = assert(public('login',{key=card.key,device='one'}))
        local other = assert(public('login',{key=card.key,device='two'}))
        local device
        for _, row in ipairs(checked('devices').items) do
            if row.license == card.id and row.primary then device = row end
        end
        assert(device.uses == 1 and device.limit == 2)
        assert(device.unbind_effect == effect and read().unbind_effect == effect)
        checked('unbind',{id=card.id,device=device.device})
        local after = read()
        assert(after.sessions == 0 and after.unbinds == 2)
        assert(not public('poll',{session=other.session}))
        if policy == 'reset' then
            assert(after.bound == 0 and not after.activated and not after.first and not after.expires)
        else
            assert(after.bound == 1 and after.activated and after.first)
            if days then
                local diff = after.expires - first.expires
                assert(math.abs(diff - delta) < 0.01, policy .. ' delta ' .. diff)
            else assert(not after.expires) end
        end
    end
    verify('clear', 30, '有效期不变。', 0)
    verify('subtract', 30, '有效期将扣减8 小时。', -28800)
    verify('reset', 30, '将重置为未激活，清除全部绑定和首次绑定记录。')
    verify('add', nil, '有效期不变。')
    verify('add', 30, '有效期将增加8 小时。', 28800)
    app = original
    print('Unbind clear, subtract, reset, permanent and add: prompts, sessions, devices, expiry and allowance OK')
end

opts.verify_interval=2
app=manage('edit',{id=app.id,revision=app.revision,name='Integration',settings=opts})
assert(public('login',{key=old,device='legacy'}).valid_for==120)
-- 同一批备注在 JSON 中转义后会超过结果上限，游标需从最后一条已返回的记录继续。
do
    app=manage('create',{name='Escaped notes'})
    for _=1,4 do checked('issue_many',{count=10,note=string.rep(string.char(1),512)}) end
    local count,after,last=0,nil,''
    repeat
        local page=checked('catalog',{after=after})
        assert(#page.items>0 and #page.items<40)
        for _,card in ipairs(page.items) do
            assert(card.id>last and #card.note==512)
            last=card.id
            count=count+1
        end
        after=page.after
        assert(not after or after==last)
    until not after
    assert(count==40)
end

local function check_sessions(expected, escaped)
    local cursor,last,seen,pages=nil,'',0,0
    repeat
        local page=checked('activity',{mode='sessions',after=cursor})
        assert(#require('json').encode(page)<=65536)
        if escaped then assert(#page.items<80) end
        for _,session in ipairs(page.items) do
            assert(session.online and session.id>last and not session.challenge and not session.digest)
            if escaped then assert(session.ip==escaped) end
            last=session.id
            seen=seen+1
        end
        pages=pages+1
        cursor=page.after
        assert(not cursor or cursor=='recent:'..last)
    until not cursor
    assert(seen==expected)
    return pages
end

-- 同批活跃卡仅需一次概览请求，目录仍按响应大小分页。
do
    app=manage('create',{name='Online batch'})
    for _,item in ipairs(checked('issue_many',{count=100,days=30,max_devices=1}).items) do
        assert(public('login',{key=item.key,device='test'}))
    end
    assert(check_sessions(100)==2)
    for _,action in ipairs({'overview','catalog'}) do
        local after,online=nil,0
        repeat
            local page=checked(action,{after=after})
            if page.items then
                for _,card in ipairs(page.items) do online=online+card.sessions end
            else
                assert(not page.after and page.activated_count==100 and page.status.active==100)
                online=online+page.sessions
            end
            after=page.after
        until not after
        assert(online==100)
    end
end

-- 代理提供的地址经 JSON 转义后可能变长，不能把未返回的批次跳过去。
do
    app=manage('create',{name='Session sizes'})
    local client={ip=string.rep(string.char(1),64)}
    for i=1,81 do
        local card=checked('issue',{key=string.rep('"',124)..tostring(i),days=30})
        assert(public('login',{key=card.key,device='test'},client))
    end
    check_sessions(81,client.ip)
    print('Session pagination: 100 ordinary and 81 escaped rows, no gaps or duplicates OK')
end

app=manage('create',{name='Batch'})
local all={}
local fiber=require("fiber")
for _=1,100 do
    fiber.yield()
    local result=checked('issue_many',{count=100})
    for _,v in ipairs(result.items) do assert(#v.key==16 and not all[v.key]);all[v.key]=true end
end
local cursor,count=nil,0
repeat
    fiber.yield()
    local result=checked('catalog',{after=cursor})
    count=count+#result.items
    cursor=result.after
until not cursor
assert(count==10000)
print('100 batches of 100 unique keys, 10000 rows read back via cursor OK')
