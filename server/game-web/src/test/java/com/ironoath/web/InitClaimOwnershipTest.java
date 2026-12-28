package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.ReportReason;
import com.ironoath.web.dto.generated.ReportReq;
import com.ironoath.web.service.ResourceRateService;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** B01 初始化与 B22 举报共享请求号时，只有本次成功占号的调用才有权在写前失败后释放。 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(InitClaimOwnershipTest.Clock.class)
class InitClaimOwnershipTest {
    private static final long START = 1_790_000_000_000L;

    @TestConfiguration(proxyBeanMethods = false)
    static class Clock {
        private volatile long now = START;
        @Bean @Primary ClockSource initClock() { return () -> now; }
    }

    @Autowired private Clock clock;
    @SpyBean private ResourceRateService rates;
    @Autowired private MockMvc mvc;
    @Autowired private SocialStore social;
    @SpyBean private PlayerRepository players;

    @BeforeEach
    void resetClock() {
        clock.now = START;
    }

    @Test
    void missingDeviceCannotReleaseAcceptedReport() throws Exception {
        String reporter = playerId(init(newAccount()));
        String target = playerId(init(newAccount()));
        PlayerInitReq stranger = newAccount();
        ReportReq request = new ReportReq(stranger.requestId(), target, null, ReportReason.SPAM, null);

        String receipt = expect(report(reporter, request), 0).required("data").required("reportId").textValue();
        assertThat(receipt).isNotBlank();
        assertThat(social.reportCount(reporter, target, 0L)).isOne();
        expect(init(stranger), ErrorCode.REQUEST_DUPLICATED.code());
        assertThat(players.findByDeviceId(stranger.deviceId())).isEmpty();

        expect(report(reporter, request), ErrorCode.REQUEST_DUPLICATED.code());
        assertThat(social.reportCount(reporter, target, 0L)).isOne();
        assertThat(social.reportsSince(0L, 10)).extracting(SocialStore.ReportRecord::reportId)
                .contains(receipt);
    }

