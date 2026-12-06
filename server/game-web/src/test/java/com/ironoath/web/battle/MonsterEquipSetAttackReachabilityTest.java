package com.ironoath.web.battle;

import com.ironoath.battle.HeroSnapshot;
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
import com.ironoath.core.hero.Lineup;
import com.ironoath.core.march.March;
import com.ironoath.core.reward.RewardPorts;
import com.ironoath.core.reward.RewardService;
import com.ironoath.core.season.SeasonTimeline;
import com.ironoath.core.world.Coord;
import com.ironoath.core.world.WorldRepository;
import com.ironoath.web.hero.EquipLedgers;
import com.ironoath.web.limit.InMemoryDailyCounter;
import com.ironoath.web.season.SeasonRulesAssembler;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.HeroStatsService;
import com.ironoath.web.service.StaminaService;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.ApplicationEventPublisher;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** Ordinary resolve entry point, real hero/equipment mapping and real battle kernel. */
class MonsterEquipSetAttackReachabilityTest {
    private static final String PLAYER = "owned-monster-equip-set-player";
    private static final String HERO = "hero_ssr_02";
    private static final String MONSTER = "mapmonster_lv01";
    private static final long NOW = 1_800_000_000_000L;
    private static final long SEED = 261_206L;
    private static final List<String> EQUIPMENT = List.of(
            "eq_pojun_blade", "eq_pojun_plate", "eq_pojun_warhorse", "eq_pojun_tiger_tally");

    @ParameterizedTest
    @ValueSource(ints = {2, 4})
    void ordinaryMonsterResolveUsesAttackSetDespiteIdenticalFlatEquipmentAttributes(int pieces) {
        ConfigRegistry original = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        ConfigRegistry withoutSets = withoutSetMembership(original);
        Fixture equipped = fixture(original, pieces);
        Fixture control = fixture(withoutSets, pieces);
        EquipSetCfg set = original.get(EquipSetCfg.class, "set_pojun");
        long declaredAttackBonus = pieces == 4 ? set.pieces4Ratio() : set.pieces2Ratio();

        assertThat(equipped.flatAttributes()).as("control preserves every equipment flat attribute")
                .isEqualTo(control.flatAttributes());
        assertThat(equipped.heroes()).as("hero attributes, skills, owner and slots are identical")
                .isEqualTo(control.heroes());
        assertThat(declaredAttackBonus).isPositive();
        assertThat(equipped.attackSetBonus()).isEqualTo(declaredAttackBonus);
        assertThat(control.attackSetBonus()).isZero();
        assertThat(equipped.march().isRallyMarch()).isFalse();
        assertThat(control.march().isRallyMarch()).isFalse();

        var equippedOutcome = equipped.service().resolve(equipped.march(), NOW, Map.of(PLAYER, 1L));
        var controlOutcome = control.service().resolve(control.march(), NOW, Map.of(PLAYER, 1L));
        assertThat(equippedOutcome.result().seed()).isEqualTo(SEED);
        assertThat(controlOutcome.result().seed()).isEqualTo(SEED);
        assertThat(equippedOutcome.result().rounds()).isNotEmpty();
        assertThat(controlOutcome.result().rounds()).isNotEmpty();
        verifyNoInteractions(equipped.socials(), control.socials());

        RoundSnapshot withSet = equippedOutcome.result().rounds().get(0);
        RoundSnapshot withoutSet = controlOutcome.result().rounds().get(0);
        assertThat(withoutSet.atkAttack()).as("ordinary production resolve reached a real kernel round")
                .isPositive();
        assertThat(withSet.defAttack()).isEqualTo(withoutSet.defAttack());
        assertThat(withSet.defDefense()).isEqualTo(withoutSet.defDefense());
        assertThat(withSet.atkAttack())
                .as("ordinary monster attack must include the configured %s-piece attack set bonus", pieces)
                .isGreaterThan(withoutSet.atkAttack());
    }

