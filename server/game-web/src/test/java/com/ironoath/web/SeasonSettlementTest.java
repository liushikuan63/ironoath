package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.AdditionalAnswers;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.DayKey;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.model.GlobalCfg;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.web.mail.MailStore;
import com.ironoath.web.season.SeasonBoardStore;
import com.ironoath.core.reward.RewardService;
import com.ironoath.core.season.SeasonSettlement;
import com.ironoath.core.season.SeasonTier;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.SeasonSettleReq;
import com.ironoath.web.dto.generated.SeasonSettleResp;
import com.ironoath.web.season.SeasonLedgerStore;
import com.ironoath.web.store.memory.InMemorySeasonLedger;
import com.ironoath.web.season.SeasonRulesAssembler;
import com.ironoath.web.season.SeasonSettlementService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.store.memory.InMemoryPlayerStore;

/**
 * 职责：B14 §5 结算与 §4 归档的硬验收 —— 幂等、阶段门、按快照、赛季数据不混入主存档。
 * 依赖：Spring Boot Test（真实存档与发放器），但<b>不动上下文里那份 ConfigRegistry</b>。
 *
 * <p><b>为什么每个用例自己 new 一份 {@link SeasonLedgerStore} 与 registry</b>：结算器是有状态的
 * （实时榜、已结算表、归档表都挂在 {@code SeasonSettlement} 上）。共用一份的话，
 * 「重复触发只发一次」这条断言其实吃到的是<b>上一个用例</b>留下的幂等状态 —— 看着绿，什么都没测。
 *
 * <p><b>为什么不在 test profile 里配 SEASON_START_AT</b>：锚点是全服状态，配了「今天开季」
 * 会让同一上下文里所有攻击类用例都落进备战期被禁战拒掉。所以只在需要它的用例里单独装配。
 */
@SpringBootTest
@ActiveProfiles("test")
class SeasonSettlementTest {

    /** 结算里会触发战令的赛季末补发（B24）：归档失败重试也要检验邮件送达 —— 传 null 会让"结算顺手补发"这条路径在测试里被静默跳过。 */
    @org.springframework.beans.factory.annotation.Autowired
    private com.ironoath.web.battlepass.BattlePassService battlePass;

    private static final long DAY = 86_400_000L;
    private static final String SEASON_ID = "season_01";

    @Autowired private com.ironoath.core.lock.PlayerLock playerLock;
    @Autowired private TimeService timeService;
    @Autowired private PlayerRepository players;
    @Autowired private RewardService rewardService;
    @Autowired private IdempotencyStore idempotency;
    @Autowired private PlayerInitService playerInitService;
    @Autowired private MailStore mail;
    /** Bot 合规红线的唯一权威（B11 §七 2：Bot 不占前 N 名奖励坑位）。 */
    @Autowired private com.ironoath.web.bot.BotRegistry bots;

    private SeasonLedgerStore ledger;
    /** 榜与快照的存储。与账本同一条纪律：每个用例自己一份，否则「换个实例」的用例吃到的是别人的榜。 */
    private SeasonBoardStore boards;

    @BeforeEach
    void reset() {
        ((InMemoryPlayerStore) players).clear();
        // 注册表是进程内共享的（Spring 上下文），不清的话本类注册的 Bot 会飘到别的用例里 ——
        // 那条「世界上真的有 Bot 了」的孵化用例会数到它们
        bots.clear();
        // 幂等存储不清：本类的 requestId 都带 UUID，天然不会与历史条目相撞
        ledger = new InMemorySeasonLedger();
        boards = new com.ironoath.web.store.memory.InMemorySeasonBoardStore();
    }

    @ParameterizedTest
    @ValueSource(longs = {700, Long.MAX_VALUE})
    @DisplayName("名额读完再热更：本次用旧版，下一次看到新版，已结算玩家不能改账或补发第二次")
    void reloadBetweenLimitAndPriceKeepsOneSettlementVersion(long nextPrice) throws Exception {
        long start = timeService.serverNow() - 43 * DAY;
        ConfigRegistry live = Mockito.spy(ConfigRegistry.loadFromDirectory(locateConfigDir()));
        live.reload("global", GlobalCfg.class, withSeasonStart(start, 2));
        assertThat(live.longParam("SEASON_COIN_PER_RANK")).isEqualTo(100);
        var table = new ObjectMapper().readTree(withSeasonStart(start, 1));
        for (var row : table.path("rows")) {
            if ("SEASON_COIN_PER_RANK".equals(row.path("id").asText())) {
                ((ObjectNode) row).put("value", nextPrice);
            }
        }
        var published = new AtomicBoolean();
        Runnable reload = () -> {
            if (published.compareAndSet(false, true)) {
                live.reload("global", GlobalCfg.class, table.toString());
            }
        };
        var service = new SeasonSettlementService(live, timeService, new SeasonRulesAssembler(live),
                players, rewardService, ledger, boards, idempotency, bots, battlePass, playerLock);
        String id = player("热更榜首");
        long before = goldOf(id);
        service.report(id, "热更榜首", 8100);
        // 原实现从 live 读，新实现从冻结视图读。两者都在同一字段返回前发布新表。
        reloadAfterLimit(live, reload);
        Mockito.doAnswer(call -> {
            var frozen = Mockito.spy((ConfigRegistry) call.callRealMethod());
            reloadAfterLimit(frozen, reload);
            return frozen;
        }).when(live).readOnlySnapshot();
        assertThat(published).isFalse();
        var first = service.settle(new SeasonSettleReq(req("hot"), 1));
        var original = ledger.find(SEASON_ID, id);
        assertThat(published).isTrue();
        assertThat(live.longParam("SEASON_REWARDED_TOP_N")).isOne();
        assertThat(live.longParam("SEASON_COIN_PER_RANK")).isEqualTo(nextPrice);
        var again = service.settle(new SeasonSettleReq(req("hot-retry"), null));
        var claims = players.findByPlayerId(id).orElseThrow().goldClaims();
        assertThat(original.seasonCoin()).isEqualTo(200);
        assertThat(original.gold()).isEqualTo(100);
        assertThat(original.goldClaimKey()).isEqualTo("season:" + SEASON_ID + ":" + id);
        assertThat(first.distributedSeasonCoin()).isEqualTo(200);
        assertThat(first.distributedGold()).isEqualTo(100);
        assertThat(goldOf(id) - before).isEqualTo(100);
        assertThat(claims).containsOnlyKeys(original.goldClaimKey());
        assertThat(again.distributedSeasonCoin()).isZero();
        assertThat(again.distributedGold()).isZero();
        assertThat(ledger.find(SEASON_ID, id)).isEqualTo(original);
    }

    private static void reloadAfterLimit(ConfigRegistry reading, Runnable reload) {
        Mockito.doAnswer(call -> {
            long limit = (long) call.callRealMethod();
            reload.run();
            return limit;
        }).when(reading).longParam("SEASON_REWARDED_TOP_N");
    }

    @Test
    void invalidTotalCannotEnterSettlementRules() {
        var board = SeasonSettlement.Board.POWER;
        assertThatThrownBy(() -> new SeasonSettlement.Rules(board, 2, 4_000_000_000_000_000_000L, 3))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(new SeasonSettlement.Rules(board, 2, Long.MAX_VALUE / 3, 3).coinPerRank())
                .isEqualTo(Long.MAX_VALUE / 3);
    }

    @ParameterizedTest
    @ValueSource(longs = {1, 2})
    @DisplayName("旧季补领满仓逐笔发信：总额恰好达上限或超过一，原请求能从未入账的第一笔恢复")
    void recoveryAcrossThreeSeasonsHonoursResponseLimit(long tail) {
        long half = Long.MAX_VALUE / 2;
        String id = fullGoldPlayer();
        seedClaim(id, "season_03", half);
        seedClaim(id, "season_02", half);
        seedClaim(id, SEASON_ID, tail);
        var request = new SeasonSettleReq(req("limit"), 1);
        var service = serviceAtDay(177);
        if (tail == 1) {
            var result = service.settle(request);
            assertThat(result.distributedGold()).isEqualTo(Long.MAX_VALUE);
            assertThat(result.distributedSeasonCoin()).isZero();
        } else {
            checkStoppedAtLimit(id, service, request, SEASON_ID, tail);
            assertThat(boards.board(SEASON_ID, SeasonSettlement.Board.POWER)).isEmpty();
            assertThat(boards.snapshot(SEASON_ID, SeasonSettlement.Board.POWER)).isNull();
            assertThat(boards.daily(SEASON_ID, SeasonSettlement.Board.POWER, "20240101")).isNull();
        }
        assertThat(ledger.find(SEASON_ID, id)).isNull();
        checkGoldMail(id, "season_03", half);
        checkGoldMail(id, "season_02", half);
        checkGoldMail(id, SEASON_ID, tail);
        assertThat(goldOf(id)).isEqualTo(1000);
        assertThat(players.findByPlayerId(id).orElseThrow().goldClaims()).hasSize(3);
    }

    @Test
    @DisplayName("当季新发和跨季补领共用同一个金币总额上限")
    void freshPaymentCountsBeforeOlderClaims() {
        long half = Long.MAX_VALUE / 2;
        String id = fullGoldPlayer();
        seedClaim(id, "season_03", half);
        seedClaim(id, "season_02", half - 48);
        var service = serviceAtDayWithTopN(177, 1);
        service.report(id, "跨季满仓", 9100);
        checkStoppedAtLimit(id, service, new SeasonSettleReq(req("mixed-limit"), 1), "season_02", half - 48);
        checkGoldMail(id, "season_04", 50);
        checkGoldMail(id, "season_03", half);
        checkGoldMail(id, "season_02", half - 48);
        assertThat(goldOf(id)).isEqualTo(1000);
    }

    private String fullGoldPlayer() {
        String id = player("跨季满仓");
        var save = players.findByPlayerId(id).orElseThrow();
        save.putResource("GOLD", new PlayerResourceState(1000, 1000, 0, 0, timeService.serverNow()));
        players.save(save);
        return id;
    }

    private void seedClaim(String id, String season, long amount) {
        var board = SeasonSettlement.Board.POWER;
        var entry = new SeasonSettlement.Entry(id, "跨季满仓", 9200);
        var snapshot = new SeasonSettlement.Snapshot(board, timeService.serverNow() - DAY, List.of(entry));
        boards.report(season, board, entry);
        assertThat(boards.saveSnapshotIfAbsent(season, snapshot)).isTrue();
        assertThat(boards.saveDailyIfAbsent(season, board, "20240101", snapshot)).isTrue();
        assertThat(ledger.recordIfAbsent(season, new SeasonLedgerStore.Record(id, 1, SeasonTier.Tier.GOLD,
                Math.multiplyExact(amount, 2), amount, "season:" + season + ":" + id))).isTrue();
    }

