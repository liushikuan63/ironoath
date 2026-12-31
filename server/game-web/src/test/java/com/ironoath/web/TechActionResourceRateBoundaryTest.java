package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.ironoath.common.BizException;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.city.BuildingInstance;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.player.PlayerTech;
import com.ironoath.core.reward.RewardPorts;
import com.ironoath.web.dto.generated.ItemUseReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.TechResearchReq;
import com.ironoath.web.dto.generated.TechSpeedUpReq;
import com.ironoath.web.nation.NationOutputReadScope;
import com.ironoath.web.nation.NationPolicyBonuses;
import com.ironoath.web.nation.NationTechBonuses;
import com.ironoath.web.service.BagAppService;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.service.ResourceRateService;
import com.ironoath.web.tech.TechAppService;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.test.context.ActiveProfiles;

/** Real entry points must not produce iron merely by completing a research queue at one clock. */
@SpringBootTest
@ActiveProfiles("test")
class TechActionResourceRateBoundaryTest {
    private static final long NOW = 1_801_936_800_000L;
    private static final String IRON_TECH = "tech_agri_iron";
    private static final String RESEARCH_TOKEN = "item_speedup_research_1h";
    @Autowired TechAppService tech;
    @Autowired CityAppService cityService;
    @Autowired PlayerInitService init;
    @Autowired PlayerRepository players;
    @Autowired CityRepository cities;
    @Autowired ResourceRateService rates;
    @Autowired ConfigRegistry configs;
    @Autowired RewardPorts.Bag bag;
    @Autowired BagAppService bagService;
    @SpyBean TimeService time;
    @SpyBean NationPolicyBonuses policy;
    @SpyBean NationTechBonuses national;
    private long now;

    @BeforeEach
    void freezeClock() {
        now = NOW;
        doAnswer(call -> now).when(time).serverNow();
    }

    @Test
    void cityThenTechListThenResearchRetainsTheExactConfiguredDebitForEveryResource() {
        String uid = fixture(NOW - 3_600_000L);
        cityService.list(uid);
        Map<String, PlayerResourceState> before = read(uid).resources();
        tech.list(uid);

        var research = tech.research(uid, new TechResearchReq(request(), "tech_agri_stone"));
        var after = read(uid).resources();

        for (String id : List.of("WOOD", "STONE", "IRON", "GRAIN")) {
            long configuredDebit = research.cost().stream()
                    .filter(amount -> amount.type().name().equals(id))
                    .mapToLong(com.ironoath.web.dto.generated.ResourceAmount::amount).sum();
            assertThat(before.get(id).current() - after.get(id).current())
                    .as("exact configured research debit for %s at the same clock", id)
                    .isEqualTo(configuredDebit);
        }
        assertThat(read(uid).tech().levelOf(IRON_TECH)).isEqualTo(29);
        assertThat(read(uid).tech().researchingId()).isEqualTo("tech_agri_stone");
        cityService.list(uid);
        assertThat(read(uid).resources()).isEqualTo(after);
    }

    @Test
    void researchSpeedUpCompletionConsumesOneItemAndKeepsIronUnchangedThroughTheNextCityRead() {
        verifyItemCompletion(false);
    }

    @Test
    void bagItemCompletionUsesTheSameResourceBoundary() {
        verifyItemCompletion(true);
    }

    @Test
    void incompleteSpeedUpKeepsTheOldRateAndPreservesTheResourceFraction() {
        String uid = fixture(NOW + 7_200_000L);
        assertThat(bag.add(uid, RESEARCH_TOKEN, 2L)).isEqualTo(2L);
        var before = read(uid).resources();

        var result = tech.speedUp(uid, new TechSpeedUpReq(request(), RESEARCH_TOKEN, 1L));

        assertThat(result.finished()).isFalse();
        assertThat(result.remainingSeconds()).isEqualTo(3_600L);
        assertThat(read(uid).tech().levelOf(IRON_TECH)).isEqualTo(28);
        assertThat(read(uid).resource("IRON").perHour()).isEqualTo(1_800L);
        assertThat(read(uid).resources()).isEqualTo(before);
        assertThat(bag.countOf(uid, RESEARCH_TOKEN)).isEqualTo(1L);
        cityService.list(uid);
        assertThat(read(uid).resources()).isEqualTo(before);
    }

