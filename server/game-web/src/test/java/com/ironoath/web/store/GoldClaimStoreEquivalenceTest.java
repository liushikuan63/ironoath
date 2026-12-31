package com.ironoath.web.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.reward.RewardGrantor;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardPorts;
import com.ironoath.core.reward.RewardType;
import com.ironoath.web.mail.MailStore;
import com.ironoath.web.reward.RewardNames;
import com.ironoath.web.reward.StoreMailbox;
import com.ironoath.web.store.memory.InMemoryMailStore;
import com.ironoath.web.store.mongo.MongoMailStore;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.params.provider.CsvSource;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.reward.RewardContext;
import com.ironoath.web.reward.PlayerWallet;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import com.ironoath.web.store.mongo.MongoPlayerStore;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** 同一金币领取事实在内存与真实隔离Mongo库验证，不以跳过代表通过。 */
class GoldClaimStoreEquivalenceTest {
    private static TestMongo db;
    private static final long NOW = 1_760_000_000_000L;
    private static final RewardContext CTX = new RewardContext("free_gold", "signin", "signin:20261013",
            true, Set.of("signin-day:20261013", "signin-week:20261012:third"));

    @BeforeAll static void connect() {
        db = TestMongo.tryOpen();
        assertThat(db).as("需要127.0.0.1:27017的隔离Mongo测试库，缺少不能算通过").isNotNull();
    }
    @AfterAll static void close() { if (db != null) db.close(); }
    private PlayerRepository store(String kind) {
        return "mongo".equals(kind) ? new MongoPlayerStore(db.template()) : new InMemoryPlayerStore();
    }
    private String player(PlayerRepository store) {
        String id = "P-gold-" + UUID.randomUUID();
        assertThat(store.insertIfAbsent(PlayerStoreContractTest.newSave(id, "dev-" + id))).isTrue();
        return id;
    }

    @ParameterizedTest @ValueSource(strings = {"memory", "mongo"})
    void newWalletAndUnrelatedSaveKeepReceiptAndNeverRegrant(String kind) {
        var store = store(kind); String id = player(store);
        var first = new PlayerWallet(store).grantGoldOnce(id, 20, CTX, NOW);
        assertThat(first.creditedNow()).isEqualTo(20);
        var after = store.findByPlayerId(id).orElseThrow();
        after.setCityLevel(2); store.save(after);
        var retry = new PlayerWallet(store).grantGoldOnce(id, 30, CTX, NOW + 1);
        assertThat(retry.creditedNow()).isZero();
        assertThat(retry.receipt().requested()).isEqualTo(20);
        assertThat(retry.receipt().facts()).isEqualTo(CTX.claimFacts());
        assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(220);
        assertThat(store.findByPlayerId(id).orElseThrow().goldClaims()).hasSize(1);
    }

    @ParameterizedTest @ValueSource(strings = {"memory", "mongo"})
    void failureAfterCommittedSaveIsRecoveredWithoutDuplicateGold(String kind) {
        var store = store(kind); String id = player(store);
        var wallet = new PlayerWallet(failingSave(store, true));
        assertThatThrownBy(() -> wallet.grantGoldOnce(id, 20, CTX, NOW))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("模拟提交回执丢失");
        assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(220);
        var retry = new PlayerWallet(store).grantGoldOnce(id, 20, CTX, NOW + 1);
        assertThat(retry.creditedNow()).isZero();
        assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(220);
    }

    @ParameterizedTest @ValueSource(strings = {"memory", "mongo"})
    void failureBeforeSaveLeavesNeitherMoneyNorAcceptedFact(String kind) {
        var store = store(kind); String id = player(store);
        assertThatThrownBy(() -> new PlayerWallet(failingSave(store, false)).grantGoldOnce(id, 20, CTX, NOW))
                .isInstanceOf(IllegalStateException.class);
        var untouched = store.findByPlayerId(id).orElseThrow();
        assertThat(untouched.resource("GOLD").current()).isEqualTo(200);
        assertThat(untouched.goldClaims()).isEmpty();
        assertThat(new PlayerWallet(store).grantGoldOnce(id, 20, CTX, NOW + 1).creditedNow()).isEqualTo(20);
    }

