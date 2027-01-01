-- 令牌桶与有界键限速池。时间由调用方传入（单调秒），不阻塞、不逐项定时。
local throttle = {}

-- 解析 "<突发次数>/<每秒补充次数>"，未设置时返回默认值，格式非法返回 nil。
function throttle.parse(value, fallback)
    if value == nil or value == "" then
        return fallback
    end
    local burst, rate = value:match("^(%d+)/(%d+)$")
    burst, rate = tonumber(burst), tonumber(rate)
    if not burst or not rate or burst < 1 or burst > 1000000 or rate > 1000000 then
        return nil
    end
    return { burst = burst, rate = rate }
end

function throttle.new(burst, rate)
    return { burst = burst, rate = rate, tokens = burst, at = nil }
end

-- 有令牌则扣减一次并返回 true；burst 是积攒上限，rate 为 0 时不补充。
function throttle.allow(bucket, now)
    if not bucket.at then
        bucket.at = now
    end
    bucket.tokens = math.min(bucket.burst, bucket.tokens + (now - bucket.at) * bucket.rate)
    bucket.at = now
    if bucket.tokens < 1 then
        return false
    end
    bucket.tokens = bucket.tokens - 1
    return true
end

-- 有界键限速池：自动维护键数量上限并支持 reset 准确回收计数，消除各层重复实现与计数漂移。
function throttle.pool(burst, rate, max_keys)
    local limit = max_keys or 65536
    local buckets, count = {}, 0
    local pool = {}

    function pool.allow(key, now)
        local bucket = buckets[key]
        if not bucket then
            if count >= limit then
                buckets, count = {}, 0
            end
            count = count + 1
            bucket = throttle.new(burst, rate)
            buckets[key] = bucket
        end
        return throttle.allow(bucket, now)
    end

    function pool.reset(key)
        if buckets[key] ~= nil then
            buckets[key] = nil
            count = math.max(0, count - 1)
        end
    end

    return pool
end

return throttle
