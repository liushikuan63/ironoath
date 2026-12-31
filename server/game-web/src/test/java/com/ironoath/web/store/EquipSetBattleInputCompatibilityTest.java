package com.ironoath.web.store;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.battle.*;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.battle.BattleArmyFactory;
import com.ironoath.web.battle.BattleRulesAssembler;
import org.bson.Document;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.data.annotation.Id;
import org.springframework.http.converter.json.Jackson2ObjectMapperBuilder;
import org.springframework.data.mongodb.core.convert.MappingMongoConverter;
import org.springframework.data.mongodb.core.convert.NoOpDbRefResolver;
import org.springframework.data.mongodb.core.mapping.MongoMappingContext;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Frozen-input compatibility, with explicitly isolated synthetic equipment bonuses. */
class EquipSetBattleInputCompatibilityTest {
    // Mirror Spring Boot's production JSON mapper, including existing derived boolean getters.
    private final ObjectMapper json = Jackson2ObjectMapperBuilder.json().build();

    @Test
    void allThreeExistingConstructorShapesDefaultTheAttackSetBonusToZero() {
        ArmySide source = input(0L, 0L).attacker();
        var seven = new ArmySide(source.sideId(), source.heroes(), source.units(), source.techBonus(),
                source.equipBonusFixed(), source.formation(), source.hospitalCapacity());
        var eight = new ArmySide(source.sideId(), source.heroes(), source.units(), source.techBonus(),
                source.equipBonusFixed(), source.formation(), source.hospitalCapacity(), source.orgBonus());
        var nine = new ArmySide(source.sideId(), source.heroes(), source.units(), source.techBonus(),
                source.equipBonusFixed(), source.formation(), source.hospitalCapacity(), source.orgBonus(),
                source.members());
        assertThat(seven).isEqualTo(source);
        assertThat(eight).isEqualTo(source);
        assertThat(nine).isEqualTo(source);
        assertThat(source.equipSetAtkBonusFixed()).isZero();
        assertThat(source.equipBonusFixed()).isEqualTo(500L);
    }

