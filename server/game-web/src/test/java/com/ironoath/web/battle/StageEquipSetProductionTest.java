package com.ironoath.web.battle;

import com.ironoath.battle.BattleInput;
import com.ironoath.battle.BattleModifier;
import com.ironoath.battle.BattleResult;
import com.ironoath.battle.BattleSimulator;
import com.ironoath.battle.BattleType;
import com.ironoath.battle.TechBonus;
import com.ironoath.battle.TerrainType;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.EquipCfg;
import com.ironoath.config.cfg.EquipSetCfg;
import com.ironoath.config.cfg.StageCfg;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.hero.EquipSlot;
import com.ironoath.core.hero.HeroInstance;
import com.ironoath.core.hero.HeroRepository;
import com.ironoath.core.hero.HeroRoster;
import com.ironoath.core.hero.Lineup;
import com.ironoath.web.hero.EquipLedgers;
import com.ironoath.web.service.HeroStatsService;
import com.ironoath.web.service.StageAppService;
import com.ironoath.web.social.SocialStore;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.when;

/** Uses existing APIs so the missing production connection is an executable business RED. */
class StageEquipSetProductionTest {
    private static final String PLAYER = "owned-stage-equip-set-player";
    private static final String HERO = "hero_ssr_02";
    private static final String RESERVE_HERO = "hero_ssr_01";
    private static final List<String> SELECTED = List.of(HERO);
    private static final List<String> EQUIPMENT = List.of(
            "eq_pojun_blade", "eq_pojun_plate", "eq_pojun_warhorse", "eq_pojun_tiger_tally");
    private static final Map<String, Long> TROOPS = Map.of("unit_infantry_t1", 1000L);
    private static final long SEED = 2026120601L;

    @ParameterizedTest
    @ValueSource(ints = {2, 4})
    void selectedTwoAndFourPieceSetsReachTheSharedChallengeAndSweepKernel(int pieces) {
        ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        ConfigRegistry noSet = withoutEquipmentSetIds(configs);
        HeroRoster roster = roster(pieces);
        Fixture active = fixture(configs, roster);
        Fixture control = fixture(noSet, roster);
        assertThat(active.mapper().snapshots(PLAYER, SELECTED, roster))
                .as("the control removes only set identity, keeping fixed hero attributes and skills")
                .isEqualTo(control.mapper().snapshots(PLAYER, SELECTED, roster));
        EquipSetCfg set = configs.get(EquipSetCfg.class, "set_pojun");
        long expectedSet = pieces == 4 ? set.pieces4Ratio() : set.pieces2Ratio();
        assertThat(active.stats().equipSetBonuses(active.equips().of(PLAYER),
                new Lineup(0, HERO, List.of()), roster)[0]).isEqualTo(expectedSet);

        long actual = firstAttack(active);
        long unconnected = firstAttack(control);
        assertThat(actual).as("%s equipped pieces must affect the actual StageAppService.execute call", pieces)
                .isGreaterThan(unconnected);
        assertThat(actual).as("the equipment percentage belongs to its independent C multiplier")
                .isEqualTo(expectedFirstAttack(active, expectedSet));
    }

    @Test
    void removingTheSecondPieceRemovesTheProductionSetAttack() {
        ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        ConfigRegistry noSet = withoutEquipmentSetIds(configs);
        HeroRoster roster = roster(2);
        Fixture active = fixture(configs, roster);
        Fixture control = fixture(noSet, roster);
        assertThat(firstAttack(active)).isGreaterThan(firstAttack(control));
        roster.hero(HERO).equip(EquipSlot.ARMOR, null);
        assertThat(active.mapper().snapshots(PLAYER, SELECTED, roster))
                .isEqualTo(control.mapper().snapshots(PLAYER, SELECTED, roster));
        assertThat(firstAttack(active)).as("one remaining piece has no set effect")
                .isEqualTo(firstAttack(control));
    }

    @Test
    void equipmentOnAnUnselectedHeroCannotCompleteTheSelectedTeamsSet() {
        ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        HeroRoster roster = roster(1);
        HeroInstance reserve = roster.hero(RESERVE_HERO);
        reserve.equip(EquipSlot.ARMOR, "eq_pojun_plate");
        Fixture active = fixture(configs, roster);
        Fixture control = fixture(withoutEquipmentSetIds(configs), roster);
        assertThat(firstAttack(active)).as("the reserve hero is owned but absent from the battle")
                .isEqualTo(firstAttack(control));
    }

    @Test
    void duplicateSelectedHeroesCannotCountTheSameTwoPiecesAsFour() {
        Fixture active = fixture(ConfigRegistry.loadFromDirectory(Path.of("contract/config")), roster(2));
        assertInvalidHeroes(active, List.of(HERO, HERO), "同一武将");
    }

    @Test
    void selectedHeroSlotsCannotExceedTheConfiguredLineupSize() {
        Fixture active = fixture(ConfigRegistry.loadFromDirectory(Path.of("contract/config")), roster(2));
        int size = active.stats().rules().lineupSize();
        List<String> oversized = new java.util.ArrayList<>(java.util.Collections.nCopies(size + 1, null));
        oversized.set(0, HERO);
        assertInvalidHeroes(active, oversized, "不得超过");
    }