    private void checkStoppedAtLimit(String id, SeasonSettlementService service, SeasonSettleReq request,
                                     String season, long amount) {
        var board = SeasonSettlement.Board.POWER;
        String key = "season:" + season + ":" + id;
        var saved = ledger.find(season, id);
        var snapshot = boards.snapshot(season, board);
        try {
            var invalid = service.settle(request);
            throw new AssertionError("金额溢出仍返回成功 distributedGold=" + invalid.distributedGold());
        } catch (BizException failure) {
            assertThat(failure.errorCode()).isEqualTo(ErrorCode.SYSTEM_ERROR);
        }
        assertThat(ledger.find(season, id)).isEqualTo(saved);
        assertThat(boards.board(season, board)).hasSize(1);
        assertThat(boards.snapshot(season, board)).isEqualTo(snapshot);
        assertThat(boards.daily(season, board, "20240101")).isEqualTo(snapshot);
        assertThat(players.findByPlayerId(id).orElseThrow().goldClaims()).hasSize(2).doesNotContainKey(key);
        assertThat(mail.listOf(id, timeService.serverNow())).filteredOn(m -> m.sourceRef().startsWith("season:"))
                .hasSize(2).noneMatch(m -> m.sourceRef().equals("season:" + season));
        var restarted = serviceAtDay(177);
        var result = restarted.settle(request);
        assertThat(result.distributedGold()).isEqualTo(amount);
        assertThat(result.distributedSeasonCoin()).isZero();
        assertThat(result.settledPlayers()).isZero();
        assertThatThrownBy(() -> restarted.settle(request)).isInstanceOfSatisfying(BizException.class,
                e -> assertThat(e.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
        assertThat(restarted.settle(new SeasonSettleReq(req("post-limit"), null)).distributedGold()).isZero();
    }

    private void checkGoldMail(String id, String season, long amount) {
        var claim = players.findByPlayerId(id).orElseThrow().goldClaims().get("season:" + season + ":" + id);
        assertThat(claim.overflowMailId()).isNotBlank();
        assertThat(mail.listOf(id, timeService.serverNow())).filteredOn(m -> m.sourceRef().equals("season:" + season))
                .singleElement().satisfies(m -> {
                    assertThat(m.mailId()).isEqualTo(claim.overflowMailId());
                    assertThat(m.rewards()).singleElement().satisfies(line -> {
                        assertThat(line.id()).isEqualTo("GOLD");
                        assertThat(line.count()).isEqualTo(amount);
                    });
                });
    }

    @Test
    @DisplayName("验收2：结算重复触发三次，奖励只发一次、钱只进一次")
    void repeatedSettlePaysOnce() {
        String leader = player("赛季甲");
        String mate = player("赛季乙");
        SeasonSettlementService svc = serviceAtDay(43);
        svc.report(leader, "赛季甲", 10_000L);
        svc.report(mate, "赛季乙", 5_000L);
        long goldAfterFirstRound = -1L;

        SeasonSettleResp once = svc.settle(new SeasonSettleReq(req("once"), null));
        assertThat(once.settledPlayers()).as("两个人都在榜上 ⇒ 都是首次结算").isEqualTo(2);
        assertThat(once.distributedGold()).isPositive();
        assertThat(once.seasonId()).isEqualTo(SEASON_ID);
        goldAfterFirstRound = goldOf(leader);
        assertThat(goldAfterFirstRound).as("金币真的进了钱包，不是只回了个数字")
                .isGreaterThan(newPlayerGold());

        long afterSecond = svc.settle(new SeasonSettleReq(req("twice"), null)).settledPlayers();
        long goldAfterSecond = goldOf(leader);
        long afterThird = svc.settle(new SeasonSettleReq(req("thrice"), null)).settledPlayers();

        assertThat(afterSecond).as("幂等：第二次没有新结算的人").isZero();
        assertThat(afterThird).isZero();
        assertThat(goldAfterSecond)
                .as("重复触发不得二次入账 —— 这条才是「只发一次」的可信证据，前面那个 0 只是计数")
                .isEqualTo(goldAfterFirstRound);
        assertThat(goldOf(leader)).isEqualTo(goldAfterFirstRound);
        assertThat(ledger.seasonRecords(SEASON_ID)).as("账本仍然只有那两条").hasSize(2);
    }

    /**
     * 这一条打的是上面那条打不到的地方：换一个服务实例 = 重启，于是
     * {@code SeasonSettlement} 里那张进程内 {@code settled} 表也空了，幂等只剩账本。
     *
     * <p>用例里仍然重新 report 了一次，对应现实里"重启后玩家上线、战力重算再次上报"；
     * 但自从榜与快照落库（收口清单 #18），即使没人重报，榜也不会是空的 ——
     * 见 {@link #coldBoardSettleAfterRestartStillAwardsTheRightRanks()}
     * 那一条（它专门验"没有重报"的路径）。
     */
    @Test
    @DisplayName("重启后重跑结算：进程内幂等表空了，账本必须把这笔钱挡住")
    void settleAfterARestartDoesNotPayTwice() {
        String leader = player("复活甲");
        SeasonSettlementService before = serviceAtDay(43);
        before.report(leader, "复活甲", 10_000L);
        assertThat(before.settle(new SeasonSettleReq(req("pre-restart"), null)).settledPlayers())
                .as("前置条件：第一轮确实结算了一个人").isEqualTo(1);
        long paid = goldOf(leader);
        assertThat(paid).as("第一轮真的发到了钱（否则下面那条断言恒真）").isGreaterThan(newPlayerGold());

        SeasonSettlementService afterRestart = serviceAtDay(43);
        afterRestart.report(leader, "复活甲", 10_000L);
        SeasonSettleResp second = afterRestart.settle(new SeasonSettleReq(req("post-restart"), null));

        assertThat(second.settledPlayers()).as("重启后重跑不得再结算出任何人").isZero();
        assertThat(goldOf(leader)).as("金币没有二次入账 —— 发出去是收不回来的").isEqualTo(paid);
        assertThat(ledger.seasonRecords(SEASON_ID)).as("账本仍然只有那一条").hasSize(1);
    }

    @Test
    @DisplayName("可重放：重启后再结算用库里那份快照（同一时刻），且不重复发钱")
    void settleIsReplayableAcrossRestart() {
        String leader = player("可重放甲");
        SeasonSettlementService before = serviceAtDay(43);
        before.report(leader, "可重放甲", 10_000L);
        SeasonSettleResp first = before.settle(new SeasonSettleReq(req("replay-1"), null));
        long paid = goldOf(leader);

        // 重启之后**不重报**：若快照没落库，这里会重拍一张（snapshotAt 变成新的时刻）
        SeasonSettlementService afterRestart = serviceAtDay(43);
        SeasonSettleResp second = afterRestart.settle(new SeasonSettleReq(req("replay-2"), null));

        assertThat(second.snapshotAt())
                .as("重放必须用同一份快照 —— 重拍会让申诉依据有两个版本")
                .isEqualTo(first.snapshotAt());
        assertThat(second.settledPlayers()).as("账本挡住重复发钱").isZero();
        assertThat(goldOf(leader)).as("钱只进了一次").isEqualTo(paid);
        assertThat(ledger.seasonRecords(SEASON_ID)).as("账本仍然只有那一条").hasSize(1);
    }

    @Test
    void firstSettlementUsesReloadedRewardRulesAndRetryKeepsOriginalReceipts() {
        String leader = player("调整前榜首");
        String second = player("调整前次席");
        long start = timeService.serverNow() - 43 * DAY;
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(locateConfigDir());
        registry.reload("global", GlobalCfg.class, withSeasonStart(start, 1));
        var service = new SeasonSettlementService(registry, timeService, new SeasonRulesAssembler(registry),
                players, rewardService, ledger, boards, idempotency, bots, battlePass, playerLock);
        service.report(leader, "调整前榜首", 2_000L);
        service.report(second, "调整前次席", 1_000L);
        assertThat(service.liveRank(second)).isEqualTo(2);

        registry.reload("global", GlobalCfg.class, withSeasonStart(start, 2));
        var receipt = service.settle(new SeasonSettleReq(req("reloaded"), 1));
        var earned = ledger.find(SEASON_ID, second);
        assertThat(earned.seasonCoin()).isEqualTo(registry.longParam("SEASON_COIN_PER_RANK"));
        assertThat(earned.gold()).isPositive();
        long paid = goldOf(second);

        registry.reload("global", GlobalCfg.class, withSeasonStart(start, 1));
        var retry = service.settle(new SeasonSettleReq(req("preserve"), 1));
        assertThat(retry.settledPlayers()).isZero();
        assertThat(retry.distributedGold()).isZero();
        assertThat(retry.snapshotAt()).isEqualTo(receipt.snapshotAt());
        assertThat(ledger.find(SEASON_ID, second)).isEqualTo(earned);
        assertThat(goldOf(second)).isEqualTo(paid);
    }

    @Test
    void conflictUsesWinningOrderAndIncludesPlayersAddedBeforeTheWinningSnapshot() {
        String first = player("先报次席");
        String winner = player("拍榜前到场");
        var backing = boards;
        var writer = serviceAtDayWithTopN(43, 1);
        boards = Mockito.mock(SeasonBoardStore.class, AdditionalAnswers.delegatesTo(backing));
        Mockito.doAnswer(call -> {
            SeasonSettlement.Snapshot proposal = call.getArgument(1);
            assertThat(proposal.entries()).extracting(SeasonSettlement.Entry::id).containsExactly(first);
            writer.report(winner, "拍榜前到场", 5_000L);
            var winning = new SeasonSettlement.Snapshot(proposal.board(), proposal.snapshotAt() - 1,
                    backing.board(SEASON_ID, proposal.board()));
            assertThat(backing.saveSnapshotIfAbsent(SEASON_ID, winning)).isTrue();
            return false;
        }).when(boards).saveSnapshotIfAbsent(Mockito.eq(SEASON_ID), Mockito.any());
        var reader = serviceAtDayWithTopN(43, 1);
        reader.report(first, "先报次席", 1_000L);
        long before = goldOf(winner);
        var receipt = reader.settle(new SeasonSettleReq(req("winner"), 1));
        assertThat(receipt.settledPlayers()).isEqualTo(2);
        assertThat(receipt.snapshotAt()).isEqualTo(backing.snapshot(SEASON_ID, SeasonSettlement.Board.POWER).snapshotAt());
        assertThat(ledger.find(SEASON_ID, winner).rank()).isEqualTo(1);
        assertThat(ledger.find(SEASON_ID, first).rank()).isEqualTo(2);
        assertThat(goldOf(winner)).isGreaterThan(before).isEqualTo(before + receipt.distributedGold());
    }

    @Test
    void liveRankAndSettlementDropNewlyRegisteredBotsEvenAfterWarmup() {
        String formerLeader = player("历史条目");
        String human = player("真实榜首");
        var service = serviceAtDayWithTopN(43, 1);
        service.report(formerLeader, "历史条目", 5_000L);
        service.report(human, "真实榜首", 1_000L);
        assertThat(service.liveRank(human)).isEqualTo(2);
        bots.register(botProfile(formerLeader));
        assertThat(service.liveRank(human)).isEqualTo(1);
        assertThat(service.liveRank(formerLeader)).isZero();
        var receipt = service.settle(new SeasonSettleReq(req("human"), 1));
        assertThat(receipt.settledPlayers()).isEqualTo(1);
        assertThat(ledger.find(SEASON_ID, formerLeader)).isNull();
        assertThat(ledger.find(SEASON_ID, human).rank()).isEqualTo(1);
    }

    @Test
    void liveRankReflectsOtherInstancesAndIgnoresHistoricalBots() {
        String first = player("先报战力");
        String rival = player("后报战力");
        var reader = serviceAtDay(43);
        var writer = serviceAtDay(43);
        reader.report(first, "先报战力", 1_000L);
        assertThat(reader.liveRank(first)).isEqualTo(1);

        String bot = "bot-before-write-filter";
        bots.register(botProfile(bot));
        boards.report(SEASON_ID, SeasonSettlement.Board.POWER, new SeasonSettlement.Entry(bot, "旧榜", 9_000L));
        writer.report(rival, "后报战力", 2_000L);
        assertThat(reader.liveRank(rival)).isEqualTo(1);
        assertThat(reader.liveRank(first)).isEqualTo(2);
        assertThat(reader.liveRank(bot)).isZero();
        writer.report(rival, "后报战力", 800L);
        assertThat(reader.liveRank(first)).isEqualTo(1);
        assertThat(reader.liveRank(rival)).isEqualTo(2);
    }

    @Test
    void firstSettlementIncludesCompletedReportsFromOtherInstances() {
        String first = player("先入榜");
        String winner = player("后来居上");
        var reader = serviceAtDayWithTopN(43, 1);
        var writer = serviceAtDayWithTopN(43, 1);
        reader.report(first, "先入榜", 1_000L);
        assertThat(reader.liveRank(first)).isEqualTo(1);
        writer.report(winner, "后来居上", 2_000L);
        long beforeFirst = goldOf(first);
        long beforeWinner = goldOf(winner);
        var firstRun = reader.settle(new SeasonSettleReq(req("other-instance"), 1));
        var retry = writer.settle(new SeasonSettleReq(req("other-instance-retry"), 1));

        var frozen = boards.snapshot(SEASON_ID, SeasonSettlement.Board.POWER);
        assertThat(frozen.entries()).extracting(SeasonSettlement.Entry::id).containsExactly(winner, first);
        assertThat(firstRun.settledPlayers()).isEqualTo(2);
        assertThat(retry.settledPlayers()).isZero();
        assertThat(retry.snapshotAt()).isEqualTo(firstRun.snapshotAt());
        assertThat(ledger.find(SEASON_ID, first).rank()).isEqualTo(2);
        assertThat(ledger.find(SEASON_ID, winner).rank()).isEqualTo(1);
        assertThat(firstRun.distributedGold()).isPositive();
        assertThat(goldOf(first)).isEqualTo(beforeFirst);
        assertThat(goldOf(winner)).isEqualTo(beforeWinner + firstRun.distributedGold());
    }

    @Test
    void settlementRetryRecordsOtherInstancesLateEntriesWithoutChangingAwards() {
        String leader = player("快照榜首");
        String late = player("拍照才来");
        var settler = serviceAtDay(43);
        settler.report(leader, "快照榜首", 1_000L);
        var first = settler.settle(new SeasonSettleReq(req("frozen"), null));
        var frozen = boards.snapshot(SEASON_ID, SeasonSettlement.Board.POWER);
        long paid = goldOf(leader);
        long beforeLate = goldOf(late);

        var writer = serviceAtDay(43);
        writer.report(late, "拍照才来", 9_000L);
        var retry = settler.settle(new SeasonSettleReq(req("late"), null));
        assertThat(retry.settledPlayers()).isEqualTo(1);
        assertThat(retry.snapshotAt()).isEqualTo(first.snapshotAt());
        assertThat(boards.snapshot(SEASON_ID, SeasonSettlement.Board.POWER)).isEqualTo(frozen);
        assertThat(ledger.find(SEASON_ID, leader).rank()).isEqualTo(1);
        assertThat(ledger.find(SEASON_ID, late).rank()).isZero();
        assertThat(retry.distributedGold()).isZero();
        assertThat(goldOf(leader)).isEqualTo(paid);
        assertThat(goldOf(late)).isEqualTo(beforeLate);
    }

    @Test
    void warmEmptyInstanceCannotFreezeAnEmptyBoard() {
        String leader = player("首次上报");
        var reader = serviceAtDay(43);
        assertThat(reader.liveRank(leader)).isZero();
        var writer = serviceAtDay(43);
        writer.report(leader, "首次上报", 3_000L);
        long before = goldOf(leader);
        var initial = reader.settle(new SeasonSettleReq(req("initially-empty"), 1));
        var retry = writer.settle(new SeasonSettleReq(req("empty-retry"), 1));
        assertThat(ledger.find(SEASON_ID, leader).rank()).isEqualTo(1);
        assertThat(initial.settledPlayers()).isEqualTo(1);
        assertThat(retry.settledPlayers()).isZero();
        assertThat(goldOf(leader)).isGreaterThan(before);
    }

    @Test
    void rerankingBeforeTheFirstSnapshotCanChangeTheRewardRecipient() {
        String former = player("原先第一");
        String winner = player("新的第一");
        var settler = serviceAtDayWithTopN(43, 1);
        settler.report(former, "原先第一", 1_000L);
        settler.report(winner, "新的第一", 800L);
        assertThat(settler.liveRank(former)).isEqualTo(1);
        serviceAtDayWithTopN(43, 1).report(winner, "新的第一", 2_000L);
        long before = goldOf(winner);
        var receipt = settler.settle(new SeasonSettleReq(req("promotion"), 1));
        assertThat(goldOf(winner)).isGreaterThan(before);
        assertThat(goldOf(winner)).isEqualTo(before + receipt.distributedGold());
        assertThat(ledger.find(SEASON_ID, former).seasonCoin()).isZero();
        assertThat(ledger.find(SEASON_ID, winner).rank()).isEqualTo(1);
    }

    @Test
    @DisplayName("重启后在冷榜上结算：名次必须据落库的榜算（否则算错的名次会被账本永久固化）")
    void coldBoardSettleAfterRestartStillAwardsTheRightRanks() {
        String leader = player("榜首");
        String mate = player("次席");
        SeasonSettlementService before = serviceAtDay(43);
        before.report(leader, "榜首", 10_000L);
        before.report(mate, "次席", 5_000L);

        // 重启，且**没有人重新上报** —— 这正是原缺口：榜在内存里就没了，于是结算出「谁都没名次」，
        // 而账本会把这次发奖记成"已经付过"，本该拿奖的人从此拿不到
        SeasonSettlementService afterRestart = serviceAtDay(43);
        SeasonSettleResp resp = afterRestart.settle(new SeasonSettleReq(req("cold-board"), null));

        assertThat(resp.settledPlayers()).as("榜还在 ⇒ 两个人都在结算范围内").isEqualTo(2);
        SeasonLedgerStore.Record top = ledger.find(SEASON_ID, leader);
        SeasonLedgerStore.Record second = ledger.find(SEASON_ID, mate);
        assertThat(top).as("榜首必须有账本记录").isNotNull();
        assertThat(second).isNotNull();
        assertThat(top.rank()).as("冷榜结算时这里是 0（谁都没名次）").isEqualTo(1);
        assertThat(second.rank()).isEqualTo(2);
        assertThat(top.seasonCoin()).as("第 1 名的赛季币必须高于第 2 名：名次决定发多少")
                .isGreaterThan(second.seasonCoin());
    }

    @Test
    @DisplayName("验收4（服务层版）：库里已有快照时一律按它算 —— 最后一秒刷分的人挤不进名次")
    void settleUsesTheFrozenSnapshotNotTheLiveBoard() {
        String early = player("从头打到尾");
        String late = player("最后一秒刷分");
        SeasonSettlementService svc = serviceAtDay(43);
        svc.report(early, "从头打到尾", 10_000L);
        svc.report(late, "最后一秒刷分", 1_000L);

        // 库里先冻一份快照：那一刻 early 第 1、late 第 2（模拟"结算期一到就拍了快照"，
        // 或者另一个实例先拍下了 —— 两种情况在服务层是同一条路径：库里那份说了算）
        assertThat(boards.saveSnapshotIfAbsent(SEASON_ID, new SeasonSettlement.Snapshot(
                SeasonSettlement.Board.POWER, 111L,
                java.util.List.of(
                        new SeasonSettlement.Entry(early, "从头打到尾", 10_000L),
                        new SeasonSettlement.Entry(late, "最后一秒刷分", 1_000L)))))
                .as("前置：快照冻在「early 领先」的那一刻").isTrue();
        // 最后一秒刷分：攒了一整季的资源在这一刻全换成战力，实时榜上反超榜首
        svc.report(late, "最后一秒刷分", 999_999L);

        SeasonSettlementService afterRestart = serviceAtDay(43);   // 换实例：走"库里那份"的路径
        afterRestart.settle(new SeasonSettleReq(req("frozen"), null));

        assertThat(ledger.find(SEASON_ID, early).rank()).as("从头打到尾的人仍是第 1 名").isEqualTo(1);
        assertThat(ledger.find(SEASON_ID, late).rank()).as("最后一秒刷分改了实时榜，但改不了快照")
                .isEqualTo(2);
        assertThat(ledger.find(SEASON_ID, early).seasonCoin())
                .as("名次没被刷分挤掉 ⇒ 奖励也没被挤掉").isGreaterThan(ledger.find(SEASON_ID, late).seasonCoin());
    }

    @Test
    @DisplayName("B14 §4：结算把荣耀三件套抄回主存档；缓存落后时读一次就对上账")
    void settlementWritesGloryCacheAndTheReadPathHealsIt() {
        String leader = player("荣耀王");
        SeasonSettlementService before = serviceAtDay(43);
        before.report(leader, "荣耀王", 10_000L);
        assertThat(before.settle(new SeasonSettleReq(req("glory-settle"), null)).settledPlayers())
                .as("前置：这一季确实结算了一个人").isEqualTo(1);

        PlayerSave settled = players.findByPlayerId(leader).orElseThrow();
        assertThat(settled.glory().gloryLevel()).as("结算过一季，荣耀等级就是 1").isEqualTo(1);
        assertThat(settled.glory().highestTier())
                .as("主存档那一份必须等于账本派生的段位（同一个写者，不留两套口径）")
                .isEqualTo(ledger.gloryOf(leader).highestTier());
        assertThat(settled.glory().badges()).containsExactly(SEASON_ID);

        // 模拟「上一次写回撞了乐观锁被跳过」，或者这就是个从没有过缓存的老号
        PlayerSave wiped = players.findByPlayerId(leader).orElseThrow();
        wiped.setGlory(com.ironoath.core.player.PlayerGlory.empty());
        players.save(wiped);
        assertThat(players.findByPlayerId(leader).orElseThrow().glory().isBlank())
                .as("前置：缓存确实被抹掉了").isTrue();

        assertThat(before.gloryOf(leader).gloryLevel())
                .as("读一次就以账本为准对上账").isEqualTo(1);
        assertThat(players.findByPlayerId(leader).orElseThrow().glory().gloryLevel())
                .as("自愈不能只改返回值 —— 缓存得真的落回去，否则每次读都要重算一遍")
                .isEqualTo(1);
    }

    @Test
    @DisplayName("同一 requestId 重复提交被幂等键挡下，不会跑到发奖那一步")
    void sameRequestIdIsRejected() {
        String leader = player("赛季甲");
        SeasonSettlementService svc = serviceAtDay(43);
        svc.report(leader, "赛季甲", 10_000L);
        String requestId = req("same");
        long goldAfterFirst = 0L;

        svc.settle(new SeasonSettleReq(requestId, null));
        goldAfterFirst = goldOf(leader);

        assertThatThrownBy(() -> svc.settle(new SeasonSettleReq(requestId, null)))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.REQUEST_DUPLICATED);
        assertThat(goldOf(leader)).as("被挡下的那一次不能已经发过钱").isEqualTo(goldAfterFirst);
    }

    @Test
    @DisplayName("没到结算期就结算被拒：提前发奖收不回来，比漏发更难收拾")
    void settleBeforeTheSettlePhaseIsRejected() {
        String leader = player("赛季甲");
        SeasonSettlementService svc = serviceAtDay(1);   // 第 2 天 = 备战期
        svc.report(leader, "赛季甲", 10_000L);
        long before = goldOf(leader);

        assertThatThrownBy(() -> svc.settle(new SeasonSettleReq(req("too-early"), null)))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("结算期")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.PARAM_INVALID);
        assertThat(goldOf(leader)).as("被拒时一分钱都不该动").isEqualTo(before);
    }

