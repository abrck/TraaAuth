local auth = require("backend.auth")
local sessions = require("backend.sessions")
local calls = require("backend.calls")
local vars = require("backend.vars")
local users = require("backend.users")
local hooks = require("backend.hooks")

local manage
local scope = require("traaauth").scope
if not scope or scope == "manage" then
    manage = require("backend.licenses")
    manage.sessions = sessions.list
    manage.devices = require("backend.devices").list
    manage.disconnect = sessions.disconnect
    manage.integration = require("backend.integration")
    manage.vars_list = vars.list
    manage.vars_set = vars.set
    manage.vars_toggle = vars.toggle
    manage.vars_delete = vars.delete
    manage.users = users.list
    manage.user_detail = users.detail
    manage.create_user = users.create
    manage.edit_user = users.edit
    manage.user_ban = users.ban
    manage.user_unban = users.unban
    manage.delete_user = users.delete
    manage.assign_member = users.manage_assign_member
    manage.remove_member = users.manage_remove_member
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
    integration = "settings",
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
    internal = { push = calls.push, close = sessions.close },
    public = {
        authenticate = users.authenticate,
        login = auth.login,
        register = users.register,
        claim_license = users.claim_license,
        renew_license = users.renew_license,
        assign_member = users.public_assign_member,
        remove_member = users.public_remove_member,
        change_password = users.change_password,
        unbind = auth.unbind,
        confirm = calls.confirm,
        logout = sessions.logout,
        vars = vars.public_read,
    },
}
