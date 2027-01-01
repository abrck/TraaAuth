-- 概览趋势统计：强一致边界缓存（校验 data.version() 与自然过期/7天预警边界）+ 独立 sess: 前缀实时在线计数。
local entitlement = require("backend.entitlement")
local sessions = require("backend.sessions")
local validate = require("backend.validate")

local MAX_DASHBOARD_DAYS = 365
local SESS_FIRST = sessions.prefix(string.rep("0", 64))
local SESS_LAST = sessions.prefix(string.rep("f", 64))
local SESS_PREFIX_LEN = #sessions.PREFIX

local function format_day(z)
    local g = z + 719468
    local era = math.floor(g / 146097)
    local doe = g - era * 146097
    local yoe = math.floor(
        (doe - math.floor(doe / 1460) + math.floor(doe / 36524) - math.floor(doe / 146096)) / 365
    )
    local y = yoe + era * 400
    local doy = doe - (365 * yoe + math.floor(yoe / 4) - math.floor(yoe / 100))
    local mp = math.floor((5 * doy + 2) / 153)
    local d = doy - math.floor((153 * mp + 2) / 5) + 1
    local m = mp + (mp < 10 and 3 or -9)
    if m <= 2 then
        y = y + 1
    end
    return string.format("%04d-%02d-%02d", y, m, d)
end

local function parse_day(str)
    if type(str) ~= "string" then
        return nil
    end
    local ys, ms, ds = str:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
    if not ys then
        return nil
    end
    local y, m, d = tonumber(ys), tonumber(ms), tonumber(ds)
    if y < 1970 or y > 2100 or m < 1 or m > 12 or d < 1 or d > 31 then
        return nil
    end
    local max_d = 31
    if m == 4 or m == 6 or m == 9 or m == 11 then
        max_d = 30
    elseif m == 2 then
        local leap = (y % 4 == 0 and y % 100 ~= 0) or (y % 400 == 0)
        max_d = leap and 29 or 28
    end
    if d > max_d then
        return nil
    end
    local yy = m <= 2 and (y - 1) or y
    local era = math.floor(yy / 400)
    local yoe = yy - era * 400
    local doy = math.floor((153 * (m + (m > 2 and -3 or 9)) + 2) / 5) + d - 1
    local doe = yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy
    return era * 146097 + doe - 719468
end

local function resolve_range(ctx)
    local input = ctx.input
    local offset = input.offset
    if offset == nil then
        offset = 0
    elseif not validate.is_int(offset, -720, 840) then
        ctx.reject(400, "时区偏移参数无效")
    end
    local offset_sec = offset * 60
    local today_day = math.floor((ctx.now + offset_sec) / 86400)

    local from_raw, to_raw = input.from, input.to
    if from_raw ~= nil or to_raw ~= nil then
        local start_day = parse_day(from_raw)
        local end_day = parse_day(to_raw)
        if not start_day or not end_day or start_day > end_day then
            ctx.reject(
                400,
                "日期范围无效，请使用 YYYY-MM-DD 格式且起始日期不晚于结束日期"
            )
        end
        local span = end_day - start_day + 1
        if span > MAX_DASHBOARD_DAYS then
            ctx.reject(400, "日期范围最多支持 " .. MAX_DASHBOARD_DAYS .. " 天")
        end
        return start_day, end_day, span, today_day, offset_sec
    end

    local days = input.days
    if days == nil then
        days = 30
    elseif not validate.is_int(days, 1, MAX_DASHBOARD_DAYS) then
        ctx.reject(400, "时间范围需为 1–" .. MAX_DASHBOARD_DAYS .. " 天的整数")
    end
    return today_day - days + 1, today_day, days, today_day, offset_sec
end

