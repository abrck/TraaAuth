-- 纯在线服务端安全原语：抗撞机/抗漂移模糊硬件指纹匹配 + 单 IP 认证防爆破冷却。
local defaults = require("config").defaults

local shield = {}

-- 明确区分唯一硬件锚点（board SMBIOS UUID/序列号、machine_guid、disk、tpm）与弱辅助因子（cpu）。
local FACTOR_WEIGHTS = {
    board = 35,
    machine_guid = 30,
    disk = 25,
    tpm = 35,
    cpu = 10,
}

local ANCHOR_FACTORS = {
    board = true,
    machine_guid = true,
    disk = true,
    tpm = true,
}

-- 允许单台绑定设备在不变初始基线（baseline）附近最多发生 1 次硬件变更漂移，防止“忒修斯之船”逐步换机。
local MAX_DRIFT_COUNT = 1
local IP_FAIL_PREFIX = "ip_fail:"

local function factors_equal(a, b)
    for key in pairs(FACTOR_WEIGHTS) do
        if a[key] ~= b[key] then
            return false
        end
    end
    return true
end

local function ip_fail_key(ctx)
    local ip = ctx.client and ctx.client.ip
    if type(ip) ~= "string" or ip == "" then
        return nil
    end
    return IP_FAIL_PREFIX .. ctx.sha256(ip)
end

local function ip_lock_policy(ctx)
    local max_failures = ctx.settings.max_auth_failures
    if max_failures == nil then
        max_failures = defaults.max_auth_failures
    end
    local lock_seconds = ctx.settings.auth_lock_seconds or defaults.auth_lock_seconds
    return max_failures, lock_seconds
end

-- 检查当前客户端 IP 是否处于认证防爆破冷却期。
function shield.check_ip_lock(ctx)
    local max_failures = ip_lock_policy(ctx)
    if max_failures <= 0 then
        return
    end
    local key = ip_fail_key(ctx)
    if not key then
        return
    end
    local rec = ctx.live.get(key)
    if rec and rec.locked_until and rec.locked_until > ctx.now then
        ctx.reject(429, "请求失败次数过多，请稍后再试")
    end
end

-- 记录一次客观认证/卡密校验失败（persist_on_reject = true，事务回滚后仍保留计数），超限立即 429 冷却。
function shield.record_ip_fail(ctx)
    local max_failures, lock_seconds = ip_lock_policy(ctx)
    if max_failures <= 0 then
        return
    end
    local key = ip_fail_key(ctx)
    if not key then
        return
    end
    local rec = ctx.live.get(key)
    local first = rec and rec.first or ctx.now
    if first + lock_seconds <= ctx.now then
        first = ctx.now
        rec = nil
    end
    local count = (rec and rec.count or 0) + 1
    if count >= max_failures then
        ctx.live.set(key, {
            count = count,
            first = first,
            locked_until = ctx.now + lock_seconds,
        }, lock_seconds, true)
        ctx.reject(429, "请求失败次数过多，请稍后再试")
    end
    local remaining = math.max(1, first + lock_seconds - ctx.now)
    ctx.live.set(key, { count = count, first = first }, remaining, true)
end

-- 认证成功后清除该 IP 的失败计数，避免正常用户偶发输错累积误锁。
function shield.clear_ip_fail(ctx)
    local key = ip_fail_key(ctx)
    if key then
        ctx.live.delete(key)
    end
end

-- 解析客户端上传的结构化硬件指纹因子，统一本地 SHA-256 归一化后比较与落盘。
function shield.parse_factors(ctx)
    local raw = ctx.input.device_factors
    if raw == nil then
        return nil
    end
    if type(raw) ~= "table" then
        ctx.reject(400, "硬件指纹因子格式无效")
    end
    local factors, count = {}, 0
    for k, v in pairs(raw) do
        if type(k) ~= "string" then
            ctx.reject(400, "硬件指纹因子键必须为字符串")
        end
        if FACTOR_WEIGHTS[k] then
            if type(v) ~= "string" or #v > 128 or v:find("%c") then
                ctx.reject(400, "硬件指纹因子值无效")
            end
            local trimmed = v:match("^%s*(.-)%s*$")
            if trimmed ~= "" then
                factors[k] = ctx.sha256(trimmed)
                count = count + 1
            end
        end
    end
    return count > 0 and factors or nil
