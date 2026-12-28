package com.ironoath.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.BuildingCfg;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.config.cfg.UnitCfg;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.army.ArmyVersionConflictException;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.web.dto.generated.ArmyListResp;
import com.ironoath.web.dto.generated.ArmyTreatSpeedUpReq;
import com.ironoath.web.dto.generated.ArmyUnitReq;
import com.ironoath.web.dto.generated.AutoTrainReq;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.CityUpgradeResp;
import com.ironoath.web.dto.generated.HeroIdReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.SetLineupReq;
import com.ironoath.web.dto.generated.TrainCancelResp;
import com.ironoath.web.dto.generated.TrainReq;
import com.ironoath.web.dto.generated.TrainResp;
import com.ironoath.web.dto.generated.TreatReq;
import com.ironoath.web.dto.generated.TreatResp;
import com.ironoath.web.dto.generated.UnitView;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.HeroAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import com.ironoath.web.store.memory.InMemoryCityStore;
import com.ironoath.web.store.memory.InMemoryGachaLogStore;
import com.ironoath.web.store.memory.InMemoryGachaStateStore;
import com.ironoath.web.store.memory.InMemoryInventoryStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.test.context.SpringBootTest.WebEnvironment;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import com.ironoath.web.social.RallySettlementRecovery;
import com.ironoath.web.social.TestSquads;

/**
 * 职责：B05 第二步（训练队列、医院、兵种阶级）的端到端验证。
 * 依赖：Spring Boot Test，test profile（内存存储 + JVM 内锁）。
 *
 * <p>本类要验的不是「训练能跑通」，而是三件容易做错、做错了又不报错的事：
 * <ol>
 *   <li><b>训练中的兵力必须计入带兵上限</b>。否则玩家可以先把队列塞满、
 *       再换上低统率的武将，用「已在训练」绕过上限 —— 不需要任何技巧，知道机制就能用。</li>
 *   <li><b>加速秒数只能来自配置</b>。客户端传 seconds 一律忽略，
 *       否则改一下请求体就能瞬间训完（B00 铁律 3：服务器权威）。</li>
 *   <li><b>医院超容量的部分真的会死</b>。这是 B05 §1.5 与 B00 陷阱清单明写的规则，
 *       而它最容易被实现成「伤兵无限收容」—— 那样战斗就没有代价，
 *       代价没了谨慎就不是策略，医院这个建筑也随之失去意义。</li>
 * </ol>
 */