    @Test
    @DisplayName("验收4：结算只认快照 —— 快照拍下之后再刷分也改不了已定的名次")
    void settleUsesTheFrozenSnapshot() {
        String leader = player("赛季甲");
        String chaser = player("赛季乙");
        SeasonSettlementService svc = serviceAtDay(43);
        svc.report(leader, "赛季甲", 10_000L);

        SeasonSettleResp once = svc.settle(new SeasonSettleReq(req("first-go"), null));

        // 快照之后，一个原本不在榜的人刷到全服最高分 —— 这一季他必须仍然没有名次
        svc.report(chaser, "赛季乙", 999_999L);
        svc.report(leader, "赛季甲", 999_999L);
        SeasonSettleResp again = svc.settle(new SeasonSettleReq(req("second-go"), null));

        assertThat(again.snapshotAt())
                .as("第二次结算依据的还是第一次那份快照，不是最新实时榜")
                .isEqualTo(once.snapshotAt());
        assertThat(ledger.seasonRecords(SEASON_ID).get(leader).rank())
                .as("快照里他是唯一条目 ⇒ 第 1 名，事后刷分不追溯").isEqualTo(1);
        SeasonLedgerStore.Record late = ledger.seasonRecords(SEASON_ID).get(chaser);
        assertThat(late).as("快照之后才上榜的人也会被结算（幂等记账需要他）").isNotNull();
        assertThat(late.rank())
                .as("但他不在快照里 ⇒ 名次 0；他刷到 999999 也没用，这就是「按快照」的硬含义")
                .isZero();
        assertThat(late.seasonCoin() + late.gold())
                .as("没名次就没奖励，不会因为事后上榜而分到钱").isZero();
    }

