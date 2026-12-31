package com.ironoath.web.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.BuildingCfg;
import com.ironoath.core.city.BuildingStatus;
import com.ironoath.core.city.CityState;
import com.ironoath.core.city.ResourceSettlement;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.resource.ResourceIds;
import com.ironoath.web.nation.NationPolicyBonuses;
import com.ironoath.web.nation.NationTechBonuses;
import com.ironoath.web.nation.NationOutputReadScope;
import com.ironoath.web.tech.TechEffects;

/** Only consumed settlement segments should read live organization bonuses. */
class ResourceSettlementRateReadCountTest {
    private static final long START = 1_700_000_000_000L;
    private final ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
    private final NationTechBonuses national = mock(NationTechBonuses.class);
    private final NationPolicyBonuses policy = mock(NationPolicyBonuses.class);
    private final ResourceRateService service = new ResourceRateService(configs, mock(TechEffects.class), national, policy);

    private PlayerSave player(String id) {
        return PlayerSave.createNew(id, "device-"+id, "结算读数", 1, START, 1,
                Map.of(ResourceIds.GRAIN, new PlayerResourceState(0, 1_000_000, 0, 0, START)),
                PlayerPower.zero(), null);
    }

    private CityState finishingCity(long secondFinish) {
        List<BuildingCfg> producers = configs.all(BuildingCfg.class).stream()
                .filter(c -> c.outputResource() != null && c.outputBasePerHour() != null && c.outputBasePerHour() > 0)
                .limit(2).toList();
        assertThat(producers).hasSize(2);
        return CityState.fromSnapshot(new CityState.Snapshot(List.of(
                new CityState.BuildingSnapshot("first", producers.get(0).id(), 1, 0, 0, BuildingStatus.UPGRADING,
                        START+3_600_000, START, 3600, 3600, 0, START, 0, 0),
                new CityState.BuildingSnapshot("second", producers.get(1).id(), 1, 1, 0, BuildingStatus.UPGRADING,
                        secondFinish, START, (secondFinish-START)/1000, (secondFinish-START)/1000, 0, START, 0, 0)), 0));
    }

    private ResourceRateService.Rates expectedRates(CityState city, String playerId, long percent) {
        var referencePolicy = mock(NationPolicyBonuses.class);
        when(referencePolicy.outputPercent(eq(playerId), any(NationOutputReadScope.class))).thenReturn(percent);
        return new ResourceRateService(configs, mock(TechEffects.class), mock(NationTechBonuses.class), referencePolicy)
                .compute(city, player(playerId).tech(), playerId);
    }

    @Test void noMilestoneReadsOneBonusAndUsesThatReadInTheReturnedRates() {
        when(policy.outputPercent(eq("plain"), any(NationOutputReadScope.class))).thenReturn(1000L, 9000L);
        PlayerSave player = player("plain");
        var result = service.settle(player, new CityState(), START+3_600_000);
        verify(policy).outputPercent(eq("plain"), any(NationOutputReadScope.class));
        for (var resource : configs.allResources()) verify(national).outputPercent(eq(resource.id()), eq("plain"), any(NationOutputReadScope.class));
        long grainBase = configs.allResources().stream().filter(r -> ResourceIds.GRAIN.equals(r.id())).findFirst().orElseThrow().basePerHour();
        assertThat(result.rates().perHour(ResourceIds.GRAIN)).isEqualTo(grainBase*11000/10000);
        assertThat(result.states().get(ResourceIds.GRAIN).current()).isEqualTo(result.rates().perHour(ResourceIds.GRAIN));
        assertThat(result.credited().get(ResourceIds.GRAIN)).isEqualTo(result.states().get(ResourceIds.GRAIN).current());
        assertThat(result.harvested()).isEmpty();
    }

    @Test void twoFinishTimesReadExactlyThreeConsumedSegmentsAndHarvestBoth() {
        when(policy.outputPercent(eq("segments"), any(NationOutputReadScope.class))).thenReturn(1000L, 2000L, 3000L, 9000L);
        CityState city = finishingCity(START+7_200_000);
        CityState referenceCity = CityState.fromSnapshot(city.snapshot());
        var before = expectedRates(referenceCity, "segments", 1000);
        var first = ResourceSettlement.settle(0, before.cap(ResourceIds.GRAIN), before.perHour(ResourceIds.GRAIN), START, START+3_600_000);
        referenceCity.collectFinished(START+3_600_000);
        var middle = expectedRates(referenceCity, "segments", 2000);
        var second = ResourceSettlement.settle(first.current(), middle.cap(ResourceIds.GRAIN), middle.perHour(ResourceIds.GRAIN), first.lastSettle(), START+7_200_000);
        referenceCity.collectFinished(START+7_200_000);
        var after = expectedRates(referenceCity, "segments", 3000);
        var tail = ResourceSettlement.settle(second.current(), after.cap(ResourceIds.GRAIN), after.perHour(ResourceIds.GRAIN), second.lastSettle(), START+10_800_000);
        var result = service.settle(player("segments"), city, START+10_800_000);
        verify(policy, times(3)).outputPercent(eq("segments"), any(NationOutputReadScope.class));
        assertThat(result.harvested()).containsExactly("first", "second");
        assertThat(city.building("first").level()).isEqualTo(2);
        assertThat(city.building("second").level()).isEqualTo(2);
        assertThat(result.states().get(ResourceIds.GRAIN).lastSettle()).isEqualTo(START+10_800_000);
        assertThat(result.states().get(ResourceIds.GRAIN).current()).isEqualTo(tail.current());
        assertThat(result.credited().get(ResourceIds.GRAIN)).isEqualTo(tail.current());
        assertThat(result.rates()).isEqualTo(after);
    }

