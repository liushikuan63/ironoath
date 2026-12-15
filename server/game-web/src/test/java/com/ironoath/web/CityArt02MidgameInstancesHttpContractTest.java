package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.controller.CityController;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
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
import org.springframework.test.web.servlet.MvcResult;

/** CITY-ART-02 bounded evidence from real in-memory HTTP-created mid-game building instances. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CityArt02MidgameInstancesHttpContractTest.ControlledClock.class)
class CityArt02MidgameInstancesHttpContractTest {
    private static final long INITIAL_NOW = 1_797_250_000_000L;
    private static final AtomicLong NOW = new AtomicLong(INITIAL_NOW);

    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;

    @TestConfiguration
    static class ControlledClock {
        @Bean
        @Primary
        ClockSource cityArt02Clock() {
            return NOW::get;
        }
    }

    @BeforeEach
    void resetFixture() {
        NOW.set(INITIAL_NOW);
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
    }

    @Test
    void acceptedHttpBuildsProduceAuthoritativeMidgameCitySnapshot() throws Exception {
        PlayerInitReq initRequest = new PlayerInitReq("city-art02-init-" + UUID.randomUUID(),
                "city-art02-device-" + UUID.randomUUID(), "中局城建合同", INITIAL_NOW, "");
        MvcResult initResult = mvc.perform(post("/player/init")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsBytes(initRequest)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode init = JsonUtils.readTree(initResult.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(init.required("code").intValue()).isZero();
        String playerId = init.path("data").path("playerId").asText();
        assertThat(playerId).isNotBlank();

        CityUpgradeReq lumberRequest = request("lumber_camp", 1, 1);
        MvcResult lumberResult = upgrade(playerId, lumberRequest);
        JsonNode lumberResponse = response(lumberResult);
        long lumberFinishAt = lumberResponse.path("data").path("finishAt").asLong();
        assertThat(lumberFinishAt).isGreaterThan(NOW.get());
        NOW.set(lumberFinishAt);
        MvcResult afterLumberSettlement = cityList(playerId);
        JsonNode lumberSettlementResponse = response(afterLumberSettlement);
        assertBuilt(lumberSettlementResponse.path("data"), "lumber_camp", 1, 1);
        assertThat(findBuilding(lumberSettlementResponse.path("data"), "lumber_camp").path("status").asText())
                .isEqualTo("IDLE");

        CityUpgradeReq quarryRequest = request("quarry", 2, 1);
        MvcResult quarryResult = upgrade(playerId, quarryRequest);
        JsonNode quarryResponse = response(quarryResult);
        long quarryFinishAt = quarryResponse.path("data").path("finishAt").asLong();
        assertThat(quarryFinishAt).isGreaterThan(NOW.get());
        NOW.set(quarryFinishAt);
        MvcResult finalListResult = cityList(playerId);
        JsonNode finalList = response(finalListResult);
        JsonNode finalCity = finalList.path("data");

        assertThat(finalCity.path("gridSize").asInt()).isEqualTo(6);
        assertThat(finalCity.path("buildings").size()).isEqualTo(3);
        assertBuilt(finalCity, "main_city", 3, 3);
        assertBuilt(finalCity, "lumber_camp", 1, 1);
        assertBuilt(finalCity, "quarry", 2, 1);
        assertThat(finalCity.path("queues").path("used").asInt()).isZero();
        assertThat(finalCity.path("queues").path("available").asInt()).isEqualTo(2);

        var stored = cities.findByPlayerId(playerId).orElseThrow();
        assertThat(stored.buildings()).hasSize(3);
        assertThat(stored.buildings()).extracting(building -> building.configId())
                .containsExactlyInAnyOrder("main_city", "lumber_camp", "quarry");
        assertThat(stored.buildings()).allSatisfy(building -> {
            JsonNode authoritative = findBuilding(finalCity, building.configId());
            assertThat(authoritative.path("id").asText()).isEqualTo(building.instanceId());
            assertThat(authoritative.path("gridX").asInt()).isEqualTo(building.gridX());
            assertThat(authoritative.path("gridY").asInt()).isEqualTo(building.gridY());
            assertThat(authoritative.path("level").asInt()).isEqualTo(building.level());
            assertThat(authoritative.path("status").asText()).isEqualTo(building.status().name());
        });
        assertThat(stored.usedQueues()).isZero();

        ObjectNode evidence = objectMapper.createObjectNode();
        evidence.put("task", "#2766 CITY-ART-02 midgame HTTP-created instance fixture");
        evidence.put("profile", "test");
        evidence.put("backingStore", "in-memory repositories");
        evidence.put("initialFixedClockEpochMs", INITIAL_NOW);
        evidence.put("playerId", playerId);
        evidence.put("deviceId", initRequest.deviceId());
        evidence.put("playerInitHttpStatus", initResult.getResponse().getStatus());
        ObjectNode safeInit = ((ObjectNode) init).deepCopy();
        ((ObjectNode) safeInit.required("data")).putNull("authToken");
        evidence.set("playerInitResponse", safeInit);
        evidence.set("buildRequests", objectMapper.valueToTree(new Object[] { lumberRequest, quarryRequest }));
        evidence.set("buildHttpStatuses", objectMapper.valueToTree(new int[] {
                lumberResult.getResponse().getStatus(), quarryResult.getResponse().getStatus() }));
        evidence.set("buildResponses", objectMapper.valueToTree(new JsonNode[] { lumberResponse, quarryResponse }));
        evidence.set("settlementReadbacks", objectMapper.valueToTree(new JsonNode[] { lumberSettlementResponse }));
        evidence.put("finalCityListHttpStatus", finalListResult.getResponse().getStatus());
        evidence.set("cityListResponse", finalList);
        evidence.set("storedCity", objectMapper.valueToTree(stored.snapshot()));
        evidence.set("storedPlayerResources", objectMapper.valueToTree(
                players.findByPlayerId(playerId).orElseThrow().resources()));
        String fixturePath = System.getProperty("cityArt02.fixtureOutput");
        if (fixturePath != null && !fixturePath.isBlank()) {
            Path output = Path.of(fixturePath).toAbsolutePath();
            Files.createDirectories(output.getParent());
            Files.writeString(output, objectMapper.writerWithDefaultPrettyPrinter().writeValueAsString(evidence) + "\n",
                    StandardCharsets.UTF_8);
        }
        System.out.println("CITY_ART02_MIDGAME_HTTP summary: playerInitHttpStatus="
                + initResult.getResponse().getStatus() + ", buildHttpStatuses="
                + lumberResult.getResponse().getStatus() + "/" + quarryResult.getResponse().getStatus()
                + ", finalCityListHttpStatus=" + finalListResult.getResponse().getStatus()
                + ", buildings=" + finalCity.path("buildings").size()
                + ", configs=main_city/lumber_camp/quarry, queueUsed="
                + finalCity.path("queues").path("used").asInt());
    }

    private MvcResult upgrade(String playerId, CityUpgradeReq request) throws Exception {
        return mvc.perform(post("/city/upgrade")
                        .header(CityController.PLAYER_HEADER, playerId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsBytes(request)))
                .andExpect(status().isOk())
                .andReturn();
    }

    private MvcResult cityList(String playerId) throws Exception {
        return mvc.perform(get("/city/list").header(CityController.PLAYER_HEADER, playerId))
                .andExpect(status().isOk())
                .andReturn();
    }

    private JsonNode response(MvcResult result) throws Exception {
        JsonNode body = JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(body.required("code").intValue()).isZero();
        return body;
    }

    private static CityUpgradeReq request(String configId, int gridX, int gridY) {
        return new CityUpgradeReq("city-art02-" + configId + "-" + UUID.randomUUID(), configId, gridX, gridY);
    }

    private static JsonNode findBuilding(JsonNode city, String configId) {
        for (JsonNode building : city.path("buildings")) {
            if (configId.equals(building.path("configId").asText())) return building;
        }
        throw new AssertionError("missing authoritative building configId=" + configId);
    }

    private static void assertBuilt(JsonNode city, String configId, int gridX, int gridY) {
        JsonNode building = findBuilding(city, configId);
        assertThat(building.path("gridX").asInt()).isEqualTo(gridX);
        assertThat(building.path("gridY").asInt()).isEqualTo(gridY);
        assertThat(building.path("level").asInt()).isEqualTo(1);
        assertThat(building.path("status").asText()).isEqualTo("IDLE");
    }
}
