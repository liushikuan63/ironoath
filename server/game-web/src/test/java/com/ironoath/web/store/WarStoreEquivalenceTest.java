package com.ironoath.web.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.spy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import org.bson.Document;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.nation.WarAwardPlan;
import com.ironoath.core.nation.WarScoreBoard;
import com.ironoath.web.nation.WarRulesAssembler;
import com.ironoath.web.nation.WarStore;
import com.ironoath.web.store.memory.InMemoryWarStore;
import com.ironoath.web.store.mongo.MongoWarStore;
import com.ironoath.web.store.mongo.WarDocument;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.UpdateDefinition;

/**
 * 职责：国战存储在<b>内存与真实 Mongo 上必须给出同一个结果</b>（B21 验收 9 的那一档）。
 * 依赖：真实配置表（规则来自 global 的 WAR_* 那九行）+ 本机 MongoDB（见 {@link TestMongo}）。
 *
 * <p><b>本类真正的靶心是「快照少带一项」</b>：{@code WarScoreBoard} 的落盘形状是新加的
 * （此前该类在 core 之外零引用，{@code restore(...)} 十个参数没有任何调用者，等于从没被测过往返）。
 * 少带一项的表现不是报错，而是<b>复活出一个假状态</b>，逐条对应下面的具名用例：
 * 少 {@code fatigue} 就是「疲劳上限每次重启清零」（验收 7 作废），
 * 少 {@code goalClaimed} 就是「重启就能再领一次」（验收 10 作废，且是刷金入口），
 * 少 {@code capitalHeldSince} 就是同一段占领被重新累积一遍（占领分翻倍或归零）。
 * 每条断言都写成<b>能从正反两面失败</b>：把对应字段从 {@code Snapshot} 里删掉，那一条必须变红。
 *
 * <p>另一族是<b>两套实现同源</b>：{@code findLatest} 若内存版按插入顺序取最后一条、Mongo 按
 * {@code startedAt} 排序，dev 全绿而生产给出另一场仗 —— {@link #findLatestPicksNewestStartedNotLastInserted}
 * 专拦这一条。
 *
 * <p><b>切片 2a 起本类还守第二条不变量：全服同时只有一场未结束的仗</b>
 * （{@link #onlyOneOpenWarSurvivesTheRaceOnBothStores}）。它是<b>多线程</b>用例：
 * 单线程的那几条挡不住「先查后插」这种写法 —— 两个国王各自拿着一把按玩家分的锁，
 * 同一秒宣战会插出两场平行账，而两份击杀与占领分互不可见且不报错。
 */
class WarStoreEquivalenceTest {

    private static final long T0 = 1_800_000_000_000L;
    private static final long MINUTE = 60_000L;

    private static ConfigRegistry configs;
    private static WarRulesAssembler rules;
    private static TestMongo db;

    @BeforeAll
    static void setUp() {
        configs = ConfigRegistry.loadFromDirectory(locateConfigDir());
        rules = new WarRulesAssembler(configs);
        db = TestMongo.tryOpen();
    }

    @BeforeEach
    void clearWars() {
        if (db != null) {
            newMongoStore().clear();
        }
    }

    @AfterAll
    static void release() {
        if (db != null) {
            db.close();
            db = null;
        }
    }

    // ---------- 副本语义 ----------