    @Test void equalFinishTimesShareOneSegmentButStillRecomputeAfterHarvest() {
        CityState city = finishingCity(START+3_600_000);
        var result = service.settle(player("same-time"), city, START+7_200_000);
        verify(policy, times(2)).outputPercent(eq("same-time"), any(NationOutputReadScope.class));
        assertThat(result.harvested()).containsExactly("first", "second");
        assertThat(city.building("first").level()).isEqualTo(2);
        assertThat(city.building("second").level()).isEqualTo(2);
    }

    @Test void nextSettlementAndAnotherPlayerReadAuthorityAgainIncludingZero() {
        when(policy.outputPercent(eq("repeat"), any(NationOutputReadScope.class))).thenReturn(0L, 2000L);
        PlayerSave player = player("repeat");
        var first = service.settle(player, new CityState(), START+1000);
        var second = service.settle(player, new CityState(), START+2000);
        service.settle(player("other"), new CityState(), START+1000);
        verify(policy, times(2)).outputPercent(eq("repeat"), any(NationOutputReadScope.class));
        verify(policy).outputPercent(eq("other"), any(NationOutputReadScope.class));
        assertThat(second.rates().perHour(ResourceIds.GRAIN)).isGreaterThan(first.rates().perHour(ResourceIds.GRAIN));
    }

    @Test void failingFirstConsumedRateDoesNotMutatePlayerOrCityAndNextCallRetries() {
        PlayerSave player = player("failure"); CityState city = finishingCity(START+7_200_000);
        var resources = player.resources(); var snapshot = city.snapshot();
        var failure = new IllegalStateException("owned rate read unavailable");
        when(policy.outputPercent(eq("failure"), any(NationOutputReadScope.class))).thenThrow(failure).thenReturn(0L);
        assertThatThrownBy(() -> service.settle(player, city, START+10_800_000)).isSameAs(failure);
        assertThat(player.resources()).isEqualTo(resources); assertThat(city.snapshot()).isEqualTo(snapshot);
        assertThat(service.settle(player, city, START+10_800_000).harvested()).containsExactly("first", "second");
        verify(policy, times(4)).outputPercent(eq("failure"), any(NationOutputReadScope.class));
    }

    @Test void tailAtTheExactLastFinishTimeStillRefreshesRatesAfterHarvest() {
        when(policy.outputPercent(eq("exact-finish"), any(NationOutputReadScope.class))).thenReturn(1000L, 2000L, 9000L);
        CityState city = finishingCity(START+3_600_000);
        var before = expectedRates(CityState.fromSnapshot(city.snapshot()), "exact-finish", 1000);
        var result = service.settle(player("exact-finish"), city, START+3_600_000);
        verify(policy, times(2)).outputPercent(eq("exact-finish"), any(NationOutputReadScope.class));
        assertThat(result.harvested()).containsExactly("first", "second");
        assertThat(result.rates()).isEqualTo(expectedRates(city, "exact-finish", 2000));
        assertThat(result.credited().get(ResourceIds.GRAIN)).isEqualTo(before.perHour(ResourceIds.GRAIN));
        assertThat(result.states().get(ResourceIds.GRAIN).perHour()).isEqualTo(result.rates().perHour(ResourceIds.GRAIN));
    }

    @Test void nullCityAndPlayerKeepTheirExistingArgumentErrorsBeforeAnyRead() {
        PlayerSave player = player("invalid"); var resources = player.resources();
        assertThatThrownBy(() -> service.settle(player, null, START)).isInstanceOf(IllegalArgumentException.class).hasMessage("city 不得为 null");
        assertThatThrownBy(() -> service.settle(null, null, START)).isInstanceOf(IllegalArgumentException.class).hasMessage("player 不得为 null");
        assertThat(player.resources()).isEqualTo(resources);
        verifyNoInteractions(national, policy);
    }

