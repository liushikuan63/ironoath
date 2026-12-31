package com.ironoath.web.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.groups.Tuple.tuple;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.battle.*;
import com.ironoath.common.num.FixedPoint;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.hero.HeroInstance;
import com.ironoath.core.hero.HeroRoster;
import com.ironoath.web.battle.*;
import com.ironoath.web.dto.generated.SkillTriggerView;
import com.ironoath.web.hero.EquipLedgers;
import com.ironoath.web.service.HeroStatsService;
import com.ironoath.web.service.SocialAppService;
import com.ironoath.web.store.memory.InMemoryBattleReportStore;
import com.ironoath.web.store.memory.InMemoryHeroStore;
import com.ironoath.web.store.memory.InMemoryInventoryStore;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.bson.Document;
import org.junit.jupiter.api.Test;
import org.springframework.data.mongodb.core.convert.MappingMongoConverter;
import org.springframework.data.mongodb.core.convert.NoOpDbRefResolver;
import org.springframework.data.mongodb.core.mapping.MongoMappingContext;
import org.springframework.http.converter.json.Jackson2ObjectMapperBuilder;

class SkillTriggerSideTest {
    private static final long NOW = 1_800_000_000_000L;
    private static final String HERO = "hero_ssr_01";
    private static final ConfigRegistry CONFIG = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
    private final BattleReportStore store = new InMemoryBattleReportStore();
    private final SocialAppService social = mock(SocialAppService.class);
    private final BattleReportService reports = new BattleReportService(CONFIG, store,
            new TimeService(() -> NOW), social, null, null, null);
    private final ObjectMapper json = Jackson2ObjectMapperBuilder.json().build();

    @Test
    void sameHeroOnBothSidesKeepsEachCastForBothOwnersAndSharedView() {
        var army = new BattleArmyFactory(CONFIG);
        var troops = army.fold(Map.of("unit_infantry_t1", 500L));
        var mapper = new HeroBattleMapper(CONFIG, new HeroStatsService(CONFIG),
                new EquipLedgers(new InMemoryInventoryStore(), CONFIG), new InMemoryHeroStore(), null);
        var left = army.toSide("left", troops, heroes(mapper, "left", 1), 0L, TechBonus.none(), 300L);
        var right = army.toSide("right", troops, heroes(mapper, "right", 3), 0L, TechBonus.none(), 300L);
        var result = BattleSimulator.simulate(new BattleInput(left, right, TerrainType.PLAIN, 1L,
                BattleType.PVP_SOLO, BattleModifier.none(), BattleModifier.none(), troops.stats(),
                troops.stats(), new BattleRulesAssembler(CONFIG).rules(), DefenderStore.none()));
        var pair = result.rounds().get(0).skills();
        assertThat(pair).extracting(SkillTrigger::appliedFixed).containsExactly(18000L, 21600L);
        assertThat(pair).extracting(SkillTrigger::side)
                .containsExactly(SkillTriggerSide.ATTACKER, SkillTriggerSide.DEFENDER);
        for (String owner : List.of("left", "right")) {
            String id = "battle_" + owner;
            var report = new BattleReport(id, owner, "left", "right", "守方", "攻方", BattleType.PVP_SOLO,
                    List.of(HERO), List.of(HERO), result, NOW, NOW + 1000L);
            store.saveExact(report);
            store.markShared(id, "alliance:qa");
            when(social.channelKeysOf("member")).thenReturn(List.of("alliance:qa"));
            var view = reports.open(owner, id);
            assertThat(view.result().rounds().get(0).skills())
                    .extracting(SkillTriggerView::side, SkillTriggerView::valueFixed)
                    .containsExactly(org.assertj.core.groups.Tuple.tuple("ATTACKER", 18000L),
                            org.assertj.core.groups.Tuple.tuple("DEFENDER", 21600L));
            assertThat(reports.open("member", id)).isEqualTo(view);
            assertThat(store.findById(id)).contains(report);
        }
    }

    private static List<HeroSnapshot> heroes(HeroBattleMapper mapper, String owner, int level) {
        var roster = new HeroRoster();
        roster.restoreHero(new HeroInstance(HERO, 1, 0L, 1, 0, level, 1));
        return mapper.teamSnapshot(owner, List.of(HERO), roster).heroes();
    }

    @Test
    void newAndLegacyTriggersRoundTripThroughJsonAndBson() throws Exception {
        var converter = new MappingMongoConverter(NoOpDbRefResolver.INSTANCE, new MongoMappingContext());
        converter.afterPropertiesSet();
        var current = cast(HERO, SkillTriggerSide.DEFENDER);
        ObjectNode encoded = json.valueToTree(current);
        var doc = new Document();
        converter.write(current, doc);
        assertThat(json.treeToValue(encoded, SkillTrigger.class)).isEqualTo(current);
        assertThat(converter.read(SkillTrigger.class, doc)).isEqualTo(current);
        var legacy = new SkillTrigger(current.round(), current.phase(), HERO, current.slot(),
                current.skillId(), current.effect(), current.valueFixed(), current.appliedFixed());
        for (boolean missing : List.of(true, false)) {
            if (missing) {
                encoded.remove("side");
                doc.remove("side");
            } else {
                encoded.putNull("side");
                doc.put("side", null);
            }
            assertThat(json.treeToValue(encoded, SkillTrigger.class)).isEqualTo(legacy);
            assertThat(converter.read(SkillTrigger.class, doc)).isEqualTo(legacy);
        }
    }

    @Test
    void legacyAmbiguityRetainsTheOriginalReplayAndDoesNotRewriteTheRecord() {
        var old = report(cast(HERO, null));
        store.saveExact(old);
        assertThat(reports.open("left", old.reportId()).result().rounds().get(0).skills())
                .extracting(SkillTriggerView::side).containsExactly("ATTACKER");
        assertThat(store.findById(old.reportId())).contains(old);
    }

