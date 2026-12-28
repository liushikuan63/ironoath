package com.ironoath.web.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.spy;

import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.army.ArmyVersionConflictException;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.dto.generated.ArmyTreatSpeedUpReq;
import com.ironoath.web.dto.generated.ArmyUnitReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.nation.NationTechBonuses;
import com.ironoath.web.quest.QuestEvents;
import com.ironoath.web.reward.PlayerBag;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.HeroAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.social.HelpRequestRegistrar;
import com.ironoath.web.social.RallySettlementRecovery;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import com.ironoath.web.store.memory.InMemoryIdempotencyStore;
import com.ironoath.web.store.memory.InMemoryInventoryStore;
import com.ironoath.web.store.mongo.MongoArmyStore;
import com.ironoath.web.store.mongo.MongoIdempotencyStore;
import com.ironoath.web.store.mongo.MongoInventoryStore;
import com.ironoath.web.tech.TechEffects;

/** 真实扣令与返兵交错：确定未写入才返令，提交结果未知不能白送加速。 */
@SpringBootTest
@ActiveProfiles("test")
class ArmySpeedUpConflictEquivalenceTest {
    enum Backend { MEMORY, MONGO }
    enum RefundTiming { AFTER_STATE_READ, AFTER_DEBIT }
    private static final String UNIT = "unit_infantry_t1";
    private static final String ITEM = "item_speedup_train_1h";
    private static TestMongo db;

    @Autowired private ConfigRegistry configs;
    @Autowired private CityAppService city;
    @Autowired private HeroAppService heroes;
    @Autowired private PlayerInitService playerInit;
    @Autowired private TimeService time;
    @Autowired private HelpRequestRegistrar helpRequests;
    @Autowired private QuestEvents questEvents;
    @Autowired private PlayerRepository players;
    @Autowired private TechEffects techEffects;
    @Autowired private NationTechBonuses nationTechBonuses;

    @BeforeAll static void connect() {
        db = TestMongo.tryOpen();
        assertThat(db).as("真实 Mongo 必须可用，不能跳过消费冲突等价验证").isNotNull();
    }
    @AfterAll static void close() { if (db != null) { db.close(); } }

    private record Fixture(String playerId, ArmyRepository armies, PlayerBag bag,
                           long finishAt, Backend backend) { }

    private Fixture fixture(Backend backend) {
        String playerId = playerInit.init(new PlayerInitReq("req-" + UUID.randomUUID(),
                "dev-" + UUID.randomUUID(), "军队冲突测试", 1_700_000_000_000L, "")).playerId();
        ArmyRepository armies = backend == Backend.MEMORY
                ? new InMemoryArmyStore() : new MongoArmyStore(db.template());
        InventoryRepository inventories = backend == Backend.MEMORY
                ? new InMemoryInventoryStore() : new MongoInventoryStore(db.template(), configs);
        PlayerBag bag = new PlayerBag(inventories, configs);
        assertThat(bag.add(playerId, ITEM, 2L)).isEqualTo(2L);
        ArmyState army = new ArmyState();
        army.add(UNIT, 700L);
        long finishAt = army.train(UNIT, 100L, 60L, 0L, 1, 2_000L, 1_000L, time.serverNow());
        assertThat(armies.insertIfAbsent(playerId, army)).isTrue();
        return new Fixture(playerId, armies, bag, finishAt, backend);
    }

    private ArmyAppService service(ArmyRepository armies, PlayerBag bag) {
        return service(armies, bag, Backend.MEMORY);
    }

    private ArmyAppService service(ArmyRepository armies, PlayerBag bag, Backend backend) {
        var keys = backend == Backend.MONGO ? new MongoIdempotencyStore(db.template())
                : new InMemoryIdempotencyStore();
        return new ArmyAppService(configs, armies, city, heroes, bag,
                keys, time, helpRequests, questEvents,
                players, techEffects, nationTechBonuses);
    }

