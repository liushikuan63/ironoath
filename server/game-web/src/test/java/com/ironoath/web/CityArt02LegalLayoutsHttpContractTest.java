package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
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
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CityArt02LegalLayoutsHttpContractTest.ControlledClock.class)
class CityArt02LegalLayoutsHttpContractTest {
    // Spring reads the clock while creating ActivityRuleHistory, before the test method runs.
    private static final AtomicLong NOW = new AtomicLong(1_797_250_000_000L);
    private static final List<String> TYPES = List.of("wall", "lumber_camp", "quarry", "farm", "iron_mine",
            "warehouse", "barracks", "stable", "archery_range", "siege_workshop", "drill_ground", "hospital",
            "academy", "embassy");

    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper mapper;
    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;

    @TestConfiguration
    static class ControlledClock {
        @Bean @Primary
        ClockSource layoutClock() {
            return NOW::get;
        }
    }

    @Test
    void allLegalCellsSurviveSameDeviceReloginAcrossThreeCities() throws Exception {
        assertThat(players).isInstanceOf(InMemoryPlayerStore.class);
        assertThat(cities).isInstanceOf(InMemoryCityStore.class);
        Set<Integer> covered = new HashSet<>();
        // Row-major service coordinates. Put the wall first, always on the perimeter.
        saveLayout("north", List.of(0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26), covered);
        saveLayout("south", List.of(35, 33, 31, 29, 27, 25, 23, 19, 17, 15, 13, 11, 9, 7), covered);
        saveLayout("mixed", List.of(1, 3, 5, 28, 30, 32, 34, 7, 9, 13, 15, 19, 22, 26), covered);
        assertThat(covered).hasSize(36);
        System.out.println("CITY_ART02_LAYOUTS verified 36 cells across three independent devices");
    }

    private void saveLayout(String name, List<Integer> cells, Set<Integer> covered) throws Exception {
        String device = "layout-" + UUID.randomUUID();
        ObjectNode initial = login(device);
        String player = initial.required("data").required("playerId").asText();
        assertThat(player).isNotBlank();
        assertThat(initial.path("data").required("cityLevel").intValue()).isOne();
        JsonNode first = list(player).required("data");
        assertThat(first.required("gridSize").intValue()).isEqualTo(6);
        assertThat(first.required("buildings").size()).isOne();
        assertThat(first.required("buildOptions").size()).isEqualTo(TYPES.size());
        ArrayNode history = mapper.createArrayNode();
        // Advance only the test clock. The normal load path settles income and charges each upgrade.
        for (int level = 2; level <= 8; level++) {
            NOW.addAndGet(Duration.ofHours(16).toMillis());
            build(player, "main_city", 21, level, history);
        }
        NOW.addAndGet(Duration.ofHours(16).toMillis());
        for (int i = 0; i < TYPES.size(); i++) {
            build(player, TYPES.get(i), cells.get(i), 1, history);
            if (name.equals("north") && i == 6) {
                capture("partial", device, player, initial, history, cells.subList(0, i + 1), new HashSet<>());
            }
        }
        capture(name, device, player, initial, history, cells, covered);
    }