    @Test
    void anUnownedHeroIsRejectedWithTheBusinessParameterError() {
        Fixture active = fixture(ConfigRegistry.loadFromDirectory(Path.of("contract/config")), roster(2));
        assertInvalidHeroes(active, List.of("hero-not-owned"), "尚未拥有");
    }

    @Test
    void emptyHeroSlotsKeepTheirExistingMeaning() {
        Fixture active = fixture(ConfigRegistry.loadFromDirectory(Path.of("contract/config")), roster(2));
        StageCfg stage = active.configs().get(StageCfg.class, "stage_01_01");
        var selected = active.service().execute(stage, PLAYER, TROOPS, SELECTED, SEED, 100L, null);
        var withEmptySlots = active.service().execute(stage, PLAYER, TROOPS,
                Arrays.asList(HERO, null, ""), SEED, 100L, null);
        assertThat(withEmptySlots).isEqualTo(selected);
        assertThat(active.service().execute(stage, PLAYER, TROOPS, null, SEED, 100L, null))
                .isEqualTo(active.service().execute(stage, PLAYER, TROOPS, List.of(), SEED, 100L, null));
    }

    @Test
    void changingOnlyAttackerTierMustNotChangeStageDefense() {
        var fixture = fixture(ConfigRegistry.loadFromDirectory(Path.of("contract/config")), roster(0));
        var stage = fixture.configs().get(StageCfg.class, "stage_01_02");
        var low = fight(fixture, stage, TROOPS).rounds().get(0);
        var high = fight(fixture, stage, Map.of("unit_infantry_t4", 1000L)).rounds().get(0);
        assertThat(high.atkAttack()).isGreaterThan(low.atkAttack());
        assertThat(high.defDefense()).isEqualTo(low.defDefense());
        assertThat(high.defAttack()).isEqualTo(low.defAttack());
    }

    @Test
    void changingOnlyEnemyTierMustChangeStageDefense() {
        var fixture = fixture(ConfigRegistry.loadFromDirectory(Path.of("contract/config")), roster(0));
        var stage = fixture.configs().get(StageCfg.class, "stage_01_02");
        var stronger = new StageCfg(stage.id(), stage.chapterId(), stage.stageNo(), stage.name(),
                stage.enemyTier() + 1, stage.enemyInfantry(), stage.enemyCavalry(), stage.enemyArcher(),
                stage.enemySiege(), stage.staminaCost(), stage.checkpoint(), stage.bossMechanic(),
                stage.roundLimit(), stage.unitRestriction(), stage.rewardGold());
        var first = fight(fixture, stage, TROOPS).rounds().get(0);
        var next = fight(fixture, stronger, TROOPS).rounds().get(0);
        assertThat(next.atkAttack()).isEqualTo(first.atkAttack());
        assertThat(next.defDefense()).isGreaterThan(first.defDefense());
        assertThat(next.defAttack()).isGreaterThan(first.defAttack());
    }

    @Test
    void chapterBossUsesItsOwnStatsAndMechanic() {
        var fixture = fixture(ConfigRegistry.loadFromDirectory(Path.of("contract/config")), roster(0));
        var stage = fixture.configs().get(StageCfg.class, "stage_03_10");
        var attack = fixture.factory().fold(TROOPS);
        var defense = fixture.factory().fold(enemyArmy(stage));
        var attacker = fixture.factory().toSide(PLAYER, attack, List.of(), 0L, TechBonus.none(), 0L);
        var defender = fixture.factory().toSide(stage.id(), defense, List.of(), 0L, TechBonus.none(), 0L);
        var expected = BattleSimulator.simulate(new BattleInput(attacker, defender,
                TerrainType.PLAIN, SEED, BattleType.PVE, BattleModifier.none(), BattleModifier.none(),
                attack.stats(), defense.stats(), fixture.rules().rules(), null,
                fixture.rules().bossMechanic(stage.bossMechanic())));
        assertThat(expected.rounds()).anyMatch(round -> !round.skills().isEmpty());
        var actual = fight(fixture, stage, TROOPS);
        assertThat(actual.rounds().get(0).defDefense()).isEqualTo(expected.rounds().get(0).defDefense());
        assertThat(actual).isEqualTo(expected);
    }

    private static BattleResult fight(Fixture fixture, StageCfg stage, Map<String, Long> troops) {
        return fixture.service().execute(stage, PLAYER, troops, List.of(), SEED, 100L, null).result();
    }

    private static void assertInvalidHeroes(Fixture fixture, List<String> selected, String message) {
        StageCfg stage = fixture.configs().get(StageCfg.class, "stage_01_01");
        assertThatThrownBy(() -> fixture.service().execute(stage, PLAYER, TROOPS, selected, SEED, 100L, null))
                .isInstanceOf(BizException.class)
                .hasMessageContaining(message)
                .extracting(error -> ((BizException) error).errorCode())
                .isEqualTo(ErrorCode.PARAM_INVALID);
    }

