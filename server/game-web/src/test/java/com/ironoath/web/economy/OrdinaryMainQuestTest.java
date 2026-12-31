package com.ironoath.web.economy;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Comparator;
import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.march.MarchRepository;
import com.ironoath.core.world.Coord;
import com.ironoath.web.battle.BattleReportStore;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.GachaDrawReq;
import com.ironoath.web.dto.generated.MarchAction;
import com.ironoath.web.dto.generated.MarchReq;
import com.ironoath.web.dto.generated.MarchUnit;
import com.ironoath.web.dto.generated.MarchView;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.QuestClaimReq;
import com.ironoath.web.dto.generated.QuestView;
import com.ironoath.web.dto.generated.ResourceType;
import com.ironoath.web.dto.generated.SetLineupReq;
import com.ironoath.web.dto.generated.SquadCreateReq;
import com.ironoath.web.dto.generated.TechResearchReq;
import com.ironoath.web.dto.generated.TrainReq;
import com.ironoath.web.dto.generated.ViewportReq;
import com.ironoath.web.dto.generated.WorldEntity;
import com.ironoath.web.dto.generated.WorldEntityType;
import com.ironoath.web.quest.QuestAppService;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.GachaAppService;
import com.ironoath.web.service.HeroAppService;
import com.ironoath.web.service.MarchAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.service.SocialAppService;
import com.ironoath.web.service.WorldAppService;
import com.ironoath.web.tech.TechAppService;

/** B20 验收 6。只控制时钟，进度、战报、收入和前置建筑全部由同一普通新号经业务服务取得。 */
@ActiveProfiles("test")
@SpringBootTest(properties = "spring.autoconfigure.exclude="
        + "org.springframework.boot.autoconfigure.mongo.MongoAutoConfiguration,"
        + "org.springframework.boot.autoconfigure.data.mongo.MongoDataAutoConfiguration,"
        + "org.springframework.boot.autoconfigure.data.mongo.MongoRepositoriesAutoConfiguration")
