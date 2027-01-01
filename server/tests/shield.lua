-- 服务端安全原语（抗漂移模糊硬件指纹、单 IP 认证防爆破冷却）与 Tarantool 原生二级索引联调测试。
local apps = require("admin.apps_service")
local channel = require("realtime.gateway")
local rt = require("tests.realtime")

local pin = assert(channel.pin)
local client_ip = { ip = "198.51.100.10" }
local other_ip = { ip = "198.51.100.20" }

local function create_app(name, settings)
    local app, status, reason = apps.create(name, settings)
    assert(app, tostring(status) .. " " .. tostring(reason))
    return app
end

local function invoke(app, action, input, expected_status)
    local res, status, reason =
        apps.invoke(app.id, action, input or {}, { revision = app.revision })
    if expected_status and expected_status ~= 200 then
        assert(
            not res and status == expected_status,
            action
                .. " expected "
                .. expected_status
                .. ", got "
                .. tostring(status)
                .. " "
                .. tostring(reason)
        )
        return reason
    end
    assert(res, action .. " " .. tostring(status) .. " " .. tostring(reason))
    return res
end

local function pub_as(app, action, input, ip, session, expected_status)
    local res, status, reason = apps.public(app.id, action, input or {}, ip, session)
    if expected_status and expected_status ~= 200 then
        assert(
            not res and status == expected_status,
            action
                .. " expected "
                .. expected_status
                .. ", got "
                .. tostring(status)
                .. " "
                .. tostring(reason)
        )
        return reason
    end
    assert(res, action .. " " .. tostring(status) .. " " .. tostring(reason))
    return res
end

local function pub(app, action, input, session, expected_status)
    return pub_as(app, action, input, client_ip, session, expected_status)
end

-- 1. 配置校验：设备指纹与防爆破冷却参数合法性与非法拒绝
local bad_app1, bad_status1 = apps.create("BadShield1", {
    fuzzy_device_threshold = 0.4,
})
assert(not bad_app1 and bad_status1 == 400)
local bad_app2, bad_status2 = apps.create("BadShield2", {
    max_auth_failures = -1,
})
assert(not bad_app2 and bad_status2 == 400)
local bad_app3, bad_status3 = apps.create("BadShield3", {
    auth_lock_seconds = 5,
})
assert(not bad_app3 and bad_status3 == 400)

-- 2. 原生二级索引（owner / card_type）查询、分页、变更与清理，且无 u_lic: 残留
local idx_app = create_app("NativeIndexApp", {
    verify_interval = 10,
    session_timeout = 30,
})
local ct_a = invoke(idx_app, "save_card_type", { name = "Pro卡", hours = 24 }).item
local ct_b = invoke(idx_app, "save_card_type", { name = "VIP卡", hours = 72 }).item
invoke(idx_app, "create_user", { username = "Alice", password = "Pass123456" })
invoke(idx_app, "create_user", { username = "Bob", password = "Pass123456" })

