-- 抗撞机/抗漂移模糊硬件指纹匹配：区分唯一硬件锚点与弱辅助因子，限制单设备漂移次数。
local defaults = require("config").defaults
local validate = require("backend.validate")

local fingerprint = {}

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

local MAX_DRIFT_COUNT = 1

local function factors_equal(a, b)
    for key in pairs(FACTOR_WEIGHTS) do
        if a[key] ~= b[key] then
            return false
        end
    end
    return true
end

function fingerprint.parse(ctx)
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
            local trimmed = validate.trim(v)
            if trimmed ~= "" then
                factors[k] = ctx.sha256(trimmed)
                count = count + 1
            end
        end
    end
    return count > 0 and factors or nil
end

function fingerprint.similarity(incoming, saved)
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

function fingerprint.match_bound(ctx, card, factors)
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
            local cur_score = fingerprint.similarity(factors, current)
            local base_score = fingerprint.similarity(factors, baseline)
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

function fingerprint.merge_profile(card, dev_id, factors)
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

return fingerprint
