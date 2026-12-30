local apps = require("apps")
local function manage(op, fields)
    local result, status, reason
    if op == "create" then
        result, status, reason = apps.create(fields.name, fields.settings)
    elseif op == "edit" then
        result, status, reason = apps.update(fields.id, fields)
    else
        error("unsupported op " .. tostring(op))
    end
    assert(result, tostring(status) .. " " .. tostring(reason))
    return result
end
local opts = {
    description = "",
    auth_mode = "key",
    session_timeout = 120,
    verify_interval = 30,
    unbind_policy = "add",
    unbind_hours = 8,
}
for _, interval in ipairs({ 0, false, 1.5, 120 }) do
    local invalid = table.copy(opts)
    invalid.verify_interval = interval
    local result, code = apps.create("Invalid settings", invalid)
    assert(not result and code == 400)
end
local app = manage("create", { name = "Integration", settings = opts })
local function invoke(action, input)
    return apps.invoke(app.id, action, input or {}, { revision = app.revision })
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
-- 新软件默认预置 4 种标准卡种（day/week/month/permanent），发卡必选卡种。
local seeded = checked("card_types", {})
assert(#seeded.items == 4)
local no_ct, no_ct_code = invoke("issue", {})
assert(not no_ct and no_ct_code == 400)

local ct_short = checked("save_card_type", {
    name = "8位双设备天卡",
    length = 8,
    prefix = "P-",
    hours = 24,
    max_devices = 2,
    unbinds = 1,
}).item
local one = checked("issue", { card_type_id = ct_short.id })
assert(one.key:match("^P%-[A-Z2-9]+$") and #one.key == 8)
for _, length in ipairs({ 7, 65 }) do
    local result, status, reason = invoke("save_card_type", { name = "BadLen" .. length, length = length })
    assert(not result and status == 400 and reason == "卡密长度需为 8–64 的整数")
end
local ct_qa = checked("save_card_type", {
    name = "QA周卡",
    length = 20,
    prefix = "QA-",
    hours = 168,
    max_devices = 1,
}).item
local custom = checked("issue", { card_type_id = ct_qa.id })
assert(custom.key:sub(1, 3) == "QA-" and #custom.key == 20)
local custom_login = assert(public("login", { key = custom.key, device = "old" }))
assert(public("logout", {}, here, custom_login.session))
local first = assert(public("login", { key = one.key, device = "a" }))
assert(first.valid_for == 120 and first.update == nil)
local second = assert(public("login", { key = one.key, device = "b" }, away))
assert(not apps.push(app.id, second.session, away).items)
assert(not apps.push(app.id, first.session, here).items)
local function first_ip()
    return checked("licenses", { search = one.key }).items[1].first.ip
end
assert(first_ip() == here.ip)
-- 两个设备均在线时，第三个设备触发同时在线设备数上限（409）；退出一个设备后，第三个新设备命中绑定设备上限（403）。
local capped_live, cap_live_status = public("login", { key = one.key, device = "c" })
assert(not capped_live and cap_live_status == 409)
assert(public("logout", {}, here, first.session))
local capped, cap_status, cap_reason = public("login", { key = one.key, device = "c" })
assert(not capped and cap_status == 403 and cap_reason == "绑定设备数已达上限")
first = assert(public("login", { key = one.key, device = "a" }))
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
local live = assert(public("login", { key = one.key, device = "c" }, away))
assert(first_ip() == here.ip)
assert(live.expires - first.expires >= 36000 - 0.01)
local sessions = checked("sessions", {}).items
for _, row in ipairs(sessions) do
    assert(not row.slot and not row.digest and not row.session)
    if row.online then
        checked("disconnect", { id = row.id })
    end
end
assert(not apps.push(app.id, live.session, here))
print(
    "8/16/20/64, device cap, first IP, cross-IP login and unbind, session check, "
        .. "self unbind, session end, freeze and time edit OK"
)
do
    local clock = require("clock")
    local function read(card)
        local page = checked("licenses", { search = card.id })
        assert(#page.items == 1 and page.items[1].id == card.id, "卡密未找到")
        return page.items[1]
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
    local named = checked("issue", { card_type_id = "week", key = "test-named-15" })
    assert(
        named.key == "test-named-15"
            and read(named).unbinds == 1
            and read(named).origin == "generate"
    )
    local lsn = box.info.lsn
    local duplicate, code = invoke("issue", { card_type_id = "week", key = named.key })
    assert(not duplicate and code == 409 and box.info.lsn == lsn)
    local many, many_status, many_reason =
        invoke("issue_many", { card_type_id = "week", key = "single-only", count = 2 })
    assert(not many and many_status == 400 and many_reason == "指定卡密只能发一张")
    for _, key in ipairs({ "bad key", "bad,key", string.rep("x", 129) }) do
        local result, status, reason = invoke("issue", { card_type_id = "week", key = key })
        assert(
            not result
                and status == 400
                and reason
                    == "卡密须为 1–128 字节，不能包含空白、逗号或控制字符"
        )
    end
    assert(checked("revoke", { id = named.id }).changed == 1)
    local ct_m0 = checked("save_card_type", {
        name = "无解绑月卡",
        hours = 720,
        max_devices = 1,
        unbinds = 0,
    }).item
    local monthly = checked("issue", { card_type_id = ct_m0.id })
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
    assert(row.hours == 720 and row.bound == 1 and row.sessions == 1)
    assert(
        math.abs(row.expires - login.expires - 86400) < 0.01 and apps.push(app.id, session, here)
    )
    -- 缩短、重设或修改设备上限会结束该卡当前会话：先预览再写库，会话清零后原会话失效。
    local cut = { id = monthly.id, adjust = "subtract", amount = 1 }
    assert(checked("preview_license", cut).invalidate)
    assert(checked("edit_license", cut).changed == 1)
    assert(read(monthly).sessions == 0 and not apps.push(app.id, session, here))
    assert(checked("preview_license", { id = monthly.id, max_devices = 3 }).invalidate)
    assert(checked("edit_license", { id = monthly.id, max_devices = 3 }).changed == 1)
    assert(checked("preview_license", { id = monthly.id, adjust = "set", amount = 48 }).invalidate)
    assert(checked("edit_license", { id = monthly.id, adjust = "set", amount = 48 }).changed == 1)
    checked("ban", { id = monthly.id })
    assert(
        not apps.push(app.id, session, here)
            and not public("login", { key = monthly.key, device = "a" })
    )
    local unused = checked("issue", { card_type_id = "month" })
    assert(renew(unused, 24).hours == 744 and not read(unused).activated)
    local short = checked("issue", { card_type_id = "week" })
    assert(renew(short, 2).hours == 170)
    local permanent = checked("issue", { card_type_id = "permanent" })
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
    local expired_card = checked("issue", { card_type_id = "month" })
    local records = require("core.data").open(app.id, clock.time())
    local rec = assert(records.get("license:" .. expired_card.id))
    rec.activated = past - 86400
    rec.expires = past
    records.set("license:" .. expired_card.id, rec)
    local expired = checked("licenses", { search = expired_card.id }).items[1]
    assert(expired.status == "expired")
    local extended = renew(expired_card, 24)
    assert(extended.expires == past + 86400 and extended.status == "active")
    print(
        "Unchanged, note, session check, ban, renewal preview, unused, active, expired, "
            .. "and permanent edit OK"
    )
end

-- 解绑前两个入口的提示，应与同一软件实际执行的策略一致。
do
    local original = app
    app = manage("create", { name = "Unbind", settings = opts })
    local ct_timed2 = checked("save_card_type", {
        name = "双设备月卡",
        hours = 720,
        max_devices = 2,
        unbinds = 2,
    }).item
    local ct_perm2 = checked("save_card_type", {
        name = "双设备永久卡",
        max_devices = 2,
        unbinds = 2,
    }).item
    local ct_cool = checked("save_card_type", {
        name = "冷却测试卡",
        hours = 720,
        max_devices = 1,
        unbinds = 3,
    }).item
    local function verify(policy, days, effect, delta)
        opts.unbind_policy = policy
        app = manage(
            "edit",
            { id = app.id, revision = app.revision, name = "Unbind", settings = opts }
        )
        local card = checked("issue", { card_type_id = days and ct_timed2.id or ct_perm2.id })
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
    -- 验证自助换绑冷却期
    opts.unbind_policy = "clear"
    opts.unbind_cooldown_hours = 24
    app = manage(
        "edit",
        { id = app.id, revision = app.revision, name = "Unbind", settings = opts }
    )
    local cool_card = checked("issue", { card_type_id = ct_cool.id })
    local cool_s1 = assert(public("login", { key = cool_card.key, device = "d1" }))
    assert(public("unbind", {}, here, cool_s1.session).remaining == 2)
    local cool_s2 = assert(public("login", { key = cool_card.key, device = "d2" }))
    local cool_res, cool_status, cool_reason = public("unbind", {}, here, cool_s2.session)
    assert(not cool_res and cool_status == 403 and cool_reason:find("冷却", 1, true))
    opts.unbind_cooldown_hours = 0
    app = original
    print(
        "Unbind clear, subtract, reset, permanent, add and cooldown: "
            .. "prompts, sessions, devices, expiry and allowance OK"
    )
end

-- 设备列表超过一页时，服务端返回的游标必须能原样续读第二页。
do
    local original = app
    app = manage("create", { name = "Device pages", settings = opts })
    for i = 1, 21 do
        local card = checked("issue", { card_type_id = "month" })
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
local verify_card = checked("issue", { card_type_id = "permanent" })
local verify_login = assert(public("login", { key = verify_card.key, device = "import-test" }))
assert(verify_login.valid_for == 120)
-- 同一批备注在 JSON 中转义后会超过结果上限，游标需从最后一条已返回的记录继续。
do
    app = manage("create", { name = "Escaped notes" })
    for _ = 1, 4 do
        checked("issue_many", { card_type_id = "permanent", count = 10, note = string.rep(string.char(1), 512) })
    end
    local count, after, last = 0, nil, ""
    repeat
        local page = checked("licenses", { after = after, limit = 20 })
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
        local page = checked("sessions", { after = cursor })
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

-- 同批活跃卡仅需一次 dashboard 增量请求即可完成统计。
do
    app = manage("create", { name = "Online batch" })
    local batch = checked("issue_many", { card_type_id = "month", count = 100 }).items
    for _, item in ipairs(batch) do
        assert(public("login", { key = item.key, device = "test" }))
    end
    check_sessions(100)
    local sid, spages, scount, safter = batch[100].id, 0, 0, nil
    repeat
        local page = checked("sessions", { license = sid, after = safter })
        assert(page.license == sid)
        for _, row in ipairs(page.items) do
            assert(row.license == sid)
            scount = scount + 1
        end
        spages, safter = spages + 1, page.after
    until not safter
    assert(scount == 1 and spages == 1)
    local dash = checked("dashboard", {})
    assert(dash.total == 100 and dash.activated_count == 100)
    assert(dash.status.active == 100 and dash.sessions == 100)
    print("Dashboard: totals and session counts verified")
end

-- 代理提供的地址经 JSON 转义后可能变长，不能把未返回的批次跳过去。
do
    app = manage("create", { name = "Session sizes" })
    local client = { ip = string.rep(string.char(1), 64) }
    for i = 1, 81 do
        local card = checked("issue", { card_type_id = "month", key = string.rep('"', 124) .. tostring(i) })
        assert(public("login", { key = card.key, device = "test" }, client))
    end
    check_sessions(81, client.ip)
    print("Session pagination: 100 ordinary and 81 escaped rows, no gaps or duplicates OK")
end

app = manage("create", { name = "Batch" })
local all = {}
local last_key
local fiber = require("fiber")
for _ = 1, 100 do
    fiber.yield()
    local result = checked("issue_many", { card_type_id = "permanent", count = 100 })
    for _, v in ipairs(result.items) do
        assert(#v.key == 16 and not all[v.key])
        all[v.key] = true
        last_key = v.key
    end
end
-- 10000 张卡单次 O(1) dashboard 直接返回准确汇总，无需分页全扫！
local batch_dash = checked("dashboard", {})
assert(batch_dash.total == 10000 and batch_dash.status.unused == 10000 and batch_dash.sessions == 0)
-- 10000 张卡中精确搜索最后一张卡，O(1) 立即命中！
local direct_hit = checked("licenses", { search = last_key })
assert(#direct_hit.items == 1 and direct_hit.items[1].key == last_key)
print("10000 cards O(1) dashboard and O(1) exact license search verified")

-- 搜索必须越过前 20 条扫描后续页，不能误报无匹配。
do
    local batch_app = app
    app = manage("create", { name = "Search pages" })
    local keys = {}
    for _ = 1, 5 do
        fiber.yield()
        local res = checked("issue_many", { card_type_id = "permanent", count = 5, note = "page-search" })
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
            auth_mode = "key",
            session_timeout = 120,
            verify_interval = 20,
            unbind_policy = "add",
            unbind_hours = 8,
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

-- A3: 卡种管理（预置标准卡种/新建/编辑/启停联动拦截/删除不删卡）+ 功能权益（单一来源归属卡种）+ 扩展元数据。
do
    local batch_app = app
    app = manage("create", { name = "CardTypes and Entitlements" })
    local ct = checked("save_card_type", {
        name = "专业版月卡",
        hours = 720,
        prefix = "PRO-",
        length = 16,
        max_devices = 2,
        unbinds = 3,
        entitlements = { "export_4k", "ai_assist" },
        note = "标准月卡说明",
    }).item
    assert(ct.id and ct.enabled == true)
    local dup, dup_code = invoke("save_card_type", { name = "专业版月卡" })
    assert(not dup and dup_code == 409)
    local ct_list = checked("card_types", {})
    assert(#ct_list.items == 5)

    -- 按卡种发卡自动继承卡种规则，不污染单卡备注，并可附带 metadata
    local pro_card = checked("issue", {
        card_type_id = ct.id,
        metadata = { seat = 5, plan = "monthly" },
    })
    assert(pro_card.key:sub(1, 4) == "PRO-" and #pro_card.key == 16)
    local pro_row = checked("licenses", { search = pro_card.key }).items[1]
    assert(not pro_row.note or pro_row.note == "")
    local login_res = assert(public("login", { key = pro_card.key, device = "pro-dev" }))
    assert(login_res.card_type_id == ct.id)
    assert(#login_res.entitlements == 2 and login_res.entitlements[1] == "export_4k")
    assert(login_res.metadata and login_res.metadata.seat == 5)

    -- 编辑卡种名称与功能权益后，卡密列表与后续登录立即反映最新卡种权益（单一来源）
    checked("save_card_type", {
        id = ct.id,
        name = "旗舰月卡",
        hours = 720,
        max_devices = 2,
        entitlements = { "all_features" },
        note = "更新备注",
    })
    local by_type = checked("licenses", { card_type_id = ct.id })
    assert(#by_type.items == 1 and by_type.items[1].card_type_name == "旗舰月卡")

    -- 停用卡种：禁止用该卡种发新卡、禁止编辑卡密切入停用卡种，且已有卡密登录立即被 403 拦截
    checked("toggle_card_type", { id = ct.id, enabled = false })
    local blocked_issue, bi_code = invoke("issue", { card_type_id = ct.id })
    assert(not blocked_issue and bi_code == 403)
    local other_card = checked("issue", { card_type_id = "day" })
    local blocked_edit_ct, bec_code =
        invoke("edit_license", { id = other_card.id, card_type_id = ct.id })
    assert(not blocked_edit_ct and bec_code == 403)
    local blocked_login, bl_code, bl_msg = public("login", { key = pro_card.key, device = "pro-dev" })
    assert(not blocked_login and bl_code == 403 and bl_msg:find("停用", 1, true))

    -- 重新启用卡种后恢复登录，并读取卡种更新后的功能权益（停用时旧会话已被自动清理）
    checked("toggle_card_type", { id = ct.id, enabled = true })
    local login_after = assert(public("login", { key = pro_card.key, device = "pro-dev" }))
    assert(#login_after.entitlements == 1 and login_after.entitlements[1] == "all_features")
    assert(public("logout", {}, here, login_after.session))

    -- 改卡种同步更新权益兜底快照，改 max_devices=0 清理已有绑定设备与索引
    checked("edit_license", { id = pro_card.id, card_type_id = "day", max_devices = 0 })
    assert(#checked("devices", { license = pro_card.id }).items == 0)
    assert(#checked("devices", {}).items == 0)
    local switched_login = assert(public("login", { key = pro_card.key, device = "pro-dev-2" }))
    assert(switched_login.entitlements == nil)
    assert(public("logout", {}, here, switched_login.session))

    -- 删除卡种不级联删除已有卡密，已有卡密仍可正常登录
    local del_card = checked("issue", { card_type_id = ct.id })
    checked("delete_card_type", { id = ct.id })
    assert(#checked("card_types", {}).items == 4)
    assert(public("login", { key = del_card.key, device = "pro-dev" }))
    app = batch_app
    print("A3 card types (seeded/CRUD/disable-block/safe-delete), entitlements and metadata: OK")
end

-- A5: 软件环境变量（internal/auth/public 三档权限 + 启停开关 + 软件 Lua 脚本 ctx.var() 全量直读）。
do
    local batch_app = app
    app = manage("create", { name = "Env Vars App" })
    -- 向该软件项目的 backend/main.lua 添加一个读取 ctx.var / ctx.vars 的自定义动作，验证脚本直读
    local projects = require("core.projects")
    local main_path = "/resources/" .. app.id .. "/backend/main.lua"
    local old_main = assert(projects.read_file(app.id, main_path)).text
    local new_main, rep = old_main:gsub(
        "    manage.vars_delete = vars.delete\n",
        [[%0    manage.script_read_vars = function(ctx)
        return {
            internal = ctx.var("SECRET_TOKEN"),
            auth_var = ctx.var("AUTH_FLAG"),
            pub_var = ctx.var("PUB_URL"),
            all = ctx.vars(),
        }
    end
]]
    )
    assert(rep == 1)
    app = assert(projects.save_file(app.id, main_path, new_main, old_main)).app

    checked("vars_set", { key = "PUB_URL", value = "https://cdn.example.com", scope = "public" })
    checked("vars_set", { key = "AUTH_FLAG", value = "enabled", scope = "auth" })
    checked("vars_set", { key = "SECRET_TOKEN", value = "sk-internal-only", scope = "internal" })

    -- 软件内部 Lua 源码通过 ctx.var / ctx.vars 直接读取全部已启用变量（含 internal）
    local script_res = checked("script_read_vars", {})
    assert(script_res.internal == "sk-internal-only")
    assert(script_res.auth_var == "enabled")
    assert(script_res.pub_var == "https://cdn.example.com")
    assert(script_res.all.SECRET_TOKEN == "sk-internal-only")

    -- 未登录 SDK 仅能读 public
    local anon = assert(public("vars", {}))
    assert(anon.authenticated == false)
    assert(anon.vars.PUB_URL == "https://cdn.example.com")
    assert(anon.vars.AUTH_FLAG == nil and anon.vars.SECRET_TOKEN == nil)
    local _, auth_deny = public("vars", { key = "AUTH_FLAG" })
    assert(auth_deny == 403)
    -- internal 变量对 SDK 完全隐身，统一返回 404 防止变量名存在性探测
    local _, int_deny = public("vars", { key = "SECRET_TOKEN" })
    assert(int_deny == 404)

    -- 登录后 SDK 可读 public + auth，仍不可读 internal（统一 404）
    local card = checked("issue", { card_type_id = "week" })
    local logged = assert(public("login", { key = card.key, device = "vars-dev" }))
    local authed = assert(public("vars", {}, here, logged.session))
    assert(authed.authenticated == true)
    assert(authed.vars.PUB_URL == "https://cdn.example.com")
    assert(authed.vars.AUTH_FLAG == "enabled")
    assert(authed.vars.SECRET_TOKEN == nil)
    local single_auth = assert(public("vars", { key = "AUTH_FLAG" }, here, logged.session))
    assert(single_auth.value == "enabled")
    local _, int_deny2 = public("vars", { key = "SECRET_TOKEN" }, here, logged.session)
    assert(int_deny2 == 404)

    -- 停用变量后，脚本 ctx.var() 与 SDK 均不可读；重新启用后恢复
    checked("vars_toggle", { key = "AUTH_FLAG", enabled = false })
    assert(checked("script_read_vars", {}).auth_var == nil)
    assert(assert(public("vars", {}, here, logged.session)).vars.AUTH_FLAG == nil)
    checked("vars_toggle", { key = "AUTH_FLAG", enabled = true })
    assert(checked("script_read_vars", {}).auth_var == "enabled")

    checked("vars_delete", { key = "AUTH_FLAG" })
    local authed_after = assert(public("vars", {}, here, logged.session))
    assert(authed_after.vars.AUTH_FLAG == nil)
    app = batch_app
    print("A5 env vars (internal/auth/public scopes, toggle & Lua ctx.var direct read): OK")
end

-- 统一身份与授权模型：auth_mode 三模式、不限设备(0)、AuthN/AuthZ 解耦、同规格续期防白嫖、封卡/停用卡种联动、防爆破。
do
    local batch_app = app
    -- 1. 认证模式与注册策略校验：非法枚举必须拒绝
    for _, bad in ipairs({
        { auth_mode = "anonymous" },
        { auth_mode = 123 },
        { register_policy = "invite" },
    }) do
        local res, code = apps.create("Bad Mode", bad)
        assert(not res and code == 400)
    end

    -- 2. 不限设备（max_devices = 0）跳过设备指纹绑定，允许任意设备登录；旧动作已彻底移除
    app = manage("create", {
        name = "Unlimited Device Card",
        settings = { auth_mode = "key" },
    })
    local ct_unlim = checked("save_card_type", {
        name = "不限设备周卡",
        hours = 168,
        max_devices = 0,
    }).item
    local unlim_card = checked("issue", { card_type_id = ct_unlim.id })
    local u1 = assert(public("login", { key = unlim_card.key, device = "d-1" }))
    local u2 = assert(public("login", { key = unlim_card.key, device = "d-2" }))
    local u3 = assert(public("login", { key = unlim_card.key, device = "d-3" }))
    assert(#checked("devices", { license = unlim_card.id }).items == 0)
    assert(public("logout", {}, here, u1.session))
    assert(public("logout", {}, here, u2.session))
    assert(public("logout", {}, here, u3.session))
    local old_red, old_red_code = public("redeem", { key = unlim_card.key })
    assert(not old_red and old_red_code == 404)
    local old_cloud, old_cloud_code = public("cloud_config", {})
    assert(not old_cloud and old_cloud_code == 404)
    for _, removed in ipairs({ "user_freeze", "user_thaw", "user_unbind", "cloud_save_announcement" }) do
        local r, c = invoke(removed, { id = "alice" })
        assert(not r and c == 404)
    end
    print("auth_mode validation, max_devices=0 unlimited & legacy removal: OK")

    -- 3. AuthN -> auth_token -> claim_license -> unbind -> login 全链路 + 多卡优先级 + 改密踢会话
    app = manage("create", {
        name = "Unified User+License App",
        settings = {
            auth_mode = "key",
            register_policy = "disabled",
        },
    })
    -- 未开启 password 时拒绝注册与认证
    local r_deny, r_code = public("register", { username = "alice", password = "password123" })
    assert(not r_deny and r_code == 403)
    local a_deny, a_code = public("authenticate", { username = "alice", password = "password123" })
    assert(not a_deny and a_code == 403)

    -- 切换为纯 password 模式 + disabled 注册
    app = manage("edit", {
        id = app.id,
        revision = app.revision,
        name = app.name,
        settings = {
            auth_mode = "password",
            register_policy = "disabled",
        },
    })
    local dis_reg, dis_code = public("register", { username = "alice", password = "password123" })
    assert(not dis_reg and dis_code == 403)

    -- 打开 open 注册，测试 AuthN -> claim_license -> login -> 设备满额 unbind -> 重登
    app = manage("edit", {
        id = app.id,
        revision = app.revision,
        name = app.name,
        settings = { register_policy = "open" },
    })
    local ct_pro = checked("save_card_type", {
        name = "Pro卡种",
        hours = 24,
        max_devices = 1,
        unbinds = 2,
        entitlements = { "export_4k", "ai" },
    }).item
    local ct_basic = checked("save_card_type", {
        name = "Basic卡种",
        hours = 24,
        max_devices = 1,
        unbinds = 1,
        entitlements = { "basic" },
    }).item

    local pro_c1 = checked("issue", { card_type_id = ct_pro.id })
    local pro_c2 = checked("issue", { card_type_id = ct_pro.id })
    local basic_c1 = checked("issue", { card_type_id = ct_basic.id })

    -- 纯 password 模式拒绝卡密直登
    local dd, dd_code = public("login", { key = pro_c1.key, device = "dev1" })
    assert(not dd and dd_code == 403)

    local reg = assert(public("register", { username = "Alice", password = "password123" }))
    assert(reg.registered == true and reg.username == "Alice" and reg.id == "alice")

    -- 无任何授权时 login 被 403 拒绝，但 authenticate 仍成功并返回 auth_token + 空列表
    local no_lic, nl_code =
        public("login", { username = "alice", password = "password123", device = "dev1" })
    assert(not no_lic and nl_code == 403)
    local authn = assert(public("authenticate", { username = "Alice", password = "password123" }))
    assert(authn.auth_token and authn.expires_in == 300 and #authn.licenses == 0)

    -- 凭 auth_token 认领 pro_c1：原卡不作废、未激活，只挂 owner = "alice"
    local claimed =
        assert(public("claim_license", { auth_token = authn.auth_token, key = pro_c1.key }))
    assert(claimed.license.id == pro_c1.id and claimed.license.status == "unused")
    local pro_view = checked("licenses", { search = pro_c1.key }).items[1]
    assert(pro_view.status == "unused" and pro_view.owner == "alice")
    local dup_claim, dc_code =
        public("claim_license", { auth_token = authn.auth_token, key = pro_c1.key })
    assert(not dup_claim and dc_code == 409)

    -- 凭 auth_token 登录获取实时租约（自动选中 pro_c1 并激活绑定 dev1）
    local u_sess = assert(
        public("login", { method = "password", auth_token = authn.auth_token, device = "dev1" })
    )
    assert(
        u_sess.method == "password"
            and u_sess.license_id == pro_c1.id
            and u_sess.owner == "alice"
            and u_sess.card_type_id == ct_pro.id
            and u_sess.session
    )
    -- 设备管理统一可见：devices.list 能查到归属账号卡密的绑定设备且带 owner
    local dev_rows = checked("devices", { license = pro_c1.id }).items
    assert(#dev_rows == 1 and dev_rows[1].owner == "alice" and dev_rows[1].online == true)

    -- 设备满额无法在 dev2 登录（409 在线已满 / 退出后 403 绑定已满），凭 auth_token 解绑后再登录成功
    assert(public("logout", {}, here, u_sess.session))
    local full, full_code = public(
        "login",
        { method = "password", auth_token = authn.auth_token, device = "dev2" }
    )
    assert(not full and full_code == 403)
    local authn2 = assert(public("authenticate", { username = "alice", password = "password123" }))
    assert(#authn2.licenses == 1 and #authn2.licenses[1].devices == 1)
    local bound_dev_hash = authn2.licenses[1].devices[1].device
    local unbound = assert(public("unbind", {
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        device = bound_dev_hash,
    }))
    assert(unbound.unbound == true and unbound.remaining == 1)
    local u_sess2 = assert(
        public("login", { method = "password", auth_token = authn2.auth_token, device = "dev2" })
    )
    assert(u_sess2.license_id == pro_c1.id)

    -- 4. 反白嫖专项测试（renew_license 严格同卡种校验）
    local r_diff_ct, rdc_code = public("renew_license", {
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        key = basic_c1.key,
    })
    assert(not r_diff_ct and rdc_code == 409)
    local exp_before = checked("licenses", { search = pro_c1.key }).items[1].expires
    local renewed = assert(public("renew_license", {
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        key = pro_c2.key,
    }))
    assert(renewed.license.expires - exp_before >= 24 * 3600 - 2)
    assert(renewed.license.max_devices == 1)
    local renew_card_view = checked("licenses", { search = pro_c2.key }).items[1]
    assert(
        renew_card_view.status == "renewed"
            and renew_card_view.renewed_into == pro_c1.id
            and renew_card_view.redeemed_by == "alice"
            and renew_card_view.redeemed_at > 0
    )
    local reuse_ren, rr_code = public("renew_license", {
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        key = pro_c2.key,
    })
    assert(not reuse_ren and rr_code == 409)
    print("Anti-freeloading strict same-card-type renew_license: OK")

    -- 5. 封卡与停用卡种实时联动测试
    checked("ban", { id = pro_c1.id })
    assert(not apps.push(app.id, u_sess2.session, here))
    local banned_spec, bs_code = public("login", {
        method = "password",
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        device = "dev2",
    })
    assert(not banned_spec and bs_code == 403)
    checked("unban", { id = pro_c1.id })
    local u_sess3 = assert(public("login", {
        method = "password",
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        device = "dev2",
    }))
    checked("toggle_card_type", { id = ct_pro.id, enabled = false })
    assert(not apps.push(app.id, u_sess3.session, here))
    local dis_ct_login, dcl_code = public("login", {
        method = "password",
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        device = "dev2",
    })
    assert(not dis_ct_login and dcl_code == 403)
    checked("toggle_card_type", { id = ct_pro.id, enabled = true })
    print("Real-time license ban & card_type disable linkage for owned licenses: OK")

    -- 6. 改密立即吊销旧 auth_token 与在线会话
    local u_sess4 = assert(public("login", {
        method = "password",
        auth_token = authn2.auth_token,
        license_id = pro_c1.id,
        device = "dev2",
    }))
    assert(public("change_password", {
        auth_token = authn2.auth_token,
        current_password = "password123",
        new_password = "newpassword456",
    }).changed)
    assert(not apps.push(app.id, u_sess4.session, here))
    local stale_tok, st_code =
        public("login", { method = "password", auth_token = authn2.auth_token, device = "dev2" })
    assert(not stale_tok and st_code == 401)
    local old_pw, op_code =
        public("authenticate", { username = "alice", password = "password123" })
    assert(not old_pw and op_code == 401)
    assert(public("authenticate", { username = "alice", password = "newpassword456" }).auth_token)

    -- 7. 混合模式（mixed）与 require_key 注册：已归属账号的卡密禁止走 key 直登
    app = manage("edit", {
        id = app.id,
        revision = app.revision,
        name = app.name,
        settings = {
            auth_mode = "mixed",
            register_policy = "require_key",
        },
    })
    local req_key, rk_code = public("register", { username = "bob", password = "password123" })
    assert(not req_key and rk_code == 400)
    local perm_card = checked("issue", { card_type_id = "permanent" })
    local bob_reg = assert(
        public("register", { username = "bob", password = "password123", key = perm_card.key })
    )
    assert(bob_reg.license and bob_reg.license.id == perm_card.id and bob_reg.license.permanent)
    local hijack, hj_code, hj_msg = public("login", { key = perm_card.key, device = "steal" })
    assert(not hijack and hj_code == 403 and hj_msg:find("已归属账号", 1, true))
    local bob_sess = assert(
        public("login", { username = "bob", password = "password123", device = "bob-dev" })
    )
    assert(bob_sess.license_id == perm_card.id and bob_sess.expires == nil)
    local direct_card = checked("issue", { card_type_id = "week" })
    assert(public("login", { key = direct_card.key, device = "key-dev" }).method == "key")
    local bob_tok = assert(public("authenticate", { username = "bob", password = "password123" }))
    local act_claim, ac_code =
        public("claim_license", { auth_token = bob_tok.auth_token, key = direct_card.key })
    assert(not act_claim and ac_code == 409)

    -- 8. 账号防爆破测试：连续 8 次输错密码触发 429 锁定，且不影响其他用户
    for i = 1, 7 do
        local bad_p, bp_code =
            public("authenticate", { username = "bob", password = "wrong-pw-" .. i })
        assert(not bad_p and bp_code == 401)
    end
    local locked8, l8_code, l8_msg =
        public("authenticate", { username = "bob", password = "wrong-pw-8" })
    assert(not locked8 and l8_code == 429 and l8_msg:find("尝试次数过多", 1, true))
    local locked_ok, lo_code =
        public("authenticate", { username = "bob", password = "password123" })
    assert(not locked_ok and lo_code == 429)
    assert(public("authenticate", { username = "alice", password = "newpassword456" }).auth_token)
    print("Account brute-force lockout (8 failures -> 429) & user isolation: OK")

    -- 9. 自助注册按 IP 限流（10 次/小时）
    app = manage("edit", {
        id = app.id,
        revision = app.revision,
        name = app.name,
        settings = { register_policy = "open" },
    })
    local rate_ip = { ip = "203.0.113.55" }
    for i = 1, 10 do
        assert(public("register", { username = "regu" .. i, password = "password123" }, rate_ip))
    end
    local reg11, r11_code =
        public("register", { username = "regu11", password = "password123" }, rate_ip)
    assert(not reg11 and r11_code == 429)
    assert(
        public("register", { username = "regu11", password = "password123" }, { ip = "203.0.113.56" })
    )
    print("Registration IP rate limit (10/hour -> 429): OK")

    -- 10. 管理端用户 CRUD + user_detail + 直接发归属卡 + edit_license 变更归属 + delete_user
    local created = checked("create_user", {
        username = "charlie",
        password = "password123",
        note = "企业客户",
        issue = { card_type_id = "day" },
    })
    assert(created.item.id == "charlie" and created.item.license_count == 1 and created.issued)
    local detail = checked("user_detail", { id = "charlie" })
    assert(#detail.licenses == 1 and detail.licenses[1].key == created.issued.key)
    checked("edit_user", { id = "charlie", note = "VIP客户" })
    local c_sess = assert(
        public("login", { username = "charlie", password = "password123", device = "c1" })
    )
    checked("user_ban", { id = "charlie" })
    assert(not apps.push(app.id, c_sess.session, here))
    local banned_c, bc_code =
        public("login", { username = "charlie", password = "password123", device = "c1" })
    assert(not banned_c and bc_code == 403)
    checked("user_unban", { id = "charlie" })
    local extra_card = checked("issue", { owner = "charlie", card_type_id = "week" })
    assert(extra_card.owner == "charlie")
    assert(#checked("user_detail", { id = "charlie" }).licenses == 2)
    checked("edit_license", { id = extra_card.id, owner = "alice" })
    assert(#checked("user_detail", { id = "charlie" }).licenses == 1)
    assert(checked("licenses", { search = extra_card.key }).items[1].owner == "alice")
    local del_res = checked("delete_user", { id = "charlie" })
    assert(del_res.deleted == true and del_res.affected_licenses == 1)
    assert(#checked("users", { search = "charlie" }).items == 0)
    assert(checked("licenses", { search = created.issued.key }).items[1].owner == nil)

    app = batch_app
    print("Unified User 1..N License model, AuthN/AuthZ, Claim/Renew, Security & CRUD: OK")
end
