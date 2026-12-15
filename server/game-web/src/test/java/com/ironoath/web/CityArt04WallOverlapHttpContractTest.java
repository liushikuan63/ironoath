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
import com.fasterxml.jackson.databind.node.ArrayNode;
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

/** CITY-ART-04 fixture built through the test-profile in-memory HTTP services. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CityArt04WallOverlapHttpContractTest.ControlledClock.class)
class CityArt04WallOverlapHttpContractTest {
    private static final long INITIAL_NOW = 1_797_250_000_000L;
    private static final AtomicLong NOW = new AtomicLong(INITIAL_NOW);
    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper mapper;
    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;

    @TestConfiguration
    static class ControlledClock {
        @Bean @Primary ClockSource cityArt04Clock() { return NOW::get; }
    }

    @Test
    void serviceCreatedWallAndRearBuildingUseRegisteredOverlappingBases() throws Exception {
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
        PlayerInitReq initRequest = new PlayerInitReq("wall-" + UUID.randomUUID(), "wall-device-" + UUID.randomUUID(),
                "城墙遮挡点击合同", INITIAL_NOW, "");
        MvcResult initResult = mvc.perform(post("/player/init").contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsBytes(initRequest))).andExpect(status().isOk()).andReturn();
        JsonNode init = response(initResult);
        String playerId = init.path("data").path("playerId").asText();
        assertThat(playerId).isNotBlank();

        ArrayNode mainUpgradeRequests = mapper.createArrayNode();
        ArrayNode mainUpgradeResponses = mapper.createArrayNode();
        ArrayNode mainUpgradeSettlements = mapper.createArrayNode();
        for (int level = 2; level <= 4; level++) {
            CityUpgradeReq mainRequest = request("main_city", 3, 3);
            JsonNode mainBuild = response(upgrade(playerId, mainRequest));
            assertThat(mainBuild.path("data").path("level").asInt()).isEqualTo(level);
            NOW.set(mainBuild.path("data").path("finishAt").asLong());
            JsonNode settled = response(cityList(playerId));
            JsonNode mainRow = findBuilding(settled.path("data"), "main_city");
            assertThat(mainRow.path("level").asInt()).isEqualTo(level);
            assertThat(mainRow.path("status").asText()).isEqualTo("IDLE");
            mainUpgradeRequests.add(mapper.valueToTree(mainRequest));
            mainUpgradeResponses.add(mainBuild);
            mainUpgradeSettlements.add(settled);
        }

        CityUpgradeReq wallRequest = request("wall", 0, 2);
        MvcResult wallResult = upgrade(playerId, wallRequest);
        JsonNode wallBuild = response(wallResult);
        NOW.set(wallBuild.path("data").path("finishAt").asLong());
        JsonNode wallSettlement = response(cityList(playerId));
        assertBuilt(wallSettlement.path("data"), "wall", 0, 2);

        CityUpgradeReq rearRequest = request("quarry", 2, 2);
        MvcResult rearResult = upgrade(playerId, rearRequest);
        JsonNode rearBuild = response(rearResult);
        NOW.set(rearBuild.path("data").path("finishAt").asLong());
        MvcResult listResult = cityList(playerId);
        JsonNode beforeRelogin = response(listResult);
        PlayerInitReq reloginRequest = new PlayerInitReq("city-art04-relogin-" + UUID.randomUUID(),
                initRequest.deviceId(), "同设备回城点击合同", NOW.get(), "");
        MvcResult reloginResult = mvc.perform(post("/player/init").contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsBytes(reloginRequest))).andExpect(status().isOk()).andReturn();
        JsonNode reloginResponse = response(reloginResult);
        assertThat(reloginResponse.path("data").path("playerId").asText()).isEqualTo(playerId);
        MvcResult reloginListResult = cityList(playerId);
        JsonNode finalList = response(reloginListResult);
        assertThat(beforeRelogin.path("data")).isEqualTo(finalList.path("data"));
        JsonNode finalCity = finalList.path("data");
        assertThat(finalCity.path("gridSize").asInt()).isEqualTo(6);
        assertThat(finalCity.path("buildings").size()).isEqualTo(3);
        JsonNode finalMainCity = findBuilding(finalCity, "main_city");
        assertThat(finalMainCity.path("gridX").asInt()).isEqualTo(3);
        assertThat(finalMainCity.path("gridY").asInt()).isEqualTo(3);
        assertThat(finalMainCity.path("level").asInt()).isEqualTo(4);
        assertThat(finalMainCity.path("status").asText()).isEqualTo("IDLE");
        assertBuilt(finalCity, "wall", 0, 2);
        assertBuilt(finalCity, "quarry", 2, 2);
        assertThat(finalCity.path("queues").path("used").asInt()).isZero();
        assertThat(finalCity.path("queues").path("available").asInt()).isEqualTo(2);
        var stored = cities.findByPlayerId(playerId).orElseThrow();
        assertThat(stored.buildings()).extracting(building -> building.configId())
                .containsExactlyInAnyOrder("main_city", "wall", "quarry");
        assertThat(stored.buildings()).allSatisfy(building -> {
            JsonNode row = findBuilding(finalCity, building.configId());
            assertThat(row.path("id").asText()).isEqualTo(building.instanceId());
            assertThat(row.path("gridX").asInt()).isEqualTo(building.gridX());
            assertThat(row.path("gridY").asInt()).isEqualTo(building.gridY());
            assertThat(row.path("status").asText()).isEqualTo(building.status().name());
        });

        ObjectNode evidence = mapper.createObjectNode();
        evidence.put("task", "#2772 CITY-ART-04 real HTTP wall overlap fixture");
        evidence.put("profile", "test");
        evidence.put("backingStore", "in-memory repositories");
        evidence.put("initialFixedClockEpochMs", INITIAL_NOW);
        evidence.put("fixedClockEpochMs", NOW.get());
        evidence.put("expectedAndAssertedHttpStatus", 200);
        evidence.put("layout", "wall-overlap");
        evidence.put("playerId", playerId);
        evidence.put("deviceId", initRequest.deviceId());
        ObjectNode safeInit = ((ObjectNode) reloginResponse).deepCopy();
        ((ObjectNode) safeInit.required("data")).putNull("authToken");
        evidence.set("playerInitResponse", safeInit);
        ObjectNode safeInitialInit = ((ObjectNode) init).deepCopy();
        ((ObjectNode) safeInitialInit.required("data")).putNull("authToken");
        evidence.set("initialPlayerInitResponse", safeInitialInit);
        evidence.set("reloginRequest", mapper.valueToTree(reloginRequest));
        evidence.set("beforeRelogin", beforeRelogin);
        ArrayNode history = mapper.createArrayNode();
        mainUpgradeRequests.forEach(history::add);
        history.add(mapper.valueToTree(wallRequest));
        history.add(mapper.valueToTree(rearRequest));
        evidence.set("history", history);
        evidence.set("mainCityUpgradeRequests", mainUpgradeRequests);
        evidence.set("mainCityUpgradeResponses", mainUpgradeResponses);
        evidence.set("mainCityUpgradeSettlements", mainUpgradeSettlements);
        evidence.set("buildRequests", mapper.valueToTree(new Object[] { wallRequest, rearRequest }));
        evidence.set("buildHttpStatuses", mapper.valueToTree(new int[] {
                wallResult.getResponse().getStatus(), rearResult.getResponse().getStatus() }));
        evidence.set("buildResponses", mapper.valueToTree(new JsonNode[] { wallBuild, rearBuild }));
        evidence.set("settlementReadbacks", mapper.valueToTree(new JsonNode[] { wallSettlement }));
        evidence.put("finalCityListHttpStatus", reloginListResult.getResponse().getStatus());
        evidence.set("cityListResponse", finalList);
        evidence.set("storedCity", mapper.valueToTree(stored.snapshot()));
        evidence.set("storedPlayerResources", mapper.valueToTree(players.findByPlayerId(playerId).orElseThrow().resources()));
        String fixturePath = System.getProperty("cityArt04.fixtureOutput");
        if (fixturePath != null && !fixturePath.isBlank()) {
            Path output = Path.of(fixturePath).toAbsolutePath();
            Files.createDirectories(output.getParent());
            Files.writeString(output, mapper.writerWithDefaultPrettyPrinter().writeValueAsString(evidence)
                    + System.lineSeparator(), StandardCharsets.UTF_8);
        }
        System.out.println("CITY_ART04_WALL_OVERLAP summary: wall=(0,2), quarry=(2,2), buildings="
                + finalCity.path("buildings").size() + ", queueUsed=" + finalCity.path("queues").path("used").asInt());
    }

    private MvcResult upgrade(String playerId, CityUpgradeReq request) throws Exception {
        return mvc.perform(post("/city/upgrade").header(CityController.PLAYER_HEADER, playerId)
                .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsBytes(request)))
                .andExpect(status().isOk()).andReturn();
    }
    private MvcResult cityList(String playerId) throws Exception {
        return mvc.perform(get("/city/list").header(CityController.PLAYER_HEADER, playerId))
                .andExpect(status().isOk()).andReturn();
    }
    private JsonNode response(MvcResult result) throws Exception {
        JsonNode body = JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(body.required("code").intValue()).isZero();
        return body;
    }
    private static CityUpgradeReq request(String configId, int x, int y) {
        return new CityUpgradeReq("city-art04-" + configId + "-" + UUID.randomUUID(), configId, x, y);
    }
    private static JsonNode findBuilding(JsonNode city, String configId) {
        for (JsonNode building : city.path("buildings")) if (configId.equals(building.path("configId").asText())) return building;
        throw new AssertionError("missing authoritative building configId=" + configId);
    }
    private static void assertBuilt(JsonNode city, String configId, int x, int y) {
        JsonNode building = findBuilding(city, configId);
        assertThat(building.path("gridX").asInt()).isEqualTo(x);
        assertThat(building.path("gridY").asInt()).isEqualTo(y);
        assertThat(building.path("level").asInt()).isEqualTo(1);
        assertThat(building.path("status").asText()).isEqualTo("IDLE");
    }
}
