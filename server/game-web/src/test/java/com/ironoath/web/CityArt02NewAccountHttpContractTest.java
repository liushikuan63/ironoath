package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.controller.CityController;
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

/** CITY-ART-02 bounded evidence for the actual fresh-account HTTP city snapshot. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CityArt02NewAccountHttpContractTest.ControlledClock.class)
class CityArt02NewAccountHttpContractTest {
    private static final long FIXED_NOW = 1_797_250_000_000L;

    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;

    @TestConfiguration
    static class ControlledClock {
        @Bean
        @Primary
        ClockSource cityArt02Clock() {
            return () -> FIXED_NOW;
        }
    }

    @BeforeEach
    void resetFixture() {
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
    }

    @Test
    void newAccountHttpSnapshotContainsOnlyItsCenteredBuiltMainCity() throws Exception {
        PlayerInitReq request = new PlayerInitReq("city-art02-init-" + UUID.randomUUID(),
                "city-art02-device-" + UUID.randomUUID(), "新号首城合同", FIXED_NOW, "");
        MvcResult initResult = mvc.perform(post("/player/init")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsBytes(request)))
                .andExpect(status().isOk())
                .andReturn();
        String initBody = initResult.getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode init = JsonUtils.readTree(initBody);
        assertThat(init.required("code").intValue()).isZero();
        String playerId = init.path("data").path("playerId").asText();
        assertThat(playerId).isNotBlank();

        MvcResult listResult = mvc.perform(get("/city/list")
                        .header(CityController.PLAYER_HEADER, playerId))
                .andExpect(status().isOk())
                .andReturn();
        String listBody = listResult.getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode list = JsonUtils.readTree(listBody);
        assertThat(list.required("code").intValue()).isZero();
        JsonNode city = list.path("data");
        int gridSize = city.path("gridSize").asInt();
        assertThat(gridSize).isPositive();
        assertThat(city.required("buildings").size()).isOne();
        JsonNode mainCity = city.path("buildings").get(0);
        assertThat(mainCity.path("id").asText()).isEqualTo("bld_main_city");
        assertThat(mainCity.path("configId").asText()).isEqualTo("main_city");
        assertThat(mainCity.path("level").asInt()).isEqualTo(1);
        assertThat(mainCity.path("gridX").asInt()).isEqualTo(gridSize / 2);
        assertThat(mainCity.path("gridY").asInt()).isEqualTo(gridSize / 2);
        assertThat(mainCity.path("status").asText()).isEqualTo("IDLE");
        assertThat(mainCity.path("name").asText()).isEqualTo("主城");
        assertThat(city.required("buildOptions").findValuesAsText("configId"))
                .hasSize(14).doesNotHaveDuplicates().contains("academy").doesNotContain("main_city");
        assertThat(city.required("queues").required("used").intValue()).isZero();
        assertThat(city.path("queues").path("available").asInt()).isEqualTo(2);
        assertThat(city.path("queues").path("max").asInt()).isEqualTo(3);

        var stored = cities.findByPlayerId(playerId).orElseThrow();
        assertThat(stored.buildings()).hasSize(1);
        var building = stored.buildings().get(0);
        assertThat(building.instanceId()).isEqualTo(mainCity.required("id").asText());
        assertThat(building.configId()).isEqualTo(mainCity.required("configId").asText());
        assertThat(building.level()).isEqualTo(mainCity.required("level").asInt());
        assertThat(building.gridX()).isEqualTo(mainCity.required("gridX").asInt());
        assertThat(building.gridY()).isEqualTo(mainCity.required("gridY").asInt());
        assertThat(building.status().name()).isEqualTo(mainCity.required("status").asText());
        assertThat(stored.usedQueues()).isZero();
        assertThat(players.findByDeviceId(request.deviceId()).orElseThrow().playerId()).isEqualTo(playerId);

        ObjectNode evidence = objectMapper.createObjectNode();
        evidence.put("profile", "test");
        evidence.put("backingStore", "in-memory repositories");
        evidence.put("fixedClockEpochMs", FIXED_NOW);
        evidence.put("playerId", playerId);
        evidence.put("deviceId", request.deviceId());
        evidence.put("playerInitHttpStatus", initResult.getResponse().getStatus());
        evidence.put("cityListHttpStatus", listResult.getResponse().getStatus());
        ObjectNode safeInit = ((ObjectNode) init).deepCopy();
        ((ObjectNode) safeInit.required("data")).putNull("authToken");
        evidence.set("playerInitResponse", safeInit);
        evidence.set("cityListResponse", list);
        evidence.set("storedCity", objectMapper.valueToTree(stored.snapshot()));
        evidence.put("storedPlayerResourceCount", players.findByPlayerId(playerId).orElseThrow().resources().size());
        String fixturePath = System.getProperty("cityArt02.fixtureOutput");
        if (fixturePath != null && !fixturePath.isBlank()) {
            Path output = Path.of(fixturePath).toAbsolutePath();
            Files.createDirectories(output.getParent());
            Files.writeString(output, objectMapper.writerWithDefaultPrettyPrinter().writeValueAsString(evidence) + "\n",
                    StandardCharsets.UTF_8);
        }
        System.out.println("CITY_ART02_NEW_ACCOUNT_HTTP summary: playerInitHttpStatus="
                + initResult.getResponse().getStatus() + ", cityListHttpStatus=" + listResult.getResponse().getStatus()
                + ", buildings=" + city.required("buildings").size() + ", gridSize=" + gridSize
                + ", buildOptions=" + city.required("buildOptions").size() + ", queueUsed="
                + city.required("queues").required("used").intValue() + ", mainCityName="
                + mainCity.required("name").asText());
    }
}
