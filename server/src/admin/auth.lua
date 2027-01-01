-- 管理端身份认证、成员管理与 RBAC 权限服务（admin_users / admin_sessions）。
local digest = require("digest")
local clock = require("clock")
local fio = require("fio")
local log = require("log")
local crypto = require("infra.crypto")
local schema = require("infra.schema")
local audit = require("storage.audit")

local auth = {}

local users_space
local sessions_space
local setup_token
local setup_token_strict = false
local user_cache = {}

local SESSION_TTL = 7 * 86400
local PBKDF2_ITERATIONS = 100000

local CAPABILITY_KEYS = {
    "licenses",
    "sessions",
    "settings",
    "resources",
    "software_manage",
}

local function now_sec()
    return math.floor(clock.realtime())
end

local function random_hex(n)
    return digest.urandom(n):hex()
end

local function sha256_hex(value)
    return digest.sha256_hex(value)
end

local function hash_password(password, salt)
    return digest.pbkdf2(password, salt, PBKDF2_ITERATIONS, 32):hex()
end

local function is_loopback(ip)
    return ip == "127.0.0.1" or ip == "::1" or ip == "::ffff:127.0.0.1"
end

local function read_secret_env(value_env, file_env)
    local path = os.getenv(file_env)
    if path and path ~= "" then
        local fh, err = fio.open(path, { "O_RDONLY" })
        assert(fh, file_env .. " 无法读取：" .. tostring(err))
        local raw = fh:read(256)
        fh:close()
        assert(type(raw) == "string", file_env .. " 读取失败")
        return raw:gsub("[\r\n]+$", "")
    end
    return os.getenv(value_env)
end

local constant_equal = crypto.equal

local function validate_username(raw)
    if type(raw) ~= "string" then
        return nil, "请填写用户名"
    end
    local username = raw:match("^%s*(.-)%s*$")
    if #username < 2 or #username > 48 then
        return nil, "用户名需为 2–48 个字符"
    end
    if not username:find("^[A-Za-z0-9._%-]+$") then
        return nil, "用户名仅支持字母、数字、点、下划线和连字符"
    end
    return username
end

local function validate_password(raw)
    if type(raw) ~= "string" or raw:find("%c") then
        return nil, "密码格式无效"
    end
    if #raw < 8 or #raw > 128 then
        return nil, "密码长度需为 8–128 个字符"
    end
    return raw
end

local function full_permissions()
    return {
        all_apps = true,
        app_ids = setmetatable({}, { __serialize = "seq" }),
        licenses = true,
        sessions = true,
        settings = true,
        resources = true,
        software_manage = true,
    }
end

local function default_member_permissions()
    return {
        all_apps = true,
        app_ids = setmetatable({}, { __serialize = "seq" }),
        licenses = true,
        sessions = true,
        settings = false,
        resources = false,
        software_manage = false,
    }
end

