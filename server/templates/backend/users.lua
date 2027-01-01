-- 纯身份 User 与 1──0..N License 归属管理、AuthN 短效令牌及自助认领/同规格续期。
local entitlement = require("backend.entitlement")
local sessions = require("backend.sessions")
local card_types = require("backend.card_types")
local issuance = require("backend.issuance")
local ratelimit = require("backend.ratelimit")
local validate = require("backend.validate")

local users = {}

local USER_PREFIX = "user:"
local AUTH_TOKEN_PREFIX = "at:"
local AUTH_FAIL_PREFIX = "auth_fail:"
local REG_IP_PREFIX = "reg_ip:"

local AUTH_TOKEN_TTL = 300
local AUTH_FAIL_WINDOW = 300
local AUTH_FAIL_MAX = 8
local REG_IP_WINDOW = 3600
local REG_IP_MAX = 10
local MAX_USER_LICENSES = 200
local DUMMY_SALT = "00000000000000000000000000000000"

local VALID_USER_STATUSES = {
    active = true,
    banned = true,
}

local function set_password(ctx, user, raw)
    if type(raw) ~= "string" or raw:find("%c") or #raw < 6 or #raw > 128 then
        ctx.reject(400, "密码需为 6–128 位可见字符")
    end
    local salt = ctx.random():sub(1, 32)
    user.salt = salt
    user.password_hash = ctx.hash_password(raw, salt)
end

local function require_user(ctx, raw_id)
    if type(raw_id) ~= "string" or #raw_id < 2 or #raw_id > 48 then
        ctx.reject(400, "缺少有效的用户名")
    end
    local uname = validate.trim(raw_id):lower()
    local user = ctx.data.get(USER_PREFIX .. uname)
    if not user then
        ctx.reject(404, "用户不存在")
    end
    return uname, user
end

local function fail_auth(ctx, uname)
    ratelimit.record_ip_fail(ctx)
    ratelimit.bump(
        ctx,
        AUTH_FAIL_PREFIX .. uname,
        AUTH_FAIL_WINDOW,
        AUTH_FAIL_MAX,
        "账号尝试次数过多，请稍后再试",
        true
    )
    ctx.reject(401, "用户名或密码错误")
end

function users.authenticate_credentials(ctx, username_raw, password_raw)
    ratelimit.check_ip_lock(ctx)
    local _, uname = validate.normalize_username(ctx, username_raw)
    ratelimit.check(ctx, AUTH_FAIL_PREFIX .. uname, AUTH_FAIL_MAX, "账号尝试次数过多，请稍后再试")
    if type(password_raw) ~= "string" then
        fail_auth(ctx, uname)
    end
    local user = ctx.data.get(USER_PREFIX .. uname)
    if not user then
        ctx.verify_password(password_raw, DUMMY_SALT, DUMMY_SALT)
        fail_auth(ctx, uname)
    end
    if not ctx.verify_password(password_raw, user.salt, user.password_hash) then
        fail_auth(ctx, uname)
    end
    ratelimit.clear(ctx, AUTH_FAIL_PREFIX .. uname)
    ratelimit.clear_ip_fail(ctx)
    return uname, user
end

function users.verify_auth_token(ctx, token)
    if not validate.hex_lower(token, 64) then
        ctx.reject(401, "身份令牌无效或已过期")
    end
    local rec = ctx.live.get(AUTH_TOKEN_PREFIX .. ctx.sha256(token))
    if not rec or type(rec.uname) ~= "string" then
        ctx.reject(401, "身份令牌无效或已过期")
    end
    local user = ctx.data.get(USER_PREFIX .. rec.uname)
    if not user or (user.token_version or 0) ~= (rec.ver or 0) then
        ctx.reject(401, "身份令牌无效或已过期")
    end
    if user.banned then
        ctx.reject(403, "账号已封禁")
    end
    return rec.uname, user
end

