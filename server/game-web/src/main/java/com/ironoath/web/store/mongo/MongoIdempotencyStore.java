package com.ironoath.web.store.mongo;

import com.ironoath.core.idempotency.IdempotencyStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;

import java.util.Date;
import java.util.Optional;

/**
 * 职责：幂等存储的 MongoDB 实现 —— 靠 {@code _id} 唯一性实现原子占用。
 * 依赖：Spring Data MongoDB、game-core 的 IdempotencyStore 端口。
 *
 * <p>为什么不用「先查后写」：两个并发请求会同时查到「不存在」，然后都认为自己拿到了幂等键，
 * 结果资源被扣两次。B00 陷阱 3 明确要求 requestId 幂等，实现必须是原子的。
 *
 * <p>TTL 索引每 60 秒才回收一次，所以过期键可能仍在表里。
 * {@link #tryClaim} 以主键和到期时间为条件一次写入。未过期的键不匹配，
 * 此时 upsert 的插入分支触发主键冲突，只有一个进程可以成功占用或续占。
 */
public final class MongoIdempotencyStore implements IdempotencyStore {

    private static final Logger LOG = LoggerFactory.getLogger(MongoIdempotencyStore.class);

    private final MongoTemplate mongo;

    public MongoIdempotencyStore(MongoTemplate mongo) {
        this.mongo = mongo;
    }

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
        Query expired = Query.query(Criteria.where("_id").is(requestId)
                .and("expireAt").lte(new Date(nowMs)));
        Update claim = new Update().set("createdAt", new Date(nowMs))
                .set("expireAt", new Date(nowMs + ttlMs));
        if (ownerId == null) {
            claim.unset("ownerId");
        } else {
            claim.set("ownerId", ownerId);
        }
        try {
            var result = mongo.upsert(expired, claim, RequestIdDocument.class, RequestIdDocument.COLLECTION);
            if (!result.wasAcknowledged()
                    || (result.getMatchedCount() != 1 && result.getUpsertedId() == null)) {
                throw new IllegalStateException("MongoDB 未确认请求号占用");
            }
            return true;
        } catch (DuplicateKeyException duplicate) {
            LOG.info("重复请求，已拒绝 requestId={}", requestId);
            return false;
        }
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
        if (requestId == null || requestId.isBlank()) {
            return;
        }
        // Mongo 对 null 的等值匹配也覆盖没有 ownerId 字段的旧记录。
        mongo.remove(Query.query(Criteria.where("_id").is(requestId).and("ownerId").is(ownerId)),
                RequestIdDocument.class, RequestIdDocument.COLLECTION);
    }
}