end

-- 计算两组硬件因子的加权相似度：
-- 1) 分母固定为 saved 已存画像的全部有效因子权重和（杜绝客户端少报字段凑 1.0 分）；
-- 2) 至少 2 个公共维度，且至少命中 1 个唯一锚点因子（杜绝同型号 CPU/主板名撞机）。
function shield.similarity(incoming, saved)
    if type(incoming) ~= "table" or type(saved) ~= "table" then
        return 0, 0
    end
    local common, total_saved, matched, anchor_matched = 0, 0, 0, 0
    for key, weight in pairs(FACTOR_WEIGHTS) do
        if saved[key] then
            total_saved = total_saved + weight
            if incoming[key] then
                common = common + 1
                if incoming[key] == saved[key] then
                    matched = matched + weight
                    if ANCHOR_FACTORS[key] then
                        anchor_matched = anchor_matched + 1
                    end
                end
            end
        end
    end
    if common < 2 or anchor_matched < 1 or total_saved == 0 then
        return 0, common
    end
    return matched / total_saved, common
end

-- 在卡密已绑定设备中查找相似度最高且达到阈值的设备 ID（同时校验当前画像与不可变基线，防止逐步漂移换机）。
function shield.match_bound(ctx, card, factors)
    if not factors or type(card.device_profiles) ~= "table" then
        return nil, 0
    end
    local threshold = ctx.settings.fuzzy_device_threshold or defaults.fuzzy_device_threshold
    local best_id, best_score = nil, 0
    for _, dev_id in ipairs(card.devices or {}) do
        local profile = card.device_profiles[dev_id]
        if
            type(profile) == "table"
            and type(profile.current) == "table"
            and type(profile.baseline) == "table"
        then
            local current, baseline = profile.current, profile.baseline
            local drift_count = tonumber(profile.drift_count) or 0
            local cur_score = shield.similarity(factors, current)
            local base_score = shield.similarity(factors, baseline)
            local exact_cur = factors_equal(factors, current)
            local drift_ok = exact_cur or (drift_count < MAX_DRIFT_COUNT)
            if
                cur_score >= threshold
                and base_score >= threshold
                and drift_ok
                and cur_score > best_score
            then
                best_id, best_score = dev_id, cur_score
            end
        end
    end
    return best_id, best_score
end

-- 保存/更新设备的硬件指纹画像：首次绑定锁定不可变 baseline；后续变更在漂移上限内更新 current 并递增 drift_count。
function shield.merge_profile(card, dev_id, factors)
    if not factors then
        return
    end
    card.device_profiles = card.device_profiles or {}
    local existing = card.device_profiles[dev_id]
    if not existing then
        local baseline, current = {}, {}
        for key in pairs(FACTOR_WEIGHTS) do
            if factors[key] then
                baseline[key] = factors[key]
                current[key] = factors[key]
            end
        end
        card.device_profiles[dev_id] = {
            baseline = baseline,
            current = current,
            drift_count = 0,
        }
        return
    end
    local current, baseline = existing.current, existing.baseline
    local drift_count = existing.drift_count or 0
    local next_current = {}
    local changed = false
    for key in pairs(FACTOR_WEIGHTS) do
        local val = factors[key] or current[key]
        if val then
            next_current[key] = val
            if current[key] and factors[key] and factors[key] ~= current[key] then
                changed = true
            end
        end
    end
    if changed then
        drift_count = drift_count + 1
    end
    card.device_profiles[dev_id] = {
        baseline = baseline,
        current = next_current,
        drift_count = drift_count,
    }
end

return shield