local function normalize_permissions(role, raw)
    if role == "owner" then
        return full_permissions()
    end
    local base = default_member_permissions()
    if type(raw) ~= "table" then
        return base
    end
    local out = {
        all_apps = raw.all_apps == nil and true or raw.all_apps == true,
        app_ids = setmetatable({}, { __serialize = "seq" }),
    }
    local seen = {}
    if type(raw.app_ids) == "table" then
        for _, id in ipairs(raw.app_ids) do
            if type(id) == "string" and #id > 0 and #id <= 64 and not seen[id] then
                seen[id] = true
                out.app_ids[#out.app_ids + 1] = id
                if #out.app_ids >= 200 then
                    break
                end
            end
        end
    end
    for _, key in ipairs(CAPABILITY_KEYS) do
        if raw[key] ~= nil then
            out[key] = raw[key] == true
        else
            out[key] = base[key]
        end
    end
    return out
end

local function project_user(row)
    return {
        id = row.id,
        username = row.username,
        role = row.role,
        enabled = row.enabled,
        created_at = row.created_at,
        updated_at = row.updated_at,
        permissions = normalize_permissions(row.role, row.permissions),
    }
end

function auth.is_owner(session)
    return session ~= nil and session.role == "owner"
end

function auth.can(session, capability)
    if not session then
        return false
    end
    if session.role == "owner" then
        return true
    end
    local perms = session.permissions
    return type(perms) == "table" and perms[capability] == true
end

function auth.can_access_app(session, app_id)
    if not session then
        return false
    end
    if session.role == "owner" then
        return true
    end
    local perms = session.permissions
    if type(perms) ~= "table" then
        return false
    end
    if perms.all_apps then
        return true
    end
    if session.app_id_set then
        return session.app_id_set[app_id] == true
    end
    if type(perms.app_ids) == "table" then
        for _, id in ipairs(perms.app_ids) do
            if id == app_id then
                return true
            end
        end
    end
    return false
end

local function cached_user_view(user_id)
    local entry = user_cache[user_id]
    if entry then
        return entry
    end
    local user = users_space:get(user_id)
    if not user then
        return nil
    end
    local projected = project_user(user)
    local app_set = {}
    if type(projected.permissions.app_ids) == "table" then
        for _, id in ipairs(projected.permissions.app_ids) do
            app_set[id] = true
        end
    end
    entry = {
        enabled = user.enabled,
        user_id = user.id,
        username = user.username,
        role = user.role,
        permissions = projected.permissions,
        app_id_set = app_set,
        user = projected,
    }
    user_cache[user_id] = entry
    return entry
end

local function active_owner_count(exclude_id)
    local count = 0
    for _, row in users_space:pairs() do
        if row.role == "owner" and row.enabled and row.id ~= exclude_id then
            count = count + 1
        end
    end
    return count
end

local function revoke_user_sessions(user_id, keep_token_hash)
    local to_delete = {}
    for _, s in sessions_space.index.user_id:pairs(user_id) do
        if s.token_hash ~= keep_token_hash then
            to_delete[#to_delete + 1] = s.token_hash
        end
    end
    for i = 1, #to_delete do
        sessions_space:delete(to_delete[i])
    end
end

local function prune_expired_sessions()
    local now = now_sec()
    local expired = {}
    for _, s in sessions_space.index.expires_at:pairs(now, { iterator = "LE" }) do
        expired[#expired + 1] = s.token_hash
        if #expired >= 256 then
            break
        end
    end
    for i = 1, #expired do
        sessions_space:delete(expired[i])
    end
end

function auth.initialize()
    local users_format = {
        { name = "id", type = "string" },
        { name = "username", type = "string" },
        { name = "password_hash", type = "string" },
        { name = "salt", type = "string" },
        { name = "role", type = "string" },
        { name = "enabled", type = "boolean" },
        { name = "created_at", type = "unsigned" },
        { name = "updated_at", type = "unsigned" },
        { name = "permissions", type = "map", is_nullable = true },
    }
    users_space = schema.assert_space("admin_users", {
        temporary = false,
        format = users_format,
    })
    if not users_space then
        users_space = box.schema.space.create("admin_users", {
            engine = "memtx",
            format = users_format,
        })
    end
    users_space:create_index("primary", { parts = { "id" }, if_not_exists = true })
    users_space:create_index(
        "username",
        { parts = { "username" }, unique = true, if_not_exists = true }
    )

    sessions_space = box.space.admin_sessions
    if not sessions_space then
        sessions_space = box.schema.space.create("admin_sessions", {
            engine = "memtx",
            format = {
                { name = "token_hash", type = "string" },
                { name = "user_id", type = "string" },
                { name = "username", type = "string" },
                { name = "role", type = "string" },
                { name = "created_at", type = "unsigned" },
                { name = "expires_at", type = "unsigned" },
            },
        })
    end
    sessions_space:create_index("primary", { parts = { "token_hash" }, if_not_exists = true })
    sessions_space:create_index(
        "user_id",
        { parts = { "user_id" }, unique = false, if_not_exists = true }
    )
    sessions_space:create_index(
        "expires_at",
        { parts = { "expires_at" }, unique = false, if_not_exists = true }
    )
    user_cache = {}
    prune_expired_sessions()

    setup_token = nil
    setup_token_strict = false
    if users_space:len() == 0 then
        local env_user = os.getenv("TRAAUTH_ADMIN_USER")
        local env_pass = read_secret_env("TRAAUTH_ADMIN_PASS", "TRAAUTH_ADMIN_PASS_FILE")
        if env_user and env_user ~= "" and env_pass and env_pass ~= "" then
            local username, uerr = validate_username(env_user)
            assert(username, "TRAAUTH_ADMIN_USER 无效：" .. tostring(uerr))
            local password, perr = validate_password(env_pass)
            assert(password, "TRAAUTH_ADMIN_PASS 无效：" .. tostring(perr))
            local now = now_sec()
            local salt = random_hex(16)
            users_space:insert({
                random_hex(16),
                username,
                hash_password(password, salt),
                salt,
                "owner",
                true,
                now,
                now,
                full_permissions(),
            })
        else
            local env_token = read_secret_env("TRAAUTH_SETUP_TOKEN", "TRAAUTH_SETUP_TOKEN_FILE")
            if env_token and env_token ~= "" then
                setup_token = env_token
                setup_token_strict = true
            else
                setup_token = random_hex(16)
                setup_token_strict = false
            end
            log.info(
                "TraaAuth 尚未初始化管理员，一次性初始化令牌（Setup Token）：%s",
                setup_token
            )
        end
    end
end

function auth.reset_password_cli(username_raw, password_raw)
    local password, perr = validate_password(password_raw)
    assert(password, "新密码无效：" .. tostring(perr))
    local row
    if username_raw and username_raw ~= "" then
        local username, uerr = validate_username(username_raw)
        assert(username, "用户名无效：" .. tostring(uerr))
        row = users_space.index.username:get(username)
        assert(row, "找不到管理员账号：" .. username)
    else
        local owners = {}
        for _, item in users_space:pairs() do
            if item.role == "owner" then
                owners[#owners + 1] = item
            end
        end
        assert(#owners == 1, "请指定要重置密码的管理员用户名")
        row = owners[1]
    end
    local now = now_sec()
    local salt = random_hex(16)
    local pwhash = hash_password(password, salt)
    box.atomic(function()
        users_space:update(row.id, {
            { "=", 3, pwhash },
            { "=", 4, salt },
            { "=", 8, now },
        })
        revoke_user_sessions(row.id)
    end)
    user_cache[row.id] = nil
    audit.add("警告", "认证", "通过本机 CLI 重置了管理员密码：" .. row.username, "cli")
    return row.username
end

function auth.needs_setup()
    return users_space:len() == 0
end

local function create_session(user_row)
    local now = now_sec()
    local raw_token = random_hex(32)
    local token_hash = sha256_hex(raw_token)
    local expires_at = now + SESSION_TTL
    sessions_space:insert({
        token_hash,
        user_row.id,
        user_row.username,
        user_row.role,
        now,
        expires_at,
    })
    return raw_token, expires_at
end

function auth.setup(username_raw, password_raw, ip, provided_token)
    if users_space:len() > 0 then
        return nil, 409, "管理员已初始化，请直接登录"
    end
    if setup_token and (setup_token_strict or not is_loopback(ip)) then
        if type(provided_token) ~= "string" or not constant_equal(provided_token, setup_token) then
            return nil, 403, "请提供服务端启动日志中的初始化令牌"
        end
    end
    local username, uerr = validate_username(username_raw)
    if not username then
        return nil, 400, uerr
    end
    local password, perr = validate_password(password_raw)
    if not password then
        return nil, 400, perr
    end
    local now = now_sec()
    local salt = random_hex(16)
    local pwhash = hash_password(password, salt)
    local row, token, expires_at = box.atomic(function()
        if users_space:len() > 0 then
            return nil
        end
        local created = users_space:insert({
            random_hex(16),
            username,
            pwhash,
            salt,
            "owner",
            true,
            now,
            now,
            full_permissions(),
        })
        local tok, exp = create_session(created)
        return created, tok, exp
    end)
    if not row then
        return nil, 409, "管理员已初始化，请直接登录"
    end
    setup_token = nil
    setup_token_strict = false
    audit.add("信息", "认证", "首个超级管理员已初始化")
    audit.record("auth", "setup", {
        actor = username,
        ip = ip,
        target = row.id,
        result = "success",
        detail = "首个超级管理员已初始化",
    })
    return {
        token = token,
        expires_at = expires_at,
        user = project_user(row),
    }
end

function auth.login(username_raw, password_raw, ip)
    if users_space:len() == 0 then
        return nil, 409, "尚未初始化管理员账号"
    end
    if type(username_raw) ~= "string" or type(password_raw) ~= "string" then
        return nil, 400, "请填写用户名和密码"
    end
    local username = username_raw:match("^%s*(.-)%s*$")
    local row = users_space.index.username:get(username)
    if not row then
        hash_password(password_raw, "00000000000000000000000000000000")
        audit.add("警告", "认证", "管理端登录校验未通过")
        audit.record("auth", "login", {
            actor = username ~= "" and username or nil,
            ip = ip,
            result = "failure",
            detail = "用户名或密码错误",
        })
        return nil, 401, "用户名或密码错误"
    end
    local computed = hash_password(password_raw, row.salt)
    if not constant_equal(computed, row.password_hash) then
        audit.add("警告", "认证", "管理端登录校验未通过")
        audit.record("auth", "login", {
            actor = row.username,
            ip = ip,
            target = row.id,
            result = "failure",
            detail = "用户名或密码错误",
        })
        return nil, 401, "用户名或密码错误"
    end
    if not row.enabled then
        audit.record("auth", "login", {
            actor = row.username,
            ip = ip,
            target = row.id,
            result = "denied",
            detail = "账号已停用",
        })
        return nil, 403, "该账号已停用"
    end
    prune_expired_sessions()
    local token, expires_at = create_session(row)
    audit.add("信息", "认证", "成员 " .. row.username .. " 已登录")
    audit.record("auth", "login", {
        actor = row.username,
        ip = ip,
        target = row.id,
        result = "success",
        detail = "管理端登录成功",
    })
    return {
        token = token,
        expires_at = expires_at,
        user = project_user(row),
    }
end

function auth.verify_token(raw_token)
    if type(raw_token) ~= "string" or #raw_token < 32 then
        return nil
    end
    local token_hash = sha256_hex(raw_token)
    local session = sessions_space:get(token_hash)
    if not session then
        return nil
    end
    local now = now_sec()
    if session.expires_at <= now then
        sessions_space:delete(token_hash)
        return nil
    end
    local entry = cached_user_view(session.user_id)
    if not entry or not entry.enabled then
        sessions_space:delete(token_hash)
        return nil
    end
    if session.expires_at - now < SESSION_TTL / 2 then
        sessions_space:update(token_hash, { { "=", 6, now + SESSION_TTL } })
    end
    return {
        token_hash = token_hash,
        user_id = entry.user_id,
        username = entry.username,
        role = entry.role,
        permissions = entry.permissions,
        app_id_set = entry.app_id_set,
        user = entry.user,
    }
end

function auth.logout(raw_token)
    if type(raw_token) == "string" and #raw_token >= 32 then
        sessions_space:delete(sha256_hex(raw_token))
    end
    return { ok = true }
end

function auth.list_users(session)
    if not auth.is_owner(session) then
        return nil, 403, "仅超级管理员可查看成员列表"
    end
    local list = setmetatable({}, { __serialize = "seq" })
    for _, row in users_space.index.username:pairs() do
        list[#list + 1] = project_user(row)
    end
    return { items = list }
end

function auth.create_user(session, input, ip)
    if not auth.is_owner(session) then
        return nil, 403, "仅超级管理员可创建成员"
    end
    if type(input) ~= "table" then
        return nil, 400, "缺少参数"
    end
    local username, uerr = validate_username(input.username)
    if not username then
        return nil, 400, uerr
    end
    local password, perr = validate_password(input.password)
    if not password then
        return nil, 400, perr
    end
    local role = input.role == "owner" and "owner" or "admin"
    if users_space.index.username:get(username) then
        return nil, 409, "用户名已存在"
    end
    local perms = normalize_permissions(role, input.permissions)
    local now = now_sec()
    local salt = random_hex(16)
    local row = users_space:insert({
        random_hex(16),
        username,
        hash_password(password, salt),
        salt,
        role,
        true,
        now,
        now,
        perms,
    })
    audit.add("信息", "成员", "已创建成员账号 " .. username, session.username)
    audit.record("admin", "create", {
        actor = session.username,
        ip = ip,
        target = username,
        result = "success",
        detail = "role=" .. role,
    })
    return project_user(row)
end

function auth.update_user(session, input, ip)
    if not auth.is_owner(session) then
        return nil, 403, "仅超级管理员可修改成员"
    end
    local username = type(input) == "table" and input.username
    if type(username) ~= "string" or username == "" then
        return nil, 400, "缺少成员账号"
    end
    local target = users_space.index.username:get(username)
    if not target then
        return nil, 404, "成员不存在"
    end
    local next_enabled = target.enabled
    if input.enabled ~= nil then
        if type(input.enabled) ~= "boolean" then
            return nil, 400, "启用状态无效"
        end
        next_enabled = input.enabled
    end
    local next_role = target.role
    if input.role ~= nil then
        if input.role ~= "owner" and input.role ~= "admin" then
            return nil, 400, "角色无效"
        end
        next_role = input.role
    end
    if target.role == "owner" and (not next_enabled or next_role ~= "owner") then
        if active_owner_count(target.id) < 1 then
            return nil, 409, "至少需保留一名启用的超级管理员"
        end
    end
    local next_perms = input.permissions ~= nil
            and normalize_permissions(next_role, input.permissions)
        or normalize_permissions(next_role, target.permissions)
    local next_hash = target.password_hash
    local next_salt = target.salt
    local revoke_all = not next_enabled
    if input.password ~= nil and input.password ~= "" then
        local password, perr = validate_password(input.password)
        if not password then
            return nil, 400, perr
        end
        next_salt = random_hex(16)
        next_hash = hash_password(password, next_salt)
        revoke_all = true
    end
    local updated = users_space:replace({
        target.id,
        target.username,
        next_hash,
        next_salt,
        next_role,
        next_enabled,
        target.created_at,
        now_sec(),
        next_perms,
    })
    user_cache[target.id] = nil
    if revoke_all then
        revoke_user_sessions(target.id, target.id == session.user_id and session.token_hash or nil)
    end
    audit.add(
        "信息",
        "成员",
        "已更新成员 " .. target.username .. " 的配置或权限",
        session.username
    )
    audit.record("admin", "update", {
        actor = session.username,
        ip = ip,
        target = target.username,
        result = "success",
        detail = "role=" .. next_role .. ",enabled=" .. tostring(next_enabled),
    })
    return project_user(updated)
end

function auth.delete_user(session, input, ip)
    if not auth.is_owner(session) then
        return nil, 403, "仅超级管理员可删除成员"
    end
    local username = type(input) == "table" and input.username
    if type(username) ~= "string" or username == "" then
        return nil, 400, "缺少成员账号"
    end
    local target = users_space.index.username:get(username)
    if not target then
        return nil, 404, "成员不存在"
    end
    if target.id == session.user_id then
        return nil, 409, "不能删除当前登录账号"
    end
    if target.role == "owner" and active_owner_count(target.id) < 1 then
        return nil, 409, "至少需保留一名启用的超级管理员"
    end
    revoke_user_sessions(target.id)
    users_space:delete(target.id)
    user_cache[target.id] = nil
    audit.add("信息", "成员", "已删除成员账号 " .. target.username, session.username)
    audit.record("admin", "delete", {
        actor = session.username,
        ip = ip,
        target = target.username,
        result = "success",
        detail = "删除成员账号",
    })
    return { id = target.id }
end

function auth.change_password(session, input, ip)
    if type(input) ~= "table" then
        return nil, 400, "缺少参数"
    end
    local target = users_space:get(session.user_id)
    if not target then
        return nil, 404, "当前账号不存在"
    end
    if type(input.current_password) ~= "string" then
        return nil, 400, "请填写当前密码"
    end
    if
        not constant_equal(hash_password(input.current_password, target.salt), target.password_hash)
    then
        audit.record("auth", "change_password", {
            actor = target.username,
            ip = ip,
            target = target.username,
            result = "failure",
            detail = "当前密码错误",
        })
        return nil, 401, "当前密码错误"
    end
    local next_pw, perr = validate_password(input.new_password)
    if not next_pw then
        return nil, 400, perr
    end
    local next_salt = random_hex(16)
    users_space:replace({
        target.id,
        target.username,
        hash_password(next_pw, next_salt),
        next_salt,
        target.role,
        target.enabled,
        target.created_at,
        now_sec(),
        normalize_permissions(target.role, target.permissions),
    })
    user_cache[target.id] = nil
    revoke_user_sessions(target.id, session.token_hash)
    audit.add("信息", "认证", "成员 " .. target.username .. " 修改了登录密码", target.username)
    audit.record("auth", "change_password", {
        actor = target.username,
        ip = ip,
        target = target.username,
        result = "success",
        detail = "修改登录密码",
    })
    return { ok = true }
end

return auth