    @ParameterizedTest @ValueSource(strings = {"memory", "mongo"})
    void cappedCreditHasDurableOverflowAndMailReceipt(String kind) {
        var store = store(kind); String id = player(store);
        var capped = store.findByPlayerId(id).orElseThrow();
        capped.putResource("GOLD", new PlayerResourceState(999990, 1000000, 0, 0, NOW)); store.save(capped);
        var grant = new PlayerWallet(store).grantGoldOnce(id, 20, CTX, NOW);
        assertThat(grant.creditedNow()).isEqualTo(10);
        assertThat(grant.receipt().overflow()).isEqualTo(10);
        assertThat(new PlayerWallet(store).pendingGoldClaims(id)).hasSize(1);
        new PlayerWallet(store).completeGoldOverflow(id, CTX.traceId(), "mail-fixed");
        assertThat(new PlayerWallet(store).pendingGoldClaims(id)).isEmpty();
        assertThat(new PlayerWallet(store).grantGoldOnce(id, 20, CTX, NOW + 1).receipt().overflowMailId())
                .isEqualTo("mail-fixed");
        assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(1000000);
    }

    @ParameterizedTest @ValueSource(strings = {"memory", "mongo"})
    void concurrentFirstAcceptanceHasOneWinnerAndRetryIsSafe(String kind) throws Exception {
        var store = store(kind); String id = player(store);
        var barrier = new java.util.concurrent.CyclicBarrier(2);
        var concurrent = (PlayerRepository) Proxy.newProxyInstance(PlayerRepository.class.getClassLoader(),
                new Class<?>[] {PlayerRepository.class}, (proxy, method, args) -> {
                    try {
                        Object result = method.invoke(store, args);
                        if ("findByPlayerId".equals(method.getName()))
                            barrier.await(5, java.util.concurrent.TimeUnit.SECONDS);
                        return result;
                    } catch (InvocationTargetException e) { throw e.getCause(); }
                });
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            java.util.concurrent.Callable<String> claim = () -> {
                try { new PlayerWallet(concurrent).grantGoldOnce(id, 20, CTX, NOW); return "accepted"; }
                catch (IllegalStateException e) {
                    if (!e.getMessage().contains("乐观锁")) throw e;
                    return "conflict";
                }
            };
            var a = pool.submit(claim); var b = pool.submit(claim);
            assertThat(java.util.List.of(a.get(10, java.util.concurrent.TimeUnit.SECONDS),
                    b.get(10, java.util.concurrent.TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder("accepted", "conflict");
            assertThat(new PlayerWallet(store).grantGoldOnce(id, 20, CTX, NOW + 1).creditedNow()).isZero();
            assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(220);
            assertThat(store.findByPlayerId(id).orElseThrow().goldClaims()).hasSize(1);
        } finally { pool.shutdownNow(); }
    }

    @org.junit.jupiter.api.Test
    void oldMongoDocumentWithoutNewFieldKeepsBalanceAndCanAcceptFirstClaim() {
        var store = store("mongo"); String id = player(store);
        db.template().updateFirst(org.springframework.data.mongodb.core.query.Query.query(
                org.springframework.data.mongodb.core.query.Criteria.where("_id").is(id)),
                new org.springframework.data.mongodb.core.query.Update().unset("goldClaims"), "player");
        assertThat(store.findByPlayerId(id).orElseThrow().goldClaims()).isEmpty();
        assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(200);
        new PlayerWallet(store).grantGoldOnce(id, 20, CTX, NOW);
        assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(220);
        assertThat(store.findByPlayerId(id).orElseThrow().goldClaims()).hasSize(1);
    }

    @ParameterizedTest(name = "{0} {1} {2}")
    @CsvSource({
            "memory, season, retained", "mongo, season, retained",
            "memory, season, expired", "mongo, season, expired",
            "memory, season, redeemed", "mongo, season, redeemed",
            "memory, season, unsent", "mongo, season, unsent",
            "memory, free_gold, expired", "mongo, free_gold, expired",
            "memory, paid_gold, expired", "mongo, paid_gold, expired"
    })
    void recoveryKeepsFirstOverflowDeadline(String kind, String source, String scenario) {
        var players = store(kind);
        String id = player(players);
        var capped = players.findByPlayerId(id).orElseThrow();
        capped.putResource("GOLD", new PlayerResourceState(999990, 1000000, 0, 0, NOW));
        players.save(capped);
        MailStore mail = "mongo".equals(kind) ? new MongoMailStore(db.template()) : new InMemoryMailStore();
        var clock = new AtomicLong(NOW);
        var config = mock(ConfigRegistry.class);
        when(config.longParam("MAIL_RETENTION_DAYS")).thenReturn(30L);
        var gold = new RewardItem(RewardType.RESOURCE, "GOLD", 40);
        var names = mock(RewardNames.class);
        when(names.nameOf(gold)).thenReturn("金币");
        var mailbox = new StoreMailbox(mail, names, new TimeService(clock::get), config);
        var ctx = RewardContext.toMail(source, "season_01", source + ":season_01:" + id);
        var grant = new PlayerWallet(players).grantGoldOnce(id, 50, ctx, NOW);
        assertThat(grant.creditedNow()).isEqualTo(10);
        assertThat(grant.receipt().pendingOverflow()).isTrue();
        long lifetime = 30L * 86_400_000L;
        // 直接停在发信前或已投递但钱包尚未回写的位置，再以新对象走生产恢复链。
        MailStore.MailRecord first = null;
        if (!"unsent".equals(scenario)) {
            String mailId = mailbox.sendOverflow(id, List.of(gold), ctx);
            assertThat(mail.markRead(id, mailId, NOW + 1)).isTrue();
            if ("redeemed".equals(scenario)) {
                assertThat(mail.claim(id, mailId, NOW + 2)).isTrue();
            }
            first = mail.findById(id, mailId).orElseThrow();
            assertThat(first.expireAt()).isEqualTo(NOW + lifetime);
        }
        clock.addAndGet(lifetime);
        if (!"retained".equals(scenario)) mail.purgeExpired(clock.get());
        assertThat(mail.listOf(id, clock.get())).isEmpty();
        var wallet = new PlayerWallet(players);
        var restarted = new RewardGrantor(wallet, mock(RewardPorts.Bag.class),
                new StoreMailbox(mail, names, new TimeService(clock::get), config),
                mock(RewardPorts.Compensation.class), mock(RewardPorts.Extras.class), clock::get);
        restarted.recoverGoldClaims(id);
        restarted.recoverGoldClaims(id);
        assertThat(wallet.pendingGoldClaims(id)).isEmpty();
        var saved = players.findByPlayerId(id).orElseThrow();
        assertThat(saved.resource("GOLD").current()).isEqualTo(1000000);
        assertThat(saved.goldClaims()).hasSize(1);
        String receiptId = saved.goldClaims().get(ctx.traceId()).overflowMailId();
        var actual = mail.findById(id, receiptId).orElseThrow();
        if (first == null) {
            assertThat(actual.createdAt()).isEqualTo(clock.get());
            assertThat(actual.expireAt()).isEqualTo(clock.get() + lifetime);
            assertThat(actual.claimable(clock.get())).isTrue();
            assertThat(mail.listOf(id, clock.get())).containsExactly(actual);
        } else {
            assertThat(receiptId).isEqualTo(first.mailId());
            assertThat(actual.expireAt()).as("%s %s %s", kind, source, scenario).isEqualTo(first.expireAt());
            assertThat(actual).isEqualTo(first);
            assertThat(mail.listOf(id, clock.get())).isEmpty();
            assertThat(mail.countRecent(id, 0, clock.get())).isZero();
            assertThat(mail.recent(id, 0, clock.get(), 20)).isEmpty();
            assertThat(mail.claim(id, receiptId, clock.get())).isFalse();
            assertThat(mail.markRead(id, receiptId, clock.get())).isFalse();
        }
    }

    private static PlayerRepository failingSave(PlayerRepository store, boolean afterCommit) {
        AtomicBoolean armed = new AtomicBoolean(true);
        return (PlayerRepository) Proxy.newProxyInstance(PlayerRepository.class.getClassLoader(),
                new Class<?>[] {PlayerRepository.class}, (proxy, method, args) -> {
                    boolean fail = "save".equals(method.getName()) && armed.getAndSet(false);
                    if (fail && !afterCommit) throw new IllegalStateException("模拟提交前故障");
                    try {
                        Object result = method.invoke(store, args);
                        if (fail) throw new IllegalStateException("模拟提交回执丢失");
                        return result;
                    } catch (InvocationTargetException e) { throw e.getCause(); }
                });
    }

    private static java.util.List<com.ironoath.core.reward.RewardPorts.Wallet.GoldRequest> signBatch() {
        return java.util.List.of(
                new com.ironoath.core.reward.RewardPorts.Wallet.GoldRequest(20, CTX),
                new com.ironoath.core.reward.RewardPorts.Wallet.GoldRequest(60,
                        RewardContext.toMail("free_gold", "week_full", "signin-week:20261012:full")),
                new com.ironoath.core.reward.RewardPorts.Wallet.GoldRequest(40,
                        RewardContext.toMail("free_gold", "week_seventh", "signin-week:20261012:seventh")));
    }

    @ParameterizedTest @ValueSource(strings = {"memory", "mongo"})
    void batchAcknowledgementLossStillPersistsEveryComponentTogether(String kind) {
        var store = store(kind); String id = player(store);
        assertThatThrownBy(() -> new PlayerWallet(failingSave(store, true)).grantGoldBatchOnce(id, signBatch(), NOW))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("模拟提交回执丢失");
        var accepted = store.findByPlayerId(id).orElseThrow();
        assertThat(accepted.resource("GOLD").current()).isEqualTo(320);
        assertThat(accepted.goldClaims()).hasSize(3);
        assertThat(accepted.goldClaims().values()).extracting(r -> r.requested())
                .containsExactlyInAnyOrder(20L, 60L, 40L);
        var retry = new PlayerWallet(store).grantGoldBatchOnce(id, signBatch(), NOW + 1);
        assertThat(retry).allSatisfy(r -> assertThat(r.creditedNow()).isZero());
        assertThat(store.findByPlayerId(id).orElseThrow().resource("GOLD").current()).isEqualTo(320);
    }

    @ParameterizedTest @ValueSource(strings = {"memory", "mongo"})
    void batchFailureBeforeCommitLeavesEveryComponentAvailable(String kind) {
        var store = store(kind); String id = player(store);
        assertThatThrownBy(() -> new PlayerWallet(failingSave(store, false)).grantGoldBatchOnce(id, signBatch(), NOW))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("模拟提交前故障");
        var untouched = store.findByPlayerId(id).orElseThrow();
        assertThat(untouched.resource("GOLD").current()).isEqualTo(200);
        assertThat(untouched.goldClaims()).isEmpty();
        var accepted = new PlayerWallet(store).grantGoldBatchOnce(id, signBatch(), NOW + 1);
        assertThat(accepted).extracting(r -> r.creditedNow()).containsExactly(20L, 60L, 40L);
        assertThat(store.findByPlayerId(id).orElseThrow().goldClaims()).hasSize(3);
    }
}
