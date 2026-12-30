-- 纯在线防破解体系（模糊硬件指纹、环境风险、心跳远程证明）与 Tarantool 原生二级索引联调测试。
local apps = require("apps")
local channel = require("core.channel")
local wire = require("core.wire")
local crypto = wire.crypto
local rt = require("tests.realtime")

local pin = assert(channel.pin)
local client_ip = { ip = "198.51.100.10" }

local function hex(bytes)
    return (bytes:gsub(".", function(c)
        return string.format("%02x", c:byte())
    end))
end

local function hmac_hex(key, message)
    return hex(crypto.hmac(key, message))
end

local function wait_verify(link)
    for _ = 1, 50 do
        local msg = rt.event(link, 5)
        if msg and msg.type == "verify" then
            return msg
        end
    end
    error("未收到 verify 心跳挑战")
end

local function create_app(name, settings)
    local app, status, reason = apps.create(name, settings)
    assert(app, tostring(status) .. " " .. tostring(reason))
    return app
end

local function update_app(app, settings)
    local updated, status, reason = apps.update(app.id, { settings = settings })
    assert(updated, tostring(status) .. " " .. tostring(reason))
    return updated
end

local function invoke(app, action, input, expected_status)
    local res, status, reason = apps.invoke(app.id, action, input or {}, { revision = app.revision })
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
    local res, status, reason = apps.public(app.id, action, input or {}, client_ip, session)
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

-- 1. 配置校验：防破解参数合法性与非法拒绝
local bad_app, bad_status = apps.create("BadShield1", {
    require_attestation = true,
    attest_secret = "",
})
assert(not bad_app and bad_status == 400)
local bad_app2, bad_status2 = apps.create("BadShield2", {
    fuzzy_device_threshold = 0.4,
})
assert(not bad_app2 and bad_status2 == 400)
local bad_app3, bad_status3 = apps.create("BadShield3", {
    attestation_action = "unknown",
})
assert(not bad_app3 and bad_status3 == 400)

