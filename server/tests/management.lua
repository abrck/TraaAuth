local apps = require("apps")
local function manage(op, fields)
    fields.op = op
    local result, status, reason = apps.handle(fields, fields.id)
    assert(result, tostring(status) .. " " .. tostring(reason))
    return result
end
local opts = {
    description = "",
    free_mode = false,
    verify_device = true,
    session_timeout = 120,
    -- 本套件只验证更新通知的投递，大间隔避免 push 在 1 秒窗口后先返回 verify。
    verify_interval = 30,
    unbind_policy = "add",
    unbind_hours = 8,
    auto_update = true,
    version = "2.0",
    update_url = "https://example.test/update",
}
for _, interval in ipairs({ 0, false, 1.5, 120 }) do
    local invalid = table.copy(opts)
    invalid.verify_interval = interval
    local result, code =
        apps.handle({ op = "create", name = "Invalid settings", settings = invalid })
    assert(not result and code == 400)
end
local app = manage("create", { name = "Integration", settings = opts })
local function invoke(action, input)
    return apps.handle({
        op = "invoke",
        id = app.id,
        revision = app.revision,
        action = action,
        input = input or {},
    }, app.id)
end
local function checked(action, input)
    local result, status, reason = invoke(action, input)
    assert(result, action .. " " .. tostring(status) .. " " .. tostring(reason))
    return result
end
for _, action in ipairs({ "preview_license", "edit_license" }) do
    for _, id in ipairs({ "invalid", string.rep("0", 64) }) do
        local result, status, reason = invoke(action, { id = id, note = "sample" })
        assert(not result and status == 404 and reason == "卡密不存在")
    end
end
local here = { ip = "192.0.2.10" }
local away = { ip = "2001:db8::2" }
local function public(action, input, client, session)
    return apps.public(app.id, action, input, client or here, session)
end
local one = checked("issue", {
    length = 8,
    prefix = "P-",
    charset = "digits",
    hours = 24,
    max_devices = 2,
    max_sessions = 3,
    unbinds = 1,
})
assert(one.key:match("^P%-%d%d%d%d%d%d$"))
for _, length in ipairs({ 7, 65 }) do
    local result, status, reason = invoke("issue", { length = length })
    assert(not result and status == 400 and reason == "卡密长度需为 8–64 的整数")
