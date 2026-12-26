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
import com.ironoath.web.dto.generated.CityCancelReq;
import com.ironoath.web.dto.generated.CityCollectReq;
import com.ironoath.web.dto.generated.CityPauseReq;
import com.ironoath.web.dto.generated.CityResumeReq;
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

    @Test
    void oneHarvestReturnsTheSameCompletionTimeAsTheNextCityList() throws Exception {
        String device = "collect-" + UUID.randomUUID();
        String pid = loginAt(device, FIXED_NOW).path("playerId").asText();
        JsonNode job = postData("/city/upgrade", new CityUpgradeReq(requestId(), "lumber_camp", 1, 1), pid);
        String id = job.path("buildingId").asText();
        long due = job.path("finishAt").asLong();
        assertThat(due).isGreaterThan(FIXED_NOW);
        ControlledClock.NOW.set(due + 60_000);
        JsonNode first = postData("/city/collect",
                new CityCollectReq(requestId(), id), pid);
        assertThat(first.path("collected").size()).isEqualTo(1);
        JsonNode row = first.path("collected").path(0);
        assertThat(row.path("id").asText()).isEqualTo(id);
        assertThat(row.path("lastFinishedAt").asLong()).isEqualTo(due);
        assertThat(row.path("status").asText()).isEqualTo("IDLE");
        assertThat(row.path("finishAt").isNull()).isTrue();
        assertThat(buildingView(pid, id)).isEqualTo(row);
        JsonNode again = postData("/city/collect",
                new CityCollectReq(requestId(), id), pid);
        assertThat(again.path("collected").isArray()).isTrue();
        assertThat(again.path("collected").size()).isZero();
        assertThat(buildingView(pid, id)).isEqualTo(row);
    }

    @Test
    void completedAtSurvivesPauseAndAnotherUpgrade() throws Exception {
        String device = "paused-" + UUID.randomUUID();
        JsonNode fresh = loginAt(device, FIXED_NOW);
        String pid = fresh.path("playerId").asText();
        long window = fresh.path("offlineReport").path("minIdleMinutes").asLong() * 60_000L;
        JsonNode job = postData("/city/upgrade", new CityUpgradeReq(requestId(), "main_city", null, null), pid);
        String id = job.path("buildingId").asText();
        long due = job.path("finishAt").asLong();
        assertThat(due).isBetween(FIXED_NOW + 2, FIXED_NOW + window - 1);
        ControlledClock.NOW.set(due - 1);
        JsonNode paused = postData("/city/pause", new CityPauseReq(requestId(), id), pid);
        assertThat(paused.path("status").asText()).isEqualTo("PAUSED");
        long firstBack = FIXED_NOW + window;
        JsonNode login = loginAt(device, firstBack);
        assertThat(login.path("playerId").asText()).isEqualTo(pid);
        JsonNode frozen = buildingView(pid, id);
        assertThat(frozen.path("status").asText()).isEqualTo("PAUSED");
        assertThat(frozen.path("finishAt").asLong()).isEqualTo(due);
        assertThat(frozen.path("lastFinishedAt").isNull()).isTrue();
        JsonNode resume = postData("/city/resume", new CityResumeReq(requestId(), id), pid);
        long shifted = resume.path("finishAt").asLong();
        assertThat(shifted).isEqualTo(firstBack + 1);
        assertThat(buildingView(pid, id).path("lastFinishedAt").isNull()).isTrue();
        JsonNode settledLogin = loginAt(device, firstBack + window);
        assertThat(settledLogin.path("offlineReport").path("previousLoginAt").asLong()).isEqualTo(firstBack);
        JsonNode completed = buildingView(pid, id);
        assertThat(completed.path("status").asText()).isEqualTo("IDLE");
        assertThat(completed.path("finishAt").isNull()).isTrue();
        assertThat(completed.path("lastFinishedAt").asLong()).isEqualTo(shifted);
        assertThat(completed.path("level").asInt()).isEqualTo(job.path("level").asInt());
        assertThat(cities.findByPlayerId(pid).orElseThrow().building(id).lastFinishedAt()).isEqualTo(shifted);
        assertThat(buildingView(pid, id)).isEqualTo(completed);
        JsonNode second = postData("/city/upgrade", new CityUpgradeReq(requestId(), "main_city", null, null), pid);
        JsonNode active = buildingView(pid, id);
        assertThat(active.path("lastFinishedAt").asLong()).isEqualTo(shifted);
        assertThat(active.path("finishAt").asLong()).isEqualTo(second.path("finishAt").asLong());
        assertThat(active.path("status").asText()).isEqualTo("UPGRADING");
        postData("/city/cancel", new CityCancelReq(requestId(), id), pid);
        JsonNode cancelled = buildingView(pid, id);
        assertThat(cancelled.path("lastFinishedAt").asLong()).isEqualTo(shifted);
        assertThat(cancelled.path("finishAt").isNull()).isTrue();
        assertThat(cancelled.path("level").asInt()).isEqualTo(completed.path("level").asInt());
        JsonNode nextJob = postData("/city/upgrade", new CityUpgradeReq(requestId(), "main_city", null, null), pid);
        long nextDue = nextJob.path("finishAt").asLong();
        ControlledClock.NOW.set(nextDue);
        JsonNode next = buildingView(pid, id);
        assertThat(next.path("lastFinishedAt").asLong()).isEqualTo(nextDue);
        assertThat(next.path("level").asInt()).isEqualTo(completed.path("level").asInt() + 1);
        assertThat(buildingView(pid, id)).isEqualTo(next);
    }

    private JsonNode loginAt(String device, long now) throws Exception {
        ControlledClock.NOW.set(now);
        return postData(LOGIN_URL, new PlayerInitReq(requestId(), device, "城建跨窗", now, ""), null);
    }

    private JsonNode postData(String path, Object request, String pid) throws Exception {
        JsonNode envelope = JsonUtils.readTree(postJson(path, request, pid));
        assertThat(envelope.path("code").asInt(-1)).as(path).isZero();
        return envelope.path("data");
    }

    private JsonNode buildingView(String pid, String id) throws Exception {
        JsonNode envelope = JsonUtils.readTree(getCityList(pid));
        assertThat(envelope.path("code").asInt(-1)).isZero();
        for (JsonNode row : envelope.path("data").path("buildings")) {
            if (id.equals(row.path("id").asText())) {
                return row;
            }
        }
        throw new AssertionError("missing building " + id);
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
