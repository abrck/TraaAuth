local sessions = require("backend.sessions")
local shield = require("backend.shield")
local defaults = require("config").defaults

local calls = {}

function calls.push(ctx)
    local slot, live = sessions.check(ctx)
    local info = live.info
    local remaining = info.deadline - ctx.now
    local interval = sessions.interval(ctx)
    if info.touched == info.started and interval > 1 then
        local spread = math.min(interval / 2, interval - 1)
        interval = interval - spread * tonumber(info.id:sub(1, 4), 16) / 65535
    end
    local delay = info.touched + interval - ctx.now
    local expires = info.license_expires or math.huge
    if delay <= 0 and not live.challenge then
        live.challenge = ctx.random()
        local attest
        if ctx.settings.require_attestation == true then
            local nonce = ctx.random():sub(1, 32)
            live.attest_nonce = nonce
            local probes = ctx.settings.attest_probes
            if type(probes) == "table" and #probes > 0 then
                local pick = ((tonumber(ctx.random():sub(1, 8), 16) or 0) % #probes) + 1
                local probe = probes[pick]
                live.attest_probe = {
                    offset = probe.offset,
                    length = probe.length,
                    digest = probe.digest,
                }
                attest = {
                    nonce = nonce,
                    tag = "region_probe",
                    offset = probe.offset,
                    length = probe.length,
                }
            else
                live.attest_probe = nil
                attest = { nonce = nonce, tag = "code_integrity" }
            end
        else
            live.attest_nonce = nil
            live.attest_probe = nil
        end
        ctx.live.set(slot, live, remaining)
        return {
            type = "verify",
            challenge = live.challenge,
            attest = attest,
            follow = { watch = info.id, wait = math.min(remaining, expires - ctx.now) },
        }
    end
    return {
        watch = info.id,
        wait = math.min(live.challenge and remaining or delay, remaining, expires - ctx.now),
    }
end

function calls.confirm(ctx)
    local slot, live = sessions.check(ctx)
    if type(ctx.input.challenge) ~= "string" or live.challenge ~= ctx.input.challenge then
        ctx.reject(409, "验证请求无效或已处理")
    end
    local expected_nonce = live.attest_nonce
    local expected_probe = live.attest_probe
    live.challenge = nil
    live.attest_nonce = nil
    live.attest_probe = nil
    if expected_nonce then
        if
            not shield.verify_attestation(
                ctx,
                expected_nonce,
                ctx.input.attest_proof,
                expected_probe,
                ctx.input.attest_env
            )
        then
            local action = ctx.settings.attestation_action or defaults.attestation_action
            if action == "degrade" then
                live.info.tainted = true
                live.info.taint_reason = "attestation_failed"
                live.info.taint_at = ctx.now
            else
                local info = live.info
                info.status, info.ended = "attestation_failed", ctx.now
                ctx.live.set(
                    "recent:" .. info.id,
                    info,
                    math.max(1, info.deadline + 300 - ctx.now),
                    true
                )
                ctx.live.delete(slot, true)
                ctx.reject(403, "客户端完整性校验失败")
            end
        end
    end
    local lease_timeout = sessions.timeout(ctx)
    local expires = live.info.license_expires
    local verify_interval = sessions.interval(ctx)
    sessions.touch(ctx, slot, live, lease_timeout, verify_interval)
    ctx.notify(live.info.id, math.min(verify_interval, lease_timeout, (expires or math.huge) - ctx.now))
    return { valid_for = math.min(lease_timeout, (expires or math.huge) - ctx.now) }
end

return calls
