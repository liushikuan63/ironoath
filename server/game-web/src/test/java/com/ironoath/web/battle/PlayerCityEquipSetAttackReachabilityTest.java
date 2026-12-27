package com.ironoath.web.battle;

import com.ironoath.battle.ArmySide;
import com.ironoath.battle.BattleModifier;
import com.ironoath.battle.BattleResult;
import com.ironoath.battle.BattleType;
import com.ironoath.battle.HeroSnapshot;
import com.ironoath.battle.OrgBonus;
import com.ironoath.battle.RoundSnapshot;
import com.ironoath.battle.TechBonus;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.EquipCfg;
import com.ironoath.config.cfg.EquipSetCfg;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.hero.EquipSlot;
import com.ironoath.core.hero.HeroAttrs;
import com.ironoath.core.hero.HeroInstance;
import com.ironoath.core.hero.HeroRepository;
import com.ironoath.core.hero.HeroRoster;
import com.ironoath.core.march.March;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.reward.RewardService;
import com.ironoath.core.world.Coord;
import com.ironoath.web.hero.EquipLedgers;
import com.ironoath.web.limit.InMemoryDailyCounter;
import com.ironoath.web.nation.NationPolicyBonuses;
import com.ironoath.web.reward.PlayerWallet;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.HeroStatsService;
import com.ironoath.web.service.PowerRefreshService;
import com.ironoath.web.service.PowerService;
import com.ironoath.web.service.PublicEnemyBroadcaster;
import com.ironoath.web.service.SocialAppService;
import com.ironoath.web.service.WorldAppService;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.ApplicationEventPublisher;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** Four ordinary production mapping paths with identical fixed-attribute controls. */
class PlayerCityEquipSetAttackReachabilityTest {
    private static final String ATTACKER = "owned-city-equip-set-attacker";
    private static final String DEFENDER = "owned-city-equip-set-defender";
    private static final String HERO = "hero_ssr_02";
    private static final String UNIT = "unit_infantry_t1";
    private static final long TROOPS = 1_000L;
    private static final long NOW = 1_800_000_000_000L;
    private static final long SEED = 261_206L;
    private static final List<String> EQUIPMENT = List.of(
            "eq_pojun_blade", "eq_pojun_plate", "eq_pojun_warhorse", "eq_pojun_tiger_tally");

    @ParameterizedTest
    @ValueSource(ints = {2, 4})
    void ordinaryCityAttackerReceivesAttackSet(int pieces) {
        verifyReachability(false, ATTACKER, pieces);
    }

    @ParameterizedTest
    @ValueSource(ints = {2, 4})
    void ordinaryCityDefenderReceivesAttackSet(int pieces) {
        verifyReachability(false, DEFENDER, pieces);
    }

    @ParameterizedTest
    @ValueSource(ints = {2, 4})
    void ordinaryInterceptionAttackerReceivesAttackSet(int pieces) {
        verifyReachability(true, ATTACKER, pieces);
    }

    @ParameterizedTest
    @ValueSource(ints = {2, 4})
    void ordinaryInterceptedGathererReceivesAttackSet(int pieces) {
        verifyReachability(true, DEFENDER, pieces);
    }

    @Test
    void missingMainKeepsTheGarrisonButActivatesNoHeroes() {
        Fixture fixture = cityWithSlots(Arrays.asList(null, null, HERO));
        assertThat(fixture.defense().heroes()).isEmpty();
        assertThat(fixture.defense().attackSet()).isZero();
        assertDefenderReports(fixture, List.of());
    }

