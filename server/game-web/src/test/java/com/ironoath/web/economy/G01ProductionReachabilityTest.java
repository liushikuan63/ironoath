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
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.march.March;
import com.ironoath.core.march.MarchRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.world.Coord;
import com.ironoath.web.activity.ActivityAppService;
import com.ironoath.web.battle.BattleReportStore;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.dto.generated.ActivityClaimReq;
import com.ironoath.web.dto.generated.ActivityState;
import com.ironoath.web.dto.generated.ArmyListResp;
import com.ironoath.web.dto.generated.BuildingView;
import com.ironoath.web.dto.generated.CityListResp;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.HeroRarity;
import com.ironoath.web.dto.generated.HeroView;
import com.ironoath.web.dto.generated.ItemUseReq;
import com.ironoath.web.dto.generated.LevelRewardClaimReq;
import com.ironoath.web.dto.generated.MarchAction;
import com.ironoath.web.dto.generated.MarchReq;
import com.ironoath.web.dto.generated.MarchResp;
import com.ironoath.web.dto.generated.MarchUnit;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.PlayerInitResp;
import com.ironoath.web.dto.generated.QuestClaimReq;
import com.ironoath.web.dto.generated.SetLineupReq;
import com.ironoath.web.dto.generated.ShopBuyReq;
import com.ironoath.web.dto.generated.ShopCurrency;
import com.ironoath.web.dto.generated.SquadCreateReq;
import com.ironoath.web.dto.generated.SquadIdReq;
import com.ironoath.web.dto.generated.TrainReq;
import com.ironoath.web.dto.generated.TreatReq;
import com.ironoath.web.dto.generated.UnitType;
import com.ironoath.web.dto.generated.UnitView;
import com.ironoath.web.dto.generated.ViewportReq;
import com.ironoath.web.dto.generated.WorldEntity;
import com.ironoath.web.dto.generated.WorldEntityType;
import com.ironoath.web.levelreward.LevelRewardAppService;
import com.ironoath.web.quest.QuestAppService;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.BagAppService;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.HeroAppService;
import com.ironoath.web.service.MarchAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.service.ShopAppService;
import com.ironoath.web.service.SocialAppService;
import com.ironoath.web.service.WorldAppService;