    private static long firstAttack(Fixture fixture) {
        StageCfg stage = fixture.configs().get(StageCfg.class, "stage_01_01");
        return fixture.service().execute(stage, PLAYER, TROOPS, SELECTED, SEED, 100L, null)
                .result().rounds().get(0).atkAttack();
    }

    private static long expectedFirstAttack(Fixture fixture, long setAttack) {
        StageCfg stage = fixture.configs().get(StageCfg.class, "stage_01_01");
        var folded = fixture.factory().fold(TROOPS);
        var attacker = fixture.factory().toSide(PLAYER, folded,
                fixture.mapper().snapshots(PLAYER, SELECTED, fixture.roster()),
                setAttack, TechBonus.none(), 0L);
        var defender = fixture.factory().toSide(stage.id(), fixture.factory().fold(enemyArmy(stage)),
                List.of(), 0L, TechBonus.none(), 0L);
        BattleResult expected = BattleSimulator.simulate(new BattleInput(attacker, defender,
                TerrainType.PLAIN, SEED, BattleType.PVE, BattleModifier.none(), BattleModifier.none(),
                folded.stats(), fixture.rules().rules(), null, fixture.rules().bossMechanic(stage.bossMechanic())));
        // The old generic slot is only a first-attack oracle. Defense isolation has separate kernel coverage.
        return expected.rounds().get(0).atkAttack();
    }

    private static Map<String, Long> enemyArmy(StageCfg stage) {
        Map<String, Long> units = new LinkedHashMap<>();
        putEnemy(units, "INFANTRY", stage.enemyTier(), stage.enemyInfantry());
        putEnemy(units, "CAVALRY", stage.enemyTier(), stage.enemyCavalry());
        putEnemy(units, "ARCHER", stage.enemyTier(), stage.enemyArcher());
        putEnemy(units, "SIEGE", stage.enemyTier(), stage.enemySiege());
        return units;
    }

    private static void putEnemy(Map<String, Long> units, String type, long tier, long count) {
        if (count > 0) units.put("unit_" + type.toLowerCase(Locale.ROOT) + "_t" + tier, count);
    }

    private static HeroRoster roster(int pieces) {
        HeroRoster roster = new HeroRoster();
        HeroInstance hero = new HeroInstance(HERO, 40, 0L, 1, 0, 1, 1);
        roster.restoreHero(hero);
        roster.restoreHero(new HeroInstance(RESERVE_HERO, 40, 0L, 1, 0, 1, 1));
        for (int i = 0; i < pieces; i++) hero.equip(EquipSlot.values()[i], EQUIPMENT.get(i));
        return roster;
    }

    private static ConfigRegistry withoutEquipmentSetIds(ConfigRegistry configs) {
        ConfigRegistry view = spy(configs.readOnlySnapshot());
        for (EquipCfg equip : configs.all(EquipCfg.class)) {
            EquipCfg plain = new EquipCfg(equip.id(), equip.name(), equip.slot(), equip.rarity(),
                    equip.might(), equip.command(), equip.wisdom(), equip.requireLevel(), null, equip.forgeMax());
            doReturn(plain).when(view).get(EquipCfg.class, equip.id());
        }
        return view;
    }

    private static Fixture fixture(ConfigRegistry configs, HeroRoster roster) {
        HeroRepository heroes = mock(HeroRepository.class);
        when(heroes.findByPlayerId(PLAYER)).thenReturn(Optional.of(roster));
        ArmyRepository armies = mock(ArmyRepository.class);
        when(armies.findByPlayerId(PLAYER)).thenReturn(Optional.empty());
        CityRepository cities = mock(CityRepository.class);
        when(cities.findByPlayerId(PLAYER)).thenReturn(Optional.empty());
        InventoryRepository inventory = mock(InventoryRepository.class);
        when(inventory.findByPlayerId(PLAYER)).thenReturn(Optional.empty());
        EquipLedgers equips = new EquipLedgers(inventory, configs);
        HeroStatsService stats = new HeroStatsService(configs);
        HeroBattleMapper mapper = new HeroBattleMapper(configs, stats, equips, heroes, mock(SocialStore.class));
        BattleArmyFactory factory = new BattleArmyFactory(configs);
        BattleRulesAssembler rules = new BattleRulesAssembler(configs);
        BattleTechBonuses tech = mock(BattleTechBonuses.class);
        when(tech.forPlayer(PLAYER, null)).thenReturn(TechBonus.none());
        StageAppService service = new StageAppService(configs, factory, rules, mapper, null,
                heroes, armies, cities, null, null, null, null, null, null, null, null,
                null, null, tech, null, null);
        return new Fixture(configs, roster, factory, rules, mapper, equips, stats, service);
    }

    private record Fixture(ConfigRegistry configs, HeroRoster roster, BattleArmyFactory factory,
                           BattleRulesAssembler rules, HeroBattleMapper mapper, EquipLedgers equips,
                           HeroStatsService stats, StageAppService service) {}
}