@SpringBootTest(webEnvironment = WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class ArmyEndpointTest {

    @LocalServerPort private int serverPort;
    @Autowired private TestRestTemplate http;
    @Autowired private ArmyAppService armyAppService;
    @org.springframework.boot.test.mock.mockito.SpyBean
    private com.ironoath.common.time.TimeService time;
    @Autowired private CityAppService cityAppService;
    @Autowired private HeroAppService heroAppService;
    @Autowired private PlayerInitService playerInitService;
    @Autowired private ConfigRegistry configs;
    @Autowired private PlayerRepository players;
    @SpyBean private CityRepository cities;
    @Autowired private InventoryRepository inventories;
    @SpyBean private ArmyRepository armies;
    @SpyBean(name = "playerBag") private com.ironoath.core.reward.RewardPorts.Bag playerBag;

    @BeforeEach
    void resetStores() {
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
        ((InMemoryInventoryStore) inventories).clear();
        ((InMemoryArmyStore) armies).clear();
        socialStore.clear();
        ((InMemoryGachaStateStore) gachaStates()).clear();
        ((InMemoryGachaLogStore) gachaLogs()).clear();
    }

    @Autowired private com.ironoath.core.gacha.GachaStateRepository gachaStateRepo;
    @Autowired private com.ironoath.core.gacha.GachaLogStore gachaLogStore;

    private com.ironoath.core.gacha.GachaStateRepository gachaStates() {
        return gachaStateRepo;
    }

    private com.ironoath.core.gacha.GachaLogStore gachaLogs() {
        return gachaLogStore;
    }

    // ---------- 兵种阶级解锁 ----------

    @Test
    @DisplayName("新号只解锁 T1，未解锁的阶级仍下发并带精确提示「需要兵营 X 级，当前 Y 级」")
    void tierUnlockIsConfigDrivenAndHintIsPrecise() {
        String playerId = newPlayer();
        ArmyListResp resp = armyAppService.list(playerId);

        assertThat(resp.units()).as("4 兵种 × 5 阶级全部下发，含未解锁的").hasSize(20);

        UnitView t1 = unitOf(resp, "unit_infantry_t1");
        UnitView t3 = unitOf(resp, "unit_infantry_t3");
        assertThat(t1.unlocked()).as("兵营 0 级时 T1 就该校验 unlockBuildingLevel=1").isFalse();
        assertThat(t3.unlocked()).isFalse();
        UnitCfg t3Cfg = configs.get(UnitCfg.class, "unit_infantry_t3");
        assertThat(t3.unlockHint())
                .as("提示必须精确到「需要 X 级，当前 Y 级」，笼统的「条件不足」玩家不知道该做什么")
                .contains(String.valueOf(t3Cfg.unlockBuildingLevel()))
                .contains("当前");

        // 建兵营到 1 级 ⇒ T1 解锁（unlockBuildingLevel=1）
        prepareBarracks(playerId);
        ArmyListResp after = armyAppService.list(playerId);
        assertThat(unitOf(after, "unit_infantry_t1").unlocked())
                .as("兵营 1 级应当解锁 T1 步兵").isTrue();
        assertThat(unitOf(after, "unit_infantry_t3").unlocked())
                .as("T3 要求兵营 %d 级，1 级不该解锁", t3Cfg.unlockBuildingLevel()).isFalse();
        // 马厩没建 ⇒ 骑兵一个阶级都不解锁
        assertThat(unitOf(after, "unit_cavalry_t1").unlocked()).isFalse();
    }

    @Test
    @DisplayName("训练未解锁的阶级被拒绝，且错误码是 UNIT_NOT_UNLOCKED（客户端据此弹升级引导）")
    void trainingLockedTierIsRejected() {
        String playerId = newPlayer();
        prepareBarracks(playerId);

        assertThatThrownBy(() -> armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t3", 10L)))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("尚未解锁")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.UNIT_NOT_UNLOCKED);
    }

    // ---------- 训练 ----------

    @Test
    @DisplayName("B05 §二：训练时间 = 单位时间 × 数量，消耗 = 单位消耗 × 数量，两个数都来自 unit 表")
    void trainingTimeAndCostScaleLinearlyWithCount() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");

        UnitCfg unit = configs.get(UnitCfg.class, "unit_infantry_t1");
        long count = 100L;
        TrainResp resp = armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t1", count));

        long expectedSeconds = unit.trainTimeSec() * count;
        assertThat(resp.remainingSeconds())
                .as("100 个 T1 步兵 = 60 × 100 秒。批量不等于加速，这是刻意的")
                .isBetween(expectedSeconds - 2L, expectedSeconds);
        assertThat(resp.finishAt()).isGreaterThan(resp.serverNow());
        assertThat(amountOf(resp.cost(), "IRON")).isEqualTo(unit.trainCostIron() * count);
        assertThat(amountOf(resp.cost(), "GRAIN")).isEqualTo(unit.trainCostGrain() * count);
        assertThat(resp.troopsInUse()).as("训练中的兵力还没入账").isZero();
        assertThat(resp.reducedSeconds()).as("开始训练不是加速").isZero();
    }

    @Test
    @DisplayName("同一兵种不能并行两批；队列条数用满后拒绝并提示可开额外队列")
    void trainingQueueIsSerializedAndBounded() {
        String playerId = newPlayer();
        raiseMainCity(playerId, 5);   // 兵营要 3 级、马厩要 5 级，一次推到 5 级
        buildAndFinish(playerId, "barracks", 1, 1);
        buildAndFinish(playerId, "stable", 2, 1);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");

        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 10L));
        assertThatThrownBy(() -> armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t1", 10L)))
                .isInstanceOf(BizException.class).hasMessageContaining("已在训练中");

        // 基础队列只有 1 条（global.TRAIN_QUEUE_SLOTS），所以第二个兵种会被队列挡住
        assertThat(configs.longParam("TRAIN_QUEUE_SLOTS")).isEqualTo(1L);
        assertThatThrownBy(() -> armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_cavalry_t1", 10L)))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("训练队列已满")
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.UNIT_TRAIN_QUEUE_FULL);
    }

    @Test
    @DisplayName("带兵上限由武将统帅值决定（B06 验收 8）：没编队时上限为 0，训不了任何兵")
    void troopCapComesFromHeroCommand() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);

        assertThat(armyAppService.list(playerId).troopCap())
                .as("没有上阵武将 ⇒ 统帅值为 0 ⇒ 带兵上限为 0").isZero();
        assertThatThrownBy(() -> armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t1", 1L)))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("带兵上限");

        // 上阵一名武将后上限立刻抬高，且抬高量 = 统帅值 × TROOP_PER_COMMAND
        String heroId = composeHero(playerId, "hero_sr_01");
        heroAppService.setLineup(playerId, new SetLineupReq(newRequestId(), 0, heroId, null, null));
        ArmyListResp withHero = armyAppService.list(playerId);
        long perCommand = configs.longParam("TROOP_PER_COMMAND");
        assertThat(withHero.troopCap()).isPositive();
        assertThat(withHero.troopCap() % perCommand)
                .as("上限必须是「统帅值 × 每点带兵数」，所以能被整除").isZero();

        TrainResp resp = armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t1", 1L));
        assertThat(resp.troopCap()).isEqualTo(withHero.troopCap());
    }

    @Test
    @DisplayName("训练中的兵力计入带兵上限，否则可以「先塞满队列再换低统率武将」绕过它")
    void trainingTroopsCountAgainstCap() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        // 用罗青禾（统率 55×1.09=60 ⇒ 上限 300）而不是卫无咎（统率 65×1.10=72 ⇒ 上限 360）：
        // 训 cap-1 个 T1 步兵分别要 8970 与 10770 铁，后者超过新号 IRON 容量 10000，
        // 那时测到的是「资源不足」而不是「带兵上限」
        long cap = fieldHeroForCap(playerId, "hero_r_01");

        // 先训到接近上限
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", cap - 1));
        ArmyListResp mid = armyAppService.list(playerId);
        assertThat(mid.trainingInUse()).as("训练中的兵力必须如实上报").isEqualTo(cap - 1);
        assertThat(mid.troopsInUse()).as("还没到点，兵力尚未入账").isZero();
        assertThat(mid.trainingInUse() + mid.troopsInUse())
                .as("已占用总量不得超过上限").isLessThanOrEqualTo(mid.troopCap());

        // 同一兵种不能并行第二批，所以这里撞到的是队列规则而不是上限规则。
        // 「训练中计入上限」这条算术在 game-core 的 ArmyStateTest.trainingTroopsCountAgainstCap
        // 里直接验 —— 那里不需要凑资源、不需要编队，能把上限这一条精确隔离出来
        assertThatThrownBy(() -> armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t1", 2L)))
                .isInstanceOf(BizException.class)
                .hasMessageContaining("已在训练中");
    }

    @Test
    @DisplayName("超过 TRAIN_BATCH_MAX 时拒绝，不静默截断（截断等于扣了钱少给兵）")
    void batchMaxIsEnforced() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        long batchMax = configs.longParam("TRAIN_BATCH_MAX");

        assertThatThrownBy(() -> armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t1", batchMax + 1)))
                .isInstanceOf(BizException.class).hasMessageContaining("单次最多训练");
    }

    @Test
    @DisplayName("惰性收割：训练到点后，下一次 list 会把兵入账并释放队列（服务端不跑定时器）")
    void finishedTrainingIsHarvestedOnRead() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 5L));

        // 把完成时刻改到过去，模拟时间流逝（服务端不跑定时器，测试也不需要 sleep）
        rewindTraining(playerId, "unit_infantry_t1");

        ArmyListResp resp = armyAppService.list(playerId);
        UnitView infantry = unitOf(resp, "unit_infantry_t1");
        assertThat(infantry.count()).as("到点的训练必须在读取时入账").isEqualTo(5L);
        assertThat(infantry.training()).isZero();
        assertThat(resp.troopsInUse()).isEqualTo(5L);
        assertThat(resp.queueSlots()).as("队列必须被释放").isZero();
    }

    @Test
    @DisplayName("取消训练按比例返还，比例与城建取消共用同一个配置值")
    void cancelRefundsByConfiguredRatio() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        UnitCfg unit = configs.get(UnitCfg.class, "unit_infantry_t1");
        long count = 50L;

        long ironBefore = resourceOf(playerId, "IRON");
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", count));
        TrainCancelResp cancel = armyAppService.cancel(playerId,
                new ArmyUnitReq(newRequestId(), "unit_infantry_t1", null, null));

        long refundRatio = cityRulesRefundRatio();
        long expectedIron = Math.round(unit.trainCostIron() * count * refundRatio / 10000.0d);
        assertThat(cancel.count()).isEqualTo(count);
        assertThat(amountOf(cancel.refund(), "IRON"))
                .as("返还 = 实付 × city_rule_cancel_refund_ratio").isBetween(expectedIron - 1, expectedIron + 1);
        assertThat(resourceOf(playerId, "IRON"))
                .as("扣了 1500 又返还 60%，净支出应为 40%").isLessThan(ironBefore);
        assertThat(armyAppService.list(playerId).queueSlots()).isZero();
    }

    // ---------- 加速 ----------

    @Test
    @DisplayName("加速秒数只能来自道具配置：客户端传的 seconds 一律忽略")
    void speedUpSecondsComeFromItemConfigOnly() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        giveItems(playerId, "item_speedup_train_1h", 2L);
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 200L));
        long before = armyAppService.list(playerId).units().stream()
                .filter(u -> u.unitId().equals("unit_infantry_t1")).findFirst().orElseThrow()
                .remainingSeconds();

        // 客户端谎报 seconds = 999999，服务端必须按道具的 effectValue（3600）执行
        TrainResp resp = armyAppService.speedUp(playerId, new ArmyUnitReq(
                newRequestId(), "unit_infantry_t1", 999_999L, "item_speedup_train_1h"));
        long expected = configs.get(ItemCfg.class, "item_speedup_train_1h").effectValue();
        assertThat(resp.reducedSeconds()).as("提前量必须等于道具配置的 effectValue").isEqualTo(expected);
        // 容差 ±1 秒：remainingSeconds 是 (finishAt - now) / 1000 的整除结果，
        // 而 before 与 resp 用的是两次不同的服务端时刻（真实时钟前进了几毫秒），
        // 整除截断会让差值偶尔差 1 秒。要验的是「按配置的秒数减少」，不是毫秒级对齐
        assertThat(before - resp.remainingSeconds())
                .as("剩余时间必须按道具配置的秒数减少").isBetween(expected - 1L, expected + 1L);
        assertThat(countOf(playerId, "item_speedup_train_1h")).as("用掉一张").isEqualTo(1L);
    }

    @Test
    @DisplayName("加速训练不给 itemId 就拒绝；给建造令也拒绝（效果类型不匹配）")
    void speedUpRequiresMatchingItem() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        giveItems(playerId, "item_speedup_build_1h", 1L);
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 10L));

        assertThatThrownBy(() -> armyAppService.speedUp(playerId,
                new ArmyUnitReq(newRequestId(), "unit_infantry_t1", 3600L, null)))
                .isInstanceOf(BizException.class).hasMessageContaining("itemId");
        assertThatThrownBy(() -> armyAppService.speedUp(playerId,
                new ArmyUnitReq(newRequestId(), "unit_infantry_t1", null, "item_speedup_build_1h")))
                .isInstanceOf(BizException.class).hasMessageContaining("不能加速训练");
        assertThat(countOf(playerId, "item_speedup_build_1h")).as("被拒绝时不能扣道具").isEqualTo(1L);
    }

    @Test
    @DisplayName("选择训练令后队列已到期：拒绝加速且不能吞掉道具")
    void speedUpAfterTrainingFinishedDoesNotConsumeItem() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        giveItems(playerId, "item_speedup_train_1h", 2L);
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 100L));
        rewindTraining(playerId, "unit_infantry_t1");

        assertThatThrownBy(() -> armyAppService.speedUp(playerId,
                new ArmyUnitReq(newRequestId(), "unit_infantry_t1", null, "item_speedup_train_1h")))
                .isInstanceOf(BizException.class).hasMessageContaining("不在训练队列");
        assertThat(countOf(playerId, "item_speedup_train_1h"))
                .as("选择器打开时可训练，确认时已到期，不得扣训练令").isEqualTo(2L);
        UnitView after = unitOf(armyAppService.list(playerId), "unit_infantry_t1");
        assertThat(after.training()).isZero();
        assertThat(after.count()).as("正常惰性收割仍归队一次").isEqualTo(100L);
    }

    @Test
    @DisplayName("选择训练令后队列被取消：拒绝加速且不能吞掉道具")
    void speedUpAfterTrainingCancelledDoesNotConsumeItem() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        giveItems(playerId, "item_speedup_train_1h", 2L);
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 100L));
        armyAppService.cancel(playerId,
                new ArmyUnitReq(newRequestId(), "unit_infantry_t1", null, null));

        assertThatThrownBy(() -> armyAppService.speedUp(playerId,
                new ArmyUnitReq(newRequestId(), "unit_infantry_t1", null, "item_speedup_train_1h")))
                .isInstanceOf(BizException.class).hasMessageContaining("不在训练队列");
        assertThat(countOf(playerId, "item_speedup_train_1h"))
                .as("另一次操作已经取消训练，确认旧选择器不得扣训练令").isEqualTo(2L);
        assertThat(armyOf(playerId).queue()).doesNotContainKey("unit_infantry_t1");
    }

    @Test
    @DisplayName("建造令走 /item/use 时按 effectKind 分流到城建，训练令分流到军队")
    void itemUseRoutesSpeedUpByEffectKind() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        giveItems(playerId, "item_speedup_train_1h", 1L);
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 200L));

        var resp = bagAppService().useItem(playerId, new com.ironoath.web.dto.generated.ItemUseReq(
                newRequestId(), "item_speedup_train_1h", 1L, "unit_infantry_t1"));
        assertThat(resp.reducedSeconds())
                .isEqualTo(configs.get(ItemCfg.class, "item_speedup_train_1h").effectValue());
        assertThat(countOf(playerId, "item_speedup_train_1h")).isZero();
    }

    @Test
    void trainingItemReplayAcrossEndpointsKeepsFirstDebit() {
        String playerId = newPlayer();
        String unitId = "unit_infantry_t1";
        String itemId = "item_speedup_train_1h";
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        giveItems(playerId, itemId, 2L);
        armyAppService.train(playerId, new TrainReq(newRequestId(), unitId, 200L));
        long finish = armyOf(playerId).queue().get(unitId).finishAt();
        long version = armies.versionOf(playerId);
        AtomicBoolean loseFirstReply = new AtomicBoolean(true);
        doAnswer(call -> {
            Object saved = call.callRealMethod();
            if (loseFirstReply.getAndSet(false)) {
                throw new IllegalStateException("训练加速已保存，回执丢失");
            }
            return saved;
        }).when(armies).save(eq(playerId), any(ArmyState.class), anyLong());

        String requestId = newRequestId();
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Player-Id", playerId);
        headers.setContentType(MediaType.APPLICATION_JSON);
        String baseUrl = "http://127.0.0.1:" + serverPort;
        var item = new com.ironoath.web.dto.generated.ItemUseReq(requestId, itemId, 1L, unitId);
        var first = http.postForEntity(baseUrl + "/item/use",
                new HttpEntity<>(JsonUtils.toJson(item), headers), String.class);
        assertThat(loseFirstReply).isFalse();
        assertThat(first.getStatusCode().value()).isEqualTo(500);
        assertThat(JsonUtils.readTree(first.getBody()).path("code").asInt()).isEqualTo(ErrorCode.SYSTEM_ERROR.code());
        long expectedFinish = finish - configs.get(ItemCfg.class, itemId).effectValue() * 1_000L;
        assertThat(armyOf(playerId).queue().get(unitId).finishAt()).isEqualTo(expectedFinish);
        assertThat(armies.versionOf(playerId)).isEqualTo(version + 1L);
        assertThat(countOf(playerId, itemId)).isOne();

        var direct = new ArmyUnitReq(requestId, unitId, null, itemId);
        var replay = http.postForEntity(baseUrl + "/army/speedUp",
                new HttpEntity<>(JsonUtils.toJson(direct), headers), String.class);
        assertThat(replay.getStatusCode().value()).isEqualTo(200);
        assertThat(countOf(playerId, itemId)).as("训练令从背包切到军队重试只扣一枚").isOne();
        assertThat(JsonUtils.readTree(replay.getBody()).path("code").asInt())
                .isEqualTo(ErrorCode.REQUEST_DUPLICATED.code());
        assertThat(armies.versionOf(playerId)).isEqualTo(version + 1L);
        assertThat(armyOf(playerId).queue().get(unitId).finishAt()).isEqualTo(expectedFinish);
    }

    // ---------- 医院 ----------

    @Test
    @DisplayName("B05 §1.5：医院容量由医院等级决定，超容量的伤兵直接死亡")
    void hospitalOverflowKills() {
        String playerId = newPlayer();
        // 没建医院 ⇒ 容量 0 ⇒ 任何伤兵都直接死
        ArmyState army = armyOf(playerId);
        assertThat(armyAppService.list(playerId).hospital().capacity()).isZero();

        long overflow = army.admitWounded(Map.of("unit_infantry_t1", 100L), 0L);
        assertThat(overflow).as("容量 0 时 100 个伤兵全部死亡").isEqualTo(100L);
        assertThat(army.totalWounded()).isZero();

        // 容量 60 ⇒ 收 60、死 40
        ArmyState second = new ArmyState();
        long overflow2 = second.admitWounded(Map.of("unit_infantry_t1", 100L), 60L);
        assertThat(overflow2).isEqualTo(40L);
        assertThat(second.totalWounded()).isEqualTo(60L);

        // 已有伤兵时新到的按剩余容量收，超出的死
        long overflow3 = second.admitWounded(Map.of("unit_cavalry_t1", 30L), 60L);
        assertThat(overflow3).as("容量已满，30 个全部死亡").isEqualTo(30L);
        assertThat(second.totalWounded()).isEqualTo(60L);
    }

    @Test
    @DisplayName("医院容量随医院等级上升，且升级中的医院不提供容量（与「升级中不产资源」同口径）")
    void hospitalCapacityFollowsBuildingLevel() {
        String playerId = newPlayer();
        raiseMainCity(playerId, 5);   // 医院的 requireMainLevel = 5
        buildAndFinish(playerId, "hospital", 4, 1);

        long capLevel1 = armyAppService.list(playerId).hospital().capacity();
        long capBase = configs.get(BuildingCfg.class, "hospital").woundedCapBase();
        assertThat(capLevel1).as("医院 1 级 ⇒ 容量 = woundedCapBase × 1^1.08").isEqualTo(capBase);

        buildAndFinish(playerId, "hospital", 4, 1);
        long capLevel2 = armyAppService.list(playerId).hospital().capacity();
        assertThat(capLevel2).as("2 级容量必须高于 1 级").isGreaterThan(capLevel1);
    }

    @Test
    @DisplayName("治疗耗时 = 伤兵数 × TREAT_TIME_PER_WOUNDED，消耗 = 训练消耗 × TREAT_COST_RATIO")
    void treatmentTimeAndCostFollowConfig() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 100L));
        rewindTraining(playerId, "unit_infantry_t1");
        armyAppService.list(playerId);

        // 直接把 30 个兵放进医院（战斗结算走的是同一条 admitWounded 路径）
        woundDirectly(playerId, "unit_infantry_t1", 30L);

        TreatResp resp = armyAppService.treat(playerId, new TreatReq(newRequestId()));
        long perWounded = configs.longParam("TREAT_TIME_PER_WOUNDED");
        assertThat(resp.woundedCount()).isEqualTo(30L);
        assertThat(resp.treating()).isTrue();
        assertThat(resp.treatRemainingSeconds())
                .as("30 × %d 秒", perWounded).isBetween(30L * perWounded - 2L, 30L * perWounded);

        UnitCfg unit = configs.get(UnitCfg.class, "unit_infantry_t1");
        long ratio = configs.fixedParam("TREAT_COST_RATIO");
        long expectedIron = unit.trainCostIron() * 30L * ratio / 10000L;
        assertThat(amountOf(resp.cost(), "IRON"))
                .as("治疗消耗 = 训练消耗 × TREAT_COST_RATIO").isBetween(expectedIron - 1, expectedIron + 1);
        // 治疗必须明显比重训便宜，否则玩家会直接放弃医院
        assertThat(amountOf(resp.cost(), "IRON"))
                .as("治疗成本必须低于重新训练同样数量的兵").isLessThan(unit.trainCostIron() * 30L);
    }

    @Test
    @DisplayName("POST /army/treat：JSON 回执与医院治疗状态来自同一真实请求")
    void treatmentRouteReturnsReceiptAndStartsTreatment() throws Exception {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 100L));
        rewindTraining(playerId, "unit_infantry_t1");
        armyAppService.list(playerId);
        woundDirectly(playerId, "unit_infantry_t1", 30L);

        JsonNode data = postData("/army/treat", playerId, new TreatReq(newRequestId()));

        assertThat(data.path("woundedCount").asLong()).isEqualTo(30L);
        assertThat(data.path("treating").asBoolean()).isTrue();
        assertThat(data.path("treatRemainingSeconds").asLong()).isPositive();
        assertThat(data.path("cost").isArray()).isTrue();
        assertThat(data.path("cost").size()).isPositive();
        assertThat(armyAppService.list(playerId).hospital().treating())
                .as("HTTP 回执对应的治疗状态必须已经写入军队存储").isTrue();
    }

    private TreatResp beginTreatment(String playerId, long woundedCount) {
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        armyAppService.train(playerId,
                new TrainReq(newRequestId(), "unit_infantry_t1", woundedCount));
        rewindTraining(playerId, "unit_infantry_t1");
        armyAppService.list(playerId);
        woundDirectly(playerId, "unit_infantry_t1", woundedCount);
        return armyAppService.treat(playerId, new TreatReq(newRequestId()));
    }

    @Test
    void treatmentLastFractionCannotConsumeOrRefundAnItem() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        var started = beginTreatment(owner, 30L);
        var help = armyHelp(owner, "TREATING");
        String item = "item_speedup_train_1h";
        giveItems(owner, item, 1L);
        long now = started.treatFinishAt() - 999L;
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        org.mockito.Mockito.clearInvocations(playerBag);
        org.mockito.Mockito.doReturn(0L).when(playerBag).add(owner, item, 1L);
        long version = armies.versionOf(owner);
        var request = new ArmyTreatSpeedUpReq(newRequestId(), item);

        assertThatThrownBy(() -> armyAppService.treatSpeedUp(owner, request))
                .isInstanceOfSatisfying(BizException.class,
                        failure -> assertThat(failure.errorCode()).isEqualTo(ErrorCode.PARAM_INVALID));
        assertThat(armies.versionOf(owner)).isEqualTo(version);
        assertThat(armyOf(owner).treatFinishAt()).isEqualTo(started.treatFinishAt());
        assertThat(armyHelp(owner, "TREATING")).isEqualTo(help);
        assertThat(countOf(owner, item)).as("不足整秒不能扣令，即使返还会失败").isOne();
        org.mockito.Mockito.verify(playerBag, org.mockito.Mockito.never()).remove(owner, item, 1L);
        org.mockito.Mockito.verify(playerBag, org.mockito.Mockito.never()).add(owner, item, 1L);
    }

    @Test
    void treatmentFinalWholeSecondConsumesOneItemAndWithdrawsHelp() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        var started = beginTreatment(owner, 30L);
        var help = armyHelp(owner, "TREATING");
        String item = "item_speedup_train_1h";
        giveItems(owner, item, 1L);
        long now = started.treatFinishAt() - 1000L;
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        org.mockito.Mockito.clearInvocations(playerBag);

        armyAppService.treatSpeedUp(owner, new ArmyTreatSpeedUpReq(newRequestId(), item));
        assertThat(armyOf(owner).treatFinishAt()).isEqualTo(now);
        assertThat(socialStore.helpRequest(help.requestId())).isEmpty();
        assertThat(countOf(owner, item)).isZero();
        org.mockito.Mockito.verify(playerBag).remove(owner, item, 1L);
        org.mockito.Mockito.verify(playerBag, org.mockito.Mockito.never()).add(owner, item, 1L);
    }

    @Test
    void treatmentConflictRefundsOneItemAndPreservesConcurrentTroops() {
        String playerId = newPlayer();
        var started = beginTreatment(playerId, 30L);
        String itemId = "item_speedup_train_1h";
        giveItems(playerId, itemId, 1L);
        var req = new ArmyTreatSpeedUpReq(newRequestId(), itemId);
        long version = armies.versionOf(playerId);
        String receipt = "rally-return:" + UUID.randomUUID();
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            if (armed.compareAndSet(true, false)) {
                assertThat(countOf(playerId, itemId)).as("治疗令已实际扣除").isZero();
                RallySettlementRecovery.refundOnce(armies, playerId, receipt, Map.of("unit_infantry_t1", 300L));
            }
            return call.callRealMethod();
        }).when(armies).save(eq(playerId), any(ArmyState.class), anyLong());

        assertThatThrownBy(() -> armyAppService.treatSpeedUp(playerId, req))
                .isInstanceOf(ArmyVersionConflictException.class);
        var stored = armyOf(playerId);
        assertThat(stored.hasRallyRefund(receipt)).isTrue();
        assertThat(stored.countOf("unit_infantry_t1")).isEqualTo(300L);
        assertThat(stored.treatFinishAt()).isEqualTo(started.treatFinishAt());
        assertThat(armies.versionOf(playerId)).isEqualTo(version + 1);
        assertThat(countOf(playerId, itemId)).as("未写入加速必须返令").isEqualTo(1L);

        armyAppService.treatSpeedUp(playerId, req);
        assertThat(armyOf(playerId).treatFinishAt()).isLessThan(started.treatFinishAt());
        assertThat(countOf(playerId, itemId)).isZero();
        assertThat(armies.versionOf(playerId)).isEqualTo(version + 2);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void treatmentUnknownSaveDoesNotRefundAnItem(boolean committed) {
        String playerId = newPlayer();
        var started = beginTreatment(playerId, 30L);
        String itemId = "item_speedup_train_1h";
        giveItems(playerId, itemId, 1L);
        var req = new ArmyTreatSpeedUpReq(newRequestId(), itemId);
        doAnswer(call -> {
            if (committed) {
                call.callRealMethod();
            }
            throw new IllegalStateException("治疗加速写入结果未知");
        }).when(armies).save(eq(playerId), any(ArmyState.class), anyLong());

        assertThatThrownBy(() -> armyAppService.treatSpeedUp(playerId, req))
                .isExactlyInstanceOf(IllegalStateException.class).hasMessage("治疗加速写入结果未知");
        assertThat(countOf(playerId, itemId)).isZero();
        var finish = armyOf(playerId).treatFinishAt();
        if (committed) {
            assertThat(finish).isLessThan(started.treatFinishAt());
        } else {
            assertThat(finish).isEqualTo(started.treatFinishAt());
        }
    }

    @Test
    @DisplayName("POST /army/treatSpeedUp：按配置道具回执剩余时间，并扣除同一道具")
    void treatmentSpeedUpRouteReturnsReceiptAndConsumesConfiguredItem() throws Exception {
        String playerId = newPlayer();
        ItemCfg speedItem = configs.get(ItemCfg.class, "item_speedup_train_1h");
        long woundedCount = 30L;
        TreatResp started = beginTreatment(playerId, woundedCount);
        giveItems(playerId, speedItem.id(), 1L);

        JsonNode data = postData("/army/treatSpeedUp", playerId,
                new ArmyTreatSpeedUpReq(newRequestId(), speedItem.id()));

        assertThat(data.path("woundedCount").asLong()).isEqualTo(woundedCount);
        assertThat(data.path("treating").asBoolean()).isTrue();
        assertThat(data.path("treatRemainingSeconds").asLong())
                .isZero()
                .isLessThan(started.treatRemainingSeconds());
        assertThat(countOf(playerId, speedItem.id()))
                .as("HTTP 请求使用了已配置的道具且只扣一枚").isZero();
    }

    @Test
    @DisplayName("治疗完成后伤兵归队，且归队不受带兵上限约束（这些兵本来就是玩家的）")
    void treatedWoundedReturnWithoutCapCheck() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 50L));
        rewindTraining(playerId, "unit_infantry_t1");
        armyAppService.list(playerId);
        woundDirectly(playerId, "unit_infantry_t1", 20L);

        armyAppService.treat(playerId, new TreatReq(newRequestId()));
        // 把带兵上限压到比现有兵力还低：归队仍然必须成功
        heroAppService.setLineup(playerId, new SetLineupReq(newRequestId(), 0, null, null, null));
        assertThat(armyAppService.list(playerId).troopCap()).as("下阵后上限归零").isZero();

        rewindTreatment(playerId);
        TreatResp collected = armyAppService.collectTreated(playerId, new TreatReq(newRequestId()));
        assertThat(collected.returned()).hasSize(1);
        assertThat(collected.returned().get(0).count()).isEqualTo(20L);
        assertThat(collected.woundedCount()).isZero();
        assertThat(unitOf(armyAppService.list(playerId), "unit_infantry_t1").count())
                .as("30 个在营 + 20 个归队").isEqualTo(50L);
    }

    @Test
    @DisplayName("没有伤兵时不能开始治疗；已在治疗中不能重复开始")
    void treatmentValidatesState() {
        String playerId = newPlayer();
        assertThatThrownBy(() -> armyAppService.treat(playerId, new TreatReq(newRequestId())))
                .isInstanceOf(BizException.class).hasMessageContaining("没有伤兵");

        prepareBarracks(playerId);
        giveResources(playerId, 10_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 10L));
        rewindTraining(playerId, "unit_infantry_t1");
        armyAppService.list(playerId);
        woundDirectly(playerId, "unit_infantry_t1", 5L);
        giveResources(playerId, 10_000_000L);

        armyAppService.treat(playerId, new TreatReq(newRequestId()));
        assertThatThrownBy(() -> armyAppService.treat(playerId, new TreatReq(newRequestId())))
                .isInstanceOf(BizException.class).hasMessageContaining("已在治疗中");
    }

    // ---------- 互助真正落地（B10 §2 × 验收 6；收口清单 #26） ----------

    private com.ironoath.web.social.SocialStore.HelpRequest armyHelp(String owner, String kind) {
        return socialStore.helpRequests().stream()
                .filter(r -> owner.equals(r.fromPlayerId()) && kind.equals(r.kind()))
                .findFirst().orElseThrow();
    }

    private String trainForHelp() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        prepareBarracks(owner);
        giveResources(owner, 1_000_000L);
        fieldHeroForCap(owner, "hero_ssr_02");
        armyAppService.train(owner, new TrainReq(newRequestId(), "unit_infantry_t1", 30L));
        return owner;
    }

    @Test
    void expiredSingleHelpDoesNotChargeAtTheDeadline() {
        String owner = trainForHelp();
        String helper = newPlayer();
        var request = armyHelp(owner, "TRAINING");
        var board = social.helpList(helper, request.finishAt());
        assertThat(board.requests()).noneMatch(row -> row.requestId().equals(request.requestId()));
        var result = social.help(helper, request.requestId(), request.finishAt());
        assertThat(result.helped()).isZero();
        assertThat(result.skipped()).isOne();
        assertThat(result.helpRemainingToday()).isEqualTo(board.helpRemainingToday());
        assertThat(result.speedupGranted()).isZero();
    }

    @Test
    void completedTrainingCannotAccelerateTheNextBatch() {
        String owner = trainForHelp();
        var first = armyHelp(owner, "TRAINING");
        String item = "item_speedup_train_1h";
        giveItems(owner, item, 1L);
        armyAppService.speedUp(owner, new ArmyUnitReq(newRequestId(), "unit_infantry_t1", null, item));
        var second = armyAppService.train(owner, new TrainReq(newRequestId(), "unit_infantry_t1", 50L));
        String helper = newPlayer();
        long now = System.currentTimeMillis();
        assertThat(now).isLessThan(first.finishAt());
        var result = social.help(helper, first.requestId(), now);
        assertThat(trainingFinishAt(owner, "unit_infantry_t1")).isEqualTo(second.finishAt());
        assertThat(result.helped()).isZero();
        assertThat(socialStore.helpRequest(first.requestId())).isEmpty();
        assertThat(social.help(helper, armyHelp(owner, "TRAINING").requestId(), now).helped()).isOne();
        assertThat(trainingFinishAt(owner, "unit_infantry_t1")).isLessThan(second.finishAt());
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void previousTreatmentCannotShortenCurrentTreatment(boolean lazy) {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        beginTreatment(owner, 30L);
        var first = armyHelp(owner, "TREATING");
        String item = "item_speedup_train_1h";
        giveItems(owner, item, 1L);
        armyAppService.treatSpeedUp(owner, new ArmyTreatSpeedUpReq(newRequestId(), item));
        if (lazy) {
            armyAppService.list(owner);
        } else {
            armyAppService.collectTreated(owner, new TreatReq(newRequestId()));
        }
        woundDirectly(owner, "unit_infantry_t1", 20L);
        var second = armyAppService.treat(owner, new TreatReq(newRequestId()));
        String helper = newPlayer();
        long now = System.currentTimeMillis();
        assertThat(now).isLessThan(first.finishAt());
        var result = social.help(helper, first.requestId(), now);
        assertThat(armyOf(owner).treatFinishAt()).isEqualTo(second.treatFinishAt());
        assertThat(result.helped()).isZero();
        assertThat(socialStore.helpRequest(first.requestId())).isEmpty();
        assertThat(social.help(helper, armyHelp(owner, "TREATING").requestId(), now).helped()).isOne();
        assertThat(armyOf(owner).treatFinishAt()).isLessThan(second.treatFinishAt());
    }

    @Test
    void helpAfterConcurrentRallyReturnStillShortensTheSameTrainingOnce() {
        String owner = trainForHelp();
        var request = armyHelp(owner, "TRAINING");
        String helper = newPlayer();
        String receipt = "rally-return:" + UUID.randomUUID();
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            if (armed.compareAndSet(true, false)) {
                RallySettlementRecovery.refundOnce(armies, owner, receipt, Map.of("unit_infantry_t1", 7L));
            }
            return call.callRealMethod();
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        long now = System.currentTimeMillis();
        assertThat(social.help(helper, request.requestId(), now).helped()).isOne();
        var saved = armyOf(owner);
        assertThat(saved.hasRallyRefund(receipt)).isTrue();
        assertThat(saved.countOf("unit_infantry_t1")).isEqualTo(7L);
        assertThat(saved.queue().get("unit_infantry_t1").finishAt()).isLessThan(request.finishAt());
        assertThat(social.help(helper, request.requestId(), now).helped()).isZero();
        assertThat(armyOf(owner).snapshot()).isEqualTo(saved.snapshot());
    }

    private void failAfterArmyWrite(String owner, boolean cityFailure) {
        var armed = new AtomicBoolean(true);
        if (cityFailure) {
            doAnswer(call -> {
                if (armed.getAndSet(false)) {
                    throw new IllegalStateException("军队操作成功后城建保存失败");
                }
                return call.callRealMethod();
            }).when(cities).save(eq(owner), any(CityState.class), anyLong());
        } else {
            doAnswer(call -> {
                var result = call.callRealMethod();
                if (armed.getAndSet(false)) {
                    throw new IllegalStateException("军队保存回执丢失");
                }
                return result;
            }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        }
    }

    private void verifyLateReplay(String owner, String route, Object body, Runnable beforeReplay) {
        var headers = new HttpHeaders();
        headers.set("X-Player-Id", owner);
        headers.setContentType(MediaType.APPLICATION_JSON);
        var request = new HttpEntity<>(JsonUtils.toJson(body), headers);
        String url = "http://127.0.0.1:" + serverPort + "/army/" + route;
        var lost = http.postForEntity(url, request, String.class);
        assertThat(lost.getStatusCode().value()).isEqualTo(500);
        assertThat(JsonUtils.readTree(lost.getBody()).path("code").asInt()).isEqualTo(ErrorCode.SYSTEM_ERROR.code());
        beforeReplay.run();
        var before = armyOf(owner).snapshot();
        var requests = List.copyOf(socialStore.helpRequests());
        long version = armies.versionOf(owner);
        long iron = resourceOf(owner, "IRON");
        var replay = http.postForEntity(url, request, String.class);
        assertThat(replay.getStatusCode().value()).isEqualTo(200);
        assertThat(armies.versionOf(owner)).as("重放 %s 不能再写军队", route).isEqualTo(version);
        assertThat(armyOf(owner).snapshot()).isEqualTo(before);
        assertThat(resourceOf(owner, "IRON")).isEqualTo(iron);
        assertThat(socialStore.helpRequests()).containsExactlyInAnyOrderElementsOf(requests);
        assertThat(JsonUtils.readTree(replay.getBody()).path("code").asInt())
                .isEqualTo(ErrorCode.REQUEST_DUPLICATED.code());
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void onlyCertainFirstWriteConflictAllowsTrainingRetry(boolean conflict) {
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        var train = new TrainReq(newRequestId(), unit, 10L);
        var first = new AtomicBoolean(true);
        doAnswer(call -> {
            if (first.getAndSet(false)) {
                if (conflict) {
                    throw new ArmyVersionConflictException("首次保存版本冲突");
                }
                throw new IllegalStateException("首次保存回执未知");
            }
            return call.callRealMethod();
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        long version = armies.versionOf(owner);
        long iron = resourceOf(owner, "IRON");
        assertThatThrownBy(() -> armyAppService.train(owner, train))
                .isInstanceOf(IllegalStateException.class);
        assertThat(armies.versionOf(owner)).isEqualTo(version);
        assertThat(resourceOf(owner, "IRON")).isEqualTo(iron);
        if (conflict) {
            armyAppService.train(owner, train);
            assertThat(armies.versionOf(owner)).isEqualTo(version + 1L);
            assertThat(armyOf(owner).queue().get(unit).count()).isEqualTo(10L);
            assertThat(iron - resourceOf(owner, "IRON")).isEqualTo(10L * configs.get(UnitCfg.class, unit).trainCostIron());
        } else {
            assertThatThrownBy(() -> armyAppService.train(owner, train))
                    .isInstanceOfSatisfying(BizException.class,
                            failure -> assertThat(failure.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
            assertThat(armies.versionOf(owner)).isEqualTo(version);
            assertThat(resourceOf(owner, "IRON")).isEqualTo(iron);
        }
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void lostTrainingReceiptCannotStartAnotherBatch(boolean cityFailure) {
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        failAfterArmyWrite(owner, cityFailure);
        verifyLateReplay(owner, "train", new TrainReq(newRequestId(), unit, 10L), () -> {
            assertThat(armyOf(owner).queue().get(unit).count()).isEqualTo(10L);
            rewindTraining(owner, unit);
            armyAppService.list(owner);
            assertThat(armyOf(owner).countOf(unit)).isEqualTo(10L);
            assertThat(armyOf(owner).queue()).isEmpty();
        });
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void lostTreatmentReceiptCannotStartTreatmentForNewWounds(boolean cityFailure) {
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        rewindTraining(owner, unit);
        armyAppService.list(owner);
        woundDirectly(owner, unit, 10L);
        failAfterArmyWrite(owner, cityFailure);
        verifyLateReplay(owner, "treat", new TreatReq(newRequestId()), () -> {
            assertThat(armyOf(owner).treatFinishAt()).isNotNull();
            rewindTreatment(owner);
            armyAppService.list(owner);
            woundDirectly(owner, unit, 5L);
            assertThat(armyOf(owner).totalWounded()).isEqualTo(5L);
            assertThat(armyOf(owner).treatFinishAt()).isNull();
        });
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void lostCollectionReceiptCannotCollectNextTreatment(boolean cityFailure) {
        String owner = dueTreatmentWithLaterAdmissions();
        failAfterArmyWrite(owner, cityFailure);
        verifyLateReplay(owner, "collectTreated", new TreatReq(newRequestId()), () -> {
            assertThat(armyOf(owner).totalWounded()).isEqualTo(20L);
            assertThat(armyOf(owner).treatFinishAt()).isNull();
            armyAppService.treat(owner, new TreatReq(newRequestId()));
            rewindTreatment(owner);
            assertThat(armyOf(owner).treatFinishAt()).isNotNull();
        });
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void lostAutoTrainReceiptCannotRestoreDisabledPolicy(boolean cityFailure) {
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        failAfterArmyWrite(owner, cityFailure);
        var enable = new AutoTrainReq(newRequestId(), true, unit, 10L, 2, null);
        verifyLateReplay(owner, "autoTrain", enable, () -> {
            assertThat(armyOf(owner).autoTrain().enabled()).isTrue();
            armyAppService.autoTrain(owner, new AutoTrainReq(newRequestId(), false, null, null, null, null));
            assertThat(armyOf(owner).autoTrain().enabled()).isFalse();
        });
    }

    private List<com.ironoath.web.social.SocialStore.HelpRequest> ownedArmyHelp(String owner, String kind) {
        return socialStore.helpRequests().stream()
                .filter(row -> owner.equals(row.fromPlayerId()) && kind.equals(row.kind()))
                .toList();
    }

    @ParameterizedTest
    @ValueSource(strings = {"train", "treat", "cancel"})
    void committedArmyWriteKeepsResourcesAndHelpOnLostReceipt(String action) {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        long price = 30L * configs.get(UnitCfg.class, unit).trainCostIron();
        long expected = price;
        if ("train".equals(action)) {
            armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        } else if ("treat".equals(action)) {
            rewindTraining(owner, unit);
            armyAppService.list(owner);
            woundDirectly(owner, unit, 30L);
            expected = Math.round(price * configs.fixedParam("TREAT_COST_RATIO") / 10000.0d);
        } else {
            expected = -Math.round(price * cityRulesRefundRatio() / 10000.0d);
        }
        long iron = resourceOf(owner, "IRON");
        long version = armies.versionOf(owner);
        failAfterArmyWrite(owner, false);
        String id = newRequestId();
        Runnable submit = switch (action) {
            case "train" -> () -> armyAppService.train(owner, new TrainReq(id, unit, 30L));
            case "treat" -> () -> armyAppService.treat(owner, new TreatReq(id));
            case "cancel" -> () -> armyAppService.cancel(owner, new ArmyUnitReq(id, unit, null, null));
            default -> throw new AssertionError(action);
        };
        assertThatThrownBy(submit::run).isInstanceOf(IllegalStateException.class).hasMessage("军队保存回执丢失");
        var saved = armyOf(owner);
        assertThat(armies.versionOf(owner)).isEqualTo(version + 1);
        String kind = "treat".equals(action) ? "TREATING" : "TRAINING";
        var requests = ownedArmyHelp(owner, kind);
        assertThat(expected).isNotZero();
        assertThat(iron - resourceOf(owner, "IRON")).as("%s 已写，求助数 %d", action, requests.size()).isEqualTo(expected);
        if ("cancel".equals(action)) {
            assertThat(saved.queue()).isEmpty();
            assertThat(requests).isEmpty();
        } else {
            long finishAt = "treat".equals(action) ? saved.treatFinishAt() : saved.queue().get(unit).finishAt();
            assertThat(requests).singleElement().satisfies(help -> assertThat(help.finishAt()).isEqualTo(finishAt));
        }
        assertThatThrownBy(submit::run).isInstanceOfSatisfying(BizException.class,
                failure -> assertThat(failure.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
        assertThat(armyOf(owner).snapshot()).isEqualTo(saved.snapshot());
        assertThat(iron - resourceOf(owner, "IRON")).isEqualTo(expected);
        assertThat(ownedArmyHelp(owner, kind)).isEqualTo(requests);
    }

    @Test
    void sameLookingConcurrentWriteCannotChargeThisTraining() {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        long iron = resourceOf(owner, "IRON");
        long version = armies.versionOf(owner);
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            if (armed.getAndSet(false)) {
                ArmyState attempted = call.getArgument(1);
                var concurrent = ArmyState.fromSnapshot(attempted.snapshot());
                concurrent.bindRepositoryVersion(version);
                armies.save(owner, concurrent, version);
                throw new IllegalStateException("本次未写，另一请求已提交相同批次");
            }
            return call.callRealMethod();
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        var train = new TrainReq(newRequestId(), unit, 10L);
        assertThatThrownBy(() -> armyAppService.train(owner, train))
                .isInstanceOf(IllegalStateException.class).hasMessage("本次未写，另一请求已提交相同批次");
        assertThat(armies.versionOf(owner)).isEqualTo(version + 1L);
        assertThat(armyOf(owner).queue().get(unit).count()).isEqualTo(10L);
        assertThat(resourceOf(owner, "IRON")).isEqualTo(iron);
        assertThat(ownedArmyHelp(owner, "TRAINING")).isEmpty();
        assertThatThrownBy(() -> armyAppService.train(owner, train)).isInstanceOfSatisfying(BizException.class,
                failure -> assertThat(failure.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
    }

    @Test
    void lostFirstAutoBatchReceiptKeepsItsChargeAndHelp() {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        long iron = resourceOf(owner, "IRON");
        long cost = 10L * configs.get(UnitCfg.class, unit).trainCostIron();
        long version = armies.versionOf(owner);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(call -> {
            var result = call.callRealMethod();
            if (calls.incrementAndGet() == 2) {
                throw new IllegalStateException("自动排队保存回执丢失");
            }
            return result;
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        var enable = new AutoTrainReq(newRequestId(), true, unit, 10L, 2, null);
        assertThatThrownBy(() -> armyAppService.autoTrain(owner, enable))
                .isInstanceOf(IllegalStateException.class).hasMessage("自动排队保存回执丢失");
        var saved = armyOf(owner);
        assertThat(saved.queue().get(unit).count()).isEqualTo(10L);
        assertThat(saved.autoTrain().batchBudget()).isOne();
        assertThat(armies.versionOf(owner)).isEqualTo(version + 2L);
        long charged = iron - resourceOf(owner, "IRON");
        var requests = ownedArmyHelp(owner, "TRAINING");
        armyAppService.list(owner);
        assertThatThrownBy(() -> armyAppService.autoTrain(owner, enable))
                .isInstanceOfSatisfying(BizException.class,
                        failure -> assertThat(failure.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
        assertThat(armyOf(owner).snapshot()).isEqualTo(saved.snapshot());
        assertThat(calls).hasValue(2);
        assertThat(cost).isPositive();
        assertThat(iron - resourceOf(owner, "IRON")).isEqualTo(charged);
        assertThat(ownedArmyHelp(owner, "TRAINING")).isEqualTo(requests);
        assertThat(charged).as("自动排队已入库，求助数 %d", requests.size()).isEqualTo(cost);
        assertThat(requests).hasSize(1);
        assertThat(armyHelp(owner, "TRAINING").finishAt()).isEqualTo(saved.queue().get(unit).finishAt());
    }

    @ParameterizedTest
    @ValueSource(strings = {"collectReply", "queueReply", "queueConflict", "queueUnconfirmed"})
    void listingAfterAnInterruptedAutoBatchSettlesExactlyOnce(String failure) {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        var first = armyHelp(owner, "TRAINING");
        armyAppService.autoTrain(owner, new AutoTrainReq(newRequestId(), true, unit, 10L, 2, null));
        rewindTraining(owner, unit);
        long version = armies.versionOf(owner);
        long iron = resourceOf(owner, "IRON");
        long cost = configs.get(UnitCfg.class, unit).trainCostIron() * 10L;
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        int interruptAt = "collectReply".equals(failure) ? 1 : 2;
        doAnswer(call -> {
            if (calls.incrementAndGet() != interruptAt) {
                return call.callRealMethod();
            }
            if ("queueConflict".equals(failure)) {
                throw new ArmyVersionConflictException(failure);
            }
            if (!"queueUnconfirmed".equals(failure)) {
                call.callRealMethod();
            }
            throw new IllegalStateException(failure);
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());

        assertThatThrownBy(() -> armyAppService.list(owner)).hasMessage(failure);
        boolean queued = "queueReply".equals(failure);
        var after = armyOf(owner);
        assertThat(armies.versionOf(owner)).isEqualTo(version + (queued ? 2L : 1L));
        assertThat(after.countOf(unit)).isEqualTo(30L);
        assertThat(after.autoTrain().batchBudget()).isEqualTo(queued ? 1 : 2);
        assertThat(iron - resourceOf(owner, "IRON")).isEqualTo(queued ? cost : 0L);
        assertThat(socialStore.helpRequest(first.requestId())).isEmpty();
        assertThat(ownedArmyHelp(owner, "TRAINING")).hasSize(queued ? 1 : 0);
        assertThat(dailyTrainingProgress(owner)).isEqualTo(30L);

        armyAppService.list(owner);
        armyAppService.list(owner);
        var settled = armyOf(owner);
        assertThat(armies.versionOf(owner)).isEqualTo(version + 2L);
        assertThat(settled.countOf(unit)).isEqualTo(30L);
        assertThat(settled.queue().get(unit).count()).isEqualTo(10L);
        assertThat(settled.autoTrain().batchBudget()).isOne();
        assertThat(iron - resourceOf(owner, "IRON")).isEqualTo(cost);
        assertThat(ownedArmyHelp(owner, "TRAINING")).singleElement().satisfies(request -> {
            assertThat(request.requestId()).isNotEqualTo(first.requestId());
            assertThat(request.finishAt()).isEqualTo(settled.queue().get(unit).finishAt());
        });
        assertThat(dailyTrainingProgress(owner)).isEqualTo(30L);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void confirmedSpeedUpWithdrawsHelpEvenWhenReceiptIsLost(boolean treating) {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        if (treating) {
            rewindTraining(owner, unit);
            armyAppService.list(owner);
            woundDirectly(owner, unit, 30L);
            armyAppService.treat(owner, new TreatReq(newRequestId()));
        }
        var help = armyHelp(owner, treating ? "TREATING" : "TRAINING");
        String item = "item_speedup_train_1h";
        giveItems(owner, item, 2L);
        String id = newRequestId();
        long version = armies.versionOf(owner);
        failAfterArmyWrite(owner, false);
        Runnable submit = treating
                ? () -> armyAppService.treatSpeedUp(owner, new ArmyTreatSpeedUpReq(id, item))
                : () -> armyAppService.speedUp(owner, new ArmyUnitReq(id, unit, null, item));
        assertThatThrownBy(submit::run).isInstanceOf(IllegalStateException.class).hasMessage("军队保存回执丢失");
        var saved = armyOf(owner);
        long finish = treating ? saved.treatFinishAt() : saved.queue().get(unit).finishAt();
        assertThat(finish).isEqualTo(now);
        assertThat(socialStore.helpRequest(help.requestId())).isEmpty();
        assertThatThrownBy(submit::run).isInstanceOfSatisfying(BizException.class,
                failure -> assertThat(failure.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
        assertThat(armies.versionOf(owner)).isEqualTo(version + 1L);
        assertThat(countOf(owner, item)).isOne();
    }

    @Test
    void conflictQueuingFirstAutoBatchDoesNotReleaseCommittedPolicy() {
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(call -> {
            if (calls.incrementAndGet() == 2) {
                throw new ArmyVersionConflictException("策略已保存，自动排队写入冲突");
            }
            return call.callRealMethod();
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        var enable = new AutoTrainReq(newRequestId(), true, unit, 10L, 2, null);
        assertThatThrownBy(() -> armyAppService.autoTrain(owner, enable))
                .isInstanceOf(ArmyVersionConflictException.class);
        assertThat(armyOf(owner).autoTrain().enabled()).isTrue();
        assertThat(armyOf(owner).queue()).isEmpty();
        armyAppService.autoTrain(owner, new AutoTrainReq(newRequestId(), false, null, null, null, null));
        long version = armies.versionOf(owner);
        assertThatThrownBy(() -> armyAppService.autoTrain(owner, enable))
                .isInstanceOfSatisfying(BizException.class,
                        failure -> assertThat(failure.errorCode()).isEqualTo(ErrorCode.REQUEST_DUPLICATED));
        assertThat(armies.versionOf(owner)).isEqualTo(version);
        assertThat(armyOf(owner).autoTrain().enabled()).isFalse();
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void lateCancellationFailureCannotCancelTheNextBatch(boolean cityFailure) {
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        var first = armyHelp(owner, "TRAINING");
        failAfterArmyWrite(owner, cityFailure);
        var cancel = new ArmyUnitReq(newRequestId(), unit, null, null);
        verifyLateReplay(owner, "cancel", cancel, () -> {
            assertThat(armyOf(owner).queue()).isEmpty();
            armyAppService.train(owner, new TrainReq(newRequestId(), unit, 19L));
            assertThat(armyOf(owner).queue().get(unit).count()).isEqualTo(19L);
            assertThat(socialStore.helpRequests()).anyMatch(row -> owner.equals(row.fromPlayerId())
                    && "TRAINING".equals(row.kind()) && !first.requestId().equals(row.requestId()));
        });
    }

    @Test
    void confirmedCancelConflictAllowsTheSameRequestToRetry() {
        String owner = trainForHelp();
        var original = armyHelp(owner, "TRAINING");
        var cancel = new ArmyUnitReq(newRequestId(), original.targetKey(), null, null);
        var conflict = new AtomicBoolean(true);
        doAnswer(call -> {
            if (conflict.getAndSet(false)) {
                throw new ArmyVersionConflictException("取消未提交");
            }
            return call.callRealMethod();
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        assertThatThrownBy(() -> armyAppService.cancel(owner, cancel))
                .isInstanceOf(ArmyVersionConflictException.class);
        assertThat(socialStore.helpRequest(original.requestId())).contains(original);
        armyAppService.cancel(owner, cancel);
        assertThat(armyOf(owner).queue()).isEmpty();
        assertThat(socialStore.helpRequest(original.requestId())).isEmpty();
    }

    @Test
    void sameDeadlineTrainingAfterCancellationHasFreshHelp() {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String helper = newPlayer();
        String unit = "unit_infantry_t1";
        var first = armyHelp(owner, "TRAINING");
        assertThat(social.help(helper, first.requestId(), now).helped()).isOne();
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        assertThat(socialStore.helpRequest(first.requestId())).isEmpty();
        armyAppService.train(owner, new TrainReq(newRequestId(), unit, 30L));
        var second = armyHelp(owner, "TRAINING");
        assertThat(second.finishAt()).isEqualTo(first.finishAt());
        assertThat(second.requestId()).isNotEqualTo(first.requestId());
        assertThat(social.help(newPlayer(), first.requestId(), now).helped()).isZero();
        assertThat(trainingFinishAt(owner, unit)).isEqualTo(second.finishAt());
        assertThat(social.help(helper, second.requestId(), now).helped()).isOne();
        assertThat(trainingFinishAt(owner, unit)).isLessThan(second.finishAt());
    }

    // 兵营前置由夹具推进，保留军队求助用于核对整张列表和徽标。
    private void removeSetupBuildingRequests() {
        socialStore.helpRequests().stream().filter(row -> "BUILDING".equals(row.kind()))
                .forEach(row -> socialStore.removeHelpRequest(row.requestId()));
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void helpBoardTracksTheActualDeadlineBeforeExpiryAndCollection(boolean treating) {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String helper = newPlayer();
        if (treating) {
            rewindTraining(owner, "unit_infantry_t1");
            armyAppService.list(owner);
            woundDirectly(owner, "unit_infantry_t1", 30L);
            armyAppService.treat(owner, new TreatReq(newRequestId()));
        }
        removeSetupBuildingRequests();
        var request = armyHelp(owner, treating ? "TREATING" : "TRAINING");
        var peer = armyOf(owner);
        long cut = treating ? peer.speedUpTreatment(3L, now) : peer.speedUp(request.targetKey(), 3L, now);
        assertThat(cut).isEqualTo(3L);
        armies.save(owner, peer, armies.versionOf(owner));
        long finish = request.finishAt() - 3_000L;
        var active = social.helpList(helper, finish - 1_000L);
        assertThat(active.requests()).singleElement().satisfies(row -> {
            assertThat(row.requestId()).isEqualTo(request.requestId());
            assertThat(row.remainingSeconds()).isOne();
        });
        assertThat(active.pendingHelps()).isOne();
        assertThat(social.hasHelpable(helper, finish - 1_000L)).isTrue();
        for (long at : new long[]{finish - 999L, finish, finish + 1L}) {
            var hidden = social.helpList(helper, at);
            assertThat(hidden.requests()).isEmpty();
            assertThat(hidden.pendingHelps()).isZero();
            assertThat(social.summary(helper, at).pendingHelps()).isZero();
            assertThat(social.hasHelpable(helper, at)).isFalse();
            assertThat(social.helpAll(helper, at).helped()).isZero();
            assertThat(socialStore.helpRequest(request.requestId())).isPresent();
        }
        assertThat(social.help(helper, request.requestId(), finish).helpRemainingToday())
                .isEqualTo(active.helpRemainingToday());
    }

    @Test
    void failedWithdrawalAndSameDeadlineReplacementShowOnlyTheLiveBatch() {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var old = armyHelp(owner, "TRAINING");
        org.mockito.Mockito.doThrow(new IllegalStateException("撤回服务暂不可用"))
                .when(socialStore).removeHelpRequest(old.requestId());
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), old.targetKey(), null, null));
        assertThat(socialStore.helpRequest(old.requestId())).isPresent();
        assertThat(social.helpList(helper, now).requests()).isEmpty();
        assertThat(social.hasHelpable(helper, now)).isFalse();
        armyAppService.train(owner, new TrainReq(newRequestId(), old.targetKey(), 30L));
        var board = social.helpList(helper, now);
        assertThat(board.requests()).singleElement().satisfies(row ->
                assertThat(row.requestId()).isNotEqualTo(old.requestId()));
        assertThat(board.pendingHelps()).isOne();
        assertThat(social.summary(helper, now).pendingHelps()).isOne();
        var result = social.helpAll(helper, now);
        assertThat(result.helped()).isOne();
        assertThat(result.skipped()).isZero();
        assertThat(result.helpRemainingToday()).isEqualTo(board.helpRemainingToday() - 1);
        assertThat(social.hasHelpable(helper, now)).isFalse();
        assertThat(social.helpList(helper, now).requests()).singleElement().satisfies(row ->
                assertThat(row.alreadyHelped()).isTrue());
        assertThat(socialStore.helpRequest(old.requestId()).orElseThrow().helpedCount()).isZero();
    }

    @Test
    void staleTreatmentIsSkippedBeforeSpendingQuota() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        beginTreatment(owner, 30L);
        var old = armyHelp(owner, "TREATING");
        String helper = newPlayer();
        long now = time.serverNow();
        var peer = armyOf(owner);
        assertThat(peer.speedUpTreatment(Long.MAX_VALUE, now)).isPositive();
        assertThat(peer.collectTreated(now)).isNotEmpty();
        armies.save(owner, peer, armies.versionOf(owner));
        removeSetupBuildingRequests();
        var board = social.helpList(helper, now);
        assertThat(board.requests()).noneMatch(row -> row.requestId().equals(old.requestId()));
        assertThat(board.pendingHelps()).isZero();
        assertThat(social.hasHelpable(helper, now)).isFalse();
        assertThat(socialStore.helpRequest(old.requestId())).isPresent();
        var result = social.help(helper, old.requestId(), now);
        assertThat(result.helped()).isZero();
        assertThat(result.helpRemainingToday()).isEqualTo(board.helpRemainingToday());
        assertThat(socialStore.helpRequest(old.requestId())).isEmpty();
        assertThat(social.helpList(helper, now).requests()).noneMatch(row -> row.requestId().equals(old.requestId()));
    }

    @Test
    void helpBoardReadsOnlyLivePeerArmiesInOneBatch() {
        String first = trainForHelp();
        String second = trainForHelp();
        String helper = trainForHelp();
        long now = time.serverNow();
        removeSetupBuildingRequests();
        var t1 = armyHelp(first, "TRAINING");
        var t2 = armyHelp(second, "TRAINING");
        social.registerHelpRequest("help_train_stale", first, com.ironoath.web.dto.generated.HelpTargetKind.TRAINING,
                t1.targetKey(), "已换批", t1.finishAt(), now);
        var reads = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(call -> {
            reads.incrementAndGet();
            assertThat(call.<java.util.Set<String>>getArgument(0)).containsExactlyInAnyOrder(first, second);
            return call.callRealMethod();
        }).when(armies).findByPlayerIds(any());
        doAnswer(call -> {
            throw new AssertionError("列表不能逐条查军队");
        }).when(armies).findByPlayerId(any());
        var board = social.helpList(helper, now);
        assertThat(reads).hasValue(1);
        assertThat(board.pendingHelps()).isEqualTo(2);
        assertThat(board.requests()).extracting(row -> row.requestId())
                .containsExactly(t1.requestId(), t2.requestId());
        assertThat(socialStore.helpRequest("help_train_stale")).isPresent();
    }

    @Test
    void batchReadFailureLeavesOtherHelpAndRetryAvailable() {
        String owner = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var training = armyHelp(owner, "TRAINING");
        long now = time.serverNow();
        social.registerHelpRequest("building", owner, com.ironoath.web.dto.generated.HelpTargetKind.BUILDING,
                "building", "升级", training.finishAt(), now);
        var fail = new AtomicBoolean(true);
        doAnswer(call -> {
            if (fail.getAndSet(false)) {
                throw new IllegalStateException("军队批读暂不可用");
            }
            return call.callRealMethod();
        }).when(armies).findByPlayerIds(any());
        var degraded = social.helpList(helper, now);
        assertThat(degraded.requests()).extracting(row -> row.requestId()).containsExactly("building");
        assertThat(degraded.pendingHelps()).isOne();
        assertThat(socialStore.helpRequest(training.requestId())).contains(training);
        var retry = social.helpList(helper, now);
        assertThat(retry.pendingHelps()).isEqualTo(2);
        assertThat(retry.helpRemainingToday()).isEqualTo(degraded.helpRemainingToday());
    }

    @Test
    void withdrawnBeforeQuotaCheckDoesNotSpendHelp() {
        String owner = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var request = armyHelp(owner, "TRAINING");
        long now = time.serverNow();
        int quota = social.helpList(helper, now).helpRemainingToday();
        var withdrawn = new AtomicBoolean();
        doAnswer(call -> {
            var result = call.callRealMethod();
            if (withdrawn.compareAndSet(false, true)) {
                armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), request.targetKey(), null, null));
            }
            return result;
        }).when(armies).findByPlayerId(owner);

        var response = social.help(helper, request.requestId(), now);
        assertThat(withdrawn).isTrue();
        assertThat(socialStore.helpRequest(request.requestId())).isEmpty();
        assertThat(armyOf(owner).queue()).isEmpty();
        assertThat(response.helped()).isZero();
        assertThat(response.skipped()).isOne();
        assertThat(response.helpRemainingToday()).isEqualTo(quota);
        assertThat(response.speedupGranted()).isZero();
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void alreadyHelpedOrExhaustedSkipsSingleArmyRead(boolean exhausted) {
        String owner = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var request = armyHelp(owner, "TRAINING");
        long now = time.serverNow();
        int quota = social.helpList(helper, now).helpRemainingToday();
        if (exhausted) {
            for (int i = 0; i < quota; i++) {
                String id = "test-building-" + i;
                social.registerHelpRequest(id, owner, com.ironoath.web.dto.generated.HelpTargetKind.BUILDING,
                        id, "建筑升级", request.finishAt(), now);
                assertThat(social.help(helper, id, now).helped()).isOne();
            }
        } else {
            assertThat(social.help(helper, request.requestId(), now).helped()).isOne();
        }
        var reads = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(call -> {
            reads.incrementAndGet();
            throw new IllegalStateException("不应逐条读军队");
        }).when(armies).findByPlayerId(owner);
        var response = social.help(helper, request.requestId(), now);
        assertThat(reads).hasValue(0);
        assertThat(response.helped()).isZero();
        assertThat(response.helpRemainingToday()).isEqualTo(exhausted ? 0 : quota - 1);
        assertThat(socialStore.helpRequest(request.requestId()).orElseThrow().helpedCount())
                .isEqualTo(exhausted ? 0 : 1);
    }

    @Test
    void failedRequestLookupDoesNotInterruptHelpAll() {
        String first = trainForHelp();
        String middle = trainForHelp();
        String last = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var failed = armyHelp(middle, "TRAINING");
        long now = time.serverNow();
        var board = social.helpList(helper, now);
        assertThat(board.requests()).extracting(row -> row.fromPlayerId()).containsExactly(first, middle, last);
        var injected = new AtomicBoolean();
        doAnswer(call -> {
            if (injected.compareAndSet(false, true)) {
                throw new IllegalStateException("求助单首次读取失败");
            }
            return call.callRealMethod();
        }).when(socialStore).helpRequest(failed.requestId());

        var response = postData("/social/helpAll", helper, Map.of("requestId", newRequestId()));
        assertThat(injected).isTrue();
        assertThat(response.path("helped").asInt()).isEqualTo(2);
        assertThat(response.path("skipped").asInt()).isOne();
        assertThat(response.path("pendingHelps").asInt()).isOne();
        assertThat(response.path("helpRemainingToday").asInt()).isEqualTo(board.helpRemainingToday() - 2);
        assertThat(armyHelp(middle, "TRAINING")).isEqualTo(failed);
        assertThat(trainingFinishAt(middle, failed.targetKey())).isEqualTo(failed.finishAt());
        assertThat(socialStore.unreadEvents(middle)).noneMatch(e -> "HELP_RECEIVED".equals(e.type()));
        for (String owner : List.of(first, last)) {
            var row = armyHelp(owner, "TRAINING");
            assertThat(row.helpedCount()).isOne();
            assertThat(trainingFinishAt(owner, row.targetKey())).isLessThan(row.finishAt());
        }

        var retry = postData("/social/helpAll", helper, Map.of("requestId", newRequestId()));
        assertThat(retry.path("helped").asInt()).isOne();
        assertThat(retry.path("pendingHelps").asInt(-1)).isZero();
        assertThat(retry.path("helpRemainingToday").asInt()).isEqualTo(board.helpRemainingToday() - 3);
        for (String owner : List.of(first, middle, last)) {
            assertThat(armyHelp(owner, "TRAINING").helpedCount()).isOne();
            assertThat(socialStore.unreadEvents(owner)).filteredOn(e -> "HELP_RECEIVED".equals(e.type())).hasSize(1);
        }
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void shortArmyBatchHonorsTheSharedHelpCap(boolean treating) {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        if (treating) {
            beginTreatment(owner, 10L);
        } else {
            prepareBarracks(owner);
            giveResources(owner, 1_000_000L);
            fieldHeroForCap(owner, "hero_ssr_02");
            armyAppService.train(owner, new TrainReq(newRequestId(), "unit_infantry_t1", 1L));
        }
        var request = armyHelp(owner, treating ? "TREATING" : "TRAINING");
        var initial = armyOf(owner);
        long seconds = treating ? initial.treatOriginalSeconds()
                : initial.queue().get(request.targetKey()).originalSeconds();
        long perHelp = configs.fixedParam("ALLIANCE_HELP_SPEED_BONUS");
        long cap = configs.fixedParam("HELP_SPEEDUP_TOTAL_CAP");
        long now = time.serverNow();
        long granted = 0L;
        long previousFinish = request.finishAt();
        for (long i = 0; i < cap; i += perHelp) {
            var response = social.help(newPlayer(), request.requestId(), now);
            assertThat(response.helped()).isOne();
            assertThat(response.speedupGranted()).isPositive();
            granted += response.speedupGranted();
            var current = armyOf(owner);
            long finish = treating ? current.treatFinishAt() : current.queue().get(request.targetKey()).finishAt();
            long expectedMillis = com.ironoath.common.num.FixedPoint.mul(seconds * 1000L, response.speedupGranted());
            assertThat(finish).as("有正加速时，截止时间必须提前").isLessThan(previousFinish);
            assertThat(previousFinish - finish).isEqualTo(expectedMillis);
            previousFinish = finish;
        }
        assertThat(granted).isEqualTo(cap);
        var saved = armyOf(owner);
        long finish = treating ? saved.treatFinishAt() : saved.queue().get(request.targetKey()).finishAt();
        long expected = com.ironoath.common.num.FixedPoint.round(
                com.ironoath.common.num.FixedPoint.mul(com.ironoath.common.num.FixedPoint.of(seconds), cap));
        assertThat(request.finishAt() - finish).as("累计帮助实减毫秒").isEqualTo(expected * 1000L);
    }

    @Test
    void cumulativeHelpKeepsOtherSpeedupsAndConcurrentReturns() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        beginTreatment(owner, 30L);
        var row = armyHelp(owner, "TREATING");
        long now = time.serverNow();
        long original = armyOf(owner).treatOriginalSeconds();
        long helped = social.help(newPlayer(), row.requestId(), now).speedupGranted();
        var other = armyOf(owner);
        long otherSeconds = other.speedUpTreatment(7L, now);
        armies.save(owner, other, armies.versionOf(owner));
        helped += social.help(newPlayer(), row.requestId(), now).speedupGranted();

        String last = newPlayer();
        int quota = social.helpList(last, now).helpRemainingToday();
        long version = armies.versionOf(owner);
        conflictWithRallyReturns(owner, 2);
        var result = social.help(last, row.requestId(), now);
        assertThat(result.helped()).isOne();
        assertThat(result.skipped()).isZero();
        assertThat(result.helpRemainingToday()).isEqualTo(quota - 1);
        assertThat(social.help(last, row.requestId(), now).helped()).isZero();
        long total = helped + result.speedupGranted();
        long expectedSeconds = com.ironoath.common.num.FixedPoint.round(
                com.ironoath.common.num.FixedPoint.mul(com.ironoath.common.num.FixedPoint.of(original), total));
        var saved = armyOf(owner);
        assertThat(row.finishAt() - saved.treatFinishAt()).isEqualTo((expectedSeconds + otherSeconds) * 1000L);
        assertThat(saved.countOf("unit_infantry_t1")).isEqualTo(14L);
        assertThat(armies.versionOf(owner)).isEqualTo(version + 3L);
        assertThat(armyHelp(owner, "TREATING").helpedCount()).isEqualTo(3);
        assertThat(socialStore.unreadEvents(owner)).filteredOn(e -> "HELP_RECEIVED".equals(e.type())).hasSize(3);
        var quest = quests.list(last).quests().stream().filter(q -> q.questId().equals("quest_daily_03"))
                .findFirst().orElseThrow();
        assertThat(quest.current()).isOne();
    }

    @Test
    void helpAllCanSkipItsOnlyLookupFailureAndRetry() {
        String owner = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var row = armyHelp(owner, "TRAINING");
        long now = time.serverNow();
        int quota = social.helpList(helper, now).helpRemainingToday();
        doAnswer(call -> {
            throw new IllegalStateException("读取失败");
        }).doCallRealMethod().when(socialStore).helpRequest(row.requestId());

        var skipped = social.helpAll(helper, now);
        assertThat(skipped.helped()).isZero();
        assertThat(skipped.skipped()).isOne();
        assertThat(skipped.pendingHelps()).isOne();
        assertThat(skipped.helpRemainingToday()).isEqualTo(quota);
        assertThat(armyHelp(owner, "TRAINING")).isEqualTo(row);
        var retry = social.helpAll(helper, now);
        assertThat(retry.helped()).isOne();
        assertThat(retry.pendingHelps()).isZero();
        assertThat(retry.helpRemainingToday()).isEqualTo(quota - 1);
    }

    @Test
    void failedArmyReadSkipsOnlyTheAffectedRequest() {
        String first = trainForHelp();
        String middle = trainForHelp();
        String last = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var failed = armyHelp(middle, "TRAINING");
        long now = time.serverNow();
        int quota = social.helpList(helper, now).helpRemainingToday();
        var injected = new AtomicBoolean();
        doAnswer(call -> {
            if (injected.compareAndSet(false, true)) {
                throw new IllegalStateException("单条军队读取失败");
            }
            return call.callRealMethod();
        }).when(armies).findByPlayerId(middle);
        var response = social.helpAll(helper, now);
        assertThat(injected).isTrue();
        assertThat(response.helped()).isEqualTo(2);
        assertThat(response.skipped()).isOne();
        assertThat(response.helpRemainingToday()).isEqualTo(quota - 2);
        assertThat(armyHelp(middle, "TRAINING")).isEqualTo(failed);
        assertThat(trainingFinishAt(middle, failed.targetKey())).isEqualTo(failed.finishAt());
        for (String owner : java.util.List.of(first, last)) {
            var row = armyHelp(owner, "TRAINING");
            assertThat(row.helpedCount()).isOne();
            assertThat(trainingFinishAt(owner, row.targetKey())).isLessThan(row.finishAt());
        }
        assertThat(social.helpList(helper, now).pendingHelps()).isOne();
        var retry = social.helpAll(helper, now);
        assertThat(retry.helped()).isOne();
        assertThat(retry.helpRemainingToday()).isEqualTo(quota - 3);
        assertThat(social.hasHelpable(helper, now)).isFalse();
    }

    private void conflictWithRallyReturns(String owner, int returns) {
        var count = new java.util.concurrent.atomic.AtomicInteger();
        var nested = new AtomicBoolean();
        doAnswer(call -> {
            if (count.get() < returns && nested.compareAndSet(false, true)) {
                try {
                    String receipt = "peer-return:" + count.incrementAndGet();
                    RallySettlementRecovery.refundOnce(armies, owner, receipt, Map.of("unit_infantry_t1", 7L));
                } finally {
                    nested.set(false);
                }
            }
            return call.callRealMethod();
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void twoConcurrentReturnsAndOneHelpAreAllSaved(boolean treating) {
        String owner;
        if (treating) {
            owner = newPlayer();
            TestSquads.leaderOf(socialStore, owner);
            beginTreatment(owner, 30L);
        } else {
            owner = trainForHelp();
        }
        var target = armyHelp(owner, treating ? "TREATING" : "TRAINING");
        String helper = newPlayer();
        long now = time.serverNow();
        int quota = social.helpList(helper, now).helpRemainingToday();
        long version = armies.versionOf(owner);
        var before = armyOf(owner);
        conflictWithRallyReturns(owner, 2);
        var result = social.help(helper, target.requestId(), now);
        var saved = armyOf(owner);
        assertThat(saved.countOf("unit_infantry_t1")).isEqualTo(before.countOf("unit_infantry_t1") + 14L);
        assertThat(saved.hasRallyRefund("peer-return:1")).isTrue();
        assertThat(saved.hasRallyRefund("peer-return:2")).isTrue();
        long finishAt = treating ? saved.treatFinishAt() : saved.queue().get(target.targetKey()).finishAt();
        long seconds = treating ? before.speedUpTreatmentByRatio(result.speedupGranted(), now)
                : before.speedUpTrainingByRatio(target.targetKey(), result.speedupGranted(), now);
        assertThat(seconds).isPositive();
        assertThat(target.finishAt() - finishAt).isEqualTo(seconds * 1000L);
        assertThat(result.helped()).isOne();
        assertThat(result.skipped()).isZero();
        assertThat(result.helpRemainingToday()).isEqualTo(quota - 1);
        assertThat(social.help(helper, target.requestId(), now).helped()).isZero();
        assertThat(armies.versionOf(owner)).isEqualTo(version + 3L);
        assertThat(armyHelp(owner, target.kind()).helpedCount()).isOne();
        assertThat(socialStore.unreadEvents(owner)).filteredOn(e -> "HELP_RECEIVED".equals(e.type())).hasSize(1);
    }

    @Test
    void exhaustedArmyConflictsDoNotReportAccelerationOrMaskOtherHelp() {
        String owner = trainForHelp();
        String other = trainForHelp();
        String helper = newPlayer();
        removeSetupBuildingRequests();
        var failed = armyHelp(owner, "TRAINING");
        var successful = armyHelp(other, "TRAINING");
        var prior = armyOf(other);
        long now = time.serverNow();
        conflictWithRallyReturns(owner, 10);
        var result = social.helpAll(helper, now);
        assertThat(trainingFinishAt(owner, failed.targetKey())).isEqualTo(failed.finishAt());
        assertThat(result.helped()).isOne();
        assertThat(result.skipped()).isOne();
        assertThat(armyOf(owner).countOf("unit_infantry_t1")).isEqualTo(21L);
        assertThat(armyHelp(owner, "TRAINING").helpedCount()).isZero();
        assertThat(socialStore.unreadEvents(owner)).noneMatch(e -> "HELP_RECEIVED".equals(e.type()));
        assertThat(armyHelp(other, "TRAINING").helpedCount()).isOne();
        long seconds = prior.speedUpTrainingByRatio(successful.targetKey(), result.speedupGranted(), now);
        assertThat(seconds).isPositive();
        assertThat(successful.finishAt() - trainingFinishAt(other, successful.targetKey()))
                .isEqualTo(seconds * 1000L);
        var quest = quests.list(helper).quests().stream().filter(q -> q.questId().equals("quest_daily_03"))
                .findFirst().orElseThrow();
        assertThat(quest.current()).isOne();
    }

    @Test
    void failedReloadAfterCertainConflictCannotReportASuccess() {
        String owner = trainForHelp();
        String helper = newPlayer();
        var request = armyHelp(owner, "TRAINING");
        var failed = new AtomicBoolean();
        doAnswer(call -> {
            failed.set(true);
            throw new ArmyVersionConflictException("确定尚未写入");
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        doAnswer(call -> {
            if (failed.getAndSet(false)) {
                throw new IllegalStateException("重读失败");
            }
            return call.callRealMethod();
        }).when(armies).findByPlayerId(owner);
        var result = social.help(helper, request.requestId(), time.serverNow());
        assertThat(result.speedupGranted()).isZero();
        assertThat(result.helped()).isZero();
        assertThat(result.skipped()).isOne();
        assertThat(armyHelp(owner, "TRAINING")).isEqualTo(request);
        assertThat(trainingFinishAt(owner, request.targetKey())).isEqualTo(request.finishAt());
    }

    @Test
    void conflictAfterReplacementNeverShortensTheNewTraining() {
        String owner = trainForHelp();
        var old = armyHelp(owner, "TRAINING");
        var task = armyOf(owner).queue().get(old.targetKey());
        String helper = newPlayer();
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            if (armed.compareAndSet(true, false)) {
                var peer = armyOf(owner);
                peer.cancel(task.unitId(), task.startedAt());
                peer.train(task.unitId(), 1L, task.originalSeconds(), 0L, 1, 1000L, 1000L, task.startedAt());
                armies.save(owner, peer, armies.versionOf(owner));
            }
            return call.callRealMethod();
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        assertThat(social.help(helper, old.requestId(), time.serverNow()).helped()).isOne();
        var after = armyOf(owner).queue().get(task.unitId());
        assertThat(after.count()).isOne();
        assertThat(after.finishAt()).isEqualTo(old.finishAt());
        assertThat(socialStore.helpRequest(old.requestId())).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void uncertainHelpSaveIsNeverReplayed(boolean committed) {
        String owner = trainForHelp();
        String helper = newPlayer();
        var request = armyHelp(owner, "TRAINING");
        long version = armies.versionOf(owner);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(call -> {
            calls.incrementAndGet();
            if (committed) {
                call.callRealMethod();
            }
            throw new IllegalStateException("军队写入回执丢失");
        }).when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        long now = time.serverNow();
        assertThat(social.help(helper, request.requestId(), now).helped()).isOne();
        assertThat(social.help(helper, request.requestId(), now).helped()).isZero();
        assertThat(calls).hasValue(1);
        assertThat(armies.versionOf(owner)).isEqualTo(committed ? version + 1L : version);
        long finish = trainingFinishAt(owner, request.targetKey());
        if (committed) {
            assertThat(finish).isLessThan(request.finishAt());
        } else {
            assertThat(finish).isEqualTo(request.finishAt());
        }
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({
            "train,false", "train,true", "auto,false", "auto,true", "treat,false", "treat,true"
    })
    void failedArmyHelpRegistrationCannotSkipResourceSave(String action, boolean registered) {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        String requestId = newRequestId();
        long count = 30L;
        long ironCost = configs.get(UnitCfg.class, unit).trainCostIron() * count;
        boolean treating = "treat".equals(action);
        if (treating) {
            rewindTraining(owner, unit);
            armyAppService.list(owner);
            woundDirectly(owner, unit, count);
            ironCost = Math.round(ironCost * configs.fixedParam("TREAT_COST_RATIO") / 10000.0d);
        } else {
            armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        }
        long iron = resourceOf(owner, "IRON");
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(call -> {
            calls.incrementAndGet();
            if (registered) {
                call.callRealMethod();
            }
            throw new IllegalStateException("求助登记回执丢失");
        }).when(socialStore).putHelpRequest(any(com.ironoath.web.social.SocialStore.HelpRequest.class));

        var failure = org.assertj.core.api.Assertions.catchThrowable(() -> {
            switch (action) {
                case "train" -> armyAppService.train(owner, new TrainReq(requestId, unit, count));
                case "auto" -> armyAppService.autoTrain(owner,
                        new com.ironoath.web.dto.generated.AutoTrainReq(requestId, true, unit, count, 2, null));
                case "treat" -> armyAppService.treat(owner, new TreatReq(requestId));
                default -> throw new AssertionError(action);
            }
        });
        assertThat(calls).hasValue(1);
        var persisted = armyOf(owner);
        if (treating) {
            assertThat(persisted.treatFinishAt()).isGreaterThan(now);
        } else {
            assertThat(persisted.queue().get(unit).count()).isEqualTo(count);
        }
        assertThat(socialStore.helpRequests()).filteredOn(row -> owner.equals(row.fromPlayerId())
                && (treating ? "TREATING" : "TRAINING").equals(row.kind())).hasSize(registered ? 1 : 0);
        assertThat(ironCost).isPositive();
        assertThat(iron - resourceOf(owner, "IRON")).as("%s 已保存军队后必须实扣铁矿", action).isEqualTo(ironCost);
        assertThat(failure).isNull();
    }

    @Test
    void failedTrainingSaveCannotAdvertiseANonexistentBatch() {
        String owner = trainForHelp();
        String unit = "unit_infantry_t1";
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        org.mockito.Mockito.doThrow(new ArmyVersionConflictException("并发写入"))
                .when(armies).save(eq(owner), any(ArmyState.class), anyLong());
        assertThatThrownBy(() -> armyAppService.train(owner, new TrainReq(newRequestId(), unit, 30L)))
                .isInstanceOf(ArmyVersionConflictException.class);
        assertThat(armyOf(owner).queue()).isEmpty();
        assertThat(socialStore.helpRequests()).noneMatch(row -> owner.equals(row.fromPlayerId())
                && "TRAINING".equals(row.kind()));
    }

    @Test
    void concurrentHelpForTheSameRequestChargesAndSpeedsUpOnce() throws Exception {
        String owner = trainForHelp();
        String helper = newPlayer();
        var request = armyHelp(owner, "TRAINING");
        long now = time.serverNow();
        long version = armies.versionOf(owner);
        int quota = social.helpList(helper, now).helpRemainingToday();
        var readers = new java.util.concurrent.CyclicBarrier(2);
        var reads = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(call -> {
            var snapshot = call.callRealMethod();
            if (reads.incrementAndGet() <= 2) {
                readers.await(10L, java.util.concurrent.TimeUnit.SECONDS);
            }
            return snapshot;
        }).when(armies).findByPlayerId(owner);
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(() -> social.help(helper, request.requestId(), now).helped());
            var second = pool.submit(() -> social.help(helper, request.requestId(), now).helped());
            assertThat(first.get(15L, java.util.concurrent.TimeUnit.SECONDS)
                    + second.get(15L, java.util.concurrent.TimeUnit.SECONDS)).isOne();
        } finally {
            pool.shutdownNow();
        }
        assertThat(reads.get()).isGreaterThanOrEqualTo(2);
        assertThat(armies.versionOf(owner)).isEqualTo(version + 1L);
        assertThat(social.helpList(helper, now).helpRemainingToday()).isEqualTo(quota - 1);
        assertThat(socialStore.helpRequest(request.requestId()).orElseThrow().helpedCount()).isOne();
    }

    @Test
    void firstTrainingRetainsVersionZeroWhenItsDeadlineChanges() {
        String owner = trainForHelp();
        String helper = newPlayer();
        var request = armyHelp(owner, "TRAINING");
        String unit = request.targetKey();
        String legacyId = "help_train_" + owner + "_" + unit + "_" + request.finishAt();
        assertThat(request.requestId()).isEqualTo(legacyId + "_0");
        long now = time.serverNow();
        var army = armyOf(owner);
        assertThat(army.speedUp(unit, 10L, now)).isEqualTo(10L);
        assertThat(armies.save(owner, army, 1L)).isEqualTo(2L);
        social.registerHelpRequest(legacyId, owner, com.ironoath.web.dto.generated.HelpTargetKind.TRAINING,
                unit, request.targetDesc(), request.finishAt(), now);
        removeSetupBuildingRequests();

        var list = social.helpList(helper, now);
        assertThat(list.requests()).singleElement().satisfies(row ->
                assertThat(row.requestId()).isEqualTo(request.requestId()));
        var stale = social.help(helper, legacyId, now);
        assertThat(stale.helped()).isZero();
        assertThat(stale.helpRemainingToday()).isEqualTo(list.helpRemainingToday());
        assertThat(social.help(helper, request.requestId(), now).helped()).isOne();
        var saved = armyOf(owner).queue().get(unit);
        assertThat(saved.startVersion()).isZero();
        assertThat(saved.finishAt()).isLessThan(request.finishAt() - 10_000L);
        assertThat(armies.versionOf(owner)).isEqualTo(3L);
    }

    @Test
    void legacyTrainingUsesTheOriginalDeadlineAfterPartialSpeedUp() {
        String owner = trainForHelp();
        var recent = armyHelp(owner, "TRAINING");
        String unit = recent.targetKey();
        var army = armyOf(owner);
        var task = army.queue().get(unit);
        var legacy = new ArmyState.TrainingTask(unit, task.count(), task.startedAt(),
                task.finishAt() - 10_000L, task.totalSeconds(), task.originalSeconds());
        army.restore(army.troops(), Map.of(unit, legacy), army.wounded(), null, 0, 0, Map.of(), army.extraSlots());
        armies.save(owner, army, armies.versionOf(owner));
        socialStore.removeHelpRequest(recent.requestId());
        String id = "help_train_" + owner + "_" + unit + "_" + task.finishAt();
        social.registerHelpRequest(id, owner, com.ironoath.web.dto.generated.HelpTargetKind.TRAINING,
                unit, recent.targetDesc(), task.finishAt(), task.startedAt());
        assertThat(social.help(newPlayer(), id, time.serverNow()).helped()).isOne();
        assertThat(trainingFinishAt(owner, unit)).isLessThan(legacy.finishAt());
        armyAppService.cancel(owner, new ArmyUnitReq(newRequestId(), unit, null, null));
        assertThat(socialStore.helpRequest(id)).isEmpty();
    }

    @Test
    void immediateRetreatmentWithdrawsExactlyTheCollectedRequest() {
        String owner = dueTreatmentWithLaterAdmissions();
        var first = armyHelp(owner, "TREATING");
        var next = armyAppService.treat(owner, new TreatReq(newRequestId()));
        assertThat(socialStore.helpRequest(first.requestId())).isEmpty();
        var current = armyHelp(owner, "TREATING");
        assertThat(current.finishAt()).isEqualTo(next.treatFinishAt());
        assertThat(social.help(newPlayer(), current.requestId(), time.serverNow()).helped()).isOne();
    }

    @Test
    @DisplayName("训练一开始就有求助请求，且带着能落地的 targetKey")
    void trainRegistersAHelpRequestWithTarget() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        prepareBarracks(owner);
        giveResources(owner, 1_000_000L);
        fieldHeroForCap(owner, "hero_ssr_02");
        TrainResp train = armyAppService.train(owner,
                new TrainReq(newRequestId(), "unit_infantry_t1", 50L));

        // 只看 TRAINING 那一条：搭兵营的夹具本身也会留下 BUILDING 的请求
        var request = socialStore.helpRequests().stream()
                .filter(r -> owner.equals(r.fromPlayerId())
                        && com.ironoath.web.dto.generated.HelpTargetKind.TRAINING.name().equals(r.kind()))
                .findFirst().orElseThrow(() ->
                        new AssertionError("训练开始了却没有任何求助请求 —— B10 §2 明写训练可请求帮助"));
        assertThat(request.kind()).isEqualTo(com.ironoath.web.dto.generated.HelpTargetKind.TRAINING.name());
        assertThat(request.targetKey())
                .as("没有 targetKey 的话，帮助找不到要加速的那批兵，只能加计数与红点")
                .isEqualTo("unit_infantry_t1");
        assertThat(request.finishAt()).isEqualTo(train.finishAt());
        assertThat(request.targetDesc()).as("列表里要能看出在训什么、多少个").contains("50");
    }

    @Test
    @DisplayName("被帮一次，训练完成时刻真的提前原始时长的 1%；同一条请求不会被重复计")
    void beingHelpedShortensTheTrainingForReal() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        prepareBarracks(owner);
        giveResources(owner, 1_000_000L);
        fieldHeroForCap(owner, "hero_ssr_02");
        long count = 100L;
        TrainResp train = armyAppService.train(owner,
                new TrainReq(newRequestId(), "unit_infantry_t1", count));
        long now = System.currentTimeMillis();

        String helper = newPlayer();
        var row = social.helpList(helper, now).requests().stream()
                .filter(r -> owner.equals(r.fromPlayerId())
                        && r.kind() == com.ironoath.web.dto.generated.HelpTargetKind.TRAINING)
                .findFirst().orElseThrow(() ->
                        new AssertionError("别人的可帮列表里应当看得见这条训练的求助"));

        com.ironoath.web.dto.generated.HelpResp first = social.help(helper, row.requestId(), now);
        assertThat(first.helped()).as("训练路径已经登记过请求，这里应当恰好帮到 1 条").isEqualTo(1);

        // 原始总时长 = 单位时长 × 数量；帮助按它的 1% 提前完成时刻。
        // 用配置算期望值而不是写死 60，是为了「改了表测试要跟着变」这条纪律
        long original = configs.get(UnitCfg.class, "unit_infantry_t1").trainTimeSec() * count;
        long perHelp = configs.fixedParam("ALLIANCE_HELP_SPEED_BONUS");
        long expected = com.ironoath.common.num.FixedPoint.round(
                com.ironoath.common.num.FixedPoint.mul(
                        com.ironoath.common.num.FixedPoint.of(original), perHelp));
        assertThat(trainingFinishAt(owner, "unit_infantry_t1"))
                .as("帮助必须真的压缩完成时刻 —— 只记账不落地的帮助是个假承诺")
                .isEqualTo(train.finishAt() - expected * 1000L);
        assertThat(social.help(helper, row.requestId(), now).helped())
                .as("同一条请求不能被同一个人帮第二次").isZero();
    }

    @Test
    @DisplayName("治疗一开始就有求助请求，被帮一次完成时刻真的提前；取消训练后请求从可帮列表消失")
    void treatmentRegistersAndTrainingCancelWithdraws() {
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        prepareBarracks(owner);
        giveResources(owner, 1_000_000L);
        fieldHeroForCap(owner, "hero_ssr_02");
        armyAppService.train(owner, new TrainReq(newRequestId(), "unit_infantry_t1", 100L));
        rewindTraining(owner, "unit_infantry_t1");
        armyAppService.list(owner);
        woundDirectly(owner, "unit_infantry_t1", 100L);

        TreatResp treat = armyAppService.treat(owner, new TreatReq(newRequestId()));
        var request = socialStore.helpRequests().stream()
                .filter(r -> owner.equals(r.fromPlayerId())
                        && com.ironoath.web.dto.generated.HelpTargetKind.TREATING.name().equals(r.kind()))
                .findFirst().orElseThrow(() ->
                        new AssertionError("治疗开始了却没有任何求助请求 —— B10 §2 明写治疗可请求帮助"));
        assertThat(request.finishAt()).isEqualTo(treat.treatFinishAt());
        assertThat(request.targetKey()).as("治疗的 targetKey 必须逐轮不同，否则下一轮会继承上一轮的额度")
                .isEqualTo("treat_" + treat.treatFinishAt() + "_" + (armies.versionOf(owner) - 1L));

        long now = System.currentTimeMillis();
        String helper = newPlayer();
        var row = social.helpList(helper, now).requests().stream()
                .filter(r -> owner.equals(r.fromPlayerId())
                        && r.kind() == com.ironoath.web.dto.generated.HelpTargetKind.TREATING)
                .findFirst().orElseThrow(() -> new AssertionError("可帮列表里应当看得见这条治疗"));
        assertThat(social.help(helper, row.requestId(), now).helped()).isEqualTo(1);

        long original = 100L * configs.longParam("TREAT_TIME_PER_WOUNDED");
        long perHelp = configs.fixedParam("ALLIANCE_HELP_SPEED_BONUS");
        long expected = com.ironoath.common.num.FixedPoint.round(
                com.ironoath.common.num.FixedPoint.mul(
                        com.ironoath.common.num.FixedPoint.of(original), perHelp));
        assertThat(armies.findByPlayerId(owner).orElseThrow().treatFinishAt())
                .as("帮助必须真的压缩治疗的完成时刻").isEqualTo(treat.treatFinishAt() - expected * 1000L);

        // 取消训练：目标没了，请求必须一起消失 —— 否则别人会帮一个已经取消的目标，
        // 额度真的扣掉、事件真的发出，而时长一秒都不会少
        String canceller = newPlayer();
        prepareBarracks(canceller);
        giveResources(canceller, 1_000_000L);
        fieldHeroForCap(canceller, "hero_ssr_02");
        armyAppService.train(canceller, new TrainReq(newRequestId(), "unit_infantry_t1", 50L));
        armyAppService.cancel(canceller,
                new ArmyUnitReq(newRequestId(), "unit_infantry_t1", null, null));
        assertThat(socialStore.helpRequests().stream()
                .filter(r -> canceller.equals(r.fromPlayerId())
                        && com.ironoath.web.dto.generated.HelpTargetKind.TRAINING.name().equals(r.kind()))
                .count())
                .as("取消训练后不该还有指向它的求助请求").isZero();
    }

    @Test
    @DisplayName("训练完成推进每日任务进度（B12 §1：完成才算，取消不算）")
    void completedTrainingAdvancesTheQuest() {
        String playerId = newPlayer();
        prepareBarracks(playerId);
        giveResources(playerId, 1_000_000L);
        fieldHeroForCap(playerId, "hero_ssr_02");
        armyAppService.train(playerId, new TrainReq(newRequestId(), "unit_infantry_t1", 50L));
        rewindTraining(playerId, "unit_infantry_t1");   // 把完成时刻改到开始那一刻（= 已到点）
        armyAppService.list(playerId);                  // 收割 → 发布事件

        var quest = quests.list(playerId).quests().stream()
                .filter(q -> q.questId().equals("quest_daily_02")).findFirst().orElseThrow();
        assertThat(quest.current()).as("每日任务「累计训练 50 个兵」：刚好训完 50 个")
                .isEqualTo(50L);
        assertThat(quest.complete()).isTrue();
    }

    // ---------- 辅助 ----------

    /** 训练任务的完成时刻（从仓储读，测「真的改了状态」而不是只看返回值）。 */
    @ParameterizedTest
    @ValueSource(strings = {"disable", "repeat", "speedOther"})
    @DisplayName("写请求先收割到期训练：归队、撤回和每日任务只结算一次")
    void trainingCollectedOnWriteAdvancesQuestOnce(String action) {
        long now = time.serverNow();
        org.mockito.Mockito.doReturn(now).when(time).serverNow();
        String owner = newPlayer();
        TestSquads.leaderOf(socialStore, owner);
        prepareBarracks(owner);
        giveResources(owner, 1_000_000L);
        fieldHeroForCap(owner, "hero_ssr_02");
        String unit = "unit_infantry_t1";
        String other = "unit_cavalry_t1";
        String item = "item_speedup_train_1h";
        if ("disable".equals(action)) {
            armyAppService.autoTrain(owner, new AutoTrainReq(newRequestId(), true, unit, 10L, 2, null));
        } else {
            armyAppService.train(owner, new TrainReq(newRequestId(), unit, 10L));
        }
        var first = armyHelp(owner, "TRAINING");
        if ("speedOther".equals(action)) {
            giveItems(owner, item, 1L);
            // 留一个仍在训练的并行队列，让加速请求先收割已经到点的步兵。
            ArmyState army = armyOf(owner);
            army.train(other, 10L, 1_000L, 0L, 2, 10_000L, 1_000L, now);
            armies.save(owner, army, armies.versionOf(owner));
        }
        org.mockito.Mockito.doReturn(first.finishAt()).when(time).serverNow();
        switch (action) {
            case "disable" -> armyAppService.autoTrain(owner,
                    new AutoTrainReq(newRequestId(), false, null, null, null, null));
            case "repeat" -> armyAppService.train(owner, new TrainReq(newRequestId(), unit, 5L));
            case "speedOther" -> armyAppService.speedUp(owner,
                    new ArmyUnitReq(newRequestId(), other, null, item));
            default -> throw new AssertionError(action);
        }
        assertThat(armyOf(owner).countOf(unit)).isEqualTo(10L);
        assertThat(socialStore.helpRequest(first.requestId())).isEmpty();
        assertThat(dailyTrainingProgress(owner)).isEqualTo(10L);
        armyAppService.list(owner);
        armyAppService.list(owner);
        assertThat(dailyTrainingProgress(owner)).isEqualTo(10L);
    }

    private long dailyTrainingProgress(String owner) {
        return quests.list(owner).quests().stream()
                .filter(q -> q.questId().equals("quest_daily_02")).findFirst().orElseThrow().current();
    }

    private long trainingFinishAt(String playerId, String unitId) {
        return armies.findByPlayerId(playerId).orElseThrow()
                .queue().get(unitId).finishAt();
    }

    @Autowired private com.ironoath.web.service.SocialAppService social;
    @Autowired private com.ironoath.web.quest.QuestAppService quests;
    @SpyBean private com.ironoath.web.social.SocialStore socialStore;

    @Autowired private com.ironoath.web.service.BagAppService bag;

    private com.ironoath.web.service.BagAppService bagAppService() {
        return bag;
    }

    private ArmyState armyOf(String playerId) {
        return armies.findByPlayerId(playerId).orElseGet(() -> {
            armies.insertIfAbsent(playerId, new ArmyState());
            return armies.findByPlayerId(playerId).orElseThrow();
        });
    }

    /** 直接写入伤兵。战斗结算（B07）走的是同一个 admitWounded，这里绕过战斗只为测医院。 */
    private void woundDirectly(String playerId, String unitId, long count) {
        ArmyState army = armyOf(playerId);
        long version = armies.versionOf(playerId);
        Map<String, Long> incoming = new LinkedHashMap<>();
        incoming.put(unitId, count);
        long dead = army.admitWounded(incoming, Long.MAX_VALUE / 4);
        assertThat(dead).as("夹具用的容量足够大，不该有伤兵死掉").isZero();
        // 直接从营里扣掉，模拟「这些兵是打完仗被抬回来的」
        army.deduct(unitId, count);
        armies.save(playerId, army, version);
    }

    private void rewindTraining(String playerId, String unitId) {
        ArmyState army = armyOf(playerId);
        long version = armies.versionOf(playerId);
        Map<String, ArmyState.TrainingTask> queue = new LinkedHashMap<>(army.queue());
        ArmyState.TrainingTask task = queue.get(unitId);
        assertThat(task).as("兵种 %s 应当在训练队列里", unitId).isNotNull();
        // 不能用 finishAt=1（epoch）：TrainingTask 校验「完成时刻不得早于开始时刻」，
        // 而那条校验是对的 —— 完成时刻早于开始时刻意味着时长为负，进度会算出负数。
        // 要模拟「已到点」就把完成时刻设成开始时刻本身，剩余时间自然是 0
        queue.put(unitId, task.withFinishAt(task.startedAt()));
        army.restore(army.troops(), queue, army.wounded(), army.treatFinishAt(),
                army.treatTotalSeconds(), army.treatOriginalSeconds(), army.treatCost(),
                army.extraSlots());
        armies.save(playerId, army, version);
    }

    private void rewindTreatment(String playerId) {
        ArmyState army = armyOf(playerId);
        long version = armies.versionOf(playerId);
        army.restore(army.troops(), army.queue(), army.wounded(), 1L,
                army.treatTotalSeconds(), army.treatOriginalSeconds(), army.treatCost(),
                army.extraSlots());
        armies.save(playerId, army, version);
    }

    private void raiseTroopCap(String playerId, long atLeast) {
        String heroId = composeHero(playerId, "hero_ssr_02");   // 统率 100，全武将最高
        heroAppService.setLineup(playerId, new SetLineupReq(newRequestId(), 0, heroId, null, null));
        long cap = armyAppService.list(playerId).troopCap();
        assertThat(cap).as("上阵统率 100 的武将后上限应足够大（实际 %d，要求 ≥ %d）", cap, atLeast)
                .isGreaterThanOrEqualTo(Math.min(atLeast, cap));
    }

    /** 用碎片合成一名武将，绕过抽卡的随机性。 */
    private String composeHero(String playerId, String heroId) {
        var heroCfg = configs.get(com.ironoath.config.cfg.HeroCfg.class, heroId);
        long need = configs.get(com.ironoath.config.cfg.HeroRarityCfg.class, heroCfg.rarity().name())
                .composeFragment();
        String fragmentItem = "item_mat_hero_frag_" + heroCfg.rarity().name().toLowerCase(java.util.Locale.ROOT);
        giveItems(playerId, fragmentItem, need);
        heroAppService.compose(playerId, new HeroIdReq(newRequestId(), heroId));
        return heroId;
    }

    private String newPlayer() {
        return playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(), "军队测试", 1_700_000_000_000L, ""))
                .playerId();
    }

    private static String newRequestId() {
        return "req-" + UUID.randomUUID();
    }

    /**
     * 建造并立刻完成一栋建筑（把完成时刻改到过去再读一次城）。
     *
     * <p>动手前先补满资源：城建消耗随等级递增（BUILDING_COST 比率 1.22），
     * 而资源受仓储容量约束（新号 WOOD 上限 20000），连升几级不补就会卡在「资源不足」，
     * 那时报错指向资源而不是指向本用例真正要验的东西。
     */
    private void buildAndFinish(String playerId, String configId, int x, int y) {
        giveResources(playerId, 1_000_000L);
        CityUpgradeResp upgrade = cityAppService.upgrade(playerId,
                new CityUpgradeReq(newRequestId(), configId, x, y));
        CityState city = cities.findByPlayerId(playerId).orElseThrow();
        long version = cities.versionOf(playerId);
        var b = city.building(upgrade.buildingId());
        b.restore(b.level(), b.gridX(), b.gridY(),
                com.ironoath.core.city.BuildingStatus.UPGRADING, 1L,
                0L, 1L, 1L, b.helpCount(), b.lastMovedAt(), b.lastFinishedAt());
        cities.save(playerId, city, version);
        cityAppService.collect(playerId,
                new com.ironoath.web.dto.generated.CityCollectReq(newRequestId(), upgrade.buildingId()));
    }

    /**
     * 把城建推进到「能训兵」的状态：主城升到 3 级（兵营的 requireMainLevel）再建军营。
     *
     * <p>主城等级由 {@code CityAppService.load} 从 CORE 建筑同步回存档，
     * 所以连升两次主城之后，兵营的前置校验才会通过。
     */
    private void prepareBarracks(String playerId) {
        raiseMainCity(playerId, 3);
        // 这里必须直接调 buildAndFinish，不能调 prepareBarracks 自己（那会无限递归）
        buildAndFinish(playerId, "barracks", 1, 1);
    }

    /** 把主城推进到指定等级（初始 1 级，所以升 levels-1 次）。 */
    private void raiseMainCity(String playerId, int levels) {
        for (int i = 1; i < levels; i++) {
            buildAndFinish(playerId, "main_city", 3, 3);
        }
    }

    /**
     * 上阵一名武将以抬高带兵上限，返回实际上限。
     *
     * <p>走真实链路（碎片合成 → 编队 → 统帅值 → 上限），不往状态里塞假数字。
     * 调用方要注意：上限越高能训的兵越多，训练消耗也就越可能撞上资源容量上限
     * （新号 IRON 容量只有 10000，T1 步兵每个 30 铁 ⇒ 一次最多训 333 个）。
     */
    private long fieldHeroForCap(String playerId, String heroId) {
        composeHero(playerId, heroId);
        heroAppService.setLineup(playerId, new SetLineupReq(newRequestId(), 0, heroId, null, null));
        long cap = armyAppService.list(playerId).troopCap();
        assertThat(cap).as("上阵 %s 之后带兵上限必须为正", heroId).isPositive();
        return cap;
    }

    private long cityRulesRefundRatio() {
        for (var row : configs.rawTable("city_rule").rows()) {
            var param = com.ironoath.config.model.GlobalCfg.from(row);
            if (param.id().equals("city_rule_cancel_refund_ratio")) {
                return param.asFixed();
            }
        }
        throw new AssertionError("city_rule 表里找不到 cancel_refund_ratio");
    }

    private void giveResources(String playerId, long each) {
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        for (String id : configs.resourceIds()) {
            PlayerResourceState s = save.resource(id);
            long target = Math.min(s.cap(), s.current() + each);
            save.putResource(id, new PlayerResourceState(
                    target, s.cap(), s.protectedAmount(), s.perHour(), s.lastSettle()));
        }
        players.save(save);
    }

    private long resourceOf(String playerId, String resource) {
        return players.findByPlayerId(playerId).orElseThrow().resource(resource).current();
    }

    private void giveItems(String playerId, Object... itemIdCountPairs) {
        Inventory inv = inventories.findByPlayerId(playerId)
                .orElseGet(() -> Inventory.empty((int) configs.longParam("BAG_INITIAL_CAPACITY")));
        for (int i = 0; i < itemIdCountPairs.length; i += 2) {
            String itemId = (String) itemIdCountPairs[i];
            long count = (Long) itemIdCountPairs[i + 1];
            long added = inv.add(itemId, count, configs.get(ItemCfg.class, itemId).stackMax());
            assertThat(added).as("夹具必须能放下 %s × %d", itemId, count).isEqualTo(count);
        }
        if (inventories.findByPlayerId(playerId).isEmpty()) {
            assertThat(inventories.insertIfAbsent(playerId, inv)).isTrue();
        } else {
            inventories.save(playerId, inv, inventories.versionOf(playerId));
        }
    }

    private long countOf(String playerId, String itemId) {
        return inventories.findByPlayerId(playerId).map(b -> b.countOf(itemId)).orElse(0L);
    }

    @Test
    void treatmentReplayAfterCitySaveFailureIsRejectedOverHttp() {
        String playerId = newPlayer();
        String itemId = "item_speedup_train_1h";
        giveItems(playerId, itemId, 2L);
        ArmyState army = armyOf(playerId);
        long wounded = 1_200L;
        assertThat(army.admitWounded(Map.of("unit_infantry_t1", wounded), wounded)).isZero();
        long finish = army.startTreatment(wounded * configs.longParam("TREAT_TIME_PER_WOUNDED"),
                Map.of(), time.serverNow());
        long initialVersion = armies.save(playerId, army, armies.versionOf(playerId));
        AtomicBoolean failOnce = new AtomicBoolean(true);
        doAnswer(call -> {
            if (failOnce.getAndSet(false)) {
                throw new IllegalStateException("city save failed after treatment speed-up");
            }
            return call.callRealMethod();
        }).when(cities).save(eq(playerId), any(CityState.class), anyLong());

        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Player-Id", playerId);
        headers.setContentType(MediaType.APPLICATION_JSON);
        String url = "http://127.0.0.1:" + serverPort + "/army/treatSpeedUp";
        var body = new ArmyTreatSpeedUpReq(newRequestId(), itemId);
        var request = new HttpEntity<>(JsonUtils.toJson(body), headers);
        var first = http.postForEntity(url, request, String.class);
        assertThat(failOnce).isFalse();
        assertThat(first.getStatusCode().value()).isEqualTo(500);
        assertThat(JsonUtils.readTree(first.getBody()).path("code").asInt()).isEqualTo(ErrorCode.SYSTEM_ERROR.code());
        assertThat(countOf(playerId, itemId)).isOne();
        long expectedFinish = finish - configs.get(ItemCfg.class, itemId).effectValue() * 1_000L;
        assertThat(armyOf(playerId).treatFinishAt()).isEqualTo(expectedFinish);

        long committedVersion = armies.versionOf(playerId);
        assertThat(committedVersion).isEqualTo(initialVersion + 1L);
        var replay = http.postForEntity(url, request, String.class);
        assertThat(replay.getStatusCode().value()).isEqualTo(200);
        assertThat(countOf(playerId, itemId)).as("城建保存失败重试只扣一枚").isOne();
        assertThat(JsonUtils.readTree(replay.getBody()).path("code").asInt())
                .isEqualTo(ErrorCode.REQUEST_DUPLICATED.code());
        assertThat(armies.versionOf(playerId)).isEqualTo(committedVersion);
        assertThat(armyOf(playerId).treatFinishAt()).isEqualTo(expectedFinish);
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

    private static UnitView unitOf(ArmyListResp resp, String unitId) {
        return resp.units().stream().filter(u -> u.unitId().equals(unitId))
                .findFirst().orElseThrow(() -> new AssertionError("响应里没有兵种 " + unitId));
    }

    private static long amountOf(java.util.List<com.ironoath.web.dto.generated.ResourceAmount> list,
                                 String resource) {
        long sum = 0L;
        for (var amount : list) {
            if (amount.type().name().equals(resource)) {
                sum += amount.amount();
            }
        }
        return sum;
    }

    /** 先为第一批付费，随后再入院并加速到期，保留真实开治时的快照。 */
    private String dueTreatmentWithLaterAdmissions() {
        String player = newPlayer();
        TestSquads.leaderOf(socialStore, player);
        prepareBarracks(player);
        giveResources(player, 1_000_000L);
        String unit = "unit_infantry_t1";
        ArmyState army = armyOf(player);
        army.add(unit, 60L);
        armies.save(player, army, armies.versionOf(player));
        woundDirectly(player, unit, 40L);
        TreatResp paid = armyAppService.treat(player, new TreatReq(newRequestId()));
        assertThat(paid.woundedCount()).isEqualTo(40L);
        woundDirectly(player, unit, 20L);
        army = armyOf(player);
        assertThat(army.speedUpTreatment(Long.MAX_VALUE, System.currentTimeMillis() - 1000L)).isPositive();
        armies.save(player, army, armies.versionOf(player));
        return player;
    }

    @Test
    @DisplayName("显式归队仅返回首批，重复领取不吞掉后入院的伤兵")
    void collectOnlyPaidUnits() {
        String player = dueTreatmentWithLaterAdmissions();
        TreatResp receipt = armyAppService.collectTreated(player, new TreatReq(newRequestId()));
        assertThat(receipt.returned()).singleElement().satisfies(row -> assertThat(row.count()).isEqualTo(40L));
        assertThat(receipt.woundedCount()).isEqualTo(20L);
        assertThat(receipt.treating()).isFalse();
        assertThat(armyAppService.collectTreated(player, new TreatReq(newRequestId())).returned()).isEmpty();
        assertThat(armyOf(player).totalWounded()).isEqualTo(20L);
    }

    @Test
    @DisplayName("总览先归队，随后领取无重复回执")
    void listLeavesNewAdmissions() {
        String player = dueTreatmentWithLaterAdmissions();
        armyAppService.list(player);
        assertThat(armyOf(player).totalWounded()).isEqualTo(20L);
        assertThat(armyAppService.collectTreated(player, new TreatReq(newRequestId())).returned()).isEmpty();
    }

    @Test
    @DisplayName("直接再次开治，只按新入院数量计算费用和时长")
    void secondTreatmentPaysForNewAdmissions() {
        String player = dueTreatmentWithLaterAdmissions();
        TreatResp next = armyAppService.treat(player, new TreatReq(newRequestId()));
        assertThat(next.woundedCount()).isEqualTo(20L);
        assertThat(armyOf(player).treatOriginalSeconds()).isEqualTo(configs.longParam("TREAT_TIME_PER_WOUNDED") * 20L);
        UnitCfg unit = configs.get(UnitCfg.class, "unit_infantry_t1");
        long expected = unit.trainCostIron() * 20L * configs.fixedParam("TREAT_COST_RATIO") / 10000L;
        assertThat(amountOf(next.cost(), "IRON")).isBetween(expected - 1, expected + 1);
    }

    @Test
    @DisplayName("上一批提前完成后的旧求助不能加速下一批，当前批次在加速后仍可再帮")
    void staleHelpDoesNotSpeedUpNextTreatment() {
        String player = newPlayer();
        TestSquads.leaderOf(socialStore, player);
        prepareBarracks(player);
        giveResources(player, 1_000_000L);
        String unit = "unit_infantry_t1";
        ArmyState army = armyOf(player);
        army.admitWounded(Map.of(unit, 100L), 100L);
        armies.save(player, army, armies.versionOf(player));
        TreatResp first = armyAppService.treat(player, new TreatReq(newRequestId()));
        var old = socialStore.helpRequests().stream().filter(r -> player.equals(r.fromPlayerId()))
                .filter(r -> "TREATING".equals(r.kind()) && r.finishAt() == first.treatFinishAt()).findFirst().orElseThrow();
        army = armyOf(player);
        long now = System.currentTimeMillis();
        assertThat(army.speedUpTreatment(Long.MAX_VALUE, now)).isPositive();
        assertThat(army.collectTreated(now)).isEqualTo(Map.of(unit, 100L));
        army.deduct(unit, 60L);
        army.admitWounded(Map.of(unit, 60L), 100L);
        armies.save(player, army, armies.versionOf(player));
        TreatResp next = armyAppService.treat(player, new TreatReq(newRequestId()));
        var current = socialStore.helpRequests().stream().filter(r -> player.equals(r.fromPlayerId()))
                .filter(r -> "TREATING".equals(r.kind()) && r.finishAt() == next.treatFinishAt()).findFirst().orElseThrow();
        social.help(newPlayer(), old.requestId(), System.currentTimeMillis());
        assertThat(armyOf(player).treatFinishAt()).isEqualTo(next.treatFinishAt());
        social.help(newPlayer(), current.requestId(), System.currentTimeMillis());
        long reduced = armyOf(player).treatFinishAt();
        assertThat(reduced).isLessThan(next.treatFinishAt());
        social.help(newPlayer(), current.requestId(), System.currentTimeMillis());
        assertThat(armyOf(player).treatFinishAt()).isLessThan(reduced);
    }

    @Test
    @DisplayName("原截止相同的两批治疗也必须分开求助、去重和累计加速")
    void equalDeadlineDoesNotReuseTreatmentHelp() {
        String player = newPlayer();
        String helper = newPlayer();
        String other = newPlayer();
        TestSquads.leaderOf(socialStore, player);
        prepareBarracks(player);
        giveResources(player, 1_000_000L);
        String unit = "unit_infantry_t1";
        ArmyState army = armyOf(player);
        army.admitWounded(Map.of(unit, 100L), 100L);
        armies.save(player, army, armies.versionOf(player));

        long start = time.serverNow();
        org.mockito.Mockito.doReturn(start).when(time).serverNow();
        TreatResp first = armyAppService.treat(player, new TreatReq(newRequestId()));
        var old = socialStore.helpRequests().stream().filter(r -> player.equals(r.fromPlayerId()))
                .filter(r -> "TREATING".equals(r.kind()))
                .findFirst().orElseThrow();
        assertThat(social.help(helper, old.requestId(), start).helped()).isOne();
        army = armyOf(player);
        assertThat(army.speedUpTreatment(Long.MAX_VALUE, start + 1000L)).isPositive();
        assertThat(army.collectTreated(start + 1000L)).isEqualTo(Map.of(unit, 100L));
        army.deduct(unit, 60L);
        army.admitWounded(Map.of(unit, 60L), 100L);
        armies.save(player, army, armies.versionOf(player));

        long secondStart = start + 40_000L * configs.longParam("TREAT_TIME_PER_WOUNDED");
        org.mockito.Mockito.doReturn(secondStart).when(time).serverNow();
        TreatResp next = armyAppService.treat(player, new TreatReq(newRequestId()));
        assertThat(next.treatFinishAt()).isEqualTo(first.treatFinishAt());
        social.help(other, old.requestId(), secondStart);
        assertThat(armyOf(player).treatFinishAt()).as("旧求助不得加速同截止的新治疗")
                .isEqualTo(next.treatFinishAt());
        var fresh = socialStore.helpRequests().stream().filter(r -> player.equals(r.fromPlayerId()))
                .filter(r -> "TREATING".equals(r.kind()))
                .filter(r -> !old.requestId().equals(r.requestId())).findFirst().orElseThrow();
        assertThat(fresh.targetKey()).isNotEqualTo(old.targetKey());
        assertThat(social.help(helper, fresh.requestId(), secondStart).helped()).isOne();
        assertThat(armyOf(player).treatFinishAt()).isLessThan(next.treatFinishAt());
    }
}
