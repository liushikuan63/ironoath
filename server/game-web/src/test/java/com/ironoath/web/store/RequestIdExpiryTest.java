package com.ironoath.web.store;

import static com.ironoath.web.store.mongo.RequestIdDocument.COLLECTION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.when;

import java.util.Date;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import com.ironoath.web.store.mongo.MongoIdempotencyStore;
import com.ironoath.web.store.mongo.RequestIdDocument;
import com.mongodb.client.result.UpdateResult;
import org.bson.Document;
import org.bson.types.ObjectId;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.UpdateDefinition;

class RequestIdExpiryTest {
    // 让 TTL 清理线程在实验期间看不到过期键，业务时钟由用例推进。
    private static final long NOW = System.currentTimeMillis() + 600_000L;
    private static final long TTL = 86_400_000L;
    private static TestMongo db;

    @BeforeAll
    static void open() {
        db = TestMongo.tryOpen();
    }

    @AfterAll
    static void close() {
        if (db != null) db.close();
    }

    private MongoTemplate mongo() {
        Assumptions.assumeTrue(db != null, "需要隔离 MongoDB");
        return db.template();
    }

    @Test
    void concurrentExpiryHasOneOwner() throws Exception {
        String id = "renew-once";
        MongoTemplate template = mongo();
        template.insert(new RequestIdDocument(id, new Date(NOW), new Date(NOW - TTL)), COLLECTION);
        var bothRead = new CountDownLatch(2);
        var firstDone = new CountDownLatch(1);
        var first = new MongoIdempotencyStore(observeLegacyRead(template, id, bothRead, null));
        var second = new MongoIdempotencyStore(observeLegacyRead(template, id, bothRead, firstDone));
        var pool = Executors.newFixedThreadPool(2);
        var start = new CountDownLatch(1);
        try {
            var a = pool.submit(() -> {
                start.await();
                try {
                    return first.tryAcquire(id, NOW, TTL);
                } finally {
                    firstDone.countDown();
                }
            });
            var b = pool.submit(() -> {
                start.await();
                return second.tryAcquire(id, NOW, TTL);
            });
            start.countDown();
            assertThat(List.of(a.get(15, TimeUnit.SECONDS), b.get(15, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(first.tryAcquire(id, NOW + 1, TTL)).isFalse();
            assertThat(template.findById(id, RequestIdDocument.class, COLLECTION))
                    .isEqualTo(new RequestIdDocument(id, new Date(NOW + TTL), new Date(NOW)));
        } finally {
            pool.shutdownNow();
        }
    }

    // 只控制旧版的读后删除时序。读写都进真实库，原子写入无需经过读屏障。
    private MongoTemplate observeLegacyRead(MongoTemplate template, String id,
                                           CountDownLatch bothRead, CountDownLatch waitFor) {
        MongoTemplate observed = spy(template);
        doAnswer(call -> {
            Object old = call.callRealMethod();
            bothRead.countDown();
            assertThat(bothRead.await(5, TimeUnit.SECONDS)).isTrue();
            if (waitFor != null) assertThat(waitFor.await(5, TimeUnit.SECONDS)).isTrue();
            return old;
        }).when(observed).findById(id, RequestIdDocument.class, COLLECTION);
        return observed;
    }

    @Test
    void existingAndNewIdsKeepTheirOriginalBsonType() {
        MongoTemplate template = mongo();
        var entries = template.getCollection(COLLECTION);
        var keys = new MongoIdempotencyStore(template);
        for (String id : List.of("ordinary-request", "ABCDEF0123456789ABCDEF01", "abcdef0123456789abcdef02")) {
            var key = new Document("_id", ObjectId.isValid(id) ? new ObjectId(id) : id);
            template.insert(new RequestIdDocument(id, new Date(NOW), new Date(NOW - TTL)), COLLECTION);
            var previous = entries.find(key).first();
            assertThat(previous).isNotNull();
            assertThat(keys.tryAcquire(id, NOW - 1, TTL)).isFalse();
            assertThat(entries.find(key).first()).isEqualTo(previous);
            assertThat(keys.tryAcquire(id, NOW, TTL)).isTrue();
            assertThat(keys.tryAcquire(id, NOW, TTL)).isFalse();
            assertThat(entries.find(key).first()).containsEntry("createdAt", new Date(NOW))
                    .containsEntry("expireAt", new Date(NOW + TTL));
            keys.release(id);
            assertThat(entries.countDocuments(key)).isZero();
            assertThat(keys.tryAcquire(id, NOW + 1, TTL)).isTrue();
            assertThat(entries.countDocuments(key)).isOne();
            if (ObjectId.isValid(id)) {
                assertThat(entries.countDocuments(new Document("_id", id))).isZero();
                assertThat(keys.tryAcquire(id.toLowerCase(java.util.Locale.ROOT), NOW + 1, TTL)).isFalse();
            }
            keys.release(id);
            assertThat(entries.countDocuments(key)).isZero();
        }
    }

    @Test
    void deletedKeyIsAvailableButMissingExpiryCannotBeOverwritten() {
        MongoTemplate template = mongo();
        var entries = template.getCollection(COLLECTION);
        var keys = new MongoIdempotencyStore(template);
        for (var old : List.of(new Document("_id", "missing-expiry"),
                new Document("_id", "null-expiry").append("expireAt", null))) {
            entries.insertOne(old);
            String id = old.getString("_id");
            assertThat(keys.tryAcquire(id, NOW, TTL)).isFalse();
            assertThat(entries.find(new Document("_id", id)).first()).isEqualTo(old);
        }
        String id = "ttl-collected";
        assertThat(keys.tryAcquire(id, NOW, TTL)).isTrue();
        assertThat(entries.deleteOne(new Document("_id", id)).getDeletedCount()).isOne();
        assertThat(keys.tryAcquire(id, NOW + TTL, TTL)).isTrue();
        assertThat(keys.tryAcquire(id, NOW + TTL, TTL)).isFalse();
    }

    @Test
    void unacknowledgedIsNotADuplicate() {
        assertUnknown(UpdateResult.unacknowledged());
    }

    @Test
    void absentWriteReceiptIsNotADuplicate() {
        assertUnknown(UpdateResult.acknowledged(0, 0L, null));
    }

    private void assertUnknown(UpdateResult receipt) {
        var template = mock(MongoTemplate.class);
        when(template.upsert(any(Query.class), any(UpdateDefinition.class),
                eq(RequestIdDocument.class), eq(COLLECTION))).thenReturn(receipt);
        var keys = new MongoIdempotencyStore(template);
        assertThatThrownBy(() -> keys.tryAcquire("uncertain", NOW, TTL))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void ordinaryWriteFailureKeepsItsCause() {
        var template = mock(MongoTemplate.class);
        var failure = new IllegalArgumentException("store offline");
        when(template.upsert(any(Query.class), any(UpdateDefinition.class),
                eq(RequestIdDocument.class), eq(COLLECTION))).thenThrow(failure);
        var keys = new MongoIdempotencyStore(template);
        assertThatThrownBy(() -> keys.tryAcquire("broken", NOW, TTL)).isSameAs(failure);
    }
}