-- 2. 原生二级索引（owner / card_type）查询、分页、变更与清理，且无 u_lic: 残留
local idx_app = create_app("NativeIndexApp", {
    auth_mode = "mixed",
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
    auth_mode = "key",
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

local ct_dual = invoke(fuzzy_app, "save_card_type", { name = "双设备月卡", hours = 720, max_devices = 2 }).item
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
print("weighted fuzzy hardware fingerprint (anti-subset/anti-drift), takeover and plain fallback: OK")

-- 4. 环境风险信号：block_vm / block_debugger 的 disconnect 与 degrade 模式
local env_app = create_app("EnvShieldApp", {
    auth_mode = "key",
    block_vm = true,
    block_debugger = true,
    attestation_action = "disconnect",
    verify_interval = 10,
    session_timeout = 30,
})
local ct_env = invoke(env_app, "save_card_type", { name = "风控卡", hours = 720, max_devices = 4 }).item
local ecard = invoke(env_app, "issue", { card_type_id = ct_env.id })
pub(env_app, "login", {
    key = ecard.key,
    device = "omit-signals-box",
}, nil, 403)
pub(env_app, "login", {
    key = ecard.key,
    device = "vm-box",
    env_signals = { vm = true, debugger = false },
}, nil, 403)
pub(env_app, "login", {
    key = ecard.key,
    device = "dbg-box",
    env_signals = { vm = false, debugger = true },
}, nil, 403)
pub(env_app, "login", {
    key = ecard.key,
    device = "hook-box",
    env_signals = { vm = false, debugger = false, hooked = true },
}, nil, 403)

env_app = update_app(env_app, {
    auth_mode = "key",
    block_vm = true,
    block_debugger = true,
    attestation_action = "degrade",
    verify_interval = 10,
    session_timeout = 30,
})
local clean_sess = pub(env_app, "login", {
    key = ecard.key,
    device = "clean-box",
    env_signals = { vm = false, debugger = false },
})
local tainted_sess = pub(env_app, "login", {
    key = ecard.key,
    device = "dbg-box",
    env_signals = { vm = false, debugger = true },
})
assert(clean_sess.session and tainted_sess.session)
local env_sessions = invoke(env_app, "sessions", { license = ecard.id }).items
local found_env_taint, found_clean = false, false
local dbg_hash = hex(crypto.sha256("dbg-box"))
local clean_hash = hex(crypto.sha256("clean-box"))
for _, item in ipairs(env_sessions) do
    if item.device == dbg_hash then
        assert(item.tainted and item.taint_reason == "env_risk" and type(item.taint_at) == "number")
        found_env_taint = true
    elseif item.device == clean_hash then
        assert(not item.tainted)
        found_clean = true
    end
end
assert(found_env_taint and found_clean)
print("env signals (block_vm / block_debugger disconnect & degrade): OK")

-- 5. 实时心跳远程证明（traaauth/3 + 随机挑战）
local attest_secret = "attest-master-secret-2026"
local attest_digest = "sha256-code-v1"
local att_app = create_app("AttestShieldApp", {
    auth_mode = "key",
    require_attestation = true,
    attestation_action = "disconnect",
    attest_secret = attest_secret,
    attest_digests = { attest_digest },
    verify_interval = 1,
    session_timeout = 10,
})
local ct_att = invoke(att_app, "save_card_type", {
    name = "Pro完整性卡",
    hours = 720,
    max_devices = 6,
    entitlements = { "pro" },
}).item
local acard = invoke(att_app, "issue", { card_type_id = ct_att.id })

-- 5a. 合法 proof：通过心跳远程证明
local good_link =
    assert(rt.login(att_app.id, pin, { key = acard.key, device = "sdk-good" }))
local good_msg = wait_verify(good_link)
assert(good_msg.attest.tag == "code_integrity" and #good_msg.attest.nonce == 32)
local good_confirm = assert(rt.request(good_link, "confirm", {
    challenge = good_msg.challenge,
    attest_proof = hmac_hex(attest_secret, good_msg.attest.nonce .. ":" .. attest_digest),
}))
assert(good_confirm.valid_for == 10)
assert(rt.request(good_link, "logout").logged_out)
rt.closed(good_link)

-- 5b. 非法 proof + disconnect：心跳校验失败拒绝 403 并强制断开清理会话
local bad_link =
    assert(rt.login(att_app.id, pin, { key = acard.key, device = "sdk-bad-disconnect" }))
local bad_msg = wait_verify(bad_link)
local bad_err = rt.request(bad_link, "confirm", {
    challenge = bad_msg.challenge,
    attest_proof = string.rep("0", 64),
}, 403)
assert(type(bad_err) == "string" and bad_err:find("完整性", 1, true))
bad_link.socket:close()
local disc_sessions = invoke(att_app, "sessions", { license = acard.id }).items
local saw_failed_status = false
for _, item in ipairs(disc_sessions) do
    if item.status == "attestation_failed" then
        assert(not item.online)
        saw_failed_status = true
    end
end
assert(saw_failed_status)

-- 5c. 非法 proof + degrade：静默放行并标脏，在线列表可见
att_app = update_app(att_app, {
    auth_mode = "key",
    require_attestation = true,
    attestation_action = "degrade",
    attest_secret = attest_secret,
    attest_digests = { attest_digest },
    verify_interval = 1,
    session_timeout = 10,
})
local deg_link =
    assert(rt.login(att_app.id, pin, { key = acard.key, device = "sdk-bad-degrade" }))
local deg_msg = wait_verify(deg_link)
local deg_confirm = assert(rt.request(deg_link, "confirm", {
    challenge = deg_msg.challenge,
    attest_proof = string.rep("f", 64),
}))
assert(deg_confirm.valid_for == 10)
local deg_hash = hex(crypto.sha256("sdk-bad-degrade"))
local deg_sessions = invoke(att_app, "sessions", { license = acard.id }).items
local found_att_taint = false
for _, item in ipairs(deg_sessions) do
    if item.device == deg_hash and item.online and item.tainted then
        assert(item.taint_reason == "attestation_failed" and type(item.taint_at) == "number")
        found_att_taint = true
    end
end
assert(found_att_taint)
assert(rt.request(deg_link, "logout").logged_out)
rt.closed(deg_link)

-- 5d. 空 attest_digests 回退模式：直接校验 HMAC(secret, nonce)
att_app = update_app(att_app, {
    auth_mode = "key",
    require_attestation = true,
    attestation_action = "disconnect",
    attest_secret = attest_secret,
    attest_digests = {},
    verify_interval = 1,
    session_timeout = 10,
})
local empty_link =
    assert(rt.login(att_app.id, pin, { key = acard.key, device = "sdk-empty-digests" }))
local empty_msg = wait_verify(empty_link)
local empty_confirm = assert(rt.request(empty_link, "confirm", {
    challenge = empty_msg.challenge,
    attest_proof = hmac_hex(attest_secret, empty_msg.attest.nonce),
}))
assert(empty_confirm.valid_for == 10)
assert(rt.request(empty_link, "logout").logged_out)
rt.closed(empty_link)
print("heartbeat attestation (code integrity, disconnect & degrade): OK")

-- 6. 随机区间抽检（attest_probes）：服务端随机下发 offset/length，校验 HMAC(secret, nonce:offset:length:digest)
local probe_digest_a = "probe-digest-a"
local probe_digest_b = "probe-digest-b"
att_app = update_app(att_app, {
    auth_mode = "key",
    require_attestation = true,
    attestation_action = "disconnect",
    attest_secret = attest_secret,
    attest_digests = {},
    attest_probes = {
        { offset = 0, length = 4096, digest = probe_digest_a },
        { offset = 8192, length = 1024, digest = probe_digest_b },
    },
    verify_interval = 1,
    session_timeout = 10,
})
local probe_link =
    assert(rt.login(att_app.id, pin, { key = acard.key, device = "sdk-probe" }))
local probe_msg = wait_verify(probe_link)
assert(probe_msg.attest.tag == "region_probe")
assert(type(probe_msg.attest.offset) == "number" and type(probe_msg.attest.length) == "number")
local digest_text = probe_msg.attest.offset == 0 and probe_digest_a or probe_digest_b
local probe_confirm = assert(rt.request(probe_link, "confirm", {
    challenge = probe_msg.challenge,
    attest_proof = hmac_hex(
        attest_secret,
        probe_msg.attest.nonce
            .. ":"
            .. probe_msg.attest.offset
            .. ":"
            .. probe_msg.attest.length
            .. ":"
            .. digest_text
    ),
}))
assert(probe_confirm.valid_for == 10)
assert(rt.request(probe_link, "logout").logged_out)
rt.closed(probe_link)
print("randomized range-probe attestation: OK")

-- 7. 账密预认证流程（vars / register / authenticate / claim_license / login / vars / bound_license 索引）
local acct_app = create_app("AccountFlowApp", {
    auth_mode = "mixed",
    register_policy = "open",
    verify_interval = 5,
    session_timeout = 20,
})
invoke(acct_app, "vars_set", { key = "PUBLIC_URL", value = "https://cdn.example.com", scope = "public" })
invoke(acct_app, "vars_set", { key = "AUTH_TOKEN", value = "authed-only", scope = "auth" })
invoke(acct_app, "vars_set", { key = "INTERNAL_SECRET", value = "script-only", scope = "internal" })
invoke(acct_app, "vars_set", { key = "DISABLED_VAR", value = "off", scope = "public", enabled = false })

local ct_acct = invoke(acct_app, "save_card_type", { name = "账密双设备", hours = 720, max_devices = 2 }).item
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