function users.resolve_identity(ctx)
    if ctx.input.auth_token ~= nil then
        local uname, user = users.verify_auth_token(ctx, ctx.input.auth_token)
        return uname, user, nil
    end
    if type(ctx.session) == "string" and ctx.session ~= "" then
        local _, live = sessions.check(ctx)
        if not live.info.owner then
            ctx.reject(403, "仅账号会话或身份令牌可执行此操作")
        end
        local uname = live.info.owner
        local user = ctx.data.get(USER_PREFIX .. uname)
        if not user then
            ctx.reject(404, "账号不存在")
        end
        if user.banned then
            ctx.reject(403, "账号已封禁")
        end
        return uname, user, live.info.id
    end
    ctx.reject(401, "请先认证账号或提供身份令牌")
end

local function load_indexed_licenses(ctx, index_name, uname, predicate)
    local ids, after = {}, nil
    for _ = 1, 10 do
        local rows, cursor = ctx.data.index_query(index_name, uname, after, true)
        for _, row in ipairs(rows) do
            ids[#ids + 1] = row.doc_key
            if #ids >= MAX_USER_LICENSES then
                break
            end
        end
        if not cursor or #ids >= MAX_USER_LICENSES then
            break
        end
        after = cursor
    end
    local list = {}
    for start = 1, #ids, 20 do
        local keys = {}
        local stop = math.min(start + 19, #ids)
        for i = start, stop do
            keys[#keys + 1] = "license:" .. ids[i]
        end
        local loaded = ctx.data.get_many(keys)
        for i = start, stop do
            local id = ids[i]
            local card = loaded["license:" .. id]
            if card and predicate(card) then
                list[#list + 1] = { id = id, card = card }
            end
        end
    end
    return list
end

local function load_owned_licenses(ctx, uname)
    return load_indexed_licenses(ctx, "owner", uname, function(card)
        return card.owner == uname
    end)
end

local function load_shared_licenses(ctx, uname)
    return load_indexed_licenses(ctx, "member", uname, function(card)
        return card.owner ~= uname and entitlement.has_member(card, uname)
    end)
end

local function load_accessible_licenses(ctx, uname)
    local list, seen = {}, {}
    for _, item in ipairs(load_owned_licenses(ctx, uname)) do
        seen[item.id] = true
        item.role = "owner"
        list[#list + 1] = item
    end
    for _, item in ipairs(load_shared_licenses(ctx, uname)) do
        if not seen[item.id] then
            seen[item.id] = true
            item.role = "member"
            list[#list + 1] = item
        end
    end
    return list
end

local function is_permanent(card)
    return card.expires == nil and card.hours == nil
end

local function card_duration_sec(card)
    return card.hours and card.hours * 3600 or 0
end

local function is_card_usable(ctx, card, type_map, owner_cache)
    local st = entitlement.license_status(card, ctx.now)
    if st ~= "active" and st ~= "unused" then
        return false, st
    end
    if card.card_type_id then
        local ct = type_map and type_map[card.card_type_id]
            or ctx.data.get("card_type:" .. card.card_type_id)
        if ct and ct.enabled == false then
            return false, "disabled"
        end
    end
    if card.owner then
        local owner
        if owner_cache then
            owner = owner_cache[card.owner]
            if owner == nil then
                owner = ctx.data.get("user:" .. card.owner) or false
                owner_cache[card.owner] = owner
            end
        else
            owner = ctx.data.get("user:" .. card.owner)
        end
        if owner and owner.banned then
            return false, "owner_banned"
        end
    end
    return true, st
end

local function license_rank_better(a_id, a_card, a_st, b_id, b_card, b_st)
    local a_perm, b_perm = is_permanent(a_card), is_permanent(b_card)
    if a_perm ~= b_perm then
        return a_perm
    end
    local a_act, b_act = a_st == "active", b_st == "active"
    if a_act ~= b_act then
        return a_act
    end
    if not a_perm then
        local a_val = a_act and (a_card.expires or 0) or card_duration_sec(a_card)
        local b_val = b_act and (b_card.expires or 0) or card_duration_sec(b_card)
        if a_val ~= b_val then
            return a_val > b_val
        end
    end
    return a_id < b_id
end

function users.pick_login_license(ctx, uname, license_id)
    if license_id ~= nil then
        if not validate.hex_lower(license_id, 64) then
            ctx.reject(400, "卡密 ID 无效")
        end
        local card, ct = entitlement.check_license(ctx, license_id)
        local role = entitlement.user_role(card, uname)
        if not role then
            ctx.reject(403, "无权使用该授权")
        end
        return license_id, card, role, ct
    end

    local accessible = load_accessible_licenses(ctx, uname)
    local type_map = card_types.map(ctx)
    local owner_cache = {}
    local best_id, best_card, best_st, best_role
    for _, item in ipairs(accessible) do
        local usable, st = is_card_usable(ctx, item.card, type_map, owner_cache)
        if usable then
            if
                not best_id
                or license_rank_better(item.id, item.card, st, best_id, best_card, best_st)
            then
                best_id, best_card, best_st, best_role = item.id, item.card, st, item.role
            end
        end
    end
    if not best_id then
        ctx.reject(403, "账号名下暂无可用授权，请先认领或续期卡密")
    end
    local ct = best_card.card_type_id and type_map[best_card.card_type_id] or nil
    return best_id, best_card, best_role, ct
end

local function project_license(ctx, id, card, type_map, include_key, access_role)
    local status = entitlement.license_status(card, ctx.now)
    local live_sessions = status == "active" and ctx.live.count(sessions.prefix(id)) or 0
    local bound_devices = {}
    for _, d in ipairs(card.devices or {}) do
        local info = card.usage and card.usage[d] or {}
        bound_devices[#bound_devices + 1] = {
            device = d,
            ip = info.ip,
            uses = info.uses or 0,
            touched = info.touched,
        }
    end
    local ct = card.card_type_id and type_map and type_map[card.card_type_id]
    local item = {
        id = id,
        owner = card.owner,
        members = card.members or {},
        max_users = card.max_users,
        access_role = access_role,
        seat_mode = card.seat_mode,
        status = status,
        created = card.created,
        activated = card.activated,
        expires = card.expires,
        permanent = is_permanent(card),
        hours = card.hours,
        max_devices = card.max_devices,
        unbinds = card.unbinds,
        require_user = card.require_user == true,
        bound = #bound_devices,
        devices = bound_devices,
        sessions = live_sessions,
        online = live_sessions > 0,
        entitlements = entitlement.resolve_entitlements(ctx, card, type_map),
        card_type_id = card.card_type_id,
        card_type_name = ct and ct.name or nil,
        card_type_disabled = ct and (ct.enabled == false) or nil,
        renewed_into = card.renewed_into,
        note = card.note or "",
    }
    if include_key then
        item.key = card.key
    end
    return item
end

local function invalidate_user_sessions(ctx, uname, invalidate_owned_all)
    for _, item in ipairs(load_owned_licenses(ctx, uname)) do
        if invalidate_owned_all then
            sessions.invalidate(ctx, item.id)
        else
            sessions.invalidate_owner(ctx, item.id, uname)
        end
    end
    for _, item in ipairs(load_shared_licenses(ctx, uname)) do
        sessions.invalidate_owner(ctx, item.id, uname)
    end
end

local function claim_card_for_user(ctx, uname, key)
    ratelimit.check_ip_lock(ctx)
    if type(key) ~= "string" or #key < 1 or #key > 128 then
        ctx.reject(400, "请提供有效的卡密")
    end
    local id = ctx.sha256(key)
    local card = ctx.data.get("license:" .. id)
    if not card then
        ratelimit.record_ip_fail(ctx)
        ctx.reject(403, "卡密无效")
    end
    if card.owner ~= nil then
        ctx.reject(409, "该卡密已归属账号")
    end
    local status = entitlement.license_status(card, ctx.now)
    if status == "banned" then
        ctx.reject(403, "卡密已封禁")
    elseif status == "frozen" then
        ctx.reject(403, "卡密已冻结")
    elseif status == "renewed" then
        ctx.reject(409, "该卡密已作为续期券核销")
    elseif status == "expired" then
        ctx.reject(403, "该卡密已过期")
    elseif status ~= "unused" then
        ctx.reject(409, "该卡密已激活，无法认领")
    end
    if card.card_type_id then
        local ct = ctx.data.get("card_type:" .. card.card_type_id)
        if ct and ct.enabled == false then
            ctx.reject(403, "该卡密所属卡种已停用")
        end
    end

    card.owner = uname
    ctx.data.set("license:" .. id, card)
    ctx.data.index_put("owner", uname, id)
    ratelimit.clear_ip_fail(ctx)
    return id, card
end

local function specs_match(target, renew_card)
    return target.card_type_id == renew_card.card_type_id
end

local function reg_ip_key(ctx)
    local ip = ctx.client and ctx.client.ip
    if type(ip) ~= "string" or ip == "" then
        return nil
    end
    return REG_IP_PREFIX .. ctx.sha256(ip)
end

local function check_reg_ip(ctx)
    ratelimit.check(ctx, reg_ip_key(ctx), REG_IP_MAX, "注册过于频繁，请稍后再试")
end

local function bump_reg_ip(ctx)
    local key = reg_ip_key(ctx)
    if not key then
        return
    end
    local rec = ctx.live.get(key)
    local first = rec and rec.first or ctx.now
    if first + REG_IP_WINDOW <= ctx.now then
        first = ctx.now
        rec = nil
    end
    local remaining = math.max(1, first + REG_IP_WINDOW - ctx.now)
    ctx.live.set(key, { count = (rec and rec.count or 0) + 1, first = first }, remaining)
end

local function new_user_record(ctx, username, uname, password, note)
    local user = {
        username = username,
        id = uname,
        banned = false,
        created = ctx.now,
        token_version = 0,
    }
    set_password(ctx, user, password)
    if note ~= nil then
        validate.utf8_text(ctx, note, 512, "备注须为 512 字节以内的 UTF-8 文本")
        user.note = note
    end
    return user
end

-- === 公开接口（AuthN 与账号自助操作） ===

function users.authenticate(ctx)
    local uname, user = users.authenticate_credentials(ctx, ctx.input.username, ctx.input.password)
    if user.banned then
        ctx.reject(403, "账号已封禁")
    end

    local token = ctx.random()
    ctx.live.set(AUTH_TOKEN_PREFIX .. ctx.sha256(token), {
        uname = uname,
        ver = user.token_version or 0,
        issued = ctx.now,
    }, AUTH_TOKEN_TTL)

    local type_map = card_types.map(ctx)
    local accessible = load_accessible_licenses(ctx, uname)
    local licenses = {}
    for i, item in ipairs(accessible) do
        licenses[i] = project_license(ctx, item.id, item.card, type_map, false, item.role)
    end
    return {
        auth_token = token,
        expires_in = AUTH_TOKEN_TTL,
        user = {
            id = uname,
            username = user.username,
            created = user.created,
            last_login = user.last_login,
        },
        licenses = licenses,
    }
end

function users.register(ctx)
    local policy = ctx.settings.register_policy or "open"
    if policy == "disabled" then
        ctx.reject(403, "当前软件已关闭自助注册")
    end
    -- 先只读检查限流，在 PBKDF2 慢哈希计算完毕后再写入计数，确保 PBKDF2 在非事务态异步让出 COIO 线程池。
    check_reg_ip(ctx)

    local username, uname = validate.normalize_username(ctx, ctx.input.username)
    if ctx.data.get(USER_PREFIX .. uname) then
        ctx.reject(409, "用户名已被注册")
    end
    local key = ctx.input.key
    if policy == "require_key" and (type(key) ~= "string" or key == "") then
        ctx.reject(400, "注册需要提供有效卡密")
    end
    local user = new_user_record(ctx, username, uname, ctx.input.password)
    bump_reg_ip(ctx)
    ctx.data.set(USER_PREFIX .. uname, user)

    local claimed
    if type(key) == "string" and key ~= "" then
        local cid, card = claim_card_for_user(ctx, uname, key)
        claimed = project_license(ctx, cid, card, card_types.map(ctx), false)
    end
    return {
        registered = true,
        id = uname,
        username = username,
        license = claimed,
    }
end

function users.claim_license(ctx)
    local uname = users.resolve_identity(ctx)
    local id, card = claim_card_for_user(ctx, uname, ctx.input.key)
    return {
        license = project_license(ctx, id, card, card_types.map(ctx), false),
    }
end

function users.renew_license(ctx)
    ratelimit.check_ip_lock(ctx)
    local uname = users.resolve_identity(ctx)

    local target_id = ctx.input.license_id
    if not validate.hex_lower(target_id, 64) then
        ctx.reject(400, "请提供有效的目标授权 ID")
    end
    local target = ctx.data.get("license:" .. target_id)
    if not target then
        ctx.reject(404, "目标授权不存在")
    end
    if target.owner ~= uname then
        ctx.reject(403, "无权续期该授权")
    end
    local target_status = entitlement.license_status(target, ctx.now)
    if target_status == "banned" or target_status == "renewed" then
        ctx.reject(403, "目标授权已封禁或已核销，无法续期")
    end
    if target.card_type_id then
        local tct = ctx.data.get("card_type:" .. target.card_type_id)
        if tct and tct.enabled == false then
            ctx.reject(403, "目标授权所属卡种已停用")
        end
    end
    if is_permanent(target) then
        ctx.reject(409, "目标授权已是永久授权，无需续期")
    end

    local key = ctx.input.key
    if type(key) ~= "string" or #key < 1 or #key > 128 then
        ctx.reject(400, "请提供有效的续期卡密")
    end
    local renew_id = ctx.sha256(key)
    if renew_id == target_id then
        ctx.reject(409, "不能使用同一张卡密为自己续期")
    end
    local renew_card = ctx.data.get("license:" .. renew_id)
    if not renew_card then
        ratelimit.record_ip_fail(ctx)
        ctx.reject(403, "续期卡密无效")
    end
    if renew_card.owner ~= nil then
        ctx.reject(409, "该卡密已归属账号，不能作为续期券使用")
    end
    local renew_status = entitlement.license_status(renew_card, ctx.now)
    if renew_status == "banned" then
        ctx.reject(403, "续期卡密已封禁")
    elseif renew_status == "frozen" then
        ctx.reject(403, "续期卡密已冻结")
    elseif renew_status == "renewed" then
        ctx.reject(409, "该卡密已作为续期券核销")
    elseif renew_status == "expired" then
        ctx.reject(403, "续期卡密已过期")
    elseif renew_status ~= "unused" then
        ctx.reject(409, "该卡密已激活，无法作为续期券使用")
    end
    if renew_card.card_type_id then
        local rct = ctx.data.get("card_type:" .. renew_card.card_type_id)
        if rct and rct.enabled == false then
            ctx.reject(403, "续期卡密所属卡种已停用")
        end
    end

    if not specs_match(target, renew_card) then
        ctx.reject(
            409,
            "续期卡规格与目标授权不一致，请使用认领作为独立授权添加"
        )
    end

    if is_permanent(renew_card) then
        target.hours, target.expires = nil, nil
    else
        local add_sec = renew_card.hours and (renew_card.hours * 3600)
            or math.max(0, (renew_card.expires or 0) - ctx.now)
        if target.expires then
            if target.frozen and target.expires > target.frozen then
                target.expires = target.expires + add_sec
            else
                target.expires = math.max(ctx.now, target.expires) + add_sec
            end
        else
            target.hours = (target.hours or 0) + math.max(1, math.floor((add_sec + 3599) / 3600))
        end
    end

    renew_card.renewed_into = target_id
    renew_card.renewed_by = uname
    renew_card.renewed_at = ctx.now

    ctx.data.set("license:" .. target_id, target)
    ctx.data.set("license:" .. renew_id, renew_card)
    ratelimit.clear_ip_fail(ctx)
    return {
        license = project_license(ctx, target_id, target, card_types.map(ctx), false),
    }
end

function users.change_password(ctx)
    local uname, user = users.resolve_identity(ctx)
    if type(ctx.input.current_password) ~= "string" then
        ctx.reject(400, "请填写当前密码")
    end
    if not ctx.verify_password(ctx.input.current_password, user.salt, user.password_hash) then
        ctx.reject(401, "当前密码错误")
    end
    set_password(ctx, user, ctx.input.new_password)
    user.token_version = (user.token_version or 0) + 1
    ctx.data.set(USER_PREFIX .. uname, user)
    invalidate_user_sessions(ctx, uname, false)
    return { changed = true }
end

local function mutate_license_member(ctx, license_id, target_raw, action, require_owner)
    if not validate.hex_lower(license_id, 64) then
        ctx.reject(400, "卡密 ID 无效")
    end
    local card = ctx.data.get("license:" .. license_id)
    if not card then
        ctx.reject(404, "授权不存在")
    end
    if require_owner and card.owner ~= require_owner then
        ctx.reject(403, "仅授权主所有者可管理团队成员")
    end
    local _, target_uname = validate.normalize_username(ctx, target_raw)
    if action == "assign" then
        local target_user = ctx.data.get(USER_PREFIX .. target_uname)
        if not target_user then
            ctx.reject(404, "目标用户不存在")
        end
        if card.owner == target_uname then
            ctx.reject(409, "该用户已是主所有者")
        end
        if entitlement.has_member(card, target_uname) then
            ctx.reject(409, "该用户已在共享成员列表中")
        end
        local current_users = (card.owner and 1 or 0) + (card.members and #card.members or 0)
        if card.max_users > 0 and current_users + 1 > card.max_users then
            ctx.reject(409, "该授权的团队成员数已达上限（" .. card.max_users .. "）")
        end
        card.members = card.members or {}
        card.members[#card.members + 1] = target_uname
        ctx.data.set("license:" .. license_id, card)
        ctx.data.index_put("member", target_uname, license_id)
        return card
    end

    if not entitlement.has_member(card, target_uname) then
        ctx.reject(404, "该用户不在共享成员列表中")
    end
    for i = #card.members, 1, -1 do
        if card.members[i] == target_uname then
            table.remove(card.members, i)
            break
        end
    end
    if #card.members == 0 then
        card.members = nil
    end
    ctx.data.set("license:" .. license_id, card)
    ctx.data.index_delete("member", target_uname, license_id)
    sessions.invalidate_owner(ctx, license_id, target_uname)
    return card
end

function users.public_assign_member(ctx)
    local uname = users.resolve_identity(ctx)
    local license_id = ctx.input.license_id
    local card = mutate_license_member(ctx, license_id, ctx.input.username, "assign", uname)
    return {
        license = project_license(ctx, license_id, card, card_types.map(ctx), false, "owner"),
    }
end

function users.public_remove_member(ctx)
    local uname = users.resolve_identity(ctx)
    local license_id = ctx.input.license_id
    local card = mutate_license_member(ctx, license_id, ctx.input.username, "remove", uname)
    return {
        license = project_license(ctx, license_id, card, card_types.map(ctx), false, "owner"),
    }
end

function users.manage_assign_member(ctx)
    local card = mutate_license_member(ctx, ctx.input.license_id, ctx.input.username, "assign", nil)
    return { members = card.members or {} }
end

function users.manage_remove_member(ctx)
    local card = mutate_license_member(ctx, ctx.input.license_id, ctx.input.username, "remove", nil)
    return { members = card.members or {} }
end

-- === 管理端接口（纯身份管理 + 归属授权摘要） ===

local function project_user(ctx, uname, user, type_map, owner_cache)
    local ver = ctx.data.version()
    local cache_key = "stat:user:" .. uname
    local cached = ctx.live.get(cache_key)
    local summary
    if
        cached
        and cached.ver == ver
        and (not cached.next_expiry or ctx.now < cached.next_expiry)
    then
        summary = cached
    else
        owner_cache = owner_cache or {}
        owner_cache[uname] = user
        local accessible = load_accessible_licenses(ctx, uname)
        local active_count = 0
        local best_id, best_card, best_st
        local fallback_status = "none"
        local status_order = { expired = 1, frozen = 2, banned = 3, renewed = 4 }
        local active_ids, first_id, last_id = {}, nil, nil
        local next_expiry

        for _, item in ipairs(accessible) do
            local usable, st = is_card_usable(ctx, item.card, type_map, owner_cache)
            if st == "active" then
                local id = item.id
                active_ids[#active_ids + 1] = id
                if not first_id or id < first_id then
                    first_id = id
                end
                if not last_id or id > last_id then
                    last_id = id
                end
                local exp = item.card.expires
                if exp and exp > ctx.now and (not next_expiry or exp < next_expiry) then
                    next_expiry = exp
                end
            end
            if usable then
                active_count = active_count + 1
                if
                    not best_id
                    or license_rank_better(item.id, item.card, st, best_id, best_card, best_st)
                then
                    best_id, best_card, best_st = item.id, item.card, st
                end
            else
                local raw_st = entitlement.license_status(item.card, ctx.now)
                if
                    fallback_status == "none"
                    or (status_order[raw_st] or 9) < (status_order[fallback_status] or 9)
                then
                    fallback_status = raw_st
                end
            end
        end

        summary = {
            ver = ver,
            next_expiry = next_expiry,
            license_count = #accessible,
            active_license_count = active_count,
            best_status = best_st or fallback_status,
            best_expires = best_card and best_card.expires or nil,
            best_permanent = best_card and is_permanent(best_card) or false,
            active_ids = active_ids,
            first_id = first_id,
            last_id = last_id,
        }
        ctx.live.set(cache_key, summary, 60)
    end

    -- 小数量活跃卡直接按卡精准计数，避免单用户首尾 ID 跨度大时全扫整个软件在线会话。
    local live_total = 0
    local ids = summary.active_ids
    if ids and #ids > 0 then
        if #ids <= 10 then
            for i = 1, #ids do
                live_total = live_total + ctx.live.count(sessions.prefix(ids[i]))
            end
        elseif summary.first_id then
            local counts =
                ctx.live.counts(sessions.prefix(summary.first_id), sessions.prefix(summary.last_id))
            for i = 1, #ids do
                live_total = live_total + (counts[sessions.prefix(ids[i])] or 0)
            end
        end
    end

    return {
        id = uname,
        username = user.username or uname,
        status = user.banned and "banned" or "active",
        created = user.created,
        last_login = user.last_login,
        last_ip = user.last_ip,
        note = user.note or "",
        license_count = summary.license_count,
        active_license_count = summary.active_license_count,
        best_status = summary.best_status,
        best_expires = summary.best_expires,
        best_permanent = summary.best_permanent,
        sessions = live_total,
        online = live_total > 0,
    }
end

function users.list(ctx)
    local input = ctx.input
    local raw_search = input.search or ""
    if type(raw_search) ~= "string" or #raw_search > 128 then
        ctx.reject(400, "搜索关键词无效")
    end
    local status = input.status ~= "" and input.status or nil
    if status ~= nil and not VALID_USER_STATUSES[status] then
        ctx.reject(400, "状态筛选无效")
    end
    local search, after = raw_search:lower(), input.after
    if after ~= nil and (type(after) ~= "string" or #after > 64) then
        ctx.reject(400, "分页位置无效")
    end
    local type_map = card_types.map(ctx)
    local owner_cache = {}

    if search ~= "" and after == nil then
        local direct = ctx.data.get(USER_PREFIX .. search)
        if direct then
            local user_status = direct.banned and "banned" or "active"
            if not status or user_status == status then
                return { items = { project_user(ctx, search, direct, type_map, owner_cache) } }
            end
        end
    end

    local items, cursor = {}, after and (USER_PREFIX .. after) or nil
    for _ = 1, 20 do
        local rows, next_cursor = ctx.data.page(USER_PREFIX, cursor)
        for _, row in ipairs(rows) do
            local uname = row.key:sub(#USER_PREFIX + 1)
            local raw_user = row.value
            -- 先按 status 与 search 过滤，命中后再执行重投影，避免扫描无用用户的持卡与在线数。
            local user_status = raw_user.banned and "banned" or "active"
            local ok_status = not status or user_status == status
            local ok_search = search == ""
                or uname:find(search, 1, true)
                or (type(raw_user.note) == "string" and raw_user.note:lower():find(search, 1, true))
            if ok_status and ok_search then
                items[#items + 1] = project_user(ctx, uname, raw_user, type_map, owner_cache)
                if #items >= 20 then
                    return { items = items, after = uname }
                end
            end
        end
        cursor = next_cursor
        if not cursor then
            break
        end
    end
    return { items = items, after = cursor and cursor:sub(#USER_PREFIX + 1) or nil }
end

function users.detail(ctx)
    local uname, user = require_user(ctx, ctx.input.id)
    local type_map = card_types.map(ctx)
    local accessible = load_accessible_licenses(ctx, uname)
    local licenses = {}
    for i, item in ipairs(accessible) do
        licenses[i] = project_license(ctx, item.id, item.card, type_map, true, item.role)
    end
    return {
        item = project_user(ctx, uname, user, type_map),
        licenses = licenses,
    }
end

function users.create(ctx)
    local input = ctx.input
    local username, uname = validate.normalize_username(ctx, input.username)
    if ctx.data.get(USER_PREFIX .. uname) then
        ctx.reject(409, "用户名已存在")
    end
    local user = new_user_record(ctx, username, uname, input.password, input.note)
    ctx.data.set(USER_PREFIX .. uname, user)

    local issued
    if input.issue ~= nil then
        if type(input.issue) ~= "table" then
            ctx.reject(400, "发卡参数无效")
        end
        local spec = {}
        for k, v in pairs(input.issue) do
            spec[k] = v
        end
        spec.owner = uname
        issued = issuance.generate(ctx, 1, spec)[1]
    end

    return {
        item = project_user(ctx, uname, user, card_types.map(ctx)),
        issued = issued,
    }
end

function users.edit(ctx)
    local input = ctx.input
    local uname, user = require_user(ctx, input.id)
    local invalidate = false

    if input.password ~= nil and input.password ~= "" then
        set_password(ctx, user, input.password)
        user.token_version = (user.token_version or 0) + 1
        invalidate = true
    end
    if input.note ~= nil then
        validate.utf8_text(ctx, input.note, 512, "备注须为 512 字节以内的 UTF-8 文本")
        user.note = input.note
    end

    ctx.data.set(USER_PREFIX .. uname, user)
    if invalidate then
        invalidate_user_sessions(ctx, uname, false)
    end
    return { item = project_user(ctx, uname, user, card_types.map(ctx)) }
end

function users.ban(ctx)
    local uname, user = require_user(ctx, ctx.input.id)
    user.banned = true
    ctx.data.set(USER_PREFIX .. uname, user)
    invalidate_user_sessions(ctx, uname, true)
    return { item = project_user(ctx, uname, user, card_types.map(ctx)) }
end

function users.unban(ctx)
    local uname, user = require_user(ctx, ctx.input.id)
    user.banned = false
    ctx.data.set(USER_PREFIX .. uname, user)
    return { item = project_user(ctx, uname, user, card_types.map(ctx)) }
end

function users.delete(ctx)
    local uname = require_user(ctx, ctx.input.id)
    local revoke = ctx.input.revoke_licenses == true
    local owned = load_owned_licenses(ctx, uname)
    local shared = load_shared_licenses(ctx, uname)

    for _, item in ipairs(owned) do
        sessions.invalidate(ctx, item.id)
        if revoke then
            ctx.data.delete("license:" .. item.id)
            ctx.data.index_clear_doc(item.id)
        else
            ctx.data.index_delete("owner", uname, item.id)
            item.card.owner = nil
            ctx.data.set("license:" .. item.id, item.card)
        end
    end

    for _, item in ipairs(shared) do
        sessions.invalidate_owner(ctx, item.id, uname)
        if type(item.card.members) == "table" then
            for i = #item.card.members, 1, -1 do
                if item.card.members[i] == uname then
                    table.remove(item.card.members, i)
                end
            end
            if #item.card.members == 0 then
                item.card.members = nil
            end
            ctx.data.set("license:" .. item.id, item.card)
        end
        ctx.data.index_delete("member", uname, item.id)
    end

    ctx.data.delete(USER_PREFIX .. uname)
    ctx.live.delete(AUTH_FAIL_PREFIX .. uname)
    return { deleted = true, id = uname, affected_licenses = #owned }
end

return users