    @Test
    @DisplayName("验收3/§4：赛季数据在独立账本里，玩家主存档不因此多出一个资源种类")
    void seasonDataStaysOutOfThePlayerSave() {
        String leader = player("赛季甲");
        SeasonSettlementService svc = serviceAtDay(43);
        svc.report(leader, "赛季甲", 10_000L);

        svc.settle(new SeasonSettleReq(req("settle-1"), null));

        SeasonLedgerStore.Record record = ledger.seasonRecords(SEASON_ID).get(leader);
        assertThat(record).as("名次 / 段位 / 赛季币都在赛季账本里").isNotNull();
        assertThat(record.seasonCoin()).as("赛季币记在账本，不进玩家资源表").isPositive();
        assertThat(ledger.seasonCoinBalance(SEASON_ID, leader)).isEqualTo(record.seasonCoin());
        assertThat(ledger.gloryOf(leader).gloryLevel())
                .as("主存档该留的三项之一：荣耀等级 = 参与过的赛季数").isEqualTo(1);
        assertThat(ledger.gloryOf(leader).highestTier()).isEqualTo(record.tier());

        PlayerSave save = players.findByPlayerId(leader).orElseThrow();
        assertThat(save.resources().keySet())
                .as("结算只动了已有资源（金币），没有往主存档里塞 SEASON_COIN 这种新字段")
                .doesNotContain("SEASON_COIN")
                .contains("GOLD");
    }

    // ---------- Bot 合规红线（B11 §七 / B13 §四 / B16 上线清单 §七 2） ----------

    /**
     * 这一条是 B13 验收 4「随机检查榜单前 3 名全为真人」那个脚本的等价物。
     *
     * <p>夹具刻意做成最坏情况：<b>Bot 的战力插在真人之间</b>（这样它一定会挤占名次，
     * 而不是排在末尾看不出来）。奖励线临时挪到第 3 名（覆写 {@code SEASON_REWARDED_TOP_N}），
     * 于是"坑位让回给人"有可判定的边界：第 3 名那位真人必须拿到名次 3 与对应的赛季币，
     * 而不是被 Bot 推到第 4 名颗粒无收。
     */
    @Test
    @DisplayName("B16 §七 2 / 验收4：Bot 不进赛季榜 —— 前 3 名全为真人，奖励坑位让回给人")
    void botsNeverOccupyRewardSlotsOnTheSeasonBoard() {
        String h1 = player("真人一");
        String h2 = player("真人二");
        String h3 = player("真人三");
        String h4 = player("真人四");
        String h5 = player("真人五");
        String botHigh = "bot-redline-high";
        String botMid = "bot-redline-mid";
        String botLow = "bot-redline-low";
        bots.register(botProfile(botHigh));
        bots.register(botProfile(botMid));
        bots.register(botProfile(botLow));

        SeasonSettlementService svc = serviceAtDayWithTopN(43, 3);
        svc.report(h1, "真人一", 1_000L);
        svc.report(h2, "真人二", 900L);
        svc.report(h3, "真人三", 800L);
        svc.report(h4, "真人四", 700L);
        svc.report(h5, "真人五", 600L);
        // Bot 的战力刻意插在真人之间（950 会排第 2、850 会排第 4、650 会排第 6）
        svc.report(botHigh, "不该出现的名字", 950L);
        svc.report(botMid, "不该出现的名字", 850L);
        svc.report(botLow, "不该出现的名字", 650L);

        assertThat(svc.liveRank(botHigh)).as("Bot 上报不进榜 ⇒ 名次恒为 0").isZero();
        assertThat(svc.liveRank(botMid)).isZero();
        assertThat(svc.liveRank(botLow)).isZero();

        SeasonSettleResp resp = svc.settle(new SeasonSettleReq(req("bots"), null));

        assertThat(resp.settledPlayers()).as("榜上只有 5 个真人，Bot 不计入结算人数").isEqualTo(5);
        var records = ledger.seasonRecords(SEASON_ID);
        assertThat(records.keySet()).as("账本里任何一条记录都不能是 Bot").doesNotContain(botHigh, botMid, botLow);
        assertThat(records.get(h1).rank()).isEqualTo(1);
        assertThat(records.get(h2).rank()).isEqualTo(2);
        assertThat(records.get(h3).rank())
                .as("被 Bot 插队的话他会掉到第 4 名 —— 这条断言钉住的是「坑位让回给人」")
                .isEqualTo(3);
        assertThat(records.get(h3).seasonCoin()).as("第 3 名（奖励线内）必须拿到赛季币").isPositive();
        assertThat(records.get(h4).rank()).isEqualTo(4);
        assertThat(records.get(h4).seasonCoin()).as("奖励线外的第 4 名照旧没有奖励").isZero();
    }

    /**
     * 读侧兜底：写入侧（{@code report}）已经拦掉 Bot，但库里可能存着这条规则生效之前
     * 写进去的条目 —— 不摘掉的话，一次重启就能把 Bot 重新装回名次。
     */
    @Test
    @DisplayName("读侧兜底：库里存量的 Bot 条目在恢复榜时被摘掉（重启不该把 Bot 装回名次）")
    void storedBotEntriesAreDroppedWhenTheBoardIsRestored() {
        String human = player("真人甲");
        String staleBot = "bot-stale-entry";
        bots.register(botProfile(staleBot));

        SeasonSettlementService svc = serviceAtDay(43);
        svc.report(human, "真人甲", 1_000L);
        // 绕过 report 直接写存储，模拟"规则生效之前写进库里的条目"
        boards.report(SEASON_ID, SeasonSettlement.Board.POWER,
                new SeasonSettlement.Entry(staleBot, "存量Bot", 9_999L));

        // 换一个实例 = 重启：新实例从存储恢复榜
        SeasonSettlementService restarted = serviceAtDay(43);
        assertThat(restarted.liveRank(staleBot)).as("恢复时被摘掉，而不是装回第 1 名").isZero();
        assertThat(restarted.liveRank(human)).as("真人因此前进一名，而不是被存量 Bot 压在下面").isEqualTo(1);
    }

    @Test
    @DisplayName("C17：结算会把超出保留期的旧档真删掉，而保留期内的一季与当前季都不许碰")
    void settlePurgesArchivesBeyondRetention() {
        // 当前配置下的赛季就是 season_01（season.json 的第一行），真实数据里还不存在比它更老的季，
        // 所以"已经攒了 4 季存档"这个前提只能用合成季号构造。清理判定只看季号先后，不看号是谁发的。
        for (String stale : List.of("aa", "ab", "ac")) {
            assertThat(ledger.recordIfAbsent(stale, new SeasonLedgerStore.Record(
                    stale + "-p", 1, SeasonTier.Tier.GOLD, 10L, 100L))).as("先记上 %s", stale).isTrue();
            boards.report(stale, SeasonSettlement.Board.POWER,
                    new SeasonSettlement.Entry(stale + "-p", "旧季第一", 9_999L));
        }

        String human = player("现役第一");
        boards.report(SEASON_ID, SeasonSettlement.Board.POWER,
                new SeasonSettlement.Entry(human, "现役第一", 12_345L));

        serviceAtDay(43).settle(new SeasonSettleReq(req("purge"), null));

        // 保留 3 个赛季 = 当前季 + 更老的里面最新的 2 个（ac、ab）；aa 已经出窗
        assertThat(ledger.seasonIds()).as("出窗的旧季从账本里删掉").doesNotContain("aa");
        assertThat(ledger.seasonIds()).as("保留期内的两季原样在").contains("ab", "ac");
        assertThat(boards.board("aa", SeasonSettlement.Board.POWER))
                .as("榜也要一起删，只删账本等于旧季一半还在库里").isEmpty();
        assertThat(boards.board("ab", SeasonSettlement.Board.POWER))
                .as("不许顺手把还在保留期内的季删掉").isNotEmpty();
        assertThat(boards.board(SEASON_ID, SeasonSettlement.Board.POWER))
                .as("正在结算的这一季永远不进删除候选").isNotEmpty();
        assertThat(ledger.find(SEASON_ID, human))
                .as("当前季的结算记录更不能被自己刚写的清理删掉").isNotNull();
    }

    @Test
    @DisplayName("同页首人记账后发奖前中断，原服务重试补齐两人的金币")
    void retriesTheWholePageAfterRecordingBeforeGrant() {
        assertPageRecovers(false, false);
    }

    @Test
    @DisplayName("首人记账后发奖前中断，重建结算器也能找回首人待发金币")
    void restartsAfterRecordingBeforeGrant() {
        assertPageRecovers(true, false);
    }

    @Test
    @DisplayName("首人实际到账后中断，原服务重试补齐同页第二人且首人只收一次")
    void retriesTheWholePageAfterCredit() {
        assertPageRecovers(false, true);
    }

    @Test
    @DisplayName("首人实际到账后中断，重建结算器也不会重复发放")
    void restartsAfterCredit() {
        assertPageRecovers(true, true);
    }