    private ArmyUnitReq request() {
        return new ArmyUnitReq("req-" + UUID.randomUUID(), UNIT, null, ITEM);
    }

    private ArmyState rereadArmy(Fixture f) {
        ArmyRepository reader = f.backend() == Backend.MONGO
                ? new MongoArmyStore(db.template()) : f.armies();
        return reader.findByPlayerId(f.playerId()).orElseThrow();
    }

    private long rereadItemCount(Fixture f) {
        return f.backend() == Backend.MONGO
                ? new PlayerBag(new MongoInventoryStore(db.template(), configs), configs)
                        .countOf(f.playerId(), ITEM)
                : f.bag().countOf(f.playerId(), ITEM);
    }

    static Stream<Arguments> refundCases() {
        return Stream.of(Backend.values()).flatMap(backend ->
                Stream.of(RefundTiming.values()).map(timing -> Arguments.of(backend, timing)));
    }

    @ParameterizedTest @MethodSource("refundCases")
    void definiteConflictRefundsItemWithoutErasingRefundOrAdvancingTraining(
            Backend backend, RefundTiming timing) {
        Fixture f = fixture(backend);
        String receipt = "rally-return:" + UUID.randomUUID();
        AtomicBoolean refunded = new AtomicBoolean();
        ArmyRepository hookedArmy = new DelegatingArmy(f.armies()) {
            @Override public long versionOf(String playerId) {
                if (timing == RefundTiming.AFTER_STATE_READ && refunded.compareAndSet(false, true)) {
                    RallySettlementRecovery.refundOnce(f.armies(), playerId, receipt, Map.of(UNIT, 300L));
                }
                return super.versionOf(playerId);
            }
        };
        PlayerBag hookedBag = spy(f.bag());
        doAnswer(call -> {
            long removed = (long) call.callRealMethod();
            assertThat(removed).isEqualTo(1L);
            assertThat(f.bag().countOf(f.playerId(), ITEM)).as("真实扣令已经落库").isEqualTo(1L);
            if (timing == RefundTiming.AFTER_DEBIT && refunded.compareAndSet(false, true)) {
                RallySettlementRecovery.refundOnce(f.armies(), f.playerId(), receipt, Map.of(UNIT, 300L));
            }
            return removed;
        }).when(hookedBag).remove(f.playerId(), ITEM, 1L);

        assertThatThrownBy(() -> service(hookedArmy, hookedBag).speedUp(f.playerId(), request()))
                .isInstanceOf(ArmyVersionConflictException.class)
                .hasMessageContaining(timing == RefundTiming.AFTER_STATE_READ ? "快照版本" : "乐观锁");
        assertThat(refunded).isTrue();
        assertThat(rereadItemCount(f)).as("确定未写入必须归还训练令").isEqualTo(2L);
        ArmyState stored = rereadArmy(f);
        assertThat(stored.countOf(UNIT)).isEqualTo(1_000L);
        assertThat(stored.hasRallyRefund(receipt)).isTrue();
        assertThat(stored.queue().get(UNIT).finishAt()).isEqualTo(f.finishAt());
        assertThat(f.armies().versionOf(f.playerId())).isEqualTo(1L);
    }

    static Stream<Arguments> unknownSaveCases() {
        return Stream.of(Backend.values()).flatMap(backend ->
                Stream.of(false, true).map(committed -> Arguments.of(backend, committed)));
    }

