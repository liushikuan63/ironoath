package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import com.fasterxml.jackson.databind.JavaType;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.Result;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.controller.CityController;
import com.ironoath.web.dto.generated.BuildingView;
import com.ironoath.web.dto.generated.CityListResp;
import com.ironoath.web.dto.generated.CityPauseReq;
import com.ironoath.web.dto.generated.CityPauseResp;
import com.ironoath.web.dto.generated.CityResumeReq;
import com.ironoath.web.dto.generated.CityResumeResp;
import com.ironoath.web.dto.generated.CityUpgradeReq;
import com.ironoath.web.dto.generated.CityUpgradeResp;
import com.ironoath.web.dto.generated.PlayerInitReq;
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

/** Exercise the pause/resume HTTP contract and reconcile each response with the authoritative in-memory stores. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(CityPauseResumeHttpContractTest.ControlledClock.class)
class CityPauseResumeHttpContractTest {
    private static final long FIXED_NOW = 1_790_000_000_000L;
    private static final long PAUSED_FOR_MILLIS = 20_000L;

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
        ClockSource cityPauseResumeClock() {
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
    void httpPauseAndResumeKeepQueueAndResourcesAndReturnShiftedFinishTime() throws Exception {
        String playerId = newPlayer();
        CityUpgradeReq upgradeRequest = new CityUpgradeReq(requestId(), "lumber_camp", 1, 1);
        Exchange<CityUpgradeResp> upgrade = postJson(playerId, "/city/upgrade", upgradeRequest,
                CityUpgradeResp.class);
        Readback beforePause = readback(playerId);
        emit("upgrade", upgradeRequest, upgrade.responseJson(), beforePause);
        assertThat(upgrade.result().code()).isZero();
        assertThat(upgrade.result().data()).isNotNull();

        String buildingId = upgrade.result().data().buildingId();
        BuildingState buildingBeforePause = building(beforePause, buildingId);
        assertThat(buildingBeforePause.status()).isEqualTo("UPGRADING");
        assertThat(beforePause.queue().used()).isEqualTo(1);
        long originalFinishAt = buildingBeforePause.finishAt();
        long originalRemainingSeconds = Math.max(0L,
                (originalFinishAt - ControlledClock.NOW.get() + 999L) / 1000L);

        CityPauseReq pauseRequest = new CityPauseReq(requestId(), buildingId);
        Exchange<CityPauseResp> pause = postJson(playerId, "/city/pause", pauseRequest, CityPauseResp.class);
        Readback paused = readback(playerId);
        emit("pause", pauseRequest, pause.responseJson(), paused);
        assertThat(pause.result().code()).isZero();
        assertThat(pause.result().data()).isNotNull();
        assertThat(pause.result().data().status()).isEqualTo("PAUSED");
        assertThat(pause.result().data().remainingSeconds()).isZero();
        assertThat(paused.apiResources()).isEqualTo(beforePause.apiResources());
        assertThat(paused.storedResources()).isEqualTo(beforePause.storedResources());
        assertThat(paused.queue()).isEqualTo(beforePause.queue());
        assertThat(building(paused, buildingId).status()).isEqualTo("PAUSED");
        assertThat(building(paused, buildingId).finishAt()).isEqualTo(originalFinishAt);

        ControlledClock.NOW.addAndGet(PAUSED_FOR_MILLIS);
        CityResumeReq resumeRequest = new CityResumeReq(requestId(), buildingId);
        Exchange<CityResumeResp> resume = postJson(playerId, "/city/resume", resumeRequest,
                CityResumeResp.class);
        Readback resumed = readback(playerId);
        emit("resume", resumeRequest, resume.responseJson(), resumed);
        assertThat(resume.result().code()).isZero();
        assertThat(resume.result().data()).isNotNull();
        assertThat(resume.result().data().status()).isEqualTo("UPGRADING");
        assertThat(resume.result().data().finishAt()).isEqualTo(originalFinishAt + PAUSED_FOR_MILLIS);
        assertThat(resume.result().data().remainingSeconds()).isEqualTo(originalRemainingSeconds);
        assertThat(resumed.queue()).isEqualTo(beforePause.queue());
        assertThat(building(resumed, buildingId).status()).isEqualTo("UPGRADING");
        assertThat(building(resumed, buildingId).finishAt()).isEqualTo(resume.result().data().finishAt());
    }

    @Test
    void loginAcrossUpgradeExposesScheduledCompletionAfterLazySettlement() throws Exception {
        String device = "device-" + UUID.randomUUID();
        var first = playerInitService.init(new PlayerInitReq(requestId(), device, "跨到期", FIXED_NOW, ""));
        String playerId = first.playerId();
        ControlledClock.NOW.addAndGet(1_000L);
        var upgrade = postJson(playerId, "/city/upgrade", new CityUpgradeReq(requestId(), "lumber_camp", 1, 1),
                CityUpgradeResp.class).result();
        assertThat(upgrade.code()).isZero();
        String id = upgrade.data().buildingId();
        long finish = upgrade.data().finishAt();
        ControlledClock.NOW.set(finish - 1);
        BuildingState pending = building(readback(playerId), id);
        assertThat(pending.status()).isEqualTo("UPGRADING");
        assertThat(pending.finishAt()).isEqualTo(finish);

        ControlledClock.NOW.set(FIXED_NOW + 601_000L);
        var login = playerInitService.init(new PlayerInitReq(requestId(), device, "跨到期", ControlledClock.NOW.get(), ""));
        assertThat(login.playerId()).isEqualTo(playerId);
        assertThat(login.offlineReport().previousLoginAt()).isEqualTo(FIXED_NOW);
        Readback settled = readback(playerId);
        assertThat(settled.queue().used()).isZero();
        BuildingState done = building(settled, id);
        assertThat(done.status()).isEqualTo("IDLE");
        assertThat(done.level()).isEqualTo(pending.level() + 1);
        assertThat(done.finishAt()).isNull();
        assertThat(done.lastFinishedAt()).isEqualTo(finish);

        ControlledClock.NOW.addAndGet(601_000L);
        var next = playerInitService.init(new PlayerInitReq(requestId(), device, "跨到期", ControlledClock.NOW.get(), ""));
        assertThat(next.offlineReport().previousLoginAt()).isEqualTo(FIXED_NOW + 601_000L);
        assertThat(building(readback(playerId), id).lastFinishedAt()).isEqualTo(finish);
    }

    private String newPlayer() {
        return playerInitService.init(new PlayerInitReq(requestId(), "device-" + UUID.randomUUID(),
                "暂停恢复HTTP合同测试", FIXED_NOW, "")).playerId();
    }

    private <T> Exchange<T> postJson(String playerId, String path, Object request, Class<T> dataType)
            throws Exception {
        var mvcResult = mvc.perform(post(path)
                        .header(CityController.PLAYER_HEADER, playerId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsBytes(request)))
                .andExpect(status().isOk())
                .andReturn();
        String responseJson = mvcResult.getResponse().getContentAsString();
        System.out.println("CITY_PAUSE_RESUME_HTTP_EXCHANGE " + JsonUtils.toJson(
                new RawExchange(path, request, mvcResult.getResponse().getStatus(), responseJson)));
        JavaType responseType = objectMapper.getTypeFactory()
                .constructParametricType(Result.class, dataType);
        return new Exchange<>(request, responseJson, objectMapper.readValue(responseJson, responseType));
    }

    private Readback readback(String playerId) throws Exception {
        var mvcResult = mvc.perform(get("/city/list")
                        .header(CityController.PLAYER_HEADER, playerId))
                .andExpect(status().isOk())
                .andReturn();
        String responseJson = mvcResult.getResponse().getContentAsString();
        JavaType responseType = objectMapper.getTypeFactory()
                .constructParametricType(Result.class, CityListResp.class);
        Result<CityListResp> result = objectMapper.readValue(responseJson, responseType);
        System.out.println("CITY_PAUSE_RESUME_HTTP_READBACK " + JsonUtils.toJson(
                new RawReadback("/city/list", mvcResult.getResponse().getStatus(), responseJson)));
        assertThat(result.code()).isZero();

        var player = players.findByPlayerId(playerId).orElseThrow();
        CityState city = cities.findByPlayerId(playerId).orElseThrow();
        Map<String, Long> apiResources = new LinkedHashMap<>();
        Map<String, Long> storedResources = new LinkedHashMap<>();
        result.data().resources().forEach((type, state) -> {
            apiResources.put(type.name(), state.current());
            storedResources.put(type.name(), player.resource(type.name()).current());
        });
        List<BuildingState> apiBuildings = result.data().buildings().stream()
                .map(CityPauseResumeHttpContractTest::buildingState)
                .sorted(Comparator.comparing(BuildingState::id)).toList();
        List<BuildingState> storedBuildings = city.buildings().stream()
                .map(building -> new BuildingState(building.instanceId(), building.configId(), building.gridX(),
                        building.gridY(), building.level(), building.status().name(), building.upgradeFinishAt(),
                        building.lastFinishedAt() == 0 ? null : building.lastFinishedAt()))
                .sorted(Comparator.comparing(BuildingState::id)).toList();
        var queues = result.data().queues();
        QueueSnapshot queue = new QueueSnapshot(queues.used(), queues.available(), queues.max());
        assertThat(apiResources).isEqualTo(storedResources);
        assertThat(apiBuildings).isEqualTo(storedBuildings);
        assertThat(queue.used()).isEqualTo(city.usedQueues());
        return new Readback(responseJson, apiResources, storedResources,
                apiBuildings, storedBuildings, queue);
    }

    private static BuildingState buildingState(BuildingView building) {
        return new BuildingState(building.id(), building.configId(), building.gridX(), building.gridY(),
                building.level(), building.status().toString(), building.finishAt(), building.lastFinishedAt());
    }

    private static BuildingState building(Readback readback, String buildingId) {
        return readback.apiBuildings().stream().filter(building -> building.id().equals(buildingId))
                .findFirst().orElseThrow();
    }

    private static String requestId() {
        return "pause-resume-" + UUID.randomUUID();
    }

    private static void emit(String stage, Object request, String responseJson, Readback readback) {
        System.out.println("CITY_PAUSE_RESUME_HTTP_STAGE " + JsonUtils.toJson(
                new StageEvidence("test", "in-memory-repositories", stage, request,
                        responseJson, readback)));
    }

    private record RawExchange(String path, Object request, int httpStatus, String responseJson) { }
    private record RawReadback(String path, int httpStatus, String responseJson) { }
    private record Exchange<T>(Object request, String responseJson, Result<T> result) { }
    private record BuildingState(String id, String configId, int gridX, int gridY,
                                 int level, String status, Long finishAt, Long lastFinishedAt) { }
    private record QueueSnapshot(int used, int available, int max) { }
    private record Readback(String responseJson, Map<String, Long> apiResources,
                            Map<String, Long> storedResources, List<BuildingState> apiBuildings,
                            List<BuildingState> storedBuildings, QueueSnapshot queue) { }
    private record StageEvidence(String profile, String backingStore, String stage, Object request,
                                 String responseJson, Readback readback) { }
}