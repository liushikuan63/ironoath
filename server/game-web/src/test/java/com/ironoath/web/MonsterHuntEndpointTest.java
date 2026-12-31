package com.ironoath.web;

import com.ironoath.common.BizException;
import com.ironoath.battle.HeroSnapshot;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.common.time.DayKey;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.MapmonsterCfg;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.hero.HeroRoster;
import com.ironoath.core.march.March;
import com.ironoath.core.march.MarchDueQueue;
import com.ironoath.core.march.MarchRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.world.Coord;
import com.ironoath.core.world.WorldGenerator;
import com.ironoath.core.world.WorldRepository;
import com.ironoath.web.dto.generated.MarchAction;
import com.ironoath.web.dto.generated.MarchReq;
import com.ironoath.web.dto.generated.MarchUnit;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.service.MarchAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.service.PowerRefreshService;
import com.ironoath.web.service.StaminaService;
import com.ironoath.web.battle.BattleReport;
import com.ironoath.web.battle.BattleReportStore;
import com.ironoath.web.battle.HeroBattleMapper;
import com.ironoath.web.dto.generated.BattleReportBrief;
import com.ironoath.web.dto.generated.BattleReportListResp;
import com.ironoath.web.dto.generated.BattleReportResp;
import com.ironoath.web.dto.generated.RoundView;
import com.ironoath.web.service.WorldAppService;
import com.ironoath.web.web.GlobalExceptionHandler;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import com.ironoath.web.store.memory.InMemoryCityStore;
import com.ironoath.web.store.memory.InMemoryGachaLogStore;
import com.ironoath.web.store.memory.InMemoryGachaStateStore;
import com.ironoath.web.store.memory.InMemoryHeroStore;
import com.ironoath.web.store.memory.InMemoryInventoryStore;
import com.ironoath.web.store.memory.InMemoryMarchStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import com.ironoath.web.store.memory.InMemoryWorldStore;
import com.ironoath.web.store.memory.SortedMarchDueQueue;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 职责：B09 §1 野怪讨伐的端到端验证 —— 胜利结算、战损摊回各阶级、每日上限、体力闸门。
 * 依赖：Spring Boot Test；test profile（内存存储 + JVM 内锁 + 内存到期队列）。
 *
 * <p><b>必须走完整的行军链路</b>（出征 → 到期扫描 → 战斗 → 返程），
 * 而不是直接调 MonsterBattleService：这条链上有三处容易断的接缝 ——
 * 到期扫描的异常处理、行军状态机的推进、以及「战斗打不成时队伍怎么办」。
 * 单独测结算会把这三处全部跳过，而它们恰恰是玩家能直接看见的部分
 * （一支永远卡在野怪面前的队伍，比一场算错的战斗更容易被投诉）。
 *
 * <p><b>玩家城放在世界中心</b>：野怪等级按「离中心每 32 格 +1」成环分布，
 * 出生点是哈希推导的，随机落到外圈就会遇到 20 万兵的 LV50 野怪 ——
 * 那样夹具要么造一支千万级的军队（慢且溢出风险），要么用例变成「必败」。
 * 放在中心就能稳定遇到 LV1~LV2 的小怪，用例的意图（验证结算链路）才不会被数值规模淹没。
 */
@SpringBootTest(properties = "ironoath.expose-detail=false")
@AutoConfigureMockMvc
@ActiveProfiles("test")
class MonsterHuntEndpointTest {

    @Autowired private com.ironoath.core.event.GameEventBus questBus;


    @Autowired private MockMvc mockMvc;
    @Autowired private ConfigRegistry configs;
    @Autowired private PlayerInitService playerInitService;
    @Autowired private MarchAppService marchAppService;
    @Autowired private WorldAppService worldAppService;
    @Autowired private PowerRefreshService powerRefreshService;

    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;
    @Autowired private com.ironoath.web.service.CityAppService cityAppService;
    @Autowired private com.ironoath.core.bag.InventoryRepository inventories;
    @Autowired private ArmyRepository armies;
    @Autowired private com.ironoath.web.social.SocialStore social;
    @Autowired private com.ironoath.web.service.ArmyAppService armyAppService;
    @Autowired private com.ironoath.web.battle.BattleRulesAssembler battleRules;
    @Autowired private com.ironoath.core.hero.HeroRepository heroes;
    @Autowired private WorldRepository world;
    @Autowired private MarchRepository marches;
    @Autowired private MarchDueQueue dueQueue;
    @Autowired private com.ironoath.core.gacha.GachaStateRepository gachaStates;
    @Autowired private com.ironoath.core.gacha.GachaLogStore gachaLogs;
    @Autowired private com.ironoath.core.limit.DailyCounter dailyCounter;
    @Autowired private com.ironoath.web.battle.MonsterBattleService monsters;
    @Autowired private com.ironoath.web.season.SeasonRulesAssembler seasons;
    @Autowired private BattleReportStore battleReports;
    @Autowired private HeroBattleMapper heroMapper;
    @Autowired private com.ironoath.web.quest.QuestAppService quests;
    @Autowired private com.ironoath.web.quest.QuestProgressStore questStore;
    @Autowired private com.ironoath.web.quest.QuestRulesAssembler questRules;
    @Autowired private com.ironoath.web.battle.BattleReportService battleReportService;

    @BeforeEach
    void resetStores() {
        social.clear();
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
        ((InMemoryInventoryStore) inventories).clear();
        ((InMemoryArmyStore) armies).clear();
        ((InMemoryHeroStore) heroes).clear();
        ((InMemoryWorldStore) world).clear();
        ((InMemoryMarchStore) marches).clear();
        ((SortedMarchDueQueue) dueQueue).clear();
        ((InMemoryGachaStateStore) gachaStates).clear();
        ((InMemoryGachaLogStore) gachaLogs).clear();
        ((com.ironoath.web.limit.InMemoryDailyCounter) dailyCounter).clear();
        battleReports.clear();
    }