    private void capture(String name, String device, String player, ObjectNode initial, ArrayNode history,
                         List<Integer> cells, Set<Integer> covered) throws Exception {
        ObjectNode before = list(player);
        ObjectNode relogin = login(device);
        ObjectNode after = list(player);
        JsonNode account = relogin.required("data");
        JsonNode city = after.required("data");
        assertThat(account.required("playerId").asText()).isEqualTo(player);
        assertThat(account.required("cityLevel").intValue()).isEqualTo(8);
        assertThat(account.required("serverNow").longValue()).isEqualTo(NOW.get());
        assertThat(city.required("serverNow").longValue()).isEqualTo(NOW.get());
        assertThat(city).isEqualTo(before.required("data"));
        assertThat(city.required("buildOptions").size()).isEqualTo(TYPES.size() - cells.size());
        assertThat(city.required("buildings").size()).isEqualTo(cells.size() + 1);
        var stored = cities.findByPlayerId(player).orElseThrow();
        var savedPlayer = players.findByDeviceId(device).orElseThrow();
        assertThat(savedPlayer.playerId()).isEqualTo(player);
        assertThat(stored.usedQueues()).isZero();
        assertThat(city.required("queues").required("used").intValue()).isZero();
        assertThat(savedPlayer.resources()).hasSize(6);
        savedPlayer.resources().forEach((key, value) -> {
            assertThat(city.required("resources").required(key).required("current").longValue())
                    .as("city %s", key).isEqualTo(value.current());
            assertThat(account.required("resources").required(key).required("current").longValue())
                    .as("relogin %s", key).isEqualTo(value.current());
        });
        Set<Integer> occupied = new HashSet<>();
        assertThat(stored.buildings()).hasSize(cells.size() + 1);
        for (var instance : stored.buildings()) {
            String type = instance.configId();
            JsonNode row = building(city, type);
            int expected = type.equals("main_city") ? 21 : cells.get(TYPES.indexOf(type));
            assertThat(instance.gridX()).isEqualTo(expected % 6);
            assertThat(instance.gridY()).isEqualTo(expected / 6);
            assertThat(row.required("gridX").intValue()).isEqualTo(instance.gridX());
            assertThat(row.required("gridY").intValue()).isEqualTo(instance.gridY());
            assertThat(row.required("id").asText()).isEqualTo(instance.instanceId());
            assertThat(row.required("level").intValue()).isEqualTo(instance.level());
            assertThat(row.required("status").asText()).isEqualTo("IDLE");
            assertThat(occupied.add(expected)).isTrue();
        }
        covered.addAll(occupied);
        String output = System.getProperty("cityArt02.layoutDir");
        if (output == null || output.isBlank()) return;
        Path dir = Files.createDirectories(Path.of(output));
        ObjectNode record = mapper.createObjectNode();
        record.put("profile", "test").put("backingStore", "in-memory repositories").put("layout", name)
                .put("deviceId", device).put("playerId", player).put("fixedClockEpochMs", NOW.get())
                .put("expectedAndAssertedHttpStatus", 200);
        record.set("initialLogin", initial);
        record.set("history", history);
        record.set("beforeRelogin", before);
        record.set("playerInitResponse", relogin);
        record.set("cityListResponse", after);
        record.set("storedCity", mapper.valueToTree(stored.snapshot()));
        record.set("storedPlayerResources", mapper.valueToTree(savedPlayer.resources()));
        Files.writeString(dir.resolve(name + ".actual.json"), mapper.writerWithDefaultPrettyPrinter()
                .writeValueAsString(record) + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE_NEW);
    }

    private ObjectNode exchange(MockHttpServletRequestBuilder request) throws Exception {
        var response = mvc.perform(request).andExpect(status().isOk()).andReturn().getResponse();
        ObjectNode envelope = (ObjectNode) mapper.readTree(response.getContentAsByteArray());
        assertThat(envelope.required("code").intValue()).as("%s", envelope.path("msg")).isZero();
        assertThat(envelope.required("serverNow").longValue()).isEqualTo(NOW.get());
        return envelope;
    }

    private ObjectNode login(String deviceId) throws Exception {
        var request = new PlayerInitReq(UUID.randomUUID().toString(), deviceId, "内城布局", NOW.get(), "");
        var result = exchange(post("/player/init").contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsBytes(request)));
        ((ObjectNode) result.required("data")).putNull("authToken");
        return result;
    }

    private ObjectNode list(String playerId) throws Exception {
        return exchange(get("/city/list").header(CityController.PLAYER_HEADER, playerId));
    }

    private static JsonNode building(JsonNode city, String type) {
        for (JsonNode row : city.required("buildings")) {
            if (type.equals(row.required("configId").asText())) return row;
        }
        throw new AssertionError("Missing building: " + type);
    }

    private void build(String playerId, String type, int cell, int level, ArrayNode history) throws Exception {
        int x = cell % 6, y = cell / 6;
        var request = new CityUpgradeReq(UUID.randomUUID().toString(), type, x, y);
        var result = exchange(post("/city/upgrade").header(CityController.PLAYER_HEADER, playerId)
                .contentType(MediaType.APPLICATION_JSON).content(mapper.writeValueAsBytes(request)));
        JsonNode data = result.required("data");
        long finish = data.required("finishAt").longValue();
        assertThat(finish).isGreaterThan(NOW.get());
        NOW.set(finish);
        JsonNode city = list(playerId).required("data");
        JsonNode row = building(city, type);
        assertThat(row.required("id")).isEqualTo(data.required("buildingId"));
        assertThat(row.required("level").intValue()).isEqualTo(level);
        assertThat(row.required("gridX").intValue()).isEqualTo(x);
        assertThat(row.required("gridY").intValue()).isEqualTo(y);
        assertThat(row.required("status").asText()).isEqualTo("IDLE");
        assertThat(city.required("queues").required("used").intValue()).isZero();
        ObjectNode entry = history.addObject();
        entry.set("request", mapper.valueToTree(request));
        entry.set("response", result);
        entry.set("settledAt", city.required("serverNow"));
        entry.set("settledBuilding", row);
        entry.set("queues", city.required("queues"));
        entry.set("resources", city.required("resources"));
    }
}