    @Test
    void canonicalNullDefaultsToZeroAndNegativeValuesAreRejected() {
        ArmySide source = input(0L, 0L).attacker();
        assertThat(withSet(source, null)).isEqualTo(source);
        assertThatThrownBy(() -> withSet(source, -1L)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void attackEquipBonusCombinesOnlyTheTwoEquipmentContributionsAndDetectsOverflow() {
        ArmySide source = input(0L, 0L).attacker();
        ArmySide withSet = withSet(source, 600L);
        assertThat(source.attackEquipBonusFixed()).isEqualTo(500L);
        assertThat(withSet.attackEquipBonusFixed()).isEqualTo(1100L);
        assertThat(withSet.equipBonusFixed()).isEqualTo(500L);
        assertThatThrownBy(() -> withSet(source, Long.MAX_VALUE).attackEquipBonusFixed())
                .isInstanceOf(ArithmeticException.class);
    }

    @Test
    void oldJsonWithoutTheNewFieldsDefaultsBothSidesToZeroAndReplaysExactly() throws Exception {
        BattleInput expected = input(0L, 0L);
        ObjectNode old = json.valueToTree(expected);
        ((ObjectNode) old.get("attacker")).remove("equipSetAtkBonusFixed");
        ((ObjectNode) old.get("defender")).remove("equipSetAtkBonusFixed");

        BattleInput restored = json.treeToValue(old, BattleInput.class);
        assertThat(restored).isEqualTo(expected);
        assertThat(restored.attacker().equipSetAtkBonusFixed()).isZero();
        assertThat(restored.defender().equipSetAtkBonusFixed()).isZero();
        assertThat(BattleSimulator.simulate(restored)).isEqualTo(BattleSimulator.simulate(expected));
    }

    @Test
    void explicitJsonNullAlsoDefaultsToZero() throws Exception {
        BattleInput expected = input(0L, 0L);
        ObjectNode old = json.valueToTree(expected);
        ((ObjectNode) old.get("attacker")).putNull("equipSetAtkBonusFixed");
        ((ObjectNode) old.get("defender")).putNull("equipSetAtkBonusFixed");
        assertThat(json.treeToValue(old, BattleInput.class)).isEqualTo(expected);
    }

    @Test
    void nonzeroJsonRoundTripPreservesIndependentSetAndLegacyBonusesAndReplaysExactly() throws Exception {
        BattleInput expected = input(600L, 1500L);
        BattleInput restored = json.readValue(json.writeValueAsBytes(expected), BattleInput.class);
        assertThat(restored).isEqualTo(expected);
        assertThat(restored.attacker().equipSetAtkBonusFixed()).isEqualTo(600L);
        assertThat(restored.defender().equipSetAtkBonusFixed()).isEqualTo(1500L);
        assertThat(restored.attacker().equipBonusFixed()).isEqualTo(500L);
        assertThat(restored.defender().equipBonusFixed()).isEqualTo(300L);
        assertThat(BattleSimulator.simulate(restored)).isEqualTo(BattleSimulator.simulate(expected));
    }

    @Test
    void negativeJsonValueCannotCreateAnInvalidFrozenInput() {
        ObjectNode invalid = json.valueToTree(input(0L, 0L));
        ((ObjectNode) invalid.get("attacker")).put("equipSetAtkBonusFixed", -1L);
        assertThatThrownBy(() -> json.treeToValue(invalid, BattleInput.class))
                .hasRootCauseInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void actualMongoConverterDefaultsMissingAndNullFieldsAndPreservesNonzeroValues() {
        MappingMongoConverter converter = converter();
        BattleInput expected = input(0L, 0L);
        var old = new Document();
        converter.write(expected, old);
        old.get("attacker", Document.class).remove("equipSetAtkBonusFixed");
        old.get("defender", Document.class).remove("equipSetAtkBonusFixed");
        assertThat(converter.read(BattleInput.class, old)).isEqualTo(expected);

        old.get("attacker", Document.class).put("equipSetAtkBonusFixed", null);
        old.get("defender", Document.class).put("equipSetAtkBonusFixed", null);
        assertThat(converter.read(BattleInput.class, old)).isEqualTo(expected);

        BattleInput nonzero = input(600L, 1500L);
        var current = new Document();
        converter.write(nonzero, current);
        assertThat(converter.read(BattleInput.class, current)).isEqualTo(nonzero);
    }

    private static MappingMongoConverter converter() {
        var converter = new MappingMongoConverter(NoOpDbRefResolver.INSTANCE, new MongoMappingContext());
        converter.afterPropertiesSet();
        return converter;
    }

    private static ArmySide withSet(ArmySide side, Long attackSetBonus) {
        return new ArmySide(side.sideId(), side.heroes(), side.units(), side.techBonus(),
                side.equipBonusFixed(), side.formation(), side.hospitalCapacity(), side.orgBonus(),
                side.members(), attackSetBonus);
    }

    private static BattleInput input(long attackSetBonus, long defenseSetBonus) {
        var configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        var factory = new BattleArmyFactory(configs);
        var attack = factory.fold(Map.of("unit_infantry_t4", 200L));
        var defense = factory.fold(Map.of("unit_cavalry_t4", 100L));
        ArmySide attacker = new ArmySide("owned-equip-set-input-atk", List.of(), attack.counts(),
                TechBonus.none(), 500L, FormationType.STANDARD, Long.MAX_VALUE, OrgBonus.none(),
                List.of(), attackSetBonus);
        ArmySide defender = new ArmySide("owned-equip-set-input-def", List.of(), defense.counts(),
                TechBonus.none(), 300L, FormationType.STANDARD, Long.MAX_VALUE, OrgBonus.none(),
                List.of(), defenseSetBonus);
        return new BattleInput(attacker, defender, TerrainType.PLAIN, 261206L, BattleType.PVE,
                BattleModifier.none(), BattleModifier.none(), attack.stats(), defense.stats(),
                new BattleRulesAssembler(configs).rules(), null, BossMechanic.none());
    }

    public record FrozenInput(@Id String id, BattleInput input) { }

    /** Uses the project's random TestMongo database, including its normal teardown. */
    @Nested
    class MongoRecovery {
        private static final String COLLECTION = "owned_equip_set_frozen_input";
        private TestMongo database;

        @BeforeEach
        void open() {
            database = TestMongo.tryOpen();
            assertThat(database).as("real isolated Mongo is required for frozen-input recovery").isNotNull();
        }

        @AfterEach
        void close() {
            if (database != null) database.close();
        }

        @Test
        void nonzeroFrozenInputSurvivesRealMongoSaveReloadAndKernelReplay() {
            BattleInput expected = input(600L, 1500L);
            database.template().save(new FrozenInput("owned-current", expected), COLLECTION);
            FrozenInput restored = database.template().findById("owned-current", FrozenInput.class, COLLECTION);
            assertThat(restored).isEqualTo(new FrozenInput("owned-current", expected));
            assertThat(BattleSimulator.simulate(restored.input())).isEqualTo(BattleSimulator.simulate(expected));
        }

        @Test
        void oldBsonMissingBothFieldsDefaultsToZeroWithoutWritingBack() {
            BattleInput expected = input(0L, 0L);
            database.template().save(new FrozenInput("owned-legacy", expected), COLLECTION);
            var collection = database.template().getCollection(COLLECTION);
            var id = new Document("_id", "owned-legacy");
            collection.updateOne(id, new Document("$unset", new Document("input.attacker.equipSetAtkBonusFixed", 1)
                    .append("input.defender.equipSetAtkBonusFixed", 1)));
            Document before = collection.find(id).first();

            FrozenInput restored = database.template().findById("owned-legacy", FrozenInput.class, COLLECTION);
            assertThat(restored).isEqualTo(new FrozenInput("owned-legacy", expected));
            assertThat(BattleSimulator.simulate(restored.input())).isEqualTo(BattleSimulator.simulate(expected));
            assertThat(collection.find(id).first()).isEqualTo(before);
        }
    }
}
