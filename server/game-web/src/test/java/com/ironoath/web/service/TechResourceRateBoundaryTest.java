package com.ironoath.web.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.city.BuildingInstance;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.player.PlayerTech;
import com.ironoath.core.resource.ResourceIds;
import com.ironoath.web.nation.NationPolicyBonuses;
import com.ironoath.web.nation.NationTechBonuses;
import com.ironoath.web.tech.TechEffects;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Natural research changes output at finishAt and preserves the units of an earned fraction. */
class TechResourceRateBoundaryTest {
    private static final long BOUNDARY = 1_801_936_800_000L;
    private static final long HOUR = 3_600_000L;
    private static final String IRON_TECH = "tech_agri_iron";
    private final ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
    private final ResourceRateService rates = new ResourceRateService(configs, new TechEffects(configs),
            mock(NationTechBonuses.class), mock(NationPolicyBonuses.class));

    @Test
    void exactFinishRebasesTheObserved1982MillisWithoutMintingOneIron() {
        CityState city = city();
        PlayerSave player = player("exact-finish", BOUNDARY, BOUNDARY - 1_982L);
        assertRates(city, player);

        var settled = rates.settle(player, city, BOUNDARY);

        assertThat(player.tech().levelOf(IRON_TECH)).isEqualTo(29);
        assertThat(player.tech().isResearching()).isFalse();
        assertThat(settled.states().get(ResourceIds.IRON).current()).isEqualTo(100L);
        assertThat(settled.states().get(ResourceIds.IRON).perHour()).isEqualTo(1_829L);
        assertThat(settled.states().get(ResourceIds.IRON).lastSettle()).isEqualTo(BOUNDARY - 1_950L);
        assertThat(settled.credited()).doesNotContainKey(ResourceIds.IRON);
        assertThat(rates.settle(player, city, BOUNDARY).states().get(ResourceIds.IRON).current())
                .isEqualTo(100L);
    }

    @Test
    void delayedFirstReadPaysTheCompletedTechnologyForItsActualHour() {
        long finish = BOUNDARY - HOUR;
        CityState city = city();
        PlayerSave player = player("delayed-natural", finish, finish - 1_982L);

        var settled = rates.settle(player, city, BOUNDARY);

        // 1982 * 1800 is below one unit. The following hour earns exactly 1829 at the new rate.
        assertThat(settled.states().get(ResourceIds.IRON).current()).isEqualTo(1_929L);
        assertThat(settled.credited().get(ResourceIds.IRON)).isEqualTo(1_829L);
        assertThat(settled.states().get(ResourceIds.IRON).lastSettle()).isEqualTo(BOUNDARY - 1_950L);
        assertThat(player.tech().levelOf(IRON_TECH)).isEqualTo(29);
        assertThat(rates.settle(player, city, BOUNDARY).states().get(ResourceIds.IRON).current())
                .isEqualTo(1_929L);
    }

    @Test
    void beforeFinishKeepsTheOldRateAndResearchQueue() {
        CityState city = city();
        PlayerSave player = player("before-natural", BOUNDARY + 1_000L, BOUNDARY - 1_982L);
        PlayerTech before = player.tech();

        var settled = rates.settle(player, city, BOUNDARY);

        assertThat(player.tech()).isEqualTo(before);
        assertThat(settled.states().get(ResourceIds.IRON))
                .isEqualTo(new PlayerResourceState(100L, configs.getResource(ResourceIds.IRON).initCap(),
                        rates.protectedAmountOf(ResourceIds.IRON, settled.rates()), 1_800L,
                        BOUNDARY - 1_982L));
        assertThat(settled.credited()).isEmpty();
    }

