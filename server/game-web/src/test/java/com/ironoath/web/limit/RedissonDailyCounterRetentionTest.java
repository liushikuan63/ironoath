package com.ironoath.web.limit;

import com.ironoath.core.limit.DailyCounter;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.redisson.Redisson;
import org.redisson.api.RAtomicLong;
import org.redisson.api.RedissonClient;
import org.redisson.config.Config;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static com.ironoath.core.limit.DailyCounter.Retention.EIGHT_DAYS;
import static com.ironoath.core.limit.DailyCounter.Retention.PERSISTENT;
import static org.assertj.core.api.Assertions.assertThat;

/** Real Redis, two client identities; delete only this test's exact UUID-owned keys. */
@Timeout(30)
class RedissonDailyCounterRetentionTest {
    private static RedissonClient client;
    private static RedissonClient peer;
    private final String scope = "owned-counter-retention-" + UUID.randomUUID();
    private final List<String> owned = new ArrayList<>();
    private final String owner = "fixture-owner";

    private static RedissonClient connect() {
        Config config = new Config();
        config.useSingleServer()
                .setAddress(System.getProperty("ironoath.test.redis.address", "redis://127.0.0.1:6379"))
                .setConnectionPoolSize(4)
                .setConnectionMinimumIdleSize(1)
                .setConnectTimeout(1_000)
                .setTimeout(1_000)
                .setRetryAttempts(1);
        return Redisson.create(config);
    }

    @BeforeAll
    static void open() {
        client = connect();
        peer = connect();
    }

    @AfterAll
    static void close() {
        if (peer != null) peer.shutdown();
        if (client != null) client.shutdown();
    }

    @AfterEach
    void cleanExactOwnedKeys() {
        for (String key : owned) {
            assertThat(key).startsWith("ironoath:daily:" + scope + ":");
            client.getAtomicLong(key).delete();
        }
    }

    private RAtomicLong raw(String period) {
        String key = "ironoath:daily:" + scope + ":" + owner + ":" + period;
        if (!owned.contains(key)) owned.add(key);
        return client.getAtomicLong(key);
    }

    private RedissonDailyCounter counter() {
        return new RedissonDailyCounter(client);
    }

    @Test
    void persistentPeriodsIncludeOpaqueSeasonIdsThatLookLikeDatesOrWeeks() {
        var counter = counter();
        for (String period : List.of("EVER", "lifetime", "season-arbitrary", "20261206", "2026-W49")) {
            RAtomicLong raw = raw(period);
            assertThat(counter.tryConsume(scope, owner, period, 1, PERSISTENT)).isTrue();
            assertThat(raw.get()).isEqualTo(1);
            assertThat(raw.remainTimeToLive()).as(period).isEqualTo(-1);
            assertThat(counter.tryConsume(scope, owner, period, 1, PERSISTENT)).isFalse();
            assertThat(counter.used(scope, owner, period, PERSISTENT)).isEqualTo(1);
        }
    }

    @Test
    void queryMigratesStillLiveLegacyPersistentKeyWithoutChangingItsCount() {
        RAtomicLong raw = raw("legacy-query");
        raw.set(3);
        raw.expire(Duration.ofDays(2));

        assertThat(counter().used(scope, owner, "legacy-query", PERSISTENT)).isEqualTo(3);

        assertThat(raw.get()).isEqualTo(3);
        assertThat(raw.remainTimeToLive()).isEqualTo(-1);
    }

    @Test
    void rejectedConsumeAlsoMigratesLegacyPersistentKey() {
        RAtomicLong raw = raw("legacy-rejected-consume");
        raw.set(1);
        raw.expire(Duration.ofDays(2));

        assertThat(counter().tryConsume(scope, owner, "legacy-rejected-consume", 1, PERSISTENT)).isFalse();

        assertThat(raw.get()).isEqualTo(1);
        assertThat(raw.remainTimeToLive()).isEqualTo(-1);
    }

    @Test
    void acceptedConsumeMigratesLegacyPersistentKey() {
        RAtomicLong raw = raw("legacy-accepted-consume");
        raw.set(1);
        raw.expire(Duration.ofDays(2));

        assertThat(counter().tryConsume(scope, owner, "legacy-accepted-consume", 2, PERSISTENT)).isTrue();

        assertThat(raw.get()).isEqualTo(2);
        assertThat(raw.remainTimeToLive()).isEqualTo(-1);
    }

    @Test
    void refundMigratesLegacyPersistentKeyAndNeverGoesNegative() {
        var counter = counter();
        RAtomicLong raw = raw("legacy-refund");
        raw.set(1);
        raw.expire(Duration.ofDays(2));

        counter.refund(scope, owner, "legacy-refund", PERSISTENT);
        counter.refund(scope, owner, "legacy-refund", PERSISTENT);

        assertThat(raw.get()).isZero();
        assertThat(raw.remainTimeToLive()).isEqualTo(-1);
    }

    @Test
    void legacyDayAndWeekMethodsKeepEightDaysWithoutRenewingExistingTtl() {
        var counter = counter();
        for (String period : List.of("20261206", "2026-W49")) {
            RAtomicLong raw = raw(period);
            assertThat(counter.tryConsume(scope, owner, period, 2)).isTrue();
            assertThat(raw.remainTimeToLive()).isBetween(Duration.ofDays(8).minusMinutes(1).toMillis(), Duration.ofDays(8).toMillis());
            raw.expire(Duration.ofDays(4));
            long before = raw.remainTimeToLive();

            assertThat(counter.used(scope, owner, period)).isEqualTo(1);
            assertThat(counter.tryConsume(scope, owner, period, 2)).isTrue();
            counter.refund(scope, owner, period);

            assertThat(raw.get()).isEqualTo(1);
            assertThat(raw.remainTimeToLive()).isPositive().isLessThanOrEqualTo(before);
        }
    }