    @Test
    @DisplayName("讨伐胜利：野怪从地图上消失、掉落入账、体力按表扣除、每日次数被占用、队伍返程")
    void winningHuntConsumesMonsterGrantsDropsAndChargesStamina() {
        Hunter hunter = readyHunter();
        long staminaBefore = staminaOf(hunter.playerId);
        long woodBefore = resourceOf(hunter.playerId, "WOOD");

        giveTroops(hunter.playerId, Map.of(hunter.unitId, hunter.overwhelming));
        String marchId = sendAttack(hunter);
        arriveAndProcess(marchId);

        // 野怪必须从地图上被消耗掉：不记这一笔，下一次 viewport 组装时它会原样长回来
        assertThat(world.isConsumed(hunter.monsterCoord))
                .as("打掉的野怪不该重新出现（刷新只能是显式的运营行为，B14 赛季重置）")
                .isTrue();
        assertThat(worldAppService.cellAt(hunter.monsterCoord).entityType())
                .isEqualTo(WorldGenerator.EntityType.EMPTY);

        assertThat(staminaOf(hunter.playerId))
                .as("胜利才扣体力，扣的量来自 mapmonster 表的 staminaCost")
                .isEqualTo(staminaBefore - hunter.monster.staminaCost());
        assertThat(resourceOf(hunter.playerId, "WOOD"))
                .as("掉落走 RewardService，所以受容量上限约束但必定入账")
                .isGreaterThan(woodBefore);
        assertThat(dailyCounter.used("monster_hunt", hunter.playerId,
                com.ironoath.common.time.DayKey.of(System.currentTimeMillis())))
                .as("每日讨伐次数被占用一次").isEqualTo(1L);
        assertThat(dailyCounter.used("pve_season_consumed", "server",
                seasons.timelineRules().seasonId()))
                .as("C20：真的消耗掉一格，才占全服配额的一条（与 losingHunt… 配对）").isEqualTo(1L);

        March after = marches.findById(marchId).orElse(null);
        assertThat(after).as("打完的队伍应当返程而不是留在野怪面前").isNotNull();
        assertThat(after.status()).isEqualTo(March.Status.RETURNING);
        assertThat(after.totalUnits()).as("压倒性兵力下应当有幸存者").isPositive();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(longs = {0, 1})
    @DisplayName("满院与余一床打野：到达结算后的实损、入院与战报一致")
    void occupiedHospitalHunt(long vacant) {
        Hunter hunter = readyHunter(401, 270);
        giveTroops(hunter.playerId, Map.of(hunter.unitId, 8L));
        String id = sendAttack(hunter);
        cityAppService.list(hunter.playerId);
        var hospital = BattleHospitalFixture.prepare(hunter.playerId, vacant, cities, armies, armyAppService);
        arriveAndProcess(id);

        assertThat(marches.findById(id)).as("全军覆没后行军已清理").isEmpty();
        assertThat(armies.findByPlayerId(hunter.playerId).orElseThrow().totalTroops()).isZero();
        hospital.checkAdmission(armies);
        hospital.checkReport(battleReportService, hunter.playerId, true, 8L,
                com.ironoath.battle.BattleType.PVE, battleRules);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(longs = {0, 1})
    @DisplayName("野怪战斗回执按兵阶分摊最终死亡和伤兵，溢出已包含在死亡内")
    void occupiedHospitalOutcome(long vacant) {
        Hunter hunter = readyHunter(401, 270);
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 4L, "unit_infantry_t2", 4L));
        String id = sendAttack(hunter);
        cityAppService.list(hunter.playerId);
        var hospital = BattleHospitalFixture.prepare(hunter.playerId, vacant, cities, armies, armyAppService);
        var march = marches.findById(id).orElseThrow();
        var outcome = monsters.resolve(march, System.currentTimeMillis(), Map.of(hunter.playerId, 8L));

        hospital.checkAdmission(armies);
        assertThat(outcome.overflowDead()).isPositive().isEqualTo(outcome.result().atkOverflowDead());
        assertThat(outcome.woundedByUnitId().values().stream().mapToLong(Long::longValue).sum()).isEqualTo(vacant);
        assertThat(outcome.deadByUnitId().values().stream().mapToLong(Long::longValue).sum())
                .isEqualTo(outcome.result().atkDead());
        outcome.lossesByUnitId().forEach((unit, count) -> assertThat(count).isEqualTo(
                outcome.deadByUnitId().getOrDefault(unit, 0L) + outcome.woundedByUnitId().getOrDefault(unit, 0L)));
    }

    @Test
    @DisplayName("战损按各阶级现有数量比例摊回，不会全扣在某一个阶级头上")
    void lossesAreSpreadAcrossTiersNotDumpedOnOne() {
        Hunter hunter = readyHunter();
        String t1 = "unit_infantry_t1";
        String t3 = "unit_infantry_t3";
        // 两级各 400 个：数量相等 ⇒ 比例分摊应当让两边都掉兵。
        // 若实现是「按最低阶级入账」（B07 的老口径），t3 会一个不掉、t1 被打光
        giveTroops(hunter.playerId, Map.of(t1, 400L, t3, 400L));
        long staminaBefore = staminaOf(hunter.playerId);

        String marchId = sendAttack(hunter);
        arriveAndProcess(marchId);

        ArmyState army = armies.findByPlayerId(hunter.playerId).orElseThrow();
        long lostT1 = 400L - army.countOf(t1);
        long lostT3 = 400L - army.countOf(t3);
        long totalLost = lostT1 + lostT3;
        if (totalLost >= 2L) {
            assertThat(lostT1).as("数量相等的两个阶级应当都承担损失，实际 t1 损失=%d t3 损失=%d",
                    lostT1, lostT3).isPositive();
            assertThat(lostT3).isPositive();
        }
        // 行军途中的兵不在城里；返程到家后才归队，所以这里读到的可能只是留守部分
        assertThat(staminaOf(hunter.playerId)).isLessThanOrEqualTo(staminaBefore);
    }

