-- 纯在线防破解模块：抗撞机/抗漂移模糊硬件指纹、强制环境风控信号、心跳远程完整性证明。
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

local function ct_equal(a, b)
    if type(a) ~= "string" or type(b) ~= "string" or #a ~= #b then
        return false
    end
    local diff = 0
    for i = 1, #a do
        if a:byte(i) ~= b:byte(i) then
            diff = diff + 1
        end
    end
    return diff == 0
end

local function extract_profile_parts(saved)
    if type(saved) ~= "table" then
        return nil, nil, 0
    end
    if type(saved.current) == "table" then
        local baseline = type(saved.baseline) == "table" and saved.baseline or saved.current
        return saved.current, baseline, tonumber(saved.drift_count) or 0
    end
    -- 兼容旧版平铺结构：把旧画像同时视为 current 与 baseline。
    return saved, saved, 0
end

local function factors_equal(a, b)
    for key in pairs(FACTOR_WEIGHTS) do
        if a[key] ~= b[key] then
            return false
        end
    end
    return true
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
        local current, baseline, drift_count = extract_profile_parts(card.device_profiles[dev_id])
        if current then
            local cur_score = shield.similarity(factors, current)
            local base_score = shield.similarity(factors, baseline)
            local exact_cur = factors_equal(factors, current)
            local drift_ok = exact_cur or (drift_count < MAX_DRIFT_COUNT)
            if cur_score >= threshold and base_score >= threshold and drift_ok and cur_score > best_score then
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
    local current, baseline, drift_count = extract_profile_parts(existing)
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

-- 校验客户端上报的环境风险信号（VM / 调试器 / 注入）：
-- 开启 block_vm 或 block_debugger 时，不允许缺省不传 env_signals 绕过校验。
function shield.check_env(ctx)
    local block_vm = ctx.settings.block_vm == true
    local block_debugger = ctx.settings.block_debugger == true
    local signals = ctx.input.env_signals
    if signals == nil then
        if block_vm then
            ctx.reject(403, "当前软件要求客户端上报运行环境安全信号")
        end
        if block_debugger then
            local action = ctx.settings.attestation_action or defaults.attestation_action
            if action == "degrade" then
                return { tainted = true, taint_reason = "env_missing", taint_at = ctx.now }
            end
            ctx.reject(403, "当前软件要求客户端上报运行环境安全信号")
        end
        return nil
    end
    if type(signals) ~= "table" then
        ctx.reject(400, "环境风险信号格式无效")
    end
    for _, field in ipairs({ "vm", "debugger", "hooked" }) do
        if signals[field] ~= nil and type(signals[field]) ~= "boolean" then
            ctx.reject(400, "环境风险信号字段必须为布尔值")
        end
    end
    if block_vm then
        if signals.vm == nil then
            ctx.reject(403, "当前软件要求客户端上报虚拟机检测信号")
        end
        if signals.vm == true then
            ctx.reject(403, "当前软件禁止在虚拟机环境中运行")
        end
    end
    if block_debugger then
        local action = ctx.settings.attestation_action or defaults.attestation_action
        if signals.debugger == true or signals.hooked == true then
            if action == "degrade" then
                return { tainted = true, taint_reason = "env_risk", taint_at = ctx.now }
            end
            ctx.reject(403, "检测到调试器或注入风险环境")
        end
        if signals.debugger == nil then
            if action == "degrade" then
                return { tainted = true, taint_reason = "env_missing", taint_at = ctx.now }
            end
            ctx.reject(403, "当前软件要求客户端上报调试器检测信号")
        end
    end
    return nil
end

-- 校验心跳远程完整性证明：
-- 支持随机区间抽检、摘要白名单与纯挑战，并支持可选 attest_env（如 "v0d0h0"）密码学绑定环境信号。
function shield.verify_attestation(ctx, nonce, proof, probe, attest_env)
    if type(nonce) ~= "string" or nonce == "" or type(proof) ~= "string" or #proof ~= 64 then
        return false
    end
    local secret = ctx.settings.attest_secret or ""
    if secret == "" then
        return false
    end
    local env_prefix = ""
    if attest_env ~= nil then
        if type(attest_env) ~= "string" or not attest_env:match("^v[01]d[01]h[01]$") then
            return false
        end
        if ctx.settings.block_vm == true and attest_env:sub(2, 2) == "1" then
            return false
        end
        if
            ctx.settings.block_debugger == true
            and (attest_env:sub(4, 4) == "1" or attest_env:sub(6, 6) == "1")
        then
            return false
        end
        env_prefix = ":" .. attest_env
    end
    if type(probe) == "table" and type(probe.digest) == "string" and probe.digest ~= "" then
        local payload = nonce
            .. env_prefix
            .. ":"
            .. tostring(probe.offset)
            .. ":"
            .. tostring(probe.length)
            .. ":"
            .. probe.digest
        return ct_equal(proof, ctx.hmac_sha256(secret, payload))
    end
    local digests = ctx.settings.attest_digests
    if type(digests) == "table" and #digests > 0 then
        for _, digest in ipairs(digests) do
            if type(digest) == "string" and digest ~= "" then
                local expected = ctx.hmac_sha256(secret, nonce .. env_prefix .. ":" .. digest)
                if ct_equal(proof, expected) then
                    return true
                end
            end
        end
        return false
    end
    return ct_equal(proof, ctx.hmac_sha256(secret, nonce .. env_prefix))
end

return shield
