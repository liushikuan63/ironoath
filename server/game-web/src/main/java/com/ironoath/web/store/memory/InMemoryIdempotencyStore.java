package com.ironoath.web.store.memory;

import com.ironoath.core.idempotency.IdempotencyStore;

import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 职责：幂等存储的内存实现 —— 供 dev 与单测使用。
 * 依赖：game-core 的 IdempotencyStore 端口。
 *
 * <p>与 Mongo 实现语义一致：{@link #tryClaim} 原子占用，过期后可重新占用。
 * 过期判定用调用方传入的 {@code nowMs}，不读系统时钟 —— 这样单测能直接把时间推进到过期之后，
 * 不需要真的 sleep 24 小时。
 */
public final class InMemoryIdempotencyStore implements IdempotencyStore {

    private record Entry(long expireAt, String ownerId) {}

    private final Map<String, Entry> entries = new ConcurrentHashMap<>();

    @Override
    public Optional<Claim> tryClaim(String requestId, long nowMs, long ttlMs) {
        Claim claim = Claim.create(requestId);
        return acquire(requestId, nowMs, ttlMs, claim.ownerId()) ? Optional.of(claim) : Optional.empty();
    }

    @Override
    public boolean tryAcquire(String requestId, long nowMs, long ttlMs) {
        return acquire(requestId, nowMs, ttlMs, null);
    }

    private boolean acquire(String requestId, long nowMs, long ttlMs, String ownerId) {
        if (requestId == null || requestId.isBlank()) {
            throw new IllegalArgumentException("requestId 不得为空");
        }
        if (ttlMs <= 0L) {
            throw new IllegalArgumentException("ttlMs 必须为正数，实际=" + ttlMs);
        }
        Entry candidate = new Entry(nowMs + ttlMs, ownerId);
        Entry winner = entries.compute(requestId, (key, existing) ->
                existing == null || existing.expireAt() <= nowMs ? candidate : existing);
        // 旧式占用也可能拥有相同的到期时间，必须核对本次实际写入的对象。
        return winner == candidate;
    }

    @Override
    public void releaseClaim(Claim claim) {
        release(claim.requestId(), claim.ownerId());
    }

    @Override
    public void release(String requestId) {
        release(requestId, null);
    }

    private void release(String requestId, String ownerId) {
        if (requestId != null) {
            entries.computeIfPresent(requestId, (key, entry) ->
                    Objects.equals(entry.ownerId(), ownerId) ? null : entry);
        }
    }

    /** 测试辅助：清掉所有已过期的键，模拟 Mongo TTL 索引的后台回收。 */
    public int purgeExpired(long nowMs) {
        int before = entries.size();
        entries.entrySet().removeIf(e -> e.getValue().expireAt() <= nowMs);
        return before - entries.size();
    }

    public int size() {
        return entries.size();
    }
}