@Import(G01ProductionReachabilityTest.ScenarioClockConfiguration.class)
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class OrdinaryMainQuestTest {
    private static final String HERO = "hero_sr_02";
    private static final String INFANTRY = "unit_infantry_t1";
    private static final String TECH = "tech_agri_wood";

    @Autowired private G01ProductionReachabilityTest.ScenarioClock clock;
    @Autowired private ConfigRegistry configs;
    @Autowired private PlayerInitService init;
    @Autowired private QuestAppService quests;
    @Autowired private CityAppService city;
    @Autowired private ArmyAppService army;
    @Autowired private MarchAppService marches;
    @Autowired private MarchRepository marchStore;
    @Autowired private WorldAppService world;
    @Autowired private BattleReportStore reports;
    @Autowired private GachaAppService gacha;
    @Autowired private HeroAppService heroes;
    @Autowired private SocialAppService social;
    @Autowired private TechAppService tech;
    private String playerId;

    @Test
    @DisplayName("普通新号升级、训兵、实杀、抽将、建队、研究后连领主线 01 至 08，重登解锁 09")
    void claimThroughFirstResearch() {
        String device = "b20-" + requestId();
        var first = init.init(new PlayerInitReq(requestId(), device, "主线验收", clock.nowMillis(), ""));
        playerId = first.playerId();
        assertThat(first.cityLevel()).isOne();
        assertThat(first.resources().get(ResourceType.WOOD).current()).isEqualTo(5000L);
        assertThat(quest(1).current()).isZero();
        upgrade("main_city", 2, null);
        assertThat(quest(1).current()).isOne();
        upgrade("main_city", 3, null);
        assertThat(quest(1).heroChoices()).anyMatch(choice -> choice.heroId().equals(HERO));
        claim(1);
        assertThat(quest(2).current()).isGreaterThanOrEqualTo(10_000L);
        claim(2);

        upgrade("barracks", 1, 0);
        heroes.setLineup(playerId, new SetLineupReq(requestId(), 0, HERO, null, null));
        assertThat(heroes.list(playerId).troopCap()).isGreaterThanOrEqualTo(20);
        var training = army.train(playerId, new TrainReq(requestId(), INFANTRY, 20));
        assertThat(training.finishAt()).isEqualTo(clock.nowMillis() + 20 * 60_000L);
        clock.advanceTo(training.finishAt());
        assertThat(army.list(playerId).units()).anyMatch(unit -> INFANTRY.equals(unit.unitId()) && unit.count() == 20);
        assertThat(quest(3).current()).isEqualTo(20);
        claim(3);
        defeatVisibleMonster();
        claim(4);
        assertThat(quest(5).current()).isZero();
        gacha.draw(playerId, new GachaDrawReq(requestId(), "gacha_pool_newbie", 1));
        claim(5);

        // 等领地按普通时产积攒木石，再由 city.list 惰性结算。这里验证可达性，不假定首日资源够用。
        var wood = city.list(playerId).resources().get(ResourceType.WOOD);
        assertThat(wood.perHour()).isPositive();
        long hours = (wood.cap() - wood.current() + wood.perHour() - 1) / wood.perHour();
        clock.advanceTo(clock.nowMillis() + hours * 3_600_000L);
        assertThat(city.list(playerId).resources().get(ResourceType.WOOD).current()).isEqualTo(wood.cap());
        for (int level = 4; level <= 6; level++) {
            upgrade("main_city", level, null);
        }
        social.squadCreate(playerId, new SquadCreateReq(requestId(), "启程小队"));
        claim(6);
        assertThat(quest(7).current()).as("首建兵营时任务仍锁定").isZero();
        for (int level = 2; level <= 6; level++) {
            upgrade("barracks", level, null);
            assertThat(quest(7).current()).isEqualTo(level - 1);
        }
        claim(7);
        upgrade("academy", 1, 1);
        var started = tech.research(playerId, new TechResearchReq(requestId(), TECH));
        assertThat(started.finishAt()).isGreaterThan(clock.nowMillis());
        clock.advanceTo(started.finishAt() - 1);
        assertThat(quest(8).current()).isZero();
        clock.advanceTo(started.finishAt());
        assertThat(tech.list(playerId).techs()).anyMatch(row -> TECH.equals(row.techId()) && row.level() == 1);
        claim(8);

        var reloaded = init.init(new PlayerInitReq(requestId(), device, "主线验收", clock.nowMillis(), ""));
        assertThat(reloaded.playerId()).isEqualTo(playerId);
        for (int number = 1; number <= 8; number++) {
            assertThat(quest(number).claimed()).as("重登主线 %s", number).isTrue();
        }
        assertThat(quest(9).locked()).isFalse();
        assertThat(quest(9).claimed()).isFalse();
    }

    private void defeatVisibleMonster() {
        Coord home = world.homeOf(playerId);
        WorldEntity target = weakestVisible(home);
        // 出生点随玩家 ID 变化。附近没有低级怪时，派一名实兵侦查中心区，返程后只从新视口选怪。
        if (target == null || target.level() > 2) {
            int center = (int) (configs.longParam("WORLD_SIZE") / 2 + configs.longParam("WORLD_CHUNK_SIZE") / 2);
            var scout = marches.send(playerId, new MarchReq(requestId(), center, center,
                    List.of(new MarchUnit(INFANTRY, 1)), List.of(), MarchAction.SCOUT)).march();
            processAt(scout.arriveAt());
            finishReturn(scout);
            target = weakestVisible(Coord.of(center, center));
        }
        assertThat(target).as("已探索的视口中有可攻击的野怪").isNotNull();
        assertThat(reports.reportsOf(playerId)).isEmpty();
        var attack = marches.send(playerId, new MarchReq(requestId(), target.x(), target.y(),
                List.of(new MarchUnit(INFANTRY, 20)), List.of(HERO), MarchAction.ATTACK)).march();
        processAt(attack.arriveAt() - 1);
        assertThat(reports.reportsOf(playerId)).isEmpty();
        assertThat(quest(4).current()).isZero();
        processAt(attack.arriveAt());
        assertThat(reports.reportsOf(playerId)).singleElement().satisfies(report -> {
            assertThat(report.attackerId()).isEqualTo(playerId);
            assertThat(report.defenderId()).isEqualTo(attack.targetId());
            assertThat(report.createdAt()).isEqualTo(attack.arriveAt());
            assertThat(report.won()).as("击败 %s", attack.targetId()).isTrue();
        });
        assertThat(quest(4).current()).isOne();
        finishReturn(attack);
        assertThat(reports.reportsOf(playerId)).hasSize(1);
        assertThat(quest(4).current()).isOne();
    }

    private WorldEntity weakestVisible(Coord center) {
        var viewport = world.viewport(playerId, new ViewportReq(center.x(), center.y(), 0, List.of()));
        return viewport.chunks().stream().flatMap(chunk -> chunk.entities().stream())
                .filter(entity -> entity.type() == WorldEntityType.MONSTER && entity.level() != null)
                .min(Comparator.comparingInt(WorldEntity::level)
                        .thenComparingInt(entity -> center.distanceTo(Coord.of(entity.x(), entity.y())))
                        .thenComparing(WorldEntity::id)).orElse(null);
    }

    private void processAt(long time) {
        clock.advanceTo(time);
        marches.processDue(playerId, clock.nowMillis());
    }

    private void finishReturn(MarchView sent) {
        var returning = marchStore.findById(sent.marchId()).orElseThrow();
        processAt(returning.returnArriveAt());
        assertThat(marchStore.findById(sent.marchId())).isEmpty();
    }

    private void upgrade(String configId, int level, Integer firstX) {
        var built = city.upgrade(playerId, new CityUpgradeReq(requestId(), configId, firstX, firstX == null ? null : 0));
        clock.advanceTo(built.finishAt());
        assertThat(city.list(playerId).buildings()).as("%s 建成 %s 级", configId, level)
                .anyMatch(row -> configId.equals(row.configId()) && row.level() == level && row.finishAt() == null);
    }

    private QuestView quest(int number) {
        String id = "quest_main_0" + number;
        return quests.list(playerId).quests().stream().filter(row -> id.equals(row.questId())).findFirst().orElseThrow();
    }

    private void claim(int number) {
        var row = quest(number);
        assertThat(row.claimable()).as("%s %s/%s", row.questId(), row.current(), row.goalValue()).isTrue();
        assertThat(quest(number + 1).locked()).isTrue();
        var receipt = quests.claim(playerId, new QuestClaimReq(requestId(), row.questId(), number == 1 ? HERO : null));
        assertThat(receipt.questId()).isEqualTo(row.questId());
        assertThat(quest(number).claimed()).isTrue();
        assertThat(quest(number + 1).locked()).isFalse();
    }

    private static String requestId() {
        return UUID.randomUUID().toString();
    }
}
