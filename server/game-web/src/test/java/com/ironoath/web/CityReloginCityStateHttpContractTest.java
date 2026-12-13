package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.controller.CityController;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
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

/** CITY-ART-05 HTTP acceptance: same-device re-login preserves the authoritative city state. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CityReloginCityStateHttpContractTest.ControlledClock.class)
class CityReloginCityStateHttpContractTest {

    private static final long FIXED_NOW = 1_790_000_000_000L;
    private static final String LOGIN_URL = "/player/init";
    private static final String CITY_LIST_URL = "/city/list";

    @Autowired private MockMvc mockMvc;
    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;

    @TestConfiguration
    static class ControlledClock {
        static final AtomicLong NOW = new AtomicLong(FIXED_NOW);

        @Bean
        @Primary
        ClockSource cityReloginClock() {
            return NOW::get;
        }
    }

    @BeforeEach
    void resetFixture() {
        ControlledClock.NOW.set(FIXED_NOW);
        ((com.ironoath.web.store.memory.InMemoryPlayerStore) players).clear();
        ((com.ironoath.web.store.memory.InMemoryCityStore) cities).clear();
    }

    @Test
    @DisplayName("同设备新 requestId 重登后，城内余额、建筑与队列仍与重登前一致")
    void sameDeviceReloginPreservesCityState() throws Exception {
        String deviceId = "city-relogin-" + UUID.randomUUID();
        PlayerInitReq firstLoginRequest = new PlayerInitReq(requestId(), deviceId,
                "重登城建合同", FIXED_NOW, "");
        String firstLoginJson = postJson(LOGIN_URL, firstLoginRequest, null);
        JsonNode firstLogin = JsonUtils.readTree(firstLoginJson);
        emitExchange("first-login", LOGIN_URL, firstLoginRequest, firstLoginJson, null);
        assertThat(firstLogin.path("code").asInt()).isZero();
        String playerId = firstLogin.path("data").path("playerId").asText();
        assertThat(playerId).isNotBlank();

        CityUpgradeReq upgradeRequest = new CityUpgradeReq(requestId(), "lumber_camp", 1, 1);
        String upgradeJson = postJson("/city/upgrade", upgradeRequest, playerId);
        JsonNode upgrade = JsonUtils.readTree(upgradeJson);
        emitExchange("build-before-relogin", "/city/upgrade", upgradeRequest, upgradeJson, playerId);
        assertThat(upgrade.path("code").asInt()).isZero();
        assertThat(upgrade.path("data").path("buildingId").asText()).isNotBlank();

        StateReadback before = readback(playerId);
        emitState("before-relogin", deviceId, playerId, before);
        assertThat(before.apiResources()).isEqualTo(before.storedResources());
        assertThat(before.apiQueue().path("used").asInt()).isEqualTo(1);
        assertThat(before.apiBuildings().toString()).contains("lumber_camp", "UPGRADING");
        assertThat(before.storedCity().buildings()).hasSizeGreaterThanOrEqualTo(2);

        PlayerInitReq reloginRequest = new PlayerInitReq(requestId(), deviceId,
                "重登不得覆盖昵称", FIXED_NOW, "");
        String reloginJson = postJson(LOGIN_URL, reloginRequest, null);
        JsonNode relogin = JsonUtils.readTree(reloginJson);
        emitExchange("same-device-relogin", LOGIN_URL, reloginRequest, reloginJson, null);
        assertThat(relogin.path("code").asInt()).isZero();
        assertThat(relogin.path("data").path("playerId").asText()).isEqualTo(playerId);
        PlayerSave playerAfterLogin = players.findByDeviceId(deviceId).orElseThrow();
        assertThat(playerAfterLogin.playerId()).isEqualTo(playerId);
        assertThat(playerAfterLogin.nickName()).isEqualTo("重登城建合同");

        StateReadback after = readback(playerId);
        emitState("after-relogin", deviceId, playerId, after);
        assertThat(after.apiResources()).isEqualTo(after.storedResources());
        assertThat(after.apiResources()).isEqualTo(before.apiResources());
        assertThat(after.apiBuildings()).isEqualTo(before.apiBuildings());
        assertThat(after.apiQueue()).isEqualTo(before.apiQueue());
        assertThat(after.storedResources()).isEqualTo(before.storedResources());
        assertThat(after.storedCity()).isEqualTo(before.storedCity());
    }

    private StateReadback readback(String playerId) throws Exception {
        String response = getCityList(playerId);
        JsonNode envelope = JsonUtils.readTree(response);
        assertThat(envelope.path("code").asInt()).isZero();
        JsonNode data = envelope.path("data");
        Map<String, Long> apiResources = new TreeMap<>();
        data.path("resources").fields().forEachRemaining(entry ->
                apiResources.put(entry.getKey(), entry.getValue().path("current").asLong()));
        PlayerSave player = players.findByPlayerId(playerId).orElseThrow();
        Map<String, Long> storedResources = new TreeMap<>();
        for (Map.Entry<String, PlayerResourceState> entry : player.resources().entrySet()) {
            storedResources.put(entry.getKey(), entry.getValue().current());
        }
        CityState storedCity = cities.findByPlayerId(playerId).orElseThrow();
        return new StateReadback(response, apiResources, storedResources,
                data.path("buildings"), data.path("queues"), storedCity.snapshot());
    }

    private String getCityList(String playerId) throws Exception {
        MvcResult result = mockMvc.perform(get(CITY_LIST_URL)
                        .header(CityController.PLAYER_HEADER, playerId))
                .andExpect(status().isOk())
                .andReturn();
        return result.getResponse().getContentAsString();
    }

    private String postJson(String path, Object request, String playerId) throws Exception {
        var builder = post(path).contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(request));
        if (playerId != null) {
            builder.header(CityController.PLAYER_HEADER, playerId);
        }
        MvcResult result = mockMvc.perform(builder)
                .andExpect(status().isOk())
                .andReturn();
        return result.getResponse().getContentAsString();
    }

    private static String requestId() {
        return "city-relogin-" + UUID.randomUUID();
    }

    private static void emitExchange(String stage, String path, Object request,
                                     String responseJson, String playerId) {
        System.out.println("CITY_RELOGIN_HTTP_EXCHANGE " + JsonUtils.toJson(
                new ExchangeEvidence(stage, path, request, playerId, responseJson)));
    }

    private static void emitState(String stage, String deviceId, String playerId, StateReadback state) {
        System.out.println("CITY_RELOGIN_STATE_READBACK " + JsonUtils.toJson(
                new StateEvidence(stage, deviceId, playerId, state)));
    }

    private record ExchangeEvidence(String stage, String path, Object request,
                                    String playerIdHeader, String responseJson) { }
    private record StateReadback(String responseJson, Map<String, Long> apiResources,
                                 Map<String, Long> storedResources, JsonNode apiBuildings,
                                 JsonNode apiQueue, CityState.Snapshot storedCity) { }
    private record StateEvidence(String stage, String deviceId, String playerId,
                                 StateReadback readback) { }
}