    @Test
    void legacyBossAndDefenderAreStillDefenders() {
        var old = report(cast(BossMechanic.TRIGGER_SOURCE, null), cast("defender", null));
        store.saveExact(old);
        assertThat(reports.open("left", old.reportId()).result().rounds().get(0).skills())
                .extracting(SkillTriggerView::side).containsExactly("DEFENDER", "DEFENDER");
    }

    @Test
    void bossTriggerViewsUseActualValuesAndKeepStoredUnits() {
        var reinforcement = reinforce(6);
        var shield = new SkillTrigger(1, SkillPhase.EVERY_ROUND, BossMechanic.TRIGGER_SOURCE, 0,
                "boss_shield_phase", SkillEffect.BUFF_DEF, 5000L, 3_755_000L, SkillTriggerSide.DEFENDER);
        // 旧记录没有 side，仍按来源认定为守方。
        var counter = new SkillTrigger(1, SkillPhase.ON_HIT, BossMechanic.TRIGGER_SOURCE, 0,
                "boss_counter_strike", SkillEffect.DAMAGE, 1500L, 3L);
        var saved = report(reinforcement, shield, counter);
        store.saveExact(saved);
        var view = reports.open("left", saved.reportId());
        assertThat(view.result().rounds().get(0).skills())
                .extracting(SkillTriggerView::side, SkillTriggerView::skillName, SkillTriggerView::valueFixed)
                .containsExactly(tuple("DEFENDER", "增援", 60_000L),
                        tuple("DEFENDER", "护盾阶段", 3_755_000L), tuple("DEFENDER", "反击", 30_000L));
        assertThat(reports.open("left", saved.reportId())).isEqualTo(view);
        assertThat(store.findById(saved.reportId())).contains(saved);
    }

    @Test
    void bossCountsRespectTheRepresentableRange() {
        long limit = Long.MAX_VALUE / FixedPoint.SCALE;
        var saved = report(reinforce(0), reinforce(limit));
        store.saveExact(saved);
        assertThat(reports.open("left", saved.reportId()).result().rounds().get(0).skills())
                .extracting(SkillTriggerView::valueFixed).containsExactly(0L, limit * FixedPoint.SCALE);
    }

    @Test
    void unrepresentableBossCountCannotWrapOrRewriteTheReport() {
        var saved = report(reinforce(Long.MAX_VALUE / FixedPoint.SCALE + 1));
        store.saveExact(saved);
        assertThatThrownBy(() -> reports.open("left", saved.reportId())).isInstanceOf(ArithmeticException.class);
        assertThat(store.findById(saved.reportId())).contains(saved);
    }

    private static SkillTrigger reinforce(long count) {
        return new SkillTrigger(1, SkillPhase.ROUND_START, BossMechanic.TRIGGER_SOURCE, 0,
                "boss_reinforcement", SkillEffect.BUFF_DEF, 2000L, count, SkillTriggerSide.DEFENDER);
    }

    @Test
    void bossProjectionRequiresSourceDefenderAndExactMechanism() {
        var fromHero = new SkillTrigger(1, SkillPhase.ROUND_START, HERO, 0,
                "boss_reinforcement", SkillEffect.BUFF_DEF, 2000L, 6L, SkillTriggerSide.DEFENDER);
        var fromAttacker = new SkillTrigger(1, SkillPhase.ON_HIT, BossMechanic.TRIGGER_SOURCE, 0,
                "boss_counter_strike", SkillEffect.DAMAGE, 1500L, 3L, SkillTriggerSide.ATTACKER);
        var unknown = new SkillTrigger(1, SkillPhase.ROUND_START, BossMechanic.TRIGGER_SOURCE, 0,
                "boss_reinforcement_old", SkillEffect.BUFF_DEF, 2000L, 8L);
        var saved = report(fromHero, fromAttacker, unknown, cast(HERO, SkillTriggerSide.DEFENDER));
        store.saveExact(saved);
        assertThat(reports.open("left", saved.reportId()).result().rounds().get(0).skills())
                .extracting(SkillTriggerView::skillName, SkillTriggerView::valueFixed)
                .containsExactly(tuple("boss_reinforcement", 6L), tuple("boss_counter_strike", 3L),
                        tuple("boss_reinforcement_old", 8L), tuple("澜崩", 18000L));
    }

    @Test
    void sameIdWithDifferentSideIsAConflict() {
        var first = report(cast(HERO, SkillTriggerSide.DEFENDER));
        store.saveExact(first);
        assertThatThrownBy(() -> store.saveExact(report(cast(HERO, SkillTriggerSide.ATTACKER))))
                .isInstanceOf(IllegalStateException.class);
        assertThat(store.findById(first.reportId())).contains(first);
    }

    private static SkillTrigger cast(String hero, SkillTriggerSide side) {
        return new SkillTrigger(1, SkillPhase.ROUND_START, hero, 0, "skill_ssr_lan_beng",
                SkillEffect.DAMAGE, 18000L, 18000L, side);
    }

    private static BattleReport report(SkillTrigger... casts) {
        var round = new RoundSnapshot(1, Map.of(), Map.of(), 0, 0, 0, 0, 0, 0, List.of(casts),
                Map.of(), Map.of());
        var result = new BattleResult(Winner.DRAW, List.of(round), 1, Map.of(), Map.of(),
                0, 0, 0, 0, 0, 0, Map.of(), 0, 1, List.of());
        return new BattleReport("battle_same", "left", "left", "right", "守方", "攻方", BattleType.PVP_SOLO,
                List.of(HERO), List.of(HERO, "defender"), result, NOW, NOW + 1000L);
    }
}