    @Test
    @DisplayName("B09 验收1：战斗失败不扣体力 —— 失败已经扣了兵，再扣体力是对学习者收两次学费")
    void losingHuntDoesNotChargeStamina() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 1L));
        long staminaBefore = staminaOf(hunter.playerId);

        String marchId = sendAttack(hunter);
        arriveAndProcess(marchId);

        assertThat(staminaOf(hunter.playerId))
                .as("失败不扣体力：首日体验的底线是「前三章零氪可通」，那要求玩家敢试")
                .isEqualTo(staminaBefore);
        assertThat(world.isConsumed(hunter.monsterCoord))
                .as("没打赢的野怪不该消失").isFalse();
        assertThat(dailyCounter.used("monster_hunt", hunter.playerId,
                com.ironoath.common.time.DayKey.of(System.currentTimeMillis())))
                .as("次数照占：否则玩家可以无限次白试，把讨伐变成不需要代价的探路")
                .isEqualTo(1L);
    }

    @Test
    @DisplayName("B09 验收3：每日次数耗尽后出征即被拒，文案明确给出北京时间的下一次重置时刻")
    void dailyLimitIsAnnouncedAtDispatchTime() throws Exception {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 5000L));
        long limit = configs.longParam("MONSTER_HUNT_DAILY_LIMIT");
        String dayKey = DayKey.of(System.currentTimeMillis());
        for (int i = 0; i < limit; i++) {
            assertThat(dailyCounter.tryConsume("monster_hunt", hunter.playerId, dayKey, limit)).isTrue();
        }

        // 出征时就拒，而不是等队伍飞几十分钟站到野怪面前才说 —— 那时玩家什么也做不了
        assertThatThrownBy(() -> sendAttack(hunter))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("北京时间 04:00 重置")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.RATE_LIMITED);

        // 经过出征控制器和响应脱敏，客户端只依赖公开的 msg。
        var request = new MarchReq(newRequestId(), hunter.monsterCoord.x(), hunter.monsterCoord.y(),
                List.of(new MarchUnit("unit_infantry_t1", 5000L)), List.of(), MarchAction.ATTACK);
        var response = mockMvc.perform(post("/world/march").header("X-Player-Id", hunter.playerId)
                        .contentType(MediaType.APPLICATION_JSON).content(JsonUtils.toJson(request)))
                .andExpect(status().isOk()).andReturn().getResponse();
        var body = JsonUtils.readTree(response.getContentAsString(StandardCharsets.UTF_8));
        assertThat(body.path("code").asInt()).isEqualTo(ErrorCode.RATE_LIMITED.code());
        assertThat(body.path("msg").asText())
                .matches("今日讨伐次数已用完（" + limit + " 次），(今日|明日)北京时间 04:00 重置");
        assertThat(body.path("detail").isNull()).isTrue();
        assertThat(dailyCounter.used("monster_hunt", hunter.playerId, dayKey)).isEqualTo(limit);
    }

    @Test
    @DisplayName("讨伐限额按北京时间 04:00 切日，预检和抵达都提示下一次重置而不展示计数键")
    void dailyLimitNamesTheNextBeijingReset() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 5000L));
        March march = marches.findById(sendAttack(hunter)).orElseThrow();
        long limit = configs.longParam("MONSTER_HUNT_DAILY_LIMIT");
        long reset = Instant.parse("2026-12-31T20:00:00Z").toEpochMilli();
        for (long now : List.of(reset - 1, reset)) {
            for (long i = 0; i < limit; i++) {
                assertThat(dailyCounter.tryConsume("monster_hunt", hunter.playerId, DayKey.of(now), limit)).isTrue();
            }
            String expected = "今日讨伐次数已用完（" + limit + " 次），"
                    + (now < reset ? "今日" : "明日") + "北京时间 04:00 重置";
            var handler = new GlobalExceptionHandler();
            BizException precheck = catchThrowableOfType(
                    () -> monsters.precheck(hunter.playerId, march.targetId(), now), BizException.class);
            BizException arrival = catchThrowableOfType(
                    () -> monsters.resolve(march, now, Map.of(hunter.playerId, 1L)), BizException.class);
            for (BizException failure : List.of(precheck, arrival)) {
                assertThat(failure.errorCode()).isEqualTo(ErrorCode.RATE_LIMITED);
                assertThat(handler.handleBiz(failure).withoutDetail().msg()).isEqualTo(expected);
            }
            assertThat(dailyCounter.used("monster_hunt", hunter.playerId, DayKey.of(now))).isEqualTo(limit);
        }
    }

    @Test
    @DisplayName("同为限流码的普通异常仍只公开通用消息")
    void unrelatedRateLimitDetailStaysPrivate() {
        var other = new BizException(ErrorCode.RATE_LIMITED, "diagnostic-only");
        var result = new GlobalExceptionHandler().handleBiz(other).withoutDetail();
        assertThat(result.msg()).isEqualTo(ErrorCode.RATE_LIMITED.msg());
        assertThat(result.detail()).isNull();
    }

    @Test
    @DisplayName("C20：全服 PvE 赛季配额耗尽后出征即被拒，文案说的是「这一季的野怪」而不是「你今天打满了」")
    void seasonQuotaIsAnnouncedSeparatelyFromTheDailyLimit() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 5000L));
        String seasonId = seasons.timelineRules().seasonId();
        long cap = monsters.pveSeasonConsumeCap();
        assertThat(cap).as("分母是派生的（WORLD_SIZE² × 密度 × 比例），不该是 0").isPositive();
        for (long i = 0; i < cap; i++) {
            assertThat(dailyCounter.tryConsume("pve_season_consumed", "server", seasonId, cap))
                    .as("先把全服配额占满（第 %d 次）", i).isTrue();
        }

        BizException thrown = null;
        try {
            sendAttack(hunter);
        } catch (BizException e) {
            thrown = e;
        }
        assertThat(thrown).as("配额占满之后出征必须被拒").isNotNull();
        assertThat(thrown.errorCode()).isEqualTo(ErrorCode.RATE_LIMITED);
        // 两句必须分得开：玩家看到"今日次数已用完"会等明天，
        // 看到"本赛季全服上限"才知道要等下赛季 —— 这是两个完全不同的行动
        assertThat(thrown.getMessage())
                .contains("本赛季全服").contains("不会定时刷新").doesNotContain("明日");
    }

    @Test
    @DisplayName("C20：打输不占全服 PvE 配额 —— 否则 Bot 的失败会把真人的通道吃掉")
    void losingHuntDoesNotConsumeTheSeasonQuota() {
        String seasonId = seasons.timelineRules().seasonId();
        Hunter loser = readyHunter();
        giveTroops(loser.playerId, Map.of("unit_infantry_t1", 1L));

        arriveAndProcess(sendAttack(loser));

        assertThat(world.isConsumed(loser.monsterCoord)).as("前置：这一场确实输了").isFalse();
        assertThat(dailyCounter.used("pve_season_consumed", "server", seasonId))
                .as("格子还在地图上，凭什么记一次全服消耗").isZero();
    }

    @Test
    @DisplayName("体力不足时出征即被拒，文案给出恢复速率与购买这条出路")
    void insufficientStaminaIsAnnouncedWithAWayOut() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 5000L));
        drainStamina(hunter.playerId);

        assertThatThrownBy(() -> sendAttack(hunter))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("体力不足")
                .hasMessageContaining("分钟")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.RESOURCE_NOT_ENOUGH);
    }

    @Test
    @DisplayName("攻击空城在出征时就被拒：提示必须出现在玩家还能改主意的时刻")
    void attackingEmptyCityIsRejectedAtDispatchTime() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 5000L));
        Coord victimCoord = Coord.of(hunter.home.x() + 3, hunter.home.y() + 1);
        String victim = newPlayerAt(victimCoord.x(), victimCoord.y());
        liftProtection(victim);
        // 守方战力与攻方相同 ⇒ 圈层放行，于是会走到「守军为空」这道门。
        // 攻方战力必须用重算后的值：存档里的 matchPower 是给兵之前的，
        // 而 AttackGuardService 会当场重算，用旧值设定守方就会落到圈层外
        long attackerPower = powerRefreshService.refresh(hunter.playerId).matchPower();
        PlayerSave victimSave = players.findByPlayerId(victim).orElseThrow();
        victimSave.setPower(new com.ironoath.core.player.PlayerPower(
                attackerPower * 2, attackerPower, attackerPower));
        players.save(victimSave);

        // PVP 结算已交付，所以拒绝的理由不再是「未实现」，而是「城内没有驻军」
        assertThatThrownBy(() -> marchAppService.send(hunter.playerId, new MarchReq(newRequestId(),
                victimCoord.x(), victimCoord.y(),
                List.of(new MarchUnit("unit_infantry_t1", 10L)), List.of(), MarchAction.ATTACK)))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.WORLD_TARGET_INVALID);
    }

    // ---------- 战报 ----------

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullAndEmptySource
    @DisplayName("副一留空时出征、快照和战斗保留副二站位，讨伐战报只列参战武将")
    void sparseMarchKeepsSlotsUntilHuntReport(String vacancy) {
        Hunter hunter = readyHunter();
        String main = "hero_ssr_01";
        String deputy = "hero_ssr_02";
        var roster = new HeroRoster();
        roster.obtain(main);
        roster.obtain(deputy);
        assertThat(heroes.insertIfAbsent(hunter.playerId, roster)).isTrue();
        giveTroops(hunter.playerId, Map.of(hunter.unitId, hunter.overwhelming));
        MarchReq request = new MarchReq(newRequestId(), hunter.monsterCoord.x(), hunter.monsterCoord.y(),
                List.of(new MarchUnit(hunter.unitId, hunter.overwhelming)),
                Arrays.asList(main, vacancy, deputy), MarchAction.ATTACK);
        var view = marchAppService.send(hunter.playerId, request).march();
        assertThat(view.heroes()).containsExactly(main, "", deputy);
        March saved = marches.findById(view.marchId()).orElseThrow();
        March restored = March.fromSnapshot(saved.snapshot());
        assertThat(restored.heroes()).isEqualTo(view.heroes());
        assertThat(heroMapper.snapshotsForMarch(restored)).extracting(HeroSnapshot::slot).containsExactly(0, 2);

        arriveAndProcess(view.marchId());
        assertThat(battleReports.reportsOf(hunter.playerId)).singleElement().satisfies(report ->
                assertThat(report.attackerHeroIds()).containsExactly(main, deputy));
    }

    @Test
    @DisplayName("讨伐产生一份可回放的战报：列表给摘要、详情给逐回合数据，seed 与内核算出的一致")
    void huntProducesAReplayableBattleReport() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of(hunter.unitId, hunter.overwhelming));
        String marchId = sendAttack(hunter);
        arriveAndProcess(marchId);

        BattleReportListResp list = battleReportService.list(hunter.playerId);
        assertThat(list.reports()).as("打赢打输都该有战报：玩家最想复盘的恰恰是输的那一场").hasSize(1);
        BattleReportBrief brief = list.reports().get(0);
        assertThat(brief.opponentId()).isEqualTo(hunter.monster.id());
        assertThat(brief.opponentName())
                .as("对手名由服务端下发，客户端不得自行拼接（否则与日志、客服工单里的称呼对不上）")
                .isEqualTo(hunter.monster.name());
        assertThat(brief.battleType().name()).isEqualTo("PVE");
        assertThat(brief.won()).as("压倒性兵力应当获胜").isTrue();
        assertThat(brief.totalRounds()).isPositive();
        assertThat(brief.expiresAt()).isGreaterThan(brief.createdAt());

        BattleReportResp detail = battleReportService.open(hunter.playerId, brief.reportId());
        assertThat(detail.result().rounds()).hasSize(brief.totalRounds());
        assertThat(detail.playback().roundMs())
                .as("回放时长参数取自配置表：客户端写死一份就是第二个家（表现层参数也是参数）")
                .isEqualTo(configs.longParam("BATTLE_ROUND_DISPLAY_MS"));
        assertThat(detail.playback().speeds())
                .as("倍速档位原样下发字符串，解析只在客户端那一处（BattlePlayback.parseSpeeds）")
                .isEqualTo(configs.stringParam("BATTLE_PLAYBACK_SPEEDS"));
        assertThat(detail.result().seed())
                .as("seed 必须随战报下发：凭它 + 双方构成可以 100% 复算（铁律 4）")
                .isNotZero();
        RoundView first = detail.result().rounds().get(0);
        assertThat(first.round()).isEqualTo(1);
        assertThat(first.attackerUnits()).as("第一回合攻方必须有兵").isNotEmpty();
        assertThat(first.defenderUnits()).as("第一回合守方必须有兵").isNotEmpty();
        assertThat(first.attackerAttack()).isPositive();
        assertThat(first.defenderDefense()).isPositive();
        assertThat(first.attritionFixed())
                .as("减员系数是 B05 §1.4 的核心中间量，公示它才能让战报可解释")
                .isPositive();
        // 回合号必须连续递增：客户端的时间轴按下标推进，跳号会让回放卡在某一帧
        for (int i = 0; i < detail.result().rounds().size(); i++) {
            assertThat(detail.result().rounds().get(i).round()).isEqualTo(i + 1);
        }
    }

    @Test
    @DisplayName("别人的战报一律回「不存在」：回「不属于你」等于给一个探测战报 id 的接口")
    void battleReportIsNotLeakedToOtherPlayers() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of(hunter.unitId, hunter.overwhelming));
        arriveAndProcess(sendAttack(hunter));
        assertThat(world.isConsumed(hunter.monsterCoord)).as("必须先证明真实战斗胜利而非只注入击杀事件").isTrue();
        String reportId = battleReportService.list(hunter.playerId).reports().get(0).reportId();

        String stranger = newPlayerAt(300, 300);
        assertThatThrownBy(() -> battleReportService.open(stranger, reportId))
                .isInstanceOf(BizException.class)
                .as("PVP 战报含对方的兵力构成，那是侦查才能拿到的情报")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND);
        assertThatThrownBy(() -> battleReportService.open(hunter.playerId, "battle_不存在的id"))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND);
    }

    @Test
    @DisplayName("过期战报明确说「已过期」而不是回一个空回放，且会被惰性清理掉")
    void expiredBattleReportIsRejectedThenPurged() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of(hunter.unitId, hunter.overwhelming));
        arriveAndProcess(sendAttack(hunter));
        BattleReport fresh = battleReports.reportsOf(hunter.playerId).get(0);

        // 造一份「一生下来就过期」的战报：expiresAt == createdAt，expired(now) 即为真
        BattleReport expired = new BattleReport("battle_expired_for_test", fresh.ownerId(),
                fresh.attackerId(), fresh.defenderId(), fresh.defenderName(), fresh.attackerName(),
                fresh.battleType(),
                fresh.attackerHeroIds(), fresh.defenderHeroIds(), fresh.result(),
                fresh.createdAt(), fresh.createdAt());
        battleReports.save(expired);

        assertThatThrownBy(() -> battleReportService.open(hunter.playerId, "battle_expired_for_test"))
                .isInstanceOf(BizException.class)
                .as("过期但还没被清理到时，必须说清楚是过期 —— 回一个「8 回合、0 条回合数据」"
                        + "的空回放会让玩家以为战报坏了")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.BATTLE_REPORT_EXPIRED);

        // 列表入口会触发惰性清理（不跑定时器），清理后同一份战报变成「不存在」
        battleReportService.list(hunter.playerId);
        assertThat(battleReports.findById("battle_expired_for_test")).isEmpty();
        assertThatThrownBy(() -> battleReportService.open(hunter.playerId, "battle_expired_for_test"))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND);
    }

    // ---------- 夹具 ----------

    /** 一个准备好讨伐的猎人：落在世界中心、解除新手保护、找到一只小怪、备好压倒性兵力。 */
    @Test
    @DisplayName("击杀野怪发布 KILL_MONSTER（B12 §1：目标=mapmonster 行 id，打赢才发）")
    void winningHuntPublishesKillEvent() {
        Hunter hunter = readyHunter();
        giveTroops(hunter.playerId, Map.of(hunter.unitId, hunter.overwhelming));
        String marchId = sendAttack(hunter);
        var captured = new java.util.ArrayList<com.ironoath.core.event.GameEvent>();
        questBus.subscribe(com.ironoath.core.quest.GoalType.KILL_MONSTER, captured::add);

        arriveAndProcess(marchId);

        assertThat(captured).as("打赢一场野怪应当恰好发一个事件").hasSize(1);
        assertThat(captured.get(0).playerId()).isEqualTo(hunter.playerId);
        assertThat(captured.get(0).targetId())
                .as("击杀事件仍保留真实 mapmonster 行 id，任意等级任务由目标为空匹配")
                .isEqualTo(hunter.monster.id());
        assertThat(captured.get(0).amount()).isEqualTo(1L);
        assertThat(captured.get(0).factId()).as("主题活动以真实独立行军身份去重，不用野怪坐标或HTTP请求身份")
                .isEqualTo("solo-monster:"+marchId);
        marchAppService.processDue(hunter.playerId,System.currentTimeMillis());
        assertThat(captured).as("同一真实行军再次到期处理不重复发布胜利事实").hasSize(1);
    }

    private record Hunter(String playerId, Coord home, Coord monsterCoord, MapmonsterCfg monster,
                          String unitId, long overwhelming) {
    }

    private Hunter readyHunter() {
        return readyHunter(256, 256);
    }

    @Test
    @DisplayName("外圈同号首战：真实Lv5胜利推进任意等级主线04，旧Lv1定义不重置已领前置")
    void outerRingVictoryCompletesFirstBattleForExistingLevelOneQuest() {
        Hunter hunter = readyHunter(401, 270);
        assertThat(hunter.monster.level()).isEqualTo(5L);
        seedExistingFirstBattleQuest(hunter.playerId, false);
        giveTroops(hunter.playerId, Map.of(hunter.unitId, hunter.overwhelming));
        arriveAndProcess(sendAttack(hunter));
        var entry = quests.entryOf(hunter.playerId, "quest_main_04").orElseThrow();
        assertThat(entry.current()).as("真实非Lv1胜利也应完成首战主线").isEqualTo(1L);
        assertThat(entry.goalTarget()).as("旧存档定义从当前表重建为任意等级").isNull();
        assertThat(entry.claimed()).as("打赢不代替普通领奖").isFalse();
        assertThat(quests.entryOf(hunter.playerId, "quest_main_03").orElseThrow().claimed()).isTrue();
    }

    @Test
    @DisplayName("外圈首战失败不推进任意等级任务；已领主线04重建定义后保留领取与计数")
    void outerRingLossDoesNotCompleteAndClaimedFirstBattleStaysClaimed() {
        Hunter hunter = readyHunter(401, 270);
        seedExistingFirstBattleQuest(hunter.playerId, false);
        giveTroops(hunter.playerId, Map.of("unit_infantry_t1", 1L));
        arriveAndProcess(sendAttack(hunter));
        assertThat(world.isConsumed(hunter.monsterCoord)).isFalse();
        assertThat(quests.entryOf(hunter.playerId, "quest_main_04").orElseThrow().current()).isZero();
        seedExistingFirstBattleQuest(hunter.playerId, true);
        var retained = quests.entryOf(hunter.playerId, "quest_main_04").orElseThrow();
        assertThat(retained.goalTarget()).isNull();
        assertThat(retained.current()).isEqualTo(1L);
        assertThat(retained.claimed()).as("表热更不重置已领状态或创造重复领奖").isTrue();
    }

    /** 仅测试夹具：已有F29任务账本的定义仍限定Lv1，前置三条已正常领过。 */
    private void seedExistingFirstBattleQuest(String playerId, boolean firstBattleClaimed) {
        var entries = questRules.quests().stream().map(row -> {
            var def = row.def();
            boolean previous = List.of("quest_main_01", "quest_main_02", "quest_main_03").contains(def.questId());
            boolean first = "quest_main_04".equals(def.questId());
            return new com.ironoath.core.quest.QuestProgress.Entry(def.questId(), def.type(),
                    def.goalType(), first ? "mapmonster_lv01" : def.goalTarget(), def.goalValue(),
                    def.preQuestId(), previous || first && firstBattleClaimed ? def.goalValue() : 0L,
                    previous || first && firstBattleClaimed);
        }).toList();
        long now = System.currentTimeMillis();
        questStore.save(playerId, new com.ironoath.web.quest.QuestProgressStore.State(playerId, entries,
                com.ironoath.common.time.DayKey.of(now), com.ironoath.common.time.WeekKey.of(now)));
    }

    private Hunter readyHunter(int homeX, int homeY) {
        String playerId = newPlayerAt(homeX, homeY);
        liftProtection(playerId);
        Coord home = worldAppService.homeOf(playerId);

        Coord monsterCoord = null;
        MapmonsterCfg monster = null;
        for (int radius = 1; radius <= 40 && monsterCoord == null; radius++) {
            for (int dx = -radius; dx <= radius && monsterCoord == null; dx++) {
                for (int dy = -radius; dy <= radius && monsterCoord == null; dy++) {
                    if (Math.max(Math.abs(dx), Math.abs(dy)) != radius) {
                        continue;
                    }
                    Coord candidate = Coord.of(home.x() + dx, home.y() + dy);
                    if (!candidate.withinWorld(512) || world.cityAt(candidate).isPresent()) {
                        continue;
                    }
                    WorldGenerator.Cell cell = worldAppService.cellAt(candidate);
                    if (cell.entityType() == WorldGenerator.EntityType.MONSTER) {
                        monsterCoord = candidate;
                        monster = configs.get(MapmonsterCfg.class, cell.entityId());
                    }
                }
            }
        }
        assertThat(monsterCoord).as("夹具城附近40格内必须能找到野怪").isNotNull();

        long monsterTotal = monster.infantryCount() + monster.cavalryCount()
                + monster.archerCount() + monster.siegeCount();
        String unitId = "unit_infantry_t" + monster.unitTier();
        // 兵力由各用例自己给：giveTroops 是累加的，在这里预置会让「必败」用例其实必胜
        return new Hunter(playerId, home, monsterCoord, monster, unitId, monsterTotal * 30L);
    }

    /** 把玩家现有的全部兵力派出去（混编时会带上每一个阶级，这正是战损摊回要验的形状）。 */
    private String sendAttack(Hunter hunter) {
        ArmyState army = armies.findByPlayerId(hunter.playerId).orElseThrow();
        List<MarchUnit> units = new ArrayList<>();
        army.troops().forEach((unitId, count) -> {
            if (count > 0L) {
                units.add(new MarchUnit(unitId, count));
            }
        });
        assertThat(units).as("夹具必须先给兵").isNotEmpty();
        return marchAppService.send(hunter.playerId, new MarchReq(newRequestId(),
                hunter.monsterCoord.x(), hunter.monsterCoord.y(), units,
                List.of(), MarchAction.ATTACK)).march().marchId();
    }

    /**
     * 把行军推进到「已到点」并触发到期扫描。服务端不跑定时器，测试也不 sleep。
     *
     * <p>做法是把 arriveAt 改成本段的<b>起点</b>而不是某个传进来的时刻：
     * 传进来的往往是未来（原始的 arriveAt），那样到期扫描会认为「还没到点」，
     * 测试就会看到状态没推进却找不到原因。
     */
    private void arriveAndProcess(String marchId) {
        March march = marches.findById(marchId).orElseThrow();
        long version = marches.versionOf(marchId);
        march.restore(march.startAt(), march.returnArriveAt(), march.returnStartAt(),
                march.returnFrom(), march.load(), march.status(), march.gatherStartAt(),
                march.units());
        marches.save(march, version);
        dueQueue.reschedule(marchId, march.startAt());
        marchAppService.processDue(march.playerId(), System.currentTimeMillis());
    }

    private void giveTroops(String playerId, Map<String, Long> byUnitId) {
        if (armies.findByPlayerId(playerId).isEmpty()) {
            armies.insertIfAbsent(playerId, new ArmyState());
        }
        ArmyState army = armies.findByPlayerId(playerId).orElseThrow();
        long version = armies.versionOf(playerId);
        byUnitId.forEach(army::add);
        armies.save(playerId, army, version);
    }

    private long staminaOf(String playerId) {
        return players.findByPlayerId(playerId).orElseThrow()
                .resource(StaminaService.RESOURCE_ID).current();
    }

    private void drainStamina(String playerId) {
        setResource(playerId, StaminaService.RESOURCE_ID, 0L);
    }

    private long resourceOf(String playerId, String resourceId) {
        return players.findByPlayerId(playerId).orElseThrow().resource(resourceId).current();
    }

    private void setResource(String playerId, String resourceId, long amount) {
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        var s = save.resource(resourceId);
        save.putResource(resourceId, new com.ironoath.core.player.PlayerResourceState(
                amount, Math.max(s.cap(), amount), s.protectedAmount(), s.perHour(), s.lastSettle()));
        players.save(save);
    }

    private void liftProtection(String playerId) {
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        save.setProtectUntil(null);
        players.save(save);
    }

    private String newPlayerAt(int x, int y) {
        String playerId = playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(), "讨伐测试", 1_700_000_000_000L, ""))
                .playerId();
        assertThat(world.placeCity(playerId, Coord.of(x, y)))
                .as("夹具必须能把城放到 (%d,%d)", x, y).isTrue();
        return playerId;
    }

    private static String newRequestId() {
        return "req-" + UUID.randomUUID();
    }

    @Autowired private com.ironoath.web.quest.QuestAppService permanentQuests;
    private long pveWins(String uid) {
        var row=permanentQuests.list(uid).quests().stream().filter(q->q.questId().equals("quest_achievement_pve_10")).findFirst();
        assertThat(row).as("PvE永久成就必须下发").isPresent();return row.orElseThrow().current();
    }
    @Test void actualMonsterVictoryCountsOnceOnlyAfterArrivalAndRepeatedDueProcessingCannotAdd() {
        Hunter hunter=readyHunter();giveTroops(hunter.playerId,Map.of(hunter.unitId,hunter.overwhelming));
        String marchId=sendAttack(hunter);
        assertThat(pveWins(hunter.playerId)).as("派兵不是胜利").isZero();
        arriveAndProcess(marchId);assertThat(world.isConsumed(hunter.monsterCoord)).isTrue();
        assertThat(pveWins(hunter.playerId)).isEqualTo(1);
        marchAppService.processDue(hunter.playerId,System.currentTimeMillis());
        assertThat(pveWins(hunter.playerId)).isEqualTo(1);
    }
    @Test void actualMonsterDefeatDoesNotCreatePveVictoryFact() {
        Hunter hunter=readyHunter();giveTroops(hunter.playerId,Map.of("unit_infantry_t1",1L));
        String marchId=sendAttack(hunter);arriveAndProcess(marchId);
        assertThat(world.isConsumed(hunter.monsterCoord)).isFalse();assertThat(pveWins(hunter.playerId)).isZero();
    }

    private com.ironoath.web.dto.generated.QuestView firstKill(Hunter hunter) {
        return permanentQuests.list(hunter.playerId).quests().stream()
                .filter(q -> q.questId().equals(String.format("quest_firstkill_lv%02d", hunter.monster.level())))
                .findFirst().orElseThrow(() -> new AssertionError("Missing level-specific first kill"));
    }
    private Long firstAt(Object entry) throws Exception {
        return (Long) entry.getClass().getMethod("firstVictoryAt").invoke(entry);
    }
    @Test void soloVictoryQualifiesOnlyOnArrivalAndNormalDropsRemainSeparate() throws Exception {
        Hunter hunter=readyHunter();giveTroops(hunter.playerId,Map.of(hunter.unitId,hunter.overwhelming));
        long gold=players.findByPlayerId(hunter.playerId).orElseThrow().resource("GOLD").current();
        assertThat(firstKill(hunter).claimable()).isFalse();
        String marchId=sendAttack(hunter);
        assertThat(firstKill(hunter).current()).isZero();
        long before=System.currentTimeMillis();arriveAndProcess(marchId);long after=System.currentTimeMillis();
        var row=firstKill(hunter);assertThat(row.claimable()).isTrue();
        assertThat(row.rewards()).singleElement().satisfies(r -> assertThat(r.count()).isEqualTo(10));
        assertThat(firstAt(row)).isBetween(before,after);
        assertThat(players.findByPlayerId(hunter.playerId).orElseThrow().resource("GOLD").current()).isEqualTo(gold+hunter.monster.dropGold());
        marchAppService.processDue(hunter.playerId,System.currentTimeMillis());
        assertThat(firstAt(firstKill(hunter))).isEqualTo(firstAt(row));
        permanentQuests.claim(hunter.playerId,new com.ironoath.web.dto.generated.QuestClaimReq(newRequestId(),row.questId(),null));
        assertThat(firstKill(hunter).claimed()).isTrue();assertThat(firstAt(firstKill(hunter))).isEqualTo(firstAt(row));
        assertThat(players.findByPlayerId(hunter.playerId).orElseThrow().resource("GOLD").current()).isEqualTo(gold+hunter.monster.dropGold()+10);
    }
    @Test void realDefeatCannotQualifyAnyFirstKillLevel() {
        Hunter hunter=readyHunter();giveTroops(hunter.playerId,Map.of("unit_infantry_t1",1L));
        arriveAndProcess(sendAttack(hunter));assertThat(world.isConsumed(hunter.monsterCoord)).isFalse();
        assertThat(firstKill(hunter).claimable()).isFalse();assertThat(firstKill(hunter).current()).isZero();
    }


    @Test void secondActualSoloWinAtAnotherCoordinateNeverChangesTimeOrReopensClaim() throws Exception {
        Hunter first=readyHunter();giveTroops(first.playerId,Map.of(first.unitId,first.overwhelming));
        String marchId=sendAttack(first);arriveAndProcess(marchId);var row=firstKill(first);
        permanentQuests.claim(first.playerId,new com.ironoath.web.dto.generated.QuestClaimReq(newRequestId(),row.questId(),null));
        March returning=marches.findById(marchId).orElseThrow();marchAppService.processDue(first.playerId,returning.returnArriveAt()+1);
        Coord next=null;
        for(int dx=-35;dx<=35&&next==null;dx++) for(int dy=-35;dy<=35&&next==null;dy++) {
            Coord coord=Coord.of(first.home.x()+dx,first.home.y()+dy);
            if(!coord.withinWorld(512)||coord.equals(first.monsterCoord)||world.cityAt(coord).isPresent())continue;
            var cell=worldAppService.cellAt(coord);
            if(cell.entityType()==WorldGenerator.EntityType.MONSTER&&configs.get(MapmonsterCfg.class,cell.entityId()).level()==first.monster.level())next=coord;
        }
        assertThat(next).isNotNull();Hunter second=new Hunter(first.playerId,first.home,next,first.monster,first.unitId,first.overwhelming);
        giveTroops(first.playerId,Map.of(first.unitId,first.overwhelming));
        long before=players.findByPlayerId(first.playerId).orElseThrow().resource("GOLD").current();
        arriveAndProcess(sendAttack(second));assertThat(world.isConsumed(next)).isTrue();
        var again=firstKill(first);assertThat(again.current()).isEqualTo(1);assertThat(again.claimed()).isTrue();
        assertThat(firstAt(again)).isEqualTo(firstAt(row));
        assertThat(players.findByPlayerId(first.playerId).orElseThrow().resource("GOLD").current()).isEqualTo(before+first.monster.dropGold());
    }

    @Test
    @DisplayName("讨伐抵达时按已完成治疗腾出的床位收治")
    void dueTreatmentAtMonsterArrival() {
        Hunter hunter = readyHunter(401, 270);
        giveTroops(hunter.playerId, Map.of(hunter.unitId, 8L));
        String march = sendAttack(hunter);
        cityAppService.list(hunter.playerId);
        var hospital = BattleHospitalFixture.prepare(hunter.playerId, 0L, cities, armies, armyAppService);
        String hospitalHelp = hospital.dueTreatmentWithHelp(players, armies, armyAppService, social);
        arriveAndProcess(march);

        var brief = battleReportService.list(hunter.playerId).reports().get(0);
        var result = battleReportService.open(hunter.playerId, brief.reportId()).result();
        assertThat(result.attackerDead()).isEqualTo(2L);
        assertThat(result.attackerWounded()).isEqualTo(6L);
        assertThat(result.attackerOverflowDead()).isZero();
        var army = armies.findByPlayerId(hunter.playerId).orElseThrow();
        assertThat(army.totalTroops()).isEqualTo(hospital.occupied());
        assertThat(army.totalWounded()).isEqualTo(6L);
        assertThat(army.treatFinishAt()).isNull();
        assertThat(social.helpRequest(hospitalHelp)).as("归队后应撤回本批求助").isEmpty();
    }
}