    @ParameterizedTest @MethodSource("unknownSaveCases")
    void ordinarySaveFailureNeverAutomaticallyRefundsItem(Backend backend, boolean committed) {
        Fixture f = fixture(backend);
        AtomicBoolean saveReached = new AtomicBoolean();
        ArmyRepository failingArmy = new DelegatingArmy(f.armies()) {
            @Override public long save(String playerId, ArmyState army, long expectedVersion) {
                saveReached.set(true);
                assertThat(f.bag().countOf(playerId, ITEM)).isEqualTo(1L);
                if (committed) { super.save(playerId, army, expectedVersion); }
                // 两种实际结果返回同类异常；生产不能根据它推断是否已写入。
                throw new IllegalStateException("army save acknowledgement unavailable");
            }
        };

        assertThatThrownBy(() -> service(failingArmy, f.bag()).speedUp(f.playerId(), request()))
                .isExactlyInstanceOf(IllegalStateException.class)
                .hasMessageContaining("acknowledgement unavailable");
        assertThat(saveReached).isTrue();
        assertThat(rereadItemCount(f)).as("未知结果不能一概返令").isEqualTo(1L);
        long reductionMs = committed ? configs.get(ItemCfg.class, ITEM).effectValue() * 1_000L : 0L;
        ArmyState stored = rereadArmy(f);
        assertThat(stored.queue().get(UNIT).finishAt()).isEqualTo(f.finishAt() - reductionMs);
        assertThat(stored.countOf(UNIT)).isEqualTo(700L);
        assertThat(stored.snapshot().rallyRefunds()).isEmpty();
        assertThat(f.armies().versionOf(f.playerId())).isEqualTo(committed ? 1L : 0L);
    }

    @ParameterizedTest @EnumSource(Backend.class)
    void missingArmyIsNotClassifiedAsVersionConflict(Backend backend) {
        ArmyRepository armies = backend == Backend.MEMORY
                ? new InMemoryArmyStore() : new MongoArmyStore(db.template());
        assertThatThrownBy(() -> armies.save("missing-" + UUID.randomUUID(), new ArmyState(), 0L))
                .isExactlyInstanceOf(IllegalStateException.class).hasMessageContaining("不存在");
    }

    private long startTreatment(Fixture f) {
        ArmyState army = rereadArmy(f);
        army.admitWounded(Map.of(UNIT, 100L), 120L);
        long finish = army.startTreatment(7_200L, Map.of(), time.serverNow());
        f.armies().save(f.playerId(), army, f.armies().versionOf(f.playerId()));
        return finish;
    }

    @ParameterizedTest @EnumSource(Backend.class)
    void treatmentConflictRefundsItemAndKeepsNewAdmissions(Backend backend) {
        Fixture f = fixture(backend);
        long finish = startTreatment(f);
        ArmyRepository concurrent = new DelegatingArmy(f.armies()) {
            @Override public long save(String playerId, ArmyState army, long version) {
                assertThat(rereadItemCount(f)).isEqualTo(1L);
                ArmyState other = rereadArmy(f);
                other.admitWounded(Map.of(UNIT, 20L), 120L);
                super.save(playerId, other, version);
                return super.save(playerId, army, version);
            }
        };
        var req = new ArmyTreatSpeedUpReq("req-" + UUID.randomUUID(), ITEM);
        assertThatThrownBy(() -> service(concurrent, f.bag()).treatSpeedUp(f.playerId(), req))
                .isInstanceOf(ArmyVersionConflictException.class);
        assertThat(rereadItemCount(f)).isEqualTo(2L);
        ArmyState stored = rereadArmy(f);
        assertThat(stored.treatFinishAt()).isEqualTo(finish);
        assertThat(stored.collectTreated(finish)).isEqualTo(Map.of(UNIT, 100L));
        assertThat(stored.wounded()).isEqualTo(Map.of(UNIT, 20L));
    }

    @ParameterizedTest @MethodSource("unknownSaveCases")
    void unknownTreatmentSaveDoesNotDuplicateItem(Backend backend, boolean committed) {
        Fixture f = fixture(backend);
        long finish = startTreatment(f);
        ArmyRepository failing = new DelegatingArmy(f.armies()) {
            @Override public long save(String playerId, ArmyState army, long version) {
                if (committed) {
                    super.save(playerId, army, version);
                }
                throw new IllegalStateException("treatment acknowledgement unavailable");
            }
        };
        var req = new ArmyTreatSpeedUpReq("req-" + UUID.randomUUID(), ITEM);
        assertThatThrownBy(() -> service(failing, f.bag()).treatSpeedUp(f.playerId(), req))
                .isExactlyInstanceOf(IllegalStateException.class).hasMessageContaining("acknowledgement");
        assertThat(rereadItemCount(f)).isEqualTo(1L);
        long reduction = committed ? configs.get(ItemCfg.class, ITEM).effectValue() * 1000L : 0L;
        assertThat(rereadArmy(f).treatFinishAt()).isEqualTo(finish - reduction);
    }