local function dashboard(ctx)
    local start_day, end_day, span, today_day, offset_sec = resolve_range(ctx)
    local prev_start_day = start_day - span
    local now = ctx.now
    local expiring_cutoff = now + 7 * 86400
    local floor = math.floor
    local license_status = entitlement.license_status

    local ver = ctx.data.version()
    local cache_key = "stat:dash:"
        .. start_day
        .. ":"
        .. end_day
        .. ":"
        .. today_day
        .. ":"
        .. offset_sec
    local agg = ctx.live.get(cache_key)
    if not (agg and agg.ver == ver and (not agg.next_boundary or now < agg.next_boundary)) then
        local created_buckets, activated_buckets, users_buckets = {}, {}, {}
        for i = 1, span do
            created_buckets[i] = 0
            activated_buckets[i] = 0
            users_buckets[i] = 0
        end

        local total, activated_count, expiring_7d = 0, 0, 0
        local period_created, period_activated, period_users = 0, 0, 0
        local prev_created, prev_activated, prev_users = 0, 0, 0
        local today_created, today_activated, today_users = 0, 0, 0
        local next_boundary
        local status = {
            unused = 0,
            active = 0,
            expired = 0,
            frozen = 0,
            banned = 0,
            renewed = 0,
        }

        local after
        repeat
            local rows
            rows, after = ctx.data.page("license:", after)
            for i = 1, #rows do
                local card = rows[i].value
                local st = license_status(card, now)
                total = total + 1
                status[st] = (status[st] or 0) + 1

                local created = card.created
                if created then
                    local c_day = floor((created + offset_sec) / 86400)
                    if c_day >= start_day and c_day <= end_day then
                        period_created = period_created + 1
                        local bi = c_day - start_day + 1
                        created_buckets[bi] = created_buckets[bi] + 1
                    elseif c_day >= prev_start_day and c_day < start_day then
                        prev_created = prev_created + 1
                    end
                    if c_day == today_day then
                        today_created = today_created + 1
                    end
                end

                local activated = card.activated
                if activated then
                    activated_count = activated_count + 1
                    local a_day = floor((activated + offset_sec) / 86400)
                    if a_day >= start_day and a_day <= end_day then
                        period_activated = period_activated + 1
                        local bi = a_day - start_day + 1
                        activated_buckets[bi] = activated_buckets[bi] + 1
                    elseif a_day >= prev_start_day and a_day < start_day then
                        prev_activated = prev_activated + 1
                    end
                    if a_day == today_day then
                        today_activated = today_activated + 1
                    end
                end

                if st == "active" and card.expires and card.expires > now then
                    if card.expires <= expiring_cutoff then
                        expiring_7d = expiring_7d + 1
                        if not next_boundary or card.expires < next_boundary then
                            next_boundary = card.expires
                        end
                    else
                        local warn_at = card.expires - 7 * 86400
                        if not next_boundary or warn_at < next_boundary then
                            next_boundary = warn_at
                        end
                    end
                end
            end
        until not after

        local users_total = 0
        local user_after
        repeat
            local rows
            rows, user_after = ctx.data.page("user:", user_after)
            for i = 1, #rows do
                local user = rows[i].value
                users_total = users_total + 1
                local created = user.created
                if created then
                    local u_day = floor((created + offset_sec) / 86400)
                    if u_day >= start_day and u_day <= end_day then
                        period_users = period_users + 1
                        local bi = u_day - start_day + 1
                        users_buckets[bi] = users_buckets[bi] + 1
                    elseif u_day >= prev_start_day and u_day < start_day then
                        prev_users = prev_users + 1
                    end
                    if u_day == today_day then
                        today_users = today_users + 1
                    end
                end
            end
        until not user_after

        local series = {}
        for i = 1, span do
            series[i] = {
                day = format_day(start_day + i - 1),
                created = created_buckets[i],
                activated = activated_buckets[i],
                users = users_buckets[i],
            }
        end

        agg = {
            ver = ver,
            next_boundary = next_boundary,
            total = total,
            activated_count = activated_count,
            expiring_7d = expiring_7d,
            users_total = users_total,
            status = status,
            period = {
                created = period_created,
                activated = period_activated,
                users = period_users,
                prev_created = prev_created,
                prev_activated = prev_activated,
                prev_users = prev_users,
                today_created = today_created,
                today_activated = today_activated,
                today_users = today_users,
            },
            series = series,
        }
        ctx.live.set(cache_key, agg, 60)
    end

    -- 活跃会话严格隔离于 sess: 命名空间，零碰撞且精确统计在线数。
    local active_sessions, online_licenses = 0, 0
    local counts = ctx.live.counts(SESS_FIRST, SESS_LAST)
    local ids = {}
    for prefix in pairs(counts) do
        ids[#ids + 1] = prefix:sub(SESS_PREFIX_LEN + 1, SESS_PREFIX_LEN + 64)
    end
    if #ids <= 400 then
        for start = 1, #ids, 20 do
            local keys = {}
            local stop = math.min(start + 19, #ids)
            for i = start, stop do
                keys[#keys + 1] = "license:" .. ids[i]
            end
            local cards = ctx.data.get_many(keys)
            for i = start, stop do
                local id = ids[i]
                local card = cards["license:" .. id]
                if card and license_status(card, now) == "active" then
                    local c = counts[sessions.prefix(id)] or 0
                    if c > 0 then
                        active_sessions = active_sessions + c
                        online_licenses = online_licenses + 1
                    end
                end
            end
        end
    else
        for i = 1, #ids do
            local c = counts[sessions.prefix(ids[i])] or 0
            if c > 0 then
                active_sessions = active_sessions + c
                online_licenses = online_licenses + 1
            end
        end
    end

    return {
        total = agg.total,
        activated_count = agg.activated_count,
        sessions = active_sessions,
        online_licenses = online_licenses,
        expiring_7d = agg.expiring_7d,
        users_total = agg.users_total,
        status = agg.status,
        range = {
            from = format_day(start_day),
            to = format_day(end_day),
            days = span,
            today = format_day(today_day),
        },
        period = agg.period,
        series = agg.series,
    }
end

return {
    dashboard = dashboard,
}
