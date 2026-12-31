package com.ironoath.web;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertAll;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.ReportReason;
import com.ironoath.web.dto.generated.ReportReq;
import com.ironoath.web.security.ContentSecurityClient;
import com.ironoath.web.security.ContentSecurityClient.Scene;
import com.ironoath.web.security.ContentSecurityClient.Verdict;
import com.ironoath.web.service.ResourceRateService;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.social.SocialStore.ReportRecord;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** A 在写前停留到去重窗口结束。B 已经用同号举报成功，此时 A 的失败不能释放 B 的占用。 */
@SpringBootTest(properties = {"ironoath.storage=memory", "WECHAT_APP_ID=", "WECHAT_APP_SECRET="})
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Import(ClaimBoundaryTest.Clock.class)
class ClaimBoundaryTest {
    private static final long START = 1_790_000_000_000L;

    @TestConfiguration(proxyBeanMethods = false)
    static class Clock {
        private volatile long now = START;
        @Bean @Primary ClockSource boundaryClock() { return () -> now; }
    }

    @Autowired private Clock clock;
    @Autowired private ConfigRegistry configs;
    @Autowired private MockMvc mvc;
    @Autowired private PlayerRepository players;
    @Autowired private SocialStore social;
    @MockBean private ContentSecurityClient security;
    @SpyBean private ResourceRateService rates;

    private final CountDownLatch blocked = new CountDownLatch(1);
    private final CountDownLatch resume = new CountDownLatch(1);
    private final String key = "req-" + UUID.randomUUID();
    private String reporter;
    private ReportReq request;

    @BeforeEach
    void setUp() throws Exception {
        clock.now = START;
        social.clear();
        reporter = newPlayer("");
        String target = newPlayer("");
        request = new ReportReq(key, target, null, ReportReason.SPAM, null);
    }

    @Test
    void lateContentRejectionCannotReleaseRenewedReport() throws Exception {
        when(security.check(anyString(), eq(Scene.PROFILE), anyString())).thenReturn(Verdict.ALLOWED);
        String firstReporter = newPlayer("wx-code-" + UUID.randomUUID());
        String detail = "等待送检结果";
        var first = new ReportReq(key, request.targetPlayerId(), null, ReportReason.ABUSE, detail);
        when(security.check(anyString(), eq(Scene.SOCIAL_LOG), eq(detail))).thenAnswer(call -> {
            assertThat(call.<String>getArgument(0)).isNotBlank();
            waitForRenewal();
            return Verdict.RISKY;
        });

        Outcome outcome = renewWhileBlocked(() -> report(firstReporter, first));
        expect(outcome.failure(), ErrorCode.SOCIAL_CHAT_CONTENT_INVALID.code());
        assertThat(outcome.failure().getResolvedException()).isInstanceOfSatisfying(BizException.class,
                failure -> assertThat(failure.detail()).contains("举报说明"));
        assertThat(social.reportCount(firstReporter, request.targetPlayerId(), 0L)).isZero();
        assertReportStillOwned(outcome.accepted());
    }

    @Test
    void lateNewPlayerPreparationFailureCannotReleaseRenewedReport() throws Exception {
        var first = new PlayerInitReq(key, "dev-" + UUID.randomUUID(), "建档测试", START, "");
        var failure = new IllegalStateException("initial rates unavailable");
        doAnswer(call -> {
            waitForRenewal();
            throw failure;
        }).doCallRealMethod().when(rates).compute(any(), any(), isNull());

        Outcome outcome = renewWhileBlocked(() -> init(first));
        expect(outcome.failure(), ErrorCode.SYSTEM_ERROR.code());
        assertThat(outcome.failure().getResolvedException()).isSameAs(failure);
        assertThat(players.findByDeviceId(first.deviceId())).isEmpty();
        assertReportStillOwned(outcome.accepted());
    }

    private void waitForRenewal() throws InterruptedException {
        blocked.countDown();
        assertThat(resume.await(30, SECONDS)).as("等待 B 续占并确认留痕").isTrue();
    }

    private record Outcome(MvcResult failure, ReportRecord accepted) {}

    private Outcome renewWhileBlocked(Callable<MvcResult> first) throws Exception {
        long expiry = START + configs.longParam("REQUEST_ID_TTL_SECONDS") * 1000L;
        var pool = Executors.newFixedThreadPool(2);
        try {
            var inFlight = pool.submit(first);
            assertThat(blocked.await(10, SECONDS)).as("A 已在写前阻塞").isTrue();
            clock.now = expiry - 1;
            expect(pool.submit(() -> report(reporter, request)).get(5, SECONDS),
                    ErrorCode.REQUEST_DUPLICATED.code());
            assertThat(social.reportTotalSince(0L)).isZero();

            clock.now = expiry;
            var accepted = pool.submit(() -> report(reporter, request)).get(5, SECONDS);
            var receipt = expect(accepted, 0).required("data");
            assertThat(receipt.required("serverNow").asLong()).isEqualTo(expiry);
            String id = receipt.required("reportId").textValue();
            assertThat(id).isNotBlank();
            var row = new ReportRecord(id, reporter, request.targetPlayerId(), null,
                    request.reason().name(), "", expiry);
            assertThat(social.reportsSince(0L, 2)).containsExactly(row);
            assertThat(inFlight.isDone()).as("B 已落账，A 仍在等待").isFalse();
            resume.countDown();
            return new Outcome(inFlight.get(10, SECONDS), row);
        } finally {
            resume.countDown();
            pool.shutdownNow();
            assertThat(pool.awaitTermination(5, SECONDS)).as("两条请求线程都已退出").isTrue();
        }
    }

    private void assertReportStillOwned(ReportRecord accepted) throws Exception {
        var replay = report(reporter, request);
        assertAll("A 失败后 B 的同号重放仍应被拒绝且仅保留原留痕",
                () -> expect(replay, ErrorCode.REQUEST_DUPLICATED.code()),
                () -> assertThat(social.reportTotalSince(0L)).isOne(),
                () -> assertThat(social.reportsSince(0L, 2)).containsExactly(accepted));
    }

    private String newPlayer(String code) throws Exception {
        var fresh = new PlayerInitReq("req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(),
                "占号测试", START, code);
        String id = expect(init(fresh), 0).required("data").required("playerId").textValue();
        assertThat(id).isNotBlank();
        return id;
    }

    private MvcResult init(PlayerInitReq body) throws Exception {
        return mvc.perform(post("/player/init").contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(body))).andReturn();
    }

    private MvcResult report(String playerId, ReportReq body) throws Exception {
        return mvc.perform(post("/social/report").header("X-Player-Id", playerId)
                .contentType(MediaType.APPLICATION_JSON).content(JsonUtils.toJson(body))).andReturn();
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