    @Test void finishingQuarryCannotRepriceOldFractionIntoAWholeStoneAtTheSameTime() {
        CityState city = finishingQuarry();
        PlayerSave player = quarryPlayer("quarry-exact", city);
        long oldRate = player.resource(ResourceIds.STONE).perHour();
        long oldCursor = player.resource(ResourceIds.STONE).lastSettle();

        var result = service.settle(player, city, START);

        long newRate = result.rates().perHour(ResourceIds.STONE);
        assertThat(newRate).isGreaterThan(oldRate);
        assertThat(result.harvested()).containsExactly("quarry");
        assertThat(result.states().get(ResourceIds.STONE).current()).isEqualTo(100L);
        assertThat(result.credited()).doesNotContainKey(ResourceIds.STONE);
        long remainingMillis = oldRate * (START - oldCursor) / newRate;
        assertThat(remainingMillis).isPositive();
        assertThat(result.states().get(ResourceIds.STONE).lastSettle()).isEqualTo(START - remainingMillis);
        assertThat(service.settle(player, city, START).states().get(ResourceIds.STONE).current()).isEqualTo(100L);
    }

    @Test void finishingQuarryCarriesOldFractionIntoOnlyTheTimeAfterItsFinish() {
        CityState city = finishingQuarry();
        PlayerSave player = quarryPlayer("quarry-tail", city);
        long oldRate = player.resource(ResourceIds.STONE).perHour();
        long oldCursor = player.resource(ResourceIds.STONE).lastSettle();
        CityState completed = CityState.fromSnapshot(city.snapshot());
        completed.collectFinished(START);
        long newRate = service.compute(completed, player.tech(), player.playerId()).perHour(ResourceIds.STONE);
        long remainingMillis = oldRate * (START - oldCursor) / newRate;
        long elapsed = (3_600_000L - newRate * remainingMillis + newRate - 1L) / newRate;

        var result = service.settle(player, city, START + elapsed);

        assertThat(result.states().get(ResourceIds.STONE).current()).isEqualTo(101L);
        assertThat(result.credited().get(ResourceIds.STONE)).isEqualTo(1L);
        assertThat(result.states().get(ResourceIds.STONE).lastSettle())
                .isEqualTo(START - remainingMillis + (3_600_000L + newRate - 1L) / newRate);
    }

    @Test void cursorConversionCoversFallingZeroUnchangedAndOverflowingRates() {
        var old = new PlayerResourceState(0L, 100L, 0L, 1_000L, START - 1L);
        assertThat(ResourceRateService.rebaseSettlementCursor(old, 1L, START)).isEqualTo(START - 1_000L);
        assertThat(ResourceRateService.rebaseSettlementCursor(old, 1_000L, START)).isEqualTo(START - 1L);
        assertThat(ResourceRateService.rebaseSettlementCursor(old, 0L, START)).isEqualTo(START);
        assertThat(ResourceRateService.rebaseSettlementCursor(old, 2_000L, null)).isEqualTo(START - 1L);
        assertThat(ResourceRateService.rebaseSettlementCursor(old, 2_000L, START - 2L)).isEqualTo(START - 1L);
        var stopped = new PlayerResourceState(0L, 100L, 0L, 0L, START - 1_000L);
        assertThat(ResourceRateService.rebaseSettlementCursor(stopped, 2_000L, START)).isEqualTo(START);
        var large = new PlayerResourceState(0L, 100L, 0L, Long.MAX_VALUE, START - 2L);
        assertThat(ResourceRateService.rebaseSettlementCursor(large, Long.MAX_VALUE - 1L, START))
                .isEqualTo(START - 2L);
    }

    @Test void finishingQuarryCannotReviveOutputFromFullStorage() {
        CityState city = finishingQuarry();
        PlayerSave player = quarryPlayer("quarry-full", city);
        var old = player.resource(ResourceIds.STONE);
        long current = old.cap();
        player.putResource(ResourceIds.STONE, new PlayerResourceState(current, old.cap(),
                old.protectedAmount(), old.perHour(), old.lastSettle()));

        var result = service.settle(player, city, START);

        assertThat(result.states().get(ResourceIds.STONE).current()).isEqualTo(current);
        assertThat(result.states().get(ResourceIds.STONE).lastSettle()).isEqualTo(START);
        assertThat(result.credited()).doesNotContainKey(ResourceIds.STONE);
    }

    private CityState finishingQuarry() {
        return CityState.fromSnapshot(new CityState.Snapshot(List.of(
                new CityState.BuildingSnapshot("quarry", "quarry", 19, 0, 0, BuildingStatus.UPGRADING,
                        START, START - 370_000L, 370L, 370L, 0, START - 370_000L, 0, 0)), 0));
    }

    private PlayerSave quarryPlayer(String id, CityState city) {
        PlayerSave player = PlayerSave.createNew(id, "device-" + id, "边界结算", 1, START, 1,
                Map.of(ResourceIds.STONE, new PlayerResourceState(100L, 1_000_000L, 0L, 0L, START)),
                PlayerPower.zero(), null);
        var rates = service.compute(city, player.tech(), id);
        CityState completed = CityState.fromSnapshot(city.snapshot());
        completed.collectFinished(START);
        long newRate = service.compute(completed, player.tech(), id).perHour(ResourceIds.STONE);
        long residualMillis = 3_600_000L / newRate + 1L;
        player.putResource(ResourceIds.STONE, new PlayerResourceState(100L,
                rates.cap(ResourceIds.STONE), 0L, rates.perHour(ResourceIds.STONE), START - residualMillis));
        return player;
    }
}
