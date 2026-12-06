package com.ironoath.web.battle;

import com.ironoath.battle.ArmySide;
import com.ironoath.battle.AttackMultipliers;
import com.ironoath.battle.BattleInput;
import com.ironoath.battle.BattleModifier;
import com.ironoath.battle.BattleSimulator;
import com.ironoath.battle.BattleType;
import com.ironoath.battle.FormationType;
import com.ironoath.battle.OrgBonus;
import com.ironoath.battle.RoundSnapshot;
import com.ironoath.battle.TechBonus;
import com.ironoath.battle.TerrainType;
import com.ironoath.battle.UnitType;
import com.ironoath.common.num.FixedPoint;
import com.ironoath.config.ConfigRegistry;
import org.junit.jupiter.api.Test;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** Execute after the new API is integrated. This is numerical kernel compatibility coverage. */
class EquipSetBattleKernelZoneTest {
    private final ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
    private final BattleArmyFactory factory = new BattleArmyFactory(configs);
    private final BattleRulesAssembler rules = new BattleRulesAssembler(configs);
    private final BattleArmyFactory.Folded troops = factory.fold(Map.of("unit_infantry_t1", 1000L));

    @Test
    void legacyGenericEquipmentStillIncreasesBothAttackAndDefenseInTheRealKernel() {
        RoundSnapshot base = firstRound(side("a", 0L, 0L), side("d", 0L, 0L));
        RoundSnapshot boosted = firstRound(side("a", 500L, 0L), side("d", 500L, 0L));
        assertThat(boosted.atkAttack()).isGreaterThan(base.atkAttack());
        assertThat(boosted.defAttack()).isGreaterThan(base.defAttack());
        assertThat(boosted.defDefense()).as("the existing equipment field retains its defense meaning")
                .isGreaterThan(base.defDefense());
        assertThat(boosted.atkAttack()).isEqualTo(expectedAttack(500L));
        assertThat(boosted.defAttack()).isEqualTo(expectedAttack(500L));
    }

    @Test
    void attackSetUsesTheEquipmentZoneAndLeavesTheDefendersDefenseUnchanged() {
        RoundSnapshot generic = firstRound(side("a", 500L, 0L), side("d", 300L, 0L));
        RoundSnapshot sets = firstRound(side("a", 500L, 600L), side("d", 300L, 1500L));
        assertThat(sets.atkAttack()).isEqualTo(expectedAttack(1100L));
        assertThat(sets.defAttack()).isEqualTo(expectedAttack(1800L));
        assertThat(sets.atkAttack()).isGreaterThan(generic.atkAttack());
        assertThat(sets.defAttack()).isGreaterThan(generic.defAttack());
        assertThat(sets.defDefense()).isEqualTo(generic.defDefense());
    }

    @Test
    void attackersSetIncreasesItsAttackWithoutChangingItsFirstRoundLosses() {
        OrgBonus attackerOrg = new OrgBonus(Map.of(UnitType.INFANTRY, 700L), 400L, 900L);
        OrgBonus defenderOrg = new OrgBonus(Map.of(UnitType.INFANTRY, 800L), 500L, 1000L);
        ArmySide originalAttacker = factory.toSide("a", troops, List.of(), 500L,
                TechBonus.none(), 0L, attackerOrg);
        ArmySide equippedAttacker = factory.toSide("a", troops, List.of(), 500L, 600L,
                TechBonus.none(), 0L, attackerOrg);
        ArmySide originalDefender = factory.toSide("d", troops, List.of(), 300L,
                TechBonus.none(), 0L, defenderOrg);
        ArmySide equippedDefender = factory.toSide("d", troops, List.of(), 300L, 0L,
                TechBonus.none(), 0L, defenderOrg);
        assertThat(equippedAttacker.orgBonus()).isEqualTo(attackerOrg);
        assertThat(equippedDefender).isEqualTo(originalDefender);
        RoundSnapshot original = firstRound(originalAttacker, originalDefender);
        RoundSnapshot equipped = firstRound(equippedAttacker, equippedDefender);
        RoundSnapshot withoutOrg = firstRound(side("a", 500L, 0L), side("d", 300L, 0L));
        assertThat(original.atkAttack()).isGreaterThan(withoutOrg.atkAttack());
        assertThat(original.defDefense()).isGreaterThan(withoutOrg.defDefense());
        assertThat(equipped.defAttack()).isEqualTo(original.defAttack());
        assertThat(equipped.defDefense()).isEqualTo(original.defDefense());
        assertThat(equipped.atkAttack()).isGreaterThan(original.atkAttack());
        assertThat(equipped.atkLoss()).as("the attacker's set cannot improve its defense")
                .isEqualTo(original.atkLoss());
    }

    private ArmySide side(String id, long genericEquip, long setAttack) {
        return new ArmySide(id, List.of(), troops.counts(), TechBonus.none(), genericEquip,
                FormationType.STANDARD, 0L, OrgBonus.none(), List.of(), setAttack);
    }

    private RoundSnapshot firstRound(ArmySide attacker, ArmySide defender) {
        BattleInput input = new BattleInput(attacker, defender, TerrainType.PLAIN, 2026120602L,
                BattleType.PVP_SOLO, BattleModifier.none(), BattleModifier.none(),
                troops.stats(), rules.rules(), null);
        return BattleSimulator.simulate(input).rounds().get(0);
    }

    private long expectedAttack(long equipmentBonus) {
        long multipliers = new AttackMultipliers(0L, 0L, equipmentBonus,
                FixedPoint.ONE, rules.rules().terrainAttack(TerrainType.PLAIN), 0L).compose();
        long attackPerUnit = FixedPoint.mul(troops.stats().get(UnitType.INFANTRY).attackFixed(), multipliers);
        return FixedPoint.mul(FixedPoint.of(1000L), attackPerUnit);
    }
}