    @Test
    void readOnlyViewProjectsTheSameNaturalSegmentsWithoutMutatingSource() {
        long finish = BOUNDARY - HOUR;
        CityState city = city();
        PlayerSave player = player("natural-view", finish, finish - 1_982L);
        var beforeResources = player.resources();
        PlayerTech beforeTech = player.tech();
        var beforeCity = city.snapshot();

        var view = rates.settledView(player, city, BOUNDARY);

        assertThat(view.get(ResourceIds.IRON).current()).isEqualTo(1_929L);
        assertThat(view.get(ResourceIds.IRON).perHour()).isEqualTo(1_829L);
        assertThat(player.resources()).isEqualTo(beforeResources);
        assertThat(player.tech()).isSameAs(beforeTech);
        assertThat(city.snapshot()).isEqualTo(beforeCity);
        assertThat(rates.settledView(player, city, BOUNDARY)).isEqualTo(view);
        assertThat(rates.settle(player, city, BOUNDARY).states()).isEqualTo(view);
    }

    @Test
    void cursorAlreadyPastFinishPreservesTheOldSaveWithoutBackdatedPaymentOrSameClockIron() {
        CityState city = city();
        PlayerSave player = player("legacy-crossed-finish", BOUNDARY - HOUR, BOUNDARY - 1_982L);

        var settled = rates.settle(player, city, BOUNDARY);

        assertThat(player.tech().levelOf(IRON_TECH)).isEqualTo(29);
        assertThat(settled.states().get(ResourceIds.IRON).current()).isEqualTo(100L);
        assertThat(settled.credited()).doesNotContainKey(ResourceIds.IRON);
        assertThat(settled.states().get(ResourceIds.IRON).perHour()).isEqualTo(1_829L);
        assertThat(settled.states().get(ResourceIds.IRON).lastSettle()).isEqualTo(BOUNDARY - 1_950L);
        assertThat(rates.settle(player, city, BOUNDARY).states().get(ResourceIds.IRON).current())
                .isEqualTo(100L);
        // A real 19ms advance crosses one new-rate unit and demonstrates that the fraction survived.
        assertThat(rates.settle(player, city, BOUNDARY + 19L).states().get(ResourceIds.IRON).current())
                .isEqualTo(101L);
    }

    @Test
    void readOnlyViewAppliesTheSameLegacyCursorCompatibility() {
        CityState city = city();
        PlayerSave player = player("legacy-view", BOUNDARY - HOUR, BOUNDARY - 1_982L);
        var beforeResources = player.resources();
        PlayerTech beforeTech = player.tech();

        var view = rates.settledView(player, city, BOUNDARY);

        assertThat(view.get(ResourceIds.IRON).current()).isEqualTo(100L);
        assertThat(view.get(ResourceIds.IRON).perHour()).isEqualTo(1_829L);
        assertThat(view.get(ResourceIds.IRON).lastSettle()).isEqualTo(BOUNDARY - 1_950L);
        assertThat(player.resources()).isEqualTo(beforeResources);
        assertThat(player.tech()).isSameAs(beforeTech);
        assertThat(rates.settle(player, city, BOUNDARY).states()).isEqualTo(view);
    }

    @Test
    void missingCityKeepsCachedRateAndDoesNotCompleteTheSourceTechnology() {
        PlayerSave player = player("null-city", BOUNDARY - HOUR, BOUNDARY - HOUR);
        var beforeResources = player.resources();
        PlayerTech beforeTech = player.tech();

        var view = rates.settledView(player, null, BOUNDARY);

        assertThat(view.get(ResourceIds.IRON).current()).isEqualTo(1_900L);
        assertThat(view.get(ResourceIds.IRON).perHour()).isEqualTo(1_800L);
        assertThat(player.resources()).isEqualTo(beforeResources);
        assertThat(player.tech()).isSameAs(beforeTech);
    }