end
local custom = checked("issue", { length = 20, prefix = "QA-", charset = "upper", days = 7 })
local custom_login = assert(public("login", { key = custom.key, device = "old" }))
assert(public("logout", {}, here, custom_login.session))
local first = assert(public("login", { key = one.key, device = "a" }))
assert(first.valid_for == 120 and first.update == nil)
local second = assert(public("login", { key = one.key, device = "b" }, away))
local function check_update(login, client)
    local batch = assert(apps.push(app.id, login.session, client))
    assert(batch.type == "batch" and #batch.items == 1 and login.update == nil)
    local item = batch.items[1]
    assert(item.type == "notify" and item.id == nil and item.method == "update")
    assert(item.params.version == opts.version and item.params.url == opts.update_url)
    assert(not apps.push(app.id, login.session, client).items)
end
check_update(second, away)
check_update(first, here)
local function first_ip()
    return checked("licenses", { search = one.key }).items[1].first.ip
end
assert(first_ip() == here.ip)
-- 两个设备已绑定，第三个设备被设备上限拒绝（会话上限已放宽到 3，不会先命中并发限制）。
local capped, cap_status, cap_reason = public("login", { key = one.key, device = "c" })
assert(not capped and cap_status == 403 and cap_reason == "绑定设备数已达上限")
assert(public("unbind", {}, away, first.session).remaining == 0)
-- 解绑单个设备只断开该设备的会话，其他设备保持在线。
assert(apps.push(app.id, second.session, here))
assert(not apps.push(app.id, first.session, away))
local third = assert(public("login", { key = one.key, device = "c" }))
assert(math.abs(third.expires - first.expires - 8 * 3600) < 0.01)
local bound, bind_status, bind_reason = public("unbind", {}, here, third.session)
assert(not bound and bind_status == 403 and bind_reason == "剩余解绑次数不足")
checked("freeze", { id = one.id })
local frozen, frozen_status, frozen_reason = public("login", { key = one.key, device = "c" })
assert(not frozen and frozen_status == 403 and frozen_reason == "卡密已冻结")
assert(not apps.push(app.id, third.session, here))
checked("thaw", { id = one.id })
checked("edit_license", { id = one.id, adjust = "add", amount = 2, note = "test" })
checked("reset_first", { id = one.id })
local live = assert(public("login", { key = one.key, device = "c" }, away))
assert(first_ip() == away.ip)
assert(live.expires - first.expires >= 36000 - 0.01)
local sessions = checked("activity", { mode = "sessions" }).items
for _, row in ipairs(sessions) do
    assert(not row.slot and not row.digest and not row.session)
    if row.online then
        checked("disconnect", { id = row.id })
    end
end
assert(not apps.push(app.id, live.session, here))
do
    local saved = app
    local free = table.copy(opts)
    free.free_mode = true
    app = manage("create", { name = "Free updates", settings = free })
    local login = assert(public("login", { key = "", device = "free" }))
    check_update(login, here)
    assert(public("logout", {}, here, login.session))
    free.auto_update = false
    app = manage("create", { name = "Updates off", settings = free })
    login = assert(public("login", { key = "", device = "free" }))
    assert(login.update == nil and not apps.push(app.id, login.session, here).items)
    assert(public("logout", {}, here, login.session))
    app = saved
end
print(
    "8/16/20/64, device cap, first IP, cross-IP login and unbind, update, session check, "
        .. "self unbind, session end, freeze and time edit OK"
)
local data = {
    items = {
        { key = "ImportA" },
        { key = "ImportB" },
        { key = "ImportA" },
        {
            key = "Expired",
            expires = 100,
        },
    },
    days = 1,
}
local plan = checked("import_preview", data)
assert(plan.count == 2 and plan.skipped == 2)
local imported = checked("import_cards", data)
assert(imported.count == 2 and checked("import_cards", data).count == 0)
local max_length_key = string.rep("a", 64)
assert(checked("import_cards", { items = { { key = max_length_key } } }).count == 1)
assert(public("login", { key = max_length_key, device = "import-test" }))
print("Import preview, duplicate and expired skips, 64-character login OK")

do
    local clock = require("clock")
    local function read(card)
        local after
        repeat
            local page = checked("catalog", { after = after })
            for _, row in ipairs(page.items) do
                if row.id == card.id then
                    return row
                end
            end
            after = page.after
        until not after
        error("卡密未找到")
    end
    local function renew(card, hours)
        local input = { id = card.id, adjust = "add", amount = hours }
        local before = box.info.lsn
        local preview = checked("preview_license", input)
        assert(preview.changed and box.info.lsn == before)
        assert(checked("edit_license", input).changed == 1)
        local row = read(card)
        assert(
            row.days == preview.days
                and row.hours == preview.hours
                and row.expires == preview.expires
        )
        return row
    end
    local named = checked("issue", { key = "test-named-15", days = 5 })
    assert(
        named.key == "test-named-15"
            and read(named).unbinds == 1
            and read(named).origin == "generate"
    )
    local lsn = box.info.lsn
    local duplicate, code = invoke("issue", { key = named.key })
    assert(not duplicate and code == 409 and box.info.lsn == lsn)
    local many, many_status, many_reason = invoke("issue_many", { key = "single-only", count = 2 })
    assert(not many and many_status == 400 and many_reason == "指定卡密只能发一张")
    for _, key in ipairs({ "", "bad key", "bad,key", string.rep("x", 129) }) do
        local result, status, reason = invoke("issue", { key = key })
        assert(
            not result
                and status == 400
                and reason
                    == "卡密须为 1–128 字节，不能包含空白、逗号或控制字符"
        )
        local preview, err_code, message = invoke("import_preview", { items = { { key = key } } })
        assert(
            not preview
                and err_code == 400
                and message
                    == "卡密须为 1–128 字节，不能包含空白、逗号或控制字符"
        )
    end
    assert(checked("revoke", { id = named.id }).changed == 1)
    local monthly = checked("issue", { days = 30, unbinds = 0 })
    local login = assert(public("login", { key = monthly.key, device = "a" }))
    local session = login.session
    local before = box.info.lsn
    assert(
        checked(
            "edit_license",
            { id = monthly.id, adjust = "keep", max_devices = 1, unbinds = 0, note = "" }
        ).changed == 0
    )
    assert(box.info.lsn == before and read(monthly).sessions == 1)
    assert(checked("edit_license", { id = monthly.id, note = "retained" }).changed == 1)
    assert(apps.push(app.id, session, here) and read(monthly).note == "retained")
    local row = renew(monthly, 24)
    assert(row.days == 30 and not row.hours and row.bound == 1 and row.sessions == 1)
    assert(
        math.abs(row.expires - login.expires - 86400) < 0.01 and apps.push(app.id, session, here)
    )
    -- 缩短、重设或修改会话上限会结束该卡当前会话：先预览再写库，会话清零后原会话失效。
    local cut = { id = monthly.id, adjust = "subtract", amount = 1 }
    assert(checked("preview_license", cut).invalidate)
    assert(checked("edit_license", cut).changed == 1)
    assert(read(monthly).sessions == 0 and not apps.push(app.id, session, here))
    assert(checked("preview_license", { id = monthly.id, max_sessions = 3 }).invalidate)
    assert(checked("edit_license", { id = monthly.id, max_sessions = 3 }).changed == 1)
    assert(checked("preview_license", { id = monthly.id, adjust = "set", amount = 48 }).invalidate)
    assert(checked("edit_license", { id = monthly.id, adjust = "set", amount = 48 }).changed == 1)
    checked("ban", { id = monthly.id })
    assert(
        not apps.push(app.id, session, here)
            and not public("login", { key = monthly.key, device = "a" })
    )
    local unused = checked("issue", { days = 30 })
    assert(renew(unused, 24).days == 31 and not read(unused).activated)
    local short = checked("issue", { days = 5 })
    assert(renew(short, 2).hours == 122)
    local permanent = checked("issue")
    local forever_result, forever_status, forever_reason =
        invoke("edit_license", { id = permanent.id, adjust = "add", amount = 24 })
    assert(
        not forever_result
            and forever_status == 400
            and forever_reason == "永久卡请先设置时长"
    )
    local invalid, invalid_status, invalid_reason =
        invoke("edit_license", { id = monthly.id, adjust = "permanent" })
    assert(
        not invalid
            and invalid_status == 400
            and invalid_reason == "调整小时数需为 1–876000 的整数"
    )
    local forever = assert(public("login", { key = permanent.key, device = "a" }))
    assert(not forever.expires and public("logout", {}, here, forever.session))
    local past = math.floor(clock.time()) - 3600
    local batch = {
        days = 1,
        max_devices = 1,
        unbinds = 0,
        include_expired = true,
        items = {
            { key = unused.key },
            { key = "ExamplePast", days = 30, expires = past, max_devices = 3, unbinds = 2 },
            { key = "ExampleForever", permanent = true },
            { key = "ExampleFixed", fixed = true, expires = past + 7200 },
        },
    }
    before = box.info.lsn
    local preview = checked("import_preview", batch)
    assert(box.info.lsn == before and preview.plan:match("^([01]+):[0-9a-f]+$") == "0111")
    batch.plan = "1111"
    local failed, status = invoke("import_cards", batch)
    assert(not failed and status == 409 and box.info.lsn == before)
    batch.plan = preview.plan
    assert(checked("import_cards", batch).count == 3)
    local expired = checked("licenses", { search = "ExamplePast" }).items[1]
    assert(expired.status == "expired" and expired.max_devices == 3 and expired.unbinds == 2)
    local extended = renew(expired, 24)
    assert(extended.days == 30 and extended.expires == past + 86400 and extended.status == "active")
    local fixed = checked("licenses", { search = "ExampleFixed" }).items[1]
    assert(not fixed.days and not fixed.hours and renew(fixed, 1).expires == past + 10800)
    assert(not checked("licenses", { search = "ExampleForever" }).items[1].days)
    print(
        "Unchanged, note, session check, ban, renewal preview, unused, active, expired, "
            .. "permanent, custom, fixed expiry and import conflict OK"
    )
end

-- 解绑前两个入口的提示，应与同一软件实际执行的策略一致。
do
    local original = app
    app = manage("create", { name = "Unbind", settings = opts })
    local function verify(policy, days, effect, delta)
        opts.unbind_policy = policy
        app = manage(
            "edit",
            { id = app.id, revision = app.revision, name = "Unbind", settings = opts }
        )
        local card =
            checked("issue", { days = days, max_devices = 2, max_sessions = 2, unbinds = 2 })
        local function read()
            return checked("licenses", { search = card.key }).items[1]
        end
        local login = assert(public("login", { key = card.key, device = "one" }))
        local other = assert(public("login", { key = card.key, device = "two" }))
        local device
        for _, row in ipairs(checked("devices").items) do
            if row.license == card.id then
                device = row
            end
        end
        assert(device.uses == 1)
        assert(device.unbind_effect == effect and read().unbind_effect == effect)
        checked("unbind", { id = card.id, device = device.device })
        local after = read()
        local alive = 0
        if apps.push(app.id, login.session, here) then
            alive = alive + 1
        end
        if apps.push(app.id, other.session, here) then
            alive = alive + 1
        end
        if policy == "reset" then
            assert(after.sessions == 0 and alive == 0 and after.unbinds == 2)
        else
            assert(after.sessions == 1 and alive == 1 and after.unbinds == 2)
        end
        if policy == "reset" then
            assert(
                after.bound == 0 and not after.activated and not after.first and not after.expires
            )
        else
            assert(after.bound == 1 and after.activated and after.first)
            if days then
                local diff = after.expires - login.expires
                assert(math.abs(diff - delta) < 0.01, policy .. " delta " .. diff)
            else
                assert(not after.expires)
            end
        end
    end
    verify("clear", 30, "有效期不变。", 0)
    verify("subtract", 30, "有效期将扣减8 小时。", -28800)
    verify("reset", 30, "将重置为未激活，清除全部绑定和首次绑定记录。")
    verify("add", nil, "有效期不变。")
    verify("add", 30, "有效期将增加8 小时。", 28800)
    app = original
    print(
        "Unbind clear, subtract, reset, permanent and add: prompts, sessions, devices, expiry and allowance OK"
    )
end

-- 设备列表超过一页时，服务端返回的游标必须能原样续读第二页。
do
    local original = app
    app = manage("create", { name = "Device pages", settings = opts })
    for i = 1, 21 do
        local card = checked("issue", { days = 30 })
        assert(public("login", { key = card.key, device = "page-" .. i }))
    end
    local cursor, seen = nil, 0
    repeat
        local page = checked("devices", { after = cursor })
        assert(#page.items > 0)
        seen = seen + #page.items
        cursor = page.after
    until not cursor
    assert(seen == 21)
    local page = checked("licenses", { status = "active", limit = 7 })
    local last, count = "", 0
    while true do
        assert(#page.items == 7)
        for _, card in ipairs(page.items) do
            assert(card.id > last and card.status == "active")
            last, count = card.id, count + 1
        end
        if not page.after then
            break
        end
        assert(page.after == last)
        page = checked("licenses", { status = "active", limit = 7, after = page.after })
    end
    assert(count == 21)
    app = original
    print("Device list cursor: two pages, 21 rows without gaps OK")
end

opts.verify_interval = 2
app =
    manage("edit", { id = app.id, revision = app.revision, name = "Integration", settings = opts })
assert(public("login", { key = max_length_key, device = "import-test" }).valid_for == 120)
-- 同一批备注在 JSON 中转义后会超过结果上限，游标需从最后一条已返回的记录继续。
do
    app = manage("create", { name = "Escaped notes" })
    for _ = 1, 4 do
        checked("issue_many", { count = 10, note = string.rep(string.char(1), 512) })
    end
    local count, after, last = 0, nil, ""
    repeat
        local page = checked("catalog", { after = after })
        assert(#page.items > 0 and #page.items < 40)
        for _, card in ipairs(page.items) do
            assert(card.id > last and #card.note == 512)
            last = card.id
            count = count + 1
        end
        after = page.after
        assert(not after or after == last)
    until not after
    assert(count == 40)
end

local function check_sessions(expected, escaped)
    local cursor, last, seen, pages = nil, "", 0, 0
    repeat
        local page = checked("activity", { mode = "sessions", after = cursor })
        assert(#require("json").encode(page) <= 65536)
        if escaped then
            assert(#page.items < 80)
        end
        for _, session in ipairs(page.items) do
            assert(
                session.online
                    and session.id > last
                    and not session.challenge
                    and not session.digest
            )
            if escaped then
                assert(session.ip == escaped)
            end
            last = session.id
            seen = seen + 1
        end
        pages = pages + 1
        cursor = page.after
        assert(not cursor or cursor == "recent:" .. last)
    until not cursor
    assert(seen == expected)
    return pages
end

-- 同批活跃卡仅需一次概览请求，目录仍按响应大小分页。
do
    app = manage("create", { name = "Online batch" })
    local batch = checked("issue_many", { count = 100, days = 30, max_devices = 1 }).items
    for _, item in ipairs(batch) do
        assert(public("login", { key = item.key, device = "test" }))
    end
    check_sessions(100)
    -- 单卡查询必须找全关联的记录，不能拿同名设备替代卡密身份。
    for _, mode in ipairs({ "sessions", "audit" }) do
        local id, pages, count, after = batch[100].id, 0, 0
        repeat
            local page = checked("activity", { mode = mode, license = id, after = after })
            assert(page.license == id)
            for _, row in ipairs(page.items) do
                assert(row.license == id)
                count = count + 1
            end
            pages, after = pages + 1, page.after
        until not after
        assert(count == 1 and pages == 1)
        print("One of 100, " .. mode .. " requests", pages)
    end
    local stats = checked("overview", { offset = 480 })
    local today = stats.today
    assert(stats.start_day == today - 6 and stats.end_day == today and #stats.created == 7)
    local month = checked("overview", { offset = 480, start_day = today - 29, end_day = today })
    assert(#month.created == 30 and #month.activated == 30 and month.offset == 480)
    assert(month.created[30] == 100 and month.activated[30] == 100)
    local past = checked("overview", { offset = 480, start_day = today - 8, end_day = today - 8 })
    assert(#past.created == 1 and past.created[1] == 0 and past.activated[1] == 0)
    assert(past.status.active == 100 and past.sessions == 100 and past.activated_count == 100)
    local year = checked("overview", { offset = 480, start_day = today - 365, end_day = today })
    assert(#year.created == 366 and #year.activated == 366)
    for _, input in ipairs({
        { start_day = today },
        { end_day = today },
        { start_day = today - 1, end_day = today - 2 },
        { start_day = today - 366, end_day = today, offset = 480 },
        { start_day = today, end_day = today + 1, offset = 480 },
        { start_day = false, end_day = today },
        { start_day = today - 1.5, end_day = today },
        { offset = false },
    }) do
        local result, code = invoke("overview", input)
        assert(not result and code == 400)
    end
    print("Overview: 1/7/30/366 days, current totals and range validation OK")
    -- 日界桶独立校验：把卡密创建时间固定到 UTC 23:59，offset 必须改变所在日桶，
    -- 而不是由响应中的 today 自证。
    do
        local clock = require("clock")
        local boundary = manage("create", { name = "Day boundary" })
        local card = assert(apps.handle({
            op = "invoke",
            id = boundary.id,
            revision = boundary.revision,
            action = "issue",
            input = {},
        }, boundary.id))
        local records = require("core.data").open(boundary.id, clock.time())
        local record = assert(records.get("license:" .. card.id))
        local utc_today = math.floor(clock.time() / 86400)
        record.created = utc_today * 86400 - 60
        records.set("license:" .. card.id, record)
        local function position(offset)
            local today = math.floor((clock.time() + offset * 60) / 86400)
            local result = assert(apps.handle({
                op = "invoke",
                id = boundary.id,
                revision = boundary.revision,
                action = "overview",
                input = { offset = offset, start_day = today - 9, end_day = today },
            }, boundary.id))
            assert(result.today == today and result.start_day == today - 9 and #result.created == 10)
            local day = math.floor((record.created + offset * 60) / 86400)
            assert(day >= today - 9 and day <= today)
            local index = day - (today - 9) + 1
            for i = 1, 10 do
                assert(
                    result.created[i] == (i == index and 1 or 0),
                    "offset " .. offset .. " 第 " .. i .. " 日"
                )
            end
            return day
        end
        local utc = position(0)
        assert(utc == utc_today - 1)
        assert(position(-840) == utc, "UTC-14 时 23:59 UTC 仍属于同一日")
        assert(position(840) == utc + 1, "UTC+14 时 23:59 UTC 应落入下一日")
        print("Day boundary bucketing follows the offset independent of the server timezone")
    end
    for _, action in ipairs({ "overview", "catalog" }) do
        local after, online = nil, 0
        repeat
            local page = checked(action, { after = after })
            if page.items then
                for _, card in ipairs(page.items) do
                    online = online + card.sessions
                end
            else
                assert(not page.after and page.activated_count == 100 and page.status.active == 100)
                online = online + page.sessions
            end
            after = page.after
        until not after
        assert(online == 100)
    end
end

-- 代理提供的地址经 JSON 转义后可能变长，不能把未返回的批次跳过去。
do
    app = manage("create", { name = "Session sizes" })
    local client = { ip = string.rep(string.char(1), 64) }
    for i = 1, 81 do
        local card = checked("issue", { key = string.rep('"', 124) .. tostring(i), days = 30 })
        assert(public("login", { key = card.key, device = "test" }, client))
    end
    check_sessions(81, client.ip)
    print("Session pagination: 100 ordinary and 81 escaped rows, no gaps or duplicates OK")
end

app = manage("create", { name = "Batch" })
local all = {}
local fiber = require("fiber")
for _ = 1, 100 do
    fiber.yield()
    local result = checked("issue_many", { count = 100 })
    for _, v in ipairs(result.items) do
        assert(#v.key == 16 and not all[v.key])
        all[v.key] = true
    end
end
local cursor, count = nil, 0
repeat
    fiber.yield()
    local result = checked("catalog", { after = cursor })
    count = count + #result.items
    cursor = result.after
until not cursor
assert(count == 10000)
print("100 batches of 100 unique keys, 10000 rows read back via cursor OK")

local pages, total = 0, 0
repeat
    fiber.yield()
    local page = checked("overview", { after = cursor })
    pages, total, cursor = pages + 1, total + page.status.unused, page.after
until not cursor
assert(total == 10000 and pages == 25)
print("Overview, 10000 unused cards, requests", pages)

-- 搜索必须越过前 20 条扫描后续页，不能误报无匹配。
do
    local batch_app = app
    app = manage("create", { name = "Search pages" })
    local keys = {}
    for _ = 1, 5 do
        fiber.yield()
        local res = checked("issue_many", { count = 5, note = "page-search" })
        for _, v in ipairs(res.items) do
            keys[#keys + 1] = v.key
        end
    end
    assert(#keys == 25)
    local found_last = checked("licenses", { search = keys[25] })
    assert(#found_last.items == 1 and found_last.items[1].key == keys[25])
    local found_mid = checked("licenses", { search = keys[22] })
    assert(#found_mid.items == 1 and found_mid.items[1].key == keys[22])
    app = batch_app
    print("Card search finds matches past the first 20 cards: OK")
end

-- 清空可选项须回落到项目默认值，不能把 null 写入配置。测试直接传入 box.NULL 模拟 JSON null。
do
    local batch_app = app
    app = manage("create", {
        name = "Clear settings",
        settings = {
            description = "clear",
            free_mode = false,
            verify_device = true,
            session_timeout = 120,
            verify_interval = 20,
            unbind_policy = "add",
            unbind_hours = 8,
            auto_update = false,
            version = "",
            update_url = "",
        },
    })
    app = manage("edit", {
        id = app.id,
        revision = app.revision,
        name = app.name,
        settings = {
            verify_interval = box.NULL,
            session_timeout = box.NULL,
            unbind_hours = box.NULL,
        },
    })
    assert(app.settings.verify_interval == nil)
    assert(app.settings.session_timeout == nil)
    assert(app.settings.unbind_hours == 1)
    app = batch_app
    print("Clearing optional settings resets defaults: OK")
end