/**
 * G01 的有限生产路径实验。五个普通新号共用一个隔离内存世界，只替换权威时间源。
 * 所有等级、资源、英雄、兵力、胜利和探索资格均由生产服务产生，不复位已消耗的地图目标。
 * 策略预算是实验输入，成熟档表示发展目标，是否到达必须读取输出。
 *
 * <p>输出目录可用 {@code -Dironoath.g01.evidenceDir=...} 指定，默认使用独立临时目录，
 * 避免 Maven target 清理丢失唯一证据。JSONL 保留逐次请求、收据、拒绝和全账号资产差额。
 * 本实验不包含微信客户端、Mongo 重启、关卡、抽卡、邮件领取、战令和完整 Bot 调度。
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
            new Strategy("mature-target", Set.of(), 120, 20, 800, 40, 3, true, true));

    @Autowired private ScenarioClock clock;
    @Autowired private PlayerInitService init;
    @Autowired private PlayerRepository players;
    @Autowired private ArmyRepository armies;
    @Autowired private MarchRepository marches;
    @Autowired private BattleReportStore reports;
    @Autowired private CityAppService city;
    @Autowired private ArmyAppService army;
    @Autowired private HeroAppService heroes;
    @Autowired private QuestAppService quests;
    @Autowired private ActivityAppService activities;
    @Autowired private LevelRewardAppService levelRewards;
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

    @Test
    @DisplayName("G01 五类普通新号以真实成本和有限目标推进180日并输出7/30/90/180日画像")
    void recordsReachabilityThroughProductionServicesWithoutGrantingFixtureAssets() throws Exception {
        String configuredDirectory = System.getProperty("ironoath.g01.evidenceDir");
        Path directory = configuredDirectory == null || configuredDirectory.isBlank()
                ? Files.createTempDirectory("ironoath-g01-") : Path.of(configuredDirectory);
        Files.createDirectories(directory);
        boolean complete = false;
        try (BufferedWriter writer = Files.newBufferedWriter(directory.resolve("timeline.jsonl"),
                StandardCharsets.UTF_8)) {
            timeline = writer;
            event("experiment", fields("runId", runId, "start", START, "days", 180,
                    "sourceRevision", System.getProperty("ironoath.g01.revision", "UNSPECIFIED"),
                    "configFingerprint", configs.fingerprint(), "strategies", STRATEGIES,
                    "world", "shared isolated in-memory world, finite consumed targets, no season reset",
                    "clock", "monotonic production ClockSource, time advances only between bounded sessions",
                    "scope", "production application services and test-profile repositories",
                    "excluded", List.of("WeChat/native UI", "Mongo/restart", "stages/sweeps", "mail claims",
                            "gacha", "battle pass", "payments", "full controller Bot tick", "all-source exhaustiveness")));
            for (day = 1; day <= 180; day++) {
                for (int slot = 0; slot < STRATEGIES.size(); slot++) {
                    Strategy strategy = STRATEGIES.get(slot);
                    long sessionStart = START + (day - 1L) * DAY + Duration.ofHours(slot * 4L).toMillis();
                    DayOfWeek weekday = Instant.ofEpochMilli(sessionStart).atZone(BUSINESS_ZONE).getDayOfWeek();
                    if (!strategy.weekdays().isEmpty() && !strategy.weekdays().contains(weekday)) {
                        continue;
                    }
                    clock.advanceTo(sessionStart);
                    Account account = accountFor(strategy);
                    playSession(account, sessionStart + Duration.ofMinutes(strategy.minutes()).toMillis());
                }
                if (day == 30 || day == 90 || day == 180) {
                    for (Account account : accounts) {
                        Map<String, Object> snapshot = snapshot(account);
                        account.snapshots.put(day, snapshot);
                        event("milestone", fields("strategy", account.strategy.name(), "snapshot", snapshot));
                    }
                }
            }
            assertThat(accounts).hasSize(5);
            for (Account account : accounts) {
                assertConservation(account);
                assertThat(account.snapshots.keySet())
                        .as("day-seven production profile is required before B09 uses the same legal account")
                        .containsExactly(7, 30, 90, 180);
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
                assertThat(account.sessions).isEqualTo(expectedSessions(account.strategy, 180));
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
            complete = true;
        } finally {
            Map<String, Object> summary = fields("runId", runId, "completed", complete,
                    "configFingerprint", configs.fingerprint(),
                    "sourceRevision", System.getProperty("ironoath.g01.revision", "UNSPECIFIED"),
                    "eventCount", eventSequence, "accounts", accounts.stream().map(this::summary).toList(),
                    "interpretation", "observed strategy outcomes, unmet targets and blockers remain explicit",
                    "snapshotBasis", "persisted credited assets at last active session, uncollected future output excluded");
            Files.writeString(directory.resolve("summary.json"),
                    json.writerWithDefaultPrettyPrinter().writeValueAsString(summary), StandardCharsets.UTF_8);
            System.out.println("G01_PRODUCTION_EVIDENCE=" + directory.toAbsolutePath().normalize());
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

    private int expectedSessions(Strategy strategy, int throughDay) {
        int slot = STRATEGIES.indexOf(strategy);
        int expected = 0;
        for (int scheduledDay = 1; scheduledDay <= throughDay; scheduledDay++) {
            long sessionStart = START + (scheduledDay - 1L) * DAY + Duration.ofHours(slot * 4L).toMillis();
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
        account.initialTroops = accountedTroops(account);
        assertThat(created.cityLevel()).as("ordinary initial city, no dev boost").isEqualTo(1);
        Coord home = world.homeOf(account.uid);
        account.viewCenters.add(home);
        event("ordinary-init", fields("strategy", strategy.name(), "uid", account.uid, "home", home,
                "receipt", safeReceipt(created), "initialAssets", account.initial, "initialTroops", account.initialTroops));
        return account;
    }

    private void playSession(Account account, long deadline) {
        account.sessions++;
        account.lastActiveDay = day;
        account.lastSessionAt = clock.nowMillis();
        event("session-start", fields("strategy", account.strategy.name(), "deadline", deadline));
        var login = audit(account, "login", () -> init.init(new PlayerInitReq(
                rid(), account.device, "成长验收", clock.nowMillis(), "")));
        assertThat(login.playerId()).isEqualTo(account.uid);
        settle(account);
        claimEarnedRewards(account);
        if (account.strategy.cityTarget() > 1) {
            long buildDeadline = Math.min(deadline, clock.nowMillis()
                    + Duration.ofMinutes(Math.max(3, account.strategy.minutes() / 4)).toMillis());
            buildWithinBudget(account, buildDeadline);
            claimEarnedRewards(account);
            arrangeLineup(account);
            cooperate(account);
            buyNeededIron(account);
            prepareArmy(account, deadline);
            for (int hunt = 0; hunt < account.strategy.huntsPerSession() && clock.nowMillis() < deadline; hunt++) {
                if (!huntOnce(account, deadline)) {
                    break;
                }
                claimEarnedRewards(account);
                prepareArmy(account, deadline);
            }
        }
        claimEarnedRewards(account);
        assertThat(clock.nowMillis()).as("session budget is never extended to manufacture wins").isLessThanOrEqualTo(deadline);
        assertConservation(account);
        event("session-end", fields("strategy", account.strategy.name(), "snapshot", snapshot(account)));
    }

    private void claimEarnedRewards(Account account) {
        // A bounded fixed point follows real prerequisite unlocks without assuming every configured goal is attainable.
        for (int pass = 0; pass < 8; pass++) {
            int claimed = 0;
            var questRows = audit(account, "quest:list", () -> quests.list(account.uid)).quests();
            for (var row : questRows) {
                if (row.claimable()) {
                    String choice = row.heroChoices().isEmpty() ? null : row.heroChoices().get(0).heroId();
                    audit(account, "quest:" + row.type() + ":" + row.questId(),
                            () -> quests.claim(account.uid, new QuestClaimReq(rid(), row.questId(), choice)));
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
            if (claimed == 0) {
                return;
            }
        }
        block(account, "claim-pass-budget", "eight actual prerequisite/claim passes consumed");
    }

    private void arrangeLineup(Account account) {
        List<String> selected = selectLineupHeroes(heroes.list(account.uid).heroes());
        if (selected.isEmpty()) {
            block(account, "no-earned-hero", "main quest has not granted a hero");
            return;
        }
        String main = selected.get(0);
        if (!main.equals(account.hero)) {
            audit(account, "lineup", () -> heroes.setLineup(account.uid, new SetLineupReq(rid(), 0, main, null, null)));
            account.hero = main;
        }
    }

    private static List<String> selectLineupHeroes(List<HeroView> owned) {
        return owned.stream()
                .sorted(Comparator.comparingLong(HeroView::power).reversed().thenComparing(HeroView::heroId))
                .limit(1).map(HeroView::heroId).toList();
    }

    private void buildWithinBudget(Account account, long deadline) {
        for (int action = 0; action < 16 && clock.nowMillis() < deadline; action++) {
            CityListResp view = audit(account, "city:list", () -> city.list(account.uid));
            List<String> candidates = buildingCandidates(account, view);
            boolean started = false;
            for (String configId : candidates) {
                BuildingView existing = view.buildings().stream()
                        .filter(building -> building.configId().equals(configId)).findFirst().orElse(null);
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
        List<String> infrastructure = List.of("barracks", "lumber_camp", "quarry", "farm", "iron_mine", "warehouse", "hospital");
        infrastructure.stream().filter(id -> !levels.containsKey(id)).forEach(result::add);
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
        if (levels.getOrDefault("barracks", 0) < Math.min(main, 5)) {
            result.add("barracks");
        }
        return new ArrayList<>(new LinkedHashSet<>(result));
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
        if (!shouldAttemptIronPurchase(account.strategy, day, assets(account))) {
            return;
        }
        var shelf = audit(account, "shop:list", () -> shop.list(account.uid, ShopCurrency.GOLD));
        var selected = shelf.rows().stream().filter(row -> row.rowId().equals("shop_res_iron_5k") && row.purchasable()).findFirst();
        if (selected.isEmpty()) {
            block(account, "iron-shop-gate", "weekly optional iron box is not purchasable");
            return;
        }
        var bought = audit(account, "cost:shop:iron", () -> shop.buy(account.uid,
                new ShopBuyReq(rid(), ShopCurrency.GOLD, selected.get().rowId(), 1)));
        audit(account, "item:iron-box", () -> bag.useItem(account.uid, new ItemUseReq(rid(), bought.itemId(), bought.count(), null)));
    }

    private static boolean shouldAttemptIronPurchase(Strategy strategy, int currentDay, Map<String, Long> balance) {
        return strategy.buyIron() && currentDay % 7 == 0 && balance.getOrDefault("IRON", 0L) < 3000L;
    }

    private void prepareArmy(Account account, long deadline) {
        ArmyListResp view = audit(account, "army:list", () -> army.list(account.uid));
        if (view.hospital().used() > 0 && !view.hospital().treating()) {
            try {
                var treated = audit(account, "cost:treat", () -> army.treat(account.uid, new TreatReq(rid())));
                account.declaredCosts.merge("treat", amountMap(treated.cost()), G01ProductionReachabilityTest::sumAmounts);
                if (treated.treatFinishAt() != null && treated.treatFinishAt() <= deadline) {
                    advanceAndSettle(account, treated.treatFinishAt());
                }
            } catch (BizException rejected) {
                if (rejected.errorCode() != ErrorCode.RESOURCE_NOT_ENOUGH && rejected.errorCode() != ErrorCode.CITY_RESOURCE_LOW) {
                    throw rejected;
                }
                block(account, "treat-resources", rejected.detail());
            }
        }
        view = audit(account, "army:list", () -> army.list(account.uid));
        if (account.hero == null || clock.nowMillis() >= deadline) {
            return;
        }
        long wanted = Math.min(account.strategy.troopTarget(), view.troopCap())
                - view.troopsInUse() - view.trainingInUse();
        UnitView unit = selectTrainingUnit(view.units());
        if (wanted > 0 && unit != null && view.queueSlots() < view.queueSlotsMax()) {
            long count = Math.min(Math.min(wanted, 40L), configs.longParam("TRAIN_BATCH_MAX"));
            Map<String, Long> balance = assets(account);
            for (var cost : unit.trainCost()) {
                if (cost.amount() > 0) {
                    count = Math.min(count, balance.getOrDefault(cost.type().name(), 0L) / cost.amount());
                }
            }
            if (count > 0) {
                long batch = count;
                var trained = audit(account, "cost:train", () -> army.train(account.uid,
                        new TrainReq(rid(), unit.unitId(), batch)));
                account.trained += trained.count();
                account.declaredCosts.merge("train", amountMap(trained.cost()), G01ProductionReachabilityTest::sumAmounts);
                if (trained.finishAt() <= deadline) {
                    advanceAndSettle(account, trained.finishAt());
                }
            } else {
                block(account, "train-resources", "ordinary iron/grain cannot afford one unlocked infantry");
            }
        }
    }

    private static UnitView selectTrainingUnit(List<UnitView> units) {
        return units.stream().filter(row -> row.unlocked() && row.tier() == 1 && row.training() == 0)
                .filter(row -> row.unitId().equals("unit_infantry_t1")).findFirst().orElse(null);
    }

    private boolean huntOnce(Account account, long deadline) {
        ArmyListResp view = audit(account, "army:list", () -> army.list(account.uid));
        if (account.hero == null || view.hospital().treating() || !marches.findByPlayerId(account.uid).isEmpty()) {
            block(account, "hunt-not-ready", "hero, treatment or an existing real march prevents a new hunt");
            return false;
        }
        List<MarchUnit> selectedUnits = selectMarchUnits(view.units(), account.strategy.troopTarget());
        if (selectedUnits.isEmpty()) {
            block(account, "hunt-troops", "fewer than twenty trained infantry available");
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
        try {
            sent = audit(account, "march:attack", () -> marchService.send(account.uid, new MarchReq(rid(),
                    selected.x(), selected.y(), selectedUnits, List.of(account.hero), MarchAction.ATTACK)));
        } catch (BizException rejected) {
            if (rejected.errorCode() != ErrorCode.RATE_LIMITED && rejected.errorCode() != ErrorCode.RESOURCE_NOT_ENOUGH) {
                throw rejected;
            }
            block(account, "hunt-" + rejected.errorCode(), rejected.getMessage());
            return false;
        }
        account.attacks++;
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
        return units.stream().filter(row -> row.unitId().equals("unit_infantry_t1") && row.count() >= 20L)
                .limit(1).map(row -> new MarchUnit(row.unitId(), Math.min(row.count(), troopTarget))).toList();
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
        int size = (int) configs.longParam("WORLD_SIZE");
        int chunk = (int) configs.longParam("WORLD_CHUNK_SIZE");
        ScoutSelection selection = selectScoutDestination(scoutCandidates(size, chunk), account.scoutIndex,
                world.homeOf(account.uid), account.viewCenters);
        account.scoutIndex = selection.nextIndex();
        Coord destination = selection.destination();
        if (destination == null) {
            block(account, "bounded-exploration", "twenty-five real scout destinations already considered");
            return false;
        }
        int x = destination.x();
        int y = destination.y();
        MarchResp sent;
        try {
            sent = audit(account, "march:scout", () -> marchService.send(account.uid, new MarchReq(rid(), x, y,
                    List.of(new MarchUnit(unit.unitId(), 1)), List.of(), MarchAction.SCOUT)));
        } catch (BizException rejected) {
            if (rejected.errorCode() != ErrorCode.WORLD_TARGET_INVALID) {
                throw rejected;
            }
            block(account, "scout-target-rejected", rejected.getMessage());
            return false;
        }
        account.scouts++;
        account.viewCenters.add(destination);
        if (sent.march().arriveAt() > deadline) {
            block(account, "scout-session-budget", "outbound scout consumes the remaining session");
            return false;
        }
        advanceAndSettle(account, sent.march().arriveAt());
        var returning = marches.findById(sent.march().marchId());
        if (returning.isPresent() && returning.get().returnArriveAt() != null && returning.get().returnArriveAt() <= deadline) {
            advanceAndSettle(account, returning.get().returnArriveAt());
            return true;
        }
        block(account, "scout-return-budget", "scout return remains a real pending march");
        return false;
    }

    private static List<Coord> scoutCandidates(int size, int chunk) {
        List<Coord> candidates = new ArrayList<>();
        for (int step = 0; step < 25; step++) {
            int x = Math.max(0, Math.min(size - 1, size / 2 + (step % 5 - 2) * chunk));
            int y = Math.max(0, Math.min(size - 1, size / 2 + (step / 5 - 2) * chunk));
            candidates.add(Coord.of(x, y));
        }
        return candidates;
    }

    private static ScoutSelection selectScoutDestination(List<Coord> candidates, int cursor,
                                                         Coord home, List<Coord> visited) {
        if (candidates.isEmpty()) {
            return new ScoutSelection(null, cursor);
        }
        Coord candidate = candidates.get(cursor % candidates.size());
        Coord selected = candidate.equals(home) || visited.contains(candidate) ? null : candidate;
        return new ScoutSelection(selected, cursor + 1);
    }

    private void advanceAndSettle(Account account, long time) {
        clock.advanceTo(time);
        settle(account);
    }

    private void settle(Account actor) {
        Map<String, Long> beforeTroops = new LinkedHashMap<>();
        Map<String, Long> beforeWounded = new LinkedHashMap<>();
        Map<String, WorldEntity> dueTargets = new LinkedHashMap<>();
        for (Account account : accounts) {
            beforeTroops.put(account.uid, accountedTroops(account));
            beforeWounded.put(account.uid, armies.findByPlayerId(account.uid).map(ArmyState::totalWounded).orElse(0L));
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
                account.reportedDead += report.result().atkDead() + report.result().atkOverflowDead();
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
        accounts.forEach(account -> before.put(account.uid, assets(account)));
        T receipt;
        try {
            receipt = action.get();
        } catch (RuntimeException failure) {
            recordChanges(actor, operation, before, fields("status", "rejected", "error", failure.getClass().getSimpleName(),
                    "detail", failure.getMessage()));
            throw failure;
        }
        recordChanges(actor, operation, before, fields("status", "accepted", "receipt", safeReceipt(receipt)));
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
                               Map<String, Object> outcome) {
        List<Object> changes = new ArrayList<>();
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
        }
        event("request", fields("strategy", actor.strategy.name(), "operation", operation, "outcome", outcome, "assetChanges", changes));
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
    }

    private Map<String, Object> snapshot(Account account) {
        var state = armies.findByPlayerId(account.uid);
        return fields("day", Math.min(day, 180), "asOf", clock.nowMillis(), "lastActiveDay", account.lastActiveDay,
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
                "visibleMonsterSamples", account.visibleSamples, "blockers", new LinkedHashMap<>(account.blockers));
    }

    private Map<String, Object> summary(Account account) {
        return fields("strategy", account.strategy, "uid", account.uid, "milestones", account.snapshots,
                "final", snapshot(account), "goldClassification",
                "permanent level and quest operation keys, recurring daily/weekly quests and activity keys, purchase debits retained separately",
                "unverified", List.of("full-source gold income", "mature starting roster", "hero growth and higher-tier army strategy",
                        "real-player retention", "WeChat and Mongo persistence", "all activity target reachability"));
    }

    private PlayerSave save(Account account) {
        return players.findByPlayerId(account.uid).orElseThrow();
    }

    private Map<String, Long> assets(Account account) {
        Map<String, Long> values = new LinkedHashMap<>();
        save(account).resources().forEach((type, resource) -> values.put(type, resource.current()));
        return values;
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
        private final Map<String, Long> initial = new LinkedHashMap<>();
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
        private final Map<String, WorldEntity> marchTargets = new LinkedHashMap<>();
        private String hero;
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