    @Test
    void mixedResourceCursorsKeepTheNormalIronWindowAtItsActualFinish() {
        long finish = BOUNDARY - HOUR;
        CityState city = city();
        PlayerSave player = player("mixed-resource-cursors", finish, finish - 1_982L);
        var beforeRates = rates.compute(city, player.tech(), player.playerId(), BOUNDARY);
        long grainRate = beforeRates.perHour(ResourceIds.GRAIN);
        player.putResource(ResourceIds.GRAIN, new PlayerResourceState(42L,
                beforeRates.cap(ResourceIds.GRAIN), 0L, grainRate, BOUNDARY - 1_000L));
        var beforeResources = player.resources();
        PlayerTech beforeTech = player.tech();

        var view = rates.settledView(player, city, BOUNDARY);

        assertThat(view.get(ResourceIds.IRON).current()).isEqualTo(1_929L);
        assertThat(view.get(ResourceIds.IRON).perHour()).isEqualTo(1_829L);
        assertThat(view.get(ResourceIds.GRAIN).current()).isEqualTo(42L + grainRate * 1_000L / HOUR);
        assertThat(view.get(ResourceIds.GRAIN).perHour()).isEqualTo(grainRate);
        assertThat(player.resources()).isEqualTo(beforeResources);
        assertThat(player.tech()).isSameAs(beforeTech);
        var settled = rates.settle(player, city, BOUNDARY);
        assertThat(settled.states()).isEqualTo(view);
        assertThat(settled.credited().get(ResourceIds.IRON)).isEqualTo(1_829L);
        assertThat(rates.settle(player, city, BOUNDARY).states()).isEqualTo(view);
    }

    @Test
    void simultaneousBuildingAndTechnologyFinishApplyAfterTheSameOldRateSegment() {
        long finish = BOUNDARY - HOUR;
        CityState city = city();
        var ironMine = city.building("rate-iron");
        ironMine.restore(11, 1, 1, com.ironoath.core.city.BuildingStatus.UPGRADING,
                finish, finish - 60_000L, 60L, 60L, 0, finish - 60_000L, 0L);
        PlayerSave player = player("same-time-building-tech", finish, finish - 1_982L);
        var oldRates = rates.compute(city, player.tech(), player.playerId(), finish);
        long oldRate = oldRates.perHour(ResourceIds.IRON);
        assertThat(oldRate).isEqualTo(184L);
        player.putResource(ResourceIds.IRON, new PlayerResourceState(100L,
                oldRates.cap(ResourceIds.IRON), 0L, oldRate, finish - 1_982L));
        var sourceCity = city.snapshot();
        var sourceTech = player.tech();

        var view = rates.settledView(player, city, BOUNDARY);

        assertThat(view.get(ResourceIds.IRON).current()).isEqualTo(1_929L);
        assertThat(view.get(ResourceIds.IRON).perHour()).isEqualTo(1_829L);
        assertThat(city.snapshot()).isEqualTo(sourceCity);
        assertThat(player.tech()).isSameAs(sourceTech);
        var settled = rates.settle(player, city, BOUNDARY);
        assertThat(settled.states()).isEqualTo(view);
        assertThat(settled.harvested()).containsExactly("rate-iron");
        assertThat(city.building("rate-iron").level()).isEqualTo(12);
        assertThat(player.tech().levelOf(IRON_TECH)).isEqualTo(29);
    }

    @Test
    void finishingAnotherResourceTechnologyDoesNotCreditTheSameIronMillisTwice() {
        CityState city = city();
        PlayerSave player = player("unchanged-iron-boundary", BOUNDARY, BOUNDARY - 7_361L);
        player.setTech(new PlayerTech(Map.of(), "tech_agri_grain", BOUNDARY,
                BOUNDARY - 60_000L, 60L));
        var computed = rates.compute(city, player.tech(), player.playerId(), BOUNDARY);
        assertThat(computed.perHour(ResourceIds.IRON)).isEqualTo(978L);
        player.putResource(ResourceIds.IRON, new PlayerResourceState(100L,
                computed.cap(ResourceIds.IRON), rates.protectedAmountOf(ResourceIds.IRON, computed),
                978L, BOUNDARY - 7_361L));
        var sourceResources = player.resources();
        var sourceTech = player.tech();
        var sourceCity = city.snapshot();

        var view = rates.settledView(player, city, BOUNDARY);

        assertThat(view.get(ResourceIds.IRON).current()).isEqualTo(101L);
        assertThat(view.get(ResourceIds.IRON).lastSettle()).isEqualTo(BOUNDARY - 3_680L);
        assertThat(player.resources()).isEqualTo(sourceResources);
        assertThat(player.tech()).isSameAs(sourceTech);
        assertThat(city.snapshot()).isEqualTo(sourceCity);
        var settled = rates.settle(player, city, BOUNDARY);
        assertThat(settled.states()).isEqualTo(view);
        assertThat(settled.credited().get(ResourceIds.IRON)).isEqualTo(1L);
        assertThat(player.tech().levelOf("tech_agri_grain")).isEqualTo(1);
        var repeated = rates.settle(player, city, BOUNDARY);
        assertThat(repeated.states()).isEqualTo(view);
        assertThat(repeated.credited()).isEmpty();
    }

