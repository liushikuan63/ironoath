package com.ironoath.web.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.city.CityState;
import com.ironoath.core.nation.Nation;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.resource.ResourceIds;
import com.ironoath.core.social.Alliance;
import com.ironoath.core.world.WorldGenerator;
import com.ironoath.web.nation.NationLeaders;
import com.ironoath.web.nation.NationPolicyBonuses;
import com.ironoath.web.nation.NationRulesAssembler;
import com.ironoath.web.nation.NationStore;
import com.ironoath.web.nation.NationTechBonuses;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.store.memory.InMemoryTargetOccupationStore;
import com.ironoath.web.tech.TechEffects;
import com.ironoath.web.world.TargetOccupationStore;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

class StrategicFortressOutputRemainderTest {
    private static final long START = 1_700_000_000_000L;
    private static final long BEFORE_MS = 1_000L;
    private static final long BOUNDARY = START + BEFORE_MS;
    private static final long MILLIS_PER_HOUR = 3_600_000L;
    private static final String PLAYER = "member-remainder";

    @Test void eighthFortressCaptureDoesNotRepriceTheEarlierSubUnitRemainder() {
        var configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        long base = configs.getResource(ResourceIds.GRAIN).basePerHour();
        long beforeRate = base + base * 14 / 100;
        long afterRate = base + base * 16 / 100;
        long afterMs = (MILLIS_PER_HOUR + afterRate - 1) / afterRate - BEFORE_MS;
        long now = BOUNDARY + afterMs;

        assertSettlementAndViewKeepRemainder(captureBoundary(configs, true, now),
                beforeRate, afterRate, afterMs, 0L);
    }

    @Test void losingTheEighthFortressDoesNotDiscardTheEarlierSubUnitRemainder() {
        var configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        long base = configs.getResource(ResourceIds.GRAIN).basePerHour();
        long beforeRate = base + base * 16 / 100;
        long afterRate = base + base * 14 / 100;
        long afterMs = (MILLIS_PER_HOUR - beforeRate * BEFORE_MS + afterRate - 1) / afterRate + 1;
        long now = BOUNDARY + afterMs;

        assertSettlementAndViewKeepRemainder(captureBoundary(configs, false, now),
                beforeRate, afterRate, afterMs, 1L);
    }

    @Test void joiningTheFortressNationDoesNotRepriceTheEarlierSubUnitRemainder() {
        var configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        long base = configs.getResource(ResourceIds.GRAIN).basePerHour();
        long beforeRate = base;
        long afterRate = base + base * 16 / 100;
        long afterMs = (MILLIS_PER_HOUR + afterRate - 1) / afterRate - BEFORE_MS;
        long now = BOUNDARY + afterMs;

        assertSettlementAndViewKeepRemainder(membershipBoundary(configs, true, now),
                beforeRate, afterRate, afterMs, 0L);
    }

    @Test void leavingTheFortressNationDoesNotDiscardTheEarlierSubUnitRemainder() {
        var configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
        long base = configs.getResource(ResourceIds.GRAIN).basePerHour();
        long beforeRate = base + base * 16 / 100;
        long afterRate = base;
        long afterMs = (MILLIS_PER_HOUR - beforeRate * BEFORE_MS + afterRate - 1) / afterRate + 1;
        long now = BOUNDARY + afterMs;

        assertSettlementAndViewKeepRemainder(membershipBoundary(configs, false, now),
                beforeRate, afterRate, afterMs, 1L);
    }

    private void assertSettlementAndViewKeepRemainder(ResourceRateService rates,
            long beforeRate, long afterRate, long afterMs, long expectedCurrent) {
        assertThat(afterMs).isPositive();
        long beforeNumerator = beforeRate * BEFORE_MS;
        long afterNumerator = afterRate * afterMs;
        assertThat(beforeNumerator).as("the first segment must retain less than one whole resource")
                .isPositive().isLessThan(MILLIS_PER_HOUR);
        // Independent oracle in resource-milliseconds. It deliberately uses no production conversion helper.
        long expected = (beforeNumerator + afterNumerator) / MILLIS_PER_HOUR;
        assertThat(expected).isEqualTo(expectedCurrent);
        assertThat(afterRate * (BEFORE_MS + afterMs) / MILLIS_PER_HOUR)
                .as("repricing the entire interval at the later rate must expose this regression")
                .isNotEqualTo(expected);
        var initial = Map.of(ResourceIds.GRAIN,
                new PlayerResourceState(0, 1_000_000, 0, beforeRate, START));
        var viewPlayer = PlayerSave.createNew(PLAYER, "device-remainder-view", "视图成员", 1,
                START, 1, initial, PlayerPower.zero(), null);
        var sourceBeforeView = viewPlayer.resources();
        long now = BOUNDARY + afterMs;

        var view = rates.settledView(viewPlayer, new CityState(), now);

        assertThat(viewPlayer.resources()).as("the read-only view must preserve every source resource field")
                .isEqualTo(sourceBeforeView);
        assertThat(view.get(ResourceIds.GRAIN).current()).isEqualTo(expected);
        assertThat(view.get(ResourceIds.GRAIN).perHour()).isEqualTo(afterRate);
        var settledPlayer = PlayerSave.createNew(PLAYER, "device-remainder-settle", "结算成员", 1,
                START, 1, initial, PlayerPower.zero(), null);

        var settled = rates.settle(settledPlayer, new CityState(), now);

        assertThat(settled.credited().getOrDefault(ResourceIds.GRAIN, 0L)).isEqualTo(expected);
        assertThat(settled.rates().perHour(ResourceIds.GRAIN)).isEqualTo(afterRate);
        assertThat(settled.states()).isEqualTo(view);
        assertThat(viewPlayer.resources()).isEqualTo(sourceBeforeView);
    }

