-- 按动作惰性加载业务模块，避免单次公开/心跳请求重复解析整个后台模块树。
local hooks = require("backend.hooks")
local defaults = require("config").defaults

local scope = require("traaauth").scope
local eager = not scope

local function lazy(mod, field)
    if eager then
        local target = require(mod)
        local fn = field and target[field] or target
        assert(
            type(fn) == "function",
            mod .. (field and ("." .. field) or "") .. " 必须是函数"
        )
        return fn
    end
    return function(ctx)
        local target = require(mod)
        return field and target[field](ctx) or target(ctx)
    end
end

local manage
if not scope or scope == "manage" then
    manage = {
        dashboard = lazy("backend.dashboard", "dashboard"),
        licenses = lazy("backend.licenses", "list"),
        issue = lazy("backend.licenses", "issue"),
        issue_many = lazy("backend.licenses", "issue_many"),
        edit_license = lazy("backend.licenses", "edit_license"),
        freeze = lazy("backend.licenses", "freeze"),
        thaw = lazy("backend.licenses", "thaw"),
        ban = lazy("backend.licenses", "ban"),
        unban = lazy("backend.licenses", "unban"),
        revoke = lazy("backend.licenses", "revoke"),
        unbind = lazy("backend.licenses", "unbind"),
        card_types = lazy("backend.card_types", "list"),
        save_card_type = lazy("backend.card_types", "save"),
        toggle_card_type = lazy("backend.card_types", "toggle"),
        delete_card_type = lazy("backend.card_types", "delete"),
        policy_defaults = function()
            return {
                verify_interval = defaults.verify_interval,
                session_timeout = defaults.session_timeout,
            }
        end,
        sessions = lazy("backend.sessions", "list"),
    }
    manage.devices = lazy("backend.devices", "list")
    manage.disconnect = lazy("backend.sessions", "disconnect")
    manage.vars_list = lazy("backend.vars", "list")
    manage.vars_set = lazy("backend.vars", "set")
    manage.vars_toggle = lazy("backend.vars", "toggle")
    manage.vars_delete = lazy("backend.vars", "delete")
    manage.users = lazy("backend.users", "list")
    manage.user_detail = lazy("backend.users", "detail")
    manage.create_user = lazy("backend.users", "create")
    manage.edit_user = lazy("backend.users", "edit")
    manage.user_ban = lazy("backend.users", "ban")
    manage.user_unban = lazy("backend.users", "unban")
    manage.delete_user = lazy("backend.users", "delete")
    manage.assign_member = lazy("backend.users", "manage_assign_member")
    manage.remove_member = lazy("backend.users", "manage_remove_member")
end

local permissions = {
    dashboard = "public",
    licenses = "licenses",
    issue = "licenses",
    issue_many = "licenses",
    edit_license = "licenses",
    assign_member = "licenses",
    remove_member = "licenses",
    freeze = "licenses",
    thaw = "licenses",
    ban = "licenses",
    unban = "licenses",
    revoke = "licenses",
    card_types = "licenses",
    save_card_type = "licenses",
    toggle_card_type = "licenses",
    delete_card_type = "licenses",
    users = "licenses",
    user_detail = "licenses",
    create_user = "licenses",
    edit_user = "licenses",
    user_ban = "licenses",
    user_unban = "licenses",
    delete_user = "licenses",
    sessions = "sessions",
    devices = "sessions",
    unbind = "sessions",
    disconnect = "sessions",
    policy_defaults = "settings",
    vars_list = "settings",
    vars_set = "settings",
    vars_toggle = "settings",
    vars_delete = "settings",
}

return {
    manage = manage,
    permissions = permissions,
    hooks = hooks,
    internal = {
        push = lazy("backend.heartbeat", "push"),
        close = lazy("backend.sessions", "close"),
    },
    public = {
        authenticate = lazy("backend.users", "authenticate"),
        login = lazy("backend.auth", "login"),
        register = lazy("backend.users", "register"),
        claim_license = lazy("backend.users", "claim_license"),
        renew_license = lazy("backend.users", "renew_license"),
        assign_member = lazy("backend.users", "public_assign_member"),
        remove_member = lazy("backend.users", "public_remove_member"),
        change_password = lazy("backend.users", "change_password"),
        unbind = lazy("backend.auth", "unbind"),
        confirm = lazy("backend.heartbeat", "confirm"),
        logout = lazy("backend.sessions", "logout"),
        vars = lazy("backend.vars", "public_read"),
    },
}