local alice_ids = {}
for i = 1, 25 do
    local issued = invoke(idx_app, "issue", {
        owner = "alice",
        card_type_id = ct_a.id,
        note = "a-" .. i,
    })
    alice_ids[#alice_ids + 1] = issued.id
end
local bob_card = invoke(idx_app, "issue", { owner = "bob", card_type_id = ct_b.id })
local loose_card = invoke(idx_app, "issue", { card_type_id = "week" })

local page1 = invoke(idx_app, "licenses", { owner = "Alice", limit = 20 })
assert(#page1.items == 20 and type(page1.after) == "string")
local page2 = invoke(idx_app, "licenses", { owner = "Alice", limit = 20, after = page1.after })
assert(#page2.items == 5 and page2.after == nil)
for _, item in ipairs(page1.items) do
    assert(item.owner == "alice" and item.card_type_id == ct_a.id)
end

local ct_b_list = invoke(idx_app, "licenses", { card_type_id = ct_b.id })
assert(#ct_b_list.items == 1 and ct_b_list.items[1].id == bob_card.id)

local moved_id = alice_ids[1]
invoke(idx_app, "edit_license", { id = moved_id, owner = "bob", card_type_id = ct_b.id })
local bob_detail = invoke(idx_app, "user_detail", { id = "bob" })
assert(#bob_detail.licenses == 2)
local ct_b_after_move = invoke(idx_app, "licenses", { card_type_id = ct_b.id })
assert(#ct_b_after_move.items == 2)

invoke(idx_app, "revoke", { id = moved_id })
local bob_after_revoke = invoke(idx_app, "user_detail", { id = "bob" })
assert(#bob_after_revoke.licenses == 1 and bob_after_revoke.licenses[1].id == bob_card.id)
local ct_b_after_revoke = invoke(idx_app, "licenses", { card_type_id = ct_b.id })
assert(#ct_b_after_revoke.items == 1 and ct_b_after_revoke.items[1].id == bob_card.id)

invoke(idx_app, "delete_user", { id = "bob", revoke_licenses = false })
local bob_cards_after_del = invoke(idx_app, "licenses", { owner = "bob" })
assert(#bob_cards_after_del.items == 0)
assert(#invoke(idx_app, "licenses", { card_type_id = ct_b.id }).items == 1)
assert(loose_card.id ~= nil)

for _, row in box.space.application_data:pairs({ idx_app.id }) do
    assert(row.key:sub(1, 6) ~= "u_lic:", "unexpected legacy u_lic key: " .. row.key)
end
print("native secondary index (owner/card_type): OK")

-- 3. 加权模糊硬件指纹（0.75 复用 vs 0.50 视为新设备）与无 device_factors 回退
local fuzzy_app = create_app("FuzzyShieldApp", {
    fuzzy_device_threshold = 0.7,
    verify_interval = 10,
    session_timeout = 30,
})
local fcard = invoke(fuzzy_app, "issue", { card_type_id = "month" })
local f1 = pub(fuzzy_app, "login", {
    key = fcard.key,
    device = "dev-orig",
    device_factors = {
        board = "BOARD-1",
        cpu = "CPU-1",
        disk = "DISK-1",
        machine_guid = "GUID-1",
    },
})
pub(fuzzy_app, "logout", {}, f1.session)
local f2 = pub(fuzzy_app, "login", {
    key = fcard.key,
    device = "dev-after-disk-swap",
    device_factors = {
        board = "BOARD-1",
        cpu = "CPU-1",
        disk = "DISK-2",
        machine_guid = "GUID-1",
    },
})
assert(f1.session and f2.session)
local f2_again = pub(fuzzy_app, "login", {
    key = fcard.key,
    device = "dev-after-disk-swap",
    device_factors = {
        board = "BOARD-1",
        cpu = "CPU-1",
        disk = "DISK-2",
        machine_guid = "GUID-1",
    },
})
assert(f2_again.session and not apps.push(fuzzy_app.id, f2.session, client_ip))
pub(fuzzy_app, "logout", {}, f2_again.session)
local fdev = invoke(fuzzy_app, "devices", { license = fcard.id })
assert(#fdev.items == 1 and fdev.items[1].uses == 3)

pub(fuzzy_app, "login", {
    key = fcard.key,
    device = "dev-subset-spoof",
    device_factors = {
        board = "BOARD-1",
        cpu = "CPU-1",
    },
}, nil, 403)

pub(fuzzy_app, "login", {
    key = fcard.key,
    device = "dev-second-drift",
    device_factors = {
        board = "BOARD-1",
        cpu = "CPU-1",
        disk = "DISK-2",
        machine_guid = "GUID-2",
    },
}, nil, 403)

pub(fuzzy_app, "login", {
    key = fcard.key,
    device = "dev-different-pc",
    device_factors = {
        board = "BOARD-1",
        cpu = "CPU-1",
        disk = "DISK-999",
        machine_guid = "GUID-999",
    },
}, nil, 403)

local ct_dual = invoke(
    fuzzy_app,
    "save_card_type",
    { name = "双设备月卡", hours = 720, max_devices = 2 }
).item
local dcard = invoke(fuzzy_app, "issue", { card_type_id = ct_dual.id })
local da1 = pub(fuzzy_app, "login", { key = dcard.key, device = "dev-A" })
local da2 = pub(fuzzy_app, "login", { key = dcard.key, device = "dev-A" })
assert(da2.session and not apps.push(fuzzy_app.id, da1.session, client_ip))
local db1 = pub(fuzzy_app, "login", { key = dcard.key, device = "dev-B" })
assert(db1.session)
pub(fuzzy_app, "login", { key = dcard.key, device = "dev-C" }, nil, 409)
pub(fuzzy_app, "logout", {}, da2.session)
pub(fuzzy_app, "logout", {}, db1.session)

local pcard = invoke(fuzzy_app, "issue", { card_type_id = "month" })
local ps = pub(fuzzy_app, "login", { key = pcard.key, device = "plain-a" })
assert(ps.session)
pub(fuzzy_app, "logout", {}, ps.session)
pub(fuzzy_app, "login", { key = pcard.key, device = "plain-b" }, nil, 403)
print(
    "weighted fuzzy hardware fingerprint (anti-subset/anti-drift), takeover and plain fallback: OK"
)

-- 4. 服务端客观防爆破冷却：卡密枚举 + 跨账号撞库按 IP 冷却且不误伤其他 IP
local lock_app = create_app("IpLockApp", {
    max_auth_failures = 3,
    auth_lock_seconds = 60,
    verify_interval = 10,
    session_timeout = 30,
})
local valid_card = invoke(lock_app, "issue", { card_type_id = "month" })
local attack_ip = { ip = "203.0.113.99" }
local spray_ip = { ip = "203.0.113.88" }

-- 4a. 卡密枚举前 2 次返回 403，第 3 次触发 429 冷却，随后同 IP 传真卡密也被 429 拦截
pub_as(lock_app, "login", { key = "BAD-KEY-1", device = "d1" }, attack_ip, nil, 403)
pub_as(lock_app, "login", { key = "BAD-KEY-2", device = "d1" }, attack_ip, nil, 403)
pub_as(lock_app, "login", { key = "BAD-KEY-3", device = "d1" }, attack_ip, nil, 429)
pub_as(lock_app, "login", { key = valid_card.key, device = "d1" }, attack_ip, nil, 429)

-- 未参与爆破的正常 IP 不受影响，可正常登录并在成功后清除偶发失败计数
pub_as(lock_app, "login", { key = "TYPO-ONCE", device = "d2" }, other_ip, nil, 403)
local ok_sess = pub_as(lock_app, "login", { key = valid_card.key, device = "d2" }, other_ip)
assert(ok_sess.session)
pub_as(lock_app, "logout", {}, other_ip, ok_sess.session)

-- 4b. 跨不同用户名撞库（单账号未超限，但同 IP 累计 3 次失败触发 429）
pub_as(
    lock_app,
    "authenticate",
    { username = "spray_user_1", password = "wrong-password" },
    spray_ip,
    nil,
    401
)
pub_as(
    lock_app,
    "authenticate",
    { username = "spray_user_2", password = "wrong-password" },
    spray_ip,
    nil,
    401
)
pub_as(
    lock_app,
    "authenticate",
    { username = "spray_user_3", password = "wrong-password" },
    spray_ip,
    nil,
    429
)

-- 4c. max_auth_failures = 0 时可显式关闭 IP 失败冷却
local nolock_app = create_app("NoIpLockApp", {
    max_auth_failures = 0,
    auth_lock_seconds = 60,
    verify_interval = 10,
    session_timeout = 30,
})
for i = 1, 5 do
    pub_as(nolock_app, "login", { key = "MISS-" .. i, device = "d" }, attack_ip, nil, 403)
end
print("server-side IP brute-force lockout & isolation: OK")

-- 5. 账密预认证流程（vars / register / authenticate / claim_license / login / vars / bound_license 索引）
local acct_app = create_app("AccountFlowApp", {
    register_policy = "open",
    verify_interval = 5,
    session_timeout = 20,
})
invoke(
    acct_app,
    "vars_set",
    { key = "PUBLIC_URL", value = "https://cdn.example.com", scope = "public" }
)
invoke(acct_app, "vars_set", { key = "AUTH_TOKEN", value = "authed-only", scope = "auth" })
invoke(acct_app, "vars_set", { key = "INTERNAL_SECRET", value = "script-only", scope = "internal" })
invoke(
    acct_app,
    "vars_set",
    { key = "DISABLED_VAR", value = "off", scope = "public", enabled = false }
)

local ct_acct = invoke(
    acct_app,
    "save_card_type",
    { name = "账密双设备", hours = 720, max_devices = 2 }
).item
local acct_card = invoke(acct_app, "issue", { card_type_id = ct_acct.id })
local pub_vars = assert(rt.preauth(acct_app.id, pin, "vars", {}))
assert(pub_vars.vars.PUBLIC_URL == "https://cdn.example.com")
assert(
    pub_vars.vars.AUTH_TOKEN == nil
        and pub_vars.vars.INTERNAL_SECRET == nil
        and pub_vars.vars.DISABLED_VAR == nil
)
local reg_res = assert(rt.preauth(acct_app.id, pin, "register", {
    username = "alice_sdk",
    password = "Pass123456!",
}))
assert(reg_res.registered == true and reg_res.username == "alice_sdk")
local auth_res = assert(rt.preauth(acct_app.id, pin, "authenticate", {
    username = "alice_sdk",
    password = "Pass123456!",
}))
assert(type(auth_res.auth_token) == "string")
local claim_res = assert(rt.preauth(acct_app.id, pin, "claim_license", {
    auth_token = auth_res.auth_token,
    key = acct_card.key,
}))
assert(claim_res.license and claim_res.license.id == acct_card.id)
local acct_link = assert(rt.login(acct_app.id, pin, {
    method = "password",
    auth_token = auth_res.auth_token,
    device = "sdk-acct-dev",
}))
local authed_vars = assert(rt.request(acct_link, "vars", {}))
assert(authed_vars.vars.PUBLIC_URL == "https://cdn.example.com")
assert(authed_vars.vars.AUTH_TOKEN == "authed-only")
assert(authed_vars.vars.INTERNAL_SECRET == nil and authed_vars.vars.DISABLED_VAR == nil)
local dev_list = invoke(acct_app, "devices", {})
assert(#dev_list.items == 1 and dev_list.items[1].license == acct_card.id)
assert(rt.request(acct_link, "vars", { key = "INTERNAL_SECRET" }, 404))
assert(rt.request(acct_link, "logout").logged_out)
rt.closed(acct_link)
invoke(acct_app, "unbind", { id = acct_card.id })
local dev_after = invoke(acct_app, "devices", {})
assert(#dev_after.items == 0)
print("account preauth flow, env vars permissions & bound_license native index: OK")
