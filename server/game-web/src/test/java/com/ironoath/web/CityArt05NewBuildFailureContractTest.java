package com.ironoath.web;

import com.fasterxml.jackson.databind.JavaType;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.Result;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.controller.CityController;
import com.ironoath.web.dto.generated.BuildingView;
import com.ironoath.web.dto.generated.CityListResp;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.CityUpgradeResp;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.QueueView;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.store.memory.InMemoryCityStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** New-construction failures must return an authoritative error without changing city or resource state. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CityArt05NewBuildFailureContractTest.ControlledClock.class)
class CityArt05NewBuildFailureContractTest {
    private static final long FIXED_NOW = 1_790_000_000_000L;

    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private PlayerInitService playerInitService;
    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;

    @TestConfiguration
    static class ControlledClock {
        static final AtomicLong NOW = new AtomicLong(FIXED_NOW);

        @Bean
        @Primary
        ClockSource cityArt05Clock() {
            return NOW::get;
        }
    }

    @BeforeEach
    void resetFixture() {
        ControlledClock.NOW.set(FIXED_NOW);
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
    }

    @Test
    void fullQueueRejectsUnbuiltBuildingAndPreservesAuthoritativeState() throws Exception {
        String playerId = newPlayer();
        var player = players.findByPlayerId(playerId).orElseThrow();
        player.setCityLevel(2); // Farm's level precondition is satisfied; queue capacity is the only intended rejection.
        players.save(player);

        assertSuccess(upgrade(playerId, request("lumber_camp", 1, 1)));
        assertSuccess(upgrade(playerId, request("quarry", 2, 1)));
        Readback before = readback(playerId);

        assertThat(before.queue().used()).isEqualTo(before.queue().available());
        assertThat(before.queue().available()).isLessThanOrEqualTo(before.queue().max());
        assertThat(before.buildings()).noneMatch(building -> building.startsWith("farm@"));
        assertThat(before.buildings()).noneMatch(building -> building.contains("@1,2:"));
        assertThat(before.resources().get("WOOD")).isGreaterThanOrEqualTo(300L);
        assertThat(before.resources().get("STONE")).isGreaterThanOrEqualTo(150L);

        CityUpgradeReq rejectedRequest = request("farm", 1, 2);
        Result<CityUpgradeResp> response = upgrade(playerId, rejectedRequest);
        Readback after = readback(playerId);

        assertThat(response.code()).isEqualTo(ErrorCode.CITY_QUEUE_FULL.code());
        assertThat(response.data()).isNull();
        assertThat(after).isEqualTo(before);
        recordEvidence("full-queue", rejectedRequest, response, before, after);
    }

    @Test
    void occupiedCoordinateRejectsNewBuildingAndPreservesAuthoritativeState() throws Exception {
        String playerId = newPlayer();
        assertSuccess(upgrade(playerId, request("lumber_camp", 1, 1)));
        Readback before = readback(playerId);

        assertThat(before.buildings()).anyMatch(building -> building.startsWith("lumber_camp@1,1:"));
        assertThat(before.buildings()).noneMatch(building -> building.startsWith("quarry@"));
        assertThat(before.resources().get("WOOD")).isGreaterThanOrEqualTo(400L);
        assertThat(before.queue().used()).isLessThan(before.queue().max());

        CityUpgradeReq rejectedRequest = request("quarry", 1, 1);
        Result<CityUpgradeResp> response = upgrade(playerId, rejectedRequest);
        Readback after = readback(playerId);

        assertThat(response.code()).isEqualTo(ErrorCode.CITY_GRID_INVALID.code());
        assertThat(response.data()).isNull();
        assertThat(after).isEqualTo(before);
        recordEvidence("occupied-coordinate", rejectedRequest, response, before, after);
    }

    private String newPlayer() {
        return playerInitService.init(new PlayerInitReq(
                requestId(), "device-" + UUID.randomUUID(), "新建失败合同测试", FIXED_NOW, "")).playerId();
    }

    private static CityUpgradeReq request(String configId, int gridX, int gridY) {
        return new CityUpgradeReq(requestId(), configId, gridX, gridY);
    }

    private static String requestId() {
        return "req-" + UUID.randomUUID();
    }

    private Result<CityUpgradeResp> upgrade(String playerId, CityUpgradeReq request) throws Exception {
        String responseBody = mvc.perform(post("/city/upgrade")
                        .header(CityController.PLAYER_HEADER, playerId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsBytes(request)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        JavaType responseType = objectMapper.getTypeFactory()
                .constructParametricType(Result.class, CityUpgradeResp.class);
        return objectMapper.readValue(responseBody, responseType);
    }

    private CityListResp cityList(String playerId) throws Exception {
        String responseBody = mvc.perform(get("/city/list")
                        .header(CityController.PLAYER_HEADER, playerId))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        JavaType responseType = objectMapper.getTypeFactory()
                .constructParametricType(Result.class, CityListResp.class);
        Result<CityListResp> result = objectMapper.readValue(responseBody, responseType);
        assertThat(result.code()).isZero();
        return result.data();
    }

    private Readback readback(String playerId) throws Exception {
        CityListResp response = cityList(playerId);
        var player = players.findByPlayerId(playerId).orElseThrow();
        CityState city = cities.findByPlayerId(playerId).orElseThrow();

        Map<String, Long> storedBalances = new LinkedHashMap<>();
        Map<String, Long> listedBalances = new LinkedHashMap<>();
        response.resources().forEach((type, state) -> listedBalances.put(type.name(), state.current()));
        for (var type : response.resources().keySet()) {
            storedBalances.put(type.name(), player.resource(type.name()).current());
        }
        assertThat(listedBalances).isEqualTo(storedBalances);

        List<String> storedBuildings = city.buildings().stream()
                .map(building -> building.configId() + "@" + building.gridX() + "," + building.gridY()
                        + ":" + building.level() + ":" + building.status() + ":" + building.upgradeFinishAt())
                .sorted().toList();
        List<String> listedBuildings = response.buildings().stream()
                .map(CityArt05NewBuildFailureContractTest::buildingSignature)
                .sorted().toList();
        assertThat(listedBuildings).isEqualTo(storedBuildings);

        QueueView queue = response.queues();
        assertThat(queue.used()).isEqualTo(city.usedQueues());
        return new Readback(storedBalances, storedBuildings,
                new QueueSnapshot(queue.used(), queue.available(), queue.max()));
    }

    private static String buildingSignature(BuildingView building) {
        return building.configId() + "@" + building.gridX() + "," + building.gridY()
                + ":" + building.level() + ":" + building.status() + ":" + building.finishAt();
    }

    private static void assertSuccess(Result<CityUpgradeResp> response) {
        assertThat(response.code()).isZero();
        assertThat(response.data()).isNotNull();
    }

    private static void recordEvidence(String scenario, CityUpgradeReq request,
                                       Result<CityUpgradeResp> response, Readback before, Readback after) {
        System.out.println("CITY_ART05_NEW_BUILD_FAILURE " + JsonUtils.toJson(
                new FailureEvidence("test", "in-memory-repositories", scenario, request,
                        response.code(), response.msg(), before, after)));
    }

    private record QueueSnapshot(int used, int available, int max) { }

    private record Readback(Map<String, Long> resources, List<String> buildings, QueueSnapshot queue) { }

    private record FailureEvidence(String profile, String backingStore, String scenario,
                                   CityUpgradeReq request, int responseCode, String responseMessage,
                                   Readback before, Readback after) { }
}
