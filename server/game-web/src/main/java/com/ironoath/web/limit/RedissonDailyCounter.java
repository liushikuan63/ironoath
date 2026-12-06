package com.ironoath.web.limit;

import com.ironoath.core.limit.DailyCounter;
import org.redisson.api.RScript;
import org.redisson.api.RedissonClient;
import org.redisson.client.codec.StringCodec;

import java.time.Duration;
import java.util.List;
import java.util.Objects;

/**
 * Redis 多实例周期计数器，键名与既有部署兼容。
 *
 * <p>日周调用保留八天，赛季和永久调用显式选择 PERSISTENT。
 * 周期标签是任意字符串，不能凭标签形状推断保留策略。
 * 每次读、消费或退款都会在同一脚本内修正仍存活旧键的 TTL。
 * 已经自然过期的历史记录无法由计数器重建。
 *
 * <p>读取、比较、修改和首次设置 TTL 在一个 Lua 脚本内完成。
 * 比较使用非负十进制字符串，实际加减使用 Redis INCR/DECR，
 * 避免 Lua double 在 2^53 以上损失 long 精度。
 */
public final class RedissonDailyCounter implements DailyCounter {

    private static final String KEY_PREFIX = "ironoath:daily:";
    private static final Duration TTL = Duration.ofDays(8);
    private static final String COUNTER_SCRIPT = """
            local key = KEYS[1]
            local stored = redis.call('get', key)
            local current = stored or '0'
            if string.sub(current, 1, 1) == '-' then
                return redis.error_reply('counter must be nonnegative')
            end
            if stored then
                if ARGV[3] == 'persistent' then
                    redis.call('persist', key)
                elseif redis.call('pttl', key) == -1 then
                    redis.call('pexpire', key, ARGV[4])
                end
            end
            if ARGV[1] == 'used' then
                return current
            end
            if ARGV[1] == 'consume' then
                local limit = ARGV[2]
                if #current > #limit or (#current == #limit and current >= limit) then
                    return '0'
                end
                redis.call('incr', key)
                if not stored and ARGV[3] ~= 'persistent' then
                    redis.call('pexpire', key, ARGV[4])
                end
                return '1'
            end
            if current ~= '0' then
                redis.call('decr', key)
            end
            return '0'
            """;

    private final RScript script;

    public RedissonDailyCounter(RedissonClient redisson) {
        if (redisson == null) {
            throw new IllegalArgumentException("RedissonClient 不得为 null");
        }
        this.script = redisson.getScript(StringCodec.INSTANCE);
    }

    private static String key(String scope, String ownerId, String dayKey) {
        return KEY_PREFIX + scope + ":" + ownerId + ":" + dayKey;
    }

    @Override
    public boolean tryConsume(String scope, String ownerId, String dayKey, long limit) {
        return tryConsume(scope, ownerId, dayKey, limit, Retention.EIGHT_DAYS);
    }

    @Override
    public boolean tryConsume(String scope, String ownerId, String dayKey, long limit, Retention retention) {
        if (limit <= 0L) {
            throw new IllegalArgumentException("limit 必须为正数，实际=" + limit);
        }
        return execute("consume", scope, ownerId, dayKey, limit, retention) == 1L;
    }

    @Override
    public long used(String scope, String ownerId, String dayKey) {
        return used(scope, ownerId, dayKey, Retention.EIGHT_DAYS);
    }

    @Override
    public long used(String scope, String ownerId, String dayKey, Retention retention) {
        return execute("used", scope, ownerId, dayKey, 0L, retention);
    }

    @Override
    public void refund(String scope, String ownerId, String dayKey) {
        refund(scope, ownerId, dayKey, Retention.EIGHT_DAYS);
    }

    @Override
    public void refund(String scope, String ownerId, String dayKey, Retention retention) {
        execute("refund", scope, ownerId, dayKey, 0L, retention);
    }

    private long execute(String operation, String scope, String ownerId, String dayKey,
                         long limit, Retention retention) {
        if (scope == null || scope.isBlank() || ownerId == null || ownerId.isBlank()
                || dayKey == null || dayKey.isBlank()) {
            throw new IllegalArgumentException("scope / ownerId / dayKey 都不得为空");
        }
        Objects.requireNonNull(retention, "retention 不得为 null");
        String result = script.eval(RScript.Mode.READ_WRITE, COUNTER_SCRIPT, RScript.ReturnType.VALUE,
                List.of(key(scope, ownerId, dayKey)), operation, Long.toString(limit),
                retention == Retention.PERSISTENT ? "persistent" : "eight-days", Long.toString(TTL.toMillis()));
        return Long.parseLong(result);
    }
}
