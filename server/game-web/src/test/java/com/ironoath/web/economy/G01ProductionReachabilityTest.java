package com.ironoath.web.economy;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.BufferedWriter;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.battle.BattleResult;
import com.ironoath.battle.BattleType;
import com.ironoath.battle.Winner;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.BattlePassCfg;
import com.ironoath.config.cfg.BuildingCfg;
import com.ironoath.config.cfg.ChapterCfg;
import com.ironoath.config.cfg.EquipCfg;
import com.ironoath.config.cfg.GachaCfg;
import com.ironoath.config.cfg.StageCfg;
import com.ironoath.config.cfg.HeroCfg;
import com.ironoath.config.cfg.HeroRarityCfg;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.config.cfg.UnitCfg;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.army.UnitKind;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.march.March;
import com.ironoath.core.march.MarchRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.stage.StageProgress;
import com.ironoath.core.stage.StageProgressRepository;
import com.ironoath.core.stage.StageUnitRule;
import com.ironoath.core.world.Coord;
import com.ironoath.core.world.WorldGenerator;
import com.ironoath.web.activity.ActivityAppService;
import com.ironoath.web.battle.BattleReportStore;
import com.ironoath.web.battlepass.BattlePassService;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.dto.generated.ActivityClaimReq;
import com.ironoath.web.dto.generated.ActivityState;
import com.ironoath.web.dto.generated.ArmyListResp;
import com.ironoath.web.dto.generated.BattlePassClaimReq;
import com.ironoath.web.dto.generated.BattlePassTrack;
import com.ironoath.web.dto.generated.BuildingView;
import com.ironoath.web.dto.generated.BagListResp;
import com.ironoath.web.dto.generated.CityListResp;
import com.ironoath.web.dto.generated.ChallengeStageReq;
import com.ironoath.web.dto.generated.StageEntry;
import com.ironoath.web.dto.generated.StageUnit;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.HeroChoice;
import com.ironoath.web.dto.generated.HeroRarity;
import com.ironoath.web.dto.generated.HeroGrowResp;
import com.ironoath.web.dto.generated.HeroEquipReq;
import com.ironoath.web.dto.generated.HeroIdReq;
import com.ironoath.web.dto.generated.HeroLevelUpReq;
import com.ironoath.web.dto.generated.HeroView;
import com.ironoath.web.dto.generated.GachaDrawReq;
import com.ironoath.web.dto.generated.ItemCount;
import com.ironoath.web.dto.generated.ItemUseReq;
import com.ironoath.web.dto.generated.LevelRewardClaimReq;
import com.ironoath.web.dto.generated.MailClaimAllReq;
import com.ironoath.web.dto.generated.MarchAction;
import com.ironoath.web.dto.generated.MarchReq;
import com.ironoath.web.dto.generated.MarchResp;
import com.ironoath.web.dto.generated.MarchUnit;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.PlayerInitResp;
import com.ironoath.web.dto.generated.QuestClaimReq;
import com.ironoath.web.dto.generated.ResourceAmount;
import com.ironoath.web.dto.generated.ResourceType;
import com.ironoath.web.dto.generated.SetLineupReq;
import com.ironoath.web.dto.generated.ShopBuyReq;
import com.ironoath.web.dto.generated.ShopCurrency;
import com.ironoath.web.dto.generated.SquadCreateReq;
import com.ironoath.web.dto.generated.SquadIdReq;
import com.ironoath.web.dto.generated.TrainReq;
import com.ironoath.web.dto.generated.TreatReq;
import com.ironoath.web.dto.generated.TechResearchReq;
import com.ironoath.web.dto.generated.TechView;
import com.ironoath.web.dto.generated.TechListView;
import com.ironoath.web.dto.generated.TechQueueView;
import com.ironoath.web.dto.generated.TechResearchResp;
import com.ironoath.web.dto.generated.TechEffectAttr;
import com.ironoath.web.dto.generated.TechSchool;
import com.ironoath.web.dto.generated.TechBlockReason;
import com.ironoath.web.dto.generated.UnitType;
import com.ironoath.web.dto.generated.UnitView;
import com.ironoath.web.dto.generated.ViewportReq;
import com.ironoath.web.dto.generated.WorldEntity;
import com.ironoath.web.dto.generated.WorldEntityType;
import com.ironoath.web.equip.EquipAppService;
import com.ironoath.web.levelreward.LevelRewardAppService;
import com.ironoath.web.mail.MailAppService;
import com.ironoath.web.mail.MailStore;
import com.ironoath.web.reward.PlayerWallet;
import com.ironoath.web.quest.QuestAppService;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.BagAppService;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.HeroAppService;
import com.ironoath.web.service.GachaAppService;
import com.ironoath.web.service.MarchAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.service.ShopAppService;
import com.ironoath.web.service.SocialAppService;
import com.ironoath.web.service.StageAppService;
import com.ironoath.web.service.StageEquipDrop;
import com.ironoath.web.service.WorldAppService;
import com.ironoath.web.tech.TechAppService;

/**
 * G01 的有限生产路径实验。七个普通新号共用一个隔离内存世界，只替换权威时间源。
 * 所有等级、资源、英雄、兵力、胜利和探索资格均由生产服务产生，不复位已消耗的地图目标。
 * 策略预算是实验输入，成熟档表示发展目标，是否到达必须读取输出。
 *
 * <p>输出目录可用 {@code -Dironoath.g01.evidenceDir=...} 指定，默认使用独立临时目录，
 * 避免 Maven target 清理丢失唯一证据。JSONL 保留逐次请求、收据、拒绝和全账号资产差额。
 * 原五档保留总三抽、每会话一抽。新增成熟成长档最多总六十抽、每会话三抽，全部由实际余额支付。
 * 六十抽、交互次数与十五秒操作耗时属于有限实验选择，不是产品规则。所有抽取均不指定 seed。
 * 新增档领取已达免费战令与真实邮件，使用实际资源箱、建造令及章节装备。
 * 第七档默认保留普通总三抽，单列每会话最多八次、每次十五秒的军科优先研究实验。
 * 显式组合子类仅为第七档接入上述既有有限余额成长能力，并在证据中记录独立策略标识。
 * 独立治疗子类在关卡缺少合法兵时，按真实全院费用和截止预留恢复伤兵，保留原对照档。
 * 独立离线训练子类仅为第七档放开末批四十兵自定上限，按真实容量、余额及既定次日会话限量。
 * 该批沿用每会话八次训练写预算，保留真实 finishAt，第七日不得借第八日完成时间。
 * 独立预留子类保留真实医院治疗铁，为当前骑兵前沿重分原配额，并将同关每会话尝试限为一次。
 * 独立四关前瞻子类将该预留延伸至同章当前关及后三关，遇其他未满三星限制关即止。
 * 原六档偏移不变，第七档在实验日起点后二十二小时开始，九十分钟内结束。
 * 本实验不包含微信客户端、Mongo 重启、扫荡、付费、经验书投放和完整 Bot 调度。
 */
@ActiveProfiles("test")
@SpringBootTest(properties = {
        "spring.autoconfigure.exclude=org.springframework.boot.autoconfigure.mongo.MongoAutoConfiguration,"
                + "org.springframework.boot.autoconfigure.data.mongo.MongoDataAutoConfiguration,"
                + "org.springframework.boot.autoconfigure.data.mongo.MongoRepositoriesAutoConfiguration",
        "logging.level.com.ironoath=ERROR"
})
@Import(G01ProductionReachabilityTest.ScenarioClockConfiguration.class)
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class G01ProductionReachabilityTest {

    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    private static final long START = Instant.parse("2026-10-31T20:00:00Z").toEpochMilli();
    private static final long DAY = Duration.ofDays(1).toMillis();
    private static final int MAX_GACHA_DRAWS = 3;
    private static final int MAX_SCOUT_ATTEMPTS = 8;
    private static final int MAX_EARNED_GACHA_DRAWS = 60;
    private static final int MAX_EARNED_GACHA_DRAWS_PER_SESSION = 3;
    private static final int MAX_GROWTH_ACTIONS_PER_SESSION = 16;
    private static final int MAX_FREE_PASS_CLAIMS_PER_SESSION = 4;
    private static final int MAX_RESOURCE_BOXES_PER_SESSION = 2;
    private static final int MAX_EQUIPMENT_WEARS_PER_SESSION = 2;
    private static final long GROWTH_INTERACTION_MILLIS = Duration.ofSeconds(15).toMillis();
    private static final int MAX_TRAIN_BATCHES_PER_SESSION = 8;
    private static final long TRAIN_INTERACTION_MILLIS = Duration.ofSeconds(15).toMillis();
    private static final String PRIORITY_RESEARCH_STRATEGY = "squad-tech-priority";
    private static final Set<String> MATURE_CAPACITY_STRATEGIES =
            Set.of("mature-target", "mature-earned-growth");
    private static final int MAX_PRIORITY_RESEARCH_REQUESTS_PER_SESSION = 8;
    private static final long PRIORITY_RESEARCH_INTERACTION_MILLIS = Duration.ofSeconds(15).toMillis();
    private static final List<TechEffectAttr> PRIORITY_RESEARCH_EFFECTS = List.of(
            TechEffectAttr.TRAIN_SPEED, TechEffectAttr.UNIT_ATTACK,
            TechEffectAttr.UNIT_DEFENSE, TechEffectAttr.HOSPITAL_CAPACITY);
    private static final int CAVALRY_LOOKAHEAD_STAGE_COUNT = 4;
    private static final int MAX_STAGE_ATTEMPTS_PER_SESSION = 40;
    private static final int MAX_STAGE_ATTEMPTS_PER_STAGE_PER_SESSION = 2;
    private static final long STAGE_INTERACTION_MILLIS = Duration.ofSeconds(15).toMillis();
    private static final List<String> CAPABILITIES = List.of("gacha", "hero-compose", "hero-level", "hero-star",
            "lineup", "multi-hero", "training", "higher-tier-training", "other-type-training",
            "multi-unit-deployment", "scout", "tech", "iron-purchase", "iron-use",
            "free-battlepass", "mail-claim", "hero-equip", "earned-resource-use", "earned-build-speedup");
    private static final List<String> RESOURCE_BUILDINGS =
            List.of("lumber_camp", "quarry", "farm", "iron_mine");
    private static final Set<ErrorCode> BUILD_BLOCKERS = Set.of(
            ErrorCode.CITY_RESOURCE_LOW, ErrorCode.CITY_MAIN_LEVEL_LOW,
            ErrorCode.CITY_PRE_BUILDING_LOW, ErrorCode.CITY_QUEUE_FULL,
            ErrorCode.CITY_UPGRADING, ErrorCode.CITY_BUILDING_MAX_LEVEL);
    private static final List<Strategy> STRATEGIES = List.of(
            new Strategy("new-login", Set.of(), 5, 1, 0, 0, 0, false, false),
            new Strategy("casual-pve", Set.of(DayOfWeek.MONDAY, DayOfWeek.WEDNESDAY,
                    DayOfWeek.FRIDAY, DayOfWeek.SUNDAY), 20, 5, 80, 3, 1, false, false),
            new Strategy("daily-active", Set.of(), 60, 10, 200, 5, 3, false, false),
            new Strategy("squad-active", Set.of(), 90, 12, 400, 8, 3, true, true),
            new Strategy("mature-target", Set.of(), 120, 20, 800, 40, 3, true, true),
            new Strategy("mature-earned-growth", Set.of(), 120, 20, 800, 40, 3, true, true),
            new Strategy(PRIORITY_RESEARCH_STRATEGY, Set.of(), 90, 12, 400, 8, 3, true, true));

    @Autowired private ScenarioClock clock;
    @Autowired private PlayerInitService init;
    @Autowired private PlayerRepository players;
    @Autowired private ArmyRepository armies;
    @Autowired private MarchRepository marches;
    @Autowired private BattleReportStore reports;
    @Autowired private StageProgressRepository stageProgress;
    @Autowired private StageAppService stages;
    @Autowired private InventoryRepository inventories;
    @Autowired private MailStore stageMails;
    @Autowired private PlayerWallet stageWallet;
    @Autowired private CityAppService city;
    @Autowired private ArmyAppService army;
    @Autowired private HeroAppService heroes;
    @Autowired private GachaAppService gacha;
    @Autowired private TechAppService tech;
    @Autowired private QuestAppService quests;
    @Autowired private ActivityAppService activities;
    @Autowired private LevelRewardAppService levelRewards;
    @Autowired private BattlePassService battlePass;
    @Autowired private MailAppService mail;
    @Autowired private EquipAppService equipment;
    @Autowired private MarchAppService marchService;
    @Autowired private WorldAppService world;
    @Autowired private SocialAppService social;
    @Autowired private ShopAppService shop;
    @Autowired private BagAppService bag;
    @Autowired private ConfigRegistry configs;
    @Autowired private ObjectMapper json;

    private final List<Account> accounts = new ArrayList<>();
    private final String runId = UUID.randomUUID().toString();
    private BufferedWriter timeline;
    private long requestSequence;
    private long eventSequence;
    private int day;
    private String squadId;
    private Map<String, Object> sevenDayStageGoal = fields("observed", false);
    private Map<String, Object> matureMonsterGoal = fields("observed", false);
    private Map<String, Object> worldMonsterTargetPreconditions = fields("evaluated", false);

    // The observation regression records B09's outcome and continues through its later milestones.
    // The dedicated B09 subclass fixes this switch to true, so its day-seven goal cannot be disabled by a property.
    boolean requiresSevenDayStageGoal() {
        return false;
    }

    // Dedicated subclasses opt into a labelled experiment. The original seven-policy control stays fixed.
    boolean usesTechEarnedPolicy() {
        return false;
    }

    // A separate experiment may recover legal wounded troops within the existing stage window.
    boolean usesStageTreatmentRecovery() {
        return false;
    }

    // One labelled seven-day candidate may supplement a real treatment iron deficit once.
    boolean usesBoundedTreatmentIron() {
        return false;
    }

    // A labelled candidate changes only the final batch that cannot finish in the growth window.
    boolean usesOfflineTraining() {
        return false;
    }

    // This separate candidate reserves actual treatment iron and the current cavalry frontier.
    boolean usesTreatmentAndCavalryReserve() {
        return false;
    }

    // A separately named candidate sees at most this frontier and three later same-chapter stages.
    boolean usesCavalryLookahead() {
        return false;
    }

    // A separate first-thirty-stage candidate avoids a facility unused by its declared army.
    boolean usesNoSiegeConstruction() {
        return false;
    }

    // Only the explicit mature-capacity experiment consumes each current production army capacity.
    boolean usesMatureCapacity() {
        return false;
    }

    // Its declared Lv40 outcome is independent of the existing seven-day stage gate.
    boolean requiresMatureMonsterGoal() {
        return false;
    }

    private boolean matureCapacityEnabled(Account account) {
        return usesMatureCapacity() && MATURE_CAPACITY_STRATEGIES.contains(account.strategy.name());
    }

    private long effectiveTroopTarget(Account account, ArmyListResp view) {
        return matureCapacityEnabled(account) ? view.troopCap()
                : Math.min(account.strategy.troopTarget(), view.troopCap());
    }

    int observationDays() {
        return 180;
    }

    boolean usesHealingLineup() {
        return false;
    }

    private String policyVariant() {
        if (usesHealingLineup()) return "healing-lineup-seven-day-v1";
        if (usesMatureCapacity()) return "mature-production-capacity-180-day-v1";
        if (usesNoSiegeConstruction()) return "tech-earned-treatment-iron-reserve-cavalry-lookahead4-no-siege-seven-day-v1";
        if (usesCavalryLookahead()) return "tech-earned-treatment-iron-reserve-cavalry-lookahead4-seven-day-v1";
        if (usesTreatmentAndCavalryReserve()) return "tech-earned-treatment-iron-reserve-frontier-cavalry-seven-day-v1";
        if (usesOfflineTraining()) return "tech-earned-treatment-one-iron-offline-training-seven-day-v1";
        if (usesBoundedTreatmentIron()) return "tech-earned-treatment-one-iron-seven-day-v1";
        if (usesStageTreatmentRecovery()) return "tech-earned-treatment-seven-day-v1";
        return usesTechEarnedPolicy() ? "tech-earned-seven-day-v1" : "original-seven-strategy-control";
    }

    @Test
    @DisplayName("G01 七档策略以真实成本推进声明窗口并输出窗口内里程碑画像")
    void recordsReachabilityThroughProductionServicesWithoutGrantingFixtureAssets() throws Exception {
        String configuredDirectory = System.getProperty("ironoath.g01.evidenceDir");
        Path directory = configuredDirectory == null || configuredDirectory.isBlank()
                ? Files.createTempDirectory("ironoath-g01-") : Path.of(configuredDirectory);
        Files.createDirectories(directory);
        boolean observationComplete = false;
        try (BufferedWriter writer = Files.newBufferedWriter(directory.resolve("timeline.jsonl"),
                StandardCharsets.UTF_8)) {
            timeline = writer;
            worldMonsterTargetPreconditions = diagnoseWorldMonsterTargetPreconditions();
            event("experiment", fields("runId", runId, "start", START, "days", observationDays(),
                    "observationDays", observationDays(), "policyVariant", policyVariant(),
                    "testEntry", getClass().getSimpleName(), "b09Strict", requiresSevenDayStageGoal(),
                    "matureCapacity", usesMatureCapacity(), "matureMonsterStrict", requiresMatureMonsterGoal(),
                    "worldSeed", configs.longParam("WORLD_SEED"),
                    "sourceRevision", System.getProperty("ironoath.g01.revision", "UNSPECIFIED"),
                    "configFingerprint", configs.fingerprint(), "strategies", STRATEGIES,
                    "worldMonsterTargetPreconditions", worldMonsterTargetPreconditions,
                    "sessionOffsetsMillis", strategySessionOffsets(),
                    "world", "shared isolated in-memory world, finite consumed targets, no season reset",
                    "clock", "monotonic production ClockSource, time advances only between bounded sessions",
                    "scope", "production application services and test-profile repositories",
                    "strategyLimits", fields("gachaDrawsPerAccount", MAX_GACHA_DRAWS,
                            "gachaDrawsPerSession", 1,
                            "additionalStrategy", "mature-earned-growth",
                            "earnedGrowthStrategies", usesTechEarnedPolicy()
                                    ? List.of("mature-earned-growth", PRIORITY_RESEARCH_STRATEGY)
                                    : List.of("mature-earned-growth"),
                            "earnedGachaDrawsPerAccount", MAX_EARNED_GACHA_DRAWS,
                            "earnedGachaDrawsPerSession", MAX_EARNED_GACHA_DRAWS_PER_SESSION,
                            "earnedGrowthWritesPerSession", MAX_GROWTH_ACTIONS_PER_SESSION,
                            "earnedGrowthWriteMillis", GROWTH_INTERACTION_MILLIS,
                            "freePassClaimsPerSession", MAX_FREE_PASS_CLAIMS_PER_SESSION,
                            "resourceBoxesPerSession", MAX_RESOURCE_BOXES_PER_SESSION,
                            "equipmentWearsPerSession", MAX_EQUIPMENT_WEARS_PER_SESSION,
                            "buildSpeedupsPerSession", 1, "mailClaimAllPerSession", 1,
                            "policyBasis", "bounded experiment inputs; no product configuration or target changes",
                            "fragmentPolicy", "additional strategy reserves rarity fragments for still-unowned composition candidates before star-up",
                            "scoutRequestsPerSearch", MAX_SCOUT_ATTEMPTS,
                            "heroGrowthActionsPerSession", 4, "trainBatchStrategyMax", 40,
                            "offlineTrainingStrategies", usesOfflineTraining()
                                    ? List.of(PRIORITY_RESEARCH_STRATEGY) : List.of(),
                            "offlineTrainingPolicy", "at most one terminal batch within existing eight writes; production available plus training capacity, current resources, configured batch max, base time through next scheduled session; no day-eight borrowing",
                            "trainingBatchesPerSession", MAX_TRAIN_BATCHES_PER_SESSION,
                            "trainingInteractionMillis", TRAIN_INTERACTION_MILLIS,
                            "priorityResearchStrategy", PRIORITY_RESEARCH_STRATEGY,
                            "priorityResearchRequestsPerSession", MAX_PRIORITY_RESEARCH_REQUESTS_PER_SESSION,
                            "priorityResearchInteractionMillis", PRIORITY_RESEARCH_INTERACTION_MILLIS,
                            "priorityResearchEffects", PRIORITY_RESEARCH_EFFECTS,
                            "stageDays", "1-7", "stageAttemptsPerSession", MAX_STAGE_ATTEMPTS_PER_SESSION,
                            "stageRetriesPerStagePerSession", MAX_STAGE_ATTEMPTS_PER_STAGE_PER_SESSION,
                            "treatmentAndCavalryReserveStrategies", usesTreatmentAndCavalryReserve()
                                    ? List.of(PRIORITY_RESEARCH_STRATEGY) : List.of(),
                            "reservePolicyStageAttemptsPerStagePerSession", 1,
                            "treatmentIronReservePolicy", "actual unpaid whole-hospital treatment iron before building, research and training; release after real treatment debit",
                            "frontierCavalryReservePolicy", usesCavalryLookahead()
                                    ? "current cavalry-only frontier or an unfinished cavalry-only stage within four configured stages including the current frontier of the same chapter; cumulative three stars release demand; another unfinished restriction or missing stage entry stops lookahead; reallocates the existing troop target minus twenty quest infantry across unlocked cavalry; wounded are not ready troops; ordinary hunts and other stages retain cavalry"
                                    : "only the current cavalry-only frontier reallocates existing troop target minus twenty quest infantry across unlocked cavalry; wounded are not ready troops; ordinary hunts and other stages retain cavalry",
                            "noSiegeConstructionStrategies", usesNoSiegeConstruction()
                                    ? List.of(PRIORITY_RESEARCH_STRATEGY) : List.of(),
                            "noSiegeConstructionPolicy", "filter siege_workshop only after both building candidate sources merge; first thirty configured stages; unchanged training plan and existing budgets",
                            "stageInteractionMillis", STAGE_INTERACTION_MILLIS,
                            "stageTreatmentRecoveryStrategies", usesStageTreatmentRecovery()
                                    ? List.of(PRIORITY_RESEARCH_STRATEGY) : List.of(),
                            "stageTreatmentPolicy", "whole observed hospital, exact production debit, existing growth budget, original challenge reserve",
                            "stageWindow", "last quarter of each session, at most ten minutes, within original deadline",
                            "matureCapacityStrategies", usesMatureCapacity() ? MATURE_CAPACITY_STRATEGIES : Set.of(),
                            "matureCapacityPolicy", "effective target uses the current production ArmyListResp.troopCap for the two mature strategies; declared 800 target, quotas, costs, finish times and budgets retained",
                            "matureMonsterGoal", "at least one of the two mature strategies wins its declared Lv40 target within the existing 180-day observation",
                            "armyAllocation", "current unlocked tier/type quotas, first uncleared unlocked restriction priority, retain twenty T1 infantry for the main quest"),
                    "excluded", List.of("WeChat/native UI", "Mongo/restart", "sweeps", "paid battle pass",
                            "new experience-book or chapter-fragment allocation", "payments", "full controller Bot tick", "all-source exhaustiveness")));
            for (day = 1; day <= observationDays(); day++) {
                for (int slot = 0; slot < STRATEGIES.size(); slot++) {
                    Strategy strategy = STRATEGIES.get(slot);
                    long sessionStart = sessionStart(strategy, day);
                    DayOfWeek weekday = Instant.ofEpochMilli(sessionStart).atZone(BUSINESS_ZONE).getDayOfWeek();
                    if (!strategy.weekdays().isEmpty() && !strategy.weekdays().contains(weekday)) {
                        continue;
                    }
                    clock.advanceTo(sessionStart);
                    Account account = accountFor(strategy);
                    playSession(account, sessionStart + Duration.ofMinutes(strategy.minutes()).toMillis());
                }
                if (day == 7 || day == 30 || day == 90 || day == 180) {
                    for (Account account : accounts) {
                        Map<String, Object> snapshot = snapshot(account);
                        account.snapshots.put(day, snapshot);
                        event("milestone", fields("strategy", account.strategy.name(), "snapshot", snapshot));
                    }
                    if (day == 7) {
                        recordSevenDayStageGoal();
                    }
                }
            }
            assertThat(accounts).hasSize(STRATEGIES.size());
            List<Integer> requiredMilestones = List.of(7, 30, 90, 180).stream()
                    .filter(milestone -> milestone <= observationDays()).toList();
            for (Account account : accounts) {
                assertConservation(account);
                assertThat(account.snapshots.keySet())
                        .as("day-seven production profile is required before B09 uses the same legal account")
                        .containsExactlyElementsOf(requiredMilestones);
                for (var milestone : account.snapshots.entrySet()) {
                    int milestoneDay = milestone.getKey();
                    var snapshot = milestone.getValue();
                    assertThat(snapshot.get("day")).isEqualTo(milestoneDay);
                    assertThat((Long) snapshot.get("asOf"))
                            .isBetween(START + (milestoneDay - 1L) * DAY, START + milestoneDay * DAY - 1);
                    assertThat(snapshot.get("sessions")).isEqualTo(expectedSessions(account.strategy, milestoneDay));
                    assertThat(snapshot).as("complete production profile for " + account.strategy.name())
                            .containsKeys("sourceRevision", "configFingerprint", "capturedAt", "heroes", "lineups",
                                    "marchHeroes", "army", "bag", "tech", "marches", "exploration", "consumption", "capabilities");
                    assertThat(snapshot.get("sourceRevision"))
                            .isEqualTo(System.getProperty("ironoath.g01.revision", "UNSPECIFIED"));
                    assertThat(snapshot.get("configFingerprint")).isEqualTo(configs.fingerprint());
                    assertThat((Long) snapshot.get("capturedAt"))
                            .as("profile is captured during the account's last real session")
                            .isBetween((Long) snapshot.get("lastSessionAt"), (Long) snapshot.get("asOf"));
                }
                assertThat(account.sessions).isEqualTo(expectedSessions(account.strategy, observationDays()));
                if (account.strategy.cityTarget() > 1) {
                    assertThat(save(account).cityLevel()).as(account.strategy.name() + " ordinary construction").isGreaterThan(1);
                    assertThat(account.trained).as(account.strategy.name() + " resource-funded training").isPositive();
                }
            }
            assertThat(accounts.stream().mapToLong(account -> account.wins).sum())
                    .as("at least one actual monster victory, never a pre-booked victory income").isPositive();
            assertThat(accounts.stream().filter(account -> account.strategy.buyIron())
                    .mapToLong(account -> -account.goldByOperation.getOrDefault("cost:shop:iron", 0L)).sum())
                    .as("declared consumption strategy must observe an actual ordinary-account GOLD debit")
                    .isPositive();
            observationComplete = true;
        } finally {
            finishExperiment(directory, observationComplete);
        }
    }

    // Snapshot structural generation limits alongside the declared experiment inputs.
    // Targets inside this bound still require an actual seeded target and a legal battle.
    private Map<String, Object> diagnoseWorldMonsterTargetPreconditions() {
        WorldGenerator.Rules rules = world.rules();
        WorldGenerator.Catalog catalog = world.catalog();
        int last = rules.worldSize() - 1;
        List<Coord> corners = List.of(Coord.of(0, 0), Coord.of(0, last),
                Coord.of(last, 0), Coord.of(last, last));
        int maximumRingDistance = corners.stream().mapToInt(coord -> coord.ringOf(rules.center()))
                .max().orElseThrow();
        int formulaMaximumLevel = corners.stream().mapToInt(rules::levelAt).max().orElseThrow();
        int naturalLevelUpperBound = Math.min(formulaMaximumLevel, catalog.monsterIdsByLevel().size());
        boolean naturalMonsterDensityPositive = rules.monsterDensityFixed() > 0L;
        return fields("evaluated", true, "worldSize", rules.worldSize(), "coordinateMin", 0,
                "coordinateMax", last, "center", rules.center(), "distanceMetric", "CHEBYSHEV",
                "maximumRingDistance", maximumRingDistance, "monsterLevelRing", rules.monsterLevelRing(),
                "formulaMaximumLevel", formulaMaximumLevel,
                "catalogMaximumLevel", catalog.monsterIdsByLevel().size(),
                "naturalLevelUpperBound", naturalLevelUpperBound,
                "naturalMonsterDensityPositive", naturalMonsterDensityPositive,
                "actualTargetPresenceVerified", false,
                "scope", "production natural MONSTER generation formula and catalog; seeded target presence and battle outcomes require observation",
                "strategies", STRATEGIES.stream().filter(strategy -> strategy.monsterTarget() > 0)
                        .map(strategy -> fields("strategy", strategy.name(), "monsterTarget", strategy.monsterTarget(),
                                "withinNaturalLevelUpperBound", strategy.monsterTarget() <= naturalLevelUpperBound,
                                "blockedByNaturalGeneration", !naturalMonsterDensityPositive
                                        || strategy.monsterTarget() > naturalLevelUpperBound,
                                "actualTargetPresenceVerified", false)).toList());
    }

    // The strict outcome is checked before completion. The shared finally preserves failure profiles.
    private void finishExperiment(Path directory, boolean observationComplete) throws IOException {
        boolean complete = false;
        try {
            if (observationComplete) {
                recordMatureMonsterGoal();
                complete = true;
            }
        } finally {
            Map<String, Object> summary = fields("runId", runId, "completed", complete,
                    "testEntry", getClass().getSimpleName(), "b09Strict", requiresSevenDayStageGoal(),
                    "policyVariant", policyVariant(), "observationDays", observationDays(),
                    "sevenDayStageGoal", sevenDayStageGoal, "matureMonsterGoal", matureMonsterGoal,
                    "worldMonsterTargetPreconditions", worldMonsterTargetPreconditions,
                    "matureCapacity", usesMatureCapacity(), "matureMonsterStrict", requiresMatureMonsterGoal(),
                    "worldSeed", configs.longParam("WORLD_SEED"),
                    "configFingerprint", configs.fingerprint(),
                    "sourceRevision", System.getProperty("ironoath.g01.revision", "UNSPECIFIED"),
                    "eventCount", eventSequence, "accounts", accounts.stream().map(this::summary).toList(),
                    "interpretation", "observed strategy outcomes, unmet targets and blockers remain explicit",
                    "snapshotBasis", "production DTOs cached inside last active session; persisted aggregates and ledgers at milestone freeze include shared due processing; uncollected future output excluded");
            Files.writeString(directory.resolve("summary.json"),
                    json.writerWithDefaultPrettyPrinter().writeValueAsString(summary), StandardCharsets.UTF_8);
            System.out.println("G01_PRODUCTION_EVIDENCE=" + directory.toAbsolutePath().normalize());
        }
    }

    private void recordMatureMonsterGoal() {
        if (!usesMatureCapacity() && !requiresMatureMonsterGoal()) return;
        List<Account> mature = accounts.stream()
                .filter(account -> MATURE_CAPACITY_STRATEGIES.contains(account.strategy.name())).toList();
        List<String> completedStrategies = mature.stream()
                .filter(account -> account.wins > 0L && account.highestWin >= account.strategy.monsterTarget())
                .map(account -> account.strategy.name()).toList();
        matureMonsterGoal = fields("observed", true, "observedDay", Math.min(day, observationDays()),
                "requiredLevel", 40, "requiredStrategyCount", MATURE_CAPACITY_STRATEGIES.size(),
                "completionRule", "at least one declared mature strategy wins its original Lv40 target",
                "met", !completedStrategies.isEmpty(), "completedStrategies", completedStrategies,
                "strategies", mature.stream().map(account -> fields("strategy", account.strategy.name(),
                        "uid", account.uid, "monsterTarget", account.strategy.monsterTarget(),
                        "highestActualWin", account.highestWin, "actualWins", account.wins,
                        "met", account.wins > 0L && account.highestWin >= account.strategy.monsterTarget(),
                        "declaredTroopTarget", account.strategy.troopTarget(),
                        "matureCapacityEnabled", matureCapacityEnabled(account),
                        "effectiveTroopTarget", account.profile.get("effectiveTroopTarget"))).toList());
        if (requiresMatureMonsterGoal()) {
            assertThat(observationDays()).as("mature capacity keeps its existing observation window").isEqualTo(180);
            assertThat(Math.min(day, observationDays()))
                    .as("mature goal uses the complete production observation").isEqualTo(180);
            assertThat(mature).extracting(account -> account.strategy.name())
                    .containsExactlyInAnyOrderElementsOf(MATURE_CAPACITY_STRATEGIES);
            assertThat(mature).allSatisfy(account -> assertThat(account.strategy.monsterTarget()).isEqualTo(40));
            assertThat(completedStrategies)
                    .as("at least one mature strategy must actually win its original Lv40 target within 180 days")
                    .isNotEmpty();
        }
    }

    // These fixtures exercise the selectors used by the production experiment. They do not grant account assets.
    @Test
    @DisplayName("G01 fixture 保留真实拥有的多将，不固定只选主将")
    void fixtureLineupKeepsEarnedDistinctHeroes() {
        List<HeroView> owned = List.of(heroFixture("hero-a", 120), heroFixture("hero-b", 100));

        assertThat(selectLineupHeroes(owned)).containsExactly("hero-a", "hero-b");
    }

    @Test
    @DisplayName("G01 fixture 同一武将不占用多个上阵槽位")
    void fixtureLineupDoesNotRepeatSameHero() {
        HeroView first = heroFixture("hero-a", 120);

        assertThat(selectLineupHeroes(List.of(first, first, heroFixture("hero-b", 100))))
                .containsExactly("hero-a", "hero-b");
    }

    @Test
    @DisplayName("B09 独立治疗阵仅选可领的治疗 SR，已拥有的双治疗按唯一槽位优先上阵")
    void fixtureHealingLineupUsesOnlyOfferedAndOwnedHeroes() {
        G01ProductionReachabilityTest control = new B09SevenDayReachabilityIT();
        G01ProductionReachabilityTest candidate = new B09HealingLineupSevenDayReachabilityIT();
        control.configs = configs;
        candidate.configs = configs;
        assertThat(candidate.requiresSevenDayStageGoal()).isTrue();
        assertThat(candidate.observationDays()).isEqualTo(7);
        assertThat(candidate.policyVariant()).isEqualTo("healing-lineup-seven-day-v1");
        assertThat(control.policyVariant()).isEqualTo("original-seven-strategy-control");
        List<String> offered = List.of("hero_sr_01", "hero_sr_02", "hero_sr_03");
        assertThat(control.selectQuestHero(offered)).isEqualTo("hero_sr_01");
        assertThat(candidate.selectQuestHero(List.of())).isNull();
        assertThat(candidate.selectQuestHero(List.of("hero_sr_03", "hero_sr_01"))).isEqualTo("hero_sr_03");
        assertThat(candidate.selectQuestHero(offered)).isEqualTo("hero_sr_02");

        HeroView healer = heroFixture("hero_sr_02", 50);
        List<HeroView> owned = List.of(heroFixture("hero_ssr_02", 150), heroFixture("hero_ssr_01", 150),
                heroFixture("hero_sr_03", 130), healer, healer, heroFixture("hero_r_02", 60));
        assertThat(control.selectLineupHeroes(owned)).containsExactly("hero_ssr_01", "hero_ssr_02", "hero_sr_03");
        assertThat(candidate.selectLineupHeroes(owned)).containsExactly("hero_sr_02", "hero_r_02", "hero_ssr_01");
        assertThat(candidate.selectLineupHeroes(owned.subList(0, 4)))
                .containsExactly("hero_sr_02", "hero_ssr_01", "hero_ssr_02");
        assertThat(candidate.selectLineupHeroes(owned.subList(0, 3))).isEqualTo(control.selectLineupHeroes(owned));
    }

    @Test
    @DisplayName("G01 fixture 已解锁高阶步兵可成为真实训练候选")
    void fixtureTrainingAcceptsUnlockedHigherTier() {
        UnitView higherTier = unitFixture("unit_infantry_t2", UnitType.INFANTRY, 2, 0, 0, 0, true);

        assertThat(selectTrainingUnit(List.of(higherTier))).isEqualTo(higherTier);
    }

    @Test
    @DisplayName("G01 fixture 已解锁其他类型可成为真实训练候选")
    void fixtureTrainingAcceptsUnlockedOtherType() {
        UnitView archer = unitFixture("unit_archer_t1", UnitType.ARCHER, 1, 0, 0, 0, true);

        assertThat(selectTrainingUnit(List.of(archer))).isEqualTo(archer);
    }

    @Test
    @DisplayName("G01 fixture 不选择未解锁或已在训的兵种")
    void fixtureTrainingSkipsLockedOrAlreadyTraining() {
        UnitView locked = unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 0, 0, 0, false);
        UnitView busy = unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 0, 0, 5, true);

        assertThat(selectTrainingUnit(List.of(locked, busy))).isNull();
    }

    @Test
    @DisplayName("G01 fixture 从实际库存部署多兵种，合计不超策略兵力预算")
    void fixtureDeploymentKeepsMultipleActualUnitsWithinBudget() {
        UnitView infantry = unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 40, 0, 0, true);
        UnitView archer = unitFixture("unit_archer_t1", UnitType.ARCHER, 1, 35, 0, 0, true);
        List<MarchUnit> selected = selectMarchUnits(List.of(infantry, archer), 60);

        assertThat(selected).extracting(MarchUnit::unitId).containsExactly("unit_infantry_t1", "unit_archer_t1");
        assertThat(selected).extracting(MarchUnit::count).containsExactly(40L, 20L);
        assertThat(selected.stream().mapToLong(MarchUnit::count).sum()).isEqualTo(60L);
    }

    @Test
    @DisplayName("G01 fixture 伤兵与未结算训练不成为可部署库存")
    void fixtureDeploymentDoesNotUseWoundedOrTrainingCounts() {
        UnitView unavailable = unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 0, 60, 40, true);

        assertThat(selectMarchUnits(List.of(unavailable), 100)).isEmpty();
    }

    @Test
    @DisplayName("G01 fixture 首个探索点为家园时继续检查后续候选")
    void fixtureScoutSkipsHomeRatherThanExhausting() {
        Coord home = Coord.of(4, 4);
        Coord unexplored = Coord.of(8, 4);
        ScoutSelection selected = selectScoutDestination(List.of(home, unexplored), 0, home, List.of(home));

        assertThat(selected.destination()).isEqualTo(unexplored);
        assertThat(selected.nextIndex()).isEqualTo(2);
    }

    @Test
    @DisplayName("G01 fixture 首个探索点已访问时继续检查后续候选")
    void fixtureScoutSkipsVisitedRatherThanExhausting() {
        Coord home = Coord.of(0, 0);
        Coord visited = Coord.of(4, 4);
        Coord unexplored = Coord.of(8, 4);
        ScoutSelection selected = selectScoutDestination(List.of(visited, unexplored), 0, home, List.of(home, visited));

        assertThat(selected.destination()).isEqualTo(unexplored);
        assertThat(selected.nextIndex()).isEqualTo(2);
    }

    @Test
    @DisplayName("G01 fixture 候选末尾才耗尽且不循环重新检查")
    void fixtureScoutExhaustsWithoutCycling() {
        Coord destination = Coord.of(4, 4);
        ScoutSelection selected = selectScoutDestination(List.of(destination), 1, Coord.of(0, 0), List.of());

        assertThat(selected.destination()).isNull();
        assertThat(selected.nextIndex()).isEqualTo(1);
    }

    @Test
    @DisplayName("G01 fixture 小地图与非整除分块的探索坐标合法且不重复")
    void fixtureScoutCandidatesStayUniqueWithinWorld() {
        List<Coord> candidates = scoutCandidates(9, 4);

        assertThat(candidates).isNotEmpty().doesNotHaveDuplicates();
        assertThat(candidates).allSatisfy(candidate -> {
            assertThat(candidate.x()).isBetween(0, 8);
            assertThat(candidate.y()).isBetween(0, 8);
        });
    }

    @Test
    @DisplayName("G01 fixture 已声明消费策略从首次合法会话尝试，不等待每周缺铁")
    void fixtureIronConsumptionStartsAtFirstDeclaredSession() {
        assertThat(shouldAttemptIronPurchase(STRATEGIES.get(3), 1, Map.of("IRON", 10_000L))).isTrue();
    }

    @Test
    @DisplayName("G01 fixture 未声明消费的策略不额外购买")
    void fixtureDisabledIronConsumptionStaysDisabled() {
        assertThat(shouldAttemptIronPurchase(STRATEGIES.get(0), 7, Map.of("IRON", 0L))).isFalse();
    }

    @Test
    @DisplayName("G01 fixture 医院溢出已包含于死亡总数，统计只累计一次")
    void fixtureReportedDeathsCountHospitalOverflowOnce() {
        BattleResult result = new BattleResult(Winner.ATTACKER, List.of(), 0, Map.of(), Map.of(),
                7L, 3L, 5L, 0L, 0L, 0L, Map.of(), 0L, 1L, List.of());

        assertThat(reportedDeaths(result)).as("atkDead includes five overflow deaths").isEqualTo(7L);
    }

    @Test
    @DisplayName("G01 fixture 未来未解锁兵种不瓜分当前训练配额")
    void fixtureTrainingQuotaUsesCurrentlyUnlockedKinds() {
        UnitView infantry = unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 40, 0, 0, true);
        UnitView futureCavalry = unitFixture("unit_cavalry_t1", UnitType.CAVALRY, 1, 0, 0, 0, false);

        assertThat(trainingQuota(List.of(infantry, futureCavalry), 800)).isEqualTo(780L);
    }

    @Test
    @DisplayName("G01 fixture 已解锁前沿骑兵关优先补已有不足骑兵")
    void fixtureTrainingPrioritizesUnlockedFrontierRestriction() {
        UnitView siege = unitFixture("unit_siege_t2", UnitType.SIEGE, 2, 0, 0, 0, true);
        UnitView cavalry = unitFixture("unit_cavalry_t2", UnitType.CAVALRY, 2, 25, 0, 0, true);

        assertThat(selectTrainingUnit(List.of(siege, cavalry), StageUnitRule.CAVALRY_ONLY)).isEqualTo(cavalry);
    }

    @Test
    @DisplayName("G01 fixture 无限制关保持原数量与阶级顺序")
    void fixtureTrainingWithoutRestrictionKeepsBalancedChoice() {
        UnitView infantry = unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 40, 0, 0, true);
        UnitView archer = unitFixture("unit_archer_t1", UnitType.ARCHER, 1, 0, 0, 0, true);

        assertThat(selectTrainingUnit(List.of(infantry, archer), StageUnitRule.NONE)).isEqualTo(archer);
        assertThat(trainingQuota(List.of(infantry, archer), 800)).isEqualTo(390L);
    }

    @Test
    @DisplayName("G01 fixture 木材不足的攻城器不阻断可负担骑兵")
    void fixtureTrainingSkipsUnaffordableKindBeforeChoosing() {
        UnitView siege = new UnitView("unit_siege_t2", "夹具攻城器", UnitType.SIEGE, 2,
                0, 0, 0, null, null, true, null, 202,
                List.of(new ResourceAmount(ResourceType.WOOD, 168)));
        UnitView cavalry = new UnitView("unit_cavalry_t2", "夹具骑兵", UnitType.CAVALRY, 2,
                25, 0, 0, null, null, true, null, 101,
                List.of(new ResourceAmount(ResourceType.IRON, 56), new ResourceAmount(ResourceType.GRAIN, 67)));
        Map<String, Long> balance = Map.of("WOOD", 166L, "IRON", 16_418L, "GRAIN", 176_906L);

        assertThat(selectTrainingUnit(List.of(siege, cavalry), StageUnitRule.NONE, balance)).isEqualTo(cavalry);
        assertThat(selectTrainingUnit(List.of(siege), StageUnitRule.NONE, balance)).isNull();
    }

    @Test
    @DisplayName("G01 fixture 同会话战败关只试一次且下一日恢复候选")
    void fixtureDefeatedStageDefersOnlyCurrentSession() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        Account account = new Account(STRATEGIES.get(2), "fixture-stage-schedule", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        StageCfg configured = scenario.sevenDayStages().get(0);
        List<StageEntry> entries = scenario.sevenDayStages().stream().map(stage -> new StageEntry(
                stage.id(), stage.chapterId(), stage.stageNo(), stage.name(), stage.staminaCost(), stage.roundLimit(),
                com.ironoath.web.dto.generated.UnitRestriction.valueOf(stage.unitRestriction().name()),
                com.ironoath.web.dto.generated.BossMechanic.valueOf(stage.bossMechanic().name()),
                stage.id().equals(configured.id()), null, true,
                new com.ironoath.web.dto.generated.StageProgressView(stage.id(), 0, false, false, false, 0, 0, 0))).toList();
        org.mockito.Mockito.when(scenario.stages.list(account.uid)).thenAnswer(invocation ->
                new com.ironoath.web.dto.generated.StageListResp(entries, 100, scenario.clock.nowMillis()));
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                fixtureSchedulingArmy(scenario.clock.nowMillis(), 1, 0, 0, null));
        Map<Integer, Integer> callsByDay = new LinkedHashMap<>();
        org.mockito.Mockito.doAnswer(invocation -> {
            callsByDay.merge(scenario.day, 1, Math::addExact);
            return false;
        }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(account),
                org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                org.mockito.ArgumentMatchers.any(ArmyListResp.class));

        scenario.day = 1;
        scenario.challengeStagesWithinBudget(account, START + Duration.ofMinutes(2).toMillis());
        scenario.clock.advanceTo(START + DAY);
        scenario.day = 2;
        scenario.challengeStagesWithinBudget(account, START + DAY + Duration.ofMinutes(2).toMillis());

        assertThat(callsByDay).as("failed stage is deferred in each session and eligible again next day")
                .hasSize(2).containsEntry(1, 1).containsEntry(2, 1);
        assertThat(scenario.clock.nowMillis()).isLessThanOrEqualTo(START + DAY + Duration.ofMinutes(2).toMillis());
    }

    @Test
    @DisplayName("G01 fixture 首次资源拒绝的治疗在训练结算后重试并先于下一批")
    void fixtureTreatmentRetriesAfterTrainingSettlement() {
        G01ProductionReachabilityTest scenario = fixtureSchedulingScenario();
        Account account = new Account(STRATEGIES.get(2), "fixture-treat-retry", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION - 1;
        scenario.day = 8;
        java.util.concurrent.atomic.AtomicLong trainingFinish = new java.util.concurrent.atomic.AtomicLong();
        java.util.concurrent.atomic.AtomicLong treatmentFinish = new java.util.concurrent.atomic.AtomicLong();
        java.util.concurrent.atomic.AtomicInteger treatmentAttempts = new java.util.concurrent.atomic.AtomicInteger();
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation -> {
            long now = scenario.clock.nowMillis();
            long trained = trainingFinish.get() > 0 && trainingFinish.get() <= now ? 40 : 0;
            long training = trainingFinish.get() > now ? 40 : 0;
            long wounded = treatmentFinish.get() > 0 && treatmentFinish.get() <= now ? 0 : 10;
            return fixtureSchedulingArmy(now, trained, training, wounded,
                    treatmentFinish.get() > now ? treatmentFinish.get() : null);
        });
        org.mockito.Mockito.when(scenario.army.treat(org.mockito.ArgumentMatchers.eq(account.uid),
                org.mockito.ArgumentMatchers.any(TreatReq.class))).thenAnswer(invocation -> {
            if (treatmentAttempts.incrementAndGet() == 1) {
                throw new BizException(ErrorCode.RESOURCE_NOT_ENOUGH, "fixture first settled balance is insufficient");
            }
            long finish = scenario.clock.nowMillis() + Duration.ofSeconds(30).toMillis();
            treatmentFinish.set(finish);
            return new com.ironoath.web.dto.generated.TreatResp(10, true, finish, 30, List.of(), List.of(), scenario.clock.nowMillis());
        });
        org.mockito.Mockito.when(scenario.army.train(org.mockito.ArgumentMatchers.eq(account.uid),
                org.mockito.ArgumentMatchers.any(TrainReq.class))).thenAnswer(invocation -> {
            TrainReq request = invocation.getArgument(1);
            long finish = scenario.clock.nowMillis() + request.count() * 1000L;
            trainingFinish.set(finish);
            return new com.ironoath.web.dto.generated.TrainResp(request.unitId(), request.count(), finish,
                    request.count(), 0, List.of(), 0, 800, scenario.clock.nowMillis());
        });
        long deadline = START + Duration.ofMinutes(2).toMillis();

        scenario.prepareArmy(account, deadline);

        assertThat(treatmentAttempts.get()).as("a new settled balance gets a new real treatment request").isEqualTo(2);
        assertThat(account.trainingBatches).as("original eight-batch bound remains authoritative").isEqualTo(MAX_TRAIN_BATCHES_PER_SESSION);
        assertThat(scenario.clock.nowMillis()).isEqualTo(START + Duration.ofSeconds(70).toMillis()).isLessThanOrEqualTo(deadline);
        var order = org.mockito.Mockito.inOrder(scenario.army);
        order.verify(scenario.army).treat(org.mockito.ArgumentMatchers.eq(account.uid), org.mockito.ArgumentMatchers.any(TreatReq.class));
        order.verify(scenario.army).train(org.mockito.ArgumentMatchers.eq(account.uid), org.mockito.ArgumentMatchers.any(TrainReq.class));
        order.verify(scenario.army).treat(org.mockito.ArgumentMatchers.eq(account.uid), org.mockito.ArgumentMatchers.any(TreatReq.class));
    }

    @Test
    @DisplayName("G01 fixture 治疗到达会话截止时不得继续下单训练")
    void fixtureTreatmentFinishingAtDeadlineLeavesNoTrainingClick() {
        G01ProductionReachabilityTest scenario = fixtureSchedulingScenario();
        Account account = new Account(STRATEGIES.get(2), "fixture-treat-deadline", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        scenario.day = 8;
        long deadline = START + Duration.ofSeconds(60).toMillis();
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                fixtureSchedulingArmy(scenario.clock.nowMillis(), 0, 0, 10, null));
        org.mockito.Mockito.when(scenario.army.treat(org.mockito.ArgumentMatchers.eq(account.uid),
                org.mockito.ArgumentMatchers.any(TreatReq.class))).thenReturn(
                new com.ironoath.web.dto.generated.TreatResp(10, true, deadline, 60, List.of(), List.of(), START));
        org.mockito.Mockito.doAnswer(invocation -> {
            throw new AssertionError("training request has no remaining interaction budget after treatment");
        }).when(scenario.army).train(org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.any(TrainReq.class));

        scenario.prepareArmy(account, deadline);

        org.mockito.Mockito.verify(scenario.army, org.mockito.Mockito.never()).train(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.any(TrainReq.class));
        assertThat(scenario.clock.nowMillis()).isEqualTo(deadline);
    }

    @Test
    @DisplayName("G01 fixture 真实治疗完成晚于截止时保留跨会话队列")
    void fixtureTreatmentBeyondDeadlineDoesNotExtendSession() {
        G01ProductionReachabilityTest scenario = fixtureSchedulingScenario();
        Account account = new Account(STRATEGIES.get(2), "fixture-treat-future", "fixture-device");
        scenario.day = 8;
        long deadline = START + Duration.ofSeconds(60).toMillis();
        long finish = deadline + Duration.ofSeconds(30).toMillis();
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                fixtureSchedulingArmy(scenario.clock.nowMillis(), 0, 0, 10, null));
        org.mockito.Mockito.when(scenario.army.treat(org.mockito.ArgumentMatchers.eq(account.uid),
                org.mockito.ArgumentMatchers.any(TreatReq.class))).thenReturn(
                new com.ironoath.web.dto.generated.TreatResp(10, true, finish, 90, List.of(), List.of(), START));

        scenario.prepareArmy(account, deadline);

        assertThat(scenario.clock.nowMillis()).isEqualTo(START + TRAIN_INTERACTION_MILLIS).isLessThanOrEqualTo(deadline);
        org.mockito.Mockito.verify(scenario.army, org.mockito.Mockito.times(1)).treat(
                org.mockito.ArgumentMatchers.eq(account.uid), org.mockito.ArgumentMatchers.any(TreatReq.class));
        org.mockito.Mockito.verify(scenario.army, org.mockito.Mockito.never()).train(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.any(TrainReq.class));
    }

    private G01ProductionReachabilityTest fixtureSchedulingScenario() {
        // These isolated mock-service fixtures test the actual scheduling methods only.
        // They do not add accounts, balances, troops or time to the production experiment.
        G01ProductionReachabilityTest scenario = new G01ProductionReachabilityTest();
        scenario.clock = new ScenarioClock();
        scenario.configs = configs;
        scenario.json = json;
        scenario.timeline = new BufferedWriter(new java.io.StringWriter());
        scenario.army = org.mockito.Mockito.mock(ArmyAppService.class);
        scenario.stages = org.mockito.Mockito.mock(StageAppService.class);
        scenario.city = org.mockito.Mockito.mock(CityAppService.class);
        scenario.marchService = org.mockito.Mockito.mock(MarchAppService.class);
        scenario.players = org.mockito.Mockito.mock(PlayerRepository.class);
        scenario.armies = org.mockito.Mockito.mock(ArmyRepository.class);
        scenario.marches = org.mockito.Mockito.mock(MarchRepository.class);
        scenario.quests = org.mockito.Mockito.mock(QuestAppService.class);
        scenario.levelRewards = org.mockito.Mockito.mock(LevelRewardAppService.class);
        scenario.activities = org.mockito.Mockito.mock(ActivityAppService.class);
        org.mockito.Mockito.when(scenario.players.findByPlayerId(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(java.util.Optional.of(new PlayerSave()));
        org.mockito.Mockito.when(scenario.armies.findByPlayerId(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(java.util.Optional.of(new ArmyState()));
        org.mockito.Mockito.when(scenario.marches.findByPlayerId(org.mockito.ArgumentMatchers.anyString())).thenReturn(List.of());
        org.mockito.Mockito.when(scenario.quests.list(org.mockito.ArgumentMatchers.anyString())).thenReturn(
                new com.ironoath.web.dto.generated.QuestListResp(List.of(), 0, START));
        org.mockito.Mockito.when(scenario.levelRewards.list(org.mockito.ArgumentMatchers.anyString())).thenReturn(
                new com.ironoath.web.dto.generated.LevelRewardListResp(List.of(), 0, 1, START));
        org.mockito.Mockito.when(scenario.activities.list(org.mockito.ArgumentMatchers.anyString())).thenReturn(
                new com.ironoath.web.dto.generated.ActivityListResp(List.of(), START, 0));
        return scenario;
    }

    private static ArmyListResp fixtureSchedulingArmy(long now, long available, long training, long wounded, Long treatmentFinish) {
        UnitView unit = new UnitView("unit_infantry_t1", "夹具兵种", UnitType.INFANTRY, 1,
                available, wounded, training, training > 0 ? now + 1 : null,
                training > 0 ? 1L : null, true, null, 1, List.of());
        var hospital = new com.ironoath.web.dto.generated.HospitalView(200, wounded, treatmentFinish != null,
                treatmentFinish, treatmentFinish == null ? 0 : Math.max(0, (treatmentFinish - now) / 1000), 6, 3000);
        return new ArmyListResp(List.of(unit), 800, available, training, training > 0 ? 1 : 0, 1, hospital, null, now);
    }

    @Test
    @DisplayName("G01 fixture 关卡等待自有行军真实去返程到期后重新读兵")
    void fixtureStageWaitsForOwnedMarchArrivalAndReturn() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        Account account = new Account(STRATEGIES.get(2), "fixture-stage-return", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        scenario.day = 1;
        fixtureStageWaitList(scenario, account);
        March pending = fixtureStageWaitMarch(account.uid, START + Duration.ofSeconds(20).toMillis());
        java.util.concurrent.atomic.AtomicBoolean returned = new java.util.concurrent.atomic.AtomicBoolean();
        java.util.concurrent.atomic.AtomicLong challengedAt = new java.util.concurrent.atomic.AtomicLong();
        org.mockito.Mockito.when(scenario.marches.findByPlayerId(account.uid)).thenAnswer(invocation ->
                returned.get() ? List.of() : List.of(pending));
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                fixtureSchedulingArmy(scenario.clock.nowMillis(), returned.get() ? 1 : 0, 0, 0, null));
        org.mockito.Mockito.when(scenario.marchService.processDue(org.mockito.ArgumentMatchers.eq(account.uid),
                org.mockito.ArgumentMatchers.anyLong())).thenAnswer(invocation -> {
            long now = invocation.getArgument(1);
            if (pending.status() == March.Status.MARCHING && pending.arriveAt() <= now) {
                pending.arrive(now);
                pending.beginReturn(now, Duration.ofSeconds(30).toMillis());
            } else if (pending.status() == March.Status.RETURNING && pending.returnArriveAt() <= now) {
                pending.arriveHome(now);
                returned.set(true);
            }
            return 1;
        });
        org.mockito.Mockito.doAnswer(invocation -> {
            challengedAt.set(scenario.clock.nowMillis());
            return false;
        }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(account),
                org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                org.mockito.ArgumentMatchers.any(ArmyListResp.class));
        long deadline = START + Duration.ofSeconds(90).toMillis();

        scenario.challengeStagesWithinBudget(account, deadline);

        assertThat(returned.get()).as("arrival settles before the actual return can make troops available").isTrue();
        assertThat(challengedAt.get()).isEqualTo(START + Duration.ofSeconds(50).toMillis());
        assertThat(scenario.clock.nowMillis()).isEqualTo(START + Duration.ofSeconds(65).toMillis()).isLessThanOrEqualTo(deadline);
        org.mockito.Mockito.verify(scenario, org.mockito.Mockito.times(1)).verifyStageChallenge(
                org.mockito.ArgumentMatchers.same(account), org.mockito.ArgumentMatchers.any(StageCfg.class),
                org.mockito.ArgumentMatchers.anyList(), org.mockito.ArgumentMatchers.any(ArmyListResp.class));
        org.mockito.Mockito.verify(scenario.marchService).processDue(account.uid, START + Duration.ofSeconds(20).toMillis());
        org.mockito.Mockito.verify(scenario.marchService).processDue(account.uid, START + Duration.ofSeconds(50).toMillis());
    }

    @Test
    @DisplayName("G01 fixture 自有行军晚于关卡截止时不等待不派兵")
    void fixtureStageDoesNotWaitForMarchBeyondDeadline() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        Account account = new Account(STRATEGIES.get(2), "fixture-stage-future", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        scenario.day = 1;
        fixtureStageWaitList(scenario, account);
        March pending = fixtureStageWaitMarch(account.uid, START + Duration.ofSeconds(61).toMillis());
        org.mockito.Mockito.when(scenario.marches.findByPlayerId(account.uid)).thenReturn(List.of(pending));
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                fixtureSchedulingArmy(scenario.clock.nowMillis(), 0, 0, 0, null));
        long deadline = START + Duration.ofSeconds(60).toMillis();

        scenario.challengeStagesWithinBudget(account, deadline);

        // An arrival before the deadline still needs the original fifteen-second challenge interaction.
        org.mockito.Mockito.when(scenario.marches.findByPlayerId(account.uid)).thenReturn(List.of(
                fixtureStageWaitMarch(account.uid, START + Duration.ofSeconds(50).toMillis())));
        scenario.challengeStagesWithinBudget(account, deadline);

        assertThat(scenario.clock.nowMillis()).isEqualTo(START).isLessThanOrEqualTo(deadline);
        org.mockito.Mockito.verify(scenario.marchService, org.mockito.Mockito.never()).processDue(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyLong());
        org.mockito.Mockito.verify(scenario, org.mockito.Mockito.never()).verifyStageChallenge(
                org.mockito.ArgumentMatchers.any(Account.class), org.mockito.ArgumentMatchers.any(StageCfg.class),
                org.mockito.ArgumentMatchers.anyList(), org.mockito.ArgumentMatchers.any(ArmyListResp.class));
    }

    @Test
    @DisplayName("G01 fixture 到期结算仍无兵且原记录未前进时有限终止")
    void fixtureStageStopsWhenDueSettlementStillHasNoTroops() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        Account account = new Account(STRATEGIES.get(2), "fixture-stage-stale", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        scenario.day = 1;
        fixtureStageWaitList(scenario, account);
        March pending = fixtureStageWaitMarch(account.uid, START + Duration.ofSeconds(20).toMillis());
        org.mockito.Mockito.when(scenario.marches.findByPlayerId(account.uid)).thenReturn(List.of(pending));
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                fixtureSchedulingArmy(scenario.clock.nowMillis(), 0, 0, 0, null));
        long deadline = START + Duration.ofSeconds(60).toMillis();

        scenario.challengeStagesWithinBudget(account, deadline);

        assertThat(scenario.clock.nowMillis()).isEqualTo(START + Duration.ofSeconds(20).toMillis()).isLessThanOrEqualTo(deadline);
        org.mockito.Mockito.verify(scenario.marchService, org.mockito.Mockito.times(1)).processDue(
                account.uid, START + Duration.ofSeconds(20).toMillis());
        org.mockito.Mockito.verify(scenario, org.mockito.Mockito.never()).verifyStageChallenge(
                org.mockito.ArgumentMatchers.any(Account.class), org.mockito.ArgumentMatchers.any(StageCfg.class),
                org.mockito.ArgumentMatchers.anyList(), org.mockito.ArgumentMatchers.any(ArmyListResp.class));
    }

    private void fixtureStageWaitList(G01ProductionReachabilityTest scenario, Account account) {
        StageCfg first = scenario.sevenDayStages().get(0);
        List<StageEntry> entries = scenario.sevenDayStages().stream().map(stage -> new StageEntry(
                stage.id(), stage.chapterId(), stage.stageNo(), stage.name(), stage.staminaCost(), stage.roundLimit(),
                com.ironoath.web.dto.generated.UnitRestriction.valueOf(stage.unitRestriction().name()),
                com.ironoath.web.dto.generated.BossMechanic.valueOf(stage.bossMechanic().name()),
                stage.id().equals(first.id()), null, false,
                new com.ironoath.web.dto.generated.StageProgressView(stage.id(), 0, false, false, false, 0, 0, 0))).toList();
        org.mockito.Mockito.when(scenario.stages.list(account.uid)).thenAnswer(invocation ->
                new com.ironoath.web.dto.generated.StageListResp(entries, 100, scenario.clock.nowMillis()));
    }

    private static March fixtureStageWaitMarch(String uid, long arriveAt) {
        // A real owned March moves through its actual state machine in the arrival/return fixture.
        return new March("fixture-march-" + uid, uid, Coord.of(1, 1), Coord.of(2, 1), START, arriveAt,
                Map.of("unit_infantry_t1", 1L), List.of(), 1L, 1, March.TargetType.EMPTY, null, March.Action.SCOUT);
    }

    private static long reportedDeaths(BattleResult result) {
        return result.atkDead();
    }

    private static HeroView heroFixture(String id, long power) {
        return new HeroView(id, "夹具武将", HeroRarity.R, 1, 0, 100, 40, 1, 5, 0, 1,
                "main", "主技能", 1, "sub", "副技能", 1, 10, List.of(), null, null, power, null);
    }

    private static UnitView unitFixture(String id, UnitType type, int tier, long available,
                                        long wounded, long training, boolean unlocked) {
        return new UnitView(id, "夹具兵种", type, tier, available, wounded, training,
                training > 0 ? START + DAY : null, training > 0 ? DAY / 1000 : null,
                unlocked, unlocked ? null : "前置未满足", 60, List.of());
    }


    @Test
    @DisplayName("G01 fixture 科技优先策略以十五秒操作预算连续完成真实队列")
    void fixturePriorityResearchRepeatsWithinOperationBudget() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("fixture-attack", TechEffectAttr.UNIT_ATTACK, 2, 13));

        fixture.scenario.researchWithinBudget(fixture.account, START + 30_000L);

        assertThat(fixture.requestTimes).containsExactly(START, START + 15_000L);
        assertThat(fixture.levels).containsEntry("fixture-attack", 2);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 30_000L);
        assertThat(fixture.account.accepted.getOrDefault("tech", 0L)).isEqualTo(2L);
        assertThat(fixture.account.observed.getOrDefault("tech", 0L)).isEqualTo(2L);
        assertThat(fixture.account.declaredCosts.get("tech")).isEqualTo(Map.of("IRON", 200L, "GRAIN", 100L));
        assertThat(fixture.balance("IRON")).isEqualTo(1_400L);
        assertThat(fixture.balance("GRAIN")).isEqualTo(700L);
    }

    @Test
    @DisplayName("G01 fixture 长于操作的真实研究队列须等到完成再重复")
    void fixturePriorityResearchWaitsForLongerRealQueue() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 2, 17));

        fixture.scenario.researchWithinBudget(fixture.account, START + 34_000L);

        assertThat(fixture.requestTimes).containsExactly(START, START + 17_000L);
        assertThat(fixture.levels).containsEntry("attack", 2);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 34_000L);
        assertThat(fixture.account.observed.getOrDefault("tech", 0L)).isEqualTo(2L);
    }

    @Test
    @DisplayName("G01 fixture 同级可研项按训练攻击防御医院顺序选择")
    void fixturePriorityResearchPrefersDeclaredMilitaryEffects() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("a-agriculture", TechEffectAttr.GRAIN_OUTPUT, 1, 1),
                new ResearchSpec("b-attack", TechEffectAttr.UNIT_ATTACK, 1, 1),
                new ResearchSpec("c-defense", TechEffectAttr.UNIT_DEFENSE, 1, 1),
                new ResearchSpec("d-hospital", TechEffectAttr.HOSPITAL_CAPACITY, 1, 1),
                new ResearchSpec("z-training", TechEffectAttr.TRAIN_SPEED, 1, 1));

        fixture.scenario.researchWithinBudget(fixture.account, START + 60_000L);

        assertThat(fixture.requestIds).containsExactly("z-training", "b-attack", "c-defense", "d-hospital");
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 60_000L);
        assertThat(fixture.levels.getOrDefault("a-agriculture", 0)).isZero();
    }

    @Test
    @DisplayName("G01 fixture 优先集合内部先补低等级再比较声明顺序")
    void fixturePriorityResearchBalancesLowerLevelWithinPreferredEffects() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("training", TechEffectAttr.TRAIN_SPEED, 2, 1),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 1, 1));
        fixture.levels.put("training", 1);

        fixture.scenario.researchWithinBudget(fixture.account, START + 30_000L);

        assertThat(fixture.requestIds).containsExactly("attack", "training");
    }

    @Test
    @DisplayName("G01 fixture 剩十四秒时不得发起科技写请求")
    void fixturePriorityResearchRequiresCompleteInteractionWindow() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 2, 1));

        fixture.scenario.researchWithinBudget(fixture.account, START + 14_000L);

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
        assertThat(fixture.balance("IRON")).isEqualTo(1_600L);
    }

    @Test
    @DisplayName("G01 fixture 长研究只计真实操作并保留跨会话队列")
    void fixturePriorityResearchRetainsQueueBeyondDeadline() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 2, 90));

        fixture.scenario.researchWithinBudget(fixture.account, START + 30_000L);

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 15_000L);
        assertThat(fixture.queueTechId).isEqualTo("attack");
        assertThat(fixture.queueFinishAt).isEqualTo(START + 90_000L);
        assertThat(fixture.levels.getOrDefault("attack", 0)).isZero();
        assertThat(fixture.account.accepted.getOrDefault("tech", 0L)).isEqualTo(1L);
        assertThat(fixture.account.observed.getOrDefault("tech", 0L)).isZero();
        assertThat(fixture.balance("IRON")).isEqualTo(1_500L);
    }

    @Test
    @DisplayName("G01 fixture 截止点完成研究后不再追加写请求")
    void fixturePriorityResearchCompletesExactlyAtDeadline() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 2, 15));

        fixture.scenario.researchWithinBudget(fixture.account, START + 15_000L);

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.levels).containsEntry("attack", 1);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 15_000L);
        assertThat(fixture.account.observed.getOrDefault("tech", 0L)).isEqualTo(1L);
    }

    @Test
    @DisplayName("G01 fixture 每次研究后重读余额学院与等级门槛")
    void fixturePriorityResearchRechecksProductionBlockers() {
        for (TechBlockReason reason : List.of(TechBlockReason.RESOURCE_LOW,
                TechBlockReason.ACADEMY_LOW, TechBlockReason.MAX_LEVEL)) {
            ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                    new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 100, 13));
            fixture.blockAfterRequests = 1;
            fixture.nextBlockedReason = reason;

            fixture.scenario.researchWithinBudget(fixture.account, START + 60_000L);

            assertThat(fixture.requestTimes).as(reason.name()).containsExactly(START);
            assertThat(fixture.scenario.clock.nowMillis()).as(reason.name()).isEqualTo(START + 15_000L);
            assertThat(fixture.balance("IRON")).as(reason.name()).isEqualTo(1_500L);
            assertThat(fixture.account.observed.getOrDefault("tech", 0L)).isEqualTo(1L);
        }
    }

    @Test
    @DisplayName("G01 fixture 科技连续研究不得超过声明的每会话八次")
    void fixturePriorityResearchStopsAtDeclaredRequestLimit() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 100, 1));

        fixture.scenario.researchWithinBudget(fixture.account, START + 300_000L);
        fixture.scenario.researchWithinBudget(fixture.account, START + 300_000L);

        assertThat(fixture.requestTimes).hasSize(MAX_PRIORITY_RESEARCH_REQUESTS_PER_SESSION);
        assertThat(fixture.levels).containsEntry("attack", MAX_PRIORITY_RESEARCH_REQUESTS_PER_SESSION);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 120_000L);
        assertThat(fixture.balance("IRON")).isEqualTo(800L);
        assertThat(fixture.balance("GRAIN")).isEqualTo(400L);
    }

    @Test
    @DisplayName("G01 fixture 第一笔扣费后余额不足不得再次请求")
    void fixturePriorityResearchStopsWhenWalletCannotFundNextQueue() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 100, 1));
        fixture.putBalance("IRON", 150L);

        fixture.scenario.researchWithinBudget(fixture.account, START + 60_000L);

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.balance("IRON")).isEqualTo(50L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 15_000L);
        assertThat(fixture.account.observed.getOrDefault("tech", 0L)).isEqualTo(1L);
    }

    @Test
    @DisplayName("G01 fixture 优先项均被生产门槛阻挡时沿用普通候选顺序")
    void fixturePriorityResearchFallsBackWhenPreferredEffectsAreBlocked() {
        ResearchFixture fixture = fixtureResearch(STRATEGIES.get(6),
                new ResearchSpec("agriculture", TechEffectAttr.GRAIN_OUTPUT, 1, 1),
                new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 0, 1));

        fixture.scenario.researchWithinBudget(fixture.account, START + 15_000L);

        assertThat(fixture.requestIds).containsExactly("agriculture");
    }

    @Test
    @DisplayName("G01 fixture 原策略保持每会话单次研究路径")
    void fixtureLegacyResearchKeepsSingleRequestBehavior() {
        for (int slot = 0; slot < 6; slot++) {
            ResearchFixture fixture = fixtureResearch(STRATEGIES.get(slot),
                    new ResearchSpec("attack", TechEffectAttr.UNIT_ATTACK, 2, 13));

            fixture.scenario.researchWithinBudget(fixture.account, START + 30_000L);

            assertThat(fixture.requestTimes).as(fixture.account.strategy.name()).containsExactly(START);
            assertThat(fixture.levels).containsEntry("attack", 1);
            assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 13_000L);
            assertThat(fixture.balance("IRON")).isEqualTo(1_500L);
        }
    }

    @Test
    @DisplayName("G01 fixture 原六档起点仍为零至二十小时")
    void fixtureStrategySchedulePreservesLegacyOffsets() {
        for (int slot = 0; slot < 6; slot++) {
            assertThat(sessionOffsetMillis(STRATEGIES.get(slot)))
                    .isEqualTo(Duration.ofHours(slot * 4L).toMillis());
        }
        assertThat(STRATEGIES.get(6).name()).isEqualTo(PRIORITY_RESEARCH_STRATEGY);
        assertThat(sessionOffsetMillis(STRATEGIES.get(6))).isEqualTo(Duration.ofHours(22).toMillis());
    }

    @Test
    @DisplayName("G01 fixture 原六档实验定义逐字段保持一致")
    void fixtureStrategySchedulePreservesLegacyDefinitions() {
        assertThat(STRATEGIES.subList(0, 6)).containsExactly(
                new Strategy("new-login", Set.of(), 5, 1, 0, 0, 0, false, false),
                new Strategy("casual-pve", Set.of(DayOfWeek.MONDAY, DayOfWeek.WEDNESDAY,
                        DayOfWeek.FRIDAY, DayOfWeek.SUNDAY), 20, 5, 80, 3, 1, false, false),
                new Strategy("daily-active", Set.of(), 60, 10, 200, 5, 3, false, false),
                new Strategy("squad-active", Set.of(), 90, 12, 400, 8, 3, true, true),
                new Strategy("mature-target", Set.of(), 120, 20, 800, 40, 3, true, true),
                new Strategy("mature-earned-growth", Set.of(), 120, 20, 800, 40, 3, true, true));
    }

    @Test
    @DisplayName("G01 fixture 七档会话在全部里程碑日内保持不交叠与单调")
    void fixtureStrategyScheduleKeepsMilestonesInsideExperimentDay() {
        for (int milestone : List.of(1, 7, 30, 90, 180)) {
            long previousEnd = START + (milestone - 1L) * DAY;
            for (Strategy strategy : STRATEGIES) {
                long start = sessionStart(strategy, milestone);
                long end = start + Duration.ofMinutes(strategy.minutes()).toMillis();
                assertThat(start).as(strategy.name() + " starts after the preceding session").isGreaterThanOrEqualTo(previousEnd);
                assertThat(end).as(strategy.name() + " remains inside the declared experiment day")
                        .isLessThanOrEqualTo(START + milestone * DAY);
                previousEnd = end;
            }
            assertThat(sessionStart(STRATEGIES.get(0), milestone + 1)).isGreaterThanOrEqualTo(previousEnd);
            assertThat(expectedSessions(STRATEGIES.get(6), milestone)).isEqualTo(milestone);
        }
        assertThat(Instant.ofEpochMilli(sessionStart(STRATEGIES.get(6), 1)).atZone(BUSINESS_ZONE).getHour())
                .as("START is 04:00 local, so the 22-hour offset starts at 02:00 on the following local date").isEqualTo(2);
        assertThat(STRATEGIES.stream().mapToInt(strategy -> expectedSessions(strategy, 7)).sum()).isEqualTo(46);
        assertThat(STRATEGIES.stream().mapToInt(strategy -> expectedSessions(strategy, 180)).sum()).isEqualTo(1_183);
    }

    private ResearchFixture fixtureResearch(Strategy strategy, ResearchSpec... specs) {
        return new ResearchFixture(fixtureSchedulingScenario(), strategy, List.of(specs));
    }

    private record ResearchSpec(String id, TechEffectAttr effect, int maxLevel, long durationSeconds) { }

    private static final class ResearchFixture {
        private final G01ProductionReachabilityTest scenario;
        private final Account account;
        private final PlayerSave wallet;
        private final List<ResearchSpec> specs;
        private final Map<String, Integer> levels = new LinkedHashMap<>();
        private final List<Long> requestTimes = new ArrayList<>();
        private final List<String> requestIds = new ArrayList<>();
        private String queueTechId;
        private long queueStartedAt;
        private long queueFinishAt;
        private int queueTargetLevel;
        private int blockAfterRequests = Integer.MAX_VALUE;
        private TechBlockReason nextBlockedReason = TechBlockReason.NONE;

        private ResearchFixture(G01ProductionReachabilityTest scenario, Strategy strategy, List<ResearchSpec> specs) {
            this.scenario = scenario;
            this.account = new Account(strategy, "fixture-priority-research", "fixture-device");
            this.specs = specs;
            this.wallet = PlayerSave.createNew(account.uid, "fixture-device", "科技调度夹具", 0,
                    scenario.clock.nowMillis(), 1,
                    Map.of("IRON", new com.ironoath.core.player.PlayerResourceState(
                                    1_600L, 1_600L, 0L, 0L, scenario.clock.nowMillis()),
                            "GRAIN", new com.ironoath.core.player.PlayerResourceState(
                                    800L, 1_600L, 0L, 0L, scenario.clock.nowMillis())),
                    com.ironoath.core.player.PlayerPower.zero(), null);
            scenario.tech = org.mockito.Mockito.mock(TechAppService.class);
            org.mockito.Mockito.when(scenario.players.findByPlayerId(account.uid)).thenReturn(java.util.Optional.of(wallet));
            org.mockito.Mockito.when(scenario.tech.list(account.uid)).thenAnswer(invocation -> list());
            org.mockito.Mockito.when(scenario.tech.research(org.mockito.ArgumentMatchers.eq(account.uid),
                    org.mockito.ArgumentMatchers.any(TechResearchReq.class)))
                    .thenAnswer(invocation -> research(invocation.getArgument(1)));
        }

        private long balance(String resource) {
            return wallet.resources().get(resource).current();
        }

        private void putBalance(String resource, long value) {
            wallet.putResource(resource, new com.ironoath.core.player.PlayerResourceState(
                    value, 1_600L, 0L, 0L, scenario.clock.nowMillis()));
        }

        private TechListView list() {
            long now = scenario.clock.nowMillis();
            if (queueTechId != null && queueFinishAt <= now) {
                levels.put(queueTechId, queueTargetLevel);
                queueTechId = null;
            }
            List<TechView> rows = new ArrayList<>();
            for (ResearchSpec spec : specs) {
                int level = levels.getOrDefault(spec.id(), 0);
                TechBlockReason reason = TechBlockReason.NONE;
                if (queueTechId != null) reason = TechBlockReason.QUEUE_BUSY;
                else if (requestTimes.size() >= blockAfterRequests) reason = nextBlockedReason;
                else if (level >= spec.maxLevel()) reason = TechBlockReason.MAX_LEVEL;
                else if (balance("IRON") < 100L || balance("GRAIN") < 50L) reason = TechBlockReason.RESOURCE_LOW;
                rows.add(new TechView(spec.id(), "夹具科技", TechSchool.MILITARY, spec.effect(), 100L,
                        level, spec.maxLevel(), 1, spec.durationSeconds(), cost(),
                        spec.id().equals(queueTechId), reason == TechBlockReason.NONE, reason));
            }
            TechQueueView queue = queueTechId == null ? new TechQueueView(null, null, 0L, 0L, 0L)
                    : new TechQueueView(queueTechId, queueFinishAt, queueStartedAt,
                            (queueFinishAt - queueStartedAt) / 1_000L,
                            Math.max(0L, (queueFinishAt - now + 999L) / 1_000L));
            return new TechListView(rows, queue, 10, now);
        }

        private TechResearchResp research(TechResearchReq request) {
            TechView selected = list().techs().stream().filter(row -> row.techId().equals(request.techId()))
                    .findFirst().orElseThrow();
            assertThat(selected.canResearch()).as("fixture rejects writes through real list gates").isTrue();
            requestTimes.add(scenario.clock.nowMillis());
            requestIds.add(request.techId());
            putBalance("IRON", balance("IRON") - 100L);
            putBalance("GRAIN", balance("GRAIN") - 50L);
            queueTechId = request.techId();
            queueStartedAt = scenario.clock.nowMillis();
            queueFinishAt = queueStartedAt + selected.nextTimeSec() * 1_000L;
            queueTargetLevel = selected.level() + 1;
            return new TechResearchResp(queueTechId, queueTargetLevel, queueFinishAt, cost(), selected.nextTimeSec());
        }

        private List<ResourceAmount> cost() {
            return List.of(new ResourceAmount(ResourceType.IRON, 100L), new ResourceAmount(ResourceType.GRAIN, 50L));
        }
    }

    @Test
    @DisplayName("G01 fixture 原七档对照不自动合并有限余额成长策略")
    void fixtureOriginalPolicyKeepsEarnedCapabilitiesSeparate() {
        G01ProductionReachabilityTest control = new G01ProductionReachabilityTest();
        assertThat(control.usesTechEarnedPolicy()).isFalse();
        assertThat(control.observationDays()).isEqualTo(180);
        assertThat(control.earnedGrowth(new Account(STRATEGIES.get(5), "fixture-earned-control", "fixture-device"))).isTrue();
        assertThat(control.earnedGrowth(new Account(STRATEGIES.get(6), "fixture-tech-control", "fixture-device"))).isFalse();
    }

    @Test
    @DisplayName("G01 fixture 独立组合档仅为科技优先策略接入既有有限余额能力")
    void fixtureCombinedPolicyOnlyExtendsPriorityResearchAccount() {
        G01ProductionReachabilityTest combined = new G01ProductionReachabilityTest() {
            @Override
            boolean usesTechEarnedPolicy() {
                return true;
            }
        };
        for (int slot = 0; slot < STRATEGIES.size(); slot++) {
            Account account = new Account(STRATEGIES.get(slot), "fixture-combined-" + slot, "fixture-device");
            assertThat(combined.earnedGrowth(account)).isEqualTo(slot == 5 || slot == 6);
        }
        assertThat(combined.policyVariant()).isEqualTo("tech-earned-seven-day-v1");
    }

    @Test
    @DisplayName("G01 fixture 七日组合专项固定严格目标与截止，原B09入口继续180日")
    void fixtureSevenDayVariantKeepsStrictGoalAndOriginalB09Defaults() {
        G01ProductionReachabilityTest combined = new B09TechEarnedSevenDayReachabilityIT();
        assertThat(combined.requiresSevenDayStageGoal()).isTrue();
        assertThat(combined.usesTechEarnedPolicy()).isTrue();
        assertThat(combined.observationDays()).isEqualTo(7);
        G01ProductionReachabilityTest original = new B09SevenDayReachabilityIT();
        assertThat(original.requiresSevenDayStageGoal()).isTrue();
        assertThat(original.usesTechEarnedPolicy()).isFalse();
        assertThat(original.observationDays()).isEqualTo(180);
    }

    @Test
    @DisplayName("G01 fixture 治疗恢复仅由独立七日入口为科技优先档启用")
    void fixtureStageTreatmentHasIndependentPolicySwitch() {
        G01ProductionReachabilityTest control = new G01ProductionReachabilityTest();
        G01ProductionReachabilityTest combined = new B09TechEarnedSevenDayReachabilityIT();
        G01ProductionReachabilityTest recovery = new B09TechEarnedTreatmentSevenDayReachabilityIT();
        assertThat(control.usesStageTreatmentRecovery()).isFalse();
        assertThat(combined.usesStageTreatmentRecovery()).isFalse();
        assertThat(combined.policyVariant()).isEqualTo("tech-earned-seven-day-v1");
        assertThat(recovery.requiresSevenDayStageGoal()).isTrue();
        assertThat(recovery.usesTechEarnedPolicy()).isTrue();
        assertThat(recovery.usesStageTreatmentRecovery()).isTrue();
        assertThat(recovery.observationDays()).isEqualTo(7);
        assertThat(recovery.policyVariant()).isEqualTo("tech-earned-treatment-seven-day-v1");
        for (int slot = 0; slot < STRATEGIES.size(); slot++) {
            Account account = new Account(STRATEGIES.get(slot), "fixture-treatment-policy-" + slot, "fixture-device");
            assertThat(recovery.stageTreatmentRecoveryEnabled(account)).isEqualTo(slot == 6);
        }
    }

    @Test
    @DisplayName("G01 fixture 单名合法伤兵即时治疗实扣铁粮并保留一次失败关递延")
    void fixtureStageTreatmentRecoversSmallWoundsWithExactDebit() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.challengeTimes).containsExactly(START + GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.balance("IRON")).isEqualTo(99_991L);
        assertThat(fixture.balance("GRAIN")).isEqualTo(99_994L);
        assertThat(fixture.account.declaredCosts.get("treat")).isEqualTo(Map.of("IRON", 9L, "GRAIN", 6L));
        assertThat(fixture.account.growthActions).isEqualTo(1);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + Duration.ofSeconds(30).toMillis());
        assertThat(fixture.challengeTimes).as("failed stage stays deferred in the same window").hasSize(1);
    }

    @Test
    @DisplayName("G01 fixture 无伤兵时不下治疗单且不推进时间")
    void fixtureStageTreatmentSkipsEmptyHospital() {
        TreatmentFixture fixture = fixtureStageTreatment(0L);

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.challengeTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 不符合本关兵种限制的伤兵不触发治疗")
    void fixtureStageTreatmentSkipsIllegalWoundKind() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);

        boolean recovered = fixture.recover(StageUnitRule.CAVALRY_ONLY,
                START + Duration.ofSeconds(60).toMillis(), new LinkedHashSet<>());

        assertThat(recovered).isFalse();
        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 零部署上限或零目标兵数均不做无收益治疗")
    void fixtureStageTreatmentSkipsZeroDeploymentCapacity() {
        TreatmentFixture noCap = fixtureStageTreatment(1L);
        noCap.troopCap = 0L;
        TreatmentFixture noTarget = fixtureStageTreatment(1L, 0L);

        for (TreatmentFixture fixture : List.of(noCap, noTarget)) {
            assertThat(fixture.recover(StageUnitRule.NONE,
                    START + Duration.ofSeconds(60).toMillis(), new LinkedHashSet<>())).isFalse();
            assertThat(fixture.requestTimes).isEmpty();
            assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
        }
    }

    @Test
    @DisplayName("G01 fixture 治疗操作和挑战共需三十秒且截止等号可执行")
    void fixtureStageTreatmentRetainsExactChallengeReserve() {
        TreatmentFixture tooTight = fixtureStageTreatment(1L);
        TreatmentFixture exact = fixtureStageTreatment(1L);

        tooTight.scenario.challengeStagesWithinBudget(tooTight.account, START + Duration.ofSeconds(29).toMillis());
        exact.scenario.challengeStagesWithinBudget(exact.account, START + Duration.ofSeconds(30).toMillis());

        assertThat(tooTight.requestTimes).isEmpty();
        assertThat(tooTight.challengeTimes).isEmpty();
        assertThat(tooTight.scenario.clock.nowMillis()).isEqualTo(START);
        assertThat(exact.requestTimes).containsExactly(START);
        assertThat(exact.challengeTimes).containsExactly(START + GROWTH_INTERACTION_MILLIS);
        assertThat(exact.scenario.clock.nowMillis()).isEqualTo(START + Duration.ofSeconds(30).toMillis());
    }

    @Test
    @DisplayName("G01 fixture 五百五十五秒窗口拒绝二百三十名全院伤兵")
    void fixtureStageTreatmentSkipsOversizedHospitalForRemainingWindow() {
        TreatmentFixture fixture = fixtureStageTreatment(230L);

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(555).toMillis());

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.challengeTimes).isEmpty();
        assertThat(fixture.balance("IRON")).isEqualTo(100_000L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 已有治疗晚于挑战预留边界时不越界等候")
    void fixtureStageTreatmentSkipsExistingQueueBeyondReserve() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.finishAt = START + Duration.ofSeconds(46).toMillis();

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.challengeTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
        assertThat(fixture.finishAt).isEqualTo(START + Duration.ofSeconds(46).toMillis());
    }

    @Test
    @DisplayName("G01 fixture 十六次写预算耗尽仍可等候已有真实治疗队列")
    void fixtureStageTreatmentWaitsExistingQueueWithoutNewWriteBudget() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.account.growthActions = MAX_GROWTH_ACTIONS_PER_SESSION;
        fixture.finishAt = START + Duration.ofSeconds(45).toMillis();

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.challengeTimes).containsExactly(START + Duration.ofSeconds(45).toMillis());
        assertThat(fixture.account.growthActions).isEqualTo(MAX_GROWTH_ACTIONS_PER_SESSION);
        assertThat(fixture.balance("IRON")).isEqualTo(100_000L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + Duration.ofSeconds(60).toMillis());
    }

    @Test
    @DisplayName("G01 fixture 十六次写预算耗尽不再新建治疗队列")
    void fixtureStageTreatmentHonorsExhaustedNewWriteBudget() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.account.growthActions = MAX_GROWTH_ACTIONS_PER_SESSION;

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.challengeTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 实际铁不足时不请求且无关木材变化不重开同签名")
    void fixtureStageTreatmentSkipsInsufficientActualCostBalances() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.putBalance("IRON", 8L);
        Set<String> attempted = new LinkedHashSet<>();

        assertThat(fixture.recover(StageUnitRule.NONE, START + Duration.ofSeconds(60).toMillis(), attempted)).isFalse();
        fixture.putBalance("WOOD", 999L);
        assertThat(fixture.recover(StageUnitRule.NONE, START + Duration.ofSeconds(60).toMillis(), attempted)).isFalse();

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(attempted).hasSize(1);
        assertThat(fixture.balance("IRON")).isEqualTo(8L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 资源拒绝同伤兵余额签名最多请求一次且不保留扣费")
    void fixtureStageTreatmentBoundsRepeatedResourceRejection() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.rejectResources = true;
        Set<String> attempted = new LinkedHashSet<>();

        assertThat(fixture.recover(StageUnitRule.NONE, START + Duration.ofSeconds(60).toMillis(), attempted)).isFalse();
        assertThat(fixture.recover(StageUnitRule.NONE, START + Duration.ofSeconds(60).toMillis(), attempted)).isFalse();

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(attempted).hasSize(1);
        assertThat(fixture.account.growthActions).isEqualTo(1);
        assertThat(fixture.balance("IRON")).isEqualTo(100_000L);
        assertThat(fixture.balance("GRAIN")).isEqualTo(100_000L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + GROWTH_INTERACTION_MILLIS);
    }

    @Test
    @DisplayName("G01 fixture 已过期未结算时间戳不形成无进展等待")
    void fixtureStageTreatmentRejectsStaleQueueWithoutClockProgress() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.finishAt = START;
        fixture.collectAtDue = false;

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.challengeTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 到期回读没有合法兵时有限退出")
    void fixtureStageTreatmentStopsWhenDueQueueReturnsNoTroops() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.finishAt = START + Duration.ofSeconds(10).toMillis();
        fixture.discardAtDue = true;

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.challengeTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + Duration.ofSeconds(10).toMillis());
    }

    @Test
    @DisplayName("G01 fixture 已接受扣费却无队列无归兵时同伤兵只尝试一次")
    void fixtureStageTreatmentStopsAfterAcceptedButStalledReadback() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.keepWoundsAtDue = true;
        Set<String> attempted = new LinkedHashSet<>();

        assertThat(fixture.recover(StageUnitRule.NONE, START + Duration.ofSeconds(60).toMillis(), attempted)).isFalse();
        assertThat(fixture.recover(StageUnitRule.NONE, START + Duration.ofSeconds(60).toMillis(), attempted)).isFalse();

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.balance("IRON")).isEqualTo(99_991L);
        assertThat(fixture.wounded).isEqualTo(1L);
        assertThat(fixture.finishAt).isNull();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + GROWTH_INTERACTION_MILLIS);
    }

    @Test
    @DisplayName("G01 fixture 治疗回执虚报扣费会在时间推进前被真实余额断言拦下")
    void fixtureStageTreatmentRejectsReceiptWithoutActualWalletDebit() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.applyDebit = false;

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.recover(
                StageUnitRule.NONE, START + Duration.ofSeconds(60).toMillis(), new LinkedHashSet<>()))
                .isInstanceOf(AssertionError.class).hasMessageContaining("exact treatment debit");

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.balance("IRON")).isEqualTo(100_000L);
        assertThat(fixture.account.growthActions).isZero();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 实际治疗回执比预估晚时保留扣费与队列且不越界等待")
    void fixtureStageTreatmentKeepsLateReceiptWithoutCrossingDeadline() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        fixture.receiptDelayMillis = Duration.ofSeconds(60).toMillis();

        fixture.scenario.challengeStagesWithinBudget(fixture.account, START + Duration.ofSeconds(60).toMillis());

        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.challengeTimes).isEmpty();
        assertThat(fixture.balance("IRON")).isEqualTo(99_991L);
        assertThat(fixture.finishAt).isEqualTo(START + Duration.ofSeconds(66).toMillis());
        assertThat(fixture.account.declaredCosts.get("treat")).isEqualTo(Map.of("IRON", 9L, "GRAIN", 6L));
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + GROWTH_INTERACTION_MILLIS);
    }

    @Test
    @DisplayName("G01 fixture 治疗费用先按各兵种舍入再合并并保留零费用资源键")
    void fixtureStageTreatmentRoundsPerUnitBeforeMergingResources() {
        List<UnitView> units = List.of(UnitType.INFANTRY, UnitType.CAVALRY).stream().map(type ->
                new UnitView("fixture-" + type.name(), "夹具兵种", type, 1,
                        0L, 1L, 0L, null, null, true, null, 1L,
                        List.of(new ResourceAmount(ResourceType.IRON, 1L)))).toList();
        var hospital = new com.ironoath.web.dto.generated.HospitalView(800L, 2L, false, null, 0L, 6L, 3_000L);
        ArmyListResp view = new ArmyListResp(units, 800L, 0L, 0L, 0, 1, hospital, null, START);

        assertThat(stageTreatmentCost(view)).isEqualTo(Map.of("IRON", 0L));
    }

    @Test
    @DisplayName("G01 fixture 一次补铁仅由独立七日入口为科技优先档启用")
    void fixtureBoundedTreatmentIronKeepsControlsAndStrictGoal() {
        for (G01ProductionReachabilityTest control : List.of(new G01ProductionReachabilityTest(),
                new B09SevenDayReachabilityIT(), new B09TechEarnedSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentSevenDayReachabilityIT())) {
            assertThat(control.usesBoundedTreatmentIron()).isFalse();
            assertThat(control.supplementTreatmentIronWithinBudget(
                    new Account(STRATEGIES.get(6), "fixture-iron-control", "fixture-device"), null, START)).isFalse();
        }
        G01ProductionReachabilityTest candidate = new B09TechEarnedTreatmentIronSevenDayReachabilityIT();
        assertThat(candidate.requiresSevenDayStageGoal()).isTrue();
        assertThat(candidate.usesTechEarnedPolicy()).isTrue();
        assertThat(candidate.usesStageTreatmentRecovery()).isTrue();
        assertThat(candidate.observationDays()).isEqualTo(7);
        assertThat(candidate.policyVariant()).isEqualTo("tech-earned-treatment-one-iron-seven-day-v1");
        for (int slot = 0; slot < STRATEGIES.size(); slot++) {
            assertThat(candidate.boundedTreatmentIronEnabled(new Account(STRATEGIES.get(slot),
                    "fixture-iron-" + slot, "fixture-device"))).isEqualTo(slot == 6);
        }
    }

    @Test
    @DisplayName("G01 fixture 缺粮或既有铁已足够时一次补箱不读取商店")
    void fixtureBoundedTreatmentIronNeedsSoleIronDeficit() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesBoundedTreatmentIron();
        fixture.scenario.day = 4;
        assertThat(fixture.scenario.supplementTreatmentIronWithinBudget(fixture.account, fixture.view(),
                START + Duration.ofMinutes(30).toMillis())).isFalse();
        fixture.putBalance("IRON", 8L);
        fixture.putBalance("GRAIN", 5L);
        assertThat(fixture.scenario.supplementTreatmentIronWithinBudget(fixture.account, fixture.view(),
                START + Duration.ofMinutes(30).toMillis())).isFalse();
        assertThat(fixture.account.treatmentIronAttempted).isFalse();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 补箱保留两次成长写和原治疗时长的精确预算")
    void fixtureBoundedTreatmentIronRespectsRemainingBudget() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesBoundedTreatmentIron();
        fixture.scenario.day = 4;
        fixture.putBalance("IRON", 8L);
        fixture.account.growthActions = MAX_GROWTH_ACTIONS_PER_SESSION - 1;
        assertThat(fixture.scenario.supplementTreatmentIronWithinBudget(fixture.account, fixture.view(),
                START + Duration.ofMinutes(30).toMillis())).isFalse();
        fixture.account.growthActions = 0;
        assertThat(fixture.scenario.supplementTreatmentIronWithinBudget(fixture.account, fixture.view(),
                START + 2L * GROWTH_INTERACTION_MILLIS + TRAIN_INTERACTION_MILLIS - 1L)).isFalse();
        assertThat(fixture.account.treatmentIronAttempted).isFalse();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 补箱独立开关默认关闭且原一次性购买负控保留")
    void fixtureBoundedTreatmentIronKeepsExistingControls() {
        assertThat(new G01ProductionReachabilityTest().usesBoundedTreatmentIron()).isFalse();
        assertThat(new B09TechEarnedSevenDayReachabilityIT().usesBoundedTreatmentIron()).isFalse();
        assertThat(new B09TechEarnedTreatmentSevenDayReachabilityIT().usesBoundedTreatmentIron()).isFalse();
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        org.mockito.Mockito.doReturn(false).when(fixture.scenario).usesBoundedTreatmentIron();

        assertThat(fixture.supplement(START + Duration.ofMinutes(1).toMillis())).isFalse();
        fixture.scenario.buyNeededIron(fixture.treatment.account);

        org.mockito.Mockito.verifyNoInteractions(fixture.scenario.shop, fixture.scenario.bag);
        assertThat(fixture.treatment.account.ironUsed).isTrue();
        assertThat(fixture.treatment.account.treatmentIronAttempted).isFalse();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(31L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 一次缺铁补箱实扣金币实入包实开箱后按原治疗成本归队")
    void fixtureBoundedTreatmentIronBuysUsesAndTreatsWithExactLedger() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        long deadline = START + Duration.ofMinutes(1).toMillis();

        assertThat(fixture.supplement(deadline)).isTrue();

        assertThat(fixture.purchaseTimes).containsExactly(START);
        assertThat(fixture.useTimes).containsExactly(START + GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.goldDebited).isEqualTo(25L);
        assertThat(fixture.itemsBought).isEqualTo(1L);
        assertThat(fixture.itemsConsumed).isEqualTo(1L);
        assertThat(fixture.ironCredited).isEqualTo(5_000L);
        assertThat(fixture.itemCount()).isZero();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(6L);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(5_008L);
        assertThat(fixture.treatment.account.treatmentIronAttempted).isTrue();
        assertThat(fixture.treatment.account.treatmentIronPurchases).isEqualTo(1);
        assertThat(fixture.treatment.account.ironUsed).isTrue();
        assertThat(fixture.treatment.account.growthActions).isEqualTo(2);
        assertThat(fixture.treatment.requestTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 2L * GROWTH_INTERACTION_MILLIS);

        fixture.scenario.prepareArmy(fixture.treatment.account, deadline);

        assertThat(fixture.treatment.requestTimes).containsExactly(START + 2L * GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(4_999L);
        assertThat(fixture.treatment.balance("GRAIN")).isEqualTo(99_994L);
        assertThat(fixture.treatment.account.declaredCosts.get("treat"))
                .isEqualTo(Map.of("IRON", 9L, "GRAIN", 6L));
        assertThat(fixture.treatment.view().hospital().used()).isZero();
        assertThat(fixture.treatment.available).isEqualTo(1L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 3L * GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.purchaseTimes).hasSize(1);
    }

    @Test
    @DisplayName("G01 fixture 金币不足不能成交且补箱失败不消费时间")
    void fixtureBoundedTreatmentIronRejectsInsufficientGold() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        fixture.treatment.putBalance("GOLD", 24L);

        assertThat(fixture.supplement(START + Duration.ofMinutes(1).toMillis())).isFalse();

        assertThat(fixture.purchaseTimes).isEmpty();
        assertThat(fixture.useTimes).isEmpty();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(24L);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(8L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 七日一次货架尝试跨成长期调用和跨日仍不重开")
    void fixtureBoundedTreatmentIronBoundsAnUnavailableShelfAttempt() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        fixture.rowVisible = false;
        long deadline = START + Duration.ofMinutes(1).toMillis();

        assertThat(fixture.supplement(deadline)).isFalse();
        fixture.rowVisible = true;
        fixture.scenario.day = 5;
        fixture.scenario.clock.advanceTo(START + DAY);
        fixture.treatment.putBalance("GOLD", 100L);
        long nextDeadline = START + DAY + Duration.ofMinutes(1).toMillis();
        fixture.treatment.account.growthDeadline = nextDeadline;
        fixture.scenario.prepareArmy(fixture.treatment.account, nextDeadline);
        assertThat(fixture.supplement(nextDeadline)).isFalse();

        assertThat(fixture.shelfReads).isEqualTo(1);
        assertThat(fixture.treatment.account.treatmentIronAttempted).isTrue();
        assertThat(fixture.purchaseTimes).isEmpty();
        assertThat(fixture.useTimes).isEmpty();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + DAY);
    }

    @Test
    @DisplayName("G01 fixture 已成交的一箱跨日再缺铁时不追加第二箱")
    void fixtureBoundedTreatmentIronKeepsOnePurchaseAcrossDays() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        assertThat(fixture.supplement(START + Duration.ofMinutes(1).toMillis())).isTrue();
        fixture.scenario.day = 5;
        fixture.scenario.clock.advanceTo(START + DAY);
        fixture.treatment.putBalance("GOLD", 100L);
        fixture.treatment.putBalance("IRON", 8L);

        assertThat(fixture.supplement(START + DAY + Duration.ofMinutes(1).toMillis())).isFalse();

        assertThat(fixture.shelfReads).isEqualTo(1);
        assertThat(fixture.purchaseTimes).hasSize(1);
        assertThat(fixture.useTimes).hasSize(1);
        assertThat(fixture.treatment.account.treatmentIronPurchases).isEqualTo(1);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + DAY);
    }

    @Test
    @DisplayName("G01 fixture 补箱回执虚报金币扣款必须被真实账本拦下")
    void fixtureBoundedTreatmentIronRejectsPurchaseReceiptWithoutDebit() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        fixture.applyPurchaseDebit = false;

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.supplement(
                START + Duration.ofMinutes(1).toMillis())).isInstanceOf(AssertionError.class);

        assertThat(fixture.purchaseTimes).hasSize(1);
        assertThat(fixture.goldDebited).isZero();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(31L);
        assertThat(fixture.useTimes).isEmpty();
    }

    @Test
    @DisplayName("G01 fixture 补箱回执虚报道具到账必须被真实背包拦下")
    void fixtureBoundedTreatmentIronRejectsPurchaseReceiptWithoutItem() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        fixture.applyPurchaseDelivery = false;

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.supplement(
                START + Duration.ofMinutes(1).toMillis())).isInstanceOf(AssertionError.class);

        assertThat(fixture.goldDebited).isEqualTo(25L);
        assertThat(fixture.itemsBought).isZero();
        assertThat(fixture.itemCount()).isZero();
        assertThat(fixture.useTimes).isEmpty();
    }

    @Test
    @DisplayName("G01 fixture 开箱回执虚报资源到账必须被真实钱包拦下")
    void fixtureBoundedTreatmentIronRejectsUseReceiptWithoutIron() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        fixture.applyUseCredit = false;

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.supplement(
                START + Duration.ofMinutes(1).toMillis())).isInstanceOf(AssertionError.class);

        assertThat(fixture.goldDebited).isEqualTo(25L);
        assertThat(fixture.itemsBought).isEqualTo(1L);
        assertThat(fixture.itemsConsumed).isEqualTo(1L);
        assertThat(fixture.ironCredited).isZero();
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(8L);
    }

    @Test
    @DisplayName("G01 fixture 成长期治疗 double 只在实际铁粮足额时受理")
    void fixtureBoundedTreatmentIronUsesDynamicTreatmentAffordability() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.scenario.army.treat(
                fixture.treatment.account.uid, new TreatReq(fixture.scenario.rid())))
                .isInstanceOf(BizException.class);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(8L);
        assertThat(fixture.treatment.balance("GRAIN")).isEqualTo(100_000L);

        assertThat(fixture.supplement(START + Duration.ofMinutes(1).toMillis())).isTrue();
        fixture.scenario.army.treat(fixture.treatment.account.uid, new TreatReq(fixture.scenario.rid()));

        assertThat(fixture.treatment.requestTimes).hasSize(2);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(4_999L);
        assertThat(fixture.treatment.balance("GRAIN")).isEqualTo(99_994L);
    }

    @Test
    @DisplayName("G01 fixture 原空商店背包调度夹具默认关闭时先于依赖读取短路")
    void fixtureBoundedTreatmentIronKeepsNullServiceControls() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        assertThat(fixture.scenario.shop).isNull();
        assertThat(fixture.scenario.bag).isNull();
        assertThat(fixture.scenario.stageWallet).isNull();

        assertThat(fixture.scenario.supplementTreatmentIronWithinBudget(fixture.account, null,
                START + Duration.ofMinutes(1).toMillis())).isFalse();

        assertThat(fixture.account.treatmentIronAttempted).isFalse();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 背包满且无同类堆叠时一次补箱不购买")
    void fixtureBoundedTreatmentIronRejectsFullBag() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        fixture.otherUsedSlots = fixture.bagCapacity;

        assertThat(fixture.supplement(START + Duration.ofMinutes(1).toMillis())).isFalse();

        assertThat(fixture.shelfReads).isEqualTo(1);
        assertThat(fixture.treatment.account.treatmentIronAttempted).isTrue();
        assertThat(fixture.purchaseTimes).isEmpty();
        assertThat(fixture.useTimes).isEmpty();
        assertThat(fixture.itemCount()).isZero();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(31L);
        assertThat(fixture.treatment.account.growthActions).isZero();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 整箱资源不足覆盖治疗铁缺口时不购买")
    void fixtureBoundedTreatmentIronRejectsBoxSmallerThanShortfall() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(557L);
        assertThat(557L * 9L - fixture.treatment.balance("IRON")).isEqualTo(5_005L);

        assertThat(fixture.supplement(START + Duration.ofHours(2).toMillis())).isFalse();

        assertThat(fixture.shelfReads).isEqualTo(1);
        assertThat(fixture.treatment.account.treatmentIronAttempted).isTrue();
        assertThat(fixture.purchaseTimes).isEmpty();
        assertThat(fixture.useTimes).isEmpty();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(31L);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(8L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 实际铁仓头寸少于整箱一铁时不购买")
    void fixtureBoundedTreatmentIronRejectsInsufficientIronHeadroom() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(1L);
        fixture.treatment.wallet.putResource("IRON", new com.ironoath.core.player.PlayerResourceState(
                8L, 5_007L, 0L, 0L, START));

        assertThat(fixture.supplement(START + Duration.ofMinutes(1).toMillis())).isFalse();

        assertThat(fixture.shelfReads).isEqualTo(1);
        assertThat(fixture.treatment.account.treatmentIronAttempted).isTrue();
        assertThat(fixture.purchaseTimes).isEmpty();
        assertThat(fixture.useTimes).isEmpty();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(31L);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(8L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture prepareArmy 对缺306铁见证恰好完成买箱开箱原价治疗及归队")
    void fixtureBoundedTreatmentIronPreparesAtExactWitnessDeadline() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(200L);
        fixture.treatment.putBalance("IRON", 1_494L);
        long deadline = START + 2L * GROWTH_INTERACTION_MILLIS + 200L * 6_000L;
        fixture.treatment.account.growthDeadline = deadline;

        fixture.scenario.prepareArmy(fixture.treatment.account, deadline);

        assertThat(fixture.purchaseTimes).containsExactly(START);
        assertThat(fixture.useTimes).containsExactly(START + GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.treatment.requestTimes).containsExactly(START + 2L * GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.goldDebited).isEqualTo(25L);
        assertThat(fixture.itemsBought).isEqualTo(1L);
        assertThat(fixture.itemsConsumed).isEqualTo(1L);
        assertThat(fixture.ironCredited).isEqualTo(5_000L);
        assertThat(fixture.itemCount()).isZero();
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(6L);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(4_694L);
        assertThat(fixture.treatment.balance("GRAIN")).isEqualTo(98_800L);
        assertThat(fixture.treatment.account.declaredCosts.get("treat"))
                .isEqualTo(Map.of("IRON", 1_800L, "GRAIN", 1_200L));
        assertThat(fixture.treatment.account.treatmentIronPurchases).isEqualTo(1);
        assertThat(fixture.treatment.account.growthActions).isEqualTo(2);
        assertThat(fixture.treatment.view().hospital().used()).isZero();
        assertThat(fixture.treatment.available).isEqualTo(200L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(deadline);
    }

    @Test
    @DisplayName("G01 fixture prepareArmy 的缺306铁见证差一毫秒不碰商店")
    void fixtureBoundedTreatmentIronRejectsWitnessDeadlineMinusOneMillis() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(200L);
        fixture.treatment.putBalance("IRON", 1_494L);
        long deadline = START + 2L * GROWTH_INTERACTION_MILLIS + 200L * 6_000L - 1L;
        fixture.treatment.account.growthDeadline = deadline;

        fixture.scenario.prepareArmy(fixture.treatment.account, deadline);

        org.mockito.Mockito.verifyNoInteractions(fixture.scenario.shop, fixture.scenario.bag);
        assertThat(fixture.purchaseTimes).isEmpty();
        assertThat(fixture.useTimes).isEmpty();
        assertThat(fixture.treatment.requestTimes).containsExactly(START);
        assertThat(fixture.treatment.balance("GOLD")).isEqualTo(31L);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(1_494L);
        assertThat(fixture.treatment.balance("GRAIN")).isEqualTo(100_000L);
        assertThat(fixture.treatment.account.treatmentIronAttempted).isFalse();
        assertThat(fixture.treatment.account.growthActions).isZero();
        assertThat(fixture.treatment.view().hospital().used()).isEqualTo(200L);
        assertThat(fixture.treatment.available).isZero();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture prepareArmy 补箱后虚报治疗扣款由真实钱包断言拦下")
    void fixtureBoundedTreatmentIronRejectsTreatmentReceiptWithoutDebit() {
        BoundedTreatmentIronFixture fixture = fixtureBoundedTreatmentIron(200L);
        fixture.treatment.putBalance("IRON", 1_494L);
        fixture.treatment.applyDebit = false;
        long deadline = START + 2L * GROWTH_INTERACTION_MILLIS + 200L * 6_000L;
        fixture.treatment.account.growthDeadline = deadline;

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.scenario.prepareArmy(
                fixture.treatment.account, deadline)).isInstanceOf(AssertionError.class);

        assertThat(fixture.purchaseTimes).containsExactly(START);
        assertThat(fixture.useTimes).containsExactly(START + GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.treatment.requestTimes).containsExactly(START + 2L * GROWTH_INTERACTION_MILLIS);
        assertThat(fixture.goldDebited).isEqualTo(25L);
        assertThat(fixture.treatment.balance("IRON")).isEqualTo(6_494L);
        assertThat(fixture.treatment.balance("GRAIN")).isEqualTo(100_000L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START + 2L * GROWTH_INTERACTION_MILLIS);
    }

    @Test
    @DisplayName("G01 fixture 离线训练只由独立七日入口为第七档启用并保留严格目标")
    void fixtureOfflineTrainingKeepsControlsAndStrictGoal() {
        for (G01ProductionReachabilityTest control : List.of(new G01ProductionReachabilityTest(),
                new B09SevenDayReachabilityIT(), new B09TechEarnedSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronSevenDayReachabilityIT())) {
            assertThat(control.usesOfflineTraining()).isFalse();
        }
        G01ProductionReachabilityTest candidate = new B09TechEarnedTreatmentIronOfflineTrainingSevenDayReachabilityIT();
        assertThat(candidate.requiresSevenDayStageGoal()).isTrue();
        assertThat(candidate.usesTechEarnedPolicy()).isTrue();
        assertThat(candidate.usesStageTreatmentRecovery()).isTrue();
        assertThat(candidate.usesBoundedTreatmentIron()).isTrue();
        assertThat(candidate.usesOfflineTraining()).isTrue();
        assertThat(candidate.observationDays()).isEqualTo(7);
        assertThat(candidate.policyVariant()).isEqualTo("tech-earned-treatment-one-iron-offline-training-seven-day-v1");
        for (int slot = 0; slot < STRATEGIES.size(); slot++) {
            assertThat(candidate.offlineTrainingEnabled(new Account(STRATEGIES.get(slot),
                    "fixture-offline-policy-" + slot, "fixture-device"))).isEqualTo(slot == 6);
        }
        assertThat(new G01ProductionReachabilityTest().observationDays()).isEqualTo(180);
        assertThat(new B09SevenDayReachabilityIT().observationDays()).isEqualTo(180);
    }

    @Test
    @DisplayName("G01 fixture 末批158兵实扣4740铁3160粮且到期前不进入可部署兵")
    void fixtureOfflineTrainingUsesWitnessBalanceAndRealQueueSettlement() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        long requestAt = fixture.scenario.clock.nowMillis();
        long nextSession = sessionStart(fixture.account.strategy, 2);

        fixture.prepare(30_000L);

        assertThat(fixture.requestTimes).containsExactly(requestAt);
        assertThat(fixture.requestCounts).containsExactly(158L);
        assertThat(fixture.balance("IRON")).isEqualTo(19L);
        assertThat(fixture.balance("GRAIN")).isEqualTo(12_227L);
        assertThat(fixture.account.declaredCosts.get("train")).isEqualTo(Map.of("IRON", 4_740L, "GRAIN", 3_160L));
        assertThat(fixture.state.totalTroops()).isEqualTo(75L);
        assertThat(fixture.state.totalTraining()).isEqualTo(158L);
        assertThat(selectMarchUnits(fixture.view().units(), 400L).stream().mapToLong(MarchUnit::count).sum())
                .isEqualTo(75L);
        assertThat(fixture.state.queue().get(OfflineTrainingFixture.UNIT).finishAt())
                .isEqualTo(requestAt + 9_480_000L).isLessThanOrEqualTo(nextSession);
        assertThat(fixture.account.trainingBatches).isEqualTo(1);
        assertThat(fixture.account.growthActions).isZero();
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(requestAt + TRAIN_INTERACTION_MILLIS);
        fixture.scenario.prepareArmy(fixture.account, requestAt + 30_000L);
        assertThat(fixture.requestCounts).as("one terminal request in the original session").containsExactly(158L);

        fixture.scenario.clock.advanceTo(nextSession);
        assertThat(fixture.view().troopsInUse()).isEqualTo(233L);
        assertThat(fixture.state.totalTraining()).isZero();
    }

    @Test
    @DisplayName("G01 fixture 医院和行军不占生产训练容量且训练兵到期前不可部署")
    void fixtureOfflineTrainingUsesAvailableCapacityWithoutDeployingWoundedOrMarchingUnits() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixture.troopCap = 200L;
        fixture.state.admitWounded(Map.of(OfflineTrainingFixture.UNIT, 60L), 800L);
        fixture.state.startTreatment(2L * DAY / 1_000L, Map.of(), fixture.scenario.clock.nowMillis());
        long now = fixture.scenario.clock.nowMillis();
        March marching = new March("fixture-offline-march", fixture.account.uid, Coord.of(1, 1), Coord.of(2, 1),
                now, now + DAY, Map.of(OfflineTrainingFixture.UNIT, 20L), List.of(), 20L, 1,
                March.TargetType.EMPTY, null, March.Action.SCOUT);
        org.mockito.Mockito.when(fixture.scenario.marches.findByPlayerId(fixture.account.uid)).thenReturn(List.of(marching));

        fixture.prepare(30_000L);

        assertThat(fixture.requestCounts).containsExactly(125L);
        assertThat(fixture.state.totalTroops() + fixture.state.totalTraining()).isEqualTo(200L);
        ArmyListResp view = fixture.view();
        assertThat(view.units().get(0).count()).isEqualTo(75L);
        assertThat(view.units().get(0).wounded()).isEqualTo(60L);
        assertThat(view.units().get(0).training()).isEqualTo(125L);
        assertThat(selectMarchUnits(view.units(), 400L).stream().mapToLong(MarchUnit::count).sum()).isEqualTo(75L);
        assertThat(fixture.scenario.accountedTroops(fixture.account)).isEqualTo(280L);
    }

    @Test
    @DisplayName("G01 fixture 已在训兵扣减生产容量并保留实际队列槽位门槛")
    void fixtureOfflineTrainingCountsExistingTrainingInCapacity() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixture.troopCap = 200L;
        fixture.queueSlotsMax = 2;
        fixture.state.train("unit_cavalry_t1", 35L, 60L, 0L, 2, 200L, 100_000L,
                fixture.scenario.clock.nowMillis());

        fixture.prepare(30_000L);

        assertThat(fixture.requestCounts).containsExactly(90L);
        assertThat(fixture.state.totalTroops() + fixture.state.totalTraining()).isEqualTo(200L);
        assertThat(fixture.state.usedSlots()).isEqualTo(2);
    }

    @Test
    @DisplayName("G01 fixture 末批同时遵从粮余额和生产单批上限")
    void fixtureOfflineTrainingRespectsGrainAndConfiguredBatchMaximum() {
        OfflineTrainingFixture grainLimited = fixtureOfflineTraining();
        grainLimited.putBalance("GRAIN", 999L);
        grainLimited.prepare(30_000L);
        assertThat(grainLimited.requestCounts).containsExactly(49L);
        assertThat(grainLimited.balance("GRAIN")).isEqualTo(19L);
        assertThat(grainLimited.balance("IRON")).isEqualTo(3_289L);

        OfflineTrainingFixture batchLimited = fixtureOfflineTraining();
        batchLimited.batchMax = 7L;
        batchLimited.prepare(30_000L);
        assertThat(batchLimited.requestCounts).containsExactly(7L);
        assertThat(batchLimited.balance("IRON")).isEqualTo(4_549L);
        assertThat(batchLimited.balance("GRAIN")).isEqualTo(15_247L);
    }

    @Test
    @DisplayName("G01 fixture 次日会话完成时刻精确可用且差一毫秒不借时")
    void fixtureOfflineTrainingUsesExactNextSessionBoundary() {
        OfflineTrainingFixture exact = fixtureOfflineTraining();
        exact.perUnitSeconds = DAY / 1_000L;
        exact.prepare(30_000L);
        assertThat(exact.requestCounts).containsExactly(1L);
        assertThat(exact.state.queue().get(OfflineTrainingFixture.UNIT).finishAt())
                .isEqualTo(sessionStart(exact.account.strategy, 2));

        OfflineTrainingFixture late = fixtureOfflineTraining();
        late.perUnitSeconds = DAY / 1_000L;
        late.scenario.clock.advanceTo(late.scenario.clock.nowMillis() + 1L);
        long now = late.scenario.clock.nowMillis();
        late.prepare(30_000L);
        assertThat(late.requestCounts).isEmpty();
        assertThat(late.balance("IRON")).isEqualTo(4_759L);
        assertThat(late.scenario.clock.nowMillis()).isEqualTo(now);
    }

    @Test
    @DisplayName("G01 fixture 第七日末批只用本次截止且不得借第八日")
    void fixtureOfflineTrainingDoesNotBorrowDayEight() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixture.scenario.day = 7;
        fixture.scenario.clock.advanceTo(sessionStart(fixture.account.strategy, 7));
        long now = fixture.scenario.clock.nowMillis();

        fixture.prepare(30_000L);

        assertThat(fixture.requestCounts).isEmpty();
        assertThat(fixture.account.offlineTrainingQueued).isFalse();
        assertThat(fixture.balance("IRON")).isEqualTo(4_759L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(now);

        OfflineTrainingFixture exact = fixtureOfflineTraining();
        exact.scenario.day = 7;
        exact.scenario.clock.advanceTo(sessionStart(exact.account.strategy, 7));
        long exactRequestAt = exact.scenario.clock.nowMillis();
        exact.prepare(60_000L);
        assertThat(exact.requestCounts).containsExactly(1L);
        assertThat(exact.scenario.clock.nowMillis()).isEqualTo(exactRequestAt + 60_000L);
        assertThat(exact.state.totalTroops()).isEqualTo(76L);
        assertThat(exact.state.totalTraining()).isZero();
    }

    @Test
    @DisplayName("G01 fixture 原对照末批仍为40且普通会话内批次保持原数量")
    void fixtureOfflineTrainingKeepsOriginalAndFittingBatchPaths() {
        OfflineTrainingFixture control = fixtureOfflineTraining();
        org.mockito.Mockito.doReturn(false).when(control.scenario).usesOfflineTraining();
        control.prepare(30_000L);
        assertThat(control.requestCounts).containsExactly(40L);
        assertThat(control.account.offlineTrainingQueued).isFalse();

        OfflineTrainingFixture fitting = fixtureOfflineTraining();
        fitting.account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION - 1;
        fitting.prepare(135_000L);
        assertThat(fitting.requestCounts).containsExactly(2L);
        assertThat(fitting.account.offlineTrainingQueued).isFalse();
        assertThat(fitting.account.trainingBatches).isEqualTo(MAX_TRAIN_BATCHES_PER_SESSION);
    }

    @Test
    @DisplayName("G01 fixture 原目标已满时不另开离线训练请求")
    void fixtureOfflineTrainingDoesNotAddARequestAfterOriginalTarget() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixture.state.add(OfflineTrainingFixture.UNIT, 325L);

        fixture.prepare(30_000L);

        assertThat(fixture.requestCounts).isEmpty();
        assertThat(fixture.account.offlineTrainingQueued).isFalse();
        assertThat(fixture.balance("IRON")).isEqualTo(4_759L);
    }

    @Test
    @DisplayName("G01 fixture 末批不扩训练写预算和交互时间且满队列或真缺资源不下单")
    void fixtureOfflineTrainingRetainsRequestTimeQueueAndResourceGates() {
        OfflineTrainingFixture writes = fixtureOfflineTraining();
        writes.account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION;
        writes.prepare(30_000L);
        assertThat(writes.requestCounts).isEmpty();

        OfflineTrainingFixture interaction = fixtureOfflineTraining();
        interaction.prepare(TRAIN_INTERACTION_MILLIS - 1L);
        assertThat(interaction.requestCounts).isEmpty();

        OfflineTrainingFixture fullQueue = fixtureOfflineTraining();
        fullQueue.state.train("unit_cavalry_t1", 1L, 60L, 0L, 1, 510L, 100_000L,
                fullQueue.scenario.clock.nowMillis());
        fullQueue.prepare(30_000L);
        assertThat(fullQueue.requestCounts).isEmpty();

        OfflineTrainingFixture iron = fixtureOfflineTraining();
        iron.putBalance("IRON", 29L);
        iron.prepare(30_000L);
        assertThat(iron.requestCounts).isEmpty();
        assertThat(iron.balance("IRON")).isEqualTo(29L);

        OfflineTrainingFixture grain = fixtureOfflineTraining();
        grain.putBalance("GRAIN", 19L);
        grain.prepare(30_000L);
        assertThat(grain.requestCounts).isEmpty();
        assertThat(grain.balance("GRAIN")).isEqualTo(19L);
    }

    @Test
    @DisplayName("G01 fixture 训练收据缺少真实扣费不能成为成功证据")
    void fixtureOfflineTrainingRejectsReceiptWithoutDebit() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixture.applyDebit = false;

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.prepare(30_000L))
                .isInstanceOf(AssertionError.class).hasMessageContaining("exact terminal training debit");

        assertThat(fixture.requestCounts).containsExactly(158L);
        assertThat(fixture.balance("IRON")).isEqualTo(4_759L);
    }

    @Test
    @DisplayName("G01 fixture 训练回执越过既定次日时刻时保留首红而不推进时间")
    void fixtureOfflineTrainingRejectsReceiptBeyondNextSession() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixture.perUnitSeconds = DAY / 1_000L;
        fixture.receiptDelayMillis = 1L;
        long now = fixture.scenario.clock.nowMillis();

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> fixture.prepare(30_000L))
                .isInstanceOf(AssertionError.class).hasMessageContaining("terminal training keeps its declared finish window");

        assertThat(fixture.requestCounts).containsExactly(1L);
        assertThat(fixture.balance("IRON")).isEqualTo(4_729L);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(now);
    }

    @Test
    @DisplayName("G01 fixture 无攻城设施候选完整保留四关前瞻与七日三十关严格入口")
    void fixtureNoSiegeConstructionKeepsStrictGoalAndControls() {
        G01ProductionReachabilityTest candidate = new B09TechEarnedTreatmentIronCavalryLookaheadNoSiegeSevenDayReachabilityIT();
        assertThat(candidate.requiresSevenDayStageGoal()).isTrue();
        assertThat(candidate.observationDays()).isEqualTo(7);
        assertThat(candidate.usesTechEarnedPolicy()).isTrue();
        assertThat(candidate.usesStageTreatmentRecovery()).isTrue();
        assertThat(candidate.usesBoundedTreatmentIron()).isTrue();
        assertThat(candidate.usesOfflineTraining()).isTrue();
        assertThat(candidate.usesTreatmentAndCavalryReserve()).isTrue();
        assertThat(candidate.usesCavalryLookahead()).isTrue();
        assertThat(candidate.usesNoSiegeConstruction()).isTrue();
        assertThat(candidate.policyVariant()).isEqualTo("tech-earned-treatment-iron-reserve-cavalry-lookahead4-no-siege-seven-day-v1");
        for (G01ProductionReachabilityTest control : List.of(new G01ProductionReachabilityTest(),
                new B09SevenDayReachabilityIT(), new B09TechEarnedSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronOfflineTrainingSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronCavalryReserveSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronCavalryLookaheadSevenDayReachabilityIT())) {
            assertThat(control.usesNoSiegeConstruction()).isFalse();
        }
        for (int slot = 0; slot < STRATEGIES.size(); slot++) {
            assertThat(candidate.noSiegeConstructionEnabled(new Account(STRATEGIES.get(slot),
                    "fixture-no-siege-eligibility-" + slot, "fixture-device"))).isEqualTo(slot == 6);
        }
    }

    @Test
    @DisplayName("G01 fixture 无攻城设施候选过滤尚未建造的攻城工坊")
    void fixtureNoSiegeConstructionFiltersMissingWorkshop() {
        assertNoSiegeConstructionFiltersWorkshop(0);
    }

    @Test
    @DisplayName("G01 fixture 无攻城设施候选过滤已有一级攻城工坊的升级")
    void fixtureNoSiegeConstructionFiltersLevelOneWorkshop() {
        assertNoSiegeConstructionFiltersWorkshop(1);
    }

    @Test
    @DisplayName("G01 fixture 无攻城设施候选过滤已有五级攻城工坊的升级")
    void fixtureNoSiegeConstructionFiltersLevelFiveWorkshop() {
        assertNoSiegeConstructionFiltersWorkshop(5);
    }

    private void assertNoSiegeConstructionFiltersWorkshop(int workshopLevel) {
        G01ProductionReachabilityTest control = fixtureSchedulingScenario();
        G01ProductionReachabilityTest candidate = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(candidate).usesNoSiegeConstruction();
        Account account = new Account(STRATEGIES.get(6), "fixture-no-siege-" + workshopLevel, "fixture-device");
        CityListResp view = noSiegeConstructionCityFixture(10, workshopLevel);
        List<String> original = control.buildingCandidates(account, view);

        List<String> actual = candidate.buildingCandidates(account, view);

        assertThat(original).contains("siege_workshop");
        assertThat(actual).containsExactlyElementsOf(original.stream()
                .filter(id -> !id.equals("siege_workshop")).toList());
        assertThat(actual).doesNotContain("siege_workshop");
        org.mockito.Mockito.verifyNoInteractions(control.city, control.army, control.stages,
                candidate.city, candidate.army, candidate.stages);
        assertThat(control.clock.nowMillis()).isEqualTo(START);
        assertThat(candidate.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 无攻城设施开关保留前六档建筑候选与原始顺序")
    void fixtureNoSiegeConstructionLeavesFirstSixStrategiesAndOriginalOrder() {
        G01ProductionReachabilityTest control = fixtureSchedulingScenario();
        G01ProductionReachabilityTest candidate = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(candidate).usesNoSiegeConstruction();
        for (int workshopLevel : List.of(0, 1, 5)) {
            CityListResp view = noSiegeConstructionCityFixture(10, workshopLevel);
            for (int slot = 0; slot < 6; slot++) {
                Account account = new Account(STRATEGIES.get(slot),
                        "fixture-no-siege-control-" + slot + "-" + workshopLevel, "fixture-device");
                assertThat(candidate.buildingCandidates(account, view))
                        .containsExactlyElementsOf(control.buildingCandidates(account, view));
            }
        }
        org.mockito.Mockito.verifyNoInteractions(control.city, control.army, control.stages,
                candidate.city, candidate.army, candidate.stages);
        assertThat(control.clock.nowMillis()).isEqualTo(START);
        assertThat(candidate.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 无攻城设施候选保留早期主城并核对真实前三十关用途")
    void fixtureNoSiegeConstructionKeepsEarlyMainCityAndConfiguredPurpose() {
        G01ProductionReachabilityTest candidate = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(candidate).usesNoSiegeConstruction();
        Account account = new Account(STRATEGIES.get(6), "fixture-no-siege-early", "fixture-device");
        assertThat(candidate.buildingCandidates(account, noSiegeConstructionCityFixture(2, 0)))
                .containsExactly("main_city");
        assertThat(sevenDayStages()).hasSize(30);
        assertThat(sevenDayStages().stream().map(row -> row.unitRestriction().name()).toList())
                .containsOnly("NONE", "NO_SIEGE", "CAVALRY_ONLY");
        assertThat(configs.get(BuildingCfg.class, "main_city").requireBuilding()).isNull();
        org.mockito.Mockito.verifyNoInteractions(candidate.city, candidate.army, candidate.stages);
        assertThat(candidate.clock.nowMillis()).isEqualTo(START);
    }

    private CityListResp noSiegeConstructionCityFixture(int mainLevel, int workshopLevel) {
        List<BuildingView> buildings = new ArrayList<>();
        for (String id : List.of("main_city", "barracks", "lumber_camp", "quarry", "farm",
                "iron_mine", "warehouse", "hospital", "stable", "archery_range", "academy")) {
            buildings.add(new BuildingView("fixture-" + id, id, id, mainLevel, 0, 0,
                    com.ironoath.web.dto.generated.BuildingStatus.IDLE,
                    null, null, null, 0L, 0L, 0L, 0));
        }
        if (workshopLevel > 0) {
            buildings.add(new BuildingView("fixture-siege", "siege_workshop", "攻城工坊",
                    workshopLevel, 0, 0, com.ironoath.web.dto.generated.BuildingStatus.IDLE,
                    null, null, null, 0L, 0L, 0L, 0));
        }
        CityListResp view = org.mockito.Mockito.mock(CityListResp.class);
        org.mockito.Mockito.when(view.buildings()).thenReturn(buildings);
        return view;
    }

    @Test
    @DisplayName("G01 fixture 治疗铁和骑兵预留仅由新七日入口启用")
    void fixtureTreatmentReserveKeepsStrictGoalAndControls() {
        G01ProductionReachabilityTest candidate = new B09TechEarnedTreatmentIronCavalryReserveSevenDayReachabilityIT();
        assertThat(candidate.requiresSevenDayStageGoal()).isTrue();
        assertThat(candidate.observationDays()).isEqualTo(7);
        assertThat(candidate.usesTechEarnedPolicy()).isTrue();
        assertThat(candidate.usesStageTreatmentRecovery()).isTrue();
        assertThat(candidate.usesBoundedTreatmentIron()).isTrue();
        assertThat(candidate.usesOfflineTraining()).isTrue();
        assertThat(candidate.policyVariant()).isEqualTo("tech-earned-treatment-iron-reserve-frontier-cavalry-seven-day-v1");
        assertThat(new G01ProductionReachabilityTest().usesTreatmentAndCavalryReserve()).isFalse();
        assertThat(new B09TechEarnedTreatmentIronOfflineTrainingSevenDayReachabilityIT()
                .usesTreatmentAndCavalryReserve()).isFalse();
        assertThat(new G01ProductionReachabilityTest().observationDays()).isEqualTo(180);
        for (int slot = 0; slot < STRATEGIES.size(); slot++) {
            assertThat(candidate.treatmentAndCavalryReserveEnabled(new Account(STRATEGIES.get(slot),
                    "fixture-reserve-" + slot, "fixture-device"))).isEqualTo(slot == 6);
        }
    }

    @Test
    @DisplayName("G01 fixture 治疗预留采用真实逐兵种舍入费用且不修改钱包")
    void fixtureTreatmentReserveUsesActualCostAndLeavesOtherResourcesAvailable() {
        TreatmentFixture fixture = fixtureStageTreatment(10L);
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesTreatmentAndCavalryReserve();
        Map<String, Long> actual = Map.of("IRON", 100L, "GRAIN", 1_000L);

        assertThat(fixture.scenario.spendableGrowthBalance(fixture.account, fixture.view(), actual, "fixture"))
                .containsExactlyInAnyOrderEntriesOf(Map.of("IRON", 10L, "GRAIN", 1_000L));
        assertThat(actual).containsExactlyInAnyOrderEntriesOf(Map.of("IRON", 100L, "GRAIN", 1_000L));
        assertThat(fixture.requestTimes).isEmpty();
        fixture.wounded = 12L;
        assertThat(fixture.scenario.spendableGrowthBalance(fixture.account, fixture.view(), actual, "fixture"))
                .containsEntry("IRON", 0L);
        fixture.finishAt = fixture.scenario.clock.nowMillis() + 60_000L;
        assertThat(fixture.scenario.spendableGrowthBalance(fixture.account, fixture.view(), actual, "fixture"))
                .isSameAs(actual);
        fixture.finishAt = null;
        fixture.wounded = 0L;
        assertThat(fixture.scenario.spendableGrowthBalance(fixture.account, fixture.view(), actual, "fixture"))
                .isSameAs(actual);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 原控制策略不读取或扣留医院预留")
    void fixtureTreatmentReserveLeavesOriginalBalanceAndServicesUntouched() {
        G01ProductionReachabilityTest control = fixtureSchedulingScenario();
        Account account = new Account(STRATEGIES.get(6), "fixture-reserve-control", "fixture-device");
        Map<String, Long> actual = Map.of("IRON", 100L);

        assertThat(control.spendableGrowthBalance(account, null, actual, "fixture")).isSameAs(actual);
        assertThat(control.canBuildWithTreatmentReserve(account, "fixture-unread-config", null)).isTrue();
        assertThat(control.reservesFrontierCavalry(account)).isFalse();
        org.mockito.Mockito.verifyNoInteractions(control.army, control.stages);
    }

    @Test
    @DisplayName("G01 fixture 科研保留90铁治疗费且精确余额边界允许一次真实扣费")
    void fixtureTreatmentReserveResearchKeepsExactIronBoundary() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(scenario).usesTreatmentAndCavalryReserve();
        ResearchFixture fixture = new ResearchFixture(scenario, STRATEGIES.get(6),
                List.of(new ResearchSpec("fixture-reserve-attack", TechEffectAttr.UNIT_ATTACK, 3, 1L)));
        TreatmentFixture hospital = fixtureStageTreatment(10L);
        org.mockito.Mockito.when(scenario.army.list(fixture.account.uid)).thenAnswer(invocation -> hospital.view());
        fixture.putBalance("IRON", 189L);

        scenario.researchWithinBudget(fixture.account, START + 15_000L);

        assertThat(fixture.requestTimes).isEmpty();
        assertThat(fixture.balance("IRON")).isEqualTo(189L);
        assertThat(scenario.clock.nowMillis()).isEqualTo(START);
        fixture.putBalance("IRON", 190L);
        scenario.researchWithinBudget(fixture.account, START + 15_000L);
        assertThat(fixture.requestTimes).containsExactly(START);
        assertThat(fixture.balance("IRON")).isEqualTo(90L);
        assertThat(fixture.account.priorityResearchRequests).isEqualTo(1);
        assertThat(scenario.clock.nowMillis()).isEqualTo(START + 15_000L);
    }

    @Test
    @DisplayName("G01 fixture 预留建筑铁使用生产曲线并保留零铁建筑候选")
    void fixtureTreatmentReserveBuildUsesProductionCostBeforeWrite() {
        TreatmentFixture fixture = fixtureStageTreatment(1L);
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesTreatmentAndCavalryReserve();
        fixture.putBalance("IRON", 208L);
        assertThat(fixture.scenario.canBuildWithTreatmentReserve(fixture.account, "barracks", null)).isFalse();
        fixture.putBalance("IRON", 209L);
        assertThat(fixture.scenario.canBuildWithTreatmentReserve(fixture.account, "barracks", null)).isTrue();
        BuildingView existing = new BuildingView("fixture-barracks", "barracks", "兵营", 2, 0, 0,
                com.ironoath.web.dto.generated.BuildingStatus.IDLE, null, null, null, 0L, 0L, 0L, 0);
        fixture.putBalance("IRON", 252L);
        assertThat(fixture.scenario.canBuildWithTreatmentReserve(fixture.account, "barracks", existing)).isFalse();
        fixture.putBalance("IRON", 253L);
        assertThat(fixture.scenario.canBuildWithTreatmentReserve(fixture.account, "barracks", existing)).isTrue();
        fixture.putBalance("IRON", 0L);
        assertThat(fixture.scenario.canBuildWithTreatmentReserve(fixture.account, "farm", null)).isTrue();
        org.mockito.Mockito.verifyNoInteractions(fixture.scenario.city);
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(START);
    }

    @Test
    @DisplayName("G01 fixture 真治疗缺铁时训练保留当前余额且原控制仍可训练")
    void fixtureTreatmentReserveTrainingDoesNotSpendOutstandingTreatmentIron() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesTreatmentAndCavalryReserve();
        fixture.state.admitWounded(Map.of(OfflineTrainingFixture.UNIT, 10L), 800L);
        fixture.putBalance("IRON", 38L);
        org.mockito.Mockito.when(fixture.scenario.army.treat(org.mockito.ArgumentMatchers.eq(fixture.account.uid),
                org.mockito.ArgumentMatchers.any(TreatReq.class)))
                .thenThrow(new BizException(ErrorCode.RESOURCE_NOT_ENOUGH, "actual 38 iron cannot fund 90 iron treatment"));

        fixture.prepare(30_000L);

        assertThat(fixture.requestCounts).isEmpty();
        assertThat(fixture.balance("IRON")).isEqualTo(38L);
        org.mockito.Mockito.doReturn(false).when(fixture.scenario).usesTreatmentAndCavalryReserve();
        fixture.prepare(30_000L);
        assertThat(fixture.requestCounts).containsExactly(1L);
        assertThat(fixture.balance("IRON")).isEqualTo(8L);
    }

    @Test
    @DisplayName("G01 fixture 同关胜利不足三星仅本会话一次且下一会话恢复")
    void fixtureTreatmentReserveLimitsSuccessfulStageToOneAttemptPerSession() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        Account account = new Account(STRATEGIES.get(6), "fixture-reserve-stage", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        fixtureStageWaitList(scenario, account);
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                fixtureSchedulingArmy(scenario.clock.nowMillis(), 1L, 0L, 0L, null));
        java.util.concurrent.atomic.AtomicInteger calls = new java.util.concurrent.atomic.AtomicInteger();
        org.mockito.Mockito.doAnswer(invocation -> {
            calls.incrementAndGet();
            return true;
        }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(account),
                org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                org.mockito.ArgumentMatchers.any(ArmyListResp.class));
        scenario.day = 1;
        org.mockito.Mockito.doReturn(true).when(scenario).usesTreatmentAndCavalryReserve();

        scenario.challengeStagesWithinBudget(account, START + 60_000L);
        assertThat(calls.get()).isEqualTo(1);
        scenario.clock.advanceTo(START + DAY);
        scenario.day = 2;
        scenario.challengeStagesWithinBudget(account, START + DAY + 60_000L);
        assertThat(calls.get()).isEqualTo(2);
        org.mockito.Mockito.doReturn(false).when(scenario).usesTreatmentAndCavalryReserve();
        scenario.clock.advanceTo(START + 2L * DAY);
        scenario.day = 3;
        scenario.challengeStagesWithinBudget(account, START + 2L * DAY + 60_000L);
        assertThat(calls.get()).isEqualTo(4);
    }

    @Test
    @DisplayName("G01 fixture 当前骑兵前沿按原目标备兵且伤兵不替代可用骑兵")
    void fixtureTreatmentReserveCavalryTrainingUsesExistingTargetAndCapacity() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesTreatmentAndCavalryReserve();
        fixture.cavalryFrontier = true;
        fixture.perUnitSeconds = 1L;
        fixture.state.deduct(OfflineTrainingFixture.UNIT, 55L);
        fixture.state.admitWounded(Map.of("unit_cavalry_t1", 380L), 800L);
        fixture.state.startTreatment(2L * DAY / 1_000L, Map.of(), fixture.scenario.clock.nowMillis());
        fixture.account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION - 1;
        fixtureReserveFrontier(fixture.scenario, fixture.account, "stage_03_03");

        assertThat(fixture.scenario.accountedTroops(fixture.account)).isEqualTo(400L);
        fixture.prepare(55_000L);

        assertThat(fixture.requestCounts).containsExactly(40L);
        assertThat(fixture.state.countOf("unit_cavalry_t1")).isEqualTo(40L);
        assertThat(fixture.state.countOf(OfflineTrainingFixture.UNIT)).isEqualTo(20L);
        assertThat(fixture.state.totalWounded()).isEqualTo(380L);
        assertThat(fixture.account.trainingBatches).isEqualTo(MAX_TRAIN_BATCHES_PER_SESSION);
        assertThat(fixture.state.totalTroops() + fixture.state.totalTraining()).isLessThanOrEqualTo(fixture.troopCap);
        assertThat(fixture.balance("IRON")).isEqualTo(3_559L);
    }

    @Test
    @DisplayName("G01 fixture 骑兵前沿保留普通狩猎兵且真实骑兵关可派骑兵")
    void fixtureTreatmentReserveRetainsCavalryForItsCurrentStage() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(scenario).usesTreatmentAndCavalryReserve();
        Account account = new Account(STRATEGIES.get(6), "fixture-reserve-hunt", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        scenario.day = 1;
        fixtureReserveFrontier(scenario, account, "stage_03_03");
        List<UnitView> units = List.of(unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 19L, 0L, 0L, true),
                unitFixture("unit_cavalry_t1", UnitType.CAVALRY, 1, 50L, 0L, 0L, true));
        var hospital = new com.ironoath.web.dto.generated.HospitalView(800L, 0L, false, null, 0L, 6L, 3_000L);
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation ->
                new ArmyListResp(units, 400L, 69L, 0L, 0, 1, hospital, null, scenario.clock.nowMillis()));
        List<List<StageUnit>> sent = new ArrayList<>();
        org.mockito.Mockito.doAnswer(invocation -> {
            sent.add(new ArrayList<>(invocation.<List<StageUnit>>getArgument(2)));
            return true;
        }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(account),
                org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                org.mockito.ArgumentMatchers.any(ArmyListResp.class));

        assertThat(scenario.huntOnce(account, START + 60_000L)).isFalse();
        org.mockito.Mockito.verifyNoInteractions(scenario.marchService);
        scenario.challengeStagesWithinBudget(account, START + 60_000L);
        assertThat(sent).hasSize(1);
        assertThat(sent.get(0)).containsExactly(new StageUnit("unit_cavalry_t1", 50L));
        fixtureReserveFrontier(scenario, account, "stage_01_01");
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
        scenario.day = 8;
        fixtureReserveFrontier(scenario, account, "stage_03_03");
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
    }

    @Test
    @DisplayName("G01 fixture 保留骑兵时补星缺兵恢复使用相同可部署集合且旧控制不变")
    void fixtureTreatmentReserveRecoversNonReservedTroopsForEarlierStage() {
        for (boolean reserve : List.of(false, true)) {
            TreatmentFixture fixture = fixtureStageTreatment(1L);
            G01ProductionReachabilityTest scenario = fixture.scenario;
            scenario.day = 1;
            org.mockito.Mockito.doReturn(reserve).when(scenario).usesTreatmentAndCavalryReserve();
            List<StageEntry> entries = scenario.sevenDayStages().stream().map(stage -> {
                boolean earlier = stage.id().equals("stage_01_01");
                boolean frontier = stage.id().equals("stage_03_03");
                return new StageEntry(stage.id(), stage.chapterId(), stage.stageNo(), stage.name(),
                        stage.staminaCost(), stage.roundLimit(),
                        com.ironoath.web.dto.generated.UnitRestriction.valueOf(stage.unitRestriction().name()),
                        com.ironoath.web.dto.generated.BossMechanic.valueOf(stage.bossMechanic().name()),
                        earlier || frontier, null, false,
                        new com.ironoath.web.dto.generated.StageProgressView(stage.id(), earlier ? 2 : 0,
                                earlier, false, false, 0, 0, 0));
            }).toList();
            org.mockito.Mockito.when(scenario.stages.list(fixture.account.uid)).thenAnswer(invocation ->
                    new com.ironoath.web.dto.generated.StageListResp(entries, 100, scenario.clock.nowMillis()));
            org.mockito.Mockito.when(scenario.army.list(fixture.account.uid)).thenAnswer(invocation -> {
                ArmyListResp hospitalView = fixture.view();
                List<UnitView> units = new ArrayList<>(hospitalView.units());
                units.add(unitFixture("unit_cavalry_t1", UnitType.CAVALRY, 1, 50L, 0L, 0L, true));
                return new ArmyListResp(units, hospitalView.troopCap(), hospitalView.troopsInUse() + 50L,
                        hospitalView.trainingInUse(), hospitalView.queueSlots(), hospitalView.queueSlotsMax(),
                        hospitalView.hospital(), null, scenario.clock.nowMillis());
            });
            List<String> challenged = new ArrayList<>();
            List<List<StageUnit>> sent = new ArrayList<>();
            org.mockito.Mockito.doAnswer(invocation -> {
                challenged.add(invocation.<StageCfg>getArgument(1).id());
                sent.add(new ArrayList<>(invocation.<List<StageUnit>>getArgument(2)));
                fixture.challengeTimes.add(scenario.clock.nowMillis());
                return false;
            }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(fixture.account),
                    org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                    org.mockito.ArgumentMatchers.any(ArmyListResp.class));

            scenario.challengeStagesWithinBudget(fixture.account, START + 60_000L);

            assertThat(challenged).containsExactly("stage_03_03", "stage_01_01");
            assertThat(sent.get(0)).containsExactly(new StageUnit("unit_cavalry_t1", 50L));
            if (reserve) {
                assertThat(sent.get(1)).containsExactly(new StageUnit("unit_infantry_t1", 1L));
                assertThat(fixture.requestTimes).containsExactly(START + STAGE_INTERACTION_MILLIS);
                assertThat(fixture.challengeTimes).containsExactly(START, START + 30_000L);
                assertThat(fixture.balance("IRON")).isEqualTo(99_991L);
                assertThat(fixture.balance("GRAIN")).isEqualTo(99_994L);
                assertThat(fixture.account.declaredCosts.get("treat")).isEqualTo(Map.of("IRON", 9L, "GRAIN", 6L));
                assertThat(fixture.account.growthActions).isEqualTo(1);
                assertThat(scenario.clock.nowMillis()).isEqualTo(START + 45_000L);
            } else {
                assertThat(sent.get(1)).containsExactly(new StageUnit("unit_cavalry_t1", 50L));
                assertThat(fixture.requestTimes).isEmpty();
                assertThat(fixture.challengeTimes).containsExactly(START, START + STAGE_INTERACTION_MILLIS);
                assertThat(fixture.balance("IRON")).isEqualTo(100_000L);
                assertThat(fixture.balance("GRAIN")).isEqualTo(100_000L);
                assertThat(fixture.account.growthActions).isZero();
                assertThat(scenario.clock.nowMillis()).isEqualTo(START + 30_000L);
            }
            assertThat(fixture.account.trainingBatches).isZero();
        }
    }

    @Test
    @DisplayName("G01 fixture 四关骑兵前瞻仅由独立严格七日入口启用")
    void fixtureCavalryLookaheadKeepsStrictGoalAndControls() {
        G01ProductionReachabilityTest candidate = new B09TechEarnedTreatmentIronCavalryLookaheadSevenDayReachabilityIT();
        assertThat(candidate.requiresSevenDayStageGoal()).isTrue();
        assertThat(candidate.observationDays()).isEqualTo(7);
        assertThat(candidate.usesTechEarnedPolicy()).isTrue();
        assertThat(candidate.usesStageTreatmentRecovery()).isTrue();
        assertThat(candidate.usesBoundedTreatmentIron()).isTrue();
        assertThat(candidate.usesOfflineTraining()).isTrue();
        assertThat(candidate.usesTreatmentAndCavalryReserve()).isTrue();
        assertThat(candidate.usesCavalryLookahead()).isTrue();
        assertThat(candidate.policyVariant()).isEqualTo("tech-earned-treatment-iron-reserve-cavalry-lookahead4-seven-day-v1");
        assertThat(CAVALRY_LOOKAHEAD_STAGE_COUNT).isEqualTo(4);
        assertThat(new G01ProductionReachabilityTest().usesCavalryLookahead()).isFalse();
        assertThat(new B09TechEarnedTreatmentIronCavalryReserveSevenDayReachabilityIT().usesCavalryLookahead()).isFalse();
        assertThat(new G01ProductionReachabilityTest().observationDays()).isEqualTo(180);
        assertThat(MAX_TRAIN_BATCHES_PER_SESSION).isEqualTo(8);
        assertThat(MAX_GROWTH_ACTIONS_PER_SESSION).isEqualTo(16);
        assertThat(MAX_PRIORITY_RESEARCH_REQUESTS_PER_SESSION).isEqualTo(8);
        assertThat(TRAIN_INTERACTION_MILLIS).isEqualTo(15_000L);
    }

    @Test
    @DisplayName("G01 fixture 四关窗口包含03_04到03_07且未来骑兵关仍未解锁")
    void fixtureCavalryLookaheadIncludesTheFourthConfiguredStage() {
        G01ProductionReachabilityTest scenario = fixtureCavalryLookaheadScenario();
        Account account = new Account(STRATEGIES.get(6), "fixture-lookahead-window", "fixture-device");
        for (String frontier : List.of("stage_03_04", "stage_03_05", "stage_03_06")) {
            List<StageEntry> rows = fixtureCavalryLookaheadRows(scenario, frontier, Map.of(), Map.of());
            fixtureCavalryLookaheadList(scenario, account, rows);
            assertThat(rows.stream().filter(row -> row.stageId().equals("stage_03_07")).findFirst().orElseThrow().unlocked()).isFalse();
            assertThat(scenario.nextTrainingRestriction(account)).isEqualTo(StageUnitRule.CAVALRY_ONLY);
            assertThat(scenario.reservesFrontierCavalry(account)).isTrue();
        }
        org.mockito.Mockito.doReturn(false).when(scenario).usesCavalryLookahead();
        assertThat(scenario.nextTrainingRestriction(account)).isEqualTo(StageUnitRule.NONE);
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
    }

    @Test
    @DisplayName("G01 fixture 前瞻不越四关不跨章且第八日与其他档不预留")
    void fixtureCavalryLookaheadStopsAtWindowChapterAndPolicyBoundaries() {
        G01ProductionReachabilityTest scenario = fixtureCavalryLookaheadScenario();
        Account account = new Account(STRATEGIES.get(6), "fixture-lookahead-bounds", "fixture-device");
        fixtureCavalryLookaheadList(scenario, account, fixtureCavalryLookaheadRows(scenario,
                "stage_03_02", Map.of("stage_03_03", 3), Map.of()));
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
        fixtureCavalryLookaheadList(scenario, account, fixtureCavalryLookaheadRows(scenario,
                "stage_02_10", Map.of(), Map.of()));
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
        fixtureCavalryLookaheadList(scenario, account, fixtureCavalryLookaheadRows(scenario,
                "stage_03_04", Map.of(), Map.of()));
        scenario.day = 8;
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
        scenario.day = 7;
        for (int slot = 0; slot < 6; slot++) {
            assertThat(scenario.reservesFrontierCavalry(new Account(STRATEGIES.get(slot),
                    "fixture-lookahead-control-" + slot, "fixture-device"))).isFalse();
        }
    }

    @Test
    @DisplayName("G01 fixture 已通关未满三星骑兵关仍预留且累计三星后释放")
    void fixtureCavalryLookaheadUsesCumulativeThreeStarCompletion() {
        G01ProductionReachabilityTest scenario = fixtureCavalryLookaheadScenario();
        Account account = new Account(STRATEGIES.get(6), "fixture-lookahead-stars", "fixture-device");
        Map<String, Integer> stars = new LinkedHashMap<>();
        scenario.sevenDayStages().forEach(stage -> stars.put(stage.id(), 3));
        stars.put("stage_03_04", 2);
        stars.put("stage_03_07", 2);
        fixtureCavalryLookaheadList(scenario, account, fixtureCavalryLookaheadRows(scenario, "stage_03_04", stars, Map.of()));
        assertThat(scenario.reservesFrontierCavalry(account)).isTrue();
        stars.put("stage_03_07", 3);
        fixtureCavalryLookaheadList(scenario, account, fixtureCavalryLookaheadRows(scenario, "stage_03_04", stars, Map.of()));
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
    }

    @Test
    @DisplayName("G01 fixture 当前或中间其他兵种限制与缺失进度阻止骑兵前瞻")
    void fixtureCavalryLookaheadRespectsOtherRestrictionsAndMissingProgress() {
        G01ProductionReachabilityTest scenario = fixtureCavalryLookaheadScenario();
        Account account = new Account(STRATEGIES.get(6), "fixture-lookahead-restriction", "fixture-device");
        fixtureCavalryLookaheadList(scenario, account, fixtureCavalryLookaheadRows(scenario, "stage_03_04", Map.of(),
                Map.of("stage_03_04", StageUnitRule.RANGED_ONLY)));
        assertThat(scenario.nextTrainingRestriction(account)).isEqualTo(StageUnitRule.RANGED_ONLY);
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
        fixtureCavalryLookaheadList(scenario, account, fixtureCavalryLookaheadRows(scenario, "stage_03_04", Map.of(),
                Map.of("stage_03_05", StageUnitRule.RANGED_ONLY)));
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
        List<StageEntry> missing = fixtureCavalryLookaheadRows(scenario, "stage_03_04", Map.of(), Map.of()).stream()
                .filter(row -> !row.stageId().equals("stage_03_05")).toList();
        fixtureCavalryLookaheadList(scenario, account, missing);
        assertThat(scenario.reservesFrontierCavalry(account)).isFalse();
    }

    @Test
    @DisplayName("G01 fixture 03_04至03_06普通关保留34骑兵并在03_07合法部署")
    void fixtureCavalryLookaheadPreservesCavalryAcrossTheObservedOrdinaryGap() {
        G01ProductionReachabilityTest scenario = fixtureCavalryLookaheadScenario();
        Account account = new Account(STRATEGIES.get(6), "fixture-lookahead-stage-sequence", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        List<String> sequence = List.of("stage_03_04", "stage_03_05", "stage_03_06", "stage_03_07");
        int[] frontier = {0};
        org.mockito.Mockito.when(scenario.stages.list(account.uid)).thenAnswer(invocation ->
                new com.ironoath.web.dto.generated.StageListResp(fixtureCavalryLookaheadRows(scenario,
                        frontier[0] < sequence.size() ? sequence.get(frontier[0]) : null, Map.of(), Map.of()),
                        100, scenario.clock.nowMillis()));
        var hospital = new com.ironoath.web.dto.generated.HospitalView(800L, 0L, false, null, 0L, 6L, 3_000L);
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation -> new ArmyListResp(
                List.of(unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 19L, 0L, 0L, true),
                        unitFixture("unit_cavalry_t1", UnitType.CAVALRY, 1, 34L, 0L, 0L, true)),
                400L, 53L, 0L, 0, 1, hospital, null, scenario.clock.nowMillis()));
        List<String> challenged = new ArrayList<>();
        List<List<StageUnit>> sent = new ArrayList<>();
        org.mockito.Mockito.doAnswer(invocation -> {
            challenged.add(invocation.<StageCfg>getArgument(1).id());
            sent.add(new ArrayList<>(invocation.<List<StageUnit>>getArgument(2)));
            frontier[0]++;
            return true;
        }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(account),
                org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                org.mockito.ArgumentMatchers.any(ArmyListResp.class));

        scenario.challengeStagesWithinBudget(account, START + 60_000L);

        assertThat(challenged).containsExactlyElementsOf(sequence);
        assertThat(sent).hasSize(4);
        for (int slot = 0; slot < 3; slot++) {
            assertThat(sent.get(slot)).containsExactly(new StageUnit("unit_infantry_t1", 19L));
        }
        assertThat(sent.get(3)).containsExactly(new StageUnit("unit_cavalry_t1", 34L));
        assertThat(scenario.clock.nowMillis()).isEqualTo(START + 60_000L);
    }

    @Test
    @DisplayName("G01 fixture 前瞻保留骑兵后不足20普通兵不打野")
    void fixtureCavalryLookaheadRetainsCavalryFromOrdinaryHunting() {
        G01ProductionReachabilityTest scenario = fixtureCavalryLookaheadScenario();
        Account account = new Account(STRATEGIES.get(6), "fixture-lookahead-hunt", "fixture-device");
        account.marchHeroes = List.of("fixture-hero");
        fixtureCavalryLookaheadList(scenario, account,
                fixtureCavalryLookaheadRows(scenario, "stage_03_04", Map.of(), Map.of()));
        var hospital = new com.ironoath.web.dto.generated.HospitalView(800L, 0L, false, null, 0L, 6L, 3_000L);
        org.mockito.Mockito.when(scenario.army.list(account.uid)).thenReturn(new ArmyListResp(
                List.of(unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1, 19L, 0L, 0L, true),
                        unitFixture("unit_cavalry_t1", UnitType.CAVALRY, 1, 34L, 0L, 0L, true)),
                400L, 53L, 0L, 0, 1, hospital, null, START));
        assertThat(scenario.huntOnce(account, START + 60_000L)).isFalse();
        org.mockito.Mockito.verifyNoInteractions(scenario.marchService);
    }

    @Test
    @DisplayName("G01 fixture 前瞻训练继续使用原目标真实费用容量与最后一次写预算")
    void fixtureCavalryLookaheadTrainingKeepsExistingQuotaCostsAndCapacity() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixtureEnableCavalryLookaheadTraining(fixture);
        fixture.perUnitSeconds = 1L;
        fixture.state.deduct(OfflineTrainingFixture.UNIT, 55L);
        fixture.state.admitWounded(Map.of("unit_cavalry_t1", 380L), 800L);
        fixture.state.startTreatment(2L * DAY / 1_000L, Map.of(), fixture.scenario.clock.nowMillis());
        fixture.account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION - 1;

        fixture.prepare(55_000L);

        assertThat(fixture.requestCounts).containsExactly(40L);
        assertThat(fixture.state.countOf("unit_cavalry_t1")).isEqualTo(40L);
        assertThat(fixture.state.countOf(OfflineTrainingFixture.UNIT)).isEqualTo(20L);
        assertThat(fixture.state.totalWounded()).isEqualTo(380L);
        assertThat(fixture.account.trainingBatches).isEqualTo(MAX_TRAIN_BATCHES_PER_SESSION);
        assertThat(fixture.state.totalTroops() + fixture.state.totalTraining()).isLessThanOrEqualTo(fixture.troopCap);
        assertThat(fixture.balance("IRON")).isEqualTo(3_559L);
        assertThat(fixture.balance("GRAIN")).isEqualTo(14_587L);
    }

    @Test
    @DisplayName("G01 fixture 前瞻不突破原训练交互写次数余额和容量边界")
    void fixtureCavalryLookaheadTrainingHonorsExistingHardBoundaries() {
        OfflineTrainingFixture time = fixtureOfflineTraining();
        fixtureEnableCavalryLookaheadTraining(time);
        time.prepare(TRAIN_INTERACTION_MILLIS - 1L);
        assertThat(time.requestCounts).isEmpty();

        OfflineTrainingFixture writes = fixtureOfflineTraining();
        fixtureEnableCavalryLookaheadTraining(writes);
        writes.account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION;
        writes.prepare(60_000L);
        assertThat(writes.requestCounts).isEmpty();

        OfflineTrainingFixture iron = fixtureOfflineTraining();
        fixtureEnableCavalryLookaheadTraining(iron);
        iron.putBalance("IRON", 29L);
        iron.prepare(60_000L);
        assertThat(iron.requestCounts).isEmpty();
        assertThat(iron.balance("IRON")).isEqualTo(29L);

        OfflineTrainingFixture capacity = fixtureOfflineTraining();
        fixtureEnableCavalryLookaheadTraining(capacity);
        capacity.troopCap = 75L;
        capacity.prepare(60_000L);
        assertThat(capacity.requestCounts).isEmpty();
    }

    @Test
    @DisplayName("G01 fixture 前瞻训练仍保留真实尚未支付的治疗铁")
    void fixtureCavalryLookaheadTrainingKeepsOutstandingTreatmentIron() {
        OfflineTrainingFixture fixture = fixtureOfflineTraining();
        fixtureEnableCavalryLookaheadTraining(fixture);
        fixture.state.admitWounded(Map.of(OfflineTrainingFixture.UNIT, 10L), 800L);
        fixture.putBalance("IRON", 38L);
        org.mockito.Mockito.when(fixture.scenario.army.treat(org.mockito.ArgumentMatchers.eq(fixture.account.uid),
                org.mockito.ArgumentMatchers.any(TreatReq.class)))
                .thenThrow(new BizException(ErrorCode.RESOURCE_NOT_ENOUGH, "actual 38 iron cannot fund 90 iron treatment"));

        fixture.prepare(30_000L);

        assertThat(fixture.requestCounts).isEmpty();
        assertThat(fixture.balance("IRON")).isEqualTo(38L);
    }

    private G01ProductionReachabilityTest fixtureCavalryLookaheadScenario() {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(scenario).usesTreatmentAndCavalryReserve();
        org.mockito.Mockito.doReturn(true).when(scenario).usesCavalryLookahead();
        scenario.day = 7;
        return scenario;
    }

    @Test
    @DisplayName("G01 fixture 成熟容量只由独立180日入口为两成熟档启用并保留B09对照")
    void fixtureMatureCapacityPolicyKeepsOriginalAndB09Controls() {
        for (G01ProductionReachabilityTest control : List.of(new G01ProductionReachabilityTest(),
                new B09SevenDayReachabilityIT(), new B09TechEarnedSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronOfflineTrainingSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronCavalryReserveSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronCavalryLookaheadSevenDayReachabilityIT(),
                new B09TechEarnedTreatmentIronCavalryLookaheadNoSiegeSevenDayReachabilityIT())) {
            assertThat(control.usesMatureCapacity()).isFalse();
            assertThat(control.requiresMatureMonsterGoal()).isFalse();
        }
        G01ProductionReachabilityTest candidate = new G01MatureCapacityReachabilityIT();
        assertThat(candidate.usesMatureCapacity()).isTrue();
        assertThat(candidate.requiresMatureMonsterGoal()).isTrue();
        assertThat(candidate.requiresSevenDayStageGoal()).isFalse();
        assertThat(candidate.observationDays()).isEqualTo(180);
        assertThat(candidate.usesTechEarnedPolicy()).isFalse();
        assertThat(candidate.usesStageTreatmentRecovery()).isFalse();
        assertThat(candidate.usesBoundedTreatmentIron()).isFalse();
        assertThat(candidate.usesOfflineTraining()).isFalse();
        assertThat(candidate.usesTreatmentAndCavalryReserve()).isFalse();
        assertThat(candidate.usesCavalryLookahead()).isFalse();
        assertThat(candidate.usesNoSiegeConstruction()).isFalse();
        assertThat(candidate.policyVariant()).isEqualTo("mature-production-capacity-180-day-v1");
        for (int slot = 0; slot < STRATEGIES.size(); slot++) {
            Account account = new Account(STRATEGIES.get(slot), "fixture-mature-policy-" + slot, "fixture-device");
            assertThat(candidate.matureCapacityEnabled(account)).isEqualTo(slot == 4 || slot == 5);
            if (slot != 4 && slot != 5) {
                assertThat(candidate.effectiveTroopTarget(account, fixtureMatureCapacityView(0L, 945L, 0L)))
                        .isEqualTo(STRATEGIES.get(slot).troopTarget());
            }
        }
    }

    @Test
    @DisplayName("G01 fixture 两成熟档有效目标读取当次900与945容量且回落600及0")
    void fixtureMatureCapacityTargetUsesProductionCapForBothMatureAccounts() {
        G01ProductionReachabilityTest candidate = new G01MatureCapacityReachabilityIT();
        G01ProductionReachabilityTest control = new G01ProductionReachabilityTest();
        for (int slot : List.of(4, 5)) {
            Account account = new Account(STRATEGIES.get(slot), "fixture-mature-target-" + slot, "fixture-device");
            assertThat(account.strategy.troopTarget()).isEqualTo(800L);
            assertThat(account.strategy.monsterTarget()).isEqualTo(40);
            assertThat(account.strategy.minutes()).isEqualTo(120);
            assertThat(account.strategy.huntsPerSession()).isEqualTo(3);
            for (long capacity : List.of(900L, 945L, 600L, 0L)) {
                ArmyListResp view = fixtureMatureCapacityView(0L, capacity, 0L);
                assertThat(candidate.effectiveTroopTarget(account, view)).isEqualTo(capacity);
                assertThat(control.effectiveTroopTarget(account, view)).isEqualTo(Math.min(800L, capacity));
            }
        }
    }

    @Test
    @DisplayName("G01 fixture 成熟775兵经真实ArmyState费用与完成时刻跨800且不扩八次写或40单批")
    void fixtureMatureCapacityTrainingUsesRealCostsCapacityAndWriteBound() {
        for (int slot : List.of(4, 5)) {
            OfflineTrainingFixture fixture = fixtureMatureCapacityTraining(slot);
            long start = fixture.scenario.clock.nowMillis();

            fixture.prepare(Duration.ofMinutes(10).toMillis());

            assertThat(fixture.requestCounts).containsExactly(40L, 40L, 40L, 5L);
            assertThat(fixture.state.totalTroops()).isEqualTo(900L);
            assertThat(fixture.state.totalTraining()).isZero();
            assertThat(fixture.account.trained).isEqualTo(125L);
            assertThat(fixture.account.trainingBatches).isEqualTo(4);
            assertThat(fixture.balance("IRON")).isEqualTo(96_250L);
            assertThat(fixture.balance("GRAIN")).isEqualTo(97_500L);
            assertThat(fixture.account.declaredCosts.get("train"))
                    .isEqualTo(Map.of("IRON", 3_750L, "GRAIN", 2_500L));
            assertThat(fixture.requestTimes).containsExactly(start, start + 40_000L,
                    start + 80_000L, start + 120_000L);
            assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(start + 135_000L);
        }
        OfflineTrainingFixture writes = fixtureMatureCapacityTraining(4);
        writes.account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION - 1;
        writes.prepare(Duration.ofMinutes(10).toMillis());
        assertThat(writes.requestCounts).containsExactly(40L);
        assertThat(writes.state.totalTroops()).isEqualTo(815L);
        assertThat(writes.account.trainingBatches).isEqualTo(MAX_TRAIN_BATCHES_PER_SESSION);

        OfflineTrainingFixture configuredMaximum = fixtureMatureCapacityTraining(4);
        configuredMaximum.batchMax = 7L;
        configuredMaximum.prepare(Duration.ofMinutes(10).toMillis());
        assertThat(configuredMaximum.requestCounts).hasSize(MAX_TRAIN_BATCHES_PER_SESSION)
                .allSatisfy(count -> assertThat(count).isEqualTo(7L));
        assertThat(configuredMaximum.state.totalTroops()).isEqualTo(831L);
        assertThat(configuredMaximum.state.totalTroops() + configuredMaximum.state.totalTraining())
                .isLessThanOrEqualTo(configuredMaximum.troopCap);

        OfflineTrainingFixture control = fixtureMatureCapacityTraining(4);
        org.mockito.Mockito.doReturn(false).when(control.scenario).usesMatureCapacity();
        control.prepare(Duration.ofMinutes(10).toMillis());
        assertThat(control.requestCounts).containsExactly(25L);
        assertThat(control.state.totalTroops()).isEqualTo(800L);
    }

    @Test
    @DisplayName("G01 fixture 成熟狩猎从实际860库存选兵且生产容量回落600立即收紧")
    void fixtureMatureCapacityHuntUsesActualInventoryBeyondEightHundred() {
        for (int slot : List.of(4, 5)) {
            G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
            org.mockito.Mockito.doReturn(true).when(scenario).usesMatureCapacity();
            Account account = new Account(STRATEGIES.get(slot), "fixture-mature-hunt-" + slot, "fixture-device");
            account.marchHeroes = List.of("fixture-hero");
            account.viewCenters.add(Coord.of(0, 0));
            scenario.world = org.mockito.Mockito.mock(WorldAppService.class);
            org.mockito.Mockito.when(scenario.world.homeOf(account.uid)).thenReturn(Coord.of(0, 0));
            WorldEntity monster = new WorldEntity("fixture-observed-monster", WorldEntityType.MONSTER,
                    1, 0, 1, null, null, null, null, null, null, null);
            org.mockito.Mockito.when(scenario.world.viewport(org.mockito.ArgumentMatchers.eq(account.uid),
                    org.mockito.ArgumentMatchers.any(ViewportReq.class))).thenReturn(
                    new com.ironoath.web.dto.generated.ViewportResp(START,
                            List.of(new com.ironoath.web.dto.generated.ChunkData("0:0", 1L,
                                    List.of(monster), false)), List.of(), List.of("0:0"), List.of()));
            List<MarchReq> requests = new ArrayList<>();
            org.mockito.Mockito.when(scenario.marchService.send(org.mockito.ArgumentMatchers.eq(account.uid),
                    org.mockito.ArgumentMatchers.any(MarchReq.class))).thenAnswer(invocation -> {
                        requests.add(invocation.getArgument(1));
                        throw new BizException(ErrorCode.RATE_LIMITED, "fixture records selection without creating a march");
                    });
            for (long capacity : List.of(900L, 600L)) {
                org.mockito.Mockito.when(scenario.army.list(account.uid))
                        .thenReturn(fixtureMatureCapacityView(860L, capacity, START));
                assertThat(scenario.huntOnce(account, START + 60_000L)).isFalse();
                MarchReq sent = requests.get(requests.size() - 1);
                assertThat(sent.action()).isEqualTo(MarchAction.ATTACK);
                assertThat(sent.units()).containsExactly(new MarchUnit("unit_infantry_t1", Math.min(860L, capacity)));
            }
            assertThat(requests).hasSize(2);
            assertThat(account.wins).isZero();
        }
    }

    @Test
    @DisplayName("G01 fixture 成熟关卡选兵与生产挑战前最终容量守卫使用相同有效目标")
    void fixtureMatureCapacityStageUsesTheSameEffectiveTarget() {
        for (int slot : List.of(4, 5)) {
            for (long capacity : List.of(900L, 600L)) {
                G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
                org.mockito.Mockito.doReturn(true).when(scenario).usesMatureCapacity();
                Account account = new Account(STRATEGIES.get(slot), "fixture-mature-stage-" + slot, "fixture-device");
                account.marchHeroes = List.of("fixture-hero");
                scenario.day = 1;
                fixtureStageWaitList(scenario, account);
                ArmyListResp view = fixtureMatureCapacityView(860L, capacity, START);
                org.mockito.Mockito.when(scenario.army.list(account.uid)).thenReturn(view);
                List<List<StageUnit>> selected = new ArrayList<>();
                RuntimeException selectionReached = new IllegalStateException("fixture stage selection reached");
                org.mockito.Mockito.doAnswer(invocation -> {
                    selected.add(new ArrayList<>(invocation.<List<StageUnit>>getArgument(2)));
                    throw selectionReached;
                }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(account),
                        org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                        org.mockito.ArgumentMatchers.any(ArmyListResp.class));
                org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                        scenario.challengeStagesWithinBudget(account, START + 60_000L)).isSameAs(selectionReached);
                assertThat(selected).hasSize(1);
                assertThat(selected.get(0)).containsExactly(new StageUnit("unit_infantry_t1", Math.min(860L, capacity)));

                org.mockito.Mockito.doCallRealMethod().when(scenario).verifyStageChallenge(
                        org.mockito.ArgumentMatchers.same(account), org.mockito.ArgumentMatchers.any(StageCfg.class),
                        org.mockito.ArgumentMatchers.anyList(), org.mockito.ArgumentMatchers.any(ArmyListResp.class));
                scenario.stageProgress = org.mockito.Mockito.mock(StageProgressRepository.class);
                scenario.stageWallet = org.mockito.Mockito.mock(PlayerWallet.class);
                scenario.inventories = org.mockito.Mockito.mock(InventoryRepository.class);
                scenario.stageMails = org.mockito.Mockito.mock(MailStore.class);
                ArmyState actual = new ArmyState();
                actual.add("unit_infantry_t1", 860L);
                org.mockito.Mockito.when(scenario.armies.findByPlayerId(account.uid))
                        .thenReturn(java.util.Optional.of(actual));
                StageCfg stage = scenario.sevenDayStages().get(0);
                RuntimeException challengeReached = new IllegalStateException("fixture production challenge reached");
                org.mockito.Mockito.when(scenario.stages.challenge(org.mockito.ArgumentMatchers.eq(account.uid),
                        org.mockito.ArgumentMatchers.any(ChallengeStageReq.class))).thenThrow(challengeReached);
                org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                        scenario.verifyStageChallenge(account, stage, selected.get(0), view)).isSameAs(challengeReached);
                org.assertj.core.api.Assertions.assertThatThrownBy(() -> scenario.verifyStageChallenge(account,
                        stage, List.of(new StageUnit("unit_infantry_t1", capacity + 1L)), view))
                        .isInstanceOf(AssertionError.class);
            }
        }
    }

    @Test
    @DisplayName("G01 fixture 成熟容量不把伤兵在训在途变可派兵且不足交互时不新增训练")
    void fixtureMatureCapacityKeepsWoundsTrainingAndSessionBounds() {
        OfflineTrainingFixture fixture = fixtureMatureCapacityTraining(4);
        long now = fixture.scenario.clock.nowMillis();
        fixture.state.admitWounded(Map.of(OfflineTrainingFixture.UNIT, 60L), 800L);
        fixture.state.startTreatment(2L * DAY / 1_000L, Map.of(), now);
        fixture.state.train(OfflineTrainingFixture.UNIT, 125L, 60L, 0L, 1, 900L, 100_000L, now);
        March inTransit = new March("fixture-mature-transit", fixture.account.uid, Coord.of(1, 1), Coord.of(2, 1),
                now, now + DAY, Map.of(OfflineTrainingFixture.UNIT, 20L), List.of(), 20L, 1,
                March.TargetType.EMPTY, null, March.Action.SCOUT);
        org.mockito.Mockito.when(fixture.scenario.marches.findByPlayerId(fixture.account.uid)).thenReturn(List.of(inTransit));
        ArmyListResp view = fixture.view();
        assertThat(view.units().get(0).wounded()).isEqualTo(60L);
        assertThat(view.trainingInUse()).isEqualTo(125L);
        assertThat(selectMarchUnits(view.units(), fixture.scenario.effectiveTroopTarget(fixture.account, view)))
                .containsExactly(new MarchUnit(OfflineTrainingFixture.UNIT, 775L));
        assertThat(fixture.scenario.accountedTroops(fixture.account)).isEqualTo(980L);

        fixture.prepare(TRAIN_INTERACTION_MILLIS - 1L);
        assertThat(fixture.scenario.huntOnce(fixture.account, now + TRAIN_INTERACTION_MILLIS - 1L)).isFalse();
        assertThat(fixture.requestCounts).isEmpty();
        org.mockito.Mockito.verify(fixture.scenario.marchService, org.mockito.Mockito.never()).send(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.any(MarchReq.class));
        assertThat(fixture.scenario.clock.nowMillis()).isEqualTo(now);
        assertThat(fixture.balance("IRON")).isEqualTo(100_000L);
        assertThat(fixture.balance("GRAIN")).isEqualTo(100_000L);

        OfflineTrainingFixture unfinished = fixtureMatureCapacityTraining(4);
        long requestedAt = unfinished.scenario.clock.nowMillis();
        unfinished.prepare(TRAIN_INTERACTION_MILLIS);
        assertThat(unfinished.requestCounts).containsExactly(40L);
        assertThat(unfinished.state.totalTroops()).isEqualTo(775L);
        assertThat(unfinished.state.totalTraining()).isEqualTo(40L);
        assertThat(unfinished.state.queue().get(OfflineTrainingFixture.UNIT).finishAt())
                .isEqualTo(requestedAt + 40_000L);
        assertThat(unfinished.scenario.clock.nowMillis()).isEqualTo(requestedAt + TRAIN_INTERACTION_MILLIS);
    }

    @Test
    @DisplayName("G01 fixture 成熟Lv39实际失败且finally保留180日双档画像Lv40按至少一档通过")
    void fixtureMatureCapacityStrictGoalKeepsFortyAndFailureSummary() throws Exception {
        Path failedDirectory = Files.createTempDirectory("ironoath-mature-goal-failed-");
        Path passedDirectory = Files.createTempDirectory("ironoath-mature-goal-passed-");
        try {
            G01ProductionReachabilityTest failed = fixtureMatureCapacityGoal(39, 8);
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> failed.finishExperiment(failedDirectory, true))
                    .isInstanceOf(AssertionError.class).hasMessageContaining("original Lv40 target within 180 days");
            var failedSummary = json.readTree(Files.readString(failedDirectory.resolve("summary.json")));
            assertThat(failedSummary.path("completed").asBoolean()).isFalse();
            assertThat(failedSummary.path("observationDays").asInt()).isEqualTo(180);
            assertThat(failedSummary.path("matureMonsterGoal").path("requiredLevel").asInt()).isEqualTo(40);
            assertThat(failedSummary.path("matureMonsterGoal").path("observedDay").asInt()).isEqualTo(180);
            assertThat(failedSummary.path("matureMonsterGoal").path("met").asBoolean()).isFalse();
            assertThat(failedSummary.path("matureMonsterGoal").path("strategies").size()).isEqualTo(2);
            assertThat(failedSummary.path("accounts").size()).isEqualTo(2);
            for (var profile : failedSummary.path("accounts")) {
                assertThat(profile.path("milestones").size()).isEqualTo(4);
                assertThat(profile.path("milestones").has("180")).isTrue();
                assertThat(profile.path("final").path("fixtureProfileRetained").asBoolean()).isTrue();
                assertThat(profile.path("final").path("monsterTargetReached").asBoolean()).isFalse();
            }

            G01ProductionReachabilityTest passed = fixtureMatureCapacityGoal(40, 39);
            passed.finishExperiment(passedDirectory, true);
            var passedSummary = json.readTree(Files.readString(passedDirectory.resolve("summary.json")));
            assertThat(passedSummary.path("completed").asBoolean()).isTrue();
            assertThat(passedSummary.path("matureMonsterGoal").path("met").asBoolean()).isTrue();
            assertThat(passedSummary.path("matureMonsterGoal").path("completedStrategies").size()).isEqualTo(1);
            assertThat(passedSummary.path("matureMonsterGoal").path("completedStrategies").get(0).asText())
                    .isEqualTo("mature-target");
            assertThat(passedSummary.path("accounts").get(1).path("final").path("monsterTargetReached").asBoolean())
                    .isFalse();
        } finally {
            Files.deleteIfExists(failedDirectory.resolve("summary.json"));
            Files.deleteIfExists(failedDirectory);
            Files.deleteIfExists(passedDirectory.resolve("summary.json"));
            Files.deleteIfExists(passedDirectory);
        }
    }

    @Test
    @DisplayName("G01 fixture 生产世界上界9与50级目录分列并保留成熟Lv40目标")
    void fixtureWorldMonsterTargetPreconditionsUsesProductionBoundsAndCatalog() {
        G01ProductionReachabilityTest scenario = fixtureSchedulingScenario();
        scenario.world = world;
        var diagnostic = json.valueToTree(scenario.diagnoseWorldMonsterTargetPreconditions());
        assertThat(diagnostic.path("evaluated").asBoolean()).isTrue();
        assertThat(diagnostic.path("worldSize").asInt()).isEqualTo(512);
        assertThat(diagnostic.path("coordinateMax").asInt()).isEqualTo(511);
        assertThat(diagnostic.path("center").path("x").asInt()).isEqualTo(256);
        assertThat(diagnostic.path("center").path("y").asInt()).isEqualTo(256);
        assertThat(diagnostic.path("distanceMetric").asText()).isEqualTo("CHEBYSHEV");
        assertThat(diagnostic.path("maximumRingDistance").asInt()).isEqualTo(256);
        assertThat(diagnostic.path("monsterLevelRing").asInt()).isEqualTo(32);
        assertThat(diagnostic.path("formulaMaximumLevel").asInt()).isEqualTo(9);
        assertThat(diagnostic.path("catalogMaximumLevel").asInt()).isEqualTo(50);
        assertThat(diagnostic.path("naturalLevelUpperBound").asInt()).isEqualTo(9);
        assertThat(diagnostic.path("naturalMonsterDensityPositive").asBoolean()).isTrue();
        assertThat(diagnostic.path("actualTargetPresenceVerified").asBoolean()).isFalse();
        assertThat(diagnostic.path("strategies").size()).isEqualTo(6);
        int matureTargets = 0;
        for (var strategy : diagnostic.path("strategies")) {
            assertThat(strategy.path("monsterTarget").asInt()).isPositive();
            assertThat(strategy.path("actualTargetPresenceVerified").asBoolean()).isFalse();
            boolean mature = MATURE_CAPACITY_STRATEGIES.contains(strategy.path("strategy").asText());
            assertThat(strategy.path("withinNaturalLevelUpperBound").asBoolean()).isEqualTo(!mature);
            assertThat(strategy.path("blockedByNaturalGeneration").asBoolean()).isEqualTo(mature);
            if (mature) {
                matureTargets++;
                assertThat(strategy.path("monsterTarget").asInt()).isEqualTo(40);
            }
        }
        assertThat(matureTargets).isEqualTo(2);
    }

    @Test
    @DisplayName("G01 fixture 自然等级上界遵守目录封顶且零密度声明全部目标受阻")
    void fixtureWorldMonsterTargetPreconditionsRespectsCatalogCapAndZeroDensity() {
        G01ProductionReachabilityTest scenario = fixtureSchedulingScenario();
        scenario.world = org.mockito.Mockito.mock(WorldAppService.class);
        WorldGenerator.Rules rules = world.rules();
        WorldGenerator.Catalog catalog = world.catalog();
        org.mockito.Mockito.when(scenario.world.rules()).thenReturn(rules);
        org.mockito.Mockito.when(scenario.world.catalog()).thenReturn(new WorldGenerator.Catalog(
                catalog.monsterIdsByLevel().subList(0, 4), catalog.resourceTypes()));
        var capped = json.valueToTree(scenario.diagnoseWorldMonsterTargetPreconditions());
        assertThat(capped.path("formulaMaximumLevel").asInt()).isEqualTo(9);
        assertThat(capped.path("catalogMaximumLevel").asInt()).isEqualTo(4);
        assertThat(capped.path("naturalLevelUpperBound").asInt()).isEqualTo(4);
        for (var strategy : capped.path("strategies")) {
            assertThat(strategy.path("blockedByNaturalGeneration").asBoolean())
                    .isEqualTo(strategy.path("monsterTarget").asInt() > 4);
        }

        org.mockito.Mockito.when(scenario.world.catalog()).thenReturn(catalog);
        org.mockito.Mockito.when(scenario.world.rules()).thenReturn(new WorldGenerator.Rules(
                rules.worldSize(), rules.chunkSize(), rules.viewportChunks(), rules.payloadMaxBytes(),
                0L, rules.resourceDensityFixed(), rules.monsterLevelRing(), rules.spawnMargin(), rules.seed()));
        var empty = json.valueToTree(scenario.diagnoseWorldMonsterTargetPreconditions());
        assertThat(empty.path("naturalMonsterDensityPositive").asBoolean()).isFalse();
        assertThat(empty.path("naturalLevelUpperBound").asInt()).isEqualTo(9);
        for (var strategy : empty.path("strategies")) {
            assertThat(strategy.path("blockedByNaturalGeneration").asBoolean()).isTrue();
            assertThat(strategy.path("actualTargetPresenceVerified").asBoolean()).isFalse();
        }
    }

    @Test
    @DisplayName("G01 fixture 严格Lv40失败摘要保留输入前提快照且不重读世界")
    void fixtureWorldMonsterTargetPreconditionsSurvivesFailedStrictSummary() throws Exception {
        Path directory = Files.createTempDirectory("ironoath-world-target-failed-");
        try {
            G01ProductionReachabilityTest scenario = fixtureMatureCapacityGoal(9, 9);
            WorldGenerator.Rules rules = world.rules();
            WorldGenerator.Catalog catalog = world.catalog();
            org.mockito.Mockito.when(scenario.world.rules()).thenReturn(rules);
            org.mockito.Mockito.when(scenario.world.catalog()).thenReturn(catalog);
            scenario.worldMonsterTargetPreconditions = scenario.diagnoseWorldMonsterTargetPreconditions();
            var capturedInputs = json.valueToTree(scenario.worldMonsterTargetPreconditions);
            org.mockito.Mockito.when(scenario.world.rules()).thenThrow(new AssertionError("unexpected input reread"));
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> scenario.finishExperiment(directory, true))
                    .isInstanceOf(AssertionError.class).hasMessageContaining("original Lv40 target within 180 days");
            var summary = json.readTree(Files.readString(directory.resolve("summary.json")));
            assertThat(summary.path("completed").asBoolean()).isFalse();
            assertThat(summary.path("matureMonsterGoal").path("requiredLevel").asInt()).isEqualTo(40);
            assertThat(summary.path("matureMonsterGoal").path("met").asBoolean()).isFalse();
            assertThat(summary.path("worldMonsterTargetPreconditions")).isEqualTo(capturedInputs);
            assertThat(summary.path("accounts").size()).isEqualTo(2);
            for (var account : summary.path("accounts")) {
                assertThat(account.path("milestones").size()).isEqualTo(4);
            }
        } finally {
            Files.deleteIfExists(directory.resolve("summary.json"));
            Files.deleteIfExists(directory);
        }
    }

    private static ArmyListResp fixtureMatureCapacityView(long available, long capacity, long now) {
        var hospital = new com.ironoath.web.dto.generated.HospitalView(800L, 0L, false, null, 0L, 6L, 3_000L);
        return new ArmyListResp(List.of(unitFixture("unit_infantry_t1", UnitType.INFANTRY, 1,
                available, 0L, 0L, true)), capacity, available, 0L, 0, 1, hospital, null, now);
    }

    private OfflineTrainingFixture fixtureMatureCapacityTraining(int slot) {
        OfflineTrainingFixture fixture = new OfflineTrainingFixture(
                org.mockito.Mockito.spy(fixtureSchedulingScenario()), STRATEGIES.get(slot));
        org.mockito.Mockito.doReturn(false).when(fixture.scenario).usesOfflineTraining();
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesMatureCapacity();
        fixture.troopCap = 900L;
        fixture.perUnitSeconds = 1L;
        fixture.state.add(OfflineTrainingFixture.UNIT, 700L);
        fixture.putBalance("IRON", 100_000L);
        fixture.putBalance("GRAIN", 100_000L);
        return fixture;
    }

    private G01ProductionReachabilityTest fixtureMatureCapacityGoal(int firstHighestWin, int secondHighestWin) {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(scenario).usesMatureCapacity();
        org.mockito.Mockito.doReturn(true).when(scenario).requiresMatureMonsterGoal();
        scenario.day = 180;
        scenario.clock.advanceTo(START + 179L * DAY + Duration.ofHours(22).toMillis());
        scenario.heroes = org.mockito.Mockito.mock(HeroAppService.class);
        scenario.world = org.mockito.Mockito.mock(WorldAppService.class);
        Map<String, com.ironoath.core.player.PlayerResourceState> resources = new LinkedHashMap<>();
        for (ResourceType type : ResourceType.values()) {
            resources.put(type.name(), new com.ironoath.core.player.PlayerResourceState(
                    0L, 0L, 0L, 0L, scenario.clock.nowMillis()));
        }
        for (int slot : List.of(4, 5)) {
            Account account = new Account(STRATEGIES.get(slot), "fixture-mature-goal-" + slot, "fixture-device");
            account.highestWin = slot == 4 ? firstHighestWin : secondHighestWin;
            account.wins = 1L;
            account.profile = fields("fixtureProfileRetained", true, "army", fixtureMatureCapacityView(860L, 900L,
                    scenario.clock.nowMillis()), "effectiveTroopTarget", 900L);
            for (int milestone : List.of(7, 30, 90, 180)) {
                account.snapshots.put(milestone, fields("day", milestone, "fixtureProfileRetained", true));
            }
            PlayerSave save = PlayerSave.createNew(account.uid, account.device, "成熟目标夹具", 0,
                    scenario.clock.nowMillis(), 1, resources, com.ironoath.core.player.PlayerPower.zero(), null);
            org.mockito.Mockito.when(scenario.players.findByPlayerId(account.uid)).thenReturn(java.util.Optional.of(save));
            org.mockito.Mockito.when(scenario.heroes.troopCap(account.uid)).thenReturn(900L);
            org.mockito.Mockito.when(scenario.world.homeOf(account.uid)).thenReturn(Coord.of(slot, slot));
            scenario.accounts.add(account);
        }
        return scenario;
    }

    private void fixtureEnableCavalryLookaheadTraining(OfflineTrainingFixture fixture) {
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesTreatmentAndCavalryReserve();
        org.mockito.Mockito.doReturn(true).when(fixture.scenario).usesCavalryLookahead();
        fixture.cavalryFrontier = true;
        fixtureCavalryLookaheadList(fixture.scenario, fixture.account,
                fixtureCavalryLookaheadRows(fixture.scenario, "stage_03_04", Map.of(), Map.of()));
    }

    private List<StageEntry> fixtureCavalryLookaheadRows(G01ProductionReachabilityTest scenario, String frontier,
            Map<String, Integer> progress, Map<String, StageUnitRule> restrictions) {
        List<StageCfg> required = scenario.sevenDayStages();
        int frontierIndex = frontier == null ? required.size() : required.stream().map(StageCfg::id).toList().indexOf(frontier);
        assertThat(frontierIndex).isGreaterThanOrEqualTo(0);
        List<StageEntry> rows = new ArrayList<>();
        for (int index = 0; index < required.size(); index++) {
            StageCfg stage = required.get(index);
            int stars = progress.getOrDefault(stage.id(), index < frontierIndex ? 3 : 0);
            StageUnitRule rule = restrictions.getOrDefault(stage.id(), StageUnitRule.valueOf(stage.unitRestriction().name()));
            rows.add(new StageEntry(stage.id(), stage.chapterId(), stage.stageNo(), stage.name(),
                    stage.staminaCost(), stage.roundLimit(),
                    com.ironoath.web.dto.generated.UnitRestriction.valueOf(rule.name()),
                    com.ironoath.web.dto.generated.BossMechanic.valueOf(stage.bossMechanic().name()),
                    index <= frontierIndex || stars > 0, null, stars > 0,
                    new com.ironoath.web.dto.generated.StageProgressView(stage.id(), stars, stars > 0,
                            stars >= 2, stars >= 3, 0, 0, 0)));
        }
        return rows;
    }

    private void fixtureCavalryLookaheadList(G01ProductionReachabilityTest scenario, Account account, List<StageEntry> rows) {
        org.mockito.Mockito.when(scenario.stages.list(account.uid)).thenAnswer(invocation ->
                new com.ironoath.web.dto.generated.StageListResp(rows, 100, scenario.clock.nowMillis()));
    }

    private void fixtureReserveFrontier(G01ProductionReachabilityTest scenario, Account account, String frontier) {
        List<StageEntry> entries = scenario.sevenDayStages().stream().map(stage -> new StageEntry(
                stage.id(), stage.chapterId(), stage.stageNo(), stage.name(), stage.staminaCost(), stage.roundLimit(),
                com.ironoath.web.dto.generated.UnitRestriction.valueOf(stage.unitRestriction().name()),
                com.ironoath.web.dto.generated.BossMechanic.valueOf(stage.bossMechanic().name()),
                stage.id().equals(frontier), null, false,
                new com.ironoath.web.dto.generated.StageProgressView(stage.id(), 0, false, false, false, 0, 0, 0))).toList();
        org.mockito.Mockito.when(scenario.stages.list(account.uid)).thenAnswer(invocation ->
                new com.ironoath.web.dto.generated.StageListResp(entries, 100, scenario.clock.nowMillis()));
    }

    private OfflineTrainingFixture fixtureOfflineTraining() {
        return new OfflineTrainingFixture(org.mockito.Mockito.spy(fixtureSchedulingScenario()));
    }

    private final class OfflineTrainingFixture {
        private static final String UNIT = "unit_infantry_t1";
        private final G01ProductionReachabilityTest scenario;
        private final Account account;
        private final ArmyState state = new ArmyState();
        private final PlayerSave wallet;
        private final List<Long> requestTimes = new ArrayList<>();
        private final List<Long> requestCounts = new ArrayList<>();
        private long troopCap = 510L;
        private long batchMax = 100_000L;
        private int queueSlotsMax = 1;
        private long perUnitSeconds = 60L;
        private boolean applyDebit = true;
        private long receiptDelayMillis;
        private boolean cavalryFrontier;

        private OfflineTrainingFixture(G01ProductionReachabilityTest scenario) {
            this(scenario, STRATEGIES.get(6));
        }

        private OfflineTrainingFixture(G01ProductionReachabilityTest scenario, Strategy strategy) {
            // Real ArmyState validates capacity and retains the queue. Application services are
            // isolated doubles, so these fixtures do not establish seven-day reachability.
            this.scenario = scenario;
            this.account = new Account(strategy, "fixture-offline-training", "fixture-device");
            scenario.day = 1;
            scenario.clock.advanceTo(sessionStart(account.strategy, 1));
            org.mockito.Mockito.doReturn(true).when(scenario).usesOfflineTraining();
            scenario.configs = org.mockito.Mockito.spy(scenario.configs);
            org.mockito.Mockito.doAnswer(invocation -> batchMax).when(scenario.configs).longParam("TRAIN_BATCH_MAX");
            account.marchHeroes = List.of("fixture-hero");
            state.add(UNIT, 75L);
            wallet = PlayerSave.createNew(account.uid, account.device, "离线训练夹具", 0,
                    scenario.clock.nowMillis(), 1,
                    Map.of("IRON", new com.ironoath.core.player.PlayerResourceState(
                                    4_759L, 1_000_000L, 0L, 0L, scenario.clock.nowMillis()),
                            "GRAIN", new com.ironoath.core.player.PlayerResourceState(
                                    15_387L, 1_000_000L, 0L, 0L, scenario.clock.nowMillis())),
                    com.ironoath.core.player.PlayerPower.zero(), null);
            org.mockito.Mockito.when(scenario.players.findByPlayerId(account.uid)).thenReturn(java.util.Optional.of(wallet));
            org.mockito.Mockito.when(scenario.armies.findByPlayerId(account.uid)).thenReturn(java.util.Optional.of(state));
            org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation -> view());
            org.mockito.Mockito.when(scenario.army.train(org.mockito.ArgumentMatchers.eq(account.uid),
                    org.mockito.ArgumentMatchers.any(TrainReq.class))).thenAnswer(invocation -> train(invocation.getArgument(1)));
            fixtureStageWaitList(scenario, account);
        }

        private void prepare(long remainingMillis) {
            scenario.prepareArmy(account, scenario.clock.nowMillis() + remainingMillis);
        }

        private long balance(String resource) {
            return wallet.resources().get(resource).current();
        }

        private void putBalance(String resource, long amount) {
            wallet.putResource(resource, new com.ironoath.core.player.PlayerResourceState(
                    amount, 1_000_000L, 0L, 0L, scenario.clock.nowMillis()));
        }

        private ArmyListResp view() {
            long now = scenario.clock.nowMillis();
            state.collectFinished(now);
            List<UnitView> units = new ArrayList<>();
            var infantry = state.queue().get(UNIT);
            units.add(new UnitView(UNIT, "夹具步兵", UnitType.INFANTRY, 1,
                    state.countOf(UNIT), state.wounded().getOrDefault(UNIT, 0L), infantry == null ? 0L : infantry.count(),
                    infantry == null ? null : infantry.finishAt(), infantry == null ? null : infantry.remainingSeconds(now),
                    true, null, perUnitSeconds, List.of(new ResourceAmount(ResourceType.IRON, 30L),
                            new ResourceAmount(ResourceType.GRAIN, 20L))));
            var cavalry = state.queue().get("unit_cavalry_t1");
            if (cavalryFrontier || cavalry != null) {
                units.add(new UnitView("unit_cavalry_t1", "夹具骑兵", UnitType.CAVALRY, 1,
                        state.countOf("unit_cavalry_t1"), state.wounded().getOrDefault("unit_cavalry_t1", 0L),
                        cavalry == null ? 0L : cavalry.count(), cavalry == null ? null : cavalry.finishAt(),
                        cavalry == null ? null : cavalry.remainingSeconds(now), true, null,
                        cavalryFrontier ? perUnitSeconds : 60L,
                        cavalryFrontier ? List.of(new ResourceAmount(ResourceType.IRON, 30L),
                                new ResourceAmount(ResourceType.GRAIN, 20L)) : List.of()));
            }
            var hospital = new com.ironoath.web.dto.generated.HospitalView(800L, state.totalWounded(),
                    state.treatFinishAt() != null, state.treatFinishAt(), state.treatRemainingSeconds(now), 6L, 3_000L);
            return new ArmyListResp(units, troopCap, state.totalTroops(), state.totalTraining(), state.usedSlots(),
                    queueSlotsMax, hospital, null, now);
        }

        private com.ironoath.web.dto.generated.TrainResp train(TrainReq request) {
            long now = scenario.clock.nowMillis();
            state.canTrain(request.unitId(), request.count(), queueSlotsMax, troopCap, batchMax);
            requestTimes.add(now);
            requestCounts.add(request.count());
            assertThat(request.unitId()).isEqualTo(cavalryFrontier ? "unit_cavalry_t1" : UNIT);
            long iron = Math.multiplyExact(request.count(), 30L);
            long grain = Math.multiplyExact(request.count(), 20L);
            assertThat(balance("IRON")).isGreaterThanOrEqualTo(iron);
            assertThat(balance("GRAIN")).isGreaterThanOrEqualTo(grain);
            if (applyDebit) {
                putBalance("IRON", balance("IRON") - iron);
                putBalance("GRAIN", balance("GRAIN") - grain);
            }
            long finish = state.train(request.unitId(), request.count(), perUnitSeconds, 0L,
                    queueSlotsMax, troopCap, batchMax, now);
            return new com.ironoath.web.dto.generated.TrainResp(request.unitId(), request.count(),
                    finish + receiptDelayMillis, (finish - now) / 1_000L, 0L,
                    List.of(new ResourceAmount(ResourceType.IRON, iron), new ResourceAmount(ResourceType.GRAIN, grain)),
                    state.totalTroops(), troopCap, now);
        }
    }

    private BoundedTreatmentIronFixture fixtureBoundedTreatmentIron(long wounded) {
        TreatmentFixture treatment = fixtureStageTreatment(wounded);
        G01ProductionReachabilityTest scenario = treatment.scenario;
        org.mockito.Mockito.doReturn(true).when(scenario).usesTechEarnedPolicy();
        org.mockito.Mockito.doReturn(true).when(scenario).usesBoundedTreatmentIron();
        scenario.day = 4;
        treatment.account.ironUsed = true;
        treatment.account.trainingBatches = MAX_TRAIN_BATCHES_PER_SESSION;
        treatment.putBalance("GOLD", 31L);
        treatment.putBalance("IRON", 8L);
        return new BoundedTreatmentIronFixture(treatment);
    }

    private static final class BoundedTreatmentIronFixture {
        private static final String ROW = "shop_res_iron_5k";
        private static final String ITEM = "item_res_iron_5k";
        private final TreatmentFixture treatment;
        private final G01ProductionReachabilityTest scenario;
        private final Map<String, Long> bagItems = new LinkedHashMap<>();
        private final List<Long> purchaseTimes = new ArrayList<>();
        private final List<Long> useTimes = new ArrayList<>();
        private final Set<String> requestIds = new LinkedHashSet<>();
        private int shelfReads;
        private int shopUsed;
        private int bagCapacity = 100;
        private int otherUsedSlots;
        private boolean shopOpen = true;
        private boolean rowVisible = true;
        private boolean rowEnabled = true;
        private boolean applyPurchaseDebit = true;
        private boolean applyPurchaseDelivery = true;
        private boolean applyUseItemDebit = true;
        private boolean applyUseCredit = true;
        private long goldDebited;
        private long itemsBought;
        private long itemsConsumed;
        private long ironCredited;

        private BoundedTreatmentIronFixture(TreatmentFixture treatment) {
            this.treatment = treatment;
            this.scenario = treatment.scenario;
            scenario.shop = org.mockito.Mockito.mock(ShopAppService.class);
            scenario.bag = org.mockito.Mockito.mock(BagAppService.class);
            scenario.stageWallet = org.mockito.Mockito.mock(com.ironoath.web.reward.PlayerWallet.class);
            String uid = treatment.account.uid;
            org.mockito.Mockito.when(scenario.stageWallet.available(org.mockito.ArgumentMatchers.eq(uid),
                    org.mockito.ArgumentMatchers.eq("IRON"), org.mockito.ArgumentMatchers.anyLong()))
                    .thenAnswer(invocation -> treatment.balance("IRON"));
            org.mockito.Mockito.when(scenario.stageWallet.capacity(org.mockito.ArgumentMatchers.eq(uid),
                    org.mockito.ArgumentMatchers.eq("IRON"), org.mockito.ArgumentMatchers.anyLong()))
                    .thenAnswer(invocation -> treatment.wallet.resources().get("IRON").cap());
            org.mockito.Mockito.when(scenario.shop.list(org.mockito.ArgumentMatchers.eq(uid),
                    org.mockito.ArgumentMatchers.eq(ShopCurrency.GOLD))).thenAnswer(invocation -> shelf());
            org.mockito.Mockito.doAnswer(invocation -> buy(invocation.getArgument(1)))
                    .when(scenario.shop).buy(org.mockito.ArgumentMatchers.eq(uid),
                            org.mockito.ArgumentMatchers.any(ShopBuyReq.class));
            org.mockito.Mockito.when(scenario.bag.list(org.mockito.ArgumentMatchers.eq(uid),
                    org.mockito.ArgumentMatchers.<String>isNull())).thenAnswer(invocation -> bagView());
            org.mockito.Mockito.doAnswer(invocation -> use(invocation.getArgument(1)))
                    .when(scenario.bag).useItem(org.mockito.ArgumentMatchers.eq(uid),
                            org.mockito.ArgumentMatchers.any(ItemUseReq.class));
            org.mockito.Mockito.doAnswer(invocation -> {
                treatment.rejectResources = treatment.balance("IRON") < treatment.wounded * 9L
                        || treatment.balance("GRAIN") < treatment.wounded * 6L;
                return treatment.treat();
            }).when(scenario.army).treat(org.mockito.ArgumentMatchers.eq(uid),
                    org.mockito.ArgumentMatchers.any(TreatReq.class));
        }

        private boolean supplement(long deadline) {
            treatment.account.growthDeadline = deadline;
            return scenario.supplementTreatmentIronWithinBudget(treatment.account, treatment.view(), deadline);
        }

        private long itemCount() {
            return bagItems.getOrDefault(ITEM, 0L);
        }

        private com.ironoath.web.dto.generated.ShopListResp shelf() {
            shelfReads++;
            boolean purchasable = shopOpen && rowEnabled && shopUsed < 30 && treatment.balance("GOLD") >= 25L;
            var row = new com.ironoath.web.dto.generated.ShopRowView(ROW, ITEM, null, "铁箱(5千)",
                    ShopCurrency.GOLD, 25L, com.ironoath.web.dto.generated.ShopRefresh.DAILY,
                    30, shopUsed, Math.max(0, 30 - shopUsed), 0, purchasable,
                    purchasable ? null : "夹具货架当前不可购买");
            return new com.ironoath.web.dto.generated.ShopListResp(ShopCurrency.GOLD, shopOpen, null,
                    rowVisible ? List.of(row) : List.of(), treatment.balance("GOLD"), scenario.clock.nowMillis());
        }

        private BagListResp bagView() {
            List<com.ironoath.web.dto.generated.BagItem> items = bagItems.entrySet().stream()
                    .filter(entry -> entry.getValue() > 0L)
                    .map(entry -> new com.ironoath.web.dto.generated.BagItem(entry.getKey(), "铁箱(5千)", "RESOURCE",
                            com.ironoath.web.dto.generated.ItemRarity.N, "", entry.getValue(), 500L, 0L,
                            "GRANT_RESOURCE", 0, "IRON")).toList();
            return new BagListResp(items, otherUsedSlots + items.size(), bagCapacity);
        }

        private com.ironoath.web.dto.generated.ShopBuyResp buy(ShopBuyReq request) {
            purchaseTimes.add(scenario.clock.nowMillis());
            assertThat(requestIds.add(request.requestId())).as("buy and use retain distinct request ids").isTrue();
            assertThat(request.rowId()).isEqualTo(ROW);
            assertThat(request.currency()).isEqualTo(ShopCurrency.GOLD);
            assertThat(request.count()).isEqualTo(1);
            if (!shopOpen || !rowEnabled || shopUsed >= 30) {
                throw new BizException(ErrorCode.SHOP_LIMIT_REACHED, "fixture row is unavailable");
            }
            if (treatment.balance("GOLD") < 25L) {
                throw new BizException(ErrorCode.RESOURCE_NOT_ENOUGH, "fixture GOLD is insufficient");
            }
            long receiptBalance = treatment.balance("GOLD") - 25L;
            if (applyPurchaseDebit) {
                setBalance("GOLD", receiptBalance);
                goldDebited += 25L;
            }
            if (applyPurchaseDelivery) {
                bagItems.merge(ITEM, 1L, Long::sum);
                itemsBought++;
            }
            shopUsed++;
            return new com.ironoath.web.dto.generated.ShopBuyResp(ROW, ITEM, null, 1, ShopCurrency.GOLD,
                    25L, receiptBalance, shopUsed, 30 - shopUsed, scenario.clock.nowMillis());
        }

        private com.ironoath.web.dto.generated.ItemUseResp use(ItemUseReq request) {
            useTimes.add(scenario.clock.nowMillis());
            assertThat(requestIds.add(request.requestId())).as("buy and use retain distinct request ids").isTrue();
            assertThat(request.itemId()).isEqualTo(ITEM);
            assertThat(request.count()).isEqualTo(1L);
            if (itemCount() < 1L) {
                throw new BizException(ErrorCode.ITEM_NOT_ENOUGH, "fixture iron box is absent");
            }
            if (applyUseItemDebit) {
                bagItems.compute(ITEM, (key, value) -> value == 1L ? null : value - 1L);
                itemsConsumed++;
            }
            long room = Math.max(0L, treatment.wallet.resources().get("IRON").cap() - treatment.balance("IRON"));
            long credited = Math.min(5_000L, room);
            long overflow = 5_000L - credited;
            if (applyUseCredit) {
                setBalance("IRON", treatment.balance("IRON") + credited);
                ironCredited += credited;
            }
            List<ResourceAmount> granted = credited == 0L ? List.of()
                    : List.of(new ResourceAmount(ResourceType.IRON, credited));
            List<ResourceAmount> overflowAmounts = overflow == 0L ? List.of()
                    : List.of(new ResourceAmount(ResourceType.IRON, overflow));
            return new com.ironoath.web.dto.generated.ItemUseResp(1L, granted, overflowAmounts,
                    overflow == 0L ? null : "fixture-iron-overflow", null, null, scenario.clock.nowMillis());
        }

        private void setBalance(String resource, long value) {
            var before = treatment.wallet.resources().get(resource);
            treatment.wallet.putResource(resource, new com.ironoath.core.player.PlayerResourceState(
                    value, before.cap(), before.protectedAmount(), before.perHour(), scenario.clock.nowMillis()));
        }
    }

    private TreatmentFixture fixtureStageTreatment(long wounded) {
        return fixtureStageTreatment(wounded, STRATEGIES.get(6).troopTarget());
    }

    private TreatmentFixture fixtureStageTreatment(long wounded, long troopTarget) {
        G01ProductionReachabilityTest scenario = org.mockito.Mockito.spy(fixtureSchedulingScenario());
        org.mockito.Mockito.doReturn(true).when(scenario).usesStageTreatmentRecovery();
        Strategy original = STRATEGIES.get(6);
        Strategy strategy = new Strategy(original.name(), original.weekdays(), original.minutes(), original.cityTarget(),
                troopTarget, original.monsterTarget(), original.huntsPerSession(), original.cooperative(), original.buyIron());
        TreatmentFixture fixture = new TreatmentFixture(scenario, strategy, wounded);
        fixtureStageWaitList(scenario, fixture.account);
        return fixture;
    }

    private static final class TreatmentFixture {
        private final G01ProductionReachabilityTest scenario;
        private final Account account;
        private final PlayerSave wallet;
        private final List<Long> requestTimes = new ArrayList<>();
        private final List<Long> challengeTimes = new ArrayList<>();
        private long wounded;
        private long available;
        private long troopCap = 800L;
        private Long finishAt;
        private long receiptDelayMillis;
        private boolean collectAtDue = true;
        private boolean discardAtDue;
        private boolean keepWoundsAtDue;
        private boolean rejectResources;
        private boolean applyDebit = true;

        private TreatmentFixture(G01ProductionReachabilityTest scenario, Strategy strategy, long wounded) {
            // Isolated service doubles and a real in-memory wallet prove scheduling and debit assertions only.
            // The separate seven-day production-service experiment supplies reachability evidence.
            this.scenario = scenario;
            this.account = new Account(strategy, "fixture-stage-treatment", "fixture-device");
            this.account.marchHeroes = List.of("fixture-hero");
            this.wounded = wounded;
            this.wallet = PlayerSave.createNew(account.uid, "fixture-device", "治疗调度夹具", 0,
                    scenario.clock.nowMillis(), 1,
                    Map.of("IRON", new com.ironoath.core.player.PlayerResourceState(
                                    100_000L, 1_000_000L, 0L, 0L, scenario.clock.nowMillis()),
                            "GRAIN", new com.ironoath.core.player.PlayerResourceState(
                                    100_000L, 1_000_000L, 0L, 0L, scenario.clock.nowMillis()),
                            "GOLD", new com.ironoath.core.player.PlayerResourceState(
                                    0L, 1_000_000L, 0L, 0L, scenario.clock.nowMillis()),
                            "WOOD", new com.ironoath.core.player.PlayerResourceState(
                                    0L, 1_000_000L, 0L, 0L, scenario.clock.nowMillis())),
                    com.ironoath.core.player.PlayerPower.zero(), null);
            org.mockito.Mockito.when(scenario.players.findByPlayerId(account.uid)).thenReturn(java.util.Optional.of(wallet));
            org.mockito.Mockito.when(scenario.army.list(account.uid)).thenAnswer(invocation -> view());
            org.mockito.Mockito.when(scenario.army.treat(org.mockito.ArgumentMatchers.eq(account.uid),
                    org.mockito.ArgumentMatchers.any(TreatReq.class))).thenAnswer(invocation -> treat());
            org.mockito.Mockito.doAnswer(invocation -> {
                challengeTimes.add(scenario.clock.nowMillis());
                return false;
            }).when(scenario).verifyStageChallenge(org.mockito.ArgumentMatchers.same(account),
                    org.mockito.ArgumentMatchers.any(StageCfg.class), org.mockito.ArgumentMatchers.anyList(),
                    org.mockito.ArgumentMatchers.any(ArmyListResp.class));
        }

        private long balance(String resource) {
            return wallet.resources().get(resource).current();
        }

        private void putBalance(String resource, long value) {
            wallet.putResource(resource, new com.ironoath.core.player.PlayerResourceState(
                    value, 1_000_000L, 0L, 0L, scenario.clock.nowMillis()));
        }

        private ArmyListResp view() {
            long now = scenario.clock.nowMillis();
            if (finishAt != null && finishAt <= now && collectAtDue) {
                if (!keepWoundsAtDue) {
                    if (!discardAtDue) available += wounded;
                    wounded = 0L;
                }
                finishAt = null;
            }
            UnitView unit = new UnitView("unit_infantry_t1", "夹具步兵", UnitType.INFANTRY, 1,
                    available, wounded, 0L, null, null, true, null, 1L,
                    List.of(new ResourceAmount(ResourceType.IRON, 30L), new ResourceAmount(ResourceType.GRAIN, 20L)));
            var hospital = new com.ironoath.web.dto.generated.HospitalView(800L, wounded, finishAt != null,
                    finishAt, finishAt == null ? 0L : Math.max(0L, (finishAt - now + 999L) / 1_000L), 6L, 3_000L);
            return new ArmyListResp(List.of(unit), troopCap, available, 0L, 0, 1, hospital, null, now);
        }

        private com.ironoath.web.dto.generated.TreatResp treat() {
            long now = scenario.clock.nowMillis();
            requestTimes.add(now);
            if (rejectResources) throw new BizException(ErrorCode.RESOURCE_NOT_ENOUGH, "fixture rejects current settled balance");
            // The two exact integer costs are independent fixture expectations for 30/20 at ratio 0.3.
            long iron = wounded * 9L;
            long grain = wounded * 6L;
            if (applyDebit) {
                putBalance("IRON", balance("IRON") - iron);
                putBalance("GRAIN", balance("GRAIN") - grain);
            }
            finishAt = now + wounded * 6_000L + receiptDelayMillis;
            return new com.ironoath.web.dto.generated.TreatResp(wounded, true, finishAt,
                    (finishAt - now + 999L) / 1_000L,
                    List.of(new ResourceAmount(ResourceType.IRON, iron), new ResourceAmount(ResourceType.GRAIN, grain)),
                    List.of(), now);
        }

        private boolean recover(StageUnitRule rule, long deadline, Set<String> attempted) {
            return scenario.recoverStageTroopsWithinBudget(account, rule, view(), deadline, attempted, false);
        }
    }

    private static long sessionOffsetMillis(Strategy strategy) {
        int slot = STRATEGIES.indexOf(strategy);
        assertThat(slot).as("a scheduled strategy must be declared").isGreaterThanOrEqualTo(0);
        return Duration.ofHours(PRIORITY_RESEARCH_STRATEGY.equals(strategy.name()) ? 22L : slot * 4L).toMillis();
    }

    private static long sessionStart(Strategy strategy, int scheduledDay) {
        return START + (scheduledDay - 1L) * DAY + sessionOffsetMillis(strategy);
    }

    private static Map<String, Long> strategySessionOffsets() {
        Map<String, Long> offsets = new LinkedHashMap<>();
        STRATEGIES.forEach(strategy -> offsets.put(strategy.name(), sessionOffsetMillis(strategy)));
        return offsets;
    }

    private int expectedSessions(Strategy strategy, int throughDay) {
        int expected = 0;
        for (int scheduledDay = 1; scheduledDay <= throughDay; scheduledDay++) {
            long sessionStart = sessionStart(strategy, scheduledDay);
            DayOfWeek weekday = Instant.ofEpochMilli(sessionStart).atZone(BUSINESS_ZONE).getDayOfWeek();
            if (strategy.weekdays().isEmpty() || strategy.weekdays().contains(weekday)) {
                expected++;
            }
        }
        return expected;
    }

    private Account accountFor(Strategy strategy) {
        for (Account account : accounts) {
            if (account.strategy.equals(strategy)) {
                return account;
            }
        }
        String device = "g01-" + runId + "-" + strategy.name();
        var created = init.init(new PlayerInitReq(rid(), device, "成长验收" + accounts.size(), clock.nowMillis(), ""));
        Account account = new Account(strategy, created.playerId(), device);
        accounts.add(account);
        account.initial.putAll(assets(account));
        account.initialItems.putAll(itemCounts(account));
        account.initialTroops = accountedTroops(account);
        assertThat(created.cityLevel()).as("ordinary initial city, no dev boost").isEqualTo(1);
        Coord home = world.homeOf(account.uid);
        account.viewCenters.add(home);
        account.scoutCandidates.addAll(scoutCandidates((int) configs.longParam("WORLD_SIZE"),
                (int) configs.longParam("WORLD_CHUNK_SIZE")).stream()
                .sorted(Comparator.comparingInt((Coord target) -> home.distanceTo(target))
                        .thenComparingInt(Coord::x).thenComparingInt(Coord::y)).toList());
        event("ordinary-init", fields("strategy", strategy.name(), "uid", account.uid, "home", home,
                "receipt", safeReceipt(created), "initialAssets", account.initial, "initialTroops", account.initialTroops));
        return account;
    }

    private List<StageCfg> sevenDayStages() {
        List<ChapterCfg> chapters = configs.all(ChapterCfg.class).stream()
                .sorted(Comparator.comparingLong(ChapterCfg::chapterNo)).limit(3).toList();
        assertThat(chapters).as("B09 requires the first three configured chapters").hasSize(3);
        List<StageCfg> required = new ArrayList<>();
        for (ChapterCfg chapter : chapters) {
            List<StageCfg> rows = configs.all(StageCfg.class).stream()
                    .filter(stage -> stage.chapterId().equals(chapter.id()))
                    .sorted(Comparator.comparingLong(StageCfg::stageNo)).toList();
            assertThat(rows).as(chapter.id() + " has its declared ten stages").hasSize(10);
            required.addAll(rows);
        }
        assertThat(required).extracting(StageCfg::id).hasSize(30).doesNotHaveDuplicates();
        return required;
    }

    private void recordSevenDayStageGoal() throws IOException {
        List<StageCfg> required = sevenDayStages();
        List<String> completedStrategies = new ArrayList<>();
        for (Account account : accounts) {
            StageProgress persisted = stageProgress.findByPlayerId(account.uid).orElseGet(StageProgress::new);
            Map<String, StageEntry> finalList = new LinkedHashMap<>();
            stages.list(account.uid).stages().forEach(row -> finalList.put(row.stageId(), row));
            List<Map<String, Object>> rows = required.stream().map(stage -> {
                StageProgress.Record record = persisted.of(stage.id());
                return fields("stageId", stage.id(), "attempted", persisted.attempted(stage.id()),
                        "stars", record.stars(), "cleared", record.cleared(), "noLoss", record.noLoss(),
                        "withinRounds", record.withinRounds(), "bestRounds", record.bestRounds(),
                        "unlocked", finalList.get(stage.id()).unlocked(), "lockedReason", finalList.get(stage.id()).lockedReason(),
                        "unitRestriction", stage.unitRestriction(), "enemyTier", stage.enemyTier(),
                        "enemyTotal", stage.enemyInfantry() + stage.enemyCavalry() + stage.enemyArcher() + stage.enemySiege());
            }).toList();
            long fullStars = required.stream().filter(stage -> persisted.of(stage.id()).stars() == 3).count();
            if (fullStars == required.size()) {
                completedStrategies.add(account.strategy.name());
            }
            event("b09-day-seven", fields("strategy", account.strategy.name(), "uid", account.uid,
                    "requiredStageCount", required.size(), "threeStarStageCount", fullStars,
                    "cityLevel", save(account).cityLevel(), "accountedTroops", accountedTroops(account),
                    "profile", account.snapshots.get(7), "stages", rows));
        }
        sevenDayStageGoal = fields("observed", true, "day", day, "requiredStageCount", required.size(),
                "met", !completedStrategies.isEmpty(), "completedStrategies", List.copyOf(completedStrategies));
        event("b09-day-seven-goal", sevenDayStageGoal);
        timeline.flush();
        if (requiresSevenDayStageGoal()) {
            assertThat(completedStrategies)
                    .as("B09-4 requires a declared ordinary F2P strategy with all thirty stages cumulatively three-starred by day seven")
                    .isNotEmpty();
        }
    }

    private void playSession(Account account, long deadline) {
        account.sessions++;
        account.growthDeadline = deadline;
        account.growthActions = 0;
        account.freePassClaims = 0;
        account.buildSpeedups = 0;
        account.equipmentWears = 0;
        account.resourceBoxes = 0;
        account.mailClaimAttempted = false;
        account.trainingBatches = 0;
        account.offlineTrainingQueued = false;
        account.priorityResearchRequests = 0;
        account.lastActiveDay = day;
        account.lastSessionAt = clock.nowMillis();
        event("session-start", fields("strategy", account.strategy.name(), "deadline", deadline));
        var login = audit(account, "login", () -> init.init(new PlayerInitReq(
                rid(), account.device, "成长验收", clock.nowMillis(), "")));
        assertThat(login.playerId()).isEqualTo(account.uid);
        settle(account);
        claimEarnedRewards(account);
        if (account.strategy.cityTarget() > 1) {
            long stageWindow = day <= 7
                    ? Duration.ofMinutes(Math.min(10, Math.max(1, account.strategy.minutes() / 4))).toMillis() : 0L;
            long growthDeadline = deadline - stageWindow;
            account.growthDeadline = growthDeadline;
            useEarnedResourceBoxes(account);
            long buildDeadline = Math.min(growthDeadline, clock.nowMillis()
                    + Duration.ofMinutes(Math.max(3, account.strategy.minutes() / 4)).toMillis());
            buildWithinBudget(account, buildDeadline);
            claimEarnedRewards(account);
            buyNeededIron(account);
            recruitWithEarnedBalance(account);
            growEarnedHeroes(account);
            equipEarnedChapterItems(account);
            arrangeLineup(account);
            researchWithinBudget(account, growthDeadline);
            cooperate(account);
            prepareArmy(account, growthDeadline);
            for (int hunt = 0; hunt < account.strategy.huntsPerSession() && clock.nowMillis() < growthDeadline; hunt++) {
                if (!huntOnce(account, growthDeadline)) {
                    break;
                }
                claimEarnedRewards(account);
                prepareArmy(account, growthDeadline);
            }
            // A failed finite-target hunt must not discard remaining lawful training time.
            prepareArmy(account, growthDeadline);
            if (day <= 7) {
                // Preserve the reserved window even when earlier helpers finish without waiting.
                advanceAndSettle(account, Math.max(clock.nowMillis(), growthDeadline));
                account.growthDeadline = deadline;
                challengeStagesWithinBudget(account, deadline);
            }
        }
        claimEarnedRewards(account);
        captureProfile(account);
        assertThat(clock.nowMillis()).as("session budget is never extended to manufacture wins").isLessThanOrEqualTo(deadline);
        assertConservation(account);
        event("session-end", fields("strategy", account.strategy.name(),
                "priorityResearchRequests", account.priorityResearchRequests,
                "priorityResearchRequestLimit", PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name())
                        ? MAX_PRIORITY_RESEARCH_REQUESTS_PER_SESSION : 0,
                "snapshot", snapshot(account)));
    }

    private void challengeStagesWithinBudget(Account account, long deadline) {
        List<StageCfg> required = sevenDayStages();
        Map<String, Integer> attempted = new LinkedHashMap<>();
        Set<String> unavailableStages = new LinkedHashSet<>();
        Set<String> attemptedTreatments = new LinkedHashSet<>();
        for (int attempt = 0; attempt < MAX_STAGE_ATTEMPTS_PER_SESSION; attempt++) {
            if (clock.nowMillis() + STAGE_INTERACTION_MILLIS > deadline) {
                block(account, "stage-time", "reserved interaction budget exhausted at " + clock.nowMillis());
                return;
            }
            var listed = audit(account, "stage:list", () -> stages.list(account.uid));
            Map<String, StageEntry> byId = new LinkedHashMap<>();
            listed.stages().forEach(row -> byId.put(row.stageId(), row));
            List<StageEntry> candidates = required.stream().map(stage -> byId.get(stage.id()))
                    .filter(row -> row.unlocked() && row.progress().stars() < 3)
                    .filter(row -> !unavailableStages.contains(row.stageId()))
                    .filter(row -> attempted.getOrDefault(row.stageId(), 0) < (treatmentAndCavalryReserveEnabled(account)
                            ? 1 : MAX_STAGE_ATTEMPTS_PER_STAGE_PER_SESSION))
                    .toList();
            if (candidates.isEmpty()) {
                event("stage-frontier", fields("strategy", account.strategy.name(), "stages", listed.stages(),
                        "attemptedThisSession", attempted, "deferredThisSession", unavailableStages, "deadline", deadline));
                return;
            }
            StageEntry selected = candidates.stream().filter(row -> !row.progress().cleared()).findFirst()
                    .orElse(candidates.get(0));
            StageCfg config = configs.get(StageCfg.class, selected.stageId());
            if (listed.stamina() < config.staminaCost()) {
                block(account, "stage-stamina", selected.stageId() + " needs " + config.staminaCost()
                        + ", available " + listed.stamina());
                return;
            }
            ArmyListResp available;
            List<StageUnit> units;
            StageUnitRule rule = StageUnitRule.valueOf(config.unitRestriction().name());
            boolean reserveCavalry = rule != StageUnitRule.CAVALRY_ONLY && reservesFrontierCavalry(account);
            while (true) {
                available = audit(account, "stage:army", () -> army.list(account.uid));
                List<UnitView> legal = eligibleStageUnits(available, rule, reserveCavalry);
                units = selectMarchUnits(legal, effectiveTroopTarget(account, available))
                        .stream().map(row -> new StageUnit(row.unitId(), row.count())).toList();
                if (!units.isEmpty()) break;
                if (recoverStageTroopsWithinBudget(account, rule, available, deadline, attemptedTreatments, reserveCavalry)) continue;
                long now = clock.nowMillis();
                Long nextDue = marches.findByPlayerId(account.uid).stream()
                        .filter(march -> march.status() == March.Status.MARCHING
                                || march.status() == March.Status.RETURNING && march.returnArriveAt() != null)
                        .map(march -> march.status() == March.Status.RETURNING ? march.returnArriveAt() : march.arriveAt())
                        .filter(due -> due > now && due <= deadline - STAGE_INTERACTION_MILLIS)
                        .min(Long::compareTo).orElse(null);
                if (nextDue == null) break;
                // Wait for the next real owned march boundary, then read its settled troops again.
                // Strict time progress prevents a stale due record from consuming the stage loop.
                event("stage-await-march", fields("strategy", account.strategy.name(), "stageId", selected.stageId(),
                        "nextDue", nextDue, "deadline", deadline));
                advanceAndSettle(account, nextDue);
            }
            if (units.isEmpty()) {
                block(account, "stage-units", selected.stageId() + " has no available legal troops for " + rule);
                unavailableStages.add(selected.stageId());
                continue;
            }
            attempted.merge(selected.stageId(), 1, Math::addExact);
            boolean won = verifyStageChallenge(account, config, units, available);
            if (!won) {
                // Defer this failed stage until the next session can bring new growth or troops.
                unavailableStages.add(selected.stageId());
                block(account, "stage-defeat", selected.stageId() + " deferred for the rest of this session");
            }
            advanceAndSettle(account, clock.nowMillis() + STAGE_INTERACTION_MILLIS);
            claimEarnedRewards(account);
            equipEarnedChapterItems(account);
        }
        block(account, "stage-attempts", "declared per-session maximum reached");
    }

    private boolean stageTreatmentRecoveryEnabled(Account account) {
        return usesStageTreatmentRecovery() && PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name());
    }

    private boolean recoverStageTroopsWithinBudget(Account account, StageUnitRule rule, ArmyListResp beforeView,
            long deadline, Set<String> attemptedTreatments, boolean reserveCavalry) {
        if (!stageTreatmentRecoveryEnabled(account)
                || effectiveTroopTarget(account, beforeView) <= 0L) return false;
        List<UnitView> eligibleBefore = eligibleStageUnits(beforeView, rule, reserveCavalry);
        long legalBefore = legalStageTroops(eligibleBefore, false);
        if (legalBefore > 0L || legalStageTroops(eligibleBefore, true) <= 0L) return false;
        String woundSignature = stageTreatmentWounds(beforeView);
        if (attemptedTreatments.contains("stalled/" + woundSignature)) return false;
        long now = clock.nowMillis();
        long lastReadyAt = deadline - STAGE_INTERACTION_MILLIS;
        var hospital = beforeView.hospital();
        Long finishAt = hospital.treatFinishAt();
        boolean requested = false;
        if (hospital.treating()) {
            if (finishAt == null || finishAt <= now || finishAt > lastReadyAt) return false;
        } else {
            if (!growthActionAvailable(account, lastReadyAt) || hospital.used() <= 0L) return false;
            long perWoundedMillis = Math.multiplyExact(hospital.treatSecondsPerWounded(), 1_000L);
            if (perWoundedMillis <= 0L || hospital.used() > (lastReadyAt - now) / perWoundedMillis) {
                block(account, "stage-treat-time", "whole-hospital treatment cannot retain the original challenge reserve");
                return false;
            }
            long predictedFinish = Math.addExact(now, Math.multiplyExact(hospital.used(), perWoundedMillis));
            if (Math.max(now + GROWTH_INTERACTION_MILLIS, predictedFinish) > lastReadyAt) return false;
            Map<String, Long> expectedCost = stageTreatmentCost(beforeView);
            Map<String, Long> balanceBefore = assets(account);
            Map<String, Long> costBalances = new LinkedHashMap<>();
            expectedCost.keySet().forEach(resource -> costBalances.put(resource, balanceBefore.getOrDefault(resource, 0L)));
            String signature = woundSignature + "/" + costBalances;
            if (!attemptedTreatments.add(signature)) return false;
            if (expectedCost.entrySet().stream()
                    .anyMatch(cost -> balanceBefore.getOrDefault(cost.getKey(), 0L) < cost.getValue())) {
                block(account, "stage-treat-resources", "actual settled resources cannot afford whole-hospital treatment");
                return false;
            }
            try {
                var treated = audit(account, "cost:stage-treat", () -> army.treat(account.uid, new TreatReq(rid())));
                assertThat(treated.woundedCount()).as("treatment uses the observed complete hospital").isEqualTo(hospital.used());
                assertThat(treated.serverNow()).as("treatment uses the current production clock").isEqualTo(now);
                assertThat(treated.treating()).isTrue();
                assertThat(treated.treatFinishAt()).isNotNull().isGreaterThan(now);
                assertThat(amountMap(treated.cost())).as("treatment preserves per-unit production rounding").isEqualTo(expectedCost);
                Map<String, Long> balanceAfter = assets(account);
                Set<String> resources = new LinkedHashSet<>(balanceBefore.keySet());
                resources.addAll(balanceAfter.keySet());
                resources.addAll(expectedCost.keySet());
                for (String resource : resources) {
                    assertThat(balanceBefore.getOrDefault(resource, 0L) - balanceAfter.getOrDefault(resource, 0L))
                            .as("exact treatment debit before time advances for " + resource)
                            .isEqualTo(expectedCost.getOrDefault(resource, 0L));
                }
                account.declaredCosts.merge("treat", expectedCost, G01ProductionReachabilityTest::sumAmounts);
                finishAt = treated.treatFinishAt();
                requested = true;
            } catch (BizException rejected) {
                if (rejected.errorCode() != ErrorCode.RESOURCE_NOT_ENOUGH
                        && rejected.errorCode() != ErrorCode.CITY_RESOURCE_LOW) throw rejected;
                assertThat(assets(account)).as("rejected treatment cannot retain a resource debit").isEqualTo(balanceBefore);
                block(account, "stage-treat-resources", rejected.detail());
                finishAt = null;
            }
            // Every actual request, including a resource rejection, has a bounded interaction cost.
            finishGrowthAction(account);
        }
        if (finishAt != null && finishAt > clock.nowMillis() && finishAt <= lastReadyAt) {
            event("stage-await-treatment", fields("strategy", account.strategy.name(), "nextDue", finishAt,
                    "deadline", deadline, "requestedInThisWindow", requested));
            advanceAndSettle(account, finishAt);
        }
        // A late receipt keeps its real debit and queue. Never wait beyond the original reserve.
        ArmyListResp afterView = audit(account, "stage:treatment-readback", () -> army.list(account.uid));
        long legalAfter = legalStageTroops(eligibleStageUnits(afterView, rule, reserveCavalry), false);
        if (legalAfter <= legalBefore && !afterView.hospital().treating() && (requested || hospital.treating())) {
            // An accepted or already-running treatment with no queue and no returned legal troops must not be paid again.
            attemptedTreatments.add("stalled/" + stageTreatmentWounds(afterView));
        }
        event("stage-treatment-recovery", fields("strategy", account.strategy.name(), "rule", rule,
                "requestedInThisWindow", requested, "legalBefore", legalBefore, "legalAfter", legalAfter,
                "woundedBefore", hospital.used(), "woundedAfter", afterView.hospital().used(),
                "finishAt", finishAt, "deadline", deadline));
        return legalAfter > legalBefore;
    }

    private static String stageTreatmentWounds(ArmyListResp view) {
        return view.units().stream().filter(row -> row.wounded() > 0L)
                .map(row -> row.unitId() + "=" + row.wounded()).sorted().toList().toString();
    }

    private static List<UnitView> eligibleStageUnits(ArmyListResp view, StageUnitRule rule, boolean reserveCavalry) {
        return view.units().stream()
                .filter(row -> !reserveCavalry || row.type() != UnitType.CAVALRY)
                .filter(row -> rule.allows(UnitKind.valueOf(row.type().name()))).toList();
    }

    private static long legalStageTroops(List<UnitView> eligible, boolean wounded) {
        return eligible.stream().mapToLong(row -> wounded ? row.wounded() : row.count()).sum();
    }

    private static Map<String, Long> stageTreatmentCost(ArmyListResp view) {
        Map<String, Long> result = new LinkedHashMap<>();
        for (UnitView unit : view.units()) {
            if (unit.wounded() <= 0L) continue;
            for (ResourceAmount price : unit.trainCost()) {
                if (price.amount() <= 0L) continue;
                long base = Math.multiplyExact(price.amount(), unit.wounded());
                long cost = com.ironoath.common.num.FixedPoint.round(com.ironoath.common.num.FixedPoint.mul(
                        com.ironoath.common.num.FixedPoint.of(base), view.hospital().treatCostRatio()));
                result.merge(price.type().name(), cost, Math::addExact);
            }
        }
        assertThat(result).as("positive production wounds have configured treatment costs").isNotEmpty();
        return result;
    }

    private boolean noSiegeConstructionEnabled(Account account) {
        return usesNoSiegeConstruction() && PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name());
    }

    private boolean treatmentAndCavalryReserveEnabled(Account account) {
        return usesTreatmentAndCavalryReserve() && PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name());
    }

    private boolean reservesFrontierCavalry(Account account) {
        return treatmentAndCavalryReserveEnabled(account)
                && nextTrainingRestriction(account) == StageUnitRule.CAVALRY_ONLY;
    }

    private Map<String, Long> spendableGrowthBalance(Account account, ArmyListResp view,
            Map<String, Long> actual, String source) {
        if (!treatmentAndCavalryReserveEnabled(account)
                || view.hospital().used() <= 0L || view.hospital().treating()) return actual;
        long reserved = stageTreatmentCost(view).getOrDefault("IRON", 0L);
        Map<String, Long> spendable = new LinkedHashMap<>(actual);
        spendable.put("IRON", Math.max(0L, actual.getOrDefault("IRON", 0L) - reserved));
        event("treatment-iron-reserve", fields("strategy", account.strategy.name(), "source", source,
                "wounded", view.hospital().used(), "reservedIron", reserved,
                "actualIron", actual.getOrDefault("IRON", 0L), "spendableIron", spendable.get("IRON")));
        return spendable;
    }

    private boolean canBuildWithTreatmentReserve(Account account, String configId, BuildingView existing) {
        if (!treatmentAndCavalryReserveEnabled(account)) return true;
        ArmyListResp view = audit(account, "build:reserve-army", () -> army.list(account.uid));
        Map<String, Long> spendable = spendableGrowthBalance(account, view, assets(account), "build:" + configId);
        BuildingCfg config = configs.get(BuildingCfg.class, configId);
        int targetLevel = existing == null ? 1 : existing.level() + 1;
        // This is the production CityAppService iron term, using its shared Formula and curve.
        long iron = config.costBaseIron() <= 0L ? 0L : com.ironoath.common.num.FixedPoint.round(
                com.ironoath.core.formula.Formula.buildingCost(com.ironoath.common.num.FixedPoint.of(config.costBaseIron()),
                        Math.max(1, targetLevel - 1), configs.curve("BUILDING_COST").ratioFixed()));
        if (iron <= spendable.getOrDefault("IRON", 0L)) return true;
        block(account, "build-treatment-reserve", configId + " retains actual whole-hospital treatment iron");
        return false;
    }

    boolean verifyStageChallenge(Account account, StageCfg config, List<StageUnit> units, ArmyListResp armyView) {
        long now = clock.nowMillis();
        StageProgress beforeProgress = stageProgress.findByPlayerId(account.uid).orElseGet(StageProgress::new);
        StageProgress.Record old = beforeProgress.of(config.id());
        ArmyState before = armies.findByPlayerId(account.uid).orElseGet(ArmyState::new);
        Map<String, Long> beforeAvailable = new LinkedHashMap<>(before.troops());
        Map<String, Long> beforeWounded = new LinkedHashMap<>(before.wounded());
        long beforeTotal = accountedTroops(account);
        long beforeStamina = stageWallet.available(account.uid, "STAMINA", now);
        long beforeGold = stageWallet.available(account.uid, "GOLD", now);
        Map<String, Long> beforeItems = stageInventoryCounts(account);
        Set<String> beforeMailIds = new LinkedHashSet<>();
        stageMails.listOf(account.uid, now).forEach(mail -> beforeMailIds.add(mail.mailId()));
        List<String> heroesForStage = List.copyOf(account.marchHeroes);
        assertThat(heroesForStage).doesNotHaveDuplicates();
        assertThat(units).extracting(StageUnit::unitId).doesNotHaveDuplicates();
        assertThat(units.stream().mapToLong(StageUnit::count).sum())
                .isLessThanOrEqualTo(effectiveTroopTarget(account, armyView));
        StageUnitRule rule = StageUnitRule.valueOf(config.unitRestriction().name());
        for (StageUnit unit : units) {
            assertThat(unit.count()).isBetween(1L, beforeAvailable.getOrDefault(unit.unitId(), 0L));
            UnitCfg row = configs.get(UnitCfg.class, unit.unitId());
            assertThat(rule.allows(UnitKind.valueOf(row.type().name()))).isTrue();
        }
        var receipt = audit(account, "stage:challenge:" + config.id(), () -> stages.challenge(account.uid,
                new ChallengeStageReq(rid(), config.id(), units, heroesForStage)));
        var report = reports.findById(receipt.reportId()).orElseThrow();
        account.seenReports.add(receipt.reportId());
        ArmyState after = armies.findByPlayerId(account.uid).orElseGet(ArmyState::new);
        long actualDead = beforeTotal - accountedTroops(account);
        account.actualDead += actualDead;
        var persisted = stageProgress.findByPlayerId(account.uid).orElseThrow().of(config.id());
        var newMails = stageMails.listOf(account.uid, now).stream()
                .filter(mail -> !beforeMailIds.contains(mail.mailId())).toList();
        event("stage-challenge", fields("strategy", account.strategy.name(), "uid", account.uid,
                "stage", config, "units", units, "heroes", heroesForStage,
                "armyBefore", before.snapshot(), "armyAfter", after.snapshot(), "hospital", armyView.hospital(),
                "actualDead", actualDead, "receipt", receipt, "report", report, "persisted", persisted,
                "newRewardMails", newMails, "staminaBefore", beforeStamina,
                "staminaAfter", stageWallet.available(account.uid, "STAMINA", now)));

        assertThat(report.ownerId()).isEqualTo(account.uid);
        assertThat(report.attackerId()).isEqualTo(account.uid);
        assertThat(report.defenderId()).isEqualTo(config.id());
        assertThat(report.battleType()).isEqualTo(BattleType.PVE);
        assertThat(report.attackerHeroIds()).containsExactlyElementsOf(heroesForStage);
        assertThat(report.createdAt()).isEqualTo(now);
        assertThat(receipt.serverNow()).isEqualTo(now);
        assertThat(receipt.progress().stageId()).isEqualTo(config.id());
        boolean won = report.result().winner() == Winner.ATTACKER;
        boolean noLoss = won && report.result().atkDead() == 0L;
        boolean withinRounds = won && report.result().totalRounds() <= config.roundLimit();
        int earned = (won ? 1 : 0) + (noLoss ? 1 : 0) + (withinRounds ? 1 : 0);
        assertThat(receipt.stars().cleared()).isEqualTo(won);
        assertThat(receipt.stars().noLoss()).isEqualTo(noLoss);
        assertThat(receipt.stars().withinRounds()).isEqualTo(withinRounds);
        assertThat(receipt.stars().total()).isEqualTo(earned);
        assertThat(receipt.starsEarned()).isEqualTo(earned);
        Map<String, Long> requested = new LinkedHashMap<>();
        units.forEach(unit -> requested.put(unit.unitId(), unit.count()));
        Map<String, Long> losses = new LinkedHashMap<>();
        receipt.losses().forEach(loss -> losses.merge(loss.unitId(), loss.count(), Math::addExact));
        assertThat(losses.keySet()).isSubsetOf(requested.keySet());
        Set<String> allUnits = new LinkedHashSet<>(beforeAvailable.keySet());
        allUnits.addAll(after.troops().keySet());
        allUnits.addAll(beforeWounded.keySet());
        allUnits.addAll(after.wounded().keySet());
        long admitted = 0L;
        for (String unitId : allUnits) {
            long loss = beforeAvailable.getOrDefault(unitId, 0L) - after.countOf(unitId);
            long wounded = after.wounded().getOrDefault(unitId, 0L) - beforeWounded.getOrDefault(unitId, 0L);
            assertThat(loss).as("actual deduction " + unitId).isEqualTo(losses.getOrDefault(unitId, 0L));
            assertThat(loss).isBetween(0L, requested.getOrDefault(unitId, 0L));
            assertThat(wounded).as("actual admission " + unitId).isBetween(0L, loss);
            admitted += wounded;
        }
        long totalLoss = losses.values().stream().mapToLong(Long::longValue).sum();
        assertThat(totalLoss).isEqualTo(report.result().atkTotalLoss());
        assertThat(admitted).isLessThanOrEqualTo(Math.max(0L, armyView.hospital().capacity() - armyView.hospital().used()));
        assertThat(actualDead).isEqualTo(totalLoss - admitted).isGreaterThanOrEqualTo(report.result().atkDead());
        if (noLoss) {
            assertThat(actualDead).as("a no-loss star requires zero actual permanent deaths").isZero();
        }
        assertThat(receipt.staminaCost()).isEqualTo(config.staminaCost());
        assertThat(receipt.staminaCharged()).isEqualTo(won ? config.staminaCost() : 0L);
        StageProgress.Record expected = old;
        if (won) {
            int bestRounds = old.bestRounds() == 0 ? report.result().totalRounds()
                    : Math.min(old.bestRounds(), report.result().totalRounds());
            expected = new StageProgress.Record(true, old.noLoss() || noLoss, old.withinRounds() || withinRounds,
                    bestRounds, old.cleared() ? old.clearedAt() : now, old.sweepCount());
        }
        assertThat(persisted).isEqualTo(expected);
        assertThat(receipt.progress().stars()).isEqualTo(expected.stars());
        assertThat(receipt.progress().cleared()).isEqualTo(expected.cleared());
        assertThat(receipt.progress().noLoss()).isEqualTo(expected.noLoss());
        assertThat(receipt.progress().withinRounds()).isEqualTo(expected.withinRounds());
        assertThat(receipt.progress().bestRounds()).isEqualTo(expected.bestRounds());
        assertThat(receipt.progress().clearedAt()).isEqualTo(expected.clearedAt());
        assertThat(receipt.progress().sweepCount()).isEqualTo(expected.sweepCount());
        var listedAfter = audit(account, "stage:progress-readback", () -> stages.list(account.uid));
        assertThat(listedAfter.stages().stream().filter(row -> row.stageId().equals(config.id())).findFirst().orElseThrow().progress())
                .isEqualTo(receipt.progress());

        Map<String, Long> expectedRewards = new LinkedHashMap<>();
        if (won) {
            addStageReward(expectedRewards, "RESOURCE", "GOLD", config.rewardGold());
            ChapterCfg chapter = configs.get(ChapterCfg.class, config.chapterId());
            boolean chapterJustCleared = !old.cleared() && configs.all(StageCfg.class).stream()
                    .filter(stage -> stage.chapterId().equals(chapter.id()))
                    .allMatch(stage -> stage.id().equals(config.id()) || beforeProgress.cleared(stage.id()));
            if (chapterJustCleared) {
                addStageReward(expectedRewards, "RESOURCE", "GOLD", chapter.rewardGold());
                addStageReward(expectedRewards, "STAMINA", "STAMINA", chapter.rewardStamina());
                EquipCfg drop = StageEquipDrop.pick(chapter.chapterNo(), configs.all(EquipCfg.class),
                        configs.longParam("STAGE_EQUIP_SR_FROM_CHAPTER"));
                if (drop != null) {
                    addStageReward(expectedRewards, "ITEM", drop.id(), 1L);
                }
            }
        }
        Map<String, Long> receiptRewards = new LinkedHashMap<>();
        receipt.rewards().forEach(reward -> addStageReward(receiptRewards, reward.type(), reward.id(), reward.count()));
        assertThat(receiptRewards).isEqualTo(expectedRewards);
        Map<String, Long> actualRewards = new LinkedHashMap<>();
        long afterGold = stageWallet.available(account.uid, "GOLD", now);
        long afterStamina = stageWallet.available(account.uid, "STAMINA", now);
        assertThat(afterGold).isBetween(0L, stageWallet.capacity(account.uid, "GOLD", now));
        assertThat(afterStamina).isBetween(0L, stageWallet.capacity(account.uid, "STAMINA", now));
        addStageReward(actualRewards, "RESOURCE", "GOLD", afterGold - beforeGold);
        addStageReward(actualRewards, "STAMINA", "STAMINA", afterStamina - beforeStamina + receipt.staminaCharged());
        Map<String, Long> afterItems = stageInventoryCounts(account);
        Set<String> itemIds = new LinkedHashSet<>(beforeItems.keySet());
        itemIds.addAll(afterItems.keySet());
        for (String itemId : itemIds) {
            addStageReward(actualRewards, "ITEM", itemId, afterItems.getOrDefault(itemId, 0L) - beforeItems.getOrDefault(itemId, 0L));
        }
        newMails.forEach(mail -> mail.rewards().forEach(reward ->
                addStageReward(actualRewards, reward.type(), reward.id(), reward.count())));
        assertThat(actualRewards).as("configured rewards must reach actual wallets, equipment/stack inventory or new overflow mail")
                .isEqualTo(expectedRewards);
        assertConservation(account);
        return won;
    }

    private Map<String, Long> stageInventoryCounts(Account account) {
        Inventory inventory = inventories.findByPlayerId(account.uid).orElse(null);
        if (inventory == null) {
            return Map.of();
        }
        Map<String, Long> counts = new LinkedHashMap<>(inventory.snapshot());
        inventory.equipInstances().forEach(equip -> counts.merge(equip.equipId(), 1L, Math::addExact));
        return counts;
    }

    private static void addStageReward(Map<String, Long> rewards, String type, String id, long count) {
        assertThat(count).as("nonnegative delivered " + type + " " + id).isGreaterThanOrEqualTo(0L);
        if (count > 0) {
            rewards.merge(type + ":" + id, count, Math::addExact);
        }
    }

    private String selectQuestHero(List<String> offered) {
        if (usesHealingLineup() && offered.contains("hero_sr_02")) return "hero_sr_02";
        return offered.isEmpty() ? null : offered.get(0);
    }

    private void claimEarnedRewards(Account account) {
        // A bounded fixed point follows real prerequisite unlocks without assuming every configured goal is attainable.
        for (int pass = 0; pass < 8; pass++) {
            int claimed = 0;
            var questRows = audit(account, "quest:list", () -> quests.list(account.uid)).quests();
            for (var row : questRows) {
                if (row.claimable()) {
                    List<String> offered = row.heroChoices().stream().map(HeroChoice::heroId).toList();
                    String choice = selectQuestHero(offered);
                    audit(account, "quest:" + row.type() + ":" + row.questId(),
                            () -> quests.claim(account.uid, new QuestClaimReq(rid(), row.questId(), choice)));
                    if (usesHealingLineup() && choice != null) {
                        assertThat(offered).contains(choice);
                        assertThat(heroes.list(account.uid).heroes()).extracting(HeroView::heroId).contains(choice);
                        event("quest-hero-choice", fields("strategy", account.strategy.name(), "questId", row.questId(),
                                "offered", offered, "chosen", choice));
                    }
                    if (row.goalType().name().equals("EXPLORE_CHUNK")) {
                        account.explorationClaims++;
                        event("exploration-reward", fields("strategy", account.strategy.name(),
                                "questId", row.questId(), "actualProgressAtClaim", row.current()));
                    }
                    claimed++;
                }
            }
            for (var row : levelRewards.list(account.uid).rows()) {
                if (row.claimable()) {
                    audit(account, "permanent:level:" + row.level(),
                            () -> levelRewards.claim(account.uid, new LevelRewardClaimReq(rid(), row.level())));
                    claimed++;
                }
            }
            for (var row : audit(account, "activity:list", () -> activities.list(account.uid)).activities()) {
                if (row.state() == ActivityState.CLAIMABLE && !row.claimed() && !Boolean.TRUE.equals(row.automatic())) {
                    event("activity-window", fields("strategy", account.strategy.name(), "view", row));
                    audit(account, "recurring:activity:" + row.id(),
                            () -> activities.claim(account.uid, new ActivityClaimReq(row.id(), rid())));
                    claimed++;
                }
            }
            claimed += claimConfiguredFreeSources(account);
            if (claimed == 0) {
                return;
            }
        }
        block(account, "claim-pass-budget", "eight actual prerequisite/claim passes consumed");
    }

    private boolean earnedGrowth(Account account) {
        return "mature-earned-growth".equals(account.strategy.name())
                || usesTechEarnedPolicy() && PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name());
    }

    private boolean growthActionAvailable(Account account, long deadline) {
        return account.growthActions < MAX_GROWTH_ACTIONS_PER_SESSION
                && clock.nowMillis() + GROWTH_INTERACTION_MILLIS <= deadline;
    }

    private void finishGrowthAction(Account account) {
        account.growthActions++;
        advanceAndSettle(account, clock.nowMillis() + GROWTH_INTERACTION_MILLIS);
    }

    private int claimConfiguredFreeSources(Account account) {
        if (!earnedGrowth(account)) return 0;
        int claimed = 0;
        var status = audit(account, "battlepass:status", () -> battlePass.status(account.uid));
        for (var tier : status.tiers()) {
            BattlePassCfg configured = configs.all(BattlePassCfg.class).stream()
                    .filter(row -> row.tier() == tier.tier()).findFirst().orElseThrow();
            assertThat(tier.requiredPoints()).isEqualTo(configured.requiredPoints());
            assertThat(tier.reached()).isEqualTo(status.points() >= configured.requiredPoints());
            if (!tier.reached() || tier.freeClaimed()) continue;
            if (account.freePassClaims >= MAX_FREE_PASS_CLAIMS_PER_SESSION
                    || !growthActionAvailable(account, account.growthDeadline)) {
                unavailable(account, "free-battlepass", "declared free-claim or session interaction budget consumed");
                break;
            }
            RewardCheckpoint before = rewardCheckpoint(account);
            Map<String, Long> expected = new LinkedHashMap<>();
            addRewardBalance(expected, configured.freeRewardType().name(), configured.freeRewardId(),
                    configured.freeRewardCount(), before.heroes());
            attempt(account, "free-battlepass");
            var receipt = audit(account, "source:free-battlepass:" + tier.tier(), () -> battlePass.claim(account.uid,
                    new BattlePassClaimReq(rid(), tier.tier(), BattlePassTrack.FREE)));
            accepted(account, "free-battlepass");
            assertThat(receipt.track()).isEqualTo(BattlePassTrack.FREE);
            assertThat(receipt.tier()).isEqualTo(configured.tier());
            assertThat(receipt.reward().rewardType().name()).isEqualTo(configured.freeRewardType().name());
            assertThat(receipt.reward().rewardId()).isEqualTo(configured.freeRewardId());
            assertThat(receipt.reward().count()).isEqualTo(configured.freeRewardCount());
            var after = audit(account, "battlepass:claim-readback", () -> battlePass.status(account.uid));
            assertThat(after.points()).isEqualTo(status.points());
            assertThat(after.paidUnlocked()).isEqualTo(status.paidUnlocked());
            assertThat(after.tiers().stream().filter(row -> row.tier() == tier.tier()).findFirst().orElseThrow()
                    .freeClaimed()).isTrue();
            assertThat(after.tiers().stream().map(row -> fields("tier", row.tier(), "claimed", row.paidClaimed())).toList())
                    .isEqualTo(status.tiers().stream().map(row -> fields("tier", row.tier(), "claimed", row.paidClaimed())).toList());
            verifyGrowthDelivery(account, "free-battlepass", expected, before, receipt);
            observed(account, "free-battlepass");
            account.freePassClaims++;
            claimed++;
            finishGrowthAction(account);
        }
        if (claimed == 0) unavailable(account, "free-battlepass", "no reached, unclaimed free tier within the declared budget");
        return claimed + claimExistingProductionMail(account);
    }

    private int claimExistingProductionMail(Account account) {
        if (account.mailClaimAttempted || !growthActionAvailable(account, account.growthDeadline)) return 0;
        var listed = audit(account, "mail:list", () -> mail.list(account.uid));
        var candidates = listed.mails().stream().filter(row -> !row.claimed() && !row.rewards().isEmpty()).toList();
        if (candidates.isEmpty()) {
            unavailable(account, "mail-claim", "production has not produced a claimable, unexpired attachment");
            return 0;
        }
        if (candidates.stream().flatMap(row -> row.rewards().stream())
                .anyMatch(row -> !Set.of("RESOURCE", "STAMINA", "ITEM", "HERO", "HERO_FRAGMENT").contains(row.type()))) {
            unavailable(account, "mail-claim", "an actual attachment type has no independent G01 balance representation");
            return 0;
        }
        RewardCheckpoint before = rewardCheckpoint(account);
        Map<String, Long> promised = unclaimedMailBalances(account, before.heroes());
        var beforeRecords = stageMails.listOf(account.uid, clock.nowMillis());
        account.mailClaimAttempted = true;
        attempt(account, "mail-claim");
        var receipt = audit(account, "source:production-mail", () -> mail.claimAll(account.uid, new MailClaimAllReq(rid())));
        accepted(account, "mail-claim");
        var afterRecords = stageMails.listOf(account.uid, clock.nowMillis());
        Map<String, MailStore.MailRecord> afterById = new LinkedHashMap<>();
        afterRecords.forEach(row -> afterById.put(row.mailId(), row));
        long transitioned = beforeRecords.stream().filter(row -> row.claimable(clock.nowMillis()))
                .filter(row -> afterById.get(row.mailId()) != null && afterById.get(row.mailId()).claimedAt() != null).count();
        assertThat(receipt.claimed()).isEqualTo(Math.toIntExact(transitioned));
        Map<String, Long> actual = balanceDelta(before.balances(), rewardBalances(account));
        Map<String, Long> receiptBalances = new LinkedHashMap<>();
        receipt.rewards().forEach(row -> addRewardBalance(receiptBalances, row.type(), row.id(), row.count(), before.heroes()));
        assertThat(actual).as("mail receipt reports actual delivered assets").isEqualTo(receiptBalances);
        Map<String, Long> retained = unclaimedMailBalances(account, before.heroes());
        Map<String, Long> accounted = sumAmounts(actual, retained);
        accounted.entrySet().removeIf(entry -> entry.getValue() == 0L);
        assertThat(accounted).as("pre-existing production attachments remain either delivered or in actual unclaimed mail")
                .isEqualTo(promised);
        for (var failed : receipt.failed()) {
            assertThat(afterById).containsKey(failed.mailId());
            assertThat(afterById.get(failed.mailId()).claimable(clock.nowMillis())).isTrue();
            unavailable(account, "mail-claim", failed.reason());
        }
        Map<String, Long> netAssetChange = balanceDelta(promised, accounted);
        assertThat(netAssetChange).as("claiming existing mail transfers attachments without creating new assets").isEmpty();
        recordGrowthSource(account, "production-mail", netAssetChange, fields("promised", promised,
                "deliveredToWalletOrInventory", actual, "retained", retained,
                "accountingBasis", "owned assets plus unclaimed production attachments",
                "candidates", candidates, "receipt", receipt));
        if (receipt.claimed() > 0) observed(account, "mail-claim");
        finishGrowthAction(account);
        return receipt.claimed();
    }

    private void useEarnedResourceBoxes(Account account) {
        if (!earnedGrowth(account)) return;
        while (account.resourceBoxes < MAX_RESOURCE_BOXES_PER_SESSION) {
            if (!growthActionAvailable(account, account.growthDeadline)) return;
            var candidate = bag.list(account.uid, null).items().stream()
                    .filter(row -> row.count() > 0 && "GRANT_RESOURCE".equals(row.effectKind()))
                    .filter(row -> {
                        ItemCfg configured = configs.get(ItemCfg.class, row.itemId());
                        return configured.effectValue() <= stageWallet.capacity(account.uid, configured.effectTarget(), clock.nowMillis())
                                - stageWallet.available(account.uid, configured.effectTarget(), clock.nowMillis());
                    }).findFirst().orElse(null);
            if (candidate == null) {
                unavailable(account, "earned-resource-use", "no actually owned resource box fits the settled wallet capacity");
                return;
            }
            ItemCfg configured = configs.get(ItemCfg.class, candidate.itemId());
            RewardCheckpoint before = rewardCheckpoint(account);
            Map<String, Long> expected = new LinkedHashMap<>();
            mergeBalance(expected, "ITEM:" + candidate.itemId(), -1L);
            addRewardBalance(expected, "RESOURCE", configured.effectTarget(), configured.effectValue(), before.heroes());
            attempt(account, "earned-resource-use");
            var receipt = audit(account, "cost:earned-resource-use:" + candidate.itemId(),
                    () -> bag.useItem(account.uid, new ItemUseReq(rid(), candidate.itemId(), 1L, null)));
            accepted(account, "earned-resource-use");
            assertThat(receipt.consumed()).isEqualTo(1L);
            assertThat(receipt.overflow()).isEmpty();
            assertThat(receipt.mailId()).isNull();
            assertThat(amountMap(receipt.granted())).isEqualTo(Map.of(configured.effectTarget(), configured.effectValue()));
            verifyGrowthDelivery(account, "earned-resource-use", expected, before, receipt);
            observed(account, "earned-resource-use");
            account.resourceBoxes++;
            finishGrowthAction(account);
        }
    }

    private boolean useEarnedBuildSpeedup(Account account, CityListResp view, long deadline) {
        if (!earnedGrowth(account) || account.buildSpeedups > 0 || !growthActionAvailable(account, deadline)) return false;
        var target = view.buildings().stream().filter(row -> row.finishAt() != null && row.remainingSeconds() != null
                && row.remainingSeconds() > 0L).findFirst().orElse(null);
        var item = bag.list(account.uid, null).items().stream()
                .filter(row -> row.count() > 0 && "REDUCE_BUILD_SECONDS".equals(row.effectKind())).findFirst().orElse(null);
        if (target == null || item == null) {
            unavailable(account, "earned-build-speedup", "no actual build queue and owned building speedup pair");
            return false;
        }
        ItemCfg configured = configs.get(ItemCfg.class, item.itemId());
        long expectedSeconds = Math.min(target.remainingSeconds(), configured.effectValue());
        RewardCheckpoint before = rewardCheckpoint(account);
        attempt(account, "earned-build-speedup");
        var receipt = audit(account, "cost:earned-build-speedup", () -> bag.useItem(account.uid,
                new ItemUseReq(rid(), item.itemId(), 1L, target.id())));
        accepted(account, "earned-build-speedup");
        assertThat(receipt.consumed()).isEqualTo(1L);
        assertThat(receipt.reducedSeconds()).isEqualTo(expectedSeconds);
        var stored = audit(account, "city:speedup-readback", () -> city.list(account.uid)).buildings().stream()
                .filter(row -> row.id().equals(target.id())).findFirst().orElseThrow();
        if (expectedSeconds == target.remainingSeconds()) {
            assertThat(stored.level()).isEqualTo(target.level() + 1);
            assertThat(stored.finishAt()).isNull();
        } else {
            assertThat(stored.finishAt()).isEqualTo(target.finishAt() - expectedSeconds * 1000L);
        }
        verifyGrowthDelivery(account, "earned-build-speedup", Map.of("ITEM:" + item.itemId(), -1L), before, receipt);
        observed(account, "earned-build-speedup");
        account.buildSpeedups++;
        finishGrowthAction(account);
        return true;
    }

    private void equipEarnedChapterItems(Account account) {
        if (!earnedGrowth(account)) return;
        while (account.equipmentWears < MAX_EQUIPMENT_WEARS_PER_SESSION
                && growthActionAvailable(account, account.growthDeadline)) {
            var instances = audit(account, "equip:list", () -> equipment.list(account.uid)).instances();
            var owned = heroes.list(account.uid).heroes();
            var candidate = instances.stream().filter(row -> row.wornByHeroId() == null)
                    .filter(row -> owned.stream().anyMatch(hero -> hero.level() >= configs.get(EquipCfg.class, row.equipId()).requireLevel()
                            && hero.equips().stream().noneMatch(worn -> worn.slot() == row.slot())))
                    .sorted(Comparator.comparingLong((com.ironoath.web.dto.generated.EquipInstanceView row) ->
                            row.mightFixed() + row.commandFixed() + row.wisdomFixed()).reversed())
                    .findFirst().orElse(null);
            if (candidate == null) {
                unavailable(account, "hero-equip", "no actual unworn instance fits an owned hero level and empty slot");
                return;
            }
            EquipCfg configured = configs.get(EquipCfg.class, candidate.equipId());
            HeroView beforeHero = owned.stream().filter(hero -> hero.level() >= configured.requireLevel()
                            && hero.equips().stream().noneMatch(worn -> worn.slot() == candidate.slot()))
                    .max(Comparator.comparingLong(HeroView::power)).orElseThrow();
            long[] beforeFlat = configuredEquipTotals(beforeHero, instances);
            var beforeByUid = instances.stream().collect(java.util.stream.Collectors.toMap(
                    row -> row.uid(), row -> row));
            RewardCheckpoint before = rewardCheckpoint(account);
            long beforeCap = heroes.troopCap(account.uid);
            attempt(account, "hero-equip");
            var receipt = audit(account, "hero:equip:" + candidate.equipId(), () -> heroes.equip(account.uid,
                    new HeroEquipReq(rid(), beforeHero.heroId(), candidate.slot(), candidate.uid())));
            accepted(account, "hero-equip");
            var afterInstances = audit(account, "equip:wear-readback", () -> equipment.list(account.uid)).instances();
            var afterHero = heroes.list(account.uid).heroes().stream().filter(row -> row.heroId().equals(beforeHero.heroId()))
                    .findFirst().orElseThrow();
            assertThat(receipt.hero()).isEqualTo(afterHero);
            assertThat(afterHero.equips()).hasSize(beforeHero.equips().size() + 1);
            var worn = afterHero.equips().stream().filter(row -> row.slot() == candidate.slot()).findFirst().orElseThrow();
            assertThat(worn.uid()).isEqualTo(candidate.uid());
            assertThat(worn.equipId()).isEqualTo(configured.id());
            assertThat(afterInstances.stream().filter(row -> row.uid().equals(candidate.uid())).findFirst().orElseThrow().wornByHeroId())
                    .isEqualTo(beforeHero.heroId());
            assertThat(afterInstances).hasSize(instances.size());
            var afterByUid = afterInstances.stream().collect(java.util.stream.Collectors.toMap(
                    row -> row.uid(), row -> row));
            assertThat(afterByUid.keySet()).as("equipping preserves every equipment instance UID")
                    .containsExactlyInAnyOrderElementsOf(beforeByUid.keySet());
            for (var instance : beforeByUid.values()) {
                var stored = afterByUid.get(instance.uid());
                assertThat(stored.equipId()).as("instance %s keeps its configured equipment", instance.uid())
                        .isEqualTo(instance.equipId());
                assertThat(stored.forgeLevel()).as("instance %s keeps its forge level", instance.uid())
                        .isEqualTo(instance.forgeLevel());
                assertThat(stored.wornByHeroId()).as("only the requested instance changes its wearer")
                        .isEqualTo(instance.uid().equals(candidate.uid()) ? beforeHero.heroId() : instance.wornByHeroId());
            }
            long[] afterFlat = configuredEquipTotals(afterHero, afterInstances);
            assertThat(afterHero.finalAttrs().might() - beforeHero.finalAttrs().might()).isEqualTo(afterFlat[0] - beforeFlat[0]);
            assertThat(afterHero.finalAttrs().command() - beforeHero.finalAttrs().command()).isEqualTo(afterFlat[1] - beforeFlat[1]);
            assertThat(afterHero.finalAttrs().wisdom() - beforeHero.finalAttrs().wisdom()).isEqualTo(afterFlat[2] - beforeFlat[2]);
            assertThat(afterHero.power() - beforeHero.power()).isEqualTo(afterFlat[0] + afterFlat[1] + afterFlat[2]
                    - beforeFlat[0] - beforeFlat[1] - beforeFlat[2]).isPositive();
            assertThat(heroes.troopCap(account.uid)).isGreaterThanOrEqualTo(beforeCap);
            verifyGrowthDelivery(account, "hero-equip", Map.of(), before,
                    fields("receipt", receipt, "configuredFlatBefore", beforeFlat, "configuredFlatAfter", afterFlat));
            observed(account, "hero-equip");
            account.equipmentWears++;
            finishGrowthAction(account);
        }
    }

    private long[] configuredEquipTotals(HeroView hero, List<com.ironoath.web.dto.generated.EquipInstanceView> instances) {
        long[] fixed = new long[3];
        for (var worn : hero.equips()) {
            var instance = instances.stream().filter(row -> row.uid().equals(worn.uid())).findFirst().orElseThrow();
            EquipCfg configured = configs.get(EquipCfg.class, instance.equipId());
            long factor = 10_000L + configs.fixedParam("EQUIP_FORGE_ATTR_GAIN") * instance.forgeLevel();
            fixed[0] += configured.might() * factor;
            fixed[1] += configured.command() * factor;
            fixed[2] += configured.wisdom() * factor;
        }
        return new long[] { fixed[0] / 10_000L, fixed[1] / 10_000L, fixed[2] / 10_000L };
    }

    private RewardCheckpoint rewardCheckpoint(Account account) {
        return new RewardCheckpoint(rewardBalances(account), heroes.list(account.uid).heroes().stream()
                .map(HeroView::heroId).collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new)),
                stageMails.listOf(account.uid, clock.nowMillis()).stream().map(MailStore.MailRecord::mailId)
                        .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new)));
    }

    private Map<String, Long> rewardBalances(Account account) {
        Map<String, Long> balances = new LinkedHashMap<>();
        save(account).resources().keySet().forEach(id -> mergeBalance(balances, "RESOURCE:" + id,
                stageWallet.available(account.uid, id, clock.nowMillis())));
        stageInventoryCounts(account).forEach((id, count) -> mergeBalance(balances, "ITEM:" + id, count));
        heroes.list(account.uid).heroes().forEach(row -> mergeBalance(balances, "HERO:" + row.heroId(), 1L));
        return balances;
    }

    private Map<String, Long> unclaimedMailBalances(Account account, Set<String> ownedBefore) {
        Map<String, Long> result = new LinkedHashMap<>();
        stageMails.listOf(account.uid, clock.nowMillis()).stream().filter(row -> row.claimable(clock.nowMillis()))
                .forEach(row -> row.rewards().forEach(reward ->
                        addRewardBalance(result, reward.type(), reward.id(), reward.count(), ownedBefore)));
        return result;
    }

    private void addRewardBalance(Map<String, Long> balances, String type, String id, long count, Set<String> ownedBefore) {
        assertThat(count).isGreaterThanOrEqualTo(0L);
        if ("RESOURCE".equals(type) || "STAMINA".equals(type)) {
            mergeBalance(balances, "RESOURCE:" + id, count);
        } else if ("HERO_FRAGMENT".equals(type) || ("HERO".equals(type) && ownedBefore.contains(id))) {
            HeroCfg hero = configs.get(HeroCfg.class, id);
            ItemCfg fragment = configs.all(ItemCfg.class).stream().filter(row -> row.effectKind() == ItemCfg.EffectKind.COMPOSE_HERO)
                    .filter(row -> hero.rarity().name().equals(row.effectTarget())).findFirst().orElseThrow();
            long fragments = "HERO".equals(type) ? Math.multiplyExact(count,
                    configs.get(HeroRarityCfg.class, hero.rarity().name()).dupFragment()) : count;
            mergeBalance(balances, "ITEM:" + fragment.id(), fragments);
        } else if ("HERO".equals(type) || "ITEM".equals(type)) {
            mergeBalance(balances, type + ":" + id, count);
        } else {
            throw new IllegalArgumentException("G01 reward balance representation missing for " + type);
        }
    }

    private void verifyGrowthDelivery(Account account, String source, Map<String, Long> expected,
                                      RewardCheckpoint before, Object receipt) {
        Map<String, Long> actual = balanceDelta(before.balances(), rewardBalances(account));
        var newMail = stageMails.listOf(account.uid, clock.nowMillis()).stream()
                .filter(row -> !before.mailIds().contains(row.mailId())).toList();
        newMail.forEach(row -> row.rewards().forEach(reward ->
                addRewardBalance(actual, reward.type(), reward.id(), reward.count(), before.heroes())));
        assertThat(actual).as(source + " independent configured/selected asset delivery including new overflow mail")
                .isEqualTo(expected);
        recordGrowthSource(account, source, expected, fields("actualIncludingOverflow", actual,
                "newProductionMail", newMail, "receipt", receipt));
    }

    private void recordGrowthSource(Account account, String source, Map<String, Long> expected, Object evidence) {
        Map<String, Long> ledger = account.growthSourceLedger.computeIfAbsent(source, ignored -> new LinkedHashMap<>());
        expected.forEach((key, count) -> mergeBalance(ledger, key, count));
        event("growth-source", fields("strategy", account.strategy.name(), "source", source,
                "expectedAssetDelta", expected, "sourceLedger", new LinkedHashMap<>(ledger), "evidence", evidence));
    }

    private Map<String, Map<String, Long>> growthSourceSnapshot(Account account) {
        Map<String, Map<String, Long>> snapshot = new LinkedHashMap<>();
        account.growthSourceLedger.forEach((source, amounts) -> snapshot.put(source, new LinkedHashMap<>(amounts)));
        return snapshot;
    }

    private static Map<String, Long> balanceDelta(Map<String, Long> before, Map<String, Long> after) {
        Map<String, Long> delta = new LinkedHashMap<>();
        before.forEach((key, count) -> mergeBalance(delta, key, -count));
        after.forEach((key, count) -> mergeBalance(delta, key, count));
        return delta;
    }

    private static void mergeBalance(Map<String, Long> balances, String key, long delta) {
        if (delta == 0L) return;
        long total = Math.addExact(balances.getOrDefault(key, 0L), delta);
        if (total == 0L) balances.remove(key);
        else balances.put(key, total);
    }

    private record RewardCheckpoint(Map<String, Long> balances, Set<String> heroes, Set<String> mailIds) { }


    private void arrangeLineup(Account account) {
        List<String> selected = selectLineupHeroes(heroes.list(account.uid).heroes());
        if (selected.isEmpty()) {
            block(account, "no-earned-hero", "main quest has not granted a hero");
            return;
        }
        String main = selected.get(0);
        if (!selected.equals(account.marchHeroes)) {
            attempt(account, "lineup");
            audit(account, "lineup", () -> heroes.setLineup(account.uid,
                    new SetLineupReq(rid(), 0, main, selected.size() > 1 ? selected.get(1) : null,
                            selected.size() > 2 ? selected.get(2) : null)));
            accepted(account, "lineup");
            var stored = heroes.list(account.uid).lineups().stream().filter(row -> row.presetIndex() == 0)
                    .findFirst().orElseThrow();
            List<String> actual = new ArrayList<>();
            if (stored.main() != null) actual.add(stored.main());
            if (stored.sub1() != null) actual.add(stored.sub1());
            if (stored.sub2() != null) actual.add(stored.sub2());
            assertThat(actual).as("production lineup readback").containsExactlyElementsOf(selected);
            account.marchHeroes = List.copyOf(selected);
            observed(account, "lineup");
        }
        if (selected.size() < 2) unavailable(account, "multi-hero", "only one legally owned hero is available");
    }

    private List<String> selectLineupHeroes(List<HeroView> owned) {
        Comparator<HeroView> order = Comparator.comparingLong(HeroView::power).reversed().thenComparing(HeroView::heroId);
        if (usesHealingLineup()) {
            // Rank only the owned roster. Missing healers leave their slots to the original power order.
            order = Comparator.comparingInt((HeroView hero) -> switch (hero.heroId()) {
                case "hero_sr_02" -> 0;
                case "hero_r_02" -> 1;
                default -> 2;
            }).thenComparing(order);
        }
        return owned.stream().sorted(order)
                .map(HeroView::heroId).distinct().limit(configs.longParam("LINEUP_HERO_COUNT")).toList();
    }

    private void recruitWithEarnedBalance(Account account) {
        int perSession = earnedGrowth(account) ? MAX_EARNED_GACHA_DRAWS_PER_SESSION : 1;
        for (int draw = 0; draw < perSession; draw++) {
            if (earnedGrowth(account) && !growthActionAvailable(account, account.growthDeadline)) {
                unavailable(account, "gacha", "declared ordinary-session interaction budget consumed");
                return;
            }
            if (!recruitOneWithEarnedBalance(account)) return;
            if (earnedGrowth(account)) finishGrowthAction(account);
        }
    }

    private boolean recruitOneWithEarnedBalance(Account account) {
        if (account.gachaDraws >= (earnedGrowth(account) ? MAX_EARNED_GACHA_DRAWS : MAX_GACHA_DRAWS)) {
            unavailable(account, "gacha", "declared account draw budget consumed");
            return false;
        }
        Map<String, Long> resources = assets(account);
        Map<String, Long> items = itemCounts(account);
        var pool = gacha.pools(account.uid).pools().stream()
                .filter(row -> row.lifetimeLimit() == 0 || row.lifetimeDraws() < row.lifetimeLimit())
                .filter(row -> row.costItemId() == null
                        ? resources.getOrDefault(row.costResource(), 0L) >= row.costCount()
                        : items.getOrDefault(row.costItemId(), 0L) >= row.costCount())
                .sorted(Comparator.comparingInt(row -> "NEWBIE".equals(row.poolType()) ? 0
                        : row.costItemId() != null ? 1 : 2)).findFirst().orElse(null);
        if (pool == null) {
            unavailable(account, "gacha", "no eligible pool affordable from actual earned balances");
            return false;
        }
        GachaCfg configuredPool = configs.get(GachaCfg.class, pool.poolId());
        assertThat(pool.costItemId()).isEqualTo(configuredPool.costItemId());
        assertThat(pool.costResource()).isEqualTo(configuredPool.costResource());
        assertThat(pool.costCount()).isEqualTo(configuredPool.costCount());
        RewardCheckpoint beforeReward = rewardCheckpoint(account);
        attempt(account, "gacha");
        var receipt = audit(account, "cost:gacha:" + pool.poolId(), () -> gacha.draw(account.uid,
                new GachaDrawReq(rid(), pool.poolId(), 1)));
        accepted(account, "gacha");
        assertThat(receipt.costCount()).isEqualTo(configuredPool.costCount());
        assertThat(receipt.costResource()).isEqualTo(configuredPool.costResource());
        assertThat(receipt.costItemId()).isEqualTo(configuredPool.costItemId());
        if (configuredPool.costItemId() == null) {
            assertThat(resources.getOrDefault(configuredPool.costResource(), 0L)
                    - assets(account).getOrDefault(configuredPool.costResource(), 0L)).isEqualTo(configuredPool.costCount());
        } else {
            assertThat(items.getOrDefault(configuredPool.costItemId(), 0L)
                    - itemCounts(account).getOrDefault(configuredPool.costItemId(), 0L)).isEqualTo(configuredPool.costCount());
        }
        var owned = heroes.list(account.uid).heroes();
        assertThat(receipt.results()).hasSize(1);
        receipt.results().forEach(result -> assertThat(owned).extracting(HeroView::heroId).contains(result.heroId()));
        Map<String, Long> expected = new LinkedHashMap<>();
        mergeBalance(expected, configuredPool.costItemId() == null ? "RESOURCE:" + configuredPool.costResource()
                : "ITEM:" + configuredPool.costItemId(), -configuredPool.costCount());
        for (var result : receipt.results()) {
            HeroCfg configured = configs.get(HeroCfg.class, result.heroId());
            boolean isNew = !beforeReward.heroes().contains(result.heroId());
            long fragments = isNew ? 0L : configs.get(HeroRarityCfg.class, configured.rarity().name()).dupFragment();
            assertThat(result.isNew()).isEqualTo(isNew);
            assertThat(result.fragments()).isEqualTo(fragments);
            if (isNew) addRewardBalance(expected, "HERO", result.heroId(), 1L, beforeReward.heroes());
            else addRewardBalance(expected, "HERO_FRAGMENT", result.heroId(), fragments, beforeReward.heroes());
        }
        long actualFragments = receipt.results().stream().filter(result -> !result.isNew()).mapToLong(result -> {
            ItemCfg fragment = configs.all(ItemCfg.class).stream()
                    .filter(row -> row.effectKind() == ItemCfg.EffectKind.COMPOSE_HERO)
                    .filter(row -> result.rarity().name().equals(row.effectTarget())).findFirst().orElseThrow();
            return stageInventoryCounts(account).getOrDefault(fragment.id(), 0L)
                    - beforeReward.balances().getOrDefault("ITEM:" + fragment.id(), 0L);
        }).sum();
        assertThat(receipt.fragmentsAwarded()).isEqualTo(actualFragments);
        verifyGrowthDelivery(account, "earned-gacha:" + pool.poolId(), expected, beforeReward, receipt);
        account.gachaDraws++;
        observed(account, "gacha");
        return true;
    }

    private void growEarnedHeroes(Account account) {
        for (int action = 0; action < 2; action++) {
            if (earnedGrowth(account) && !growthActionAvailable(account, account.growthDeadline)) {
                unavailable(account, "hero-compose", "declared ordinary-session interaction budget consumed");
                break;
            }
            var fragment = heroes.list(account.uid).fragments().stream()
                    .filter(row -> row.count() >= row.composeFragment() && !row.candidates().isEmpty())
                    .findFirst().orElse(null);
            if (fragment == null) {
                unavailable(account, "hero-compose", "earned fragments do not cover an unowned candidate");
                break;
            }
            String heroId = fragment.candidates().get(0).heroId();
            HeroCfg heroCfg = configs.get(HeroCfg.class, heroId);
            long need = configs.get(HeroRarityCfg.class, heroCfg.rarity().name()).composeFragment();
            growAndVerify(account, "hero-compose", Map.of(fragment.itemId(), need),
                    () -> heroes.compose(account.uid, new HeroIdReq(rid(), heroId)));
            assertThat(heroes.list(account.uid).heroes()).extracting(HeroView::heroId).contains(heroId);
        }
        var owned = heroes.list(account.uid).heroes();
        HeroView growing = owned.stream().filter(row -> row.level() < row.maxLevel())
                .max(Comparator.comparingLong(HeroView::power)).orElse(null);
        var book = bag.list(account.uid, null).items().stream()
                .filter(row -> "GRANT_HERO_EXP".equals(row.effectKind()) && row.count() > 0)
                .findFirst().orElse(null);
        if (growing != null && book != null
                && (!earnedGrowth(account) || growthActionAvailable(account, account.growthDeadline))) {
            ItemCfg cfg = configs.get(ItemCfg.class, book.itemId());
            long needed = Math.max(1L, (growing.expToNext() + cfg.effectValue() - 1) / cfg.effectValue());
            long count = Math.min(book.count(), needed);
            HeroGrowResp receipt = growAndVerify(account, "hero-level", Map.of(book.itemId(), count),
                    () -> heroes.levelUp(account.uid,
                            new HeroLevelUpReq(rid(), growing.heroId(), List.of(new ItemCount(book.itemId(), count)))));
            assertThat(receipt.hero().level() > growing.level() || receipt.hero().exp() > growing.exp()).isTrue();
        } else {
            unavailable(account, "hero-level", "no earned experience book or eligible owned hero");
        }
        if (earnedGrowth(account) && !growthActionAvailable(account, account.growthDeadline)) {
            unavailable(account, "hero-star", "declared ordinary-session interaction budget consumed");
            return;
        }
        for (HeroView hero : heroes.list(account.uid).heroes()) {
            if (hero.star() >= hero.maxStar()) continue;
            if (earnedGrowth(account) && heroes.list(account.uid).fragments().stream()
                    .anyMatch(row -> hero.rarity().name().equals(configs.get(ItemCfg.class, row.itemId()).effectTarget())
                            && !row.candidates().isEmpty())) {
                unavailable(account, "hero-star", "additional strategy reserves this rarity for an unowned composition candidate");
                continue;
            }
            HeroRarityCfg economy = configs.get(HeroRarityCfg.class, hero.rarity().name());
            var fragment = bag.list(account.uid, null).items().stream()
                    .filter(row -> "COMPOSE_HERO".equals(row.effectKind()))
                    .filter(row -> hero.rarity().name().equals(row.effectTarget()))
                    .filter(row -> row.count() >= economy.starUpFragment()).findFirst().orElse(null);
            if (fragment != null) {
                HeroGrowResp receipt = growAndVerify(account, "hero-star",
                        Map.of(fragment.itemId(), economy.starUpFragment()),
                        () -> heroes.starUp(account.uid, new HeroIdReq(rid(), hero.heroId())));
                assertThat(receipt.hero().star()).isEqualTo(hero.star() + 1);
                return;
            }
        }
        unavailable(account, "hero-star", "earned rarity fragments do not cover a non-max-star owned hero");
    }

    private HeroGrowResp growAndVerify(Account account, String capability, Map<String, Long> expectedConsumed,
                                      Supplier<HeroGrowResp> action) {
        Map<String, Long> before = itemCounts(account);
        RewardCheckpoint beforeReward = rewardCheckpoint(account);
        attempt(account, capability);
        HeroGrowResp receipt = audit(account, "cost:" + capability, action);
        accepted(account, capability);
        Map<String, Long> consumed = new LinkedHashMap<>();
        receipt.consumed().forEach(row -> consumed.merge(row.itemId(), row.count(), Math::addExact));
        assertThat(consumed).as(capability + " requested or configured item cost").isEqualTo(expectedConsumed);
        Map<String, Long> after = itemCounts(account);
        Set<String> all = new LinkedHashSet<>(before.keySet());
        all.addAll(after.keySet());
        all.addAll(expectedConsumed.keySet());
        for (String item : all) {
            assertThat(before.getOrDefault(item, 0L) - after.getOrDefault(item, 0L))
                    .as(capability + " exact expected item debit " + item).isEqualTo(expectedConsumed.getOrDefault(item, 0L));
        }
        assertThat(heroes.list(account.uid).heroes()).contains(receipt.hero());
        Map<String, Long> expected = new LinkedHashMap<>();
        expectedConsumed.forEach((item, count) -> mergeBalance(expected, "ITEM:" + item, -count));
        if ("hero-compose".equals(capability)) mergeBalance(expected, "HERO:" + receipt.hero().heroId(), 1L);
        verifyGrowthDelivery(account, capability, expected, beforeReward, receipt);
        observed(account, capability);
        if (earnedGrowth(account)) finishGrowthAction(account);
        return receipt;
    }

    private void researchWithinBudget(Account account, long deadline) {
        if (PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name())) {
            researchPrioritizedWithinBudget(account, deadline);
            return;
        }
        var view = audit(account, "tech:list", () -> tech.list(account.uid));
        // Idle production queues retain a DTO with null techId/finishAt.
        if (view.queue() != null && view.queue().finishAt() != null) {
            if (view.queue().finishAt() <= deadline) advanceAndSettle(account, view.queue().finishAt());
            view = audit(account, "tech:list", () -> tech.list(account.uid));
        }
        if (clock.nowMillis() >= deadline || (view.queue() != null && view.queue().techId() != null)) {
            unavailable(account, "tech", "research queue or ordinary session time is occupied");
            return;
        }
        var next = view.techs().stream().filter(row -> row.canResearch())
                .min(Comparator.comparingInt(com.ironoath.web.dto.generated.TechView::level)
                        .thenComparing(com.ironoath.web.dto.generated.TechView::techId)).orElse(null);
        if (next == null) {
            unavailable(account, "tech", "production academy, resource or prerequisite gate");
            return;
        }
        int expectedLevel = next.level() + 1;
        Map<String, Long> expectedCost = amountMap(next.nextCost());
        Map<String, Long> before = assets(account);
        attempt(account, "tech");
        var researched = audit(account, "cost:tech", () -> tech.research(account.uid,
                new TechResearchReq(rid(), next.techId())));
        assertThat(researched.techId()).isEqualTo(next.techId());
        assertThat(researched.level()).isEqualTo(expectedLevel);
        assertThat(amountMap(researched.cost())).isEqualTo(expectedCost);
        Map<String, Long> afterResources = assets(account);
        before.forEach((resource, amount) -> assertThat(amount - afterResources.getOrDefault(resource, 0L))
                .as("research exact configured resource debit " + resource).isEqualTo(expectedCost.getOrDefault(resource, 0L)));
        account.declaredCosts.merge("tech", expectedCost, G01ProductionReachabilityTest::sumAmounts);
        accepted(account, "tech");
        if (researched.finishAt() <= deadline) advanceAndSettle(account, researched.finishAt());
        var after = audit(account, "tech:list", () -> tech.list(account.uid));
        if (after.techs().stream().anyMatch(row -> row.techId().equals(next.techId()) && row.level() == expectedLevel)) {
            observed(account, "tech");
        } else {
            unavailable(account, "tech", "accepted research remains in a real ordinary-time queue");
        }
    }

    private void researchPrioritizedWithinBudget(Account account, long deadline) {
        while (account.priorityResearchRequests < MAX_PRIORITY_RESEARCH_REQUESTS_PER_SESSION) {
            var view = audit(account, "tech:list", () -> tech.list(account.uid));
            if (view.queue() != null && view.queue().finishAt() != null) {
                if (view.queue().finishAt() <= deadline) {
                    advanceAndSettle(account, Math.max(clock.nowMillis(), view.queue().finishAt()));
                    view = audit(account, "tech:list", () -> tech.list(account.uid));
                }
            }
            if (clock.nowMillis() > deadline - PRIORITY_RESEARCH_INTERACTION_MILLIS
                    || (view.queue() != null && view.queue().techId() != null)) {
                unavailable(account, "tech", "priority research queue or complete fifteen-second interaction window is occupied");
                return;
            }
            Map<String, Long> spendable = treatmentAndCavalryReserveEnabled(account)
                    ? spendableGrowthBalance(account, audit(account, "tech:reserve-army", () -> army.list(account.uid)),
                            assets(account), "research") : Map.of();
            var next = view.techs().stream().filter(TechView::canResearch)
                    .filter(row -> !treatmentAndCavalryReserveEnabled(account)
                            || amountMap(row.nextCost()).getOrDefault("IRON", 0L) <= spendable.getOrDefault("IRON", 0L))
                    .min(Comparator.comparingInt((TechView row) -> priorityResearchRank(row) < PRIORITY_RESEARCH_EFFECTS.size() ? 0 : 1)
                            .thenComparingInt(TechView::level)
                            .thenComparingInt(G01ProductionReachabilityTest::priorityResearchRank)
                            .thenComparing(TechView::techId)).orElse(null);
            if (next == null) {
                unavailable(account, "tech", "production academy, resource or prerequisite gate");
                return;
            }
            long requestAt = clock.nowMillis();
            int expectedLevel = next.level() + 1;
            Map<String, Long> expectedCost = amountMap(next.nextCost());
            Map<String, Long> before = assets(account);
            attempt(account, "tech");
            var researched = audit(account, "cost:tech", () -> tech.research(account.uid,
                    new TechResearchReq(rid(), next.techId())));
            assertThat(researched.techId()).isEqualTo(next.techId());
            assertThat(researched.level()).isEqualTo(expectedLevel);
            assertThat(researched.finishAt()).as("production research retains a positive real queue").isGreaterThan(requestAt);
            assertThat(amountMap(researched.cost())).isEqualTo(expectedCost);
            Map<String, Long> afterResources = assets(account);
            before.forEach((resource, amount) -> assertThat(amount - afterResources.getOrDefault(resource, 0L))
                    .as("research exact configured resource debit " + resource).isEqualTo(expectedCost.getOrDefault(resource, 0L)));
            account.declaredCosts.merge("tech", expectedCost, G01ProductionReachabilityTest::sumAmounts);
            accepted(account, "tech");
            account.priorityResearchRequests++;
            long interactionEnd = requestAt + PRIORITY_RESEARCH_INTERACTION_MILLIS;
            // The real queue can run during this interaction. Never add the two durations twice.
            advanceAndSettle(account, interactionEnd);
            if (researched.finishAt() > clock.nowMillis() && researched.finishAt() <= deadline) {
                advanceAndSettle(account, researched.finishAt());
            }
            var after = audit(account, "tech:list", () -> tech.list(account.uid));
            boolean completed = after.techs().stream()
                    .anyMatch(row -> row.techId().equals(next.techId()) && row.level() == expectedLevel);
            event("tech-priority-research", fields("strategy", account.strategy.name(),
                    "ordinal", account.priorityResearchRequests, "requestAt", requestAt,
                    "techId", next.techId(), "effectAttr", next.effectAttr(),
                    "previousLevel", next.level(), "targetLevel", expectedLevel,
                    "configuredCost", expectedCost, "finishAt", researched.finishAt(),
                    "timeSec", researched.timeSec(), "interactionMillis", PRIORITY_RESEARCH_INTERACTION_MILLIS,
                    "interactionEnd", interactionEnd, "readAt", clock.nowMillis(), "deadline", deadline,
                    "completed", completed));
            if (completed) {
                observed(account, "tech");
            } else {
                unavailable(account, "tech", "accepted research remains in a real ordinary-time queue or its level is unconfirmed");
                return;
            }
        }
    }

    private static int priorityResearchRank(TechView row) {
        int rank = PRIORITY_RESEARCH_EFFECTS.indexOf(row.effectAttr());
        return rank < 0 ? PRIORITY_RESEARCH_EFFECTS.size() : rank;
    }

    private void buildWithinBudget(Account account, long deadline) {
        for (int action = 0; action < 16 && clock.nowMillis() < deadline; action++) {
            CityListResp view = audit(account, "city:list", () -> city.list(account.uid));
            List<String> candidates = buildingCandidates(account, view);
            boolean started = false;
            for (String configId : candidates) {
                BuildingView existing = view.buildings().stream()
                        .filter(building -> building.configId().equals(configId)).findFirst().orElse(null);
                if (!canBuildWithTreatmentReserve(account, configId, existing)) continue;
                Integer x = null;
                Integer y = null;
                if (existing == null) {
                    Coord free = freeCityCell(view);
                    x = free.x();
                    y = free.y();
                }
                CityUpgradeReq request = new CityUpgradeReq(rid(), configId, x, y);
                try {
                    var receipt = audit(account, "cost:build:" + configId, () -> city.upgrade(account.uid, request));
                    account.declaredCosts.merge("build", amountMap(receipt.cost()), G01ProductionReachabilityTest::sumAmounts);
                    started = true;
                    break;
                } catch (BizException rejected) {
                    if (!BUILD_BLOCKERS.contains(rejected.errorCode())) {
                        throw rejected;
                    }
                    block(account, "build:" + rejected.errorCode(), configId + " " + rejected.detail());
                }
            }
            CityListResp after = audit(account, "city:list", () -> city.list(account.uid));
            if (useEarnedBuildSpeedup(account, after, deadline)) {
                after = audit(account, "city:list", () -> city.list(account.uid));
            }
            long next = after.buildings().stream().filter(building -> building.finishAt() != null)
                    .mapToLong(BuildingView::finishAt).min().orElse(Long.MAX_VALUE);
            if (next > clock.nowMillis() && next <= deadline) {
                advanceAndSettle(account, next);
            } else if (!started || after.queues().used() >= after.queues().available()) {
                return;
            }
        }
    }

    private List<String> buildingCandidates(Account account, CityListResp view) {
        Map<String, Integer> levels = new LinkedHashMap<>();
        view.buildings().forEach(building -> levels.put(building.configId(), building.level()));
        int main = levels.getOrDefault("main_city", 1);
        if (main < 3) {
            return List.of("main_city");
        }
        List<String> result = new ArrayList<>();
        List<String> infrastructure = List.of("barracks", "lumber_camp", "quarry", "farm", "iron_mine",
                "warehouse", "hospital", "stable", "archery_range", "siege_workshop", "academy");
        infrastructure.stream().filter(id -> !levels.containsKey(id)).forEach(result::add);
        Map<String, Long> armyBuildings = new LinkedHashMap<>();
        plannedUnits(account).forEach(unit -> armyBuildings.merge(unit.unlockBuilding(),
                Math.min((long) main, unit.unlockBuildingLevel()), Math::max));
        armyBuildings.forEach((id, target) -> {
            if (levels.getOrDefault(id, 0) < target) result.add(id);
        });
        if (levels.getOrDefault("academy", 0) < Math.min(main, account.strategy.cityTarget())) result.add("academy");
        List<String> production = new ArrayList<>(RESOURCE_BUILDINGS);
        production.add("warehouse");
        production.sort(Comparator.comparingInt(id -> levels.getOrDefault(id, 0)));
        production.stream().filter(id -> levels.getOrDefault(id, 0) < main - 1).forEach(result::add);
        if (main < account.strategy.cityTarget()) {
            result.add("main_city");
        }
        production.stream().filter(id -> levels.getOrDefault(id, 0) < account.strategy.cityTarget()).forEach(result::add);
        if (levels.getOrDefault("hospital", 0) < Math.min(main, 8)) {
            result.add("hospital");
        }
        List<String> candidates = new ArrayList<>(new LinkedHashSet<>(result));
        // Missing infrastructure and planned army buildings can both nominate this optional facility.
        if (noSiegeConstructionEnabled(account)) candidates.remove("siege_workshop");
        return candidates;
    }

    private List<UnitCfg> plannedUnits(Account account) {
        return configs.all(UnitCfg.class).stream()
                .filter(row -> row.unlockBuildingLevel() <= account.strategy.cityTarget()).toList();
    }

    private Coord freeCityCell(CityListResp view) {
        Set<String> occupied = new LinkedHashSet<>();
        view.buildings().forEach(building -> occupied.add(building.gridX() + "," + building.gridY()));
        for (int y = 0; y < view.gridSize(); y++) {
            for (int x = 0; x < view.gridSize(); x++) {
                if (!occupied.contains(x + "," + y)) {
                    return Coord.of(x, y);
                }
            }
        }
        throw new AssertionError("ordinary infrastructure has no free city cell");
    }

    private void cooperate(Account account) {
        if (!account.strategy.cooperative()) {
            return;
        }
        if (squadId == null && account.strategy.name().equals("squad-active")) {
            var policy = social.createPolicy(account.uid, clock.nowMillis()).squad();
            if (policy.canCreate()) {
                var created = audit(account, "social:squad-create", () -> social.squadCreate(account.uid,
                        new SquadCreateReq(rid(), "验收小队" + runId.substring(0, 4))));
                squadId = created.squad().id();
            } else {
                block(account, "squad-create-gate", "ordinary city has not opened squad creation");
            }
        }
        if (squadId != null && social.summary(account.uid, clock.nowMillis()).squad() == null) {
            audit(account, "social:squad-join", () -> social.squadJoin(account.uid, new SquadIdReq(rid(), squadId)));
        }
        if (social.summary(account.uid, clock.nowMillis()).squad() != null) {
            var helped = audit(account, "social:help", () -> social.helpAll(account.uid, clock.nowMillis()));
            account.helps += helped.helped();
        }
    }

    private void buyNeededIron(Account account) {
        buyNeededIron(account, 0L);
    }

    private boolean buyNeededIron(Account account, long ironShortfall) {
        boolean treatmentSupplement = ironShortfall > 0L;
        if (!shouldAttemptIronPurchase(account.strategy, day, assets(account))
                || account.ironUsed && !treatmentSupplement) {
            return false;
        }
        long headroom = treatmentSupplement
                ? stageWallet.capacity(account.uid, "IRON", clock.nowMillis())
                        - stageWallet.available(account.uid, "IRON", clock.nowMillis())
                : Long.MAX_VALUE;
        if (account.pendingIronItem == null) {
            attempt(account, "iron-purchase");
            var shelf = audit(account, "shop:list", () -> shop.list(account.uid, ShopCurrency.GOLD));
            var selected = shelf.rows().stream().filter(row -> row.itemId() != null && row.purchasable())
                    .filter(row -> {
                        ItemCfg item = configs.get(ItemCfg.class, row.itemId());
                        return item.type() == ItemCfg.Type.RESOURCE
                                && item.effectKind() == ItemCfg.EffectKind.GRANT_RESOURCE
                                && "IRON".equals(item.effectTarget())
                                && (!treatmentSupplement || item.effectValue() >= ironShortfall
                                        && item.effectValue() <= headroom);
                    }).min(Comparator.comparingLong(com.ironoath.web.dto.generated.ShopRowView::price)
                            .thenComparing(com.ironoath.web.dto.generated.ShopRowView::rowId)).orElse(null);
            if (selected == null) {
                unavailable(account, "iron-purchase", "no production iron-resource row is currently purchasable");
                return false;
            }
            BagListResp bagBefore = bag.list(account.uid, null);
            long beforeCount = itemCounts(account).getOrDefault(selected.itemId(), 0L);
            ItemCfg cfg = configs.get(ItemCfg.class, selected.itemId());
            if ((beforeCount == 0 && bagBefore.capacityUsed() >= bagBefore.capacityMax()) || beforeCount >= cfg.stackMax()) {
                unavailable(account, "iron-purchase", "purchased item would not fit in the actual bag");
                return false;
            }
            long goldBefore = assets(account).getOrDefault("GOLD", 0L);
            var bought = audit(account, "cost:shop:iron", () -> shop.buy(account.uid,
                    new ShopBuyReq(rid(), ShopCurrency.GOLD, selected.rowId(), 1)));
            accepted(account, "iron-purchase");
            assertThat(bought.rowId()).isEqualTo(selected.rowId());
            assertThat(bought.itemId()).isEqualTo(selected.itemId());
            assertThat(bought.currency()).isEqualTo(ShopCurrency.GOLD);
            assertThat(bought.count()).isEqualTo(1L);
            assertThat(bought.spent()).isEqualTo(selected.price());
            assertThat(goldBefore - assets(account).getOrDefault("GOLD", 0L)).isEqualTo(bought.spent());
            assertThat(bought.balance()).isEqualTo(assets(account).getOrDefault("GOLD", 0L));
            assertThat(itemCounts(account).getOrDefault(selected.itemId(), 0L) - beforeCount).isEqualTo(1L);
            account.pendingIronItem = bought.itemId();
            account.pendingIronCount = bought.count();
            account.ironGoldSpent += bought.spent();
            observed(account, "iron-purchase");
            if (treatmentSupplement) {
                assertThat(bought.used()).isEqualTo(selected.used() + 1);
                assertThat(bought.remaining()).isEqualTo(selected.remaining() - 1);
                account.treatmentIronPurchases++;
                finishGrowthAction(account);
            }
        }
        attempt(account, "iron-use");
        Map<String, Long> resourcesBefore = assets(account);
        long itemBefore = itemCounts(account).getOrDefault(account.pendingIronItem, 0L);
        var used = audit(account, "item:iron-box", () -> bag.useItem(account.uid,
                new ItemUseReq(rid(), account.pendingIronItem, account.pendingIronCount, null)));
        accepted(account, "iron-use");
        assertThat(used.consumed()).isEqualTo(account.pendingIronCount);
        assertThat(itemBefore - itemCounts(account).getOrDefault(account.pendingIronItem, 0L)).isEqualTo(used.consumed());
        Map<String, Long> granted = amountMap(used.granted());
        Map<String, Long> resourcesAfter = assets(account);
        resourcesAfter.forEach((resource, amount) -> assertThat(amount - resourcesBefore.getOrDefault(resource, 0L))
                .as("iron box exact resource receipt " + resource).isEqualTo(granted.getOrDefault(resource, 0L)));
        ItemCfg iron = configs.get(ItemCfg.class, account.pendingIronItem);
        assertThat(granted.getOrDefault("IRON", 0L) + amountMap(used.overflow()).getOrDefault("IRON", 0L))
                .isEqualTo(iron.effectValue() * used.consumed());
        if (!used.overflow().isEmpty()) assertThat(used.mailId()).isNotBlank();
        if (treatmentSupplement) {
            assertThat(used.overflow()).as("the bounded supplement must fit the actual iron capacity").isEmpty();
            assertThat(granted.getOrDefault("IRON", 0L)).isEqualTo(iron.effectValue() * used.consumed());
        }
        account.ironUsed = true;
        account.ironUseReceipt = used;
        account.pendingIronItem = null;
        account.pendingIronCount = 0;
        observed(account, "iron-use");
        if (treatmentSupplement) finishGrowthAction(account);
        return true;
    }

    private static boolean shouldAttemptIronPurchase(Strategy strategy, int currentDay, Map<String, Long> balance) {
        return strategy.buyIron() && currentDay >= 1;
    }

    private boolean boundedTreatmentIronEnabled(Account account) {
        return usesBoundedTreatmentIron() && PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name());
    }

    private boolean supplementTreatmentIronWithinBudget(Account account, ArmyListResp view, long deadline) {
        // The original controls return before reading any extra service or changing their clock.
        if (!boundedTreatmentIronEnabled(account) || !account.strategy.buyIron()
                || account.treatmentIronAttempted || account.pendingIronItem != null
                || view.hospital().used() <= 0L || view.hospital().treating()) return false;
        Map<String, Long> cost = stageTreatmentCost(view);
        Map<String, Long> before = assets(account);
        long shortfall = cost.getOrDefault("IRON", 0L) - before.getOrDefault("IRON", 0L);
        if (shortfall <= 0L || cost.entrySet().stream().anyMatch(entry -> !"IRON".equals(entry.getKey())
                && before.getOrDefault(entry.getKey(), 0L) < entry.getValue())) return false;
        // Buying and opening each use one existing growth write. Treatment keeps its training interaction.
        if (account.growthActions > MAX_GROWTH_ACTIONS_PER_SESSION - 2) return false;
        long treatmentMillis = Math.multiplyExact(view.hospital().used(),
                Math.multiplyExact(view.hospital().treatSecondsPerWounded(), 1_000L));
        long requiredMillis = Math.addExact(2L * GROWTH_INTERACTION_MILLIS,
                Math.max(TRAIN_INTERACTION_MILLIS, treatmentMillis));
        if (requiredMillis > deadline - clock.nowMillis()) return false;
        // One extra shelf attempt for the entire experiment, including a closed/full/unaffordable shelf.
        account.treatmentIronAttempted = true;
        boolean supplied = buyNeededIron(account, shortfall);
        event("treatment-iron-supplement", fields("strategy", account.strategy.name(),
                "ironShortfall", shortfall, "treatmentCost", cost, "before", before,
                "after", assets(account), "supplied", supplied, "growthActions", account.growthActions,
                "supplementPurchases", account.treatmentIronPurchases, "deadline", deadline));
        assertThat(account.treatmentIronPurchases).isBetween(0, 1);
        return supplied;
    }

    private void prepareArmy(Account account, long deadline) {
        Set<String> plannedIds = new LinkedHashSet<>();
        plannedUnits(account).forEach(row -> plannedIds.add(row.id()));
        // A training settlement can make a previously resource-rejected treatment affordable.
        // Recheck treatment before the next batch, retaining its real cost, finishAt and deadline.
        while (clock.nowMillis() + TRAIN_INTERACTION_MILLIS <= deadline) {
            ArmyListResp view = audit(account, "army:list", () -> army.list(account.uid));
            if (view.hospital().used() > 0 && !view.hospital().treating()
                    && clock.nowMillis() + TRAIN_INTERACTION_MILLIS <= deadline) {
                boolean supplemented = supplementTreatmentIronWithinBudget(account, view, deadline);
                if (supplemented) view = audit(account, "army:iron-supplement-readback", () -> army.list(account.uid));
                Map<String, Long> costBefore = supplemented ? stageTreatmentCost(view) : Map.of();
                Map<String, Long> balanceBefore = supplemented ? assets(account) : Map.of();
                long woundedBefore = view.hospital().used();
                try {
                    var treated = audit(account, "cost:treat", () -> army.treat(account.uid, new TreatReq(rid())));
                    if (supplemented) {
                        assertThat(treated.serverNow()).isEqualTo(clock.nowMillis());
                        assertThat(treated.woundedCount()).isEqualTo(woundedBefore);
                        assertThat(amountMap(treated.cost())).isEqualTo(costBefore);
                        assertThat(treated.treating()).isTrue();
                        assertThat(treated.treatFinishAt()).isNotNull().isLessThanOrEqualTo(deadline);
                        Map<String, Long> after = assets(account);
                        Set<String> resources = new LinkedHashSet<>(balanceBefore.keySet());
                        resources.addAll(after.keySet());
                        resources.addAll(costBefore.keySet());
                        for (String resource : resources) {
                            assertThat(balanceBefore.getOrDefault(resource, 0L) - after.getOrDefault(resource, 0L))
                                    .as("exact supplemented treatment debit for " + resource)
                                    .isEqualTo(costBefore.getOrDefault(resource, 0L));
                        }
                    }
                    account.declaredCosts.merge("treat", amountMap(treated.cost()), G01ProductionReachabilityTest::sumAmounts);
                    advanceAndSettle(account, clock.nowMillis() + TRAIN_INTERACTION_MILLIS);
                    if (treated.treatFinishAt() != null && treated.treatFinishAt() <= deadline) {
                        advanceAndSettle(account, Math.max(clock.nowMillis(), treated.treatFinishAt()));
                    }
                } catch (BizException rejected) {
                    if (rejected.errorCode() != ErrorCode.RESOURCE_NOT_ENOUGH && rejected.errorCode() != ErrorCode.CITY_RESOURCE_LOW) {
                        throw rejected;
                    }
                    block(account, "treat-resources", rejected.detail());
                }
            }
            if (account.marchHeroes.isEmpty() || account.trainingBatches >= MAX_TRAIN_BATCHES_PER_SESSION
                    || account.offlineTrainingQueued
                    || clock.nowMillis() + TRAIN_INTERACTION_MILLIS > deadline) return;
            view = audit(account, "army:list", () -> army.list(account.uid));
            if (view.queueSlots() >= view.queueSlotsMax()) {
                Long finish = view.units().stream().filter(row -> row.training() > 0 && row.finishAt() != null)
                        .map(UnitView::finishAt).min(Long::compareTo).orElse(null);
                if (finish == null || finish > deadline) return;
                advanceAndSettle(account, Math.max(clock.nowMillis(), finish));
                continue;
            }
            long target = effectiveTroopTarget(account, view);
            long wanted = target - accountedTroops(account);
            StageUnitRule restriction = treatmentAndCavalryReserveEnabled(account)
                    ? nextTrainingRestriction(account) : StageUnitRule.NONE;
            boolean cavalryReserve = treatmentAndCavalryReserveEnabled(account)
                    && restriction == StageUnitRule.CAVALRY_ONLY;
            if (!cavalryReserve && wanted <= 0) return;
            List<UnitView> planned = view.units().stream().filter(row -> plannedIds.contains(row.unitId())).toList();
            List<UnitView> allocation = cavalryReserve
                    ? planned.stream().filter(row -> row.type() == UnitType.CAVALRY).toList() : planned;
            long quota = trainingQuota(allocation, target);
            Map<String, Long> held = new LinkedHashMap<>();
            view.units().forEach(row -> held.put(row.unitId(), row.count() + row.training()
                    + (cavalryReserve ? 0L : row.wounded())));
            marches.findByPlayerId(account.uid).forEach(march -> march.units()
                    .forEach((id, count) -> held.merge(id, count, Math::addExact)));
            if (cavalryReserve) {
                wanted = Math.max(0L, 20L - held.getOrDefault("unit_infantry_t1", 0L))
                        + allocation.stream().filter(UnitView::unlocked)
                                .mapToLong(row -> Math.max(0L, quota - held.getOrDefault(row.unitId(), 0L))).sum();
                if (wanted <= 0L) return;
            }
            boolean needsQuestInfantry = held.getOrDefault("unit_infantry_t1", 0L) < 20L;
            Map<String, Long> balance = assets(account);
            Map<String, Long> spendable = spendableGrowthBalance(account, view, balance, "training");
            UnitView unit = selectTrainingUnit(planned.stream()
                    .filter(row -> !needsQuestInfantry || row.unitId().equals("unit_infantry_t1"))
                    .filter(row -> !cavalryReserve || needsQuestInfantry || row.type() == UnitType.CAVALRY)
                    .filter(row -> held.getOrDefault(row.unitId(), 0L)
                            < (cavalryReserve && row.unitId().equals("unit_infantry_t1") ? 20L
                                    : quota + (row.unitId().equals("unit_infantry_t1") ? 20L : 0L)))
                    .toList(), treatmentAndCavalryReserveEnabled(account) ? restriction : nextTrainingRestriction(account), spendable);
            if (unit == null) {
                unavailable(account, "training", "current unlocked quotas or available queue prevent training");
                return;
            }
            long unitWanted = (cavalryReserve && unit.unitId().equals("unit_infantry_t1") ? 20L
                    : quota + (unit.unitId().equals("unit_infantry_t1") ? 20L : 0L))
                    - held.getOrDefault(unit.unitId(), 0L);
            // Change only the existing final request that previously sent up to forty units
            // when even one base-time unit no longer fitted after its interaction.
            long fittingCount = Math.max(0L, deadline - clock.nowMillis() - TRAIN_INTERACTION_MILLIS)
                    / Math.multiplyExact(unit.trainTimeSec(), 1_000L);
            boolean offlineBatch = offlineTrainingEnabled(account) && fittingCount == 0L;
            long finishDeadline = offlineBatch && day >= 1 && day < 7
                    ? sessionStart(account.strategy, day + 1) : deadline;
            // Wounded and marching units are not included by production ArmyState.canTrain.
            // They remain unavailable for deployment until their actual production return.
            long capacityRoom = Math.max(0L, view.troopCap() - view.troopsInUse() - view.trainingInUse());
            long count = offlineBatch ? Math.min(capacityRoom, configs.longParam("TRAIN_BATCH_MAX"))
                    : Math.min(Math.min(Math.min(wanted, unitWanted), 40L), configs.longParam("TRAIN_BATCH_MAX"));
            if (cavalryReserve) count = Math.min(count, capacityRoom);
            for (var cost : unit.trainCost()) {
                if (cost.amount() > 0) {
                    count = Math.min(count, spendable.getOrDefault(cost.type().name(), 0L) / cost.amount());
                }
            }
            // Base time gives a conservative fitting batch. Receipt.finishAt remains the authority for settling.
            if (offlineBatch) {
                long offlineFittingCount = Math.max(0L, finishDeadline - clock.nowMillis())
                        / Math.multiplyExact(unit.trainTimeSec(), 1_000L);
                count = Math.min(count, offlineFittingCount);
            } else if (fittingCount > 0) count = Math.min(count, fittingCount);
            if (count <= 0) {
                unavailable(account, "training", offlineBatch
                        ? "no terminal batch fits actual capacity, resources and the declared finish window"
                        : "actual resources cannot afford one selected unlocked unit");
                return;
            }
            long batch = count;
            Map<String, Long> expectedCost = amountMap(unit.trainCost());
            expectedCost.replaceAll((resource, amount) -> Math.multiplyExact(amount, batch));
            attempt(account, "training");
            if (unit.tier() > 1) attempt(account, "higher-tier-training");
            if (unit.type() != UnitType.INFANTRY) attempt(account, "other-type-training");
            long requestAt = clock.nowMillis();
            var trained = audit(account, "cost:train", () -> army.train(account.uid,
                    new TrainReq(rid(), unit.unitId(), batch)));
            assertThat(trained.unitId()).isEqualTo(unit.unitId());
            assertThat(trained.count()).isEqualTo(batch);
            assertThat(amountMap(trained.cost())).isEqualTo(expectedCost);
            if (offlineBatch) {
                Map<String, Long> after = assets(account);
                Set<String> resources = new LinkedHashSet<>(balance.keySet());
                resources.addAll(after.keySet());
                resources.addAll(expectedCost.keySet());
                for (String resource : resources) {
                    assertThat(balance.getOrDefault(resource, 0L) - after.getOrDefault(resource, 0L))
                            .as("exact terminal training debit for " + resource)
                            .isEqualTo(expectedCost.getOrDefault(resource, 0L));
                }
                assertThat(trained.serverNow()).isEqualTo(requestAt);
                assertThat(trained.finishAt()).as("terminal training keeps its declared finish window")
                        .isGreaterThan(requestAt).isLessThanOrEqualTo(finishDeadline);
                assertThat(view.troopsInUse() + view.trainingInUse() + batch)
                        .as("terminal training uses production available plus training capacity")
                        .isLessThanOrEqualTo(view.troopCap());
                account.offlineTrainingQueued = true;
                event("offline-training-batch", fields("strategy", account.strategy.name(),
                        "requestAt", requestAt, "growthDeadline", deadline, "finishDeadline", finishDeadline,
                        "availableBefore", view.troopsInUse(), "trainingBefore", view.trainingInUse(),
                        "hospitalBefore", view.hospital().used(), "troopCap", view.troopCap(),
                        "count", batch, "configuredCost", expectedCost, "finishAt", trained.finishAt(),
                        "trainingWrite", account.trainingBatches + 1,
                        "basis", "labelled terminal offline batch; no product configuration or session-budget change"));
            }
            accepted(account, "training");
            if (unit.tier() > 1) accepted(account, "higher-tier-training");
            if (unit.type() != UnitType.INFANTRY) accepted(account, "other-type-training");
            account.trainingBatches++;
            account.trained += batch;
            account.declaredCosts.merge("train", expectedCost, G01ProductionReachabilityTest::sumAmounts);
            advanceAndSettle(account, clock.nowMillis() + TRAIN_INTERACTION_MILLIS);
            if (trained.finishAt() > deadline) return;
            advanceAndSettle(account, Math.max(clock.nowMillis(), trained.finishAt()));
            if (audit(account, "army:training-readback", () -> army.list(account.uid)).units().stream()
                    .anyMatch(row -> row.unitId().equals(unit.unitId()) && row.count() > unit.count())) {
                observed(account, "training");
                if (unit.tier() > 1) observed(account, "higher-tier-training");
                if (unit.type() != UnitType.INFANTRY) observed(account, "other-type-training");
            }
        }
    }

    private boolean offlineTrainingEnabled(Account account) {
        return usesOfflineTraining() && PRIORITY_RESEARCH_STRATEGY.equals(account.strategy.name());
    }

    private StageUnitRule nextTrainingRestriction(Account account) {
        if (day > 7) return StageUnitRule.NONE;
        List<StageCfg> required = sevenDayStages();
        Set<String> requiredIds = new LinkedHashSet<>();
        required.forEach(row -> requiredIds.add(row.id()));
        List<StageEntry> listed = audit(account, "training:stage-frontier", () -> stages.list(account.uid)).stages();
        List<StageEntry> unfinished = listed.stream()
                .filter(row -> requiredIds.contains(row.stageId()) && row.unlocked()
                        && row.progress().stars() < 3).toList();
        if (unfinished.isEmpty()) return StageUnitRule.NONE;
        StageEntry frontier = unfinished.stream().filter(row -> !row.progress().cleared()).findFirst()
                .orElse(unfinished.get(0));
        StageUnitRule restriction = StageUnitRule.valueOf(frontier.unitRestriction().name());
        if (!usesCavalryLookahead() || !treatmentAndCavalryReserveEnabled(account)
                || restriction != StageUnitRule.NONE) return restriction;
        Map<String, StageEntry> byId = new LinkedHashMap<>();
        listed.forEach(row -> byId.put(row.stageId(), row));
        int start = required.stream().map(StageCfg::id).toList().indexOf(frontier.stageId());
        if (start < 0) return restriction;
        // Only public configured stages and their real cumulative progress inform the policy.
        // Locked future cavalry may reserve troops, but never becomes a challenge candidate here.
        for (StageCfg stage : required.subList(start, Math.min(required.size(), start + CAVALRY_LOOKAHEAD_STAGE_COUNT))) {
            if (!stage.chapterId().equals(frontier.chapterId())) break;
            StageEntry row = byId.get(stage.id());
            if (row == null) break;
            if (row.progress().stars() >= 3) continue;
            StageUnitRule futureRule = StageUnitRule.valueOf(row.unitRestriction().name());
            if (futureRule == StageUnitRule.CAVALRY_ONLY) return futureRule;
            if (futureRule != StageUnitRule.NONE) break;
        }
        return restriction;
    }

    private static long trainingQuota(List<UnitView> planned, long troopTarget) {
        long unlocked = planned.stream().filter(UnitView::unlocked).count();
        return Math.max(0L, troopTarget - 20L) / Math.max(1L, unlocked);
    }

    private static UnitView selectTrainingUnit(List<UnitView> units) {
        return selectTrainingUnit(units, StageUnitRule.NONE);
    }

    private static UnitView selectTrainingUnit(List<UnitView> units, StageUnitRule priority) {
        return selectTrainingUnit(units, priority, Map.of());
    }

    private static UnitView selectTrainingUnit(List<UnitView> units, StageUnitRule priority,
                                               Map<String, Long> balance) {
        return units.stream().filter(row -> row.unlocked() && row.training() == 0)
                .filter(row -> row.trainCost().stream().allMatch(cost -> cost.amount() <= 0L
                        || balance.getOrDefault(cost.type().name(), 0L) >= cost.amount()))
                .min(Comparator.comparingInt((UnitView row) -> priority.allows(UnitKind.valueOf(row.type().name())) ? 0 : 1)
                        .thenComparingLong(row -> row.count() + row.wounded())
                        .thenComparing(Comparator.comparingInt(UnitView::tier).reversed())
                        .thenComparing(UnitView::unitId)).orElse(null);
    }

    private boolean huntOnce(Account account, long deadline) {
        ArmyListResp view = audit(account, "army:list", () -> army.list(account.uid));
        if (account.marchHeroes.isEmpty() || view.hospital().treating() || !marches.findByPlayerId(account.uid).isEmpty()) {
            block(account, "hunt-not-ready", "hero, treatment or an existing real march prevents a new hunt");
            return false;
        }
        boolean reserveCavalry = reservesFrontierCavalry(account);
        List<UnitView> ordinaryUnits = reserveCavalry
                ? view.units().stream().filter(row -> row.type() != UnitType.CAVALRY).toList() : view.units();
        List<MarchUnit> selectedUnits = selectMarchUnits(ordinaryUnits, effectiveTroopTarget(account, view));
        if (selectedUnits.stream().mapToLong(MarchUnit::count).sum() < 20) {
            block(account, "hunt-troops", "fewer than twenty actual trained units available");
            return false;
        }
        UnitView unit = view.units().stream().filter(row -> row.unitId().equals(selectedUnits.get(0).unitId()))
                .findFirst().orElseThrow();
        List<WorldEntity> visible = visibleMonsters(account);
        int allowedLevel = Math.min(account.strategy.monsterTarget(), Math.max(1, account.highestWin + 1));
        Coord home = world.homeOf(account.uid);
        WorldEntity target = visible.stream().filter(entity -> entity.level() != null && entity.level() <= allowedLevel)
                .sorted(Comparator.comparingInt((WorldEntity entity) -> -entity.level())
                        .thenComparingInt(entity -> home.distanceTo(Coord.of(entity.x(), entity.y()))).thenComparing(WorldEntity::id))
                .findFirst().orElse(null);
        if (target == null) {
            if (!scoutNextArea(account, unit, deadline)) {
                return false;
            }
            visible = visibleMonsters(account);
            target = visible.stream().filter(entity -> entity.level() != null && entity.level() <= allowedLevel)
                    .min(Comparator.comparingInt((WorldEntity entity) -> home.distanceTo(Coord.of(entity.x(), entity.y())))
                            .thenComparing(WorldEntity::id)).orElse(null);
        }
        if (target == null) {
            block(account, "finite-visible-targets", "no surviving explored monster at attainable level " + allowedLevel);
            return false;
        }
        WorldEntity selected = target;
        Set<String> oldReports = new LinkedHashSet<>(account.seenReports);
        MarchResp sent;
        if (selectedUnits.size() > 1) attempt(account, "multi-unit-deployment");
        if (account.marchHeroes.size() > 1) attempt(account, "multi-hero");
        try {
            sent = audit(account, "march:attack", () -> marchService.send(account.uid, new MarchReq(rid(),
                    selected.x(), selected.y(), selectedUnits, account.marchHeroes, MarchAction.ATTACK)));
        } catch (BizException rejected) {
            if (rejected.errorCode() != ErrorCode.RATE_LIMITED && rejected.errorCode() != ErrorCode.RESOURCE_NOT_ENOUGH) {
                throw rejected;
            }
            block(account, "hunt-" + rejected.errorCode(), rejected.getMessage());
            return false;
        }
        account.attacks++;
        if (selectedUnits.size() > 1) {
            accepted(account, "multi-unit-deployment");
            assertThat(sent.march().units()).containsExactlyInAnyOrderElementsOf(selectedUnits);
            observed(account, "multi-unit-deployment");
        }
        if (account.marchHeroes.size() > 1) {
            accepted(account, "multi-hero");
            assertThat(sent.march().heroes()).containsExactlyElementsOf(account.marchHeroes);
            observed(account, "multi-hero");
        }
        account.seenTargets.add(selected.id());
        account.marchTargets.put(sent.march().marchId(), selected);
        if (sent.march().arriveAt() > deadline) {
            block(account, "attack-session-budget", "legal march remains in transit until a later production request");
            return false;
        }
        advanceAndSettle(account, sent.march().arriveAt());
        var active = marches.findById(sent.march().marchId());
        if (active.isPresent() && active.get().returnArriveAt() != null && active.get().returnArriveAt() <= deadline) {
            advanceAndSettle(account, active.get().returnArriveAt());
        }
        if (oldReports.equals(account.seenReports)) {
            block(account, "attack-without-battle", "arrival produced no battle report, no victory or income is assumed");
        }
        return marches.findByPlayerId(account.uid).isEmpty();
    }

    private static List<MarchUnit> selectMarchUnits(List<UnitView> units, long troopTarget) {
        List<MarchUnit> selected = new ArrayList<>();
        long remaining = Math.max(0, troopTarget);
        for (UnitView row : units) {
            long count = Math.min(row.count(), remaining);
            if (count > 0) {
                selected.add(new MarchUnit(row.unitId(), count));
                remaining -= count;
            }
        }
        return selected;
    }

    private List<WorldEntity> visibleMonsters(Account account) {
        Map<String, WorldEntity> monsters = new LinkedHashMap<>();
        for (Coord center : account.viewCenters) {
            var viewport = audit(account, "world:viewport", () -> world.viewport(account.uid,
                    new ViewportReq(center.x(), center.y(), 0, List.of())));
            for (var chunk : viewport.chunks()) {
                if (Boolean.TRUE.equals(chunk.truncated())) {
                    block(account, "viewport-truncated", "only actually delivered entities are eligible");
                }
                chunk.entities().stream().filter(entity -> entity.type() == WorldEntityType.MONSTER)
                        .forEach(entity -> monsters.put(entity.id(), entity));
            }
        }
        account.visibleSamples += monsters.size();
        return new ArrayList<>(monsters.values());
    }

    private boolean scoutNextArea(Account account, UnitView unit, long deadline) {
        if (unit.count() < 1 || !marches.findByPlayerId(account.uid).isEmpty()) {
            unavailable(account, "scout", "no available actual scout unit or another march is still active");
            return false;
        }
        for (int attemptIndex = 0; attemptIndex < MAX_SCOUT_ATTEMPTS; attemptIndex++) {
            if (clock.nowMillis() >= deadline) {
                unavailable(account, "scout", "ordinary session time exhausted before dispatch");
                return false;
            }
            ScoutSelection selection = selectScoutDestination(account.scoutCandidates, account.scoutIndex,
                    world.homeOf(account.uid), account.viewCenters);
            account.scoutIndex = selection.nextIndex();
            Coord destination = selection.destination();
            if (destination == null) {
                unavailable(account, "scout", "all " + account.scoutCandidates.size() + " unique world chunk candidates considered");
                return false;
            }
            MarchResp sent;
            attempt(account, "scout");
            try {
                sent = audit(account, "march:scout", () -> marchService.send(account.uid, new MarchReq(rid(),
                        destination.x(), destination.y(), List.of(new MarchUnit(unit.unitId(), 1)), List.of(), MarchAction.SCOUT)));
            } catch (BizException rejected) {
                if (rejected.errorCode() != ErrorCode.WORLD_TARGET_INVALID) throw rejected;
                account.scoutRejected++;
                unavailable(account, "scout", "production target rejected " + rejected.getMessage());
                continue;
            }
            accepted(account, "scout");
            account.scouts++;
            account.scoutIds.add(sent.march().marchId());
            account.viewCenters.add(destination);
            if (sent.march().arriveAt() > deadline) {
                unavailable(account, "scout", "accepted outbound scout remains beyond this session deadline");
                return false;
            }
            advanceAndSettle(account, sent.march().arriveAt());
            var returning = marches.findById(sent.march().marchId());
            if (returning.isPresent() && returning.get().returnArriveAt() != null && returning.get().returnArriveAt() <= deadline) {
                advanceAndSettle(account, returning.get().returnArriveAt());
                return true;
            }
            unavailable(account, "scout", "accepted scout return remains beyond this session deadline");
            return false;
        }
        unavailable(account, "scout", "bounded production target-request budget consumed, candidates remain");
        return false;
    }

    private static List<Coord> scoutCandidates(int size, int chunk) {
        List<Coord> candidates = new ArrayList<>();
        if (size <= 0 || chunk <= 0) throw new IllegalArgumentException("positive world and chunk sizes required");
        for (int originY = 0; originY < size; originY += chunk) {
            for (int originX = 0; originX < size; originX += chunk) {
                candidates.add(Coord.of(Math.min(size - 1, originX + chunk / 2),
                        Math.min(size - 1, originY + chunk / 2)));
            }
        }
        return candidates;
    }

    private static ScoutSelection selectScoutDestination(List<Coord> candidates, int cursor,
                                                         Coord home, List<Coord> visited) {
        int next = Math.max(0, Math.min(cursor, candidates.size()));
        while (next < candidates.size()) {
            Coord candidate = candidates.get(next++);
            if (!candidate.equals(home) && !visited.contains(candidate)) return new ScoutSelection(candidate, next);
        }
        return new ScoutSelection(null, next);
    }

    private void advanceAndSettle(Account account, long time) {
        clock.advanceTo(time);
        settle(account);
    }

    private void settle(Account actor) {
        Map<String, Long> beforeTroops = new LinkedHashMap<>();
        Map<String, Long> beforeWounded = new LinkedHashMap<>();
        Map<String, WorldEntity> dueTargets = new LinkedHashMap<>();
        Map<String, Map<String, March.Snapshot>> beforeScouts = new LinkedHashMap<>();
        for (Account account : accounts) {
            beforeTroops.put(account.uid, accountedTroops(account));
            beforeWounded.put(account.uid, armies.findByPlayerId(account.uid).map(ArmyState::totalWounded).orElse(0L));
            Map<String, March.Snapshot> scouts = new LinkedHashMap<>();
            marches.findByPlayerId(account.uid).stream().filter(march -> march.action() == March.Action.SCOUT)
                    .forEach(march -> scouts.put(march.id(), march.snapshot()));
            beforeScouts.put(account.uid, scouts);
            for (March march : marches.findByPlayerId(account.uid)) {
                if (march.status() == March.Status.MARCHING && march.action() == March.Action.ATTACK
                        && march.arriveAt() <= clock.nowMillis()) {
                    WorldEntity target = account.marchTargets.get(march.id());
                    assertThat(target).as("every attack must retain its observed finite target").isNotNull();
                    assertThat(dueTargets.put(account.uid, target)).as("one active attack per strategy").isNull();
                }
            }
        }
        // processDue drains the shared due queue. Audit every existing account, including offline owners.
        audit(actor, "march:process-due", () -> marchService.processDue(actor.uid, clock.nowMillis()));
        for (Account account : accounts) {
            beforeScouts.get(account.uid).forEach((id, previous) -> {
                var current = marches.findById(id);
                if (previous.status() == March.Status.MARCHING && previous.arriveAt() <= clock.nowMillis()
                        && (current.isEmpty() || current.get().status() == March.Status.RETURNING)) {
                    if (account.arrivedScoutIds.add(id)) {
                        observed(account, "scout");
                        event("scout-arrived", fields("strategy", account.strategy.name(), "marchId", id,
                                "destination", previous.to(), "scheduledArrival", previous.arriveAt()));
                    }
                }
                if (current.isEmpty() && account.returnedScoutIds.add(id)) {
                    event("scout-returned", fields("strategy", account.strategy.name(), "marchId", id));
                }
            });
            long actualDead = beforeTroops.get(account.uid) - accountedTroops(account);
            assertThat(actualDead).as("due processing cannot mint soldiers").isGreaterThanOrEqualTo(0L);
            var newReports = reports.reportsOf(account.uid).stream()
                    .filter(report -> !account.seenReports.contains(report.reportId())).toList();
            if (actualDead > 0) {
                assertThat(newReports).as("actual irreversible losses need a production battle receipt").isNotEmpty();
            }
            account.actualDead += actualDead;
            long newWounded = armies.findByPlayerId(account.uid).map(ArmyState::totalWounded).orElse(0L)
                    - beforeWounded.get(account.uid);
            assertThat(newReports).as("one active attack can produce at most one battle receipt").hasSizeLessThanOrEqualTo(1);
            for (var report : newReports) {
                WorldEntity target = dueTargets.get(account.uid);
                assertThat(target).as("new monster battle needs a due production attack").isNotNull();
                assertThat(report.createdAt()).as("battle uses authoritative scenario time").isEqualTo(clock.nowMillis());
                account.seenReports.add(report.reportId());
                if (report.won()) {
                    account.wins++;
                }
                Integer level = target.level();
                if (report.won() && level != null) {
                    account.highestWin = Math.max(account.highestWin, level);
                    assertThat(account.consumedTargets.add(target.id()))
                            .as("a consumed finite monster cannot pay twice").isTrue();
                }
                account.reportedDead += reportedDeaths(report.result());
                account.reportedWounded += report.result().atkWounded();
                event("battle", fields("strategy", account.strategy.name(), "reportId", report.reportId(),
                        "createdAt", report.createdAt(), "won", report.won(), "monsterLevel", level,
                        "actualDeadInThisDuePass", actualDead, "actualWoundedChangeInThisDuePass", newWounded,
                        "rawBattleResult", report.result(),
                        "hospitalAccounting", "actual roster delta is authoritative when existing wounded reduce free hospital space"));
            }
            for (March active : marches.findByPlayerId(account.uid)) {
                assertThat(active.status()).as("no silently swallowed battle stuck in FIGHTING").isNotEqualTo(March.Status.FIGHTING);
                long due = active.status() == March.Status.RETURNING && active.returnArriveAt() != null
                        ? active.returnArriveAt() : active.arriveAt();
                assertThat(due).as("due queue advanced every pending ordinary march").isGreaterThan(clock.nowMillis());
            }
        }
        audit(actor, "city:settle", () -> city.list(actor.uid));
        audit(actor, "army:settle", () -> army.list(actor.uid));
    }

    private <T> T audit(Account actor, String operation, Supplier<T> action) {
        Map<String, Map<String, Long>> before = new LinkedHashMap<>();
        Map<String, Map<String, Long>> beforeItems = new LinkedHashMap<>();
        accounts.forEach(account -> before.put(account.uid, assets(account)));
        accounts.forEach(account -> beforeItems.put(account.uid, itemCounts(account)));
        T receipt;
        try {
            receipt = action.get();
        } catch (RuntimeException failure) {
            recordChanges(actor, operation, before, beforeItems, fields("status", "rejected", "error", failure.getClass().getSimpleName(),
                    "detail", failure.getMessage()));
            throw failure;
        }
        recordChanges(actor, operation, before, beforeItems, fields("status", "accepted", "receipt", safeReceipt(receipt)));
        return receipt;
    }

    private Object safeReceipt(Object receipt) {
        if (receipt instanceof PlayerInitResp initialized) {
            return fields("playerId", initialized.playerId(), "serverNow", initialized.serverNow(),
                    "cityLevel", initialized.cityLevel(), "resources", initialized.resources());
        }
        return receipt;
    }

    private void recordChanges(Account actor, String operation, Map<String, Map<String, Long>> before,
                               Map<String, Map<String, Long>> beforeItems, Map<String, Object> outcome) {
        List<Object> changes = new ArrayList<>();
        List<Object> itemChanges = new ArrayList<>();
        for (Account account : accounts) {
            Map<String, Long> after = assets(account);
            Map<String, Long> delta = new LinkedHashMap<>();
            Set<String> types = new LinkedHashSet<>(before.get(account.uid).keySet());
            types.addAll(after.keySet());
            for (String type : types) {
                long difference = after.getOrDefault(type, 0L) - before.get(account.uid).getOrDefault(type, 0L);
                if (difference != 0L) {
                    delta.put(type, difference);
                    (difference > 0 ? account.credited : account.debited).merge(type, Math.abs(difference), Math::addExact);
                    if (type.equals("GOLD")) {
                        account.goldByOperation.merge(operation, difference, Math::addExact);
                    }
                }
                assertThat(after.getOrDefault(type, 0L)).as(account.strategy.name() + " nonnegative " + type).isGreaterThanOrEqualTo(0L);
            }
            if (!delta.isEmpty()) {
                changes.add(fields("strategy", account.strategy.name(), "delta", delta, "after", after));
            }
            Map<String, Long> afterItems = itemCounts(account);
            Map<String, Long> itemDelta = new LinkedHashMap<>();
            Set<String> itemIds = new LinkedHashSet<>(beforeItems.get(account.uid).keySet());
            itemIds.addAll(afterItems.keySet());
            for (String itemId : itemIds) {
                long difference = afterItems.getOrDefault(itemId, 0L) - beforeItems.get(account.uid).getOrDefault(itemId, 0L);
                if (difference != 0) {
                    itemDelta.put(itemId, difference);
                    (difference > 0 ? account.itemsCredited : account.itemsDebited)
                            .merge(itemId, Math.abs(difference), Math::addExact);
                }
                assertThat(afterItems.getOrDefault(itemId, 0L)).as("nonnegative bag count " + itemId).isGreaterThanOrEqualTo(0L);
            }
            if (!itemDelta.isEmpty()) itemChanges.add(fields("strategy", account.strategy.name(), "delta", itemDelta, "after", afterItems));
        }
        event("request", fields("strategy", actor.strategy.name(), "operation", operation, "outcome", outcome,
                "assetChanges", changes, "itemChanges", itemChanges));
    }

    private void assertConservation(Account account) {
        Map<String, Long> current = assets(account);
        for (String resource : current.keySet()) {
            assertThat(account.initial.getOrDefault(resource, 0L) + account.credited.getOrDefault(resource, 0L)
                    - account.debited.getOrDefault(resource, 0L)).as(account.strategy.name() + " resource ledger " + resource)
                    .isEqualTo(current.get(resource));
        }
        assertThat(account.initialTroops + account.trained).as(account.strategy.name() + " trained troop conservation")
                .isEqualTo(accountedTroops(account) + account.actualDead);
        Map<String, Long> items = itemCounts(account);
        Set<String> itemIds = new LinkedHashSet<>(account.initialItems.keySet());
        itemIds.addAll(account.itemsCredited.keySet());
        itemIds.addAll(account.itemsDebited.keySet());
        itemIds.addAll(items.keySet());
        for (String item : itemIds) {
            assertThat(account.initialItems.getOrDefault(item, 0L) + account.itemsCredited.getOrDefault(item, 0L)
                    - account.itemsDebited.getOrDefault(item, 0L)).as(account.strategy.name() + " item ledger " + item)
                    .isEqualTo(items.getOrDefault(item, 0L));
        }
    }

    private void captureProfile(Account account) {
        // Both readers settle production queues. Run and audit them inside the account's bounded session.
        var armyView = audit(account, "profile:army", () -> army.list(account.uid));
        var techView = audit(account, "profile:tech", () -> tech.list(account.uid));
        var heroView = heroes.list(account.uid);
        for (UnitView unit : armyView.units()) {
            long actual = unit.count() + unit.wounded();
            if (actual > account.observedUnits.getOrDefault(unit.unitId(), 0L)) {
                observed(account, "training");
                if (unit.tier() > 1) observed(account, "higher-tier-training");
                if (unit.type() != UnitType.INFANTRY) observed(account, "other-type-training");
            }
            account.observedUnits.put(unit.unitId(), actual);
        }
        techView.techs().forEach(row -> {
            if (row.level() > account.observedTech.getOrDefault(row.techId(), 0)) observed(account, "tech");
            account.observedTech.put(row.techId(), row.level());
        });
        account.profile = fields("sourceRevision", System.getProperty("ironoath.g01.revision", "UNSPECIFIED"),
                "configFingerprint", configs.fingerprint(), "capturedAt", clock.nowMillis(),
                "heroes", heroView.heroes(), "lineups", heroView.lineups(), "fragments", heroView.fragments(),
                "marchHeroes", List.copyOf(account.marchHeroes), "army", armyView,
                "declaredTroopTarget", account.strategy.troopTarget(),
                "matureCapacityEnabled", matureCapacityEnabled(account),
                "effectiveTroopTarget", effectiveTroopTarget(account, armyView),
                "bag", bag.list(account.uid, null), "tech", techView,
                "marches", marches.findByPlayerId(account.uid).stream().map(March::snapshot).toList());
    }

    private Map<String, Object> snapshot(Account account) {
        var state = armies.findByPlayerId(account.uid);
        Map<String, Object> result = fields("day", Math.min(day, observationDays()),
                "policyVariant", policyVariant(), "asOf", clock.nowMillis(), "lastActiveDay", account.lastActiveDay,
                "lastSessionAt", account.lastSessionAt, "sessions", account.sessions,
                "cityLevel", save(account).cityLevel(), "cityTarget", account.strategy.cityTarget(),
                "cityTargetReached", save(account).cityLevel() >= account.strategy.cityTarget(),
                "assets", assets(account), "initial", new LinkedHashMap<>(account.initial),
                "creditedNetActionDeltas", new LinkedHashMap<>(account.credited),
                "debitedNetActionDeltas", new LinkedHashMap<>(account.debited),
                "goldByOperation", new LinkedHashMap<>(account.goldByOperation),
                "declaredOrdinaryCosts", new LinkedHashMap<>(account.declaredCosts), "troopCap", heroes.troopCap(account.uid),
                "trained", account.trained, "availableTroops", state.map(ArmyState::totalTroops).orElse(0L),
                "training", state.map(ArmyState::totalTraining).orElse(0L), "hospitalWounded", state.map(ArmyState::totalWounded).orElse(0L),
                "inTransit", marches.findByPlayerId(account.uid).stream().mapToLong(March::totalUnits).sum(),
                "actualDead", account.actualDead, "reportedDead", account.reportedDead, "reportedWounded", account.reportedWounded,
                "attacks", account.attacks, "wins", account.wins, "highestActualWin", account.highestWin,
                "monsterTarget", account.strategy.monsterTarget(),
                "monsterTargetReached", account.highestWin >= account.strategy.monsterTarget(),
                "scouts", account.scouts, "helped", account.helps,
                "uniqueAttackTargets", account.seenTargets.size(), "consumedFiniteTargets", account.consumedTargets.size(),
                "visibleMonsterSamples", account.visibleSamples, "blockers", new LinkedHashMap<>(account.blockers),
                "itemLedger", fields("initial", new LinkedHashMap<>(account.initialItems),
                        "credited", new LinkedHashMap<>(account.itemsCredited), "debited", new LinkedHashMap<>(account.itemsDebited)),
                "exploration", fields("candidateCount", account.scoutCandidates.size(), "nextCandidate", account.scoutIndex,
                        "allCandidatesConsidered", account.scoutIndex == account.scoutCandidates.size(),
                        "dispatched", account.scoutIds.size(), "arrived", account.arrivedScoutIds.size(),
                        "returned", account.returnedScoutIds.size(), "targetRejected", account.scoutRejected,
                        "explorationRewardsClaimed", account.explorationClaims,
                        "viewCenters", List.copyOf(account.viewCenters), "visionBasis", "send prelight and actual arrival recorded separately"),
                "consumption", fields("actualIronGoldSpent", account.ironGoldSpent, "ironUsed", account.ironUsed,
                        "pendingIronItem", account.pendingIronItem, "pendingIronCount", account.pendingIronCount,
                        "useReceipt", account.ironUseReceipt, "actualGachaDraws", account.gachaDraws),
                "growthSourceLedger", growthSourceSnapshot(account),
                "growthSourceLedgerBasis", "net owned assets plus new unclaimed attachments; claiming mail is a transfer",
                "growthPolicy", earnedGrowth(account) ? fields("maxDraws", MAX_EARNED_GACHA_DRAWS,
                        "drawsPerSession", MAX_EARNED_GACHA_DRAWS_PER_SESSION, "writeBudgetPerSession", MAX_GROWTH_ACTIONS_PER_SESSION,
                        "writeMillis", GROWTH_INTERACTION_MILLIS, "sources", "configured free battle pass, production mail, actual equipment and inventory",
                        "fragmentPriority", "unowned composition candidates before star-up", "basis", "finite experiment choices")
                        : fields("maxDraws", MAX_GACHA_DRAWS, "drawsPerSession", 1, "sources", "original three-draw strategy"),
                "capabilities", capabilities(account));
        result.putAll(account.profile);
        if (noSiegeConstructionEnabled(account)) {
            result.put("noSiegeConstructionPolicy", fields("excludedBuilding", "siege_workshop",
                    "scope", "only the declared first-thirty-stage candidate",
                    "candidateSources", List.of("missing infrastructure", "planned army buildings"),
                    "trainingPlanUnchanged", true, "existingBudgetsUnchanged", true));
        }
        if (usesCavalryLookahead()) {
            result.put("cavalryLookaheadPolicy", fields("windowStagesIncludingFrontier", CAVALRY_LOOKAHEAD_STAGE_COUNT,
                    "sameChapterOnly", true, "stopsAtOtherUnfinishedRestriction", true,
                    "completionBasis", "cumulative three stars",
                    "basis", "existing training quotas and ordinary-battle reservation within the original budgets"));
        }
        if (usesBoundedTreatmentIron()) {
            result.put("treatmentIronPolicy", fields("maxExtraShelfAttemptsPerAccount", 1,
                    "maxExtraBoxesPerAccount", 1, "purchaseAttempted", account.treatmentIronAttempted,
                    "purchases", account.treatmentIronPurchases, "growthWritesPerBox", 2,
                    "growthMillisPerWrite", GROWTH_INTERACTION_MILLIS,
                    "treatmentInteractionMillis", TRAIN_INTERACTION_MILLIS,
                    "basis", "first sole-iron treatment deficit that fits the original growth deadline"));
        }
        return result;
    }

    private Map<String, Object> summary(Account account) {
        List<String> unverified = new ArrayList<>(List.of("full-source gold income", "mature starting roster",
                "real-player retention", "WeChat and Mongo persistence", "all activity target reachability"));
        CAPABILITIES.stream().filter(name -> account.observed.getOrDefault(name, 0L) == 0)
                .forEach(name -> unverified.add("capability not observed: " + name));
        return fields("strategy", account.strategy, "uid", account.uid, "home", world.homeOf(account.uid),
                "milestones", account.snapshots,
                "final", snapshot(account), "goldClassification",
                "permanent level and quest operation keys, recurring daily/weekly quests and activity keys, purchase debits retained separately",
                "unverified", unverified);
    }

    private PlayerSave save(Account account) {
        return players.findByPlayerId(account.uid).orElseThrow();
    }

    private Map<String, Long> assets(Account account) {
        Map<String, Long> values = new LinkedHashMap<>();
        save(account).resources().forEach((type, resource) -> values.put(type, resource.current()));
        return values;
    }

    private Map<String, Long> itemCounts(Account account) {
        Map<String, Long> result = new LinkedHashMap<>();
        bag.list(account.uid, null).items().forEach(row -> result.put(row.itemId(), row.count()));
        return result;
    }

    private void attempt(Account account, String name) {
        account.attempted.merge(name, 1L, Math::addExact);
    }

    private void accepted(Account account, String name) {
        account.accepted.merge(name, 1L, Math::addExact);
    }

    private void observed(Account account, String name) {
        account.observed.merge(name, 1L, Math::addExact);
    }

    private void unavailable(Account account, String name, String reason) {
        account.unavailable.computeIfAbsent(name, ignored -> new LinkedHashMap<>()).merge(reason, 1L, Math::addExact);
        block(account, name, reason);
    }

    private Map<String, Object> capabilities(Account account) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (String name : CAPABILITIES) {
            Map<String, Long> reasons = new LinkedHashMap<>(account.unavailable.getOrDefault(name, Map.of()));
            if (account.observed.getOrDefault(name, 0L) == 0 && reasons.isEmpty()) {
                reasons.put(account.strategy.cityTarget() == 1 ? "login-only strategy does not schedule this action"
                        : "no eligible production candidate observed within declared prerequisites and action budgets", 1L);
            }
            result.put(name, fields("attempted", account.attempted.getOrDefault(name, 0L),
                    "accepted", account.accepted.getOrDefault(name, 0L), "observed", account.observed.getOrDefault(name, 0L),
                    "unavailableReasons", reasons,
                    "observationsCount", "successful readback or receipt observations, including later queue completion"));
        }
        return result;
    }

    private long accountedTroops(Account account) {
        long atHome = armies.findByPlayerId(account.uid)
                .map(state -> state.totalTroops() + state.totalTraining() + state.totalWounded()).orElse(0L);
        return atHome + marches.findByPlayerId(account.uid).stream().mapToLong(March::totalUnits).sum();
    }

    private static Map<String, Long> amountMap(List<com.ironoath.web.dto.generated.ResourceAmount> amounts) {
        Map<String, Long> result = new LinkedHashMap<>();
        amounts.forEach(amount -> result.merge(amount.type().name(), amount.amount(), Math::addExact));
        return result;
    }

    private static Map<String, Long> sumAmounts(Map<String, Long> first, Map<String, Long> second) {
        Map<String, Long> result = new LinkedHashMap<>(first);
        second.forEach((type, amount) -> result.merge(type, amount, Math::addExact));
        return result;
    }

    private void block(Account account, String reason, String detail) {
        account.blockers.merge(reason, 1L, Math::addExact);
        event("blocked", fields("strategy", account.strategy.name(), "reason", reason, "detail", detail));
    }

    private void event(String kind, Map<String, Object> details) {
        Map<String, Object> row = fields("sequence", ++eventSequence, "kind", kind, "day", day, "at", clock.nowMillis());
        row.putAll(details);
        try {
            timeline.write(json.writeValueAsString(row));
            timeline.newLine();
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    private String rid() {
        return "g01-" + runId + "-" + ++requestSequence;
    }

    private static Map<String, Object> fields(Object... pairs) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (int index = 0; index < pairs.length; index += 2) {
            result.put((String) pairs[index], pairs[index + 1]);
        }
        return result;
    }

    private record Strategy(String name, Set<DayOfWeek> weekdays, int minutes, int cityTarget,
                            long troopTarget, int monsterTarget, int huntsPerSession,
                            boolean cooperative, boolean buyIron) { }

    private record ScoutSelection(Coord destination, int nextIndex) { }

    private static final class Account {
        private final Strategy strategy;
        private final String uid;
        private final String device;
        private final Map<String, Map<String, Long>> growthSourceLedger = new LinkedHashMap<>();
        private long growthDeadline;
        private int growthActions;
        private int freePassClaims;
        private int buildSpeedups;
        private int equipmentWears;
        private int resourceBoxes;
        private boolean mailClaimAttempted;
        private int trainingBatches;
        private boolean offlineTrainingQueued;
        private int priorityResearchRequests;
        private final Map<String, Long> initial = new LinkedHashMap<>();
        private final Map<String, Long> initialItems = new LinkedHashMap<>();
        private final Map<String, Long> itemsCredited = new LinkedHashMap<>();
        private final Map<String, Long> itemsDebited = new LinkedHashMap<>();
        private final Map<String, Long> credited = new LinkedHashMap<>();
        private final Map<String, Long> debited = new LinkedHashMap<>();
        private final Map<String, Long> goldByOperation = new LinkedHashMap<>();
        private final Map<String, Map<String, Long>> declaredCosts = new LinkedHashMap<>();
        private final Map<String, Long> blockers = new LinkedHashMap<>();
        private final Map<Integer, Map<String, Object>> snapshots = new LinkedHashMap<>();
        private final Set<String> seenReports = new LinkedHashSet<>();
        private final Set<String> seenTargets = new LinkedHashSet<>();
        private final Set<String> consumedTargets = new LinkedHashSet<>();
        private final List<Coord> viewCenters = new ArrayList<>();
        private final List<Coord> scoutCandidates = new ArrayList<>();
        private final Set<String> scoutIds = new LinkedHashSet<>();
        private final Set<String> arrivedScoutIds = new LinkedHashSet<>();
        private final Set<String> returnedScoutIds = new LinkedHashSet<>();
        private final Map<String, WorldEntity> marchTargets = new LinkedHashMap<>();
        private final Map<String, Long> attempted = new LinkedHashMap<>();
        private final Map<String, Long> accepted = new LinkedHashMap<>();
        private final Map<String, Long> observed = new LinkedHashMap<>();
        private final Map<String, Map<String, Long>> unavailable = new LinkedHashMap<>();
        private final Map<String, Long> observedUnits = new LinkedHashMap<>();
        private final Map<String, Integer> observedTech = new LinkedHashMap<>();
        private Map<String, Object> profile = Map.of();
        private List<String> marchHeroes = List.of();
        private String pendingIronItem;
        private long pendingIronCount;
        private long ironGoldSpent;
        private boolean ironUsed;
        private boolean treatmentIronAttempted;
        private int treatmentIronPurchases;
        private Object ironUseReceipt;
        private int gachaDraws;
        private long scoutRejected;
        private long explorationClaims;
        private int sessions;
        private int lastActiveDay;
        private long lastSessionAt;
        private int scoutIndex;
        private int highestWin;
        private long initialTroops;
        private long trained;
        private long actualDead;
        private long reportedDead;
        private long reportedWounded;
        private long attacks;
        private long wins;
        private long scouts;
        private long helps;
        private long visibleSamples;

        private Account(Strategy strategy, String uid, String device) {
            this.strategy = strategy;
            this.uid = uid;
            this.device = device;
        }
    }

    @TestConfiguration
    static class ScenarioClockConfiguration {
        @Bean
        @Primary
        ScenarioClock scenarioClock() {
            return new ScenarioClock();
        }
    }

    static final class ScenarioClock implements ClockSource {
        private long now = START;

        @Override
        public long nowMillis() {
            return now;
        }

        void advanceTo(long next) {
            if (next < now) {
                throw new IllegalArgumentException("scenario clock cannot move backwards");
            }
            now = next;
        }
    }
}
