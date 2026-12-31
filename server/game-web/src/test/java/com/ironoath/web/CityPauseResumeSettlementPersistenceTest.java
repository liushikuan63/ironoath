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
import com.ironoath.core.player.PlayerGiftPopup;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.web.dto.generated.CityPauseReq;
import com.ironoath.web.dto.generated.CityResumeReq;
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

/** Direct repository reads catch load mutations that a later city/list would otherwise persist. */
@SpringBootTest
@ActiveProfiles("test")
class CityPauseResumeSettlementPersistenceTest {
    private static final long INITIAL = 1_795_449_600_000L;

    @Autowired CityAppService service;
    @Autowired PlayerInitService init;
    @Autowired PlayerRepository players;
    @Autowired CityRepository cities;
    @Autowired ResourceRateService rates;
    @SpyBean TimeService time;
    private long now;

    @BeforeEach
    void freezeClock() {
        now = INITIAL;
        doAnswer(call -> now).when(time).serverNow();
    }

    @Test
    void pausePersistsSettlementAndOtherBuildingCompletionToDetachedPlayerSave() {
        verifyPersistence(false);
    }

    @Test
    void resumePersistsSettlementAndOtherBuildingCompletionToDetachedPlayerSave() {
        verifyPersistence(true);
    }

    private void verifyPersistence(boolean initiallyPaused) {
        String uid = fixture(initiallyPaused);
        PlayerSave before = read(uid);
        now = INITIAL + 18_000L;

        if (initiallyPaused) {
            assertThat(service.resume(uid, new CityResumeReq(request(), "persist-wood")).status())
                    .isEqualTo("UPGRADING");
        } else {
            assertThat(service.pause(uid, new CityPauseReq(request(), "persist-wood")).status())
                    .isEqualTo("PAUSED");
        }

        var city = cities.findByPlayerId(uid).orElseThrow();
        assertThat(city.building("persist-wood").status())
                .isEqualTo(initiallyPaused ? BuildingStatus.UPGRADING : BuildingStatus.PAUSED);
        assertThat(city.building("persist-quarry").level()).as("load harvested another building")
                .isEqualTo(2);
        PlayerSave persisted = read(uid);
        assertThat(persisted).isNotSameAs(before);
        assertThat(persisted.version()).as("the action must persist the PlayerSave changed by load")
                .isEqualTo(before.version() + 1L);
        assertThat(persisted.resource("WOOD").perHour()).isEqualTo(200L);
        assertThat(persisted.resource("WOOD").current()).isEqualTo(1001L);
        assertThat(persisted.resource("WOOD").lastSettle()).isEqualTo(now);
        assertThat(persisted.pendingManualOutput()).containsEntry("WOOD", 1L);
        assertThat(persisted.giftPopup().triggeredAtOf("BUILDING_DONE")).isEqualTo(now);
        assertThat(before.resource("WOOD").current()).as("detached old reference remains unchanged")
                .isEqualTo(1000L);

        // This read happens after the independent persistence assertions, so it cannot hide a missing save.
        service.list(uid);
        service.list(uid);
        var repeated = read(uid);
        assertThat(repeated.resource("WOOD").current()).isEqualTo(1001L);
        assertThat(repeated.pendingManualOutput()).containsEntry("WOOD", 1L);
        assertThat(repeated.giftPopup().triggeredAtOf("BUILDING_DONE")).isEqualTo(now);
    }

    private String fixture(boolean paused) {
        String suffix = UUID.randomUUID().toString();
        String uid = init.init(new PlayerInitReq(request(), "pause-persist-" + suffix,
                "城建存档", now, "")).playerId();
        service.list(uid);
        PlayerSave player = read(uid);
        player.setCityLevel(4);
        player.restoreHarvestLearning(Map.of(), Set.of());
        player.setGiftPopup(PlayerGiftPopup.empty());

        CityState city = new CityState();
        city.restoreBuilding(new BuildingInstance("persist-main", "main_city", 4, 3, 3));
        city.restoreBuilding(new BuildingInstance("persist-wood", "lumber_camp", 1, 1, 1));
        city.restoreBuilding(new BuildingInstance("persist-quarry", "quarry", 1, 2, 1));
        city.startUpgrade("persist-wood", 3600L, 2, now);
        city.startUpgrade("persist-quarry", 1L, 2, now);
        if (paused) city.pause("persist-wood", now);
        var computed = rates.compute(city, player.tech(), uid, now);
        assertThat(computed.perHour("WOOD")).isEqualTo(200L);
        for (String id : List.of("WOOD", "STONE", "IRON", "GRAIN")) {
            player.putResource(id, new PlayerResourceState(1000L, computed.cap(id),
                    rates.protectedAmountOf(id, computed), computed.perHour(id), now));
        }
        players.save(player);
        cities.save(uid, city, cities.versionOf(uid));
        return uid;
    }

    private PlayerSave read(String uid) {
        return players.findByPlayerId(uid).orElseThrow();
    }

    private String request() {
        return "pause-persist-" + UUID.randomUUID();
    }
}
