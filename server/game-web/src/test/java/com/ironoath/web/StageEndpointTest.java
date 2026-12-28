package com.ironoath.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.battle.Winner;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.StageCfg;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.config.cfg.HeroCfg;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardType;
import com.ironoath.web.dto.generated.StageReward;
import org.springframework.test.util.ReflectionTestUtils;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.resource.ResourceIds;
import com.ironoath.core.stage.StageProgressRepository;
import com.ironoath.web.battle.BattleReportService;
import com.ironoath.web.dto.generated.ChallengeStageReq;
import com.ironoath.web.dto.generated.ChallengeStageResp;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.StageEntry;
import com.ironoath.web.dto.generated.StageProgressView;
import com.ironoath.web.dto.generated.StageUnit;
import com.ironoath.web.dto.generated.SweepReq;
import com.ironoath.web.dto.generated.SweepResp;
import com.ironoath.web.dto.generated.TreatReq;
import com.ironoath.web.reward.ServerSeedSource;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.social.TestSquads;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.core.city.BuildingInstance;
import com.ironoath.core.city.BuildingStatus;
import com.ironoath.core.city.CityState;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.StageAppService;
import com.ironoath.web.service.StaminaService;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import com.ironoath.web.store.memory.InMemoryCityStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import com.ironoath.web.store.memory.InMemoryStageProgressStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.SpringBootTest.WebEnvironment;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 职责：B09 §4/§6 章节副本的验证 —— 验收 2（扫荡与手动战斗逐字段一致）、验收 9（10 次只发 1 个请求）、
 * 验收 10（三星条件判定）、以及线性解锁与 BOSS 机制的响亮拒绝。
 * 依赖：Spring Boot Test；test profile。
 *
 * <p>验收 2 对照同一服务端时间和种子的两条 HTTP 链路，比较实际战报、兵力与余额。
 * 另用战报里的 seed 复算，区分战斗内核和落档阶段的偏差。
 */