    private void assertPageRecovers(boolean restart, boolean creditFirst) {
        String leader = player("补发甲");
        String mate = player("补发乙");
        long leaderBefore = goldOf(leader);
        long mateBefore = goldOf(mate);
        var failOnce = new AtomicBoolean(true);
        RewardService interrupted = (id, rewards, ctx) -> {
            if (leader.equals(id) && failOnce.getAndSet(false)) {
                if (creditFirst) {
                    rewardService.grant(id, rewards, ctx);
                }
                throw new IllegalStateException("模拟赛季发奖中断");
            }
            return rewardService.grant(id, rewards, ctx);
        };
        SeasonSettlementService first = serviceAtDay(43, null, interrupted);
        first.report(leader, "补发甲", 10_000L);
        first.report(mate, "补发乙", 5_000L);
        SeasonSettleReq request = new SeasonSettleReq(req("interrupted"), 2);
        assertThatThrownBy(() -> first.settle(request)).isInstanceOf(IllegalStateException.class)
                .hasMessage("模拟赛季发奖中断");
        long firstGold = ledger.find(SEASON_ID, leader).gold();
        assertThat(firstGold).isPositive();
        assertThat(goldOf(leader)).isEqualTo(leaderBefore + (creditFirst ? firstGold : 0L));
        assertThat(goldOf(mate)).isEqualTo(mateBefore);

        SeasonSettlementService retry = restart ? serviceAtDay(43) : first;
        SeasonSettleResp recovered = retry.settle(request);
        assertThat(recovered.settledPlayers()).isEqualTo(1);
        assertThat(goldOf(leader) - leaderBefore).as("第一名应得金币").isEqualTo(firstGold);
        assertThat(ledger.find(SEASON_ID, mate)).as("同页第二名应入账").isNotNull();
        long secondGold = ledger.find(SEASON_ID, mate).gold();
        assertThat(secondGold).isPositive();
        assertThat(recovered.distributedSeasonCoin()).isEqualTo(ledger.find(SEASON_ID, mate).seasonCoin());
        assertThat(recovered.distributedGold()).isEqualTo(secondGold + (creditFirst ? 0 : firstGold));
        assertThat(goldOf(mate) - mateBefore).isEqualTo(secondGold);
        SeasonSettleResp replay = serviceAtDay(43).settle(new SeasonSettleReq(req("paid"), 2));
        assertThat(replay.settledPlayers()).isZero();
        assertThat(replay.distributedGold()).isZero();
        assertThat(goldOf(leader) - leaderBefore).isEqualTo(firstGold);
        assertThat(goldOf(mate) - mateBefore).isEqualTo(secondGold);
    }

    @Test
    void historicalLedgerWithoutClaimKeyStillBlocksPayment() {
        String id = player("旧赛季");
        var old = new SeasonLedgerStore.Record(id, 1, SeasonTier.Tier.GOLD, 800, 400);
        ledger.recordIfAbsent(SEASON_ID, old);
        long before = goldOf(id);
        var svc = serviceAtDay(43);
        svc.report(id, "旧赛季", 4000);
        var result = svc.settle(new SeasonSettleReq(req("legacy"), null));
        assertThat(result.settledPlayers()).isZero();
        assertThat(result.distributedGold()).isZero();
        assertThat(goldOf(id)).isEqualTo(before);
        assertThat(ledger.find(SEASON_ID, id)).isEqualTo(old);
        var later = serviceAtDay(87).settle(new SeasonSettleReq(req("legacy-next"), null));
        assertThat(later.distributedGold()).isZero();
        assertThat(goldOf(id)).isEqualTo(before);
        assertThat(players.findByPlayerId(id).orElseThrow().goldClaims()).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(longs = {0, 10, 50})
    @DisplayName("上季占账后钱包受理前中断，次季合法结算重试补齐未再上榜者的原额")
    void nextSeasonRecoversUnacceptedGoldForAbsentPlayer(long room) {
        String id = player("上季领主");
        var save = players.findByPlayerId(id).orElseThrow();
        save.putResource("GOLD", new PlayerResourceState(1000 - room, 1000, 0, 0, timeService.serverNow()));
        players.save(save);
        var previous = serviceAtDay(42, 1, (player, rewards, context) -> {
            throw new IllegalStateException("首季已占账，钱包未受理");
        });
        previous.report(id, "上季领主", 1000L);
        var request = new SeasonSettleReq(req("old-claim"), 1);
        assertThatThrownBy(() -> previous.settle(request)).hasMessage("首季已占账，钱包未受理");
        var frozen = ledger.find(SEASON_ID, id);
        assertThat(frozen.goldClaimKey()).isEqualTo("season:" + SEASON_ID + ":" + id);
        assertThat(frozen.gold()).isEqualTo(50L);
        assertThat(ledger.spend(SEASON_ID, id, 3)).isTrue();
        var early = serviceAtDay(45);
        early.gloryOf(id);
        assertThatThrownBy(() -> early.settle(request)).isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode()).isEqualTo(ErrorCode.PARAM_INVALID);
        assertThat(boards.snapshot("season_02", SeasonSettlement.Board.POWER)).isNull();
        assertThat(players.findByPlayerId(id).orElseThrow().goldClaims()).doesNotContainKey(frozen.goldClaimKey());
        assertThat(goldOf(id)).isEqualTo(1000 - room);

        var next = serviceAtDayWithTopN(87, 2);
        var result = next.settle(request);
        assertThat(result.seasonId()).isEqualTo("season_02");
        assertThat(result.settledPlayers()).isZero();
        assertThat(result.distributedSeasonCoin()).isZero();
        assertThat(result.distributedGold()).isEqualTo(frozen.gold());
        assertThat(ledger.seasonRecords("season_02")).isEmpty();
        var receipt = players.findByPlayerId(id).orElseThrow().goldClaims().get(frozen.goldClaimKey());
        assertThat(receipt).as("上季有键账应补齐原金币收据").isNotNull();
        assertThat(receipt.requested()).isEqualTo(frozen.gold());
        assertThat(receipt.sourceRef()).isEqualTo(SEASON_ID);
        assertThat(receipt.credited()).isEqualTo(room);
        assertThat(receipt.pendingOverflow()).isFalse();
        assertThatThrownBy(() -> next.settle(request)).isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED);
        var replay = serviceAtDay(87).settle(new SeasonSettleReq(req("again"), 1));
        assertThat(replay.distributedGold()).isZero();
        assertThat(players.findByPlayerId(id).orElseThrow().goldClaims().get(frozen.goldClaimKey())).isEqualTo(receipt);
        assertThat(ledger.find(SEASON_ID, id)).isEqualTo(frozen);
        assertThat(ledger.spentOf(SEASON_ID, id)).isEqualTo(3L);
        assertThat(goldOf(id)).isEqualTo(1000);
        var letters = mail.listOf(id, timeService.serverNow()).stream()
                .filter(m -> ("season:" + SEASON_ID).equals(m.sourceRef())).toList();
        if (room == frozen.gold()) {
            assertThat(letters).isEmpty();
        } else {
            assertThat(letters).singleElement().satisfies(m -> {
                assertThat(m.mailId()).isEqualTo(receipt.overflowMailId());
                assertThat(m.rewards()).singleElement().satisfies(item -> {
                    assertThat(item.id()).isEqualTo("GOLD");
                    assertThat(item.count()).isEqualTo(frozen.gold() - room);
                });
            });
        }
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    @DisplayName("归档删榜失败或回执丢失，重建服务后用同一请求清完旧季，不重复发放")
    void interruptedArchiveCanResumeAfterRestart(boolean deleted) {
        String id = player("旧季领主");
        long before = goldOf(id);
        var award = new SeasonLedgerStore.Record(id, 1, SeasonTier.Tier.GOLD,
                100, 50, "season:" + SEASON_ID + ":" + id);
        assertThat(ledger.recordIfAbsent(SEASON_ID, award)).isTrue();
        var board = SeasonSettlement.Board.POWER;
        var entry = new SeasonSettlement.Entry(id, "旧季领主", 9_000L);
        var snapshot = new SeasonSettlement.Snapshot(board, timeService.serverNow() - DAY, List.of(entry));
        String day = "20240101";
        for (String season : List.of(SEASON_ID, "season_02", "season_03", "season_05")) {
            if (!SEASON_ID.equals(season)) {
                assertThat(ledger.recordIfAbsent(season, new SeasonLedgerStore.Record(
                        id, 2, SeasonTier.Tier.GOLD, 80, 40))).isTrue();
            }
            boards.report(season, board, entry);
            assertThat(boards.saveSnapshotIfAbsent(season, snapshot)).isTrue();
            assertThat(boards.saveDailyIfAbsent(season, board, day, snapshot)).isTrue();
        }
        var storage = boards;
        boards = Mockito.mock(SeasonBoardStore.class, AdditionalAnswers.delegatesTo(storage));
        Mockito.doAnswer(call -> {
            if (deleted) {
                assertThat(storage.purgeSeason(SEASON_ID)).isEqualTo(3);
            }
            throw new IllegalStateException("归档中断");
        }).when(boards).purgeSeason(SEASON_ID);
        var request = new SeasonSettleReq(req("archive-retry"), 1);
        var failed = serviceAtDay(177);
        assertThatThrownBy(() -> failed.settle(request)).hasMessage("归档中断");
        var retained = ledger.find(SEASON_ID, id);
        assertThat(goldOf(id)).isEqualTo(before + 50);

        boards = storage;
        var retry = serviceAtDay(177).settle(request);
        assertThat(retry.distributedGold()).isZero();
        assertThat(goldOf(id)).isEqualTo(before + 50);
        assertThat(boards.board(SEASON_ID, board)).as("重试应清完过期榜").isEmpty();
        assertThat(boards.snapshot(SEASON_ID, board)).isNull();
        assertThat(boards.dailyDays(SEASON_ID, board)).isEmpty();
        assertThat(retained).as("未确认榜和快照清完时，账本是重试入口").isEqualTo(award);
        assertThat(ledger.seasonIds()).containsExactlyInAnyOrder("season_02", "season_03", "season_05");
        assertThat(boards.snapshot("season_04", board)).isNotNull();
        for (String season : List.of("season_02", "season_03", "season_05")) {
            assertThat(boards.board(season, board)).containsExactly(entry);
            assertThat(boards.snapshot(season, board)).isEqualTo(snapshot);
            assertThat(boards.daily(season, board, day)).isEqualTo(snapshot);
        }
    }

    @Test
    @DisplayName("空榜也会留下结算快照：第三季仍可申诉，第四季才出窗")
    void emptySettlementSnapshotExpiresInTheFourthSeason() {
        var board = SeasonSettlement.Board.POWER;
        var first = serviceAtDay(43).settle(new SeasonSettleReq(req("empty"), 1));
        assertThat(first.settledPlayers()).isZero();
        assertThat(ledger.seasonIds()).isEmpty();
        var original = boards.snapshot(SEASON_ID, board);
        assertThat(original).isNotNull();
        var third = serviceAtDay(132).settle(new SeasonSettleReq(req("third"), 1));
        assertThat(third.seasonId()).isEqualTo("season_03");
        assertThat(boards.snapshot(SEASON_ID, board)).isEqualTo(original);
        var fourth = serviceAtDay(177).settle(new SeasonSettleReq(req("fourth"), 1));
        assertThat(fourth.seasonId()).isEqualTo("season_04");
        assertThat(boards.snapshot(SEASON_ID, board)).as("空榜结算快照应随季出窗").isNull();
        assertThat(boards.snapshot("season_03", board)).isNotNull();
        assertThat(boards.snapshot("season_04", board)).isNotNull();
        assertThat(ledger.seasonIds()).isEmpty();
    }