    @Test
    void missingQueriesAndRefundsDoNotCreateRedisKeys() {
        var counter = counter();
        for (DailyCounter.Retention retention : DailyCounter.Retention.values()) {
            String period = "absent-" + retention;
            RAtomicLong raw = raw(period);

            assertThat(counter.used(scope, owner, period, retention)).isZero();
            counter.refund(scope, owner, period, retention);

            assertThat(raw.isExists()).isFalse();
        }
    }

    @Test
    void shortPeriodReadRepairsLegacyKeyWithoutTtl() {
        RAtomicLong raw = raw("legacy-short-no-ttl");
        raw.set(2);

        assertThat(counter().used(scope, owner, "legacy-short-no-ttl", EIGHT_DAYS)).isEqualTo(2);

        assertThat(raw.remainTimeToLive()).isBetween(Duration.ofDays(8).minusMinutes(1).toMillis(), Duration.ofDays(8).toMillis());
    }

    @Test
    void longLimitsRemainExactAboveDoublePrecisionAndAtLongMax() {
        var counter = counter();
        long aboveDoublePrecision = 9_007_199_254_740_993L;
        RAtomicLong above = raw("above-double");
        above.set(aboveDoublePrecision - 1);
        assertThat(counter.tryConsume(scope, owner, "above-double", aboveDoublePrecision, PERSISTENT)).isTrue();
        assertThat(counter.tryConsume(scope, owner, "above-double", aboveDoublePrecision, PERSISTENT)).isFalse();
        assertThat(counter.used(scope, owner, "above-double", PERSISTENT)).isEqualTo(aboveDoublePrecision);
        counter.refund(scope, owner, "above-double", PERSISTENT);
        assertThat(above.get()).isEqualTo(aboveDoublePrecision - 1);

        RAtomicLong maximum = raw("long-maximum");
        maximum.set(Long.MAX_VALUE - 1);
        assertThat(counter.tryConsume(scope, owner, "long-maximum", Long.MAX_VALUE, PERSISTENT)).isTrue();
        assertThat(counter.tryConsume(scope, owner, "long-maximum", Long.MAX_VALUE, PERSISTENT)).isFalse();
        assertThat(counter.used(scope, owner, "long-maximum", PERSISTENT)).isEqualTo(Long.MAX_VALUE);
        counter.refund(scope, owner, "long-maximum", PERSISTENT);
        assertThat(maximum.get()).isEqualTo(Long.MAX_VALUE - 1);
    }

    @Test
    void twoClientsEnforceSharedLimitAndRefundWithoutCreatingNegativeCounts() throws Exception {
        var firstCounter = counter();
        var secondCounter = new RedissonDailyCounter(peer);
        RAtomicLong raw = raw("concurrent");
        var start = new CountDownLatch(1);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(() -> consumeMany(firstCounter, start));
            var second = pool.submit(() -> consumeMany(secondCounter, start));
            start.countDown();
            assertThat(first.get(10, TimeUnit.SECONDS) + second.get(10, TimeUnit.SECONDS)).isEqualTo(17);
            assertThat(raw.get()).isEqualTo(17);
            assertThat(raw.remainTimeToLive()).isEqualTo(-1);

            var firstRefund = pool.submit(() -> refundMany(firstCounter));
            var secondRefund = pool.submit(() -> refundMany(secondCounter));
            firstRefund.get(10, TimeUnit.SECONDS);
            secondRefund.get(10, TimeUnit.SECONDS);
            assertThat(raw.get()).isZero();
            assertThat(raw.remainTimeToLive()).isEqualTo(-1);
        } finally {
            pool.shutdownNow();
            assertThat(pool.awaitTermination(5, TimeUnit.SECONDS)).isTrue();
        }
    }

    private int consumeMany(DailyCounter counter, CountDownLatch start) throws InterruptedException {
        start.await();
        int accepted = 0;
        for (int attempt = 0; attempt < 60; attempt++) {
            if (counter.tryConsume(scope, owner, "concurrent", 17, PERSISTENT)) accepted++;
        }
        return accepted;
    }

    private boolean refundMany(DailyCounter counter) {
        for (int attempt = 0; attempt < 60; attempt++) {
            counter.refund(scope, owner, "concurrent", PERSISTENT);
        }
        return true;
    }

    @Test
    void previousInMemoryImplementationsAcceptExplicitRetentionThroughDefaultOverloads() {
        DailyCounter counter = new InMemoryDailyCounter();
        assertThat(counter.tryConsume(scope, owner, "opaque-season", 1, PERSISTENT)).isTrue();
        assertThat(counter.tryConsume(scope, owner, "opaque-season", 1, PERSISTENT)).isFalse();
        assertThat(counter.used(scope, owner, "opaque-season", PERSISTENT)).isEqualTo(1);
        counter.refund(scope, owner, "opaque-season", PERSISTENT);
        assertThat(counter.used(scope, owner, "opaque-season", PERSISTENT)).isZero();
    }
}