    @Test
    void failedSpeedUpPersistsNeitherCompletionNorAResourceRateChange() {
        String uid = fixture(NOW + 1_000L);
        assertThat(bag.add(uid, RESEARCH_TOKEN, 1L)).isEqualTo(1L);
        var before = read(uid).resources();
        PlayerTech beforeTech = read(uid).tech();

        assertThatThrownBy(() -> tech.speedUp(uid, new TechSpeedUpReq(request(), RESEARCH_TOKEN, 2L)))
                .isInstanceOf(BizException.class);

        assertThat(read(uid).tech()).isEqualTo(beforeTech);
        assertThat(read(uid).resources()).isEqualTo(before);
        assertThat(bag.countOf(uid, RESEARCH_TOKEN)).isEqualTo(1L);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void completionReusesThePaidActionSnapshotAndRoundsTheCombinedBonusOnlyOnce(boolean failPolicyReread) {
        String uid = fixture(NOW + 1_000L);
        doReturn(600L).when(policy).outputPercent(eq(uid), any(NationOutputReadScope.class));
        doReturn(0L).when(national).outputPercent(anyString(), eq(uid), any(NationOutputReadScope.class));
        PlayerSave player = read(uid);
        var computed = rates.compute(cities.findByPlayerId(uid).orElseThrow(), player.tech(), uid, NOW);
        assertThat(computed.perHour("IRON")).isEqualTo(1_858L);
        for (var entry : player.resources().entrySet()) {
            String id = entry.getKey();
            player.putResource(id, new PlayerResourceState(entry.getValue().current(),
                    computed.cap(id), rates.protectedAmountOf(id, computed), computed.perHour(id),
                    id.equals("IRON") ? NOW - 1_000L : NOW));
        }
        players.save(player);
        assertThat(bag.add(uid, RESEARCH_TOKEN, 2L)).isEqualTo(2L);
        long beforeIron = player.resource("IRON").current();
        AtomicInteger policyReads = new AtomicInteger();
        Map<String, Integer> nationalReads = new HashMap<>();
        doAnswer(call -> {
            int readCount = policyReads.incrementAndGet();
            if (failPolicyReread && readCount > 1) {
                throw new IllegalStateException("policy read after the paid research action");
            }
            return 600L;
        }).when(policy).outputPercent(eq(uid), any(NationOutputReadScope.class));
        doAnswer(call -> {
            String id = call.getArgument(0);
            int readCount = nationalReads.merge(id, 1, Integer::sum);
            if (!failPolicyReread && readCount > 1) {
                throw new IllegalStateException("nation read after the paid research action");
            }
            return 0L;
        }).when(national).outputPercent(anyString(), eq(uid), any(NationOutputReadScope.class));
        clearInvocations(policy, national);

        var result = tech.speedUp(uid, new TechSpeedUpReq(request(), RESEARCH_TOKEN, 1L));

        assertThat(result.finished()).isTrue();
        assertThat(read(uid).tech().levelOf(IRON_TECH)).isEqualTo(29);
        assertThat(bag.countOf(uid, RESEARCH_TOKEN)).isEqualTo(1L);
        assertThat(read(uid).resource("IRON").current()).isEqualTo(beforeIron);
        // round(978 * .93) - round(978 * .90) is 30, whereas round(978 * .03) is only 29.
        assertThat(read(uid).resource("IRON").perHour()).isEqualTo(1_888L);
        assertThat(policyReads).hasValue(1);
        verify(policy, times(1)).outputPercent(eq(uid), any(NationOutputReadScope.class));
        for (var resource : configs.allResources()) {
            assertThat(nationalReads).containsEntry(resource.id(), 1);
            verify(national, times(1)).outputPercent(eq(resource.id()), eq(uid), any(NationOutputReadScope.class));
        }
        verify(national, times(1)).outputMembershipTimeline(uid, NOW);
    }

    private void verifyItemCompletion(boolean viaBag) {
        String uid = fixture(NOW + 1_000L);
        assertThat(bag.add(uid, RESEARCH_TOKEN, 2L)).isEqualTo(2L);
        long before = read(uid).resource("IRON").current();
        if (viaBag) {
            var result = bagService.useItem(uid, new ItemUseReq(request(), RESEARCH_TOKEN, 1L, null));
            assertThat(result.consumed()).isEqualTo(1L);
        } else {
            var result = tech.speedUp(uid, new TechSpeedUpReq(request(), RESEARCH_TOKEN, 1L));
            assertThat(result.finished()).isTrue();
            assertThat(result.remainingSeconds()).isZero();
        }
        assertThat(bag.countOf(uid, RESEARCH_TOKEN)).isEqualTo(1L);
        assertThat(read(uid).tech().levelOf(IRON_TECH)).isEqualTo(29);
        cityService.list(uid);
        assertThat(read(uid).resource("IRON").current())
                .as("no time elapsed between the paid completion and city read").isEqualTo(before);
        assertThat(read(uid).resource("IRON").perHour()).isEqualTo(1_829L);
        assertThat(read(uid).resource("IRON").lastSettle()).isEqualTo(NOW - 1_950L);
        cityService.list(uid);
        assertThat(read(uid).resource("IRON").current()).isEqualTo(before);
        now += 19L;
        cityService.list(uid);
        assertThat(read(uid).resource("IRON").current()).isEqualTo(before + 1L);
    }

    private String fixture(long finishAt) {
        String uid = init.init(new PlayerInitReq(request(), "tech-rate-device-" + UUID.randomUUID(),
                "科技产率边界", NOW, "")).playerId();
        cityService.list(uid);
        PlayerSave player = read(uid);
        player.setCityLevel(16);
        player.restoreHarvestLearning(Map.of(), Set.of());
        CityState city = new CityState();
        city.restoreBuilding(new BuildingInstance("tech-main", "main_city", 16, 3, 3));
        city.restoreBuilding(new BuildingInstance("tech-iron", "iron_mine", 12, 1, 1));
        city.restoreBuilding(new BuildingInstance("tech-academy", "academy", 30, 2, 2));
        city.restoreBuilding(new BuildingInstance("tech-warehouse", "warehouse", 30, 4, 4));
        player.setTech(new PlayerTech(Map.of(IRON_TECH, 28, "tech_agri_stone", 28),
                IRON_TECH, finishAt, finishAt - 13_056_000L, 13_056L));
        var computed = rates.compute(city, player.tech(), uid, NOW);
        for (var entry : player.resources().entrySet()) {
            String id = entry.getKey();
            long current = switch (id) {
                case "IRON" -> 201_969L;
                case "WOOD", "STONE", "GRAIN" -> 250_000L;
                default -> entry.getValue().current();
            };
            player.putResource(id, new PlayerResourceState(current,
                    computed.cap(id), rates.protectedAmountOf(id, computed), computed.perHour(id),
                    id.equals("IRON") ? NOW - 1_982L : NOW));
        }
        players.save(player);
        cities.save(uid, city, cities.versionOf(uid));
        return uid;
    }

    private PlayerSave read(String uid) {
        return players.findByPlayerId(uid).orElseThrow();
    }

    private String request() {
        return "tech-rate-" + UUID.randomUUID();
    }
}
