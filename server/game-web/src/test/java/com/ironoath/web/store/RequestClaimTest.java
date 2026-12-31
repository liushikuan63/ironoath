package com.ironoath.web.store;

import static com.ironoath.web.store.mongo.RequestIdDocument.COLLECTION;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.Date;

import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.idempotency.IdempotencyStore.Claim;
import com.ironoath.web.store.memory.InMemoryIdempotencyStore;
import com.ironoath.web.store.mongo.MongoIdempotencyStore;
import org.bson.Document;
import org.bson.types.ObjectId;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

class RequestClaimTest {
    private static final long TTL = 86_400_000L;
    // 只推进传入的业务时钟，避免 Mongo TTL 线程提前清理边界样本。
    private static final long NOW = System.currentTimeMillis() + TTL;
    private static TestMongo db;

    @BeforeAll
    static void open() {
        db = TestMongo.tryOpen();
    }

    @AfterAll
    static void close() {
        if (db != null) db.close();
    }

    private static IdempotencyStore store(String backend) {
        if (backend.equals("memory")) return new InMemoryIdempotencyStore();
        Assumptions.assumeTrue(db != null, "占用凭据需要隔离 MongoDB");
        return new MongoIdempotencyStore(db.template());
    }

    private static Claim claim(IdempotencyStore store, String id, long now) {
        Claim granted = store.tryClaim(id, now, TTL).orElseThrow();
        assertThat(granted.requestId()).isEqualTo(id);
        assertThat(granted.ownerId()).isNotBlank();
        return granted;
    }

    @ParameterizedTest
    @CsvSource({"memory,claim-renew", "memory,ABCDEF0123456789ABCDEF01",
                "mongo,claim-renew", "mongo,ABCDEF0123456789ABCDEF01"})
    void lateReleaseCannotRemoveRenewedOrReacquiredClaim(String backend, String id) {
        var keys = store(backend);
        Claim first = claim(keys, id, NOW);
        long expiry = NOW + TTL;
        assertThat(keys.tryClaim(id, expiry - 1, TTL)).isEmpty();
        Claim second = claim(keys, id, expiry);
        assertThat(second.ownerId()).isNotEqualTo(first.ownerId());
        keys.releaseClaim(first);
        assertThat(keys.tryAcquire(id, expiry, TTL)).isFalse();

        // 同一毫秒释放后又重占，时间戳相同也要区分两次占用。
        keys.releaseClaim(second);
        Claim third = claim(keys, id, expiry);
        assertThat(third.ownerId()).isNotEqualTo(second.ownerId());
        keys.releaseClaim(second);
        assertThat(keys.tryClaim(id, expiry, TTL)).isEmpty();
        keys.releaseClaim(third);
        assertThat(keys.tryAcquire(id, expiry, TTL)).isTrue();
        keys.release(id);
    }

    @ParameterizedTest
    @CsvSource({"memory,claim-mixed", "memory,abcdef0123456789abcdef02",
                "mongo,claim-mixed", "mongo,abcdef0123456789abcdef02"})
    void legacyAndOwnedReleasesRespectEachOthersRenewals(String backend, String id) {
        var keys = store(backend);
        assertThat(keys.tryAcquire(id, NOW, TTL)).isTrue();
        assertThat(keys.tryClaim(id, NOW + TTL - 1, TTL)).isEmpty();
        Claim current = claim(keys, id, NOW + TTL);
        keys.release(id);
        assertThat(keys.tryClaim(id, NOW + TTL, TTL)).isEmpty();

        long expiry = NOW + 2 * TTL;
        assertThat(keys.tryAcquire(id, expiry, TTL)).isTrue();
        keys.releaseClaim(current);
        assertThat(keys.tryAcquire(id, expiry, TTL)).isFalse();
        keys.release(id);
        Claim next = claim(keys, id, expiry);
        keys.releaseClaim(next);
    }

    @ParameterizedTest
    @ValueSource(strings = {"claim-old-document", "ABCDEF0123456789ABCDEF03"})
    void oldMongoDocumentKeepsItsPhysicalKeyAcrossBothApis(String id) {
        var keys = store("mongo");
        var entries = db.template().getCollection(COLLECTION);
        var key = new Document("_id", ObjectId.isValid(id) ? new ObjectId(id) : id);
        var old = new Document(key).append("createdAt", new Date(NOW - TTL))
                .append("expireAt", new Date(NOW));
        entries.insertOne(old);
        assertThat(keys.tryClaim(id, NOW - 1, TTL)).isEmpty();
        assertThat(entries.find(key).first()).isEqualTo(old);

        Claim current = claim(keys, id, NOW);
        assertThat(entries.find(key).first()).containsEntry("ownerId", current.ownerId())
                .containsEntry("createdAt", new Date(NOW)).containsEntry("expireAt", new Date(NOW + TTL));
        assertThat(keys.tryAcquire(id, NOW + TTL, TTL)).isTrue();
        assertThat(entries.find(key).first()).doesNotContainKey("ownerId")
                .containsEntry("expireAt", new Date(NOW + 2 * TTL));
        if (ObjectId.isValid(id)) {
            assertThat(entries.countDocuments(new Document("_id", id))).isZero();
        }
        keys.release(id);
        assertThat(entries.countDocuments(key)).isZero();
    }
}