    @Test
    @DisplayName("读出来的是副本：改了不 save，两套实现都必须看不到那笔改动")
    void readReturnsADetachedCopyOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfAbsent(richBoard(T0));
            // 直接在内核对象上做一件会改状态的事：击杀 + 疲劳
            store.findLatest().orElseThrow().recordKill("n1", 1L);
            store.findLatest().orElseThrow().addFatigue("P1", 1L, 0L);

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.totalKills())
                    .as("%s 没有写回就不该看见这次击杀（内存版返回活对象时这条永远测不出来）", label)
                    .isEqualTo(60_120L);
            assertThat(back.fatigueOf("P1"))
                    .as("%s 疲劳同理：改了不 save 就不生效，dev 与生产必须同一条", label)
                    .isEqualTo(80L);
        }
    }

    // ---------- 往返完整性（本类的靶心）----------

    @Test
    @DisplayName("完整快照往返：九项状态逐字段相同，内存与 Mongo 给出同一份描述")
    void fullStateSurvivesRoundTripOnBothStores() {
        WarScoreBoard source = richBoard(T0);
        String expected = describe(source);
        assertThat(expected).as("夹具本身要够丰富，否则这条断言是空的").contains("n1=0,60000,250");

        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfAbsent(source);

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(describe(back))
                    .as("%s 落盘再读回必须与写进去的那一份逐字段相同 —— 少带任一项都是「复活出一个假状态」", label)
                    .isEqualTo(expected);
        }
    }

    @Test
    @DisplayName("targetNationId survives memory and Mongo War persistence for later capital resolution")
    void targetNationBindingSurvivesRoundTripOnBothStores() {
        WarScoreBoard source = new WarScoreBoard(rules.rules(), T0, "attacker-nation", "target-nation", T0 + 60 * MINUTE);
        source.registerNation("attacker-nation");
        source.registerNation("target-nation");

        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            assertThat(store.insertIfAbsent(source)).as("%s must persist the declared target nation", label).isTrue();

            WarScoreBoard restored = store.findByStartedAt(T0).orElseThrow();

            assertThat(restored.targetNationId()).as("%s must not infer a target from nation row order", label)
                    .isEqualTo("target-nation");
            assertThat(restored.toSnapshot().targetNationId()).isEqualTo("target-nation");
        }
    }

    @Test
    @DisplayName("冻结的国战奖分计划与完成标记经过内存/Mongo落盘、重开后保持原样")
    void frozenWarAwardPlanAndCompletionMarkerSurviveRoundTripOnBothStores() {
        long settledAt = T0 + rules.rules().durationMillis();
        WarAwardPlan plan = new WarAwardPlan(1, T0, "season-archive-test", List.of(
                new WarAwardPlan.Member("player-a", "成员甲", 31L),
                new WarAwardPlan.Member("player-b", null, 7L)));

        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            WarScoreBoard active = siegePair(T0, "n1", "n2");
            active.recordKill("n1", "player-a", 100L);
            assertThat(store.insertIfNoneActive(active)).as("%s 建立同一待测战事", label).isTrue();

            WarStore.Settlement settlement = store.settleIfExpired(settledAt).orElseThrow();
            assertThat(settlement.settledNow()).as("%s 必须落盘一次终局", label).isTrue();
            WarScoreBoard settled = settlement.board();
            settled.freezeSeasonAwardPlan(plan);
            store.save(settled);

            WarStore afterFreezeReader = store instanceof MongoWarStore ? newMongoStore() : store;
            WarScoreBoard afterFreeze = afterFreezeReader.findByStartedAt(T0).orElseThrow();
            assertThat(afterFreeze.seasonAwardPlan())
                    .as("%s 新Store重读仍保留逐人、逐名、逐分冻结计划", label)
                    .isEqualTo(plan);
            assertThat(afterFreeze.seasonAwardedAt())
                    .as("%s 计划已存但投递未完成时不能伪造完成标记", label)
                    .isNull();

            long awardedAt = settledAt + 1L;
            afterFreeze.markSeasonAwarded(awardedAt);
            afterFreezeReader.save(afterFreeze);
            WarStore afterCompleteReader = store instanceof MongoWarStore ? newMongoStore() : afterFreezeReader;
            WarScoreBoard completed = afterCompleteReader.findByStartedAt(T0).orElseThrow();
            assertThat(completed.seasonAwardPlan())
                    .as("%s 标记完成后不能丢失原计划", label)
                    .isEqualTo(plan);
            assertThat(completed.seasonAwardedAt())
                    .as("%s 新Store重读保留投递完成时刻", label)
                    .isEqualTo(awardedAt);
        }
    }

    @Test
    @DisplayName("占领起点必须活过落盘：重启后结算占领分不能被重算或清零（验收 6 的防偷家机制）")
    void occupationStartSurvivesRoundTripOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfAbsent(richBoard(T0));   // n1 从 T0+7min 起占着王城

            WarScoreBoard back = store.findLatest().orElseThrow();
            // 换手的瞬间会结算上一段：从 T0+7min 到 T0+8min 正好 1 分钟 ⇒ 占领分 +1×10
            for (int i = 1; i <= rules.rules().gateCount(); i++) {
                back.captureGate("n2", "gate_" + i);
            }
            back.captureCapital("n2", T0 + 8 * MINUTE);
            WarScoreBoard.Score n1 = back.snapshot().get("n1");
            assertThat(n1.occupyScore())
                    .as("%s 占领起点丢了会算出一个巨大的分钟数（落回 0），挪到 startedAt 会算成 8 分钟（80 分），"
                            + "两者都该红而不该静默", label)
                    .isEqualTo(10L);
        }
    }

    @Test
    @DisplayName("疲劳表必须活过落盘：到顶的人重启后仍然不能行军（验收 7）")
    void fatigueCeilingSurvivesRoundTripOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfAbsent(richBoard(T0));   // P2 = 25 次行军 → 125 被夹到上限 100

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.fatigueOf("P2"))
                    .as("%s 疲劳表没落盘的话读回来是 0，上限形同不存在", label).isEqualTo(100L);
            assertThat(back.canMarch("P2"))
                    .as("%s 到顶的人必须读回来仍然不能行军", label).isFalse();
            assertThat(back.canMarch("P1"))
                    .as("%s 没到顶的人不该被误锁（P1=80/100）", label).isTrue();
        }
    }

    @Test
    @DisplayName("领取名单必须活过落盘：已领过的人重启后再领一次要失败（验收 10，防刷金）")
    void goalClaimedListSurvivesRoundTripOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfAbsent(richBoard(T0));   // 已达成目标，P1 与 P2 都已领过

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.serverGoalReached())
                    .as("%s 前置：目标确实已达成（击杀 60120 ≥ 50000）", label).isTrue();
            assertThat(back.claimServerGoal("P1"))
                    .as("%s 名单没落盘就等于「重启就能再领一次」—— 那是国战期间的刷金入口", label).isFalse();
            assertThat(back.claimServerGoal("P3"))
                    .as("%s 没领过的人必须还能领，否则上一条会退化成「谁都领不到」的假绿", label).isTrue();
            assertThat(back.serverGoalClaimed())
                    .as("%s 领取人数 = 名单落回的那两人 + 新领的一人", label).isEqualTo(3);
        }
    }

    // ---------- 单场不变量（切片 2a 宣战的存储侧）----------

    @Test
    @DisplayName("未结束的仗只允许一场：第二场必须 false，且不许动第一份")
    void insertIfNoneActiveKeepsTheOneOpenWarOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            assertThat(store.insertIfNoneActive(richBoard(T0)))
                    .as("%s 第一场仗应当开起来", label).isTrue();

            assertThat(store.insertIfNoneActive(richBoard(T0 + 30 * MINUTE)))
                    .as("%s 已有未结束的一场时，第二场必须开不起来", label).isFalse();

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.startedAt())
                    .as("%s 被拒的那一次不许留下半个写入，也不许把当前这场挪走", label)
                    .isEqualTo(T0);
            assertThat(describe(back))
                    .as("%s 第一场的积分与名单必须一字不变", label)
                    .isEqualTo(describe(richBoard(T0)));
        }
    }

    @Test
    @DisplayName("结算之后才允许开下一场：历史那一场留着，不当成当前仗")
    void settledWarOpensTheDoorToTheNextOneOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));
            WarScoreBoard first = store.findLatest().orElseThrow();
            first.settle(T0 + 10 * MINUTE);
            store.save(first);

            assertThat(store.insertIfNoneActive(richBoard(T0 + 20 * MINUTE)))
                    .as("%s 上一场已经 SETTLED，下一场就该开得起来", label).isTrue();
            assertThat(store.findLatest().orElseThrow().startedAt())
                    .as("%s 读端点给的必须是新那一场，而不是结算完的历史", label)
                    .isEqualTo(T0 + 20 * MINUTE);
        }
    }

    /**
     * 两个国王在同一秒各自宣战。<b>这条才是"单场"这句话的真判据</b>：
     * 上面两条都是单线程，把 {@code InMemoryWarStore.insertIfNoneActive} 的 {@code synchronized} 去掉、
     * 或把 Mongo 版写成「先 findLatest 判空再 insert」，它们照样全绿 ——
     * 而生产上那两次请求真的会并发（{@code PlayerLock} 是按玩家的，两把锁互不相干）。
     *
     * <p><b>为什么要跑 15 轮</b>：单次竞态的窗口太窄，本地 mongod 上一次「查 + 插」只要几百微秒，
     * 一条只跑一次的用例会因为"没撞上"而假绿。轮数不是越多越好 —— 这里是把<b>判据换成可统计的量</b>：
     * 记下"两个都 true"的轮数并要求它为 0，撞上一次就红，而不是靠某一次的运气。
     * （实测：只跑一轮时，去掉两处临界区保护的本子照样 12 条全绿 —— 那条判据当时是假的。）
     */
    @Test
    @DisplayName("同一秒两个人抢着开战：15 轮里每轮恰好一个赢（内存与 Mongo 同一条）")
    void onlyOneOpenWarSurvivesTheRaceOnBothStores() throws Exception {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            ExecutorService pool = Executors.newFixedThreadPool(2);
            try {
                int bothWon = 0;
                for (int round = 0; round < 15; round++) {
                    store.clear();
                    final long firstStartedAt = T0 + round;
                    final long secondStartedAt = T0 + 1_000L + round;
                    CountDownLatch go = new CountDownLatch(1);
                    Future<Boolean> a = pool.submit(() -> {
                        go.await();
                        return store.insertIfNoneActive(richBoard(firstStartedAt));
                    });
                    Future<Boolean> b = pool.submit(() -> {
                        go.await();
                        return store.insertIfNoneActive(richBoard(secondStartedAt));
                    });
                    go.countDown();
                    boolean wonA = a.get(10, TimeUnit.SECONDS);
                    boolean wonB = b.get(10, TimeUnit.SECONDS);
                    assertThat(wonA || wonB)
                            .as("%s 第 %d 轮两个都 false，仗根本开不起来", label, round)
                            .isTrue();
                    if (wonA && wonB) {
                        bothWon++;
                    }
                }
                assertThat(bothWon)
                        .as("%s 出现「两个都 true」的轮数必须为 0 —— 大于 0 就是「查」与「插」没收在同一个临界区里，"
                                + "全服会开出两场平行账，各自的击杀与占领分互不可见且不报错", label)
                        .isZero();
            } finally {
                pool.shutdownNow();
            }
        }
    }

    @Test
    @DisplayName("两份 Mongo 仓储都查到空档后再竞争，筹备和围城共用一个名额")
    void differentMongoInstancesCannotBothDeclareAfterEmptyReads() throws Exception {
        requireMongo();
        CountDownLatch checked = new CountDownLatch(2);
        MongoTemplate simultaneous = spy(db.template());
        doAnswer(invocation -> {
            boolean occupied = (boolean) invocation.callRealMethod();
            assertThat(occupied).isFalse();
            checked.countDown();
            assertThat(checked.await(10, TimeUnit.SECONDS)).isTrue();
            return occupied;
        }).when(simultaneous).exists(any(Query.class), eq(WarDocument.COLLECTION));
        MongoWarStore first = new MongoWarStore(simultaneous, rules);
        MongoWarStore second = new MongoWarStore(simultaneous, rules);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<Boolean> prep = pool.submit(() -> first.insertIfNoneActive(pair(T0, "n1", "n2")));
            Future<Boolean> siege = pool.submit(() -> second.insertIfNoneActive(siegePair(T0 + 1L, "n3", "n4")));
            boolean wonPrep = prep.get(15, TimeUnit.SECONDS);
            boolean wonSiege = siege.get(15, TimeUnit.SECONDS);
            assertThat(checked.getCount()).isZero();
            assertThat(List.of(wonPrep, wonSiege)).containsExactlyInAnyOrder(true, false);
            assertThat(db.template().getCollection(WarDocument.COLLECTION).countDocuments()).isOne();
            assertThat(newMongoStore().findLatest().orElseThrow().startedAt()).isEqualTo(wonPrep ? T0 : T0 + 1L);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @DisplayName("战斗预留阻止围城释放名额，结算提交后旧副本无法改写历史或重占名额")
    void pendingBattleKeepsMongoAdmissionUntilSettlementCommits() {
        MongoWarStore first = newMongoStore();
        MongoWarStore second = newMongoStore();
        assertThat(first.insertIfNoneActive(siegePair(T0, "n1", "n2"))).isTrue();
        var stale = first.findLatest().orElseThrow();
        var reservation = first.reserveBattle("capital_center", 1, "battle-admission", T0 + MINUTE,
                List.of(new WarScoreBoard.BattleMember("P1", "n1", 7L))).orElseThrow();
        long end = T0 + rules.rules().durationMillis();
        var next = pair(end + 1L, "n3", "n4");
        assertThat(second.settleIfExpired(end).orElseThrow().settledNow()).isFalse();
        assertThat(second.insertIfNoneActive(next)).isFalse();
        var event = first.findByStartedAt(T0).orElseThrow()
                .freezeReservedBattleEvent(reservation.operationId(), java.util.Map.of("P1", 0L));
        assertThat(first.recordBattleEvent(event)).isEqualTo(event);
        assertThat(first.completeBattleOperation(T0, reservation.operationId())).isTrue();
        assertThat(second.settleIfExpired(end).orElseThrow().settledNow()).isTrue();
        assertThat(first.insertIfNoneActive(next)).isTrue();
        assertThatThrownBy(() -> second.save(stale)).isInstanceOf(IllegalStateException.class);
        assertThat(second.findByStartedAt(T0).orElseThrow().phase()).isEqualTo(WarScoreBoard.Phase.SETTLED);
        assertThat(newMongoStore().findLatest().orElseThrow().startedAt()).isEqualTo(end + 1L);
    }

    @Test
    @DisplayName("按主键导入多份历史，缺版本旧战事仍阻挡宣战，作废后新开场不受影响")
    void oldActiveWarWithoutVersionStillBlocksMongoDeclaration() {
        MongoWarStore first = newMongoStore();
        long end = T0 + rules.rules().durationMillis();
        for (int i = 3; i > 0; i--) {
            var history = new WarScoreBoard(rules.rules(), T0 - i, "n1", "n2", end);
            history.expirePreparation(end);
            assertThat(first.insertIfAbsent(history)).isTrue();
        }
        var legacy = new WarScoreBoard(rules.rules(), T0, "n1", "n2", null);
        assertThat(first.insertIfAbsent(legacy)).isTrue();
        var collection = db.template().getCollection(WarDocument.COLLECTION);
        var id = new Document("_id", WarStore.documentIdOf(legacy));
        assertThat(collection.updateOne(id, new Document("$unset", new Document("version", 1)))
                .getModifiedCount()).isOne();
        var next = pair(end + 1L, "n1", "n3");
        assertThat(newMongoStore().insertIfNoneActive(next)).isFalse();
        assertThat(first.settleIfExpired(end).orElseThrow().abandonedNow()).isTrue();
        assertThat(first.findByStartedAt(T0).orElseThrow().repositoryVersion()).isOne();
        assertThat(newMongoStore().insertIfNoneActive(next)).isTrue();
        assertThat(collection.countDocuments()).isEqualTo(5L);
    }

    // ---------- 惰性结算（切片 2c：「到点结束」终于有了执行者，而服务端不许常驻定时器）----------

    @Test
    @DisplayName("筹备超过旧90分钟不结算；晚开围城从进入时刻起满90分钟才到点")
    void preparationDoesNotExpireAndLateSiegeUsesItsOwnClockOnBothStores() {
        long duration = rules.rules().durationMillis();
        long siegeAt = T0 + duration + MINUTE;
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(pair(T0, "n1", "n2"));
            WarStore.Settlement preparation = store.settleIfExpired(siegeAt).orElseThrow();
            assertThat(preparation.settledNow()).as("%s 筹备不能吃掉围城90分钟", label).isFalse();
            assertThat(preparation.board().phase()).isEqualTo(WarScoreBoard.Phase.PREPARATION);
            assertThat(store.addMarchFatigueOnce("march-late-prep", "n1", "P1", siegeAt - 1L))
                    .as("%s 筹备越过旧90分钟后仍按原战事记行军疲劳", label)
                    .isEqualTo(WarStore.FatigueResult.APPLIED);

            store.clear();
            WarScoreBoard late = pair(T0, "n1", "n2");
            for (int i = 1; i <= late.rules().gateCount(); i++) late.captureGate("n1", "gate_" + i);
            late.beginSiege(siegeAt);
            store.insertIfNoneActive(late);
            WarStore.Settlement atSiege = store.settleIfExpired(siegeAt).orElseThrow();
            assertThat(atSiege.settledNow()).as("%s 围城刚开不能立即结算", label).isFalse();
            assertThat(atSiege.board().remainingSeconds(siegeAt)).isEqualTo(duration / 1_000L);
            assertThat(store.settleIfExpired(siegeAt + duration - 1L).orElseThrow().settledNow())
                    .as("%s 差一毫秒仍未到点", label).isFalse();
            assertThat(store.settleIfExpired(siegeAt + duration).orElseThrow().settledNow())
                    .as("%s 围城满90分钟到点", label).isTrue();
        }
    }

    @Test
    @DisplayName("两套存储到本季王城窗口终点作废筹备且只推进一次，不产生胜者结果并释放名额")
    void preparationWindowExpiryAbandonsWithoutRewardsOnBothStores() {
        long windowEnd = T0 + 14L * 24L * 60L * MINUTE;
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            WarScoreBoard board = new WarScoreBoard(rules.rules(), T0, "n1", windowEnd);
            board.registerNation("n1");
            board.registerNation("n2");
            board.recordKill("n1", "P1", rules.rules().serverGoalKills());
            store.insertIfNoneActive(board);

            assertThat(store.settleIfExpired(windowEnd - 1L).orElseThrow().settledNow())
                    .as("%s 窗口关前不能提前作废", label).isFalse();
            assertThat(store.recordKills("n1", "P1", 1L, windowEnd))
                    .as("%s 窗口关时不再接新战绩", label).isEqualTo(WarStore.KillResult.EXPIRED);
            assertThat(store.claimServerGoal("P3", windowEnd))
                    .as("%s 尚未有人读面板推进作废，也不得在窗口终点偷领", label)
                    .isEqualTo(WarStore.GoalClaimResult.ABANDONED);
            WarStore.Settlement expired = store.settleIfExpired(windowEnd).orElseThrow();
            assertThat(expired.settledNow()).isTrue();
            assertThat(expired.abandonedNow()).isTrue();
            assertThat(expired.result()).isNull();
            assertThat(expired.board().abandonedWithoutSiege()).isTrue();
            assertThat(expired.board().serverGoalReached()).isTrue();
            assertThat(store.claimServerGoal("P3", windowEnd))
                    .as("%s 作废前虽已达全服目标，作废后不得新发奖励", label)
                    .isEqualTo(WarStore.GoalClaimResult.ABANDONED);
            assertThat(store.settleIfExpired(windowEnd + 1L).orElseThrow().settledNow())
                    .as("%s 第二次读不得再次作废/发奖", label).isFalse();
            assertThat(store.insertIfNoneActive(pair(windowEnd + 1L, "n1", "n3")))
                    .as("%s 作废后释放全服单场名额", label).isTrue();
        }
    }

    @Test
    @DisplayName("Mongo 首次结算迟两小时，筹备不抵扣围城时长，截止后的时间不计占领分")
    void firstLateMongoSettlementUsesSiegeClock() {
        WarScoreBoard board = pair(T0, "n1", "n2");
        long siegeAt = T0 + 30 * MINUTE;
        for (int i = 1; i <= board.rules().gateCount(); i++) {
            board.captureGate("n1", "gate_" + i);
        }
        board.beginSiege(siegeAt);
        board.captureCapital("n1", siegeAt + 7 * MINUTE);
        assertThat(newMongoStore().insertIfNoneActive(board)).isTrue();

        long readAt = siegeAt + 90 * MINUTE + 120 * MINUTE;
        WarScoreBoard.Result result = settleAndReopen(readAt);
        assertThat(result.winnerId()).isEqualTo("n1");
        assertThat(result.scores().get("n1").buildingScore()).isEqualTo(250L);
        assertThat(result.scores().get("n1").occupyScore()).isEqualTo(830L);
    }

    @Test
    @DisplayName("Mongo 截止前 59999 毫秒易手，首次结算迟 1 毫秒也不能补足一分钟")
    void firstLateMongoSettlementAfterTransferKeepsPartialMinute() {
        WarScoreBoard board = siegePair(T0, "n1", "n2");
        board.captureCapital("n1", T0);
        long deadline = T0 + 90 * MINUTE;
        for (int i = 1; i <= board.rules().gateCount(); i++) {
            board.captureGate("n2", "gate_" + i);
        }
        board.captureCapital("n2", deadline - MINUTE + 1L);
        assertThat(newMongoStore().insertIfNoneActive(board)).isTrue();

        WarScoreBoard.Result result = settleAndReopen(deadline + 1L);
        assertThat(result.winnerId()).isEqualTo("n2");
        assertThat(result.scores().get("n1").occupyScore()).isEqualTo(890L);
        assertThat(result.scores().get("n2").occupyScore()).isZero();
    }

    @Test
    @DisplayName("Mongo 旧档缺围城时钟和版本，首次迟读沿宣战截止计分且只写回一次")
    void firstLateMongoSettlementUsesLegacyClock() {
        WarScoreBoard board = pair(T0, "n1", "n2");
        for (int i = 1; i <= board.rules().gateCount(); i++) {
            board.captureGate("n1", "gate_" + i);
        }
        board.beginSiege(T0 + 30 * MINUTE);
        board.captureCapital("n1", T0 + 37 * MINUTE);
        assertThat(newMongoStore().insertIfNoneActive(board)).isTrue();
        var wars = db.template().getCollection(WarDocument.COLLECTION);
        var key = new Document("_id", WarStore.documentIdOf(board));
        var removed = new Document("state.siegeStartedAt", 1)
                .append("state.preparationExpiresAt", 1)
                .append("state.abandonedWithoutSiege", 1)
                .append("version", 1);
        assertThat(wars.updateOne(key, new Document("$unset", removed)).getModifiedCount()).isOne();
        Document saved = wars.find(key).first();
        assertThat(saved).doesNotContainKey("version");
        assertThat(saved.get("state", Document.class)).doesNotContainKey("siegeStartedAt");

        WarScoreBoard.Result result = settleAndReopen(T0 + 90 * MINUTE + 120 * MINUTE);
        assertThat(result.winnerId()).isEqualTo("n1");
        assertThat(result.scores().get("n1").occupyScore()).isEqualTo(530L);
    }

    private static WarScoreBoard.Result settleAndReopen(long readAt) {
        // 不在截止时预读。第一次结算要靠真实 Mongo 文档恢复时钟与持有方。
        var first = newMongoStore().settleIfExpired(readAt).orElseThrow();
        assertThat(first.settledNow()).isTrue();
        assertThat(first.board().settledAt()).isEqualTo(readAt);
        assertThat(first.board().repositoryVersion()).isOne();

        var reopened = newMongoStore();
        var saved = reopened.findByStartedAt(T0).orElseThrow();
        assertThat(saved.phase()).isEqualTo(WarScoreBoard.Phase.SETTLED);
        assertThat(saved.settledAt()).isEqualTo(readAt);
        assertThat(saved.repositoryVersion()).isOne();
        assertThat(saved.settledResult()).isEqualTo(first.result());
        var replay = reopened.settleIfExpired(readAt + 240 * MINUTE).orElseThrow();
        assertThat(replay.settledNow()).isFalse();
        assertThat(replay.board().settledResult()).isEqualTo(first.result());
        var durable = newMongoStore().findLatest().orElseThrow();
        assertThat(durable.repositoryVersion()).isOne();
        assertThat(durable.settledAt()).isEqualTo(readAt);
        assertThat(durable.settledResult()).isEqualTo(first.result());
        return first.result();
    }

    @Test
    @DisplayName("旧 Mongo 围城存档缺 siegeStartedAt 时沿原宣战锚点读，不在发布时延长老战事")
    void legacyMongoSiegeWithoutNewClockKeepsOldDeadline() {
        requireMongo();
        WarStore store = newMongoStore();
        WarScoreBoard board = pair(T0, "n1", "n2");
        for (int i = 1; i <= board.rules().gateCount(); i++) {
            board.captureGate("n1", "gate_" + i);
        }
        board.beginSiege(T0 + MINUTE);
        store.insertIfNoneActive(board);
        db.template().updateFirst(
                org.springframework.data.mongodb.core.query.Query.query(
                        org.springframework.data.mongodb.core.query.Criteria.where("_id")
                                .is(WarStore.documentIdOf(board))),
                new org.springframework.data.mongodb.core.query.Update()
                        .unset("state.siegeStartedAt")
                        .unset("state.preparationExpiresAt")
                        .unset("state.abandonedWithoutSiege"),
                com.ironoath.web.store.mongo.WarDocument.COLLECTION);

        WarScoreBoard restored = store.findLatest().orElseThrow();
        assertThat(restored.siegeStartedAt()).isNull();
        assertThat(restored.preparationExpiresAt()).isNull();
        assertThat(restored.abandonedWithoutSiege()).isFalse();
        assertThat(restored.remainingSeconds(T0 + MINUTE))
                .isEqualTo((board.rules().durationMillis() - MINUTE) / 1_000L);
    }

    @Test
    @DisplayName("旧 Mongo 筹备档缺窗口终点时沿旧90分钟关闭并释放单场名额")
    void legacyMongoPreparationWithoutWindowCannotOccupySlotForever() {
        requireMongo();
        WarStore store = newMongoStore();
        WarScoreBoard old = pair(T0, "n1", "n2");
        store.insertIfNoneActive(old);
        db.template().updateFirst(
                org.springframework.data.mongodb.core.query.Query.query(
                        org.springframework.data.mongodb.core.query.Criteria.where("_id")
                                .is(WarStore.documentIdOf(old))),
                new org.springframework.data.mongodb.core.query.Update()
                        .unset("state.preparationExpiresAt")
                        .unset("state.abandonedWithoutSiege"),
                com.ironoath.web.store.mongo.WarDocument.COLLECTION);

        WarScoreBoard restored = store.findLatest().orElseThrow();
        assertThat(restored.preparationExpiresAt()).isNull();
        assertThat(store.settleIfExpired(T0 + old.rules().durationMillis()).orElseThrow().abandonedNow())
                .isTrue();
        assertThat(store.insertIfNoneActive(pair(T0 + old.rules().durationMillis() + 1L, "n1", "n3")))
                .isTrue();
    }

    /**
     * {@code settleIfExpired(now)} 不读时钟，
     * 所以到期、未到期、到点这三档都能精确摆位，不需要 sleep（也不需要谁去拨系统时间）。
     *
     * <p>三条判据分别对应三种真实缺陷形状，缺一不可：未到期就动 = 最后一段占领分被提前定格
     * （防偷家机制作废）；到期后第二次读再动 = 撞内核 {@code settle()} 的护栏，玩家侧是面板 500；
     * 只改手里那份副本不落盘 = 下一次读看到一场还在打的仗，而面板已经显示结束了。
     */
    @Test
    @DisplayName("到期判定：差一秒不动、到点定格一次、第二次读不许再动任何分")
    void lazySettleRunsExactlyOnceOnBothStores() {
        long duration = rules.rules().durationMillis();
        assertThat(duration)
                .as("B21 §五已裁决王城战时长为 90 分钟；配置与生产装配必须采用该值。"
                        + "配置改了这条会红，那是提醒重新算数，不是缺陷")
                .isEqualTo(90L * MINUTE);

        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));   // n1 从 T0+7min 起占着王城
            String beforeSettle = describe(richBoard(T0));

            // 第一档：差一秒没到期 —— 一分都不许动
            WarStore.Settlement notYetS = store.settleIfExpired(T0 + duration - 1_000L).orElseThrow();
            WarScoreBoard notYet = notYetS.board();
            assertThat(notYetS.settledNow())
                    .as("%s 未到期不能报 settledNow=true：发奖就挂在这个旗标上，报早一次就发早一次", label)
                    .isFalse();
            assertThat(notYet.phase())
                    .as("%s 未到期就结算，等于把最后不足一分钟的占领分提前定格", label)
                    .isEqualTo(WarScoreBoard.Phase.SIEGE);
            assertThat(describe(notYet))
                    .as("%s 未到期那一次读必须一字不动（动了就是提前结算，而全链路不报错）", label)
                    .isEqualTo(beforeSettle);

            // 第二档：正好到点 —— 用 >= 而不是 >，否则面板会停在 remainingSec=0 而 phase=SIEGE
            WarStore.Settlement atS = store.settleIfExpired(T0 + duration).orElseThrow();
            WarScoreBoard at = atS.board();
            assertThat(atS.settledNow())
                    .as("%s 到点那一次必须报 true —— 赛季分就发在这一次，漏报等于这一场永远没人进 WAR 榜", label)
                    .isTrue();
            assertThat(at.phase())
                    .as("%s 到点这一刻必须当场定格", label)
                    .isEqualTo(WarScoreBoard.Phase.SETTLED);
            assertThat(at.remainingSeconds(T0 + duration))
                    .as("%s 已结束的仗剩余秒数为 0（验收 6 的面板读数）", label).isZero();
            String settled = describe(at);
            // n1 从 T0+7min 占到 T0+90min = 83 分钟 × WAR_SCORE_OCCUPY_PER_MINUTE(10)
            assertThat(settled)
                    .as("%s 结算要把最后一段占领分结进去：这一项在结算前恒为 0，"
                            + "是最能分辨「到底结没结」的量（击杀与建筑分结算前后一样）", label)
                    .contains("n1=830,60000,250");

            // 第三档：时间再走 4 小时再读一次 —— 不许再动，也不许敲内核那条「重复结算」的护栏
            WarStore.Settlement afterS = store.settleIfExpired(T0 + duration + 4L * 60L * MINUTE).orElseThrow();
            WarScoreBoard after = afterS.board();
            assertThat(afterS.settledNow())
                    .as("%s 第二次读的 settledNow 必须为 false：旗标说的是「这一句结掉了它」，不是「它现在是结算态」", label)
                    .isFalse();
            assertThat(describe(after))
                    .as("%s 第二次读必须与第一次一字不差。再结一次会撞内核 settle() 的护栏（抛到端点上就是 500），"
                            + "而绕过它去 catch 则会把占领分算两遍 —— 两个都不许发生", label)
                    .isEqualTo(settled);

            // 落盘判据：findLatest 只读不动，所以它看到的 SETTLED 只能来自上一次真的写回
            assertThat(describe(store.findLatest().orElseThrow()))
                    .as("%s 结算没有 save 的话，下一次读会看到一场还在打的仗，而玩家面板已经显示结束了", label)
                    .isEqualTo(settled);
        }
    }

    /**
     * 判据③的存储侧：<b>结算完才允许开下一场</b>，且历史那一场留在<b>原主键</b>上。
     *
     * <p>与 {@link #settledWarOpensTheDoorToTheNextOneOnBothStores} 的区别不是重复：那一条是
     * 测试<b>手动</b> {@code settle()} + {@code save()}，等于假设了结算这件事有人做；这一条全程
     * 只调惰性推进口，所以它钉的是「2c 交付的那一跳确实把仗结掉了」——把 {@code settleIfExpired}
     * 整个方法体删掉直接 return，这条会红而那一条照样绿。
     *
     * <p>历史留档用 {@code insertIfAbsent} <b>撞键</b>来证，而不是数文档条数：内存版没有条数概念
     * （两套实现都得有同一条断言才叫等价）。{@code documentIdOf} 按 {@code startedAt} 推导，
     * 撞键即证明那一场还在<b>原来那个键</b>上 —— 结算若写成「删旧插新」，这一句会返回 true。
     */
    @Test
    @DisplayName("惰性结算后：历史仍在原档上（撞键可证），下一场开得起来，且新那一场也读得到")
    void settledHistoryStaysPutAndTheNextWarOpensOnBothStores() {
        long duration = rules.rules().durationMillis();
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));
            assertThat(store.settleIfExpired(T0 + duration).orElseThrow().board().phase())
                    .as("%s 前置：第一场确实被这一句结掉了", label)
                    .isEqualTo(WarScoreBoard.Phase.SETTLED);

            assertThat(store.insertIfAbsent(richBoard(T0)))
                    .as("%s 历史那一场必须还留在原主键上：结完就查无此仗，V18 的赛季榜与运维复盘双双失去依据", label)
                    .isFalse();

            assertThat(store.insertIfNoneActive(richBoard(T0 + 2 * duration)))
                    .as("%s 单场不变量只看未结束的那几场，结完了就该放行", label).isTrue();
            assertThat(store.findLatest().orElseThrow().startedAt())
                    .as("%s 读端点给的必须是新那一场，而不是刚结完的历史", label)
                    .isEqualTo(T0 + 2 * duration);

            assertThat(store.settleIfExpired(T0 + 3 * duration).orElseThrow().board().phase())
                    .as("%s 结算口不是只对第一场生效的一次性代码", label)
                    .isEqualTo(WarScoreBoard.Phase.SETTLED);
        }
    }

    /**
     * 结完的那一场不许再被记分 —— 这是惰性结算的另一半。{@link WarScoreBoard} 的类注释写着
     * 「国战已结算，不能再改积分」，而 {@code requireSiegeOrPrep} 只在有人直接调内核时生效；
     * 存储层的 {@code recordKills} 自己也判一次 phase，这一条钉的就是那一次判定<b>接的是惰性结完之后</b>。
     *
     * <p>与 {@link #lazySettleRunsExactlyOnceOnBothStores} 分成两条不是冗余：那一条管"结算本身只跑一次"，
     * 这一条管"结完之后别的写路径也被挡住"，两处 phase 判定在不同方法里，合成一条会红了不知道该怪谁。
     */
    @Test
    @DisplayName("结算之后再来击杀：两套实现都给 NO_ACTIVE_WAR，定格的那份一分不动")
    void killsAfterTheLazySettleAreRefusedOnBothStores() {
        long duration = rules.rules().durationMillis();
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));
            store.settleIfExpired(T0 + duration);
            String frozen = describe(store.findLatest().orElseThrow());

            assertThat(store.recordKills("n1", "P9", 500L, T0 + duration))
                    .as("%s 已经结完的仗不是现役仗，再记一笔等于往历史账本上续写", label)
                    .isEqualTo(WarStore.KillResult.NO_ACTIVE_WAR);
            assertThat(describe(store.findLatest().orElseThrow()))
                    .as("%s 被拒的这一次国家分、全服数与 P9 的个人账都不许动", label)
                    .isEqualTo(frozen);
        }
    }

    /**
     * <b>结算与击杀共用同一把锁，这一条才是那句话的可失败证据</b>。
     *
     * <p>为什么单靠上面三条不够：把 {@code MongoWarStore.settleIfExpired} 的 {@code synchronized}
     * 拆掉，上面三条<b>实测全绿</b>（本会话植过一次，见开发包 §四 那一格的「未做」列）——
     * 它们全是单线程用例，而锁只在两个线程真的错开时才可见。
     *
     * <p><b>判据写成"线性"而不是"数值"</b>：一次结算与一次击杀同时发生，合法结果只有两种
     * （击杀先落 ⇒ 板子上是 {@code SETTLED} 且带着那 10 个；结算先落 ⇒ 击杀被 {@code NO_ACTIVE_WAR} 拒掉）。
     * 所以断言挂在<b>击杀自己的返回值</b>上：它说 APPLIED，最终档里就必须有那 10 个。
     * 拆锁后会出现第三种形状 —— 结算拿着<b>加 10 之前</b>的副本最后写回，把那一笔整档盖掉，
     * 而全链路一个错都不报（症状只是"全服进度好像少涨了一点"）。
     *
     * <p><b>这条判据不会假红</b>：两种合法形状都被容纳，加锁的实现无论怎么调度都绿。
     * 只有被植坏的那一份有运气成分，所以跑 30 轮并按<b>违规轮数</b>断言 0，与
     * {@link #onlyOneOpenWarSurvivesTheRaceOnBothStores} 同一条量具设计。
     */
    @Test
    @DisplayName("结算与击杀抢同一把锁：30 轮里 APPLIED 的那一笔永远不能被盖掉")
    void settleAndKillsShareTheCriticalSectionOnBothStores() throws Exception {
        long duration = rules.rules().durationMillis();
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            ExecutorService pool = Executors.newFixedThreadPool(2);
            try {
                int lostKills = 0;
                int resurrected = 0;
                for (int round = 0; round < 30; round++) {
                    store.clear();
                    store.insertIfAbsent(richBoard(T0));   // totalKills = 60_120
                    CountDownLatch go = new CountDownLatch(1);
                    Future<WarStore.KillResult> kill = pool.submit(() -> {
                        go.await();
                        return store.recordKills("n1", "P1", 10L, T0 + MINUTE);
                    });
                    Future<Optional<WarStore.Settlement>> settle = pool.submit(() -> {
                        go.await();
                        return store.settleIfExpired(T0 + duration);
                    });
                    go.countDown();
                    WarStore.KillResult kr = kill.get(10, TimeUnit.SECONDS);
                    settle.get(10, TimeUnit.SECONDS);

                    WarScoreBoard back = store.findLatest().orElseThrow();
                    if (back.phase() != WarScoreBoard.Phase.SETTLED) {
                        resurrected++;
                    }
                    if (kr == WarStore.KillResult.APPLIED && back.totalKills() != 60_130L) {
                        lostKills++;
                    }
                }
                assertThat(lostKills)
                        .as("%s 出现「击杀返回 APPLIED 却不在最终档里」的轮数必须为 0 —— 大于 0 就是结算与击杀"
                                + "各自拿着旧副本整档互盖，那笔击杀静默消失", label)
                        .isZero();
                assertThat(resurrected)
                        .as("%s 出现「两个动作都跑完之后板子又不是 SETTLED」的轮数必须为 0 —— "
                                + "那是击杀把已结算的那一场写回了未结束状态", label)
                        .isZero();
            } finally {
                pool.shutdownNow();
            }
        }
    }

    // ---------- 宣战冷却的查询口（切片 3a：warCooldownHours 第一次有消费者）----------

    /**
     * <b>这一条防的是 Mongo 那一侧的数组查询退化</b>：把「两方都在」写成
     * {@code in(nationA, nationB)}，语义就变成「有一个元素等于 a <b>或</b> b」，
     * 于是只跟 n1 打过的 n3 会被算进 n1-n2 那一档 —— 内存版照样给出 empty，
     * 两边不一致，而症状是「明明没跟这国打过，冷却却挡着不让宣战」。
     *
     * <p>{@code (n2, n3)} 那一句是这个退化唯一能被抓到的地方，别把它当冗余删掉。
     */
    @Test
    @DisplayName("findLatestBetween 只认「两方都在」的档、取最近一场、顺序无关；两套实现同一条")
    void latestBetweenPairsIsIdenticalOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            // n1-n2 打过两场（一旧一新），n1-n3 打过一场，n2-n3 从来没有
            store.insertIfAbsent(pair(T0, "n1", "n2"));
            store.insertIfAbsent(pair(T0 + 30 * MINUTE, "n1", "n2"));
            store.insertIfAbsent(pair(T0 + 10 * MINUTE, "n1", "n3"));

            assertThat(store.findLatestBetween("n1", "n2").orElseThrow().startedAt())
                    .as("%s 同一对打过两场，取的必须是最近那一场（冷却从最近一次算起）", label)
                    .isEqualTo(T0 + 30 * MINUTE);
            assertThat(store.findLatestBetween("n2", "n1").orElseThrow().startedAt())
                    .as("%s 顺序无关：冷却按「这一对」算，攻防互换同样要等", label)
                    .isEqualTo(T0 + 30 * MINUTE);
            assertThat(store.findLatestBetween("n1", "n3").orElseThrow().startedAt())
                    .as("%s 换一对就换一档去查，不许把别的档算进来", label)
                    .isEqualTo(T0 + 10 * MINUTE);
            assertThat(store.findLatestBetween("n2", "n3"))
                    .as("%s 这两国从没打过必须是 empty —— 写成 in(a,b) 时这一句会捞出 n1-n2 那一档", label)
                    .isEmpty();
        }
    }

    // ---------- 击杀归属（切片 2b：内核的 recordKill 第一次有了生产写路径）----------

    @Test
    @DisplayName("击杀归属的四种结果两套实现一字不差；没参战的人只加全服进度与个人账")
    void killAttributionIsIdenticalOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));
            WarScoreBoard before = store.findLatest().orElseThrow();
            long killsBefore = before.totalKills();
            long n1KillBefore = before.snapshot().get("n1").killScore();

            assertThat(store.recordKills("n1", "P1", 10L, T0 + MINUTE))
                    .as("%s 参战国的人应当走 APPLIED", label).isEqualTo(WarStore.KillResult.APPLIED);
            assertThat(store.recordKills("n-outside", "P9", 5L, T0 + MINUTE))
                    .as("%s 仗在打但这个人所属的国家没参战：SERVER_ONLY —— B13 §7 明写不打国战的人也算进全服目标", label)
                    .isEqualTo(WarStore.KillResult.SERVER_ONLY);
            assertThat(store.recordKills(null, "P9", 3L, T0 + MINUTE))
                    .as("%s 连国籍都没有（没联盟或联盟没入籍）：同样 SERVER_ONLY，不许抛", label)
                    .isEqualTo(WarStore.KillResult.SERVER_ONLY);
            assertThat(store.recordKills("n1", "P1", 0L, T0 + MINUTE))
                    .as("%s 零击杀：一次写入都不该发生", label).isEqualTo(WarStore.KillResult.SKIPPED);

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.totalKills()).as("%s 全服进度 = 三笔计入之和（10+5+3）", label)
                    .isEqualTo(killsBefore + 18L);
            assertThat(back.snapshot().get("n1").killScore())
                    .as("%s 国家击杀分只涨被点名的那一国（10 兵 × 1 分/兵）", label)
                    .isEqualTo(n1KillBefore + 10L);
            assertThat(back.snapshot().get("n2").killScore())
                    .as("%s 没被点名的参战国一分不涨（否则两个国家会因为一个人的战斗同时加分）", label)
                    .isEqualTo(120L);
            assertThat(back.killsBy("P9"))
                    .as("%s 个人账必须留着 —— 赛季分按人发就靠这一列，少了它 3b 只能回头翻会过期的战报", label)
                    .isEqualTo(8L);

            back.settle(T0 + 40 * MINUTE);
            store.save(back);
            assertThat(store.recordKills("n1", "P1", 1L, T0 + MINUTE))
                    .as("%s 已结算的历史不许再被记分（否则重启后 findLatest 读到的那份历史会一直涨）", label)
                    .isEqualTo(WarStore.KillResult.NO_ACTIVE_WAR);
            assertThat(store.findLatest().orElseThrow().totalKills())
                    .as("%s 被拒的那一次不许动到定格的分", label).isEqualTo(killsBefore + 18L);
        }
    }

    @Test
    @DisplayName("没有仗的时候归属是纯 no-op：战斗本身不受影响，也不凭空开出一场")
    void killsWithoutAnyWarAreNoOpOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            assertThat(store.recordKills("n1", "P1", 5L, T0 + MINUTE))
                    .as("%s 空存储必须回 NO_ACTIVE_WAR", label)
                    .isEqualTo(WarStore.KillResult.NO_ACTIVE_WAR);
            assertThat(store.findLatest()).as("%s 不许因为一次归属就开出仗来", label).isEmpty();
        }
    }

    /**
     * 八个人同时各结算五次击杀。<b>这条是"归属必须长在存储层"的直接证据</b>：
     * 服务层写「读板子 → 加 → 落盘」的话，这里会少涨几条而全链路不报错
     * （内存版是后写覆盖前写，Mongo 版是整档替换互相盖），症状只是"进度条好像少涨了一点"。
     */
    @Test
    @DisplayName("并发结算一条击杀都不许丢：总账与每个人的账都要精确（内存与 Mongo 同一条）")
    void concurrentKillsAreNotLostOnBothStores() throws Exception {
        final int threads = 8;
        final int each = 5;
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));
            long baseline = store.findLatest().orElseThrow().totalKills();

            ExecutorService pool = Executors.newFixedThreadPool(threads);
            try {
                // 起跑线必须是 CountDownLatch(1)：latch 的初值是"要 countDown 几次才放行"，
                // 写成 (threads) 又只 countDown 一次，八条线程会永远等在起跑线上 ——
                // 表现为 Future.get 超时且任务一条日志都不打，看着像实现死锁，其实是用例写错（本轮真踩过）
                CountDownLatch startLine = new CountDownLatch(1);
                List<Future<Void>> futures = new ArrayList<>();
                for (int t = 0; t < threads; t++) {
                    final String playerId = "C" + t;
                    futures.add(pool.submit(() -> {
                        startLine.await();
                        for (int i = 0; i < each; i++) {
                            store.recordKills("n1", playerId, 1L, T0 + MINUTE);
                        }
                        return null;
                    }));
                }
                startLine.countDown();
                for (Future<Void> f : futures) {
                    f.get(20, TimeUnit.SECONDS);
                }
            } finally {
                pool.shutdownNow();
            }

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.totalKills())
                    .as("%s 少了就是读-改-写没进同一个临界区（丢的那几条不会有任何地方报错）", label)
                    .isEqualTo(baseline + (long) threads * each);
            for (int t = 0; t < threads; t++) {
                assertThat(back.killsBy("C" + t))
                        .as("%s 第 %d 个人的个人账被并发挤掉了（全服总数对不上个人账，赛季分就会发错人）", label, t)
                        .isEqualTo(each);
            }
        }
    }

    // ---------- 建档与落盘 ----------

    @Test
    @DisplayName("insertIfAbsent 只认第一个赢家：第二份同开场的档不许盖掉第一份")
    void insertIfAbsentKeepsTheFirstBoardOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            WarScoreBoard first = richBoard(T0);
            assertThat(store.insertIfAbsent(first))
                    .as("%s 首次建档应当成功", label).isTrue();

            WarScoreBoard rival = new WarScoreBoard(rules.rules(), T0);
            rival.registerNation("n9");
            rival.recordKill("n9", 1L);
            assertThat(store.insertIfAbsent(rival))
                    .as("%s 同一场（同 startedAt）第二次建档必须返回 false，而不是静默插出第二份", label)
                    .isFalse();

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.totalKills())
                    .as("%s 输家那份不许留下任何痕迹（击杀还是第一份的 60120）", label)
                    .isEqualTo(60_120L);
            assertThat(back.registeredNations()).doesNotContain("n9");
        }
    }

    @Test
    @DisplayName("没建过档就 save 必须响亮拒绝：静默插入会插出两份各自算各自的积分")
    void saveBeforeInsertFailsLoudlyOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            WarScoreBoard board = richBoard(T0);
            assertThatThrownBy(() -> store.save(board))
                    .as("%s 走错方法的后果必须当场响，而不是变成两份平行档", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("建档请走 insertIfAbsent");
            assertThat(store.findLatest())
                    .as("%s 被拒的那一次不许留下半个写入", label).isEmpty();
        }
    }

    @Test
    @DisplayName("findLatest 按 startedAt 取最近一场，而不是按落盘顺序取最后一条")
    void findLatestPicksNewestStartedNotLastInsertedOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            // 先建「新」的一场，再补档「旧」的一场（结算迟到、运维补录都可能造成这个顺序）
            store.insertIfAbsent(richBoard(T0 + 20 * MINUTE));
            store.insertIfAbsent(richBoard(T0 + 10 * MINUTE));

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.startedAt())
                    .as("%s 内存版按插入顺序取末条、Mongo 按 startedAt 排序 —— 不钉住就会 dev 全绿而生产给出另一场", label)
                    .isEqualTo(T0 + 20 * MINUTE);
        }
    }

    @Test
    @DisplayName("save 绑定读取版本：两套实现都拒绝后写的旧副本，保留最新积分")
    void staleSaveIsRejectedOnBothStores() {
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfAbsent(richBoard(T0));

            WarScoreBoard stale = store.findLatest().orElseThrow();
            WarScoreBoard fresh = store.findLatest().orElseThrow();
            fresh.recordKill("n1", 1_000L);
            store.save(fresh);
            assertThatThrownBy(() -> store.save(stale)).isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("版本冲突");

            WarScoreBoard back = store.findLatest().orElseThrow();
            assertThat(back.totalKills())
                    .as("%s 旧副本被拒后，刚才写入的一千击杀必须保留", label)
                    .isEqualTo(61_120L);
            fresh.recordKill("n1", 1L);
            store.save(fresh); // 同一成功保存对象已绑定新版本，可以继续保存。
            assertThat(store.findLatest().orElseThrow().totalKills()).isEqualTo(61_121L);
        }
    }

    @Test
    @DisplayName("COMBAT夺下最后一关后同War快照转移关卡并进入Siege，重放不重复加建筑分")
    void combatGateCaptureTransfersOwnershipAndStartsSiegeOnBothStores() {
        for(WarStore store:bothStores()) {
            String label=store.getClass().getSimpleName();
            var board=pair(T0,"n1","n2");
            for(int i=1;i<rules.rules().gateCount();i++)board.captureGate("n1","gate_"+i);
            String gateId="gate_"+rules.rules().gateCount();board.captureGate("n2",gateId);
            assertThat(store.insertIfNoneActive(board)).isTrue();
            var reservation=store.reserveBattle(gateId,1,"battle-gate-capture",T0+100L,
                    List.of(new WarScoreBoard.BattleMember("P1","n1",7L))).orElseThrow();
            var event=store.findByStartedAt(T0).orElseThrow()
                    .freezeReservedBattleEvent(reservation.operationId(),java.util.Map.of("P1",0L));
            assertThat(store.recordBattleEvent(event)).isEqualTo(event);

            store.captureGateForBattle(reservation,"n1","n2");
            var captured=store.findByStartedAt(T0).orElseThrow();
            assertThat(captured.phase()).as("%s 最后一关由COMBAT获胜方取得后应启动Siege",label)
                    .isEqualTo(WarScoreBoard.Phase.SIEGE);
            assertThat(captured.gateCount("n1")).isEqualTo(rules.rules().gateCount());
            assertThat(captured.gateCount("n2")).isZero();
            long score=captured.toSnapshot().nations().stream().filter(row->row.nationId().equals("n1"))
                    .findFirst().orElseThrow().score().buildingScore();
            assertThat(score).isEqualTo(rules.rules().buildingScorePerCapture()*rules.rules().gateCount());

            store.captureGateForBattle(reservation,"n1","n2");
            var replay=store.findByStartedAt(T0).orElseThrow();
            assertThat(replay.toSnapshot()).isEqualTo(captured.toSnapshot());
            assertThat(store.completeBattleOperation(T0,reservation.operationId())).isTrue();
            var released=store.findByStartedAt(T0).orElseThrow();
            store.captureGateForBattle(reservation,"n1","n2");
            assertThat(store.findByStartedAt(T0).orElseThrow().toSnapshot()).isEqualTo(released.toSnapshot());

            var secondReservation=store.reserveBattle(gateId,2,"battle-gate-capture-next",T0+200L,
                    List.of(new WarScoreBoard.BattleMember("P1","n1",2L))).orElseThrow();
            var secondEvent=store.findByStartedAt(T0).orElseThrow()
                    .freezeReservedBattleEvent(secondReservation.operationId(),java.util.Map.of("P1",0L));
            assertThat(store.recordBattleEvent(secondEvent)).isEqualTo(secondEvent);
            store.captureGateForBattle(secondReservation,"n1","n1");
            assertThat(store.completeBattleOperation(T0,secondReservation.operationId())).isTrue();
            var next=store.findByStartedAt(T0).orElseThrow();
            assertThat(next.battleEvent(gateId).sequence()).isEqualTo(2L);
            assertThat(next.totalKills()).isEqualTo(9L);
            assertThat(next.toSnapshot().nations().stream().filter(row->row.nationId().equals("n1"))
                    .findFirst().orElseThrow().score().buildingScore()).isEqualTo(score);
        }
    }

    @Test
    @DisplayName("攻击方胜利的王城COMBAT在内存与Mongo同一War快照记入持有时点且可精确重放")
    void combatCapitalCapturePersistsAndReplaysOnBothStores() {
        for(WarStore store:bothStores()) {
            var board=siegePair(T0,"n1","n2");
            assertThat(store.insertIfNoneActive(board)).isTrue();
            long happenedAt=T0+MINUTE+123L;
            var reservation=store.reserveBattle("capital_center",1,"battle-capital-capture",happenedAt,
                    List.of(new WarScoreBoard.BattleMember("P1","n1",7L))).orElseThrow();
            var event=store.findByStartedAt(T0).orElseThrow()
                    .freezeReservedBattleEvent(reservation.operationId(),java.util.Map.of("P1",0L));
            assertThat(store.recordBattleEvent(event)).isEqualTo(event);
            long priorBuildingScore=store.findByStartedAt(T0).orElseThrow().toSnapshot().nations().stream()
                    .filter(row->row.nationId().equals("n1")).findFirst().orElseThrow().score().buildingScore();

            store.captureCapitalForBattle(reservation,"n1");
            var captured=store.findByStartedAt(T0).orElseThrow();
            assertThat(captured.phase()).isEqualTo(WarScoreBoard.Phase.SIEGE);
            assertThat(captured.capitalHolder()).isEqualTo("n1");
            assertThat(captured.toSnapshot().capitalHeldSince()).isEqualTo(happenedAt);
            assertThat(captured.toSnapshot().nations().stream().filter(row->row.nationId().equals("n1"))
                    .findFirst().orElseThrow().score().buildingScore())
                    .isEqualTo(priorBuildingScore+rules.rules().buildingScorePerCapture());

            store.captureCapitalForBattle(reservation,"n1");
            assertThat(store.findByStartedAt(T0).orElseThrow().toSnapshot()).isEqualTo(captured.toSnapshot());
            assertThat(store.completeBattleOperation(T0,reservation.operationId())).isTrue();
            var released=store.findByStartedAt(T0).orElseThrow();
            store.captureCapitalForBattle(reservation,"n1");
            assertThat(store.findByStartedAt(T0).orElseThrow().toSnapshot()).isEqualTo(released.toSnapshot());
        }
    }

    @Test
    @DisplayName("Mongo王城归属更新回执丢失：用精确War快照读回确认且不重复累计")
    void mongoCapitalCaptureAcknowledgementLossIsRecovered() {
        MongoWarStore first=newMongoStore();
        assertThat(first.insertIfNoneActive(siegePair(T0,"n1","n2"))).isTrue();
        long happenedAt=T0+MINUTE+123L;
        var reservation=first.reserveBattle("capital_center",1,"battle-capital-lost-ack",happenedAt,
                List.of(new WarScoreBoard.BattleMember("P1","n1",7L))).orElseThrow();
        var event=first.findByStartedAt(T0).orElseThrow()
                .freezeReservedBattleEvent(reservation.operationId(),java.util.Map.of("P1",0L));
        assertThat(first.recordBattleEvent(event)).isEqualTo(event);
        MongoTemplate lostAck=spy(db.template());AtomicBoolean failOnce=new AtomicBoolean(true);
        doAnswer(invocation->{Object result=invocation.callRealMethod();
            if(failOnce.compareAndSet(true,false))throw new IllegalStateException("simulated capital ack loss");
            return result;
        }).when(lostAck).updateFirst(any(Query.class),any(UpdateDefinition.class),
                eq(WarDocument.class),eq(WarDocument.COLLECTION));

        assertThatCode(()->new MongoWarStore(lostAck,rules).captureCapitalForBattle(reservation,"n1"))
                .doesNotThrowAnyException();

        var readBack=first.findByStartedAt(T0).orElseThrow();
        assertThat(readBack.capitalHolder()).isEqualTo("n1");
        assertThat(readBack.toSnapshot().capitalHeldSince()).isEqualTo(happenedAt);
        assertThat(readBack.pendingBattleReservation(reservation.operationId())).contains(reservation);
        assertThat(first.completeBattleOperation(T0,reservation.operationId())).isTrue();
    }

    @Test
    @DisplayName("结算胜者在内存与Mongo上都跟随最终王城持有国，不跟随更高总分")
    void capitalHolderWinsOnBothStoresDespiteLowerScore() {
        long duration=rules.rules().durationMillis();
        for(WarStore store:bothStores()) {
            var board=siegePair(T0,"n1","n2");
            for(int i=1;i<=board.rules().gateCount();i++)board.captureGate("n2","gate_"+i);
            board.recordKill("n1",10_000L);
            board.captureCapital("n2",T0+duration-1L);
            assertThat(store.insertIfNoneActive(board)).isTrue();

            var settlement=store.settleIfExpired(T0+duration).orElseThrow();

            assertThat(settlement.result().scores().get("n1").total())
                    .isGreaterThan(settlement.result().scores().get("n2").total());
            assertThat(settlement.result().winnerId()).isEqualTo("n2");
        }
    }

    @Test
    @DisplayName("COMBAT首次攻占空关卡也能准确记分并在最后一关进入Siege")
    void combatCapturesUnownedFinalGateOnBothStores() {
        for(WarStore store:bothStores()) {
            var board=pair(T0,"n1","n2");
            for(int i=1;i<rules.rules().gateCount();i++)board.captureGate("n1","gate_"+i);
            String lastGate="gate_"+rules.rules().gateCount();
            assertThat(store.insertIfNoneActive(board)).isTrue();
            var reservation=store.reserveBattle(lastGate,1,"battle-unowned-gate",T0+200L,
                    List.of(new WarScoreBoard.BattleMember("P1","n1",3L))).orElseThrow();
            var event=store.findByStartedAt(T0).orElseThrow()
                    .freezeReservedBattleEvent(reservation.operationId(),java.util.Map.of("P1",0L));
            assertThat(store.recordBattleEvent(event)).isEqualTo(event);

            store.captureGateForBattle(reservation,"n1",null);
            var captured=store.findByStartedAt(T0).orElseThrow();
            assertThat(captured.phase()).isEqualTo(WarScoreBoard.Phase.SIEGE);
            assertThat(captured.gateOwnerOf(lastGate)).isEqualTo("n1");
            assertThat(captured.gateCount("n1")).isEqualTo(rules.rules().gateCount());
        }
    }

    // ---------- 夹具 ----------

    private List<WarStore> bothStores() {
        requireMongo();
        return List.of(new InMemoryWarStore(rules), newMongoStore());
    }

    private static MongoWarStore newMongoStore() {
        requireMongo();
        return new MongoWarStore(db.template(), rules);
    }

    private static void requireMongo() {
        assertThat(db).as("真实 MongoDB 必须可用，未连接不能把等价判据记为通过：%s", TestMongo.uri())
                .isNotNull();
    }

    /** 只登记两国的最小一档（冷却那一族只读 {@code nations} 与 {@code startedAt}，不需要别的状态）。 */
    private static WarScoreBoard pair(long startedAt, String nationA, String nationB) {
        WarScoreBoard board = new WarScoreBoard(rules.rules(), startedAt);
        board.registerNation(nationA);
        board.registerNation(nationB);
        return board;
    }

    /** 到点/历史归属夹具需要一场真正进入围城的仗，筹备不消耗这 90 分钟。 */
    private static WarScoreBoard siegePair(long startedAt, String nationA, String nationB) {
        WarScoreBoard board = pair(startedAt, nationA, nationB);
        for (int i = 1; i <= board.rules().gateCount(); i++) {
            board.captureGate(nationA, "gate_" + i);
        }
        board.beginSiege(startedAt);
        return board;
    }

    @Test
    @DisplayName("#754 过期即视为没在打：按时间过了期的仗不再收击杀，而板子仍是 SIEGE（结算与发奖留给下一次读）")
    void killsAfterExpiryAreRejectedOnBothStores() {
        long duration = rules.rules().durationMillis();
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));

            // ① 到期前一刻：照收 —— 别把边界划早（`dueToSettle` 用的是 `>=`）
            assertThat(store.recordKills("n1", "P1", 7L, T0 + duration - 1_000L))
                    .as("%s 到期之前照收", label).isEqualTo(WarStore.KillResult.APPLIED);

            // ② 正好到点：不再进账，且板子一字未动
            String atExpiry = describe(store.findLatest().orElseThrow());
            assertThat(store.recordKills("n1", "P1", 999L, T0 + duration))
                    .as("%s 到点那一刻起就不再进账（修之前这里会照记，直到有人读面板才定格）", label)
                    .isEqualTo(WarStore.KillResult.EXPIRED);
            assertThat(describe(store.findLatest().orElseThrow()))
                    .as("%s 被拒的那一笔不许留下任何痕迹（国家分、全服进度、个人账三样都不动）", label)
                    .isEqualTo(atExpiry);

            // ③ 板子仍是 SIEGE：结算与发奖只挂在下一次读面板那一个触发点上（本笔刻意不加第二个触发点）
            assertThat(store.findLatest().orElseThrow().phase())
                    .as("%s 过期不等于已结算：那场仗仍由下一次读面板来结", label)
                    .isEqualTo(WarScoreBoard.Phase.SIEGE);

            // ④ 再过很久也一样（不是只挡一分钟）
            assertThat(store.recordKills("n1", "P1", 1L, T0 + duration + 5L * duration))
                    .as("%s 过期之后一直拒", label).isEqualTo(WarStore.KillResult.EXPIRED);

            // ⑤ 到点之后读一次面板把它结掉：结算结果里**不含**那两笔被拒的击杀
            WarStore.Settlement settled = store.settleIfExpired(T0 + duration + 5L * duration).orElseThrow();
            assertThat(settled.settledNow()).as("%s 这一次读把它结掉了", label).isTrue();
            assertThat(settled.board().killsBy("P1"))
                    .as("%s 被拒的 999 与 1 都不该出现在终局里（夹具里 P1 原本 60000）", label)
                    .isEqualTo(60_000L + 7L);
        }
    }
    @Test
    @DisplayName("settleIfExpired 把内核那一份 Result 带出来：有胜者时是那一国，且与 settledNow 互为条件")
    void settlementCarriesTheKernelResultOnBothStores() {
        long duration = rules.rules().durationMillis();
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            // n1 占城且 60000 击杀、n2 只有 120 击杀 ⇒ n1 必然是胜者（不是平分那一支）
            store.insertIfNoneActive(richBoard(T0));

            WarStore.Settlement notYet = store.settleIfExpired(T0 + duration - 1_000L).orElseThrow();
            assertThat(notYet.result())
                    .as("%s 没有结掉这一场就没有终局：带出一份 Result 等于造出「没结算却已有胜负」这种假状态", label)
                    .isNull();

            WarStore.Settlement at = store.settleIfExpired(T0 + duration).orElseThrow();
            assertThat(at.settledNow()).as("%s 到点那一次报 true", label).isTrue();
            assertThat(at.result())
                    .as("%s settledNow=true 却没带 Result：内核 settle() 只有一次机会算出 winnerId，" +
                            "带不出来的话发奖那一侧就只剩两条错路（再调一次 settle 撞护栏，或自己比一遍积分）", label)
                    .isNotNull();
            assertThat(at.result().winnerId())
                    .as("%s 胜者是积分高的那一国 —— Result 从这一格起有了消费者（#753 剩下的那一半）", label)
                    .isEqualTo("n1");
            assertThat(at.result().totalKills())
                    .as("%s Result 里的全服击杀与板子现读的一致（两份数字不该来自两次遍历）", label)
                    .isEqualTo(store.findLatest().orElseThrow().totalKills());

            // 再读一次：旗标 false，Result 也必须 null —— 发奖只挂在第一次那一次转换上
            WarStore.Settlement again = store.settleIfExpired(T0 + duration + 60_000L).orElseThrow();
            assertThat(again.settledNow()).as("%s 第二次读旗标为 false", label).isFalse();
            assertThat(again.result())
                    .as("%s 第二次读不许再带出一份终局：赛季分是累加语义，带出来就有人可能再发一遍", label)
                    .isNull();
        }
    }

    /**
     * 平分时内核给 null，存储层必须原样带出来（发奖那一侧怎么用它，见
     * {@code RankEndpointTest#tiedWarPaysNoWinnerBonus}）。这里钉的是「存储层不替玩家挑赢家」。
     */
    @Test
    @DisplayName("平分那一场在两套实现上 winnerId 都是 null，而终局积分两份都还在")
    void tiedSettlementCarriesNullWinnerOnBothStores() {
        long duration = rules.rules().durationMillis();
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            WarScoreBoard board = new WarScoreBoard(rules.rules(), T0, "n1");
            board.registerNation("n1");
            board.registerNation("n2");
            for (int i = 1; i <= board.rules().gateCount(); i++) {
                board.captureGate("n1", "gate_" + i);
            }
            board.beginSiege(T0);
            board.recordKill("n1", "P1", 500L);
            board.recordKill("n2", "P2", 700L);   // n1 四关建筑分 200，两边总分相同
            store.insertIfNoneActive(board);

            WarStore.Settlement at = store.settleIfExpired(T0 + duration).orElseThrow();
            assertThat(at.result().winnerId())
                    .as("%s 同分时存储层不得自己补一个赢家出来", label).isNull();
            assertThat(at.result().scores()).as("%s 但两份终局积分仍然都在（面板要画）", label)
                    .hasSize(2);
        }
    }
    /**
     * 一份把九项状态都填过的板子（数值全用真实配置的增量，便于把断言写成具体数字）。
     *
     * <p>积分与击杀刻意各不相等、疲劳刻意一个到顶一个没到顶、领取名单刻意两个人 ——
     * 三项对称的值会让「读串了行」这类错误看不见。
     */
    @Test
    @DisplayName("疲劳累积口：两套存储上同一条 —— 按系数入账、夹在配置上限、非参战方与无仗都不记、0/0 直接跳过")
    void fatigueAccumulatesOnBothStores() {
        long perMarch = rules.rules().fatiguePerMarch();
        long perWounded = rules.rules().fatiguePerWounded();
        long max = rules.rules().fatigueMax();
        for (WarStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.insertIfNoneActive(richBoard(T0));

            // ① 按系数入账：0 行军 + 5 伤兵 ⇒ 5 × perWounded（伤兵那一项在这里被证明）
            //    取 5 而不是更大的数：夹具的 P1 已经有 80 点疲劳（见 richBoard），
            //    而夹顶的证明在 ②，这里要的是**加法本身**
            assertThat(store.addFatigue("n1", "P1", 0L, 5L))
                    .as("%s 参战方的人：记上了", label).isEqualTo(WarStore.FatigueResult.APPLIED);
            assertThat(store.findLatest().orElseThrow().fatigueOf("P1"))
                    .as("%s 伤兵按系数入账（夹具的 P1 起点 80 = 15×5 + 5×1，见 richBoard）", label)
                    .isEqualTo(80L + 5L * perWounded);

            // ② 行军那一项 + 夹顶：再加一大笔，值必须夹在疲劳上限
            assertThat(store.addFatigue("n1", "P1", 1_000L, 0L))
                    .as("%s 行军也能记", label).isEqualTo(WarStore.FatigueResult.APPLIED);
            assertThat(store.findLatest().orElseThrow().fatigueOf("P1"))
                    .as("%s 超过上限就夹住（内核 clamp），不是无限涨", label).isEqualTo(max);
            assertThat(perMarch).as("夹具前提：这一笔确实足以顶到上限").isPositive();

            // ③ 非参战方：不吃国战疲劳（那道闸只挡参战的人）
            assertThat(store.addFatigue("n_outside", "P9", 1L, 0L))
                    .as("%s 没参战的国家：不作数", label)
                    .isEqualTo(WarStore.FatigueResult.NOT_PARTICIPANT);
            assertThat(store.findLatest().orElseThrow().fatigueOf("P9"))
                    .as("%s 连一笔都不该落下", label).isZero();

            // ④ 两项都是 0：连读都不做，直接跳过（不付一次重建板子的代价）
            assertThat(store.addFatigue("n1", "P1", 0L, 0L))
                    .as("%s 0/0 ⇒ SKIPPED", label).isEqualTo(WarStore.FatigueResult.SKIPPED);

            // ⑤ 仗打完之后：没有活着的仗就不记（疲劳与积分同寿，跟这一场走）
            long duration = rules.rules().durationMillis();
            store.settleIfExpired(T0 + duration).orElseThrow();
            assertThat(store.addFatigue("n1", "P1", 5L, 0L))
                    .as("%s 结算之后不再累积", label).isEqualTo(WarStore.FatigueResult.NO_ACTIVE_WAR);
        }
    }
    @Test
    @DisplayName("March ID 回执与疲劳同档：重放、不同玩家、不同 ID 与副本隔离")
    void marchFatigueIsAppliedExactlyOnceOnBothStores() {
        long perMarch = rules.rules().fatiguePerMarch();
        for (WarStore store : bothStores()) {
            store.insertIfAbsent(pair(T0, "n1", "n2"));
            assertThat(store.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                    .isEqualTo(WarStore.FatigueResult.APPLIED);
            assertThat(store.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                    .isEqualTo(WarStore.FatigueResult.APPLIED);
            assertThat(store.addMarchFatigueOnce("m2", "n1", "P1", T0 + 2L))
                    .isEqualTo(WarStore.FatigueResult.APPLIED);
            assertThat(store.addMarchFatigueOnce("m3", "n2", "P2", T0 + 3L))
                    .isEqualTo(WarStore.FatigueResult.APPLIED);
            WarScoreBoard board = store.findLatest().orElseThrow();
            assertThat(board.fatigueOf("P1")).isEqualTo(2L * perMarch);
            assertThat(board.fatigueOf("P2")).isEqualTo(perMarch);
            assertThat(board.toSnapshot().marchFatigueReceipts()).hasSize(3);
            assertThatThrownBy(() -> board.toSnapshot().marchFatigueReceipts().clear())
                    .isInstanceOf(UnsupportedOperationException.class);
            board.addMarchFatigueOnce(new WarScoreBoard.MarchFatigueReceipt("unwritten", "n1", "P1", T0 + 4L));
            assertThat(store.findLatest().orElseThrow().marchFatigueReceipt("unwritten")).isNull();
        }
    }

    @Test
    @DisplayName("非法键与同 ID 不同身份拒绝，不能变更疲劳或回执")
    void badMarchFatigueIdentityIsRejectedOnBothStores() {
        for (WarStore store : bothStores()) {
            store.insertIfAbsent(pair(T0, "n1", "n2"));
            for (String invalid : new String[]{null, "", " "}) {
                assertThatThrownBy(() -> store.addMarchFatigueOnce(invalid, "n1", "P1", T0))
                        .isInstanceOf(IllegalArgumentException.class);
                assertThatThrownBy(() -> store.addMarchFatigueOnce("m1", "n1", invalid, T0))
                        .isInstanceOf(IllegalArgumentException.class);
            }
            assertThatThrownBy(() -> store.addMarchFatigueOnce("m1", "n1", "P1", -1L))
                    .isInstanceOf(IllegalArgumentException.class);
            store.addMarchFatigueOnce("m1", "n1", "P1", T0);
            assertThatThrownBy(() -> store.addMarchFatigueOnce("m1", "n1", "P2", T0))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> store.addMarchFatigueOnce("m1", "n2", "P1", T0))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> store.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThat(store.findLatest().orElseThrow().fatigueOf("P1"))
                    .isEqualTo(rules.rules().fatiguePerMarch());
            assertThat(store.findLatest().orElseThrow().toSnapshot().marchFatigueReceipts()).hasSize(1);
        }
    }

    @Test
    @DisplayName("恢复按原始出发时间选战役：未开战、过期、不参战及新战役均不能错期入账")
    void marchFatigueRecoveryCannotChargeAFutureWarOnBothStores() {
        long duration = rules.rules().durationMillis();
        for (WarStore store : bothStores()) {
            assertThat(store.addMarchFatigueOnce("before", "n1", "P1", T0 - 1L))
                    .isEqualTo(WarStore.FatigueResult.NO_ACTIVE_WAR);
            store.insertIfAbsent(siegePair(T0, "n1", "n2"));
            assertThat(store.addMarchFatigueOnce("before", "n1", "P1", T0 - 1L))
                    .isEqualTo(WarStore.FatigueResult.NO_ACTIVE_WAR);
            assertThat(store.addMarchFatigueOnce("outside", null, "P1", T0 + 1L))
                    .isEqualTo(WarStore.FatigueResult.NOT_PARTICIPANT);
            assertThat(store.addMarchFatigueOnce("unregistered", "n9", "P1", T0 + 1L))
                    .isEqualTo(WarStore.FatigueResult.NOT_PARTICIPANT);
            assertThat(store.addMarchFatigueOnce("expired", "n1", "P1", T0 + duration))
                    .isEqualTo(WarStore.FatigueResult.NO_ACTIVE_WAR);
            store.addMarchFatigueOnce("original", "n1", "P1", T0 + 1L);
            store.settleIfExpired(T0 + duration);
            store.insertIfNoneActive(pair(T0 + duration + 10L, "n1", "n2"));
            assertThat(store.addMarchFatigueOnce("original", "n1", "P1", T0 + 1L))
                    .isEqualTo(WarStore.FatigueResult.APPLIED);
            assertThat(store.addMarchFatigueOnce("late-unrecorded", "n1", "P1", T0 + 2L))
                    .isEqualTo(WarStore.FatigueResult.NO_ACTIVE_WAR);
            assertThat(store.addMarchFatigueOnce("expired", "n1", "P1", T0 + duration))
                    .isEqualTo(WarStore.FatigueResult.NO_ACTIVE_WAR);
            assertThat(store.findLatest().orElseThrow().fatigueOf("P1")).isZero();
            assertThat(store.findLatest().orElseThrow().toSnapshot().marchFatigueReceipts()).isEmpty();
        }
    }

    @Test
    @DisplayName("新回执使旧副本保存失败；一般更新及结算必须完整保留回执")
    void ordinaryWarWritesCannotEraseMarchReceiptsOnBothStores() {
        for (WarStore store : bothStores()) {
            store.insertIfAbsent(richBoard(T0));
            WarScoreBoard stale = store.findLatest().orElseThrow();
            store.addMarchFatigueOnce("m1", "n1", "P3", T0 + 1L);
            assertThatThrownBy(() -> store.save(stale)).isInstanceOf(IllegalStateException.class);
            store.recordKills("n1", "P3", 7L, T0 + 2L);
            store.addFatigue("n1", "P3", 0L, 2L);
            assertThat(store.claimServerGoal("P3", T0 + 1L)).isEqualTo(WarStore.GoalClaimResult.CLAIMED);
            store.settleIfExpired(T0 + rules.rules().durationMillis());
            WarScoreBoard board = store.findLatest().orElseThrow();
            assertThat(board.marchFatigueReceipt("m1"))
                    .isEqualTo(new WarScoreBoard.MarchFatigueReceipt("m1", "n1", "P3", T0 + 1L));
            assertThat(board.fatigueOf("P3")).isEqualTo(rules.rules().fatiguePerMarch()
                    + 2L * rules.rules().fatiguePerWounded());
            assertThat(board.killsBy("P3")).isEqualTo(7L);
            assertThat(board.goalClaimedBy("P3")).isTrue();
            assertThat(store.addMarchFatigueOnce("m1", "n1", "P3", T0 + 1L))
                    .isEqualTo(WarStore.FatigueResult.APPLIED);
        }
    }

    @Test
    @DisplayName("真实 Mongo 跨仓储实例保存旧副本不能抹回执，重建仓储后重放仍只一笔")
    void staleMongoInstanceCannotEraseReceipts() {
        MongoWarStore first = newMongoStore();
        MongoWarStore second = newMongoStore();
        first.insertIfAbsent(pair(T0, "n1", "n2"));
        WarScoreBoard stale = first.findLatest().orElseThrow();
        second.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L);
        stale.recordKill("n1", 100L);
        assertThatThrownBy(() -> first.save(stale)).isInstanceOf(IllegalStateException.class);
        MongoWarStore reopened = newMongoStore();
        assertThat(reopened.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                .isEqualTo(WarStore.FatigueResult.APPLIED);
        assertThat(reopened.findLatest().orElseThrow().fatigueOf("P1"))
                .isEqualTo(rules.rules().fatiguePerMarch());
        assertThat(reopened.findLatest().orElseThrow().totalKills()).isZero();
        assertThat(reopened.findLatest().orElseThrow().toSnapshot().marchFatigueReceipts()).hasSize(1);
    }

    @Test
    @DisplayName("真实 Mongo 多实例同 ID 同读旧版本：CAS 输家重读后不得再次累加")
    void concurrentMongoMarchReceiptIsAppliedOnce() throws Exception {
        MongoWarStore first = newMongoStore();
        first.insertIfAbsent(pair(T0, "n1", "n2"));
        MongoTemplate delayed = spy(db.template());
        CountDownLatch attempted = new CountDownLatch(1);
        CountDownLatch resume = new CountDownLatch(1);
        AtomicBoolean holdFirst = new AtomicBoolean(true);
        doAnswer(invocation -> {
            if (holdFirst.compareAndSet(true, false)) {
                attempted.countDown();
                assertThat(resume.await(10L, TimeUnit.SECONDS)).isTrue();
            }
            return invocation.callRealMethod();
        }).when(delayed).updateFirst(any(Query.class), any(UpdateDefinition.class),
                eq(WarDocument.class), eq(WarDocument.COLLECTION));
        MongoWarStore second = new MongoWarStore(delayed, rules);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<WarStore.FatigueResult> pending = pool.submit(
                    () -> second.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L));
            assertThat(attempted.await(10L, TimeUnit.SECONDS)).isTrue();
            assertThat(first.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                    .isEqualTo(WarStore.FatigueResult.APPLIED);
            resume.countDown();
            assertThat(pending.get(10L, TimeUnit.SECONDS)).isEqualTo(WarStore.FatigueResult.APPLIED);
            assertThat(first.findLatest().orElseThrow().fatigueOf("P1"))
                    .isEqualTo(rules.rules().fatiguePerMarch());
            assertThat(first.findLatest().orElseThrow().toSnapshot().marchFatigueReceipts()).hasSize(1);
        } finally {
            resume.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    @DisplayName("真实 Mongo 一般写口与回执同读旧版本：击杀、疲劳、领取、结算各自冲突重算")
    void concurrentOrdinaryMongoWritesPreserveMarchReceipt() throws Exception {
        for (int operation = 0; operation < 4; operation++) {
            MongoWarStore winner = newMongoStore();
            winner.clear();
            winner.insertIfAbsent(richBoard(T0));
            MongoTemplate delayed = spy(db.template());
            CountDownLatch attempted = new CountDownLatch(1);
            CountDownLatch resume = new CountDownLatch(1);
            AtomicBoolean holdFirst = new AtomicBoolean(true);
            doAnswer(invocation -> {
                if (holdFirst.compareAndSet(true, false)) {
                    attempted.countDown();
                    assertThat(resume.await(10L, TimeUnit.SECONDS)).isTrue();
                }
                return invocation.callRealMethod();
            }).when(delayed).updateFirst(any(Query.class), any(UpdateDefinition.class),
                    eq(WarDocument.class), eq(WarDocument.COLLECTION));
            MongoWarStore contender = new MongoWarStore(delayed, rules);
            final int kind = operation;
            ExecutorService pool = Executors.newSingleThreadExecutor();
            try {
                Future<?> pending = pool.submit(() -> {
                    switch (kind) {
                        case 0 -> assertThat(contender.recordKills("n1", "P3", 7L, T0 + 2L))
                                .isEqualTo(WarStore.KillResult.APPLIED);
                        case 1 -> assertThat(contender.addFatigue("n1", "P3", 0L, 2L))
                                .isEqualTo(WarStore.FatigueResult.APPLIED);
                        case 2 -> assertThat(contender.claimServerGoal("P3", T0 + 1L))
                                .isEqualTo(WarStore.GoalClaimResult.CLAIMED);
                        case 3 -> assertThat(contender.settleIfExpired(
                                T0 + rules.rules().durationMillis()).orElseThrow().settledNow()).isTrue();
                        default -> throw new AssertionError("unknown operation");
                    }
                });
                assertThat(attempted.await(10L, TimeUnit.SECONDS)).isTrue();
                winner.addMarchFatigueOnce("m1", "n1", "P3", T0 + 1L);
                resume.countDown();
                pending.get(10L, TimeUnit.SECONDS);
                WarScoreBoard board = winner.findLatest().orElseThrow();
                assertThat(board.marchFatigueReceipt("m1")).isNotNull();
                assertThat(board.toSnapshot().marchFatigueReceipts()).hasSize(1);
                assertThat(board.fatigueOf("P3")).isEqualTo(rules.rules().fatiguePerMarch()
                        + (kind == 1 ? 2L * rules.rules().fatiguePerWounded() : 0L));
                if (kind == 0) {
                    assertThat(board.killsBy("P3")).isEqualTo(7L);
                } else if (kind == 2) {
                    assertThat(board.goalClaimedBy("P3")).isTrue();
                } else if (kind == 3) {
                    assertThat(board.phase()).isEqualTo(WarScoreBoard.Phase.SETTLED);
                }
            } finally {
                resume.countDown();
                pool.shutdownNow();
            }
        }
    }

    @Test
    @DisplayName("真实 Mongo 更新成功响应丢失：读取同档回执确认，之后重放不重加")
    void mongoMarchFatigueWriteAcknowledgementLossIsRecovered() {
        MongoWarStore first = newMongoStore();
        first.insertIfAbsent(pair(T0, "n1", "n2"));
        MongoTemplate lostAck = spy(db.template());
        AtomicBoolean failOnce = new AtomicBoolean(true);
        doAnswer(invocation -> {
            Object result = invocation.callRealMethod();
            if (failOnce.compareAndSet(true, false)) {
                throw new IllegalStateException("simulated acknowledgement loss");
            }
            return result;
        }).when(lostAck).updateFirst(any(Query.class), any(UpdateDefinition.class),
                eq(WarDocument.class), eq(WarDocument.COLLECTION));
        MongoWarStore uncertain = new MongoWarStore(lostAck, rules);
        assertThat(uncertain.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                .isEqualTo(WarStore.FatigueResult.APPLIED);
        assertThat(first.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                .isEqualTo(WarStore.FatigueResult.APPLIED);
        assertThat(first.findLatest().orElseThrow().fatigueOf("P1"))
                .isEqualTo(rules.rules().fatiguePerMarch());
        assertThat(first.findLatest().orElseThrow().toSnapshot().marchFatigueReceipts()).hasSize(1);
    }

    @Test
    @DisplayName("真实 Mongo 更新未执行：不能假报确认，保留失败给调用方随后安全重放")
    void failedMongoMarchFatigueWriteIsNotReportedAsApplied() {
        MongoWarStore first = newMongoStore();
        first.insertIfAbsent(pair(T0, "n1", "n2"));
        MongoTemplate failed = spy(db.template());
        doAnswer(invocation -> {
            throw new IllegalStateException("simulated failure before write");
        }).when(failed).updateFirst(any(Query.class), any(UpdateDefinition.class),
                eq(WarDocument.class), eq(WarDocument.COLLECTION));
        MongoWarStore uncertain = new MongoWarStore(failed, rules);
        assertThatThrownBy(() -> uncertain.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("before write");
        assertThat(first.findLatest().orElseThrow().fatigueOf("P1")).isZero();
        assertThat(first.findLatest().orElseThrow().marchFatigueReceipt("m1")).isNull();
        first.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L);
        assertThat(first.findLatest().orElseThrow().fatigueOf("P1"))
                .isEqualTo(rules.rules().fatiguePerMarch());
    }

    @Test
    @DisplayName("真实 Mongo 老文档缺 version 与 March 回执字段：零版本读取并首次 CAS 补齐")
    void legacyMongoWarDocumentDefaultsAndMigrates() {
        MongoWarStore store = newMongoStore();
        store.insertIfAbsent(pair(T0, "n1", "n2"));
        Document raw = db.template().getCollection(WarDocument.COLLECTION)
                .find(new Document("_id", "war_" + T0)).first();
        assertThat(raw).isNotNull();
        raw.remove("version");
        raw.get("state", Document.class).remove("marchFatigueReceipts");
        db.template().getCollection(WarDocument.COLLECTION)
                .replaceOne(new Document("_id", "war_" + T0), raw);
        assertThat(store.findLatest().orElseThrow().toSnapshot().marchFatigueReceipts()).isEmpty();
        assertThat(store.addMarchFatigueOnce("m1", "n1", "P1", T0 + 1L))
                .isEqualTo(WarStore.FatigueResult.APPLIED);
        Document migrated = db.template().getCollection(WarDocument.COLLECTION)
                .find(new Document("_id", "war_" + T0)).first();
        assertThat(migrated.get("version", Number.class).longValue()).isEqualTo(1L);
        assertThat(newMongoStore().findLatest().orElseThrow().fatigueOf("P1"))
                .isEqualTo(rules.rules().fatiguePerMarch());
        assertThat(newMongoStore().findLatest().orElseThrow().toSnapshot().marchFatigueReceipts()).hasSize(1);
    }

    private static WarScoreBoard richBoard(long startedAt) {
        // 第三个参数是发起国：3b-2 之后它是快照的一部分（发发起加成只认这一项）。
        // 夹具不带它上去，等于「新字段在两套实现上都没被往返过」
        WarScoreBoard board = new WarScoreBoard(rules.rules(), startedAt, "n1");
        board.registerNation("n1");
        board.registerNation("n2");
        for (int i = 1; i <= rules.rules().gateCount(); i++) {
            board.captureGate("n1", "gate_" + i);
        }
        board.beginSiege(startedAt);
        board.captureCapital("n1", startedAt + 7 * MINUTE);
        // 围城后 n2 抢下一关：两国归属都要往返，但这时双方都不足四关，资格须随当前归属重算。
        board.captureGate("n2", "gate_2");
        board.recordKill("n1", "P1", 60_000L);
        board.recordKill("n2", "P2", 120L);
        board.addFatigue("P1", 15L, 5L);   // 15×5 + 5×1 = 80
        board.addFatigue("P2", 25L, 0L);   // 125 → 夹到上限 100
        board.claimServerGoal("P1");
        board.claimServerGoal("P2");
        return board;
    }

    /**
     * 逐字段描述。<b>新增状态字段时必须在这里出现</b>，否则「快照少带一个字段」没人能发现。
     *
     * <p>三条刻意的取舍：
     * <ul>
     *   <li>{@code capitalHeldSince} 不在这里 —— 内核没暴露它，也不该为量具开一个 getter，
     *       由 {@link #occupationStartSurvivesRoundTripOnBothStores} 从行为侧钉住；</li>
     *   <li>领取名单只输出<b>人数</b>：逐个成员要调用 {@code claimServerGoal}，那是写动作
     *       （会把人加进名单），量具不许有副作用。名单成员的正确性由
     *       {@link #goalClaimedListSurvivesRoundTripOnBothStores} 单独钉；</li>
     *   <li>参战方的行序<b>保持原序</b>输出（{@code settle()} 的平分判定依赖它），
     *       而疲劳那几列按固定 key 顺序输出 —— 顺序不是协议的一部分。</li>
     * </ul>
     */
    private static String describe(WarScoreBoard board) {
        StringBuilder b = new StringBuilder();
        b.append(board.startedAt()).append('|').append(board.phase())
                .append('|').append(board.totalKills())
                .append('|').append(board.capitalHolder())
                .append('|').append(board.serverGoalReached())
                // 发起国必须在描述里：它是 3b-2 新加进快照的那一项。少持久化它的症状不是报错，
                // 而是「内存板上明明有、落盘读回来就没了」⇒ 生产上发起方永远领不到发起加成
                .append("|initiator=").append(board.initiatorNationId())
                .append("|nations=");
        for (String nationId : board.registeredNations()) {
            WarScoreBoard.Score score = board.snapshot().get(nationId);
            b.append(nationId).append('=').append(score.occupyScore()).append(',')
                    .append(score.killScore()).append(',').append(score.buildingScore())
                    .append(",gates=").append(board.gateCount(nationId))
                    .append(',').append(board.isQualified(nationId)).append(';');
        }
        b.append("|fatigue=");
        for (String playerId : List.of("P1", "P2", "P3")) {
            b.append(playerId).append('=').append(board.fatigueOf(playerId)).append(',');
        }
        // 每人击杀账（V18 的赛季分输入）。这一列必须在描述里：少持久化它的症状是
        // "全服进度对了、国家分对了，但某个人的赛季榜一动不动" —— 上面任何一列都看不出来
        b.append("|playerKills=");
        for (String playerId : List.of("P1", "P2", "P3", "P9")) {
            b.append(playerId).append('=').append(board.killsBy(playerId)).append(',');
        }
        b.append("|claimedCount=").append(board.serverGoalClaimed())
                .append("|marchReceipts=").append(board.toSnapshot().marchFatigueReceipts());
        return b.toString();
    }

    private static Path locateConfigDir() {
        Path dir = Path.of("").toAbsolutePath();
        while (dir != null) {
            Path candidate = dir.resolve("contract/config");
            if (Files.isDirectory(candidate)) {
                return candidate;
            }
            dir = dir.getParent();
        }
        throw new IllegalStateException("找不到 contract/config 目录");
    }
}