    /** The control changes only EquipCfg.setId, retaining each other record component. */
    private static ConfigRegistry withoutSetMembership(ConfigRegistry original) {
        ConfigRegistry control = spy(original.readOnlySnapshot());
        doAnswer(invocation -> {
            EquipCfg row = original.get(EquipCfg.class, invocation.getArgument(1, String.class));
            return new EquipCfg(row.id(), row.name(), row.slot(), row.rarity(), row.might(),
                    row.command(), row.wisdom(), row.requireLevel(), null, row.forgeMax());
        }).when(control).get(eq(EquipCfg.class), anyString());
        return control;
    }

    private static Fixture fixture(ConfigRegistry configs, int pieces) {
        var hero = new HeroInstance(HERO, 20, 0L, 1, 0, 1, 1);
        var roster = new HeroRoster();
        Inventory bag = Inventory.empty(10);
        for (String equipId : EQUIPMENT.subList(0, pieces)) {
            EquipCfg row = configs.get(EquipCfg.class, equipId);
            String uid = bag.mintEquips(equipId, 1).get(0);
            bag.markWorn(uid, true);
            hero.equip(EquipSlot.valueOf(row.slot().name()), uid);
        }
        roster.restoreHero(hero);
        var inventories = mock(InventoryRepository.class);
        when(inventories.findByPlayerId(PLAYER)).thenReturn(Optional.of(bag));
        var heroes = mock(HeroRepository.class);
        when(heroes.findByPlayerId(PLAYER)).thenReturn(Optional.of(roster));
        var socials = mock(SocialStore.class);
        var equipment = new EquipLedgers(inventories, configs);
        var stats = new HeroStatsService(configs);
        var mapper = new HeroBattleMapper(configs, stats, equipment, heroes, socials);

        var armies = new InMemoryArmyStore();
        assertThat(armies.insertIfAbsent(PLAYER, new ArmyState())).isTrue();
        var cities = mock(CityRepository.class);
        when(cities.findByPlayerId(PLAYER)).thenReturn(Optional.empty());
        var wallet = mock(RewardPorts.Wallet.class);
        long staminaCost = configs.get(com.ironoath.config.cfg.MapmonsterCfg.class, MONSTER).staminaCost();
        when(wallet.available(PLAYER, StaminaService.RESOURCE_ID, NOW)).thenReturn(Long.MAX_VALUE);
        when(wallet.deduct(PLAYER, StaminaService.RESOURCE_ID, staminaCost, NOW)).thenReturn(staminaCost);
        var tech = mock(BattleTechBonuses.class);
        when(tech.forPlayer(PLAYER)).thenReturn(TechBonus.none());
        var seasons = mock(SeasonRulesAssembler.class);
        when(seasons.timelineRules()).thenReturn(new SeasonTimeline.Rules(List.of(
                new SeasonTimeline.Stage(1, SeasonTimeline.Phase.PREPARE, 0L, 1L)), "owned-equip-set-season"));

        var service = new MonsterBattleService(configs, new BattleArmyFactory(configs),
                new BattleRulesAssembler(configs), mapper, armies, cities, mock(ArmyAppService.class),
                mock(RewardService.class), wallet, new InMemoryDailyCounter(), mock(WorldRepository.class),
                mock(BattleReportService.class), () -> SEED, tech, seasons, mock(ApplicationEventPublisher.class));
        var march = new March("owned-monster-equip-set-march", PLAYER, Coord.of(256, 256), Coord.of(257, 256),
                NOW - 1000L, NOW, Map.of("unit_infantry_t1", 1000L), List.of(HERO), 10000L, 1,
                March.TargetType.MONSTER, MONSTER, March.Action.ATTACK);
        march.arrive(NOW);
        return new Fixture(service, march, stats.equipFlat(equipment.of(PLAYER), hero),
                mapper.snapshots(PLAYER, List.of(HERO), roster),
                stats.equipSetBonuses(equipment.of(PLAYER), new Lineup(0, HERO, List.of()), roster)[0], socials);
    }

    private record Fixture(MonsterBattleService service, March march, HeroAttrs flatAttributes,
                           List<HeroSnapshot> heroes, long attackSetBonus, SocialStore socials) { }
}
