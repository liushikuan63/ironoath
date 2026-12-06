package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doAnswer;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import com.ironoath.common.time.TimeService;
import com.ironoath.core.city.BuildingInstance;
import com.ironoath.core.city.BuildingStatus;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.web.dto.generated.CityCancelReq;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.service.ResourceRateService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.test.context.ActiveProfiles;

/** Explicit city actions must carry already earned fractions across their known rate boundaries. */
@SpringBootTest
@ActiveProfiles("test")
class CityActionRateBoundaryTest {
    private static final long BOUNDARY = 1_795_449_615_000L;

    @Autowired CityAppService service;
    @Autowired PlayerInitService init;
    @Autowired PlayerRepository players;
    @Autowired CityRepository cities;
    @Autowired ResourceRateService rates;
    @SpyBean TimeService time;
    private long now;

    @BeforeEach
    void freezeClock() {
        now = BOUNDARY;
        doAnswer(call -> now).when(time).serverNow();
    }

    @Test
    void startingExistingResourceUpgradeKeepsTheEarnedFractionAfterItsRateDrops() {
        String uid = fixture(1, false, false, 900L);
        assertThat(read(uid).resource("WOOD").perHour()).isEqualTo(320L);

        var started = service.upgrade(uid, new CityUpgradeReq(request(), "lumber_camp", null, null));
        assertThat(started.finishAt()).as("the behavioral read must precede natural completion")
                .isGreaterThan(BOUNDARY + 17_000L);
        long afterCost = read(uid).resource("WOOD").current();
        assertThat(cities.findByPlayerId(uid).orElseThrow().building("action-wood").status())
                .isEqualTo(BuildingStatus.UPGRADING);

        now += 17_000L;
        service.list(uid);
        // 320 * 900 / 200 = 1440ms already earned at the new rate.
        // (1440 + 17000) * 200 reaches one unit. Reusing 900ms reaches zero.
        assertThat(read(uid).resource("WOOD").current()).isEqualTo(afterCost + 1L);
        service.list(uid);
        assertThat(read(uid).resource("WOOD").current()).isEqualTo(afterCost + 1L);
    }

    @Test
    void cancellingExistingResourceUpgradeCannotMintOutputAtTheSameClock() {
        verifyCancelBoundary(false);
    }

    @Test
    void cancellingPausedResourceUpgradeUsesTheSameRestoreBoundary() {
        verifyCancelBoundary(true);
    }

    @Test
    void cancellingFirstPlacementRetainsTheUnchangedBaseRateFraction() {
        String uid = fixture(0, true, false, 17_000L);
        service.cancel(uid, new CityCancelReq(request(), "action-wood"));
        long afterRefund = read(uid).resource("WOOD").current();
        assertThat(cities.findByPlayerId(uid).orElseThrow().findByConfigId("lumber_camp")).isNull();

        service.list(uid);
        assertThat(read(uid).resource("WOOD").current()).isEqualTo(afterRefund);
        now += 1_000L;
        service.list(uid);
        assertThat(read(uid).resource("WOOD").current()).isEqualTo(afterRefund + 1L);
    }

    private void verifyCancelBoundary(boolean paused) {
        String uid = fixture(1, true, paused, 17_000L);
        assertThat(read(uid).resource("WOOD").perHour()).isEqualTo(200L);
        service.cancel(uid, new CityCancelReq(request(), "action-wood"));
        long afterRefund = read(uid).resource("WOOD").current();
        assertThat(cities.findByPlayerId(uid).orElseThrow().building("action-wood").status())
                .isEqualTo(BuildingStatus.IDLE);

        service.list(uid);
        assertThat(read(uid).resource("WOOD").perHour()).isEqualTo(320L);
        assertThat(read(uid).resource("WOOD").current()).as("no time elapsed after cancellation")
                .isEqualTo(afterRefund);
        // Old 200 * 17000 = 3400000. At rate 320 this is 10625ms.
        // Another 625ms reaches one unit, proving the old fraction was retained.
        now += 625L;
        service.list(uid);
        assertThat(read(uid).resource("WOOD").current()).isEqualTo(afterRefund + 1L);
        service.list(uid);
        assertThat(read(uid).resource("WOOD").current()).isEqualTo(afterRefund + 1L);
    }

    private String fixture(int lumberLevel, boolean upgrading, boolean paused, long residualMillis) {
        String suffix = UUID.randomUUID().toString();
        String uid = init.init(new PlayerInitReq(request(), "action-boundary-" + suffix,
                "城建边界", now, "")).playerId();
        service.list(uid);
        var player = read(uid);
        player.setCityLevel(4);
        player.restoreHarvestLearning(Map.of(), Set.of());

        var city = new CityState();
        city.restoreBuilding(new BuildingInstance("action-main", "main_city", 4, 3, 3));
        city.restoreBuilding(new BuildingInstance("action-wood", "lumber_camp", lumberLevel, 1, 1));
        if (upgrading) {
            city.startUpgrade("action-wood", 3600L, 2, BOUNDARY - 20_000L);
            if (paused) city.pause("action-wood", BOUNDARY - 19_000L);
        }
        var computed = rates.compute(city, player.tech(), uid, now);
        for (String id : List.of("WOOD", "STONE", "IRON", "GRAIN")) {
            player.putResource(id, new PlayerResourceState(1000L, computed.cap(id),
                    rates.protectedAmountOf(id, computed), computed.perHour(id), BOUNDARY - residualMillis));
        }
        players.save(player);
        cities.save(uid, city, cities.versionOf(uid));
        assertThat(read(uid)).isNotSameAs(player);
        return uid;
    }

    private com.ironoath.core.player.PlayerSave read(String uid) {
        return players.findByPlayerId(uid).orElseThrow();
    }

    private String request() {
        return "action-boundary-" + UUID.randomUUID();
    }
}