    private ResourceRateService captureBoundary(ConfigRegistry configs, boolean capturesEighth, long now) {
        var social = mock(SocialStore.class);
        var nations = mock(NationStore.class);
        var alliance = mock(Alliance.class);
        when(alliance.id()).thenReturn("alliance-a");
        when(social.allianceOf(PLAYER)).thenReturn(Optional.of(alliance));
        when(social.allianceMembershipEpochs(PLAYER, "alliance-a", now)).thenReturn(List.of(
                new SocialStore.AllianceMembershipEpoch("alliance-a", START, Long.MAX_VALUE)));
        var nation = Nation.found("nation-a", "产出国", "king-a", "alliance-a", 10, 20, START,
                new NationRulesAssembler(configs).rules());
        when(nations.findByAlliance("alliance-a")).thenReturn(Optional.of(nation));
        when(nations.allianceNationEpochs("alliance-a")).thenReturn(List.of(
                new NationStore.AllianceNationEpoch("nation-a", START, Long.MAX_VALUE)));
        var occupations = new InMemoryTargetOccupationStore();
        var forts = WorldTargets.from(configs).targets().stream()
                .filter(target -> target.definition().kind() == com.ironoath.config.cfg.WorldTargetCfg.Kind.FORTRESS)
                .toList();
        assertThat(forts).hasSize(8);
        for (int i = 0; i < forts.size(); i++) {
            var target = forts.get(i);
            String owner = i == 0 && !capturesEighth ? "nation-b" : "nation-a";
            long capturedAt = i == 0 ? BOUNDARY : START;
            List<TargetOccupationStore.OwnershipPeriod> history = i == 0 && !capturesEighth
                    ? List.of(new TargetOccupationStore.OwnershipPeriod("nation-a", START, BOUNDARY,
                            "previous-" + target.definition().id()))
                    : List.of();
            assertThat(occupations.compareAndSet(new TargetOccupationStore.Snapshot(
                    target.definition().id(), WorldGenerator.EntityType.FORTRESS,
                    target.coord().x(), target.coord().y(), owner, "归属国", capturedAt,
                    "capture-" + target.definition().id(), 1, TargetOccupationStore.Garrison.empty(), history),
                    0)).isTrue();
        }
        return rates(configs, social, nations, occupations);
    }

    private ResourceRateService membershipBoundary(ConfigRegistry configs, boolean joinsFortressNation, long now) {
        var social = mock(SocialStore.class);
        var nations = mock(NationStore.class);
        var alliance = mock(Alliance.class);
        String beforeAlliance = joinsFortressNation ? "alliance-b" : "alliance-a";
        String afterAlliance = joinsFortressNation ? "alliance-a" : "alliance-b";
        when(alliance.id()).thenReturn(afterAlliance);
        when(social.allianceOf(PLAYER)).thenReturn(Optional.of(alliance));
        when(social.allianceMembershipEpochs(PLAYER, afterAlliance, now)).thenReturn(List.of(
                new SocialStore.AllianceMembershipEpoch(beforeAlliance, START, BOUNDARY),
                new SocialStore.AllianceMembershipEpoch(afterAlliance, BOUNDARY, Long.MAX_VALUE)));
        var nation = Nation.found("nation-a", "产出国", "king-a", "alliance-a", 10, 20, START,
                new NationRulesAssembler(configs).rules());
        when(nations.findByAlliance("alliance-a")).thenReturn(Optional.of(nation));
        when(nations.findByAlliance("alliance-b")).thenReturn(Optional.empty());
        when(nations.allianceNationEpochs("alliance-a")).thenReturn(List.of(
                new NationStore.AllianceNationEpoch("nation-a", START, Long.MAX_VALUE)));
        when(nations.allianceNationEpochs("alliance-b")).thenReturn(List.of());
        var occupations = new InMemoryTargetOccupationStore();
        var forts = WorldTargets.from(configs).targets().stream()
                .filter(target -> target.definition().kind() == com.ironoath.config.cfg.WorldTargetCfg.Kind.FORTRESS)
                .toList();
        assertThat(forts).hasSize(8);
        for (var target : forts) {
            assertThat(occupations.compareAndSet(new TargetOccupationStore.Snapshot(
                    target.definition().id(), WorldGenerator.EntityType.FORTRESS,
                    target.coord().x(), target.coord().y(), "nation-a", "产出国", START,
                    "capture-" + target.definition().id(), 1, TargetOccupationStore.Garrison.empty()), 0)).isTrue();
        }
        return rates(configs, social, nations, occupations);
    }

    private ResourceRateService rates(ConfigRegistry configs, SocialStore social, NationStore nations,
            InMemoryTargetOccupationStore occupations) {
        var leaders = mock(NationLeaders.class);
        when(leaders.bind(any())).thenAnswer(call -> call.getArgument(0));
        var national = new NationTechBonuses(configs, social, nations, leaders);
        var policy = new NationPolicyBonuses(configs, social, nations, leaders,
                mock(com.ironoath.web.battle.BattleArmyFactory.class));
        return new ResourceRateService(configs, new TechEffects(configs), national, policy, occupations);
    }
}