@SpringBootTest(webEnvironment = WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class StageEndpointTest {

    @LocalServerPort private int serverPort;
    @Autowired private TestRestTemplate http;
    @Autowired private com.ironoath.core.event.GameEventBus questBus;


    private static final String STAGE_1 = "stage_01_01";
    private static final String STAGE_2 = "stage_01_02";
    private static final String BOSS_1 = "stage_01_10";
    private static final String UNIT = "unit_infantry_t1";

    @Autowired private ConfigRegistry configs;
    @Autowired private PlayerInitService playerInitService;
    @Autowired private StageAppService stageAppService;
    @Autowired private CityAppService cityAppService;
    @Autowired private com.ironoath.web.service.ArmyAppService armyAppService;
    @Autowired private BattleReportService battleReports;
    @Autowired private com.ironoath.web.battle.BattleReportStore reportStore;

    @Autowired private PlayerRepository players;
    @Autowired private com.ironoath.core.city.CityRepository cities;
    @Autowired private ArmyRepository armies;
    @Autowired private SocialStore socialStore;
    @Autowired private StageProgressRepository progressRepo;
    @Autowired private com.ironoath.core.bag.InventoryRepository inventories;
    @Autowired private com.ironoath.core.hero.HeroRepository heroes;

    @BeforeEach
    void resetStores() {
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
        ((InMemoryArmyStore) armies).clear();
        ((InMemoryStageProgressStore) progressRepo).clear();
    }

    // 为什么是 200 而不是"压倒性的 5000"：**这条用例原来会间歇性变红**。
    // 攻方损失 ≈ 敌方兵力 / LANCHESTER_K = 10/7 ≈ 1.43，而战斗带 ±5% 浮动 ⇒ 取整后落在
    // 1 与 0 的边界上。2026-09-21 实测（同一条用例各跑 12 次）：派 **5000** 时 8 次得到空损失行、
    // 4 次得到 1 行；派 **20000** 时 12 次全空；而派 **200 / 500 / 1000** 时 12 次全是确定的 1 行。
    // 也就是说：损失只由"敌方兵力 / K"决定，与带多少兵无关 ⇒ 兵力越大反而越容易失去"有损失行"
    // 这个前提，而下面那条逐行断言（展示名不许混进 `unit_` 编号）正是靠它避免空判。
    // 换成 200 之后 200 打 10 依然压倒性取胜（三星判据不变），但"有 1 个伤兵"变成确定性事实。
    private static final long SENT = 200L;

    @ParameterizedTest
    @NullAndEmptySource
    void sparseLineupPreservesCombatSlotsAndRecordsOnlyPresentHeroes(String emptySlot) {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        String main = "hero_ssr_01";
        String deputy = "hero_ssr_02";
        var existing = heroes.findByPlayerId(playerId);
        var roster = existing.orElseGet(com.ironoath.core.hero.HeroRoster::new);
        for (String id : List.of(main, deputy)) {
            if (!roster.owns(id)) {
                roster.restoreHero(new com.ironoath.core.hero.HeroInstance(id, 1, 0L, 1, 0, 1, 1));
            }
        }
        if (existing.isPresent()) {
            heroes.save(playerId, roster, heroes.versionOf(playerId));
        } else {
            assertThat(heroes.insertIfAbsent(playerId, roster)).isTrue();
        }

        var slots = java.util.Arrays.asList(main, emptySlot, deputy);
        var request = new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), slots);
        long stamina = staminaOf(playerId);
        JsonNode data = postData("/stage/challenge", playerId, request);
        var report = reportStore.findById(data.path("reportId").asText()).orElseThrow();
        assertThat(report.attackerHeroIds()).containsExactly(main, deputy);
        var replay = stageAppService.execute(stageOf(STAGE_1), playerId, Map.of(UNIT, SENT), slots,
                report.result().seed(), report.createdAt());
        assertThat(report.result()).isEqualTo(replay.result());
        assertThat(armies.findByPlayerId(playerId).orElseThrow().countOf(UNIT))
                .isEqualTo(SENT - replay.lossesByUnitId().getOrDefault(UNIT, 0L));
        assertThat(staminaOf(playerId)).isEqualTo(stamina - data.get("staminaCharged").longValue());
    }

    @Test
    @DisplayName("重复出战武将由HTTP入口拒绝，兵力体力与关卡进度均不改变")
    void duplicateChallengeHeroesAreRejectedBeforeBattleWrites() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        String heroId = "hero_ssr_02";
        var roster = heroes.findByPlayerId(playerId).orElseGet(com.ironoath.core.hero.HeroRoster::new);
        if (!roster.owns(heroId)) {
            roster.restoreHero(new com.ironoath.core.hero.HeroInstance(heroId, 40, 0L, 1, 0, 1, 1));
        }
        roster.hero(heroId).equip(com.ironoath.core.hero.EquipSlot.WEAPON, "eq_pojun_blade");
        roster.hero(heroId).equip(com.ironoath.core.hero.EquipSlot.ARMOR, "eq_pojun_plate");
        if (heroes.findByPlayerId(playerId).isEmpty()) {
            assertThat(heroes.insertIfAbsent(playerId, roster)).isTrue();
        } else {
            heroes.save(playerId, roster, heroes.versionOf(playerId));
        }
        // 先完成列表的惰性初始化，让拒绝前后的比较只覆盖这一次挑战。
        var before = stageAppService.list(playerId).stages();
        long staminaBefore = staminaOf(playerId);
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Player-Id", playerId);
        headers.setContentType(MediaType.APPLICATION_JSON);
        var request = new ChallengeStageReq(newRequestId(), STAGE_1,
                List.of(new StageUnit(UNIT, SENT)), List.of(heroId, heroId));
        ResponseEntity<String> response = http.postForEntity(
                "http://127.0.0.1:" + serverPort + "/stage/challenge",
                new HttpEntity<>(JsonUtils.toJson(request), headers), String.class);
        JsonNode reply = JsonUtils.readTree(response.getBody());
        assertThat(response.getStatusCode().value()).isEqualTo(200);
        assertThat(reply.path("code").asInt()).isEqualTo(ErrorCode.PARAM_INVALID.code());
        assertThat(armies.findByPlayerId(playerId).orElseThrow().countOf(UNIT)).isEqualTo(SENT);
        assertThat(staminaOf(playerId)).isEqualTo(staminaBefore);
        assertThat(stageAppService.list(playerId).stages()).isEqualTo(before);
    }

    @Test
    @DisplayName("验收10：压倒性胜利拿满三星，失败拿 0 星，且星级只升不降")
    void starsReflectTheThreeConditions() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));

        giveHospital(playerId, 5);
        ChallengeStageResp won = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        assertThat(won.stars().cleared()).isTrue();
        assertThat(won.stars().noLoss())
                .as("无损 = 己方阵亡为 0。200 打 10 时期望损失约 10/7 ≈ 1.4 个兵，"
                        + "按 PVE 死亡比例 0.20 算阵亡约 0.3 个 ⇒ 取整为 0；那 1 个伤兵由医院接住，"
                        + "所以无损可达。**没有医院时这一星拿不到** —— 内核把超容量的伤兵算作永久死亡，"
                        + "这正是第一章主城门槛对齐到医院可用的 5 级的原因")
                .isTrue();
        assertThat(won.stars().withinRounds())
                .as("限时三星：压倒性兵力应当在上限回合内取胜").isTrue();
        assertThat(won.stars().total()).as("三星应当全部拿到").isEqualTo(3);
        assertThat(won.progress().stars()).isEqualTo(3);
        assertHistoryConditions(won.progress(), true, true, true);
        assertThat(won.starsEarned()).isEqualTo(3);
        // 损失行是**直接画给玩家看**的：客户端没有 unit 表数据（B00 铁律），服务端不给名字，
        // 界面就只能印 `unit_infantry_t1 −1` —— #255 建筑名 / #268 资源名 / #278 技能名 /
        // #281 碎片名 / #288 赛季行 id 同族第八处。
        //
        // 载体是**另一场 2000 打 10**，不是上面那场 5000：实测 5000 时怪在第一回合就被清空、
        // 己方 `losses=[]`，拿它断言"每行都带名字"就是恒真的空判（这条断言自 3037720 起一直红着，
        // 因为 Java 套件不在 check.sh 与 test-client.sh 里，只有 build.sh 跑到）。
        // 2000 / 500 / 120 / 60 都会留下 1 个伤兵，30 留 2 个 —— 取 2000 是要它同时满足"压倒性胜利"。
        String woundedPlayer = newPlayer();
        giveTroops(woundedPlayer, Map.of(UNIT, 2000L));
        giveHospital(woundedPlayer, 5);
        ChallengeStageResp wounded = stageAppService.challenge(woundedPlayer,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, 2000L)), List.of()));
        assertThat(wounded.losses())
                .as("这一仗有伤兵，损失行必须非空（否则下面的逐行断言就是空判）")
                .isNotEmpty()
                .allSatisfy(loss -> {
                    assertThat(loss.name()).as("展示名由服务端下发，且不许混进内部编号").isNotBlank();
                    assertThat(loss.name()).doesNotContain("unit_");
                    assertThat(loss.unitId()).as("id 仍然带着，供客户端定位是哪一行（只是不印给玩家）")
                            .startsWith("unit_");
                });
        assertThat(won.staminaCharged())
                .as("胜利才扣体力（B09 验收 1）").isEqualTo(stageOf(STAGE_1).staminaCost());

        // 失败：1 个兵打 10 个兵
        String loser = newPlayer();
        giveTroops(loser, Map.of(UNIT, 1L));
        ChallengeStageResp lost = stageAppService.challenge(loser,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, 1L)), List.of()));
        assertThat(lost.stars().total()).isZero();
        assertThat(lost.staminaCharged()).as("失败不扣体力：失败已经扣了兵，再扣体力是收两次学费").isZero();
        assertThat(lost.staminaCost()).as("应付多少仍然照实下发，玩家才知道这一关的门槛").isPositive();

        // 星级只升不降：重打一次，星级不变。
        // 兵力按**当前实际持有量**填，不写死 5000：上面那场 5000 打 10 实测零损失（怪在第一回合就被清空），
        // 但"打完还剩多少"不该由本测试假设 —— 一旦哪天有损失，写死的数会让请求超过持有量而整个失败。
        long remaining = armies.findByPlayerId(playerId).orElseThrow().countOf(UNIT);
        ChallengeStageResp retry = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, remaining)), List.of()));
        assertThat(retry.progress().stars())
                .as("重试打得更差不该扣星：扣星会让玩家因为怕掉星而不敢重试，"
                        + "而重试正是养成的动力")
                .isEqualTo(3);
    }

    @ParameterizedTest
    @CsvSource({
            "false,1,DRAW", "false,4,DEFENDER", "false,5000,ATTACKER",
            "true,1,DRAW", "true,4,DEFENDER", "true,5000,ATTACKER"
    })
    @DisplayName("关卡战败标记逐场对照持久战报，历史三星和本次扣体力都不能替代胜方")
    void defeatMatchesReportWinner(boolean sweep, long troops, Winner expected) {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, troops));
        stageAppService.list(playerId);
        forceThreeStars(playerId, STAGE_1);
        if (sweep) {
            JsonNode batch = postData("/stage/sweep", playerId, new SweepReq(newRequestId(), STAGE_1, 1));
            JsonNode battles = batch.path("results");
            assertThat(battles.size()).isEqualTo(1);
            assertThat(batch.path("executed").asInt()).isEqualTo(battles.size());
            assertDefeatMatchesReport(battles.get(0), expected);
        } else {
            JsonNode battle = postData("/stage/challenge", playerId, new ChallengeStageReq(
                    newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, troops)), List.of()));
            assertThat(battle.path("progress").path("stars").asInt()).isEqualTo(3);
            assertDefeatMatchesReport(battle, expected);
        }
    }

    private void assertDefeatMatchesReport(JsonNode battle, Winner expected) {
        var report = reportStore.findById(battle.path("reportId").asText()).orElseThrow();
        assertThat(report.result().winner()).isEqualTo(expected);
        assertThat(battle.path("defeated").isBoolean()).as("每场需返回明确战败标记").isTrue();
        assertThat(battle.path("defeated").booleanValue()).isEqualTo(expected == Winner.DEFENDER);
    }

    @Test
    @DisplayName("医院已满时真实永久阵亡不能获得无损星，战报死亡与实际军队守恒一致")
    void fullHospitalCannotAwardNoLossStar() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        giveHospital(playerId, 5);
        long capacity = armyAppService.hospitalCapacity(playerId, cities.findByPlayerId(playerId).orElseThrow());
        occupyHospitalBeds(playerId, capacity, capacity);
        ArmyState before = armies.findByPlayerId(playerId).orElseThrow();

        ChallengeStageResp receipt = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));

        ArmyState after = armies.findByPlayerId(playerId).orElseThrow();
        long actualDead = before.countOf(UNIT) + before.totalWounded()
                - after.countOf(UNIT) - after.totalWounded();
        assertThat(receipt.stars().cleared()).isTrue();
        assertThat(actualDead).as("必须触发真实永久死亡，防止无损失的空判").isPositive();
        assertThat(after.totalWounded()).as("满院不能再收入新伤兵").isEqualTo(capacity);
        assertThat(receipt.stars().noLoss()).as("医院没有空床时，溢出阵亡应计入无损条件").isFalse();
        assertThat(receipt.progress().noLoss()).isFalse();
        assertThat(receipt.stars().total()).isEqualTo(2);
        assertThat(receipt.progress().stars()).isEqualTo(2);
        var report = battleReports.open(playerId, receipt.reportId()).result();
        assertThat(report.attackerDead()).isEqualTo(actualDead);
        assertThat(report.attackerWounded()).isZero();
        assertThat(report.attackerOverflowDead()).isEqualTo(actualDead);
        assertThat(stageAppService.list(playerId).stages().stream()
                .filter(row -> row.stageId().equals(STAGE_1)).findFirst().orElseThrow().progress())
                .isEqualTo(receipt.progress());
        assertThatThrownBy(() -> stageAppService.sweep(playerId,
                new SweepReq(newRequestId(), STAGE_1, 1)))
                .isInstanceOf(BizException.class)
                .extracting(error -> ((BizException) error).errorCode())
                .isEqualTo(ErrorCode.STAGE_NOT_SWEEPABLE);
    }

    @Test
    @DisplayName("最后一张空床允许无损，下一次满院挑战仅本次失星，历史三星继续保留")
    void oneRemainingBedAndHistoricalStarsUseActualHospitalSpace() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        giveHospital(playerId, 5);
        long capacity = armyAppService.hospitalCapacity(playerId, cities.findByPlayerId(playerId).orElseThrow());
        occupyHospitalBeds(playerId, capacity - 1L, capacity);

        ChallengeStageResp first = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        ArmyState full = armies.findByPlayerId(playerId).orElseThrow();
        assertThat(full.totalWounded()).as("真实第一仗填满最后一张床").isEqualTo(capacity);
        assertThat(first.stars().total()).isEqualTo(3);
        assertThat(battleReports.open(playerId, first.reportId()).result().attackerDead()).isZero();

        ChallengeStageResp second = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, full.countOf(UNIT))), List.of()));
        ArmyState after = armies.findByPlayerId(playerId).orElseThrow();
        long actualDead = full.countOf(UNIT) + full.totalWounded() - after.countOf(UNIT) - after.totalWounded();
        assertThat(actualDead).isPositive();
        assertThat(second.stars().noLoss()).isFalse();
        assertThat(second.stars().total()).isEqualTo(2);
        assertThat(second.progress()).as("历史条件按 OR 累计，后续损失不能抹除真实已有三星")
                .isEqualTo(first.progress());
        assertThat(battleReports.open(playerId, second.reportId()).result().attackerDead()).isEqualTo(actualDead);
    }

    @Test
    @DisplayName("真实三星解锁后的连续扫荡逐次使用剩余床位，死亡战报与实际扣兵一致")
    void sweepsUseRemainingHospitalSpaceForEveryBattle() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        giveHospital(playerId, 5);
        long capacity = armyAppService.hospitalCapacity(playerId, cities.findByPlayerId(playerId).orElseThrow());
        occupyHospitalBeds(playerId, capacity - 1L, capacity);
        ChallengeStageResp first = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        assertThat(first.stars().total()).as("扫荡资格必须来自真实三星挑战").isEqualTo(3);
        ArmyState before = armies.findByPlayerId(playerId).orElseThrow();
        assertThat(before.totalWounded()).isEqualTo(capacity);

        SweepResp swept = stageAppService.sweep(playerId, new SweepReq(newRequestId(), STAGE_1, 2));

        assertThat(swept.executed()).isEqualTo(2);
        assertThat(swept.results()).hasSize(2).allSatisfy(one -> {
            assertThat(one.stars().cleared()).isTrue();
            assertThat(one.stars().noLoss()).isFalse();
            var result = battleReports.open(playerId, one.reportId()).result();
            assertThat(result.attackerDead()).isPositive();
            assertThat(result.attackerOverflowDead()).isEqualTo(result.attackerDead());
            assertThat(result.attackerWounded()).isZero();
        });
        ArmyState after = armies.findByPlayerId(playerId).orElseThrow();
        long actualDead = before.countOf(UNIT) + before.totalWounded() - after.countOf(UNIT) - after.totalWounded();
        long reportDeaths = swept.results().stream()
                .mapToLong(one -> battleReports.open(playerId, one.reportId()).result().attackerDead()).sum();
        assertThat(reportDeaths).isEqualTo(actualDead);
        assertThat(swept.progress().stars()).isEqualTo(3);
        assertThat(swept.progress().noLoss()).isTrue();
        assertThat(swept.progress().sweepCount()).isEqualTo(2L);
    }

    @Test
    @DisplayName("现有伤兵超过当前医院容量时可用床位归零，战斗输入不出现负容量")
    void unavailableHospitalClampsRemainingBedsToZero() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        cityAppService.list(playerId);
        // 升级中的医院同样不提供容量。这里用无医院和既有伤兵固定覆盖零容量边界。
        assertThat(armyAppService.hospitalCapacity(playerId, cities.findByPlayerId(playerId).orElseThrow())).isZero();
        occupyHospitalBeds(playerId, 1L, 1L);

        StageAppService.Attempt attempt = stageAppService.execute(stageOf(STAGE_1), playerId,
                Map.of(UNIT, SENT), List.of(), 20260907L, System.currentTimeMillis());

        assertThat(attempt.won()).isTrue();
        assertThat(attempt.result().atkTotalLoss()).isPositive();
        assertThat(attempt.result().atkWounded()).isZero();
        assertThat(attempt.result().atkDead()).isEqualTo(attempt.result().atkTotalLoss());
        assertThat(attempt.noLoss()).isFalse();
    }

    private void occupyHospitalBeds(String playerId, long count, long fixtureCapacity) {
        ArmyState army = armies.findByPlayerId(playerId).orElseThrow();
        long version = armies.versionOf(playerId);
        assertThat(army.admitWounded(Map.of(UNIT, count), fixtureCapacity)).isZero();
        armies.save(playerId, army, version);
    }

    @Test
    @DisplayName("没打过与打输 0 星必须区分：首次真实失败后列表 attempted=true")
    void failedFirstChallengeIsAttemptedWithZeroStars() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 1L));
        StageEntry before = stageAppService.list(playerId).stages().stream()
                .filter(entry -> entry.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        assertThat(before.attempted()).as("真正没打过的关卡").isFalse();
        assertThat(before.progress().stars()).isZero();
        assertHistoryConditions(before.progress(), false, false, false);

        ChallengeStageResp lost = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, 1L)), List.of()));
        assertThat(lost.stars().cleared()).as("夹具必须真的输：1 兵打第一关").isFalse();
        assertThat(lost.starsEarned()).isZero();
        assertThat(lost.progress().stars()).isZero();
        assertHistoryConditions(lost.progress(), false, false, false);

        List<StageEntry> entries = stageAppService.list(playerId).stages();
        StageEntry failed = entries.stream().filter(entry -> entry.stageId().equals(STAGE_1))
                .findFirst().orElseThrow();
        assertThat(failed.attempted()).as("打过但 0 星不能显示成未挑战").isTrue();
        assertThat(failed.progress()).isEqualTo(lost.progress());
        assertThat(entries.stream().filter(entry -> entry.stageId().equals(STAGE_2))
                .findFirst().orElseThrow().attempted()).as("失败不能顺手标记邻关").isFalse();
    }

    @Test
    @DisplayName("真实胜利后再输：仍挑战过，历史最好星级、回合和首通时刻不降")
    void losingAfterVictoryKeepsAttemptedAndBestProgress() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        giveHospital(playerId, 5);
        ChallengeStageResp won = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, SENT)), List.of()));
        assertThat(won.stars().total()).as("与三星真实胜利夹具同源").isEqualTo(3);
        StageEntry cleared = stageAppService.list(playerId).stages().stream()
                .filter(entry -> entry.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        assertThat(cleared.attempted()).isTrue();
        assertThat(cleared.progress()).isEqualTo(won.progress());
        assertThat(armies.findByPlayerId(playerId).orElseThrow().countOf(UNIT))
                .as("从真实剩余兵力出 1 兵，不能伪造未持有的兵").isPositive();

        ChallengeStageResp lost = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, 1L)), List.of()));
        assertThat(lost.stars().cleared()).as("重试必须真的输，不能再跑一场胜利").isFalse();
        assertThat(lost.starsEarned()).isZero();
        assertThat(lost.newBest()).isFalse();
        assertThat(lost.stars().noLoss()).isFalse();
        assertThat(lost.stars().withinRounds()).isFalse();
        assertHistoryConditions(lost.progress(), true, true, true);
        StageEntry retried = stageAppService.list(playerId).stages().stream()
                .filter(entry -> entry.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        assertThat(retried.attempted()).isTrue();
        assertThat(retried.progress()).as("最好成绩所有字段都保留，而非只保总星数")
                .isEqualTo(won.progress());
    }

    @Test
    @DisplayName("历史二星保留独立条件，通关加无损与通关加限时不能混为同一种成绩")
    void historicalTwoStarConditionsAreIndependent() {
        for (boolean noLoss : List.of(false, true)) {
            String playerId = newPlayer();
            stageAppService.list(playerId);
            var progress = progressRepo.findByPlayerId(playerId).orElseThrow();
            int rounds = (int) stageOf(STAGE_1).roundLimit() + (noLoss ? 1 : 0);
            // 本用例显式构造两种已持久化历史，验证下发映射，不以随机战果构造二星前提。
            progress.recordResult(STAGE_1, true, noLoss, !noLoss, rounds, 1_700_000_000_000L);
            progressRepo.save(playerId, progress, progress.version());

            StageEntry entry = stageAppService.list(playerId).stages().stream()
                    .filter(row -> row.stageId().equals(STAGE_1)).findFirst().orElseThrow();
            assertThat(entry.attempted()).isTrue();
            assertThat(entry.progress().stars()).isEqualTo(2);
            assertHistoryConditions(entry.progress(), true, noLoss, !noLoss);
        }
    }

    @Test
    @DisplayName("不同挑战分别达成无损和限时，历史条件按 OR 累计为三星")
    void historicalConditionsAccumulateAcrossAttempts() {
        String playerId = newPlayer();
        stageAppService.list(playerId);
        var progress = progressRepo.findByPlayerId(playerId).orElseThrow();
        int limit = (int) stageOf(STAGE_1).roundLimit();
        long firstClear = 1_700_000_000_000L;
        assertThat(progress.recordResult(STAGE_1, true, false, true, limit, firstClear)).isEqualTo(2);
        progressRepo.save(playerId, progress, progress.version());
        StageEntry first = stageAppService.list(playerId).stages().stream()
                .filter(row -> row.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        assertHistoryConditions(first.progress(), true, false, true);

        progress = progressRepo.findByPlayerId(playerId).orElseThrow();
        assertThat(progress.recordResult(STAGE_1, true, true, false, limit + 1, firstClear + 1)).isEqualTo(2);
        progressRepo.save(playerId, progress, progress.version());
        StageEntry accumulated = stageAppService.list(playerId).stages().stream()
                .filter(row -> row.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        assertThat(accumulated.progress().stars()).isEqualTo(3);
        assertHistoryConditions(accumulated.progress(), true, true, true);
        assertThat(accumulated.progress().bestRounds()).isEqualTo(limit);
        assertThat(accumulated.progress().clearedAt()).isEqualTo(firstClear);
    }

    @Test
    void newBestRequiresImprovementOverThePreviousRecord() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 2 * SENT));
        giveHospital(playerId, 5);
        JsonNode first = postData("/stage/challenge", playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        assertThat(first.path("starsEarned").asInt()).isEqualTo(3);
        assertThat(first.path("newBest").asBoolean()).isTrue();
        JsonNode repeat = postData("/stage/challenge", playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        assertThat(repeat.path("starsEarned").asInt()).isEqualTo(3);
        assertThat(repeat.path("progress")).isEqualTo(first.path("progress"));
        assertThat(repeat.path("newBest").asBoolean(true)).isFalse();
    }

    @Test
    void newBestCountsComplementaryStarsAcrossVictories() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        giveHospital(playerId, 5);
        long capacity = armyAppService.hospitalCapacity(playerId, cities.findByPlayerId(playerId).orElseThrow());
        occupyHospitalBeds(playerId, capacity, capacity);
        stageAppService.list(playerId);
        var history = progressRepo.findByPlayerId(playerId).orElseThrow();
        long firstClear = 1_700_000_000_000L;
        int slow = (int) stageOf(STAGE_1).roundLimit() + 1;
        assertThat(history.recordResult(STAGE_1, true, true, false, slow, firstClear)).isEqualTo(2);
        progressRepo.save(playerId, history, history.version());

        var result = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        assertThat(result.starsEarned()).isEqualTo(2);
        assertThat(result.stars().noLoss()).isFalse();
        assertThat(result.stars().withinRounds()).isTrue();
        assertThat(result.progress().stars()).isEqualTo(3);
        assertThat(result.progress().clearedAt()).isEqualTo(firstClear);
        assertThat(result.newBest()).isTrue();
    }

    @Test
    void newBestCountsFasterWinEvenWhenThisAttemptEarnsFewerStars() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        giveHospital(playerId, 5);
        long capacity = armyAppService.hospitalCapacity(playerId, cities.findByPlayerId(playerId).orElseThrow());
        occupyHospitalBeds(playerId, capacity, capacity);
        stageAppService.list(playerId);
        var history = progressRepo.findByPlayerId(playerId).orElseThrow();
        int limit = (int) stageOf(STAGE_1).roundLimit();
        assertThat(history.recordResult(STAGE_1, true, true, true, limit, 1_700_000_000_000L)).isEqualTo(3);
        progressRepo.save(playerId, history, history.version());

        var result = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        assertThat(result.starsEarned()).isEqualTo(2);
        assertThat(result.progress().stars()).isEqualTo(3);
        assertThat(result.progress().bestRounds()).isPositive().isLessThan(limit);
        assertThat(result.newBest()).isTrue();
    }

    @Test
    @DisplayName("列表、挑战与扫荡 HTTP 响应均下发历史条件布尔值")
    void allStageRoutesPublishHistoricalConditions() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 50_000L));
        giveHospital(playerId, 5);
        JsonNode before = getData("/stage/list", playerId).path("stages");
        for (JsonNode entry : before) {
            assertJsonConditions(entry.path("progress"), false, false, false);
        }
        assertThat(before.size()).as("必须实际检查列表行，不能空集合通过").isPositive();

        JsonNode challenged = postData("/stage/challenge", playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, 50_000L)), List.of()));
        assertThat(challenged.path("stars").path("total").asInt()).isEqualTo(3);
        assertJsonConditions(challenged.path("progress"), true, true, true);

        JsonNode swept = postData("/stage/sweep", playerId, new SweepReq(newRequestId(), STAGE_1, 1));
        assertThat(swept.path("executed").asInt()).isEqualTo(1);
        assertJsonConditions(swept.path("progress"), true, true, true);
        StageEntry listed = stageAppService.list(playerId).stages().stream()
                .filter(row -> row.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        assertHistoryConditions(listed.progress(), true, true, true);
    }

    // 固定服务端时钟和种子，客户端请求仍走正常协议。
    private static final long BATTLE_SEED = 19L;
    private static final long BATTLE_TIME = 1_798_200_000_000L;

    @TestConfiguration(proxyBeanMethods = false)
    static class FixedBattleInputs {
        @Bean @Primary
        ServerSeedSource stageSeedSource() {
            return () -> BATTLE_SEED;
        }

        @Bean @Primary
        TimeService stageClock() {
            return new TimeService(() -> BATTLE_TIME);
        }
    }

    private record StageBalances(long troops, long wounded, long gold, long stamina) {}

    private StageBalances balances(String playerId) {
        ArmyState army = armies.findByPlayerId(playerId).orElseThrow();
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        return new StageBalances(army.totalTroops(), army.totalWounded(),
                save.resource(ResourceIds.GOLD).current(), save.resource(StaminaService.RESOURCE_ID).current());
    }

    /** 两个新号都实际打到三星。只留同量的 T1 步兵，手动全派恰好等于扫荡自动选兵。 */
    private String clearedWithTroops(long count) {
        String playerId = newPlayer();
        giveHospital(playerId, 5);
        giveTroops(playerId, Map.of(UNIT, 5000L));
        var clear = stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(), STAGE_1,
                List.of(new StageUnit(UNIT, 5000L)), List.of()));
        assertThat(clear.stars().total()).isEqualTo(3);
        ArmyState army = armies.findByPlayerId(playerId).orElseThrow();
        long version = armies.versionOf(playerId);
        army.deduct(UNIT, army.countOf(UNIT) - count);
        armies.save(playerId, army, version);
        assertThat(armies.findByPlayerId(playerId).orElseThrow().troops()).isEqualTo(Map.of(UNIT, count));
        return playerId;
    }

    private JsonNode reportFor(String playerId, JsonNode battle) {
        String id = battle.required("reportId").asText();
        assertThat(id).isNotBlank();
        JsonNode report = getData("/battle/report?reportId=" + id, playerId);
        assertThat(report.required("reportId").asText()).isEqualTo(id);
        assertThat(report.required("createdAt").asLong()).isEqualTo(BATTLE_TIME);
        return report;
    }

    @ParameterizedTest(name = "T1 步兵 {0} 人，预期 {1}")
    @CsvSource({"200, ATTACKER", "5, DEFENDER", "1, DRAW"})
    @DisplayName("验收2：同初态同种子，手动与单次扫荡的 HTTP 战报、战损、奖励一致，实扣各自对账")
    void challengeAndSweepSettleTheSameSeed(long count, String winner) {
        String manualId = clearedWithTroops(count);
        String sweepId = clearedWithTroops(count);
        StageBalances before = balances(manualId);
        assertThat(balances(sweepId)).isEqualTo(before);

        JsonNode manual = postData("/stage/challenge", manualId, new ChallengeStageReq(newRequestId(),
                STAGE_1, List.of(new StageUnit(UNIT, count)), List.of()));
        JsonNode sweep = postData("/stage/sweep", sweepId, new SweepReq(newRequestId(), STAGE_1, 1));
        assertThat(sweep.required("executed").asInt()).isOne();
        assertThat(sweep.required("results").size()).isOne();
        JsonNode one = sweep.required("results").required(0);
        assertThat(one.required("reportId")).isNotEqualTo(manual.required("reportId"));
        JsonNode manualReport = reportFor(manualId, manual);
        JsonNode sweepReport = reportFor(sweepId, one);
        JsonNode result = manualReport.required("result");
        assertThat(result.required("seed").asLong()).isEqualTo(BATTLE_SEED);
        assertThat(result.required("winner").asText()).isEqualTo(winner);
        assertThat(result.required("rounds").size()).isPositive().isEqualTo(result.required("totalRounds").asInt());
        // 仅战报编号按场分配。包括时间、每回合快照、双方伤亡与播放参数在内的其余字段全部比较。
        assertThat(sweepReport.required("result")).isEqualTo(result);
        assertThat(sweepReport.required("playback")).isEqualTo(manualReport.required("playback"));
        assertThat(sweepReport.required("expiresAt")).isEqualTo(manualReport.required("expiresAt"));
        assertThat(sweepReport.required("serverNow")).isEqualTo(manualReport.required("serverNow"));
        assertThat(one.required("stars")).isEqualTo(manual.required("stars"));
        assertThat(one.required("rewards")).isEqualTo(manual.required("rewards"));
        assertThat(sweep.required("totalRewards")).isEqualTo(one.required("rewards"));

        StageBalances afterManual = balances(manualId);
        StageBalances afterSweep = balances(sweepId);
        long wounded = result.required("attackerWounded").asLong();
        long losses = result.required("attackerDead").asLong() + wounded;
        assertThat(result.required("attackerSurvivors").size()).isOne();
        assertThat(result.required("attackerSurvivors").required(0).required("count").asLong())
                .isEqualTo(afterManual.troops());
        assertThat(manual.required("losses").size()).isEqualTo(losses == 0 ? 0 : 1);
        if (losses > 0) {
            JsonNode row = manual.required("losses").required(0);
            assertThat(row.required("unitId").asText()).isEqualTo(UNIT);
            assertThat(row.required("count").asLong()).isEqualTo(losses);
        }
        boolean won = winner.equals("ATTACKER");
        assertThat(manual.required("stars").required("cleared").asBoolean()).isEqualTo(won);
        StageCfg stage = stageOf(STAGE_1);
        long reward = won ? stage.rewardGold() : 0L;
        assertThat(manual.required("rewards").size()).isEqualTo(won ? 1 : 0);
        if (won) {
            JsonNode gold = manual.required("rewards").required(0);
            assertThat(gold.required("id").asText()).isEqualTo(ResourceIds.GOLD);
            assertThat(gold.required("count").asLong()).isEqualTo(reward);
        }
        for (StageBalances after : List.of(afterManual, afterSweep)) {
            assertThat(before.troops() - after.troops()).isEqualTo(losses);
            assertThat(after.wounded() - before.wounded()).isEqualTo(wounded);
            assertThat(after.gold() - before.gold()).isEqualTo(reward);
        }

        // 败平时两条路径的扣费口径待裁决。校验每张回执与实际库存，分开核对标价和实扣。
        assertThat(manual.required("staminaCost").asLong()).isEqualTo(stage.staminaCost());
        assertThat(sweep.required("staminaCost")).isEqualTo(manual.required("staminaCost"));
        long manualCost = before.stamina() - afterManual.stamina();
        long sweepCost = before.stamina() - afterSweep.stamina();
        assertThat(manual.required("staminaCharged").isIntegralNumber()).isTrue();
        assertThat(sweep.required("staminaCharged").isIntegralNumber()).isTrue();
        assertThat(manual.required("staminaCharged").asLong()).isEqualTo(manualCost);
        assertThat(sweep.required("staminaCharged").asLong()).isEqualTo(sweepCost);
        assertThat(manualCost).isEqualTo(won ? stage.staminaCost() : 0L);
        assertThat(sweepCost).isBetween(0L, stage.staminaCost());
        if (won) {
            assertThat(sweep.required("staminaCharged")).isEqualTo(manual.required("staminaCharged"));
        }
    }

    @Test
    @DisplayName("验收2：同一 stageId + 同一 seed，两次执行逐字段一致")
    void theSameSeedReproducesTheSameBattle() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 5000L));
        StageCfg stage = stageOf(STAGE_1);
        Map<String, Long> units = Map.of(UNIT, 5000L);
        long seed = 20260907L;
        long now = System.currentTimeMillis();

        StageAppService.Attempt first = stageAppService.execute(stage, playerId, units, List.of(), seed, now);
        StageAppService.Attempt second = stageAppService.execute(stage, playerId, units, List.of(), seed, now);
        assertThat(second.result()).isEqualTo(first.result());
        assertThat(second.lossesByUnitId()).isEqualTo(first.lossesByUnitId());
        assertThat(second.starsEarned()).isEqualTo(first.starsEarned());
        assertThat(second.noLoss()).isEqualTo(first.noLoss());
        assertThat(second.withinRounds()).isEqualTo(first.withinRounds());

        // 换一个 seed 应当给出不同的战斗（浮动区间是 ±5%，同一个结果说明随机没接上）
        StageAppService.Attempt other = stageAppService.execute(stage, playerId, units, List.of(),
                seed + 1L, now);
        assertThat(other.seed()).isNotEqualTo(first.seed());
    }

    @Test
    @DisplayName("验收2：挑战与扫荡落下的战报，都能用战报里的 seed 由 execute 复现 —— 证明两条路径共用同一个结算")
    void challengeAndSweepShareOneBattleExecutor() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 20000L));
        // 先手动打通并拿三星，扫荡才解锁
        ChallengeStageResp manual = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, 20000L)), List.of()));
        if (manual.stars().total() < 3) {
            // 三星拿不到时扫荡本来就该被拒；直接把进度写成三星，本用例只验「共用同一个执行器」
            forceThreeStars(playerId, STAGE_1);
        }

        long now = System.currentTimeMillis();
        StageCfg stage = stageOf(STAGE_1);
        Map<String, Long> units = Map.of(UNIT, 20000L);

        // 挑战留下的战报：用它的 seed 重跑 execute，战果必须完全一致
        var manualReport = battleReports.open(playerId, manual.reportId());
        StageAppService.Attempt replayed = stageAppService.execute(stage, playerId, units, List.of(),
                manualReport.result().seed(), manualReport.createdAt());
        assertThat(replayed.result().totalRounds()).isEqualTo(manualReport.result().totalRounds());
        assertThat(replayed.result().atkDead()).isEqualTo(manualReport.result().attackerDead());
        assertThat(replayed.result().defDead()).isEqualTo(manualReport.result().defenderDead());
        assertThat(replayed.result().winner().name()).isEqualTo(manualReport.result().winner().name());

        // 扫荡留下的战报：同样能被 execute 复现。
        SweepResp swept = stageAppService.sweep(playerId, new SweepReq(newRequestId(), STAGE_1, 3));
        assertThat(swept.results()).hasSize(3);
        for (var one : swept.results()) {
            var report = battleReports.open(playerId, one.reportId());
            StageAppService.Attempt again = stageAppService.execute(stage, playerId, units, List.of(),
                    report.result().seed(), report.createdAt());
            assertThat(again.result().totalRounds())
                    .as("扫荡战报必须能被同一个执行器复现，reportId=%s", one.reportId())
                    .isEqualTo(report.result().totalRounds());
            assertThat(again.result().atkDead()).isEqualTo(report.result().attackerDead());
            assertThat(again.result().defDead()).isEqualTo(report.result().defenderDead());
            assertThat(again.starsEarned()).as("扫荡的星级判定与手动必须同口径")
                    .isEqualTo(one.stars().total());
        }
    }

    @Test
    @DisplayName("验收9：扫荡 10 次是一个请求，结果逐次下发而不是只给合计")
    void tenSweepsAreOneRequestWithPerRunResults() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 50000L));
        stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(), STAGE_1,
                List.of(new StageUnit(UNIT, 50000L)), List.of()));
        forceThreeStars(playerId, STAGE_1);

        long staminaBefore = staminaOf(playerId);
        SweepResp resp = stageAppService.sweep(playerId, new SweepReq(newRequestId(), STAGE_1, 10));
        assertThat(resp.executed()).isEqualTo(10);
        assertThat(resp.results()).as("逐次下发：每次都是独立的一场战斗，只给合计就无法核对与复现")
                .hasSize(10);
        assertThat(resp.results()).allSatisfy(one -> assertThat(one.reportId()).isNotBlank());
        assertThat(resp.staminaCharged())
                .isEqualTo(staminaOf(playerId) == staminaBefore ? 0L : staminaBefore - staminaOf(playerId));
        assertThat(resp.progress().sweepCount()).isEqualTo(10L);

        assertThatThrownBy(() -> stageAppService.sweep(playerId,
                new SweepReq(newRequestId(), STAGE_1, 11)))
                .isInstanceOf(BizException.class)
                .as("超过 10 次要拒绝而不是截断：截断会让玩家以为扫了 10 次却只拿到几次的奖励")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.PARAM_INVALID);
    }

    @Test
    @DisplayName("POST /stage/sweep：有兵但兵种不合规时，零场停止不能误报为体力不足")
    void sweepReportsNoEligibleTroopsWithoutSpendingStamina() {
        String playerId = newPlayer();
        String stageId = "stage_03_03";
        stageAppService.list(playerId);
        forceThreeStars(playerId, stageId);
        giveTroops(playerId, Map.of(UNIT, SENT));
        long before = staminaOf(playerId);
        assertThat(before).isGreaterThanOrEqualTo(stageOf(stageId).staminaCost());

        JsonNode data = postData("/stage/sweep", playerId, new SweepReq(newRequestId(), stageId, 10));

        assertThat(data.required("executed").isIntegralNumber()).isTrue();
        assertThat(data.required("executed").asInt()).isZero();
        assertThat(data.required("results").isArray()).isTrue();
        assertThat(data.required("results").size()).isZero();
        assertThat(data.required("totalRewards").isArray()).isTrue();
        assertThat(data.required("totalRewards").size()).isZero();
        assertThat(data.required("staminaCharged").isIntegralNumber()).isTrue();
        assertThat(data.required("staminaCharged").asLong()).isZero();
        assertThat(staminaOf(playerId)).isEqualTo(before);
        assertThat(data.required("stopReason").asText()).isEqualTo("NO_ELIGIBLE_TROOPS");
    }

    @Test
    @DisplayName("POST /stage/sweep：体力只够第一场时，保留战报、胜场奖励、进度与实际扣费")
    void sweepReportsStaminaShortfallAfterOneVictory() {
        String playerId = newPlayer();
        stageAppService.list(playerId);
        forceThreeStars(playerId, STAGE_1);
        giveTroops(playerId, Map.of(UNIT, SENT));
        long cost = stageOf(STAGE_1).staminaCost();
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        PlayerResourceState stamina = save.resource(StaminaService.RESOURCE_ID);
        save.putResource(StaminaService.RESOURCE_ID, new PlayerResourceState(
                cost, stamina.cap(), stamina.protectedAmount(), stamina.perHour(), System.currentTimeMillis()));
        players.save(save);

        JsonNode data = postData("/stage/sweep", playerId, new SweepReq(newRequestId(), STAGE_1, 10));

        assertThat(data.required("executed").asInt()).isOne();
        assertThat(data.required("results").size()).isOne();
        JsonNode first = data.required("results").get(0);
        assertThat(first.required("reportId").asText()).isNotBlank();
        assertThat(first.required("stars").required("cleared").asBoolean()).isTrue();
        assertThat(first.required("rewards").size()).isPositive();
        assertThat(data.required("totalRewards")).isEqualTo(first.required("rewards"));
        assertThat(data.required("progress").required("sweepCount").asLong()).isOne();
        assertThat(data.required("staminaCharged").asLong()).isEqualTo(cost);
        assertThat(staminaOf(playerId)).isZero();
        assertThat(data.required("stopReason").asText()).isEqualTo("INSUFFICIENT_STAMINA");
    }

    @Test
    @DisplayName("POST /stage/sweep：一次 HTTP 请求逐场返回战报并回传已结算次数")
    void sweepRouteReturnsPerBattleJsonAndPersistsProgress() throws Exception {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 50_000L));
        ChallengeStageResp manual = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, 50_000L)), List.of()));
        if (manual.stars().total() < 3) {
            forceThreeStars(playerId, STAGE_1);
        }

        JsonNode data = postData("/stage/sweep", playerId,
                new SweepReq(newRequestId(), STAGE_1, 2));

        assertThat(data.path("executed").asInt()).isEqualTo(2);
        assertThat(data.path("results").size()).isEqualTo(2);
        assertThat(data.path("results").get(0).path("reportId").asText()).isNotBlank();
        assertThat(data.path("results").get(1).path("reportId").asText()).isNotBlank();
        assertThat(data.path("progress").path("sweepCount").asLong()).isEqualTo(2L);
        assertThat(data.required("stopReason").isNull()).isTrue();
        StageEntry entry = stageAppService.list(playerId).stages().stream()
                .filter(row -> STAGE_1.equals(row.stageId()))
                .findFirst()
                .orElseThrow();
        assertThat(entry.progress().sweepCount())
                .as("HTTP 扫荡回执对应的进度必须持久化").isEqualTo(2L);
    }

    @Test
    @DisplayName("未三星的关卡不能扫荡，文案说清楚三星条件是什么")
    void sweepRequiresThreeStars() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 5000L));
        assertThatThrownBy(() -> stageAppService.sweep(playerId,
                new SweepReq(newRequestId(), STAGE_1, 1)))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("三星")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.STAGE_NOT_SWEEPABLE);
    }

    @Test
    @DisplayName("验收5：BOSS 关的机制真的生效 —— 战报里能看到机制触发，而且它属于守方")
    void bossStagesRunTheirMechanic() {
        String playerId = newPlayer();
        giveHospital(playerId, 5);
        // 兵力刻意只给「够赢但要打几个回合」的量：第一章 BOSS 是 28 兵，
        // 300 兵打它每回合减员约 60%，两回合结束 —— 刚好让第 2 回合的召唤来得及触发。
        // 上一版给的是 50 万兵，守军第 1 回合就被打光，机制一次都没触发，
        // 用例失败在「战报里没有 boss_reinforcement」，看起来像机制没实现，实际是夹具把战斗秒了
        giveTroops(playerId, Map.of(UNIT, 300L));
        unlockUpTo(playerId, BOSS_1);

        long remaining = armies.findByPlayerId(playerId).orElseThrow().countOf(UNIT);
        ChallengeStageResp boss = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), BOSS_1,
                        List.of(new StageUnit(UNIT, remaining)), List.of()));
        assertThat(boss.stars().cleared())
                .as("第一章 BOSS 只有 28 兵（分段曲线），300 兵应当能过").isTrue();
        assertThat(boss.reportId()).isNotBlank();

        // 第一章 BOSS 的机制是 REINFORCEMENT（每 2 回合召唤原始守军的 20%）
        var report = battleReports.open(playerId, boss.reportId());
        List<String> triggered = new ArrayList<>();
        for (var round : report.result().rounds()) {
            for (var skill : round.skills()) {
                triggered.add(skill.skillId() + "@" + skill.side());
            }
        }
        assertThat(triggered)
                .as("BOSS 机制必须在战报里留下痕迹，否则玩家看不出这一关与普通关有什么区别 —— "
                        + "而 B09 §二 要求 BOSS「有机制而非纯数值」，看不见的机制等于没有机制。"
                        + "归属必须是 DEFENDER：机制是守方 BOSS 放的，"
                        + "算到攻方头上会让回放看起来像攻方自己在召唤敌方援军")
                .anyMatch(entry -> entry.startsWith("boss_reinforcement@DEFENDER"));

        // 刻意不在这里断言无损：敌方 28 兵加上四次增援约 52 兵，
        // 攻方损失约 52/7 ≈ 7，死亡 = round(7 × 0.20) = 1 —— 无损要靠治疗武将，
        // 那一条由 starsReflectTheThreeConditions 覆盖，本用例只验机制本身生效
    }

    @Test
    @DisplayName("线性推图：前一关没通就进不去，且未解锁必须给出原因而不是静默失败")
    void stagesUnlockLinearly() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 5000L));

        List<StageEntry> entries = stageAppService.list(playerId).stages();
        assertThat(entries).hasSize(50);
        StageEntry first = entries.stream().filter(e -> e.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        StageEntry second = entries.stream().filter(e -> e.stageId().equals(STAGE_2)).findFirst().orElseThrow();
        StageEntry chapter2 = entries.stream().filter(e -> e.stageId().equals("stage_02_01"))
                .findFirst().orElseThrow();
        assertThat(first.unlocked()).as("第一关对新号开放").isTrue();
        assertThat(first.lockedReason()).isNull();
        assertThat(second.unlocked()).isFalse();
        assertThat(second.lockedReason()).as("必须说清楚卡在哪一关，灰掉的关卡不说明原因会被当成 bug")
                .isEqualTo("先通关" + stageOf(STAGE_1).name())
                .doesNotContain("stage_", "chapter_");
        assertThat(chapter2.lockedReason())
                .as("第二章要求主城 5 级（夹具已满足），所以挡住它的应当是「上一章未通关」")
                .isEqualTo("先通关" + stageOf(BOSS_1).name())
                .doesNotContain("stage_", "chapter_");
        entries.stream().filter(e -> e.lockedReason() != null).forEach(e ->
                assertThat(e.lockedReason()).as("所有未解锁原因都不得向玩家显示内部关卡或章节 id")
                        .doesNotContain("stage_", "chapter_"));

        assertThatThrownBy(() -> stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_2,
                        List.of(new StageUnit(UNIT, 5000L)), List.of())))
                .isInstanceOf(BizException.class)
                .satisfies(e -> assertThat(((BizException) e).detail())
                        .isEqualTo("先通关" + stageOf(STAGE_1).name())
                        .doesNotContain("stage_", "chapter_"))
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.STAGE_LOCKED);

        stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(), STAGE_1,
                List.of(new StageUnit(UNIT, 5000L)), List.of()));
        assertThat(stageAppService.list(playerId).stages().stream()
                .filter(e -> e.stageId().equals(STAGE_2)).findFirst().orElseThrow().unlocked())
                .as("通关第一关后第二关应当解锁").isTrue();
    }

    @Test
    @DisplayName("紧凑等级提示仍给出所需等级与当前等级，列表与挑战拒绝一致")
    void compactLevelLockReasonRetainsBothLevels() {
        String playerId = newPlayer();
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        save.setCityLevel(1);
        players.save(save);
        var stage = stageOf(STAGE_1);
        var chapter = configs.all(com.ironoath.config.cfg.ChapterCfg.class).stream()
                .filter(row -> row.id().equals(stage.chapterId())).findFirst().orElseThrow();
        String reason = "需主城" + chapter.requireMainLevel() + "级，当前1级";
        StageEntry first = stageAppService.list(playerId).stages().stream()
                .filter(entry -> entry.stageId().equals(STAGE_1)).findFirst().orElseThrow();
        assertThat(first.unlocked()).isFalse();
        assertThat(first.lockedReason()).isEqualTo(reason).doesNotContain("stage_", "chapter_");
        assertThatThrownBy(() -> stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, 1L)), List.of())))
                .isInstanceOf(BizException.class)
                .satisfies(error -> assertThat(((BizException) error).detail()).isEqualTo(reason));
    }

    @Test
    @DisplayName("出战兵力必须真的拥有：客户端可以随便填数量，服务端自己核对")
    void requestedTroopsMustActuallyBeOwned() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 10L));
        assertThatThrownBy(() -> stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1,
                        List.of(new StageUnit(UNIT, 99999L)), List.of())))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.UNIT_NOT_ENOUGH);
    }

    // ---------- 夹具 ----------

    private static void assertHistoryConditions(StageProgressView progress,
                                                boolean cleared, boolean noLoss, boolean withinRounds) {
        assertThat(progress.cleared()).isEqualTo(cleared);
        assertThat(progress.noLoss()).isEqualTo(noLoss);
        assertThat(progress.withinRounds()).isEqualTo(withinRounds);
    }

    private static void assertJsonConditions(JsonNode progress,
                                             boolean cleared, boolean noLoss, boolean withinRounds) {
        for (var condition : Map.of("cleared", cleared, "noLoss", noLoss,
                "withinRounds", withinRounds).entrySet()) {
            JsonNode field = progress.path(condition.getKey());
            assertThat(field.isBoolean()).as("历史条件 %s 必须作为 boolean 下发", condition.getKey()).isTrue();
            assertThat(field.booleanValue()).isEqualTo(condition.getValue());
        }
    }

    /** 把某关的进度直接写成三星，用于测试扫荡这条路径本身（不依赖战斗能否真的无损）。 */
    private void forceThreeStars(String playerId, String stageId) {
        var progress = progressRepo.findByPlayerId(playerId).orElseThrow();
        long version = progressRepo.versionOf(playerId);
        progress.recordResult(stageId, true, true, true, 1, System.currentTimeMillis());
        progressRepo.save(playerId, progress, version);
    }

    /**
     * 给玩家一个可用的医院。
     *
     * <p><b>必须真的放一个实例进去</b>：{@code new CityState()} 是空城，建筑在首次升级时才创建，
     * 所以新号根本没有 hospital 实例 —— 而内核把「医院装不下的伤兵」算作永久死亡
     * （{@code BattleSimulator.casualties} 的 overflow 计入 dead）。
     * 没有医院时，5000 打 10 也会因为那 1 个伤兵无处可去而「阵亡 1」，无损星永远拿不到。
     * 这一条曾经被误判成内核的取整问题，实际是夹具缺了建筑。
     *
     * <p>直接写实例而不是走建造流程：本类验的是关卡与星级，建造由 CityEndpointTest 覆盖。
     */
    private void giveHospital(String playerId, int level) {
        cityAppService.list(playerId);
        CityState city = cities.findByPlayerId(playerId).orElseThrow();
        long version = cities.versionOf(playerId);
        boolean found = false;
        for (BuildingInstance b : city.buildings()) {
            if (!b.configId().equals("hospital")) {
                continue;
            }
            found = true;
            b.restore(level, b.gridX(), b.gridY(), BuildingStatus.IDLE, null,
                    0L, 1L, 1L, b.helpCount(), b.lastMovedAt(), b.lastFinishedAt());
        }
        if (!found) {
            city.restoreBuilding(new BuildingInstance("hospital", "hospital", level, 4, 4));
        }
        cities.save(playerId, city, version);
        assertThat(armyAppService.hospitalCapacity(playerId, cities.findByPlayerId(playerId).orElseThrow()))
                .as("夹具必须真的造出了医院容量，否则无损星永远拿不到而原因看不出来")
                .isPositive();
    }

    private StageCfg stageOf(String stageId) {
        return configs.get(StageCfg.class, stageId);
    }

    /** 把某关之前的所有关都写成「已三星通关」，用于测试后续关卡。 */
    private void unlockUpTo(String playerId, String stageId) {
        var progress = progressRepo.findByPlayerId(playerId).orElseGet(() -> {
            progressRepo.insertIfAbsent(playerId, new com.ironoath.core.stage.StageProgress());
            return progressRepo.findByPlayerId(playerId).orElseThrow();
        });
        long version = progressRepo.versionOf(playerId);
        long now = System.currentTimeMillis();
        for (StageCfg stage : configs.all(StageCfg.class)) {
            if (stage.id().equals(stageId)) {
                break;
            }
            progress.recordResult(stage.id(), true, true, true, 1, now);
        }
        // 主城等级也要够：直接改存档比升 10 级建筑便宜得多
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        save.setCityLevel(40);
        players.save(save);
        progressRepo.save(playerId, progress, version);
    }

    /**
     * 建号并把主城等级抬到第一章的门槛（3 级）。
     *
     * <p>新号是 1 级，而 chapter_01 要求 3 级 —— 按 B03 的建造时间曲线（T0=30s、比率 1.18）
     * 升到 3 级只要几分钟，所以这不违反 B09 §二「前三章零氪可三星」的首日底线；
     * 但夹具没必要真的去升两级建筑，直接写存档的 cityLevel 就够了
     * （解锁判定读的就是 PlayerSave.cityLevel）。
     */
    @Test
    @DisplayName("通关关卡发布 CLEAR_STAGE（B12 §1：目标=stage 行 id，胜利才发）")
    void clearingAStagePublishesClearEvent() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 5000L));
        var captured = new java.util.ArrayList<com.ironoath.core.event.GameEvent>();
        questBus.subscribe(com.ironoath.core.quest.GoalType.CLEAR_STAGE, captured::add);

        stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(), STAGE_1,
                List.of(new StageUnit(UNIT, 5000L)), List.of()));

        assertThat(captured).as("通关一次 = 一个事件").hasSize(1);
        assertThat(captured.get(0).targetId()).as("目标=stage 表的行 id").isEqualTo(STAGE_1);
        assertThat(captured.get(0).amount()).isEqualTo(1L);
    }

    @Test
    @DisplayName("首次清完整章发布 CLEAR_CHAPTER（目标=chapter 行 id，重复挑战不再发）")
    void clearingTheWholeChapterPublishesOneChapterEvent() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 5000L));
        // 前 9 关先写成已通，真正要走的生产路径只剩“挑战第 10 关”这一步。
        unlockUpTo(playerId, BOSS_1);
        var captured = new java.util.ArrayList<com.ironoath.core.event.GameEvent>();
        questBus.subscribe(com.ironoath.core.quest.GoalType.CLEAR_CHAPTER, captured::add);

        stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(), BOSS_1,
                List.of(new StageUnit(UNIT, 5000L)), List.of()));

        assertThat(captured).as("首次清完整章必须且只能发一个事件").hasSize(1);
        assertThat(captured.get(0).targetId())
                .as("目标必须是 chapter 表的行 id，而不是最后一关的 stage id")
                .isEqualTo("chapter_01");
        assertThat(captured.get(0).amount()).isEqualTo(1L);

        long remaining = armies.findByPlayerId(playerId).orElseThrow().countOf(UNIT);
        stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(), BOSS_1,
                List.of(new StageUnit(UNIT, remaining)), List.of()));
        assertThat(captured).as("重复挑战同章不再发第二个 CLEAR_CHAPTER")
                .hasSize(1);
    }

    private String newPlayer() {
        String playerId = playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(), "关卡测试", 1_700_000_000_000L, ""))
                .playerId();
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        // 5 级 = 第一章的门槛，也正好是医院可用的那一级（无损三星需要医院，见 giveHospital）
        save.setCityLevel(5);
        players.save(save);
        return playerId;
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
                .resource(com.ironoath.web.service.StaminaService.RESOURCE_ID).current();
    }

    private static String newRequestId() {
        return "req-" + UUID.randomUUID();
    }

    private JsonNode postData(String path, String playerId, Object request) {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Player-Id", playerId);
        headers.setContentType(MediaType.APPLICATION_JSON);
        ResponseEntity<String> response = http.postForEntity("http://127.0.0.1:" + serverPort + path,
                new HttpEntity<>(JsonUtils.toJson(request), headers), String.class);
        assertThat(response.getStatusCode().value()).as("HTTP 路由应返回 200：%s", response.getBody()).isEqualTo(200);
        JsonNode root = JsonUtils.readTree(response.getBody());
        assertThat(root.path("code").isIntegralNumber()).as("成功回执必须包含整数业务码：%s", root).isTrue();
        assertThat(root.path("code").asInt()).as("接口应返回业务成功 envelope：%s", root).isZero();
        return root.path("data");
    }

    private JsonNode getData(String path, String playerId) {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Player-Id", playerId);
        ResponseEntity<String> response = http.exchange("http://127.0.0.1:" + serverPort + path,
                HttpMethod.GET, new HttpEntity<>(headers), String.class);
        assertThat(response.getStatusCode().value()).as("HTTP 路由应返回 200：%s", response.getBody()).isEqualTo(200);
        JsonNode root = JsonUtils.readTree(response.getBody());
        assertThat(root.path("code").isIntegralNumber()).as("成功回执必须包含整数业务码：%s", root).isTrue();
        assertThat(root.path("code").asInt()).as("接口应返回业务成功 envelope：%s", root).isZero();
        return root.path("data");
    }

    @Test
    @DisplayName("装备获取来源 (b)：通章发一件装备，而且真的进背包（不只是回执里写着）")
    void clearingAChapterDropsOneEquipment() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 20_000L));  // 连打整章要吃掉逐关损失，给够（每关申报 5000）
        giveHospital(playerId, 5);
        long chapterNo = 1L;
        com.ironoath.config.cfg.ChapterCfg chapter =
                configs.all(com.ironoath.config.cfg.ChapterCfg.class).stream()
                        .filter(c -> c.chapterNo() == chapterNo).findFirst().orElseThrow();

        ChallengeStageResp last = null;
        for (long no = 1; no <= chapter.stageCount(); no++) {
            last = stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(),
                    "stage_%02d_%02d".formatted(chapterNo, no),
                    List.of(new StageUnit(UNIT, 5000L)), List.of()));
        }

        assertThat(last).as("这一章至少要有一关（夹具前提）").isNotNull();
        long equipInReceipt = last.rewards().stream()
                .filter(r -> r.id() != null && r.id().startsWith("eq_")).count();
        assertThat(equipInReceipt).as("最后一次挑战就是通章那一场，回执里应当有那件装备").isEqualTo(1);
        assertThat(last.rewards().stream().filter(r -> r.id().startsWith("eq_")).toList())
                .singleElement().satisfies(reward -> {
                    assertThat(reward.type()).isEqualTo("ITEM");
                    assertThat(reward.name()).isEqualTo(configs.get(ItemCfg.class, reward.id()).name())
                            .isNotEqualTo(reward.id());
                });
        assertThat(inventories.findByPlayerId(playerId).orElseThrow().equipInstances())
                .as("通章装备必须真的落到背包里（发奖走过 PlayerBag 的 EQUIP 路由）").hasSize(1);
    }

    @Test
    @DisplayName("验收8 之一：打输一关真的会记 STUCK_STAGE（触发只记时刻，弹不弹由读时判）")
    void losingAStageMarksStuckStage() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, 1L));

        ChallengeStageResp lost = stageAppService.challenge(playerId, new ChallengeStageReq(
                newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, 1L)), List.of()));

        assertThat(lost.stars().cleared()).as("1 个兵打不过第一关（夹具前提）").isFalse();
        assertThat(players.findByPlayerId(playerId).orElseThrow().giftPopup().triggeredAtOf("STUCK_STAGE"))
                .as("卡关是三类触发之一，输了就该记下时刻").isPositive();
    }

    @Test
    @DisplayName("章节奖励按真实类型取配置显示名：装备、武将、资源、体力与碎片不泄内部编号")
    void stageRewardNamesUseTheirActualConfigurationTables() {
        List<RewardItem> items = List.of(
                new RewardItem(RewardType.ITEM, "eq_bamboo_tally", 1L),
                new RewardItem(RewardType.HERO, "hero_ssr_01", 1L),
                new RewardItem(RewardType.RESOURCE, "WOOD", 3L),
                new RewardItem(RewardType.STAMINA, "STAMINA", 2L),
                new RewardItem(RewardType.HERO_FRAGMENT, "hero_ssr_01", 5L));
        List<StageReward> rows = ReflectionTestUtils.invokeMethod(stageAppService, "toRewardViews", items);
        assertThat(rows).extracting(StageReward::name).containsExactly(
                configs.get(ItemCfg.class, "eq_bamboo_tally").name(),
                configs.get(HeroCfg.class, "hero_ssr_01").name(),
                configs.getResource("WOOD").name(), configs.getResource("STAMINA").name(),
                configs.get(ItemCfg.class, "item_mat_hero_frag_ssr").name());
        assertThat(rows).extracting(StageReward::type).containsExactly("ITEM", "HERO", "RESOURCE", "STAMINA", "HERO_FRAGMENT");
        assertThat(rows).extracting(StageReward::count).containsExactly(1L, 1L, 3L, 2L, 5L);
    }

    @Test
    @DisplayName("扫荡汇总保留每个奖励原类型并按同一张配置表命名，不能把装备和武将当资源")
    void sweepAggregateNamesParseTheActualRewardType() {
        Map<String, Long> totals = new java.util.LinkedHashMap<>();
        totals.put("ITEM|eq_bamboo_tally", 2L);
        totals.put("HERO|hero_ssr_01", 1L);
        totals.put("RESOURCE|WOOD", 3L);
        totals.put("STAMINA|STAMINA", 4L);
        List<StageReward> rows = ReflectionTestUtils.invokeMethod(stageAppService, "aggregated", totals);
        assertThat(rows).extracting(StageReward::name).containsExactly(
                configs.get(ItemCfg.class, "eq_bamboo_tally").name(),
                configs.get(HeroCfg.class, "hero_ssr_01").name(),
                configs.getResource("WOOD").name(), configs.getResource("STAMINA").name());
        assertThat(rows).extracting(StageReward::type).containsExactly("ITEM", "HERO", "RESOURCE", "STAMINA");
        assertThat(rows).extracting(StageReward::id).containsExactly("eq_bamboo_tally", "hero_ssr_01", "WOOD", "STAMINA");
        assertThat(rows).extracting(StageReward::count).containsExactly(2L, 1L, 3L, 4L);
    }

    @Test
    @DisplayName("奖励配置缺失仍返回可读安全回退，保留类型和数量，不泄内部编号或打断结算响应")
    void missingRewardNamesNeverExposeIds() {
        List<RewardItem> items = java.util.Arrays.stream(RewardType.values())
                .map(type -> new RewardItem(type, "missing_" + type.name().toLowerCase(java.util.Locale.ROOT), 1L)).toList();
        List<StageReward> rows = ReflectionTestUtils.invokeMethod(stageAppService, "toRewardViews", items);
        assertThat(rows).hasSize(items.size()).allSatisfy(row -> {
            assertThat(row.name()).isNotBlank().doesNotContain("missing_").isNotEqualTo(row.id());
            assertThat(row.count()).isEqualTo(1L);
        });
        assertThat(rows).extracting(StageReward::type).containsExactlyElementsOf(items.stream().map(item -> item.type().name()).toList());
    }

    @Autowired private com.ironoath.web.quest.QuestAppService permanentQuests;
    private long pveWins(String uid) {
        var row = permanentQuests.list(uid).quests().stream().filter(q -> q.questId().equals("quest_achievement_pve_10")).findFirst();
        assertThat(row).as("批准的PvE永久成就必须下发").isPresent();
        return row.orElseThrow().current();
    }
    @Test void realChallengeWinCountsOnceAndReportReplayDoesNotAdvancePveAchievement() {
        String uid=newPlayer();giveTroops(uid,Map.of(UNIT,5000L));
        var reply=stageAppService.challenge(uid,new ChallengeStageReq(newRequestId(),STAGE_1,List.of(new StageUnit(UNIT,5000L)),List.of()));
        assertThat(reply.stars().cleared()).isTrue();assertThat(pveWins(uid)).isEqualTo(1);
        battleReports.open(uid,reply.reportId());
        assertThat(pveWins(uid)).as("战报重读不是另一场胜利").isEqualTo(1);
    }
    @Test void realLostChallengeDoesNotCreatePveVictoryFact() {
        String uid=newPlayer();giveTroops(uid,Map.of(UNIT,1L));
        var reply=stageAppService.challenge(uid,new ChallengeStageReq(newRequestId(),STAGE_1,List.of(new StageUnit(UNIT,1L)),List.of()));
        assertThat(reply.stars().cleared()).isFalse();assertThat(pveWins(uid)).isZero();
    }
    @Test void sweepWinsCountPerRealBattleAndOldAttemptCountersAreNotBackfilled() {
        String uid=newPlayer();giveTroops(uid,Map.of(UNIT,5000L));stageAppService.list(uid);forceThreeStars(uid,STAGE_1);
        assertThat(pveWins(uid)).as("旧三星存档不能捏造胜利总账").isZero();
        var reply=stageAppService.sweep(uid,new SweepReq(newRequestId(),STAGE_1,3));
        assertThat(reply.executed()).isEqualTo(3);
        assertThat(reply.results()).allSatisfy(r->assertThat(r.stars().cleared()).isTrue());
        assertThat(pveWins(uid)).isEqualTo(3);
    }
    @Test void failedSweepAttemptsDoNotCountAsWins() {
        String uid=newPlayer();giveTroops(uid,Map.of(UNIT,1L));stageAppService.list(uid);forceThreeStars(uid,STAGE_1);
        var reply=stageAppService.sweep(uid,new SweepReq(newRequestId(),STAGE_1,1));
        assertThat(reply.executed()).isEqualTo(1);assertThat(reply.results().get(0).stars().cleared()).isFalse();
        assertThat(pveWins(uid)).as("sweepCount包含失败尝试，不能当胜利数").isZero();
    }

    @Test
    @DisplayName("关卡挑战前治疗已到期，按释放后的床位结算无损星")
    void dueTreatmentReleasesBedsForStage() {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of(UNIT, SENT));
        cityAppService.list(playerId);
        var hospital = BattleHospitalFixture.prepare(playerId, 0L, cities, armies, armyAppService);
        hospital.startDueTreatment(armies);
        var receipt = stageAppService.challenge(playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, SENT)), List.of()));
        var result = battleReports.open(playerId, receipt.reportId()).result();
        assertThat(receipt.stars().total()).isEqualTo(3);
        assertThat(result.attackerWounded()).isEqualTo(1L);
        assertThat(result.attackerDead()).isZero();
        ArmyState after = armies.findByPlayerId(playerId).orElseThrow();
        assertThat(after.countOf(UNIT)).isEqualTo(SENT + hospital.occupied() - 1L);
        assertThat(after.totalWounded()).isEqualTo(1L);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {false, true})
    @DisplayName("仅有治疗已到期的兵时，关卡校验与扫荡均可出战")
    void dueTreatmentSuppliesStageArmy(boolean sweep) {
        String playerId = newPlayer();
        giveTroops(playerId, Map.of());
        cityAppService.list(playerId);
        var hospital = BattleHospitalFixture.prepare(playerId, 0L, cities, armies, armyAppService);
        hospital.startDueTreatment(armies);
        if (sweep) {
            stageAppService.list(playerId);
            forceThreeStars(playerId, STAGE_1);
            assertThat(stageAppService.sweep(playerId, new SweepReq(newRequestId(), STAGE_1, 1)).executed())
                    .isEqualTo(1);
        } else {
            var receipt = stageAppService.challenge(playerId, new ChallengeStageReq(newRequestId(), STAGE_1,
                    List.of(new StageUnit(UNIT, hospital.occupied())), List.of()));
            assertThat(receipt.stars().total()).isEqualTo(3);
        }
        ArmyState after = armies.findByPlayerId(playerId).orElseThrow();
        assertThat(after.treatFinishAt()).isNull();
        assertThat(after.totalTroops()).isEqualTo(hospital.occupied() - 1L);
        assertThat(after.totalWounded()).isEqualTo(1L);
    }

    private record DueArmy(String owner, String requestId, long wounded, long version, long stamina) {}

    private DueArmy prepareDueArmy() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        giveTroops(owner, Map.of());
        cityAppService.list(owner);
        var hospital = BattleHospitalFixture.prepare(owner, 0L, cities, armies, armyAppService);
        var save = players.findByPlayerId(owner).orElseThrow();
        for (String id : List.of(ResourceIds.WOOD, ResourceIds.STONE, ResourceIds.IRON, ResourceIds.GRAIN)) {
            var resource = save.resource(id);
            save.putResource(id, new PlayerResourceState(resource.cap(), resource.cap(), resource.protectedAmount(),
                    resource.perHour(), resource.lastSettle()));
        }
        players.save(save);
        armyAppService.treat(owner, new TreatReq(newRequestId()));
        var request = socialStore.helpRequests().stream()
                .filter(r -> owner.equals(r.fromPlayerId()) && "TREATING".equals(r.kind()))
                .findFirst().orElseThrow();
        var army = armies.findByPlayerId(owner).orElseThrow();
        assertThat(army.totalTroops()).isZero();
        assertThat(request.finishAt()).isGreaterThan(BATTLE_TIME);
        // 模拟治疗提前到期但尚未领取，保留原始批次和未过期的求助记录。
        assertThat(army.speedUpTreatment(army.treatTotalSeconds() + 1L, BATTLE_TIME)).isPositive();
        assertThat(army.treatFinishAt()).isEqualTo(BATTLE_TIME);
        long version = armies.save(owner, army, armies.versionOf(owner));
        assertThat(socialStore.helpRequest(request.requestId())).contains(request);
        return new DueArmy(owner, request.requestId(), hospital.occupied(), version, staminaOf(owner));
    }

    private void assertTreatmentConsumed(DueArmy due, String reportId, long charged) {
        var army = armies.findByPlayerId(due.owner()).orElseThrow();
        assertThat(army.treatFinishAt()).isNull();
        var report = battleReports.open(due.owner(), reportId).result();
        assertThat(report.attackerDead()).isZero();
        assertThat(report.attackerWounded()).isPositive();
        assertThat(army.totalTroops()).isEqualTo(due.wounded() - report.attackerWounded());
        assertThat(army.totalWounded()).isEqualTo(report.attackerWounded());
        assertThat(charged).isEqualTo(stageOf(STAGE_1).staminaCost());
        assertThat(staminaOf(due.owner())).isEqualTo(due.stamina() - charged);
        assertThat(socialStore.helpRequest(due.requestId())).as("关卡保存归队后应撤回本批求助").isEmpty();
    }

    @Test
    void challengeConsumesRecoveredArmyAndWithdrawsItsHelp() {
        var due = prepareDueArmy();
        var result = stageAppService.challenge(due.owner(), new ChallengeStageReq(newRequestId(), STAGE_1,
                List.of(new StageUnit(UNIT, due.wounded())), List.of()));
        assertThat(result.stars().total()).isEqualTo(3);
        assertThat(result.defeated()).isFalse();
        assertTreatmentConsumed(due, result.reportId(), result.staminaCharged());
    }

    @Test
    void sweepConsumesRecoveredArmyAndWithdrawsItsHelp() {
        var due = prepareDueArmy();
        stageAppService.list(due.owner());
        forceThreeStars(due.owner(), STAGE_1);
        var result = stageAppService.sweep(due.owner(), new SweepReq(newRequestId(), STAGE_1, 1));
        assertThat(result.executed()).isOne();
        assertThat(result.results()).singleElement().satisfies(battle -> {
            assertThat(battle.defeated()).isFalse();
            assertThat(battle.stars().total()).isEqualTo(3);
        });
        assertTreatmentConsumed(due, result.results().get(0).reportId(), result.staminaCharged());
    }

    @Test
    void rejectedChallengeKeepsUncollectedTreatmentAndHelp() {
        var due = prepareDueArmy();
        var request = new ChallengeStageReq(newRequestId(), STAGE_1,
                List.of(new StageUnit(UNIT, due.wounded() + 1L)), List.of());
        assertThatThrownBy(() -> stageAppService.challenge(due.owner(), request))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode()).isEqualTo(ErrorCode.UNIT_NOT_ENOUGH);
        assertThat(armies.versionOf(due.owner())).isEqualTo(due.version());
        var army = armies.findByPlayerId(due.owner()).orElseThrow();
        assertThat(army.totalTroops()).isZero();
        assertThat(army.totalWounded()).isEqualTo(due.wounded());
        assertThat(army.treatFinishAt()).isEqualTo(BATTLE_TIME);
        assertThat(staminaOf(due.owner())).isEqualTo(due.stamina());
        assertThat(socialStore.helpRequest(due.requestId())).isPresent();
    }
}