    @Test
    @DisplayName("旧版删账后遗留的榜要清理，无账季不能挤占有账季的申诉窗口")
    void orphanedBoardCannotDisplaceLedgerArchives() {
        var board = SeasonSettlement.Board.POWER;
        var entry = new SeasonSettlement.Entry("historical", "旧季领主", 900L);
        var snapshot = new SeasonSettlement.Snapshot(board, timeService.serverNow() - DAY, List.of(entry));
        String day = "20240101";
        for (String season : List.of("season_00", SEASON_ID, "season_02", "season_03", "season_04", "season_06")) {
            boards.report(season, board, entry);
            assertThat(boards.saveSnapshotIfAbsent(season, snapshot)).isTrue();
            assertThat(boards.saveDailyIfAbsent(season, board, day, snapshot)).isTrue();
        }
        for (String season : List.of("season_02", "season_03")) {
            assertThat(ledger.recordIfAbsent(season, new SeasonLedgerStore.Record(
                    entry.id(), 1, SeasonTier.Tier.GOLD, 50, 100))).isTrue();
        }
        var result = serviceAtDay(222).settle(new SeasonSettleReq(req("orphan"), null));
        assertThat(result.seasonId()).isEqualTo("season_05");
        assertThat(result.distributedGold()).isZero();
        assertThat(result.settledPlayers()).isZero();
        assertThat(ledger.seasonIds()).containsExactlyInAnyOrder("season_02", "season_03");
        for (String season : List.of("season_00", "season_02", "season_03", "season_04", "season_06")) {
            assertThat(boards.board(season, board)).containsExactly(entry);
            assertThat(boards.snapshot(season, board)).isEqualTo(snapshot);
            assertThat(boards.daily(season, board, day)).isEqualTo(snapshot);
        }
        assertThat(boards.board(SEASON_ID, board)).as("删账后残留的过期榜应清完").isEmpty();
        assertThat(boards.snapshot(SEASON_ID, board)).isNull();
        assertThat(boards.dailyDays(SEASON_ID, board)).isEmpty();
    }