    @Test
    void duplicateInitsCannotReleaseInFlightClaim() throws Exception {
        PlayerInitReq request = newAccount();
        int initialSize = ((InMemoryPlayerStore) players).size();
        var emptyRead = new CountDownLatch(1);
        var continueInsert = new CountDownLatch(1);
        // 在第一次查空后挂起 A，避开内存仓储 insertIfAbsent 的同步区。
        onFirstLookup(request.deviceId(), call -> {
            Object snapshot = call.callRealMethod();
            assertThat(snapshot).isEqualTo(Optional.empty());
            emptyRead.countDown();
            assertThat(continueInsert.await(20, TimeUnit.SECONDS)).as("等待放行 A").isTrue();
            return snapshot;
        });

        var pool = Executors.newFixedThreadPool(2);
        try {
            var owner = pool.submit(() -> init(request));
            assertThat(emptyRead.await(10, TimeUnit.SECONDS)).as("A 已占号并读到空档").isTrue();
            // B 返回后再发 C。若 B 误删了 A 的占用，C 会提前建档并返回成功。
            for (String attempt : List.of("B", "C")) {
                var contender = pool.submit(() -> init(request));
                expect(contender.get(5, TimeUnit.SECONDS), ErrorCode.REQUEST_DUPLICATED.code());
                assertThat(players.findByDeviceId(request.deviceId())).as("%s 返回时仍未建档", attempt).isEmpty();
            }
            assertThat(owner.isDone()).as("放行前 A 仍在等待").isFalse();
            continueInsert.countDown();
            String created = playerId(owner.get(10, TimeUnit.SECONDS));
            assertThat(playerId(init(request))).isEqualTo(created);
            assertThat(players.findByDeviceId(request.deviceId()).orElseThrow().playerId()).isEqualTo(created);
            assertThat(((InMemoryPlayerStore) players).size()).isEqualTo(initialSize + 1);
        } finally {
            continueInsert.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(5, TimeUnit.SECONDS)).as("初始化工作线程已退出").isTrue();
        }
    }

    @Test
    void firstLookupFailureBeforeWriteAllowsImmediateSameIdRetry() throws Exception {
        PlayerInitReq request = newAccount();
        var failure = new IllegalStateException("injected before initial player lookup");
        onFirstLookup(request.deviceId(), call -> { throw failure; });

        expectFailure(init(request), failure);
        assertThat(players.findByDeviceId(request.deviceId())).isEmpty();

        String created = playerId(init(request));
        assertThat(players.findByDeviceId(request.deviceId()).orElseThrow().playerId()).isEqualTo(created);
        assertThat(playerId(init(request))).isEqualTo(created);
    }

    @Test
    void preparationFailureCanRetryWithoutWaitingForExpiry() throws Exception {
        var request = newAccount();
        var failure = new IllegalStateException("initial rates unavailable");
        doThrow(failure).doCallRealMethod().when(rates).compute(any(), any(), isNull());
        expectFailure(init(request), failure);
        assertThat(players.findByDeviceId(request.deviceId())).isEmpty();
        String created = playerId(init(request));
        assertThat(playerId(init(request))).isEqualTo(created);
    }

    @Test
    void lostInsertAcknowledgementKeepsClaimForInsertedPlayer() throws Exception {
        var request = newAccount();
        int size = ((InMemoryPlayerStore) players).size();
        var failure = new IllegalStateException("lost insert acknowledgement");
        doAnswer(call -> {
            assertThat((boolean) call.callRealMethod()).isTrue();
            throw failure;
        }).doCallRealMethod().when(players).insertIfAbsent(any(PlayerSave.class));
        expectFailure(init(request), failure);
        var stored = players.findByDeviceId(request.deviceId()).orElseThrow();
        assertOtherDeviceRejected(request);
        assertThat(playerId(init(request))).isEqualTo(stored.playerId());
        assertThat(((InMemoryPlayerStore) players).size()).isEqualTo(size + 1);
    }

    @Test
    void failedLoginReplyPreservesBothClaimAndAdvancedLoginWindow() throws Exception {
        var fresh = newAccount();
        String id = playerId(init(fresh));
        var login = new PlayerInitReq("login-" + UUID.randomUUID(), fresh.deviceId(),
                fresh.nickName(), START, "");
        var failure = new IllegalStateException("lost login acknowledgement");
        long loginAt = START + 3_600_000L;
        clock.now = loginAt;
        onLoginWrite(login.deviceId(), call -> {
            assertThat(call.callRealMethod()).isInstanceOf(Optional.class);
            throw failure;
        });
        expectFailure(init(login), failure);
        assertThat(players.findByDeviceId(login.deviceId()).orElseThrow().lastLoginAt()).isEqualTo(loginAt);
        assertOtherDeviceRejected(login);
        clock.now = loginAt + 10_000L;
        var replay = expect(init(login), 0).required("data");
        assertThat(replay.required("playerId").textValue()).isEqualTo(id);
        assertThat(replay.required("offlineReport").required("previousLoginAt").asLong()).isEqualTo(loginAt);
        assertThat(replay.required("profile").required("lastLoginAt").asLong()).isEqualTo(clock.now);
        assertThat(players.findByDeviceId(login.deviceId()).orElseThrow().lastLoginAt()).isEqualTo(clock.now);
    }

    @Test
    void unconfirmedLoginOutcomeKeepsClaimAndOriginalFailure() throws Exception {
        var fresh = newAccount();
        playerId(init(fresh));
        var request = new PlayerInitReq("login-" + UUID.randomUUID(), fresh.deviceId(),
                fresh.nickName(), START, "");
        var failure = new IllegalStateException("unknown login outcome");
        // 已进入可能写入的仓储调用。即使没有收到结果，也不能让其他设备复用这次占用。
        onLoginWrite(request.deviceId(), call -> { throw failure; });
        expectFailure(init(request), failure);
        assertOtherDeviceRejected(request);
    }

    private void assertOtherDeviceRejected(PlayerInitReq owner) throws Exception {
        var other = new PlayerInitReq(owner.requestId(), "dev-" + UUID.randomUUID(),
                owner.nickName(), START, "");
        expect(init(other), ErrorCode.REQUEST_DUPLICATED.code());
        assertThat(players.findByDeviceId(other.deviceId())).isEmpty();
    }

    private static void expectFailure(MvcResult response, Exception failure) throws Exception {
        assertThat(response.getResolvedException()).isSameAs(failure);
        expect(response, ErrorCode.SYSTEM_ERROR.code());
    }

    private void onFirstLookup(String deviceId, Answer<?> answer) {
        doAnswer(answer).doCallRealMethod().when(players).findByDeviceId(deviceId);
    }

    private void onLoginWrite(String deviceId, Answer<?> answer) {
        doAnswer(answer).doCallRealMethod().when(players)
                .findAndTouchLoginByDeviceId(eq(deviceId), anyLong());
    }

    private static PlayerInitReq newAccount() {
        return new PlayerInitReq("req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(),
                "登录校验", START, "");
    }

    private MvcResult init(PlayerInitReq request) throws Exception {
        return mvc.perform(post("/player/init").contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(request))).andReturn();
    }

    private MvcResult report(String reporter, ReportReq request) throws Exception {
        return mvc.perform(post("/social/report").header("X-Player-Id", reporter)
                .contentType(MediaType.APPLICATION_JSON).content(JsonUtils.toJson(request))).andReturn();
    }

    private static String playerId(MvcResult result) throws Exception {
        String id = expect(result, 0).required("data").required("playerId").textValue();
        assertThat(id).isNotBlank();
        return id;
    }

    private static JsonNode expect(MvcResult result, int code) throws Exception {
        var response = result.getResponse();
        assertThat(response.getStatus()).isEqualTo(code == ErrorCode.SYSTEM_ERROR.code() ? 500 : 200);
        var body = JsonUtils.readTree(response.getContentAsString(StandardCharsets.UTF_8));
        assertThat(body.required("code").asInt(-1)).as("%s 业务码", result.getRequest().getRequestURI())
                .isEqualTo(code);
        return body;
    }
}