    @Test
    void emptyFirstDeputyPreservesSecondSlotAndBothReportLists() {
        Fixture fixture = cityWithSlots(Arrays.asList("hero_sr_02", null, HERO));
        assertThat(fixture.defense().heroes()).extracting(HeroSnapshot::slot).containsExactly(0, 2);
        assertThat(fixture.defense().heroes()).extracting(HeroSnapshot::heroId)
                .containsExactly("hero_sr_02", HERO);
        assertThat(fixture.defense().attackSet()).isPositive();
        assertDefenderReports(fixture, List.of("hero_sr_02", HERO));
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void sparseMarchReportsOnlyParticipantsOnBothSides(boolean interception) {
        ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        List<String> marchSlots = List.of("", "", HERO);
        Fixture fixture = fixture(configs, interception, ATTACKER, 2, List.of(HERO), marchSlots);
        assertThat(resolve(fixture, interception).totalRounds()).isPositive();
        assertThat(fixture.attacker().heroes()).isEqualTo(marchSlots);
        if (interception) {
            assertThat(fixture.gatherer().heroes()).isEqualTo(marchSlots);
            assertThat(fixture.defense().heroes()).extracting(HeroSnapshot::slot).containsExactly(2);
        }
        assertDefenderReports(fixture, List.of(HERO));
    }

    private static Fixture cityWithSlots(List<String> slots) {
        ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        Fixture fixture = fixture(configs, false, DEFENDER, 2, slots);
        assertThat(resolve(fixture, false).totalRounds()).isPositive();
        return fixture;
    }

    private static void assertDefenderReports(Fixture fixture, List<String> expected) {
        assertThat(fixture.reports()).extracting(BattleReport::ownerId).containsExactly(ATTACKER, DEFENDER);
        assertThat(fixture.reports()).allSatisfy(report -> {
            assertThat(report.defenderHeroIds()).isEqualTo(expected);
            assertThat(report.attackerHeroIds()).containsExactly(HERO);
        });
    }

    private static void verifyReachability(boolean interception, String equippedPlayer, int pieces) {
        ConfigRegistry original = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        Fixture equipped = fixture(original, interception, equippedPlayer, pieces);
        Fixture control = fixture(withoutSetMembership(original), interception, equippedPlayer, pieces);
        EquipSetCfg set = original.get(EquipSetCfg.class, "set_pojun");
        long declaredAttackBonus = pieces == 4 ? set.pieces4Ratio() : set.pieces2Ratio();

        assertThat(equipped.flatAttributes()).as("control preserves every fixed equipment attribute")
                .isEqualTo(control.flatAttributes());
        assertThat(equipped.heroes()).as("both sides retain identical hero attributes, skills and slots")
                .isEqualTo(control.heroes());
        assertThat(declaredAttackBonus).isPositive();
        assertThat(equipped.attackSetBonuses().get(equippedPlayer)).isEqualTo(declaredAttackBonus);
        assertThat(control.attackSetBonuses().values()).containsOnly(0L);
        String opponent = ATTACKER.equals(equippedPlayer) ? DEFENDER : ATTACKER;
        assertThat(equipped.attackSetBonuses().get(opponent)).isZero();
        assertThat(equipped.attacker().isRallyMarch()).isFalse();
        assertThat(control.attacker().isRallyMarch()).isFalse();

        BattleResult withSet = resolve(equipped, interception);
        BattleResult withoutSet = resolve(control, interception);
        assertThat(withSet.seed()).isEqualTo(SEED);
        assertThat(withoutSet.seed()).isEqualTo(SEED);
        assertThat(withSet.rounds()).isNotEmpty();
        assertThat(withoutSet.rounds()).isNotEmpty();
        verifyNoInteractions(equipped.socials(), control.socials());
        RoundSnapshot enhanced = withSet.rounds().get(0);
        RoundSnapshot baseline = withoutSet.rounds().get(0);
        long actual = ATTACKER.equals(equippedPlayer) ? enhanced.atkAttack() : enhanced.defAttack();
        long expected = ATTACKER.equals(equippedPlayer) ? baseline.atkAttack() : baseline.defAttack();
        long opponentActual = ATTACKER.equals(equippedPlayer) ? enhanced.defAttack() : enhanced.atkAttack();
        long opponentBaseline = ATTACKER.equals(equippedPlayer) ? baseline.defAttack() : baseline.atkAttack();
        assertThat(expected).as("real production resolution reached a nonzero kernel attack").isPositive();
        assertThat(opponentActual).as("the unequipped side keeps its first-round attack")
                .isEqualTo(opponentBaseline);
        assertThat(actual)
                .as("%s %s must receive the configured %s-piece attack set",
                        interception ? "interception" : "city combat", equippedPlayer, pieces)
                .isGreaterThan(expected);
    }

    private static BattleResult resolve(Fixture fixture, boolean interception) {
        if (interception) {
            assertThat(fixture.gatherer().status()).isEqualTo(March.Status.GATHERING);
            assertThat(fixture.gatherer().isRallyMarch()).isFalse();
            return fixture.service().interceptGatherer(fixture.attacker(), fixture.gatherer(), NOW).result();
        }
        return fixture.service().resolve(fixture.attacker(), NOW, Map.of(ATTACKER, 1L)).result();
    }

    /** Change only set membership, preserving every other component of each equipment row. */
    private static ConfigRegistry withoutSetMembership(ConfigRegistry original) {
        ConfigRegistry control = spy(original.readOnlySnapshot());
        doAnswer(invocation -> {
            EquipCfg row = original.get(EquipCfg.class, invocation.getArgument(1, String.class));
            return new EquipCfg(row.id(), row.name(), row.slot(), row.rarity(), row.might(),
                    row.command(), row.wisdom(), row.requireLevel(), null, row.forgeMax());
        }).when(control).get(eq(EquipCfg.class), anyString());
        return control;
    }

    private static Fixture fixture(ConfigRegistry configs, boolean interception,
                                   String equippedPlayer, int pieces) {
        return fixture(configs, interception, equippedPlayer, pieces, List.of(HERO));
    }

    private static Fixture fixture(ConfigRegistry configs, boolean interception,
                                   String equippedPlayer, int pieces, List<String> slots) {
        return fixture(configs, interception, equippedPlayer, pieces, slots, List.of(HERO));
    }

    private static Fixture fixture(ConfigRegistry configs, boolean interception,
                                   String equippedPlayer, int pieces, List<String> slots, List<String> marchSlots) {
        var inventories = mock(InventoryRepository.class);
        var heroRepository = mock(HeroRepository.class);
        var equipment = new EquipLedgers(inventories, configs);
        var stats = new HeroStatsService(configs);
        var socials = mock(SocialStore.class);
        var mapper = new HeroBattleMapper(configs, stats, equipment, heroRepository, socials);
        Map<String, HeroAttrs> flatAttributes = new LinkedHashMap<>();
        Map<String, List<HeroSnapshot>> heroes = new LinkedHashMap<>();
        Map<String, Long> attackSetBonuses = new LinkedHashMap<>();
        for (String player : List.of(ATTACKER, DEFENDER)) {
            HeroInstance hero = new HeroInstance(HERO, 20, 0L, 1, 0, 1, 1);
            Inventory bag = Inventory.empty(10);
            int ownedPieces = player.equals(equippedPlayer) ? pieces : 0;
            for (String equipId : EQUIPMENT.subList(0, ownedPieces)) {
                EquipCfg row = configs.get(EquipCfg.class, equipId);
                String uid = bag.mintEquips(equipId, 1).get(0);
                bag.markWorn(uid, true);
                hero.equip(EquipSlot.valueOf(row.slot().name()), uid);
            }
            HeroRoster roster = new HeroRoster();
            roster.restoreHero(hero);
            if (DEFENDER.equals(player)) {
                for (String id : slots) {
                    if (id != null && !roster.owns(id)) {
                        roster.restoreHero(new HeroInstance(id, 1, 0L, 1, 0, 1, 1));
                    }
                }
                roster.setLineup(0, slots.get(0), slots.subList(1, slots.size()), stats.rules());
            } else {
                roster.setLineup(0, HERO, List.of(), stats.rules());
            }
            when(inventories.findByPlayerId(player)).thenReturn(Optional.of(bag));
            when(heroRepository.findByPlayerId(player)).thenReturn(Optional.of(roster));
            flatAttributes.put(player, stats.equipFlat(equipment.of(player), hero));
            heroes.put(player, mapper.snapshots(player, List.of(HERO), roster));
            attackSetBonuses.put(player,
                    stats.equipSetBonuses(equipment.of(player), roster.lineup(0, stats.rules()), roster)[0]);
        }

        var armies = new InMemoryArmyStore();
        assertThat(armies.insertIfAbsent(ATTACKER, new ArmyState())).isTrue();
        ArmyState defendingCityArmy = new ArmyState();
        if (!interception) {
            defendingCityArmy.add(UNIT, TROOPS);
        }
        assertThat(armies.insertIfAbsent(DEFENDER, defendingCityArmy)).isTrue();
        var players = new InMemoryPlayerStore();
        for (String player : List.of(ATTACKER, DEFENDER)) {
            Map<String, PlayerResourceState> resources = new LinkedHashMap<>();
            for (String resource : configs.resourceIds()) {
                resources.put(resource, new PlayerResourceState(0L, 1_000L, 0L, 0L, NOW));
            }
            assertThat(players.insertIfAbsent(PlayerSave.createNew(player, "device-" + player,
                    "fixture-" + player, 0, NOW, 20, resources,
                    new PlayerPower(1_000L, 1_000L, 1_000L), null))).isTrue();
        }
        var cities = mock(CityRepository.class);
        when(cities.findByPlayerId(anyString())).thenReturn(Optional.empty());
        var policies = mock(NationPolicyBonuses.class);
        when(policies.combatBonusFor(anyString())).thenReturn(OrgBonus.none());
        var tech = mock(BattleTechBonuses.class);
        when(tech.forPlayer(anyString())).thenReturn(TechBonus.none());
        var counterplay = mock(CounterplayModifiers.class);
        when(counterplay.attackerSide(ATTACKER, DEFENDER, NOW)).thenReturn(BattleModifier.none());
        var reports = mock(BattleReportService.class);
        List<BattleReport> recorded = new ArrayList<>();
        doAnswer(invocation -> {
            BattleReport report = new BattleReport("owned-report-" + invocation.getArgument(0, String.class),
                invocation.getArgument(0), invocation.getArgument(1), invocation.getArgument(2),
                invocation.getArgument(3), invocation.getArgument(4), invocation.getArgument(5),
                invocation.getArgument(6), invocation.getArgument(7), invocation.getArgument(8),
                invocation.getArgument(9, Long.class), NOW + 60_000L);
            recorded.add(report);
            return report;
        })
                .when(reports).record(anyString(), anyString(), anyString(), anyString(), anyString(),
                        any(BattleType.class), anyList(), anyList(), any(BattleResult.class), anyLong());
        var defense = new RecordingArmyFactory(configs);
        var service = new PlayerCityBattleService(configs, defense, policies,
                new BattleRulesAssembler(configs), mapper, stats, heroRepository, armies, cities, players,
                mock(ArmyAppService.class), mock(PlayerWallet.class), mock(RewardService.class),
                new PowerService(configs, stats, equipment), mock(PowerRefreshService.class), reports,
                new InMemoryDailyCounter(), () -> SEED, mock(SocialAppService.class), counterplay,
                mock(WorldAppService.class), mock(PublicEnemyBroadcaster.class), tech,
                mock(ApplicationEventPublisher.class));
        March attacker = new March("owned-equip-set-attack", ATTACKER,
                Coord.of(256, 256), Coord.of(257, 256), NOW - 1_000L, NOW,
                Map.of(UNIT, TROOPS), marchSlots, 10_000L, 1,
                interception ? March.TargetType.RESOURCE : March.TargetType.PLAYER_CITY,
                interception ? "owned-resource-point" : DEFENDER, March.Action.ATTACK);
        attacker.arrive(NOW);
        March gatherer = new March("owned-equip-set-gatherer", DEFENDER,
                Coord.of(258, 256), Coord.of(257, 256), NOW - 1_000L, NOW,
                Map.of(UNIT, TROOPS), marchSlots, 10_000L, 1,
                March.TargetType.RESOURCE, "owned-resource-point", March.Action.GATHER);
        gatherer.arrive(NOW);
        return new Fixture(service, attacker, gatherer, Map.copyOf(flatAttributes), Map.copyOf(heroes),
                Map.copyOf(attackSetBonuses), socials, defense, recorded);
    }

    private record Fixture(PlayerCityBattleService service, March attacker, March gatherer,
                           Map<String, HeroAttrs> flatAttributes, Map<String, List<HeroSnapshot>> heroes,
                           Map<String, Long> attackSetBonuses, SocialStore socials,
                           RecordingArmyFactory defense, List<BattleReport> reports) { }

    private static final class RecordingArmyFactory extends BattleArmyFactory {
        private ArmySide defendingSide;

        private RecordingArmyFactory(ConfigRegistry configs) {
            super(configs);
        }

        @Override
        public ArmySide toSide(String sideId, Folded folded, List<HeroSnapshot> heroes,
                               long equipBonus, long setBonus, TechBonus tech, long beds, OrgBonus org) {
            ArmySide side = super.toSide(sideId, folded, heroes, equipBonus, setBonus, tech, beds, org);
            if (DEFENDER.equals(sideId)) {
                defendingSide = side;
            }
            return side;
        }

        List<HeroSnapshot> heroes() {
            return defendingSide.heroes();
        }

        long attackSet() {
            return defendingSide.attackEquipBonusFixed();
        }
    }
}