    private enum RefundResult { FULL, NO_SPACE, ACK_LOST }

    static Stream<Arguments> refundRetries() {
        return Stream.of(Backend.values()).flatMap(backend -> Stream.of(RefundResult.values())
                .map(result -> Arguments.of(backend, result)));
    }

    @ParameterizedTest @MethodSource("refundRetries")
    void treatmentRetryRequiresConfirmedRefund(Backend backend, RefundResult refund) {
        Fixture f = fixture(backend);
        long finish = startTreatment(f);
        AtomicBoolean conflict = new AtomicBoolean(true);
        ArmyRepository armies = new DelegatingArmy(f.armies()) {
            @Override public long save(String playerId, ArmyState state, long expectedVersion) {
                if (conflict.getAndSet(false)) {
                    throw new ArmyVersionConflictException("confirmed conflict");
                }
                return super.save(playerId, state, expectedVersion);
            }
        };
        PlayerBag bag = spy(f.bag());
        doAnswer(call -> {
            if (refund == RefundResult.NO_SPACE) {
                return 0L;
            }
            Object count = call.callRealMethod();
            if (refund == RefundResult.ACK_LOST) {
                throw new IllegalStateException("lost refund acknowledgement");
            }
            return count;
        }).when(bag).add(f.playerId(), ITEM, 1L);
        ArmyAppService service = service(armies, bag, backend);
        var request = new ArmyTreatSpeedUpReq("req-" + UUID.randomUUID(), ITEM);
        Runnable retry = () -> service.treatSpeedUp(f.playerId(), request);
        assertThatThrownBy(retry::run).isInstanceOf(IllegalStateException.class)
                .hasMessage(refund == RefundResult.ACK_LOST ? "lost refund acknowledgement" : "confirmed conflict");
        assertThat(conflict).isFalse();
        long remaining = refund == RefundResult.NO_SPACE ? 1L : 2L;
        assertThat(rereadItemCount(f)).isEqualTo(remaining);
        assertThat(rereadArmy(f).treatFinishAt()).isEqualTo(finish);
        if (refund == RefundResult.FULL) {
            retry.run();
            remaining--;
            finish -= configs.get(ItemCfg.class, ITEM).effectValue() * 1_000L;
        }
        assertDuplicate(retry);
        assertThat(rereadItemCount(f)).isEqualTo(remaining);
        assertThat(rereadArmy(f).treatFinishAt()).isEqualTo(finish);
    }

    @ParameterizedTest @EnumSource(Backend.class)
    void trainingRetryAllowedAfterInsufficientStock(Backend backend) {
        Fixture f = fixture(backend);
        assertThat(f.bag().remove(f.playerId(), ITEM, 2L)).isEqualTo(2L);
        var service = service(f.armies(), f.bag(), backend);
        var request = request();
        Runnable retry = () -> service.speedUp(f.playerId(), request);
        assertThatThrownBy(retry::run).isInstanceOfSatisfying(BizException.class,
                error -> assertThat(error.errorCode()).isEqualTo(ErrorCode.ITEM_NOT_ENOUGH));
        assertThat(f.bag().add(f.playerId(), ITEM, 2L)).isEqualTo(2L);
        retry.run();
        assertDuplicate(retry);
        assertThat(rereadItemCount(f)).isEqualTo(1L);
        assertThat(rereadArmy(f).queue().get(UNIT).finishAt())
                .isEqualTo(f.finishAt() - configs.get(ItemCfg.class, ITEM).effectValue() * 1_000L);
    }