    @Test
    void noTechnologyBoundaryUsesTheSameSingleCreditAndRemainsStableAtTheSameClock() {
        CityState city = city();
        PlayerSave player = player("no-tech-boundary", BOUNDARY, BOUNDARY - 7_361L);
        player.setTech(PlayerTech.empty());
        var computed = rates.compute(city, player.tech(), player.playerId(), BOUNDARY);
        player.putResource(ResourceIds.IRON, new PlayerResourceState(100L,
                computed.cap(ResourceIds.IRON), rates.protectedAmountOf(ResourceIds.IRON, computed),
                978L, BOUNDARY - 7_361L));

        var view = rates.settledView(player, city, BOUNDARY);
        var settled = rates.settle(player, city, BOUNDARY);

        assertThat(settled.states()).isEqualTo(view);
        assertThat(settled.states().get(ResourceIds.IRON).current()).isEqualTo(101L);
        assertThat(settled.states().get(ResourceIds.IRON).lastSettle()).isEqualTo(BOUNDARY - 3_680L);
        assertThat(settled.credited().get(ResourceIds.IRON)).isEqualTo(1L);
        assertThat(rates.settle(player, city, BOUNDARY).credited()).isEmpty();
        assertThat(player.resource(ResourceIds.IRON).current()).isEqualTo(101L);
    }

    private CityState city() {
        CityState city = new CityState();
        city.restoreBuilding(new BuildingInstance("rate-main", "main_city", 16, 3, 3));
        city.restoreBuilding(new BuildingInstance("rate-iron", "iron_mine", 12, 1, 1));
        return city;
    }

    private PlayerSave player(String id, long finishAt, long cursor) {
        PlayerSave player = PlayerSave.createNew(id, "device-" + id, "研究产率边界", 1,
                BOUNDARY - 86_400_000L, 1,
                Map.of(ResourceIds.IRON, new PlayerResourceState(100L,
                                configs.getResource(ResourceIds.IRON).initCap(), 0L, 1_800L, cursor),
                        ResourceIds.GRAIN, new PlayerResourceState(0L,
                                configs.getResource(ResourceIds.GRAIN).initCap(), 0L, 100L, BOUNDARY)),
                PlayerPower.zero(), null);
        player.setTech(new PlayerTech(Map.of(IRON_TECH, 28), IRON_TECH, finishAt,
                finishAt - 13_056_000L, 13_056L));
        return player;
    }

    private void assertRates(CityState city, PlayerSave player) {
        assertThat(rates.compute(city, player.tech(), player.playerId(), BOUNDARY)
                .perHour(ResourceIds.IRON)).isEqualTo(1_800L);
        PlayerTech completed = player.tech().settled(BOUNDARY).tech();
        assertThat(rates.compute(city, completed, player.playerId(), BOUNDARY)
                .perHour(ResourceIds.IRON)).isEqualTo(1_829L);
        assertThat(1_982L * 1_800L).isLessThan(HOUR);
        assertThat(1_982L * 1_829L).isGreaterThanOrEqualTo(HOUR);
        assertThat(1_950L * 1_829L).isLessThan(HOUR);
    }
}