    @Test
    @DisplayName("旧季阶段被误拆成两季时，保留无账快照，修正后按实际季序清理")
    void brokenHistoricalSequenceDoesNotAgeAnOrphan() throws Exception {
        var board = SeasonSettlement.Board.POWER;
        serviceAtDay(43).settle(new SeasonSettleReq(req("empty"), 1));
        var original = boards.snapshot(SEASON_ID, board);
        assertThat(original).isNotNull();
        String full = Files.readString(locateConfigDir().resolve("season.json"), StandardCharsets.UTF_8);
        String broken = full.replace("season_02_phase_5", "season_02b_phase_5");
        assertThat(broken).isNotEqualTo(full);
        var registry = ConfigRegistry.loadFromDirectory(locateConfigDir());
        registry.reload("global", GlobalCfg.class, withSeasonStart(timeService.serverNow() - 132 * DAY, null));
        var type = com.ironoath.config.cfg.SeasonCfg.class;
        registry.reload("season", type, broken);
        var service = new SeasonSettlementService(registry, timeService, new SeasonRulesAssembler(registry),
                players, rewardService, ledger, boards, idempotency, bots, battlePass, playerLock);
        var third = service.settle(new SeasonSettleReq(req("broken"), 1));
        assertThat(third.seasonId()).isEqualTo("season_03");
        assertThat(boards.snapshot(SEASON_ID, board)).as("旧季阶段断裂不能提前删除申诉快照").isEqualTo(original);
        registry.reload("season", type, full);
        registry.reload("global", GlobalCfg.class, withSeasonStart(timeService.serverNow() - 177 * DAY, null));
        var fourth = service.settle(new SeasonSettleReq(req("corrected"), 1));
        assertThat(fourth.seasonId()).isEqualTo("season_04");
        assertThat(boards.snapshot(SEASON_ID, board)).isNull();
        assertThat(ledger.seasonIds()).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    @DisplayName("旧季规则为空或序号截断时仍可结算当季，修正前保留无账快照")
    void invalidPriorPhaseKeepsSnapshotAndAllowsCurrentSettlement(boolean missingRule) throws Exception {
        var board = SeasonSettlement.Board.POWER;
        serviceAtDay(43).settle(new SeasonSettleReq(req("empty"), 1));
        var original = boards.snapshot(SEASON_ID, board);
        assertThat(original).isNotNull();
        String full = Files.readString(locateConfigDir().resolve("season.json"), StandardCharsets.UTF_8);
        var table = new ObjectMapper().readTree(full);
        var rules = (ObjectNode) table.path("fieldTypes");
        var row = (ObjectNode) java.util.stream.StreamSupport.stream(table.path("rows").spliterator(), false)
                .filter(item -> item.path("id").asText().equals("season_02_phase_1"))
                .findFirst().orElseThrow();
        if (missingRule) {
            rules.put("rulePhase", "?" + rules.path("rulePhase").asText());
            row.putNull("rulePhase");
        } else {
            row.put("phaseNo", 4_294_967_297L); // 直接转 int 就会变成合法的 1
        }
        var registry = ConfigRegistry.loadFromDirectory(locateConfigDir());
        registry.reload("global", GlobalCfg.class, withSeasonStart(timeService.serverNow() - 177 * DAY, null));
        var type = com.ironoath.config.cfg.SeasonCfg.class;
        registry.reload("season", type, table.toString());
        var service = new SeasonSettlementService(registry, timeService, new SeasonRulesAssembler(registry),
                players, rewardService, ledger, boards, idempotency, bots, battlePass, playerLock);
        var current = service.settle(new SeasonSettleReq(req("invalid"), 1));
        assertThat(current.seasonId()).isEqualTo("season_04");
        assertThat(boards.snapshot(SEASON_ID, board)).as("旧季无效时保留无账快照").isEqualTo(original);
        registry.reload("season", type, full);
        var retry = service.settle(new SeasonSettleReq(req("corrected"), 1));
        assertThat(retry.seasonId()).isEqualTo("season_04");
        assertThat(boards.snapshot(SEASON_ID, board)).isNull();
        assertThat(ledger.seasonIds()).isEmpty();
    }

    @Test
    @DisplayName("季号有间隔时按配置的季数保留，结算中途热更不提前删除每日快照")
    void sparseHistoryUsesTheSeasonTableAtAdmission() throws Exception {
        String full = Files.readString(locateConfigDir().resolve("season.json"), StandardCharsets.UTF_8);
        var table = new ObjectMapper().readTree(full);
        var rows = (ArrayNode) table.path("rows");
        for (int index = rows.size() - 1; index >= 0; index--) {
            String id = rows.get(index).path("id").asText();
            if (id.startsWith("season_02_") || id.startsWith("season_03_")) {
                rows.remove(index);
            }
        }
        var registry = ConfigRegistry.loadFromDirectory(locateConfigDir());
        registry.reload("global", GlobalCfg.class, withSeasonStart(timeService.serverNow() - 230 * DAY, null));
        var type = com.ironoath.config.cfg.SeasonCfg.class;
        registry.reload("season", type, table.toString());
        var board = SeasonSettlement.Board.POWER;
        String day = "20240101";
        var daily = new SeasonSettlement.Snapshot(board, timeService.serverNow() - DAY, List.of());
        assertThat(boards.saveDailyIfAbsent(SEASON_ID, board, day, daily)).isTrue();
        var storage = boards;
        var switching = Mockito.mock(SeasonBoardStore.class, AdditionalAnswers.delegatesTo(storage));
        var changed = new AtomicBoolean();
        Mockito.doAnswer(call -> {
            if (changed.compareAndSet(false, true)) {
                registry.reload("season", type, full);
            }
            return storage.snapshot("season_05", board);
        }).when(switching).snapshot("season_05", board);
        var service = new SeasonSettlementService(registry, timeService, new SeasonRulesAssembler(registry),
                players, rewardService, ledger, switching, idempotency, bots, battlePass, playerLock);
        var first = service.settle(new SeasonSettleReq(req("sparse"), 1));
        assertThat(first.seasonId()).isEqualTo("season_05");
        assertThat(changed).isTrue();
        assertThat(storage.daily(SEASON_ID, board, day)).as("本次只有三季").isEqualTo(daily);
        var second = service.settle(new SeasonSettleReq(req("full"), 1));
        assertThat(second.seasonId()).isEqualTo("season_05");
        assertThat(storage.daily(SEASON_ID, board, day)).as("下次受理时五季已生效").isNull();
        assertThat(ledger.seasonIds()).isEmpty();
    }

    @Test
    @DisplayName("无账季清理中断后同号重试：旧账只发一次，申诉资料保留，当季战令邮件送达")
    void orphanPurgeFailureKeepsTheRecoveredAwardAndResumesPassMail(
            @Autowired ConfigRegistry configs,
            @Autowired com.ironoath.web.reward.RewardNames names) {
        var passProgress = new com.ironoath.web.store.memory.InMemoryBattlePassStore();
        var passMail = new com.ironoath.web.store.memory.InMemoryMailStore();
        var mailbox = new com.ironoath.web.reward.StoreMailbox(passMail, names, timeService, configs);
        var rules = new com.ironoath.web.battlepass.BattlePassRules(configs, new SeasonRulesAssembler(configs));
        battlePass = new com.ironoath.web.battlepass.BattlePassService(
                passProgress, rules, rewardService, names, playerLock, timeService, configs, mailbox);
        String id = player("补发领主");
        long initialGold = goldOf(id);
        String previous = "season_02";
        String current = "season_05";
        String day = "20240101";
        var award = new SeasonLedgerStore.Record(id, 1, SeasonTier.Tier.GOLD,
                100, 50, "season:" + previous + ":" + id);
        assertThat(ledger.recordIfAbsent(previous, award)).isTrue();
        var board = SeasonSettlement.Board.POWER;
        var entry = new SeasonSettlement.Entry(id, "补发领主", 900L);
        var snapshot = new SeasonSettlement.Snapshot(board, timeService.serverNow() - DAY, List.of(entry));
        for (String season : List.of(SEASON_ID, previous)) {
            boards.report(season, board, entry);
            assertThat(boards.saveSnapshotIfAbsent(season, snapshot)).isTrue();
            assertThat(boards.saveDailyIfAbsent(season, board, day, snapshot)).isTrue();
        }
        passProgress.update(current, id, progress -> progress.withPoints(150));
        var request = new SeasonSettleReq(req("orphan-retry"), 1);
        var storage = boards;
        boards = Mockito.mock(SeasonBoardStore.class, AdditionalAnswers.delegatesTo(storage));
        Mockito.doThrow(new IllegalStateException("清理无账榜中断")).when(boards).purgeSeason(SEASON_ID);
        var interrupted = serviceAtDay(230);
        assertThatThrownBy(() -> interrupted.settle(request)).hasMessage("清理无账榜中断");
        assertThat(goldOf(id)).isEqualTo(initialGold + 50);
        assertThat(passMail.listOf(id, timeService.serverNow())).noneMatch(m -> "BATTLE_PASS".equals(m.kind()));

        boards = storage;
        var retry = serviceAtDay(230).settle(request);
        assertThat(retry.seasonId()).isEqualTo(current);
        assertThat(retry.distributedGold()).isZero();
        assertThat(retry.settledPlayers()).isZero();
        assertThat(goldOf(id)).isEqualTo(initialGold + 50);
        assertThat(ledger.find(previous, id)).isEqualTo(award);
        assertThat(boards.board(previous, board)).containsExactly(entry);
        assertThat(boards.snapshot(previous, board)).isEqualTo(snapshot);
        assertThat(boards.daily(previous, board, day)).isEqualTo(snapshot);
        assertThat(boards.board(SEASON_ID, board)).isEmpty();
        assertThat(boards.snapshot(SEASON_ID, board)).isNull();
        assertThat(boards.dailyDays(SEASON_ID, board)).isEmpty();
        var letters = passMail.listOf(id, timeService.serverNow()).stream()
                .filter(m -> "BATTLE_PASS".equals(m.kind())).toList();
        assertThat(letters).hasSize(1);
        assertThat(letters.get(0).rewards()).singleElement().satisfies(reward -> {
            assertThat(reward.id()).isEqualTo("item_res_wood_10k");
            assertThat(reward.count()).isEqualTo(1);
        });
        assertThat(battlePass.sweepSeasonToMail(current)).isZero();
        assertThat(passMail.listOf(id, timeService.serverNow()).stream()
                .filter(m -> "BATTLE_PASS".equals(m.kind())).toList()).isEqualTo(letters);
    }

    @Test
    @DisplayName("不同实例季序错位时，已拍快照正在建账的旧季应保留申诉资料，等锁超时后同号可重试")
    void settlingOldSeasonKeepsItsSnapshotWhileTheLedgerIsBeingWritten() throws Exception {
        String id = player("申诉领主");
        long initialGold = goldOf(id);
        var writing = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        ledger = new InMemorySeasonLedger() {
            @Override
            public boolean recordIfAbsent(String seasonId, SeasonLedgerStore.Record record) {
                if (SEASON_ID.equals(seasonId)) {
                    writing.countDown();
                    try {
                        assertThat(resume.await(15, TimeUnit.SECONDS)).isTrue();
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new AssertionError(interrupted);
                    }
                }
                return super.recordIfAbsent(seasonId, record);
            }
        };
        var oldServer = serviceAtDay(43);
        var current = serviceAtDay(177);
        oldServer.report(id, "申诉领主", 900L);
        var request = new SeasonSettleReq(req("later-season"), 1);
        var board = SeasonSettlement.Board.POWER;
        var worker = Executors.newSingleThreadExecutor();
        try {
            var settlement = worker.submit(() -> oldServer.settle(new SeasonSettleReq(req("writing"), 1)));
            assertThat(writing.await(5, TimeUnit.SECONDS)).isTrue();
            var snapshot = boards.snapshot(SEASON_ID, board);
            assertThat(snapshot).isNotNull();
            assertThat(ledger.find(SEASON_ID, id)).isNull();
            try {
                var busy = org.assertj.core.api.Assertions.catchThrowable(() -> current.settle(request));
                assertThat(boards.snapshot(SEASON_ID, board)).as("正在建账的季不能按无账季清理").isEqualTo(snapshot);
                assertThat(busy).isInstanceOf(com.ironoath.core.lock.PlayerLock.LockTimeoutException.class);
            } finally {
                resume.countDown();
            }
            var first = settlement.get(10, TimeUnit.SECONDS);
            assertThat(first.settledPlayers()).isOne();
            assertThat(first.distributedGold()).isPositive();
            var retry = current.settle(request);
            assertThat(retry.seasonId()).isEqualTo("season_04");
            assertThat(retry.distributedGold()).isZero();
            assertThat(ledger.find(SEASON_ID, id).gold()).isEqualTo(first.distributedGold());
            assertThat(goldOf(id)).isEqualTo(initialGold + first.distributedGold());
            assertThat(boards.snapshot(SEASON_ID, board)).isEqualTo(snapshot);
            assertThat(boards.board(SEASON_ID, board)).containsExactlyElementsOf(snapshot.entries());
        } finally {
            resume.countDown();
            worker.shutdownNow();
            assertThat(worker.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void interruptedRecoveryKeepsExpiredLedgerUntilSameRequestSucceeds() {
        String id = player("待补领主");
        long before = goldOf(id);
        var frozen = new SeasonLedgerStore.Record(id, 1, SeasonTier.Tier.GOLD,
                100, 50, "season:" + SEASON_ID + ":" + id);
        ledger.recordIfAbsent(SEASON_ID, frozen);
        for (String season : List.of("season_02", "season_03", "season_05")) {
            ledger.recordIfAbsent(season, new SeasonLedgerStore.Record(id, 2, SeasonTier.Tier.GOLD,
                    80, 40, "season:" + season + ":" + id));
        }
        var request = new SeasonSettleReq(req("purge-retry"), 1);
        var failed = serviceAtDay(177, null, (player, rewards, context) -> {
            throw new IllegalStateException("旧季补发失败");
        });
        assertThatThrownBy(() -> failed.settle(request)).hasMessage("旧季补发失败");
        assertThat(ledger.find(SEASON_ID, id)).isEqualTo(frozen);
        var fourth = serviceAtDay(177).settle(request);
        assertThat(fourth.seasonId()).isEqualTo("season_04");
        assertThat(fourth.distributedGold()).isEqualTo(50 + 40 + 40);
        assertThat(goldOf(id)).isEqualTo(before + 130);
        assertThat(ledger.seasonIds()).containsExactlyInAnyOrder("season_02", "season_03", "season_05");
        assertThat(players.findByPlayerId(id).orElseThrow().goldClaims())
                .containsKey(frozen.goldClaimKey()).doesNotContainKey("season:season_05:" + id);
    }

    @Test
    void concurrentSettlementAcrossInstancesPaysOnlyOnce() throws Exception {
        String id = player("同榜甲");
        long before = goldOf(id);
        var first = serviceAtDay(43);
        first.report(id, "同榜甲", 10_000);
        var second = serviceAtDay(43);
        var barrier = new CyclicBarrier(4);
        var pool = Executors.newFixedThreadPool(4);
        try {
            var jobs = List.of(first, second, first, second).stream().map(svc -> pool.submit(() -> {
                barrier.await(5, TimeUnit.SECONDS);
                return svc.settle(new SeasonSettleReq(req("parallel"), 1));
            })).toList();
            int count = 0;
            long gold = 0;
            for (var job : jobs) {
                var response = job.get(15, TimeUnit.SECONDS);
                count += response.settledPlayers();
                gold += response.distributedGold();
            }
            assertThat(count).isOne();
            assertThat(gold).isPositive().isEqualTo(ledger.find(SEASON_ID, id).gold());
            assertThat(goldOf(id) - before).isEqualTo(gold);
            assertThat(players.findByPlayerId(id).orElseThrow().goldClaims())
                    .containsKey(ledger.find(SEASON_ID, id).goldClaimKey());
        } finally {
            pool.shutdownNow();
        }
    }

    @ParameterizedTest
    @ValueSource(longs = {0, 10, 50})
    void onlyTheRequestThatAcceptsTheGoldClaimCountsIt(long room) {
        String id = player("同账甲");
        var save = players.findByPlayerId(id).orElseThrow();
        save.putResource("GOLD", new PlayerResourceState(1000 - room, 1000, 0, 0, timeService.serverNow()));
        players.save(save);

        var other = serviceAtDayWithTopN(43, 1);
        var accepted = new AtomicLong(-1);
        var first = serviceAtDay(43, 1, (player, rewards, ctx) -> {
            // 账本已经落下，另一实例赶在首次申请写钱包前恢复这笔奖励。
            var recovery = other.settle(new SeasonSettleReq(req("recover"), 1));
            assertThat(recovery.settledPlayers()).isZero();
            assertThat(recovery.distributedSeasonCoin()).isZero();
            accepted.set(recovery.distributedGold());
            return rewardService.grant(player, rewards, ctx);
        });
        first.report(id, "同账甲", 1000L);
        var result = first.settle(new SeasonSettleReq(req("first"), 1));
        var record = ledger.find(SEASON_ID, id);
        assertThat(result.settledPlayers()).isOne();
        assertThat(result.distributedSeasonCoin()).isEqualTo(record.seasonCoin());
        assertThat(accepted.get()).isPositive().isEqualTo(record.gold());
        assertThat(result.distributedGold()).isZero();
        var receipt = players.findByPlayerId(id).orElseThrow().goldClaims().get(record.goldClaimKey());
        assertThat(receipt.credited()).isEqualTo(Math.min(room, record.gold()));
        assertThat(goldOf(id)).isEqualTo(1000 - room + receipt.credited());
        var overflow = mail.listOf(id, timeService.serverNow()).stream()
                .filter(m -> ("season:" + SEASON_ID).equals(m.sourceRef())).toList();
        if (room < record.gold()) {
            assertThat(overflow).singleElement().satisfies(m -> {
                assertThat(m.mailId()).isEqualTo(receipt.overflowMailId());
                assertThat(m.rewards()).singleElement().satisfies(item ->
                        assertThat(item.count()).isEqualTo(record.gold() - room));
            });
        } else {
            assertThat(overflow).isEmpty();
        }
    }

    @ParameterizedTest
    @ValueSource(ints = {43, 87})
    void restartCompletesPendingOverflowFromFrozenLedgerExactlyOnce(int retryDay) {
        String id = player("满仓甲");
        var save = players.findByPlayerId(id).orElseThrow();
        save.putResource("GOLD", new PlayerResourceState(990, 1000, 0, 0, timeService.serverNow()));
        players.save(save);
        var wallet = new com.ironoath.web.reward.PlayerWallet(players);
        var first = serviceAtDay(43, null, (player, rewards, ctx) -> {
            wallet.grantGoldOnce(player, rewards.get(0).count(), ctx, timeService.serverNow());
            throw new IllegalStateException("金币入账后邮件发送前中断");
        });
        first.report(id, "满仓甲", 8000);
        assertThatThrownBy(() -> first.settle(new SeasonSettleReq(req("full"), null)))
                .hasMessage("金币入账后邮件发送前中断");
        var record = ledger.find(SEASON_ID, id);
        assertThat(record.gold()).isGreaterThan(10);
        assertThat(goldOf(id)).isEqualTo(1000);
        assertThat(players.findByPlayerId(id).orElseThrow().goldClaims().get(record.goldClaimKey())
                .pendingOverflow()).isTrue();
        for (int i = 0; i < 2; i++) {
            var result = serviceAtDayWithTopN(retryDay, 2).settle(new SeasonSettleReq(req("retry"), null));
            assertThat(result.distributedGold()).isZero();
        }
        var receipt = players.findByPlayerId(id).orElseThrow().goldClaims().get(record.goldClaimKey());
        assertThat(receipt.overflowMailId()).isNotBlank();
        assertThat(goldOf(id)).isEqualTo(1000);
        assertThat(mail.listOf(id, timeService.serverNow())).filteredOn(m -> m.sourceRef().equals("season:" + SEASON_ID))
                .singleElement().satisfies(m -> {
                    assertThat(m.mailId()).isEqualTo(receipt.overflowMailId());
                    assertThat(m.text()).contains("来源：赛季奖励")
                            .doesNotContain("签到", "月卡", "season:", record.goldClaimKey(), SEASON_ID);
                    assertThat(m.rewards()).singleElement().satisfies(line -> {
                        assertThat(line.id()).isEqualTo("GOLD");
                        assertThat(line.count()).isEqualTo(record.gold() - 10);
                    });
                });
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void snapshotFailureMustReconcileWithStorageBeforePaying(boolean committed) {
        var backing = boards;
        boards = Mockito.mock(SeasonBoardStore.class, AdditionalAnswers.delegatesTo(backing));
        var failOnce = new AtomicBoolean(true);
        Mockito.doAnswer(call -> {
            boolean fail = failOnce.getAndSet(false);
            if (fail && !committed) {
                throw new IllegalStateException("快照未落盘");
            }
            boolean saved = backing.saveSnapshotIfAbsent(call.getArgument(0), call.getArgument(1));
            if (fail) {
                throw new IllegalStateException("快照回执丢失");
            }
            return saved;
        }).when(boards).saveSnapshotIfAbsent(Mockito.anyString(), Mockito.any());
        var svc = serviceAtDay(43);
        String early = player("先上榜");
        String late = player("后上榜");
        svc.report(early, "先上榜", 1000);
        var request = new SeasonSettleReq(req("snapshot"), null);
        assertThatThrownBy(() -> svc.settle(request)).hasMessage(committed ? "快照回执丢失" : "快照未落盘");
        assertThat(ledger.seasonRecords(SEASON_ID)).isEmpty();
        svc.report(late, "后上榜", 5000);
        svc.settle(request);
        var snapshot = backing.snapshot(SEASON_ID, SeasonSettlement.Board.POWER);
        assertThat(snapshot).isNotNull();
        assertThat(snapshot.rankOf(early)).isEqualTo(committed ? 1 : 2);
        assertThat(ledger.find(SEASON_ID, early).rank()).isEqualTo(snapshot.rankOf(early));
        assertThat(ledger.find(SEASON_ID, late).rank()).isEqualTo(committed ? 0 : 1);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void earlySettleCannotFreezeNextSeasonOrExcludeItsEventualLeader(boolean reportFirst) {
        String first = player("上季领主");
        String leader = player("次季领主");
        var previous = serviceAtDay(42);
        previous.report(first, "上季领主", 24_000L);
        var firstReceipt = previous.settle(new SeasonSettleReq(req("previous"), null));
        assertThat(firstReceipt.seasonId()).isEqualTo(SEASON_ID);
        assertThat(firstReceipt.settledPlayers()).isEqualTo(1);
        long afterFirst = goldOf(first);
        long beforeLeader = goldOf(leader);
        var early = serviceAtDay(45);
        if (reportFirst) {
            early.report(first, "上季领主", 24_000L);
        }
        var request = new SeasonSettleReq(req("next"), null);
        assertThatThrownBy(() -> early.settle(request))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode()).isEqualTo(ErrorCode.PARAM_INVALID);
        assertThat(boards.snapshot("season_02", SeasonSettlement.Board.POWER)).isNull();
        assertThat(ledger.seasonRecords("season_02")).isEmpty();
        assertThat(goldOf(first)).isEqualTo(afterFirst);

        early.report(first, "上季领主", 24_000L);
        early.report(leader, "次季领主", 68_000L);
        var receipt = serviceAtDay(87).settle(request);
        assertThat(receipt.seasonId()).isEqualTo("season_02");
        assertThat(receipt.settledPlayers()).isEqualTo(2);
        var winner = ledger.find("season_02", leader);
        assertThat(winner.rank()).isEqualTo(1);
        assertThat(winner.seasonCoin()).isPositive();
        assertThat(winner.gold()).isPositive();
        assertThat(ledger.find("season_02", first).rank()).isEqualTo(2);
        assertThat(goldOf(leader)).isEqualTo(beforeLeader + winner.gold());
        assertThat(serviceAtDay(89).settle(new SeasonSettleReq(req("again"), null)).settledPlayers()).isZero();
        assertThat(goldOf(leader)).isEqualTo(beforeLeader + winner.gold());
    }

    @Test
    void lastMillisecondSettlesOnlyTheSeasonThatAcceptedTheRequest() {
        String leader = player("末刻榜首");
        long start = 1_760_000_000_000L;
        long boundary = DayKey.startOfDayPlusDays(start, 45);
        AtomicLong now = new AtomicLong(boundary - 2);
        TimeService clock = new TimeService(now::getAndIncrement);
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(locateConfigDir());
        registry.reload("global", GlobalCfg.class, withSeasonStart(start, null));
        var service = new SeasonSettlementService(registry, clock, new SeasonRulesAssembler(registry, clock),
                players, rewardService, ledger, boards, idempotency, bots, battlePass, playerLock);
        long before = goldOf(leader);
        service.report(leader, "末刻榜首", 24_000L);
        now.set(boundary - 1);
        var receipt = service.settle(new SeasonSettleReq(req("edge"), null));
        assertThat(receipt.seasonId()).isEqualTo(SEASON_ID);
        assertThat(receipt.snapshotAt()).isEqualTo(boundary - 1);
        assertThat(receipt.settledPlayers()).isEqualTo(1);
        assertThat(goldOf(leader)).isGreaterThan(before);
        assertThat(boards.snapshot("season_02", SeasonSettlement.Board.POWER)).isNull();
    }

    @Test
    void snapshotConflictAtMidnightReloadsTheWinningSnapshotFromTheOriginalSeason() {
        long start = 1_760_000_000_000L;
        long boundary = DayKey.startOfDayPlusDays(start, 45);
        AtomicLong now = new AtomicLong(boundary - 1);
        TimeService clock = new TimeService(now::get);
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(locateConfigDir());
        registry.reload("global", GlobalCfg.class, withSeasonStart(start, null));
        var backing = boards;
        var conflict = Mockito.mock(SeasonBoardStore.class, AdditionalAnswers.delegatesTo(backing));
        Mockito.doAnswer(call -> {
            SeasonSettlement.Snapshot proposal = call.getArgument(1);
            var winner = new SeasonSettlement.Snapshot(proposal.board(), boundary - 2, proposal.entries());
            assertThat(backing.saveSnapshotIfAbsent(SEASON_ID, winner)).isTrue();
            now.set(boundary);
            return false;
        }).when(conflict).saveSnapshotIfAbsent(Mockito.eq(SEASON_ID), Mockito.any());
        var service = new SeasonSettlementService(registry, clock, new SeasonRulesAssembler(registry, clock),
                players, rewardService, ledger, conflict, idempotency, bots, battlePass, playerLock);
        String playerId = player("争榜领主");
        service.report(playerId, "争榜领主", 24_000L);
        var receipt = service.settle(new SeasonSettleReq(req("snapshot-midnight"), null));
        assertThat(receipt.seasonId()).isEqualTo(SEASON_ID);
        assertThat(receipt.snapshotAt()).isEqualTo(boundary - 2);
        assertThat(ledger.find(SEASON_ID, playerId).rank()).isEqualTo(1);
        assertThat(ledger.seasonRecords("season_02")).isEmpty();
        assertThat(backing.snapshot("season_02", SeasonSettlement.Board.POWER)).isNull();
    }

    // ---------- 夹具 ----------

    /** 把赛季锚点摆在「N 天前」，于是「现在」正好落在赛季第 N+1 天。 */
    private SeasonSettlementService serviceAtDay(long day) {
        return serviceAtDay(day, null);
    }

    /** 同上，但可以顺手覆写奖励线（{@code SEASON_REWARDED_TOP_N}），让奖励边界可判定。 */
    private SeasonSettlementService serviceAtDayWithTopN(long day, int rewardedTopN) {
        return serviceAtDay(day, rewardedTopN);
    }

    private SeasonSettlementService serviceAtDay(long day, Integer rewardedTopN) {
        return serviceAtDay(day, rewardedTopN, rewardService);
    }

    private SeasonSettlementService serviceAtDay(long day, Integer rewardedTopN, RewardService rewards) {
        ConfigRegistry reloaded = ConfigRegistry.loadFromDirectory(locateConfigDir());
        reloaded.reload("global", GlobalCfg.class,
                withSeasonStart(timeService.serverNow() - day * DAY, rewardedTopN));
        return new SeasonSettlementService(reloaded, timeService, new SeasonRulesAssembler(reloaded),
                players, rewards, ledger, boards, idempotency, bots, battlePass, playerLock);
    }

    /**
     * 一个最小可用的 Bot 画像。
     *
     * <p><b>为什么参数照抄 {@code NationEndpointTest} 的形状而不是各写一份</b>：这份画像
     * 只需要"是个合法的 Bot"（红线判定只看注册表里的身份），具体数值不影响任何断言，
     * 所以与那条用例保持同一组数字，将来画像结构变了只改一处能照出来。
     */
    private static com.ironoath.core.bot.BotProfile botProfile(String botId) {
        return new com.ironoath.core.bot.BotProfile(botId, "bot_linju",
                new com.ironoath.core.bot.BotProfile.AiProfile(
                        com.ironoath.common.num.FixedPoint.parse("0.50"),
                        com.ironoath.common.num.FixedPoint.parse("0.50"),
                        com.ironoath.common.num.FixedPoint.parse("0.50"),
                        com.ironoath.common.num.FixedPoint.parse("0.60")),
                new com.ironoath.core.bot.BotProfile.Persona(42L, 7L, 99L,
                        java.util.List.of(12, 13, 20, 21, 22), 3L, 30L,
                        com.ironoath.common.num.FixedPoint.parse("0.10")),
                com.ironoath.common.num.FixedPoint.parse("1.0"));
    }

    /**
     * 往 global 表追加一行 {@code SEASON_START_AT}（部署参数，平时不在表里）。
     *
     * @param rewardedTopN 非空则同时覆写 {@code SEASON_REWARDED_TOP_N} 的值为它 ——
     *                     奖励线只有挪到夹具的名次边界上，"坑位有没有让回给人"才可判定；
     *                     找不到那一行会抛（夹具静默不生效是最坏的一种测试）
     */
    private static String withSeasonStart(long seasonStartAt, Integer rewardedTopN) {
        try {
            ObjectMapper mapper = new ObjectMapper();
            ObjectNode table = (ObjectNode) mapper.readTree(Files.readString(
                    locateConfigDir().resolve("global.json"), StandardCharsets.UTF_8));
            ArrayNode rows = (ArrayNode) table.get("rows");
            if (rewardedTopN != null) {
                boolean replaced = false;
                for (int i = 0; i < rows.size(); i++) {
                    ObjectNode existing = (ObjectNode) rows.get(i);
                    if ("SEASON_REWARDED_TOP_N".equals(existing.path("id").asText())) {
                        existing.put("value", rewardedTopN);
                        replaced = true;
                    }
                }
                if (!replaced) {
                    throw new IllegalStateException(
                            "global 表里没有 SEASON_REWARDED_TOP_N，覆写夹具失效");
                }
            }
            ObjectNode row = mapper.createObjectNode();
            row.put("id", "SEASON_START_AT");
            row.put("valueType", "LONG");
            row.put("value", seasonStartAt);
            row.put("unit", "毫秒时间戳");
            row.put("source", "B14 §一（部署参数，不进表）");
            row.put("why", "测试注入的赛季锚点");
            rows.add(row);
            return mapper.writeValueAsString(table);
        } catch (Exception e) {
            throw new IllegalStateException("无法构造带 SEASON_START_AT 的 global 表", e);
        }
    }

    private String player(String nickName) {
        return playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(),
                nickName, 1_700_000_000_000L, "")).playerId();
    }

    private long goldOf(String playerId) {
        return players.findByPlayerId(playerId).map(save -> save.resources().get("GOLD"))
                .map(state -> state.current()).orElse(0L);
    }

    /** 新号的金币初始值：另开一个号来读，而不是把 resource 表的数字抄进测试。 */
    private long newPlayerGold() {
        return goldOf(player("金币基准"));
    }

    private static String req(String tag) {
        return "req-season-" + tag + "-" + UUID.randomUUID();
    }

    /** surefire 的 cwd 是被测模块目录，所以向上找仓库根。 */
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