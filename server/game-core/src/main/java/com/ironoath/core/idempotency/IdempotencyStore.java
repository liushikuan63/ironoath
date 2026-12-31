package com.ironoath.core.idempotency;

import java.util.Optional;
import java.util.UUID;

/**
 * 职责：请求幂等存储端口 —— 保证同一 {@code requestId} 只被处理一次。
 * 依赖：无（纯接口）。
 *
 * <p>B00 Java 五大技术陷阱第 3 条：并发扣资源必须「分布式锁 + 事务 + requestId 幂等」。
 * 客户端断网重连会重放离线队列里的请求（B01 NetModule 能力），没有幂等就会重复扣资源、
 * 重复造兵、重复领奖。这是所有写接口的共同前置，因此抽成端口放在 game-core。
 *
 * <p>TTL 来自 contract/config/global.json 的 {@code REQUEST_ID_TTL_SECONDS}，
 * 必须大于客户端离线队列的最长滞留时间。
 */
public interface IdempotencyStore {

    /** 每次成功占用独有的凭据。即使同一毫秒释放后重新占用，前一次也不能释放后一次。 */
    record Claim(String requestId, String ownerId) {
        public Claim {
            if (requestId == null || requestId.isBlank()) {
                throw new IllegalArgumentException("requestId 不得为空");
            }
            if (ownerId == null || ownerId.isBlank()) {
                throw new IllegalArgumentException("ownerId 不得为空");
            }
        }

        public static Claim create(String requestId) {
            return new Claim(requestId, UUID.randomUUID().toString());
        }
    }

    /** 按服务端时钟原子占用或续占到期键。未到期返回空，存储故障向上抛出。 */
    Optional<Claim> tryClaim(String requestId, long nowMs, long ttlMs);

    /** 写前失败时用原凭据释放，过期后已易主则无操作。成功后保留占用直至到期。 */
    void releaseClaim(Claim claim);

    /** 兼容旧调用，与带凭据的请求共享同一去重窗口。新业务使用 {@link #tryClaim}。 */
    boolean tryAcquire(String requestId, long nowMs, long ttlMs);

    /** 仅兼容旧式无凭据占用，禁止释放带凭据的记录。 */
    void release(String requestId);
}