    private static void assertDuplicate(Runnable retry) {
        assertThatThrownBy(retry::run).isInstanceOfSatisfying(BizException.class,
                error -> assertThat(error.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
    }

    private enum FailurePoint { ITEM_ACK, BEFORE_ARMY_SAVE, ARMY_ACK }

    static Stream<Arguments> speedUpRetries() {
        return Stream.of(Backend.values()).flatMap(backend -> Stream.of(false, true)
                .flatMap(treating -> Stream.of(FailurePoint.values())
                        .map(point -> Arguments.of(backend, treating, point))));
    }

    @ParameterizedTest @MethodSource("speedUpRetries")
    void lostAcknowledgementKeepsSpeedUpKey(Backend backend, boolean treating, FailurePoint point) {
        Fixture f = fixture(backend);
        long finish = treating ? startTreatment(f) : f.finishAt();
        long version = f.armies().versionOf(f.playerId());
        AtomicBoolean first = new AtomicBoolean(true);
        PlayerBag bag = spy(f.bag());
        if (point == FailurePoint.ITEM_ACK) {
            doAnswer(call -> {
                Object removed = call.callRealMethod();
                if (first.getAndSet(false)) {
                    throw new IllegalStateException("lost item acknowledgement");
                }
                return removed;
            }).when(bag).remove(f.playerId(), ITEM, 1L);
        }
        ArmyRepository army = new DelegatingArmy(f.armies()) {
            @Override public long save(String playerId, ArmyState state, long expectedVersion) {
                if (first.getAndSet(false)) {
                    if (point == FailurePoint.ARMY_ACK) {
                        super.save(playerId, state, expectedVersion);
                    }
                    throw new IllegalStateException("lost army acknowledgement");
                }
                return super.save(playerId, state, expectedVersion);
            }
        };
        var service = service(army, bag, backend);
        var training = request();
        var treatment = new ArmyTreatSpeedUpReq(training.requestId(), ITEM);
        Runnable retry = treating ? () -> service.treatSpeedUp(f.playerId(), treatment)
                : () -> service.speedUp(f.playerId(), training);
        assertThatThrownBy(retry::run).isExactlyInstanceOf(IllegalStateException.class)
                .hasMessageContaining("acknowledgement");
        assertThat(first).isFalse();
        assertThat(rereadItemCount(f)).isEqualTo(1L);
        assertDuplicate(retry);
        assertThat(rereadItemCount(f)).as("回执丢失后同请求不得再扣第二张令").isEqualTo(1L);
        ArmyState stored = rereadArmy(f);
        long reduction = point == FailurePoint.ARMY_ACK
                ? configs.get(ItemCfg.class, ITEM).effectValue() * 1_000L : 0L;
        long actualFinish = treating ? stored.treatFinishAt() : stored.queue().get(UNIT).finishAt();
        assertThat(actualFinish).isEqualTo(finish - reduction);
        assertThat(f.armies().versionOf(f.playerId())).isEqualTo(version + (reduction > 0L ? 1L : 0L));
    }

    private static class DelegatingArmy implements ArmyRepository {
        private final ArmyRepository delegate;
        DelegatingArmy(ArmyRepository delegate) { this.delegate = delegate; }
        @Override public Optional<ArmyState> findByPlayerId(String playerId) {
            return delegate.findByPlayerId(playerId);
        }
        @Override public Map<String, ArmyState> findByPlayerIds(Set<String> playerIds) {
            return delegate.findByPlayerIds(playerIds);
        }
        @Override public boolean insertIfAbsent(String playerId, ArmyState army) {
            return delegate.insertIfAbsent(playerId, army);
        }
        @Override public long save(String playerId, ArmyState army, long expectedVersion) {
            return delegate.save(playerId, army, expectedVersion);
        }
        @Override public long versionOf(String playerId) { return delegate.versionOf(playerId); }
    }
}
