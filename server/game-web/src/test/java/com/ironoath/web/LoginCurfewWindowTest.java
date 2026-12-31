package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.ZonedDateTime;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.DayKey;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.pay.MinorPaymentPolicy;
import com.ironoath.web.security.AuthSessionService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

/** 登录时段拒绝不能提前消耗 B25 汇总窗口，也不能释放在途请求持有的幂等键。 */
@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
class LoginCurfewWindowTest {
    private static final long OPEN = ZonedDateTime.of(2026, 9, 18, 20, 0, 0, 0, DayKey.CALENDAR_ZONE)
            .toInstant().toEpochMilli();
    private static final long PREVIOUS = OPEN - 86_400_000L;
    private static final long DENIED = OPEN - 1L;
    private static final long CLOSE = OPEN + 3_600_000L;

    @TestConfiguration
    static class Clock {
        @Bean @Primary AtomicLong loginTime() { return new AtomicLong(OPEN); }
        @Bean @Primary ClockSource loginClock(AtomicLong time) { return time::get; }
    }

    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper mapper;
    @Autowired private AtomicLong time;
    @Autowired private ConfigRegistry configs;
    @MockBean private MinorPaymentPolicy age;
    @SpyBean private PlayerRepository players;
    @SpyBean private IdempotencyStore requests;
    @SpyBean private AuthSessionService sessions;
    private final String device = "curfew-" + UUID.randomUUID();
    private final String requestId = UUID.randomUUID().toString();

    private JsonNode login(String id, long now, int code) throws Exception {
        time.set(now);
        var req = new PlayerInitReq(id, device, "登录时段", now, "");
        var response = mvc.perform(post("/player/init").contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsBytes(req))).andExpect(status().isOk()).andReturn().getResponse();
        var body = mapper.readTree(response.getContentAsByteArray());
        assertThat(body.required("code").asInt()).isEqualTo(code);
        if (code != 0) assertThat(body.path("data").isNull() || body.path("data").isMissingNode()).isTrue();
        return body.path("data");
    }

    @Test
    void deniedLoginLeavesThePreviousWindowForTheSameRequestAtOpening() throws Exception {
        when(age.minorFlagOf(anyString())).thenReturn(true);
        var first = login(UUID.randomUUID().toString(), PREVIOUS, 0);
        login(requestId, DENIED, 15013);
        long stored = players.findByDeviceId(device).orElseThrow().lastLoginAt();
        var retry = login(requestId, OPEN, 0);
        assertThat(retry.required("playerId")).isEqualTo(first.required("playerId"));
        assertThat(retry.required("offlineReport").required("previousLoginAt").asLong()).isEqualTo(PREVIOUS);
        assertThat(stored).isEqualTo(PREVIOUS);
        assertThat(players.findByDeviceId(device).orElseThrow().lastLoginAt()).isEqualTo(OPEN);
        verify(requests).releaseClaim(argThat(claim -> requestId.equals(claim.requestId())));
        verify(sessions, never()).issue(anyString(), eq(DENIED));
    }

    @Test
    void deniedFirstLoginDoesNotCreateAnAccountOrAnOfflineWindow() throws Exception {
        when(age.minorFlagOf(anyString())).thenReturn(true);
        login(requestId, DENIED, 15013);
        var before = players.findByDeviceId(device);
        var retry = login(requestId, OPEN, 0);
        assertThat(before).isEmpty();
        assertThat(retry.required("offlineReport").required("previousLoginAt").isNull()).isTrue();
        assertThat(players.findByDeviceId(device).orElseThrow().createdAt()).isEqualTo(OPEN);
        verify(requests).releaseClaim(argThat(claim -> requestId.equals(claim.requestId())));
        verify(sessions, never()).issue(anyString(), eq(DENIED));
    }

    @Test
    void losingInsertRechecksTheActualWinnerBeforeTouchingItsLoginTime() throws Exception {
        String winnerId = "winner-" + UUID.randomUUID();
        when(age.minorFlagOf(anyString())).thenReturn(false);
        when(age.minorFlagOf(winnerId)).thenReturn(true);
        installWinner(winnerId, DENIED);
        login(requestId, DENIED, 15013);
        var stored = players.findByDeviceId(device).orElseThrow();
        var retry = login(requestId, OPEN, 0);
        assertThat(stored.playerId()).isEqualTo(winnerId);
        assertThat(stored.lastLoginAt()).isEqualTo(PREVIOUS);
        assertThat(retry.required("playerId").asText()).isEqualTo(winnerId);
        assertThat(retry.required("offlineReport").required("previousLoginAt").asLong()).isEqualTo(PREVIOUS);
        verify(requests).releaseClaim(argThat(claim -> requestId.equals(claim.requestId())));
        verify(sessions, never()).issue(anyString(), eq(DENIED));
    }

    @Test
    void duplicateBeforeInsertionCannotReleaseAnotherRequestsReservation() throws Exception {
        assertThat(requests.tryAcquire(requestId, DENIED, 60_000L)).isTrue();
        login(requestId, DENIED, 1002);
        assertThat(requests.tryAcquire(requestId, OPEN, 60_000L)).isFalse();
        assertThat(players.findByDeviceId(device)).isEmpty();
        verify(requests, never()).releaseClaim(any());
        verify(requests, never()).release(requestId);
    }

    @Test
    void deniedReplayOfExistingAccountKeepsTheOriginalReservation() throws Exception {
        when(age.minorFlagOf(anyString())).thenReturn(true);
        login(UUID.randomUUID().toString(), PREVIOUS, 0);
        assertThat(requests.tryAcquire(requestId, DENIED, 60_000L)).isTrue();
        login(requestId, DENIED, 15013);
        assertThat(requests.tryAcquire(requestId, OPEN, 60_000L)).isFalse();
        verify(requests, never()).releaseClaim(any());
        verify(requests, never()).release(requestId);
        assertThat(players.findByDeviceId(device).orElseThrow().lastLoginAt()).isEqualTo(PREVIOUS);
    }

    @Test
    void preflightCrossingClosingTimeMustStillReject() throws Exception {
        when(age.minorFlagOf(anyString())).thenReturn(true);
        doAnswer(call -> {
            Object acquired = call.callRealMethod();
            time.set(CLOSE);
            return acquired;
        }).when(requests).tryClaim(eq(requestId), anyLong(), anyLong());
        login(requestId, CLOSE - 1L, 15013);
        assertThat(players.findByDeviceId(device)).isEmpty();
        verify(sessions, never()).issue(anyString(), anyLong());
    }

    private void installWinner(String winnerId, long at) {
        // 首查无档，在插入前让另一请求先提交同设备的未成年账号。
        doAnswer(call -> {
            PlayerSave candidate = call.getArgument(0);
            var winner = PlayerSave.createNew(winnerId, device, "先到", 1, PREVIOUS, candidate.cityLevel(),
                    candidate.resources(), candidate.power(), null);
            assertThat(players.insertIfAbsent(winner)).isTrue();
            time.set(at);
            return call.callRealMethod();
        }).doCallRealMethod().when(players).insertIfAbsent(any(PlayerSave.class));
    }

    @Test
    void preflightCrossingOpeningUsesTheAdmittedInstantForANewAccount() throws Exception {
        when(age.minorFlagOf(anyString())).thenReturn(true);
        doAnswer(call -> {
            Object acquired = call.callRealMethod();
            time.set(OPEN);
            return acquired;
        }).when(requests).tryClaim(eq(requestId), anyLong(), anyLong());
        var first = login(requestId, DENIED, 0);
        var saved = players.findByDeviceId(device).orElseThrow();
        assertThat(first.required("serverNow").asLong()).isEqualTo(OPEN);
        assertThat(first.required("offlineReport").required("previousLoginAt").isNull()).isTrue();
        assertThat(saved.createdAt()).isEqualTo(OPEN);
        assertThat(saved.lastLoginAt()).isEqualTo(OPEN);
        verify(age).minorFlagOf(saved.playerId());
        verify(sessions).issue(saved.playerId(), OPEN);
    }

    @Test
    void ageLookupCrossingClosingTimeCannotConsumeAnExistingWindow() throws Exception {
        var first = login(UUID.randomUUID().toString(), PREVIOUS, 0);
        when(age.minorFlagOf(first.required("playerId").asText())).thenAnswer(call -> {
            time.set(CLOSE);
            return true;
        });
        login(requestId, CLOSE - 1, 15013);
        assertThat(players.findByDeviceId(device).orElseThrow().lastLoginAt()).isEqualTo(PREVIOUS);
        verify(sessions, never()).issue(anyString(), eq(CLOSE - 1));
    }

    @Test
    void losingInsertCrossingClosingTimeRechecksTheWinnerAtTheNewTime() throws Exception {
        when(age.minorFlagOf(anyString())).thenReturn(true);
        String winnerId = "winner-" + UUID.randomUUID();
        installWinner(winnerId, CLOSE);
        login(requestId, CLOSE - 1, 15013);
        assertThat(players.findByDeviceId(device).orElseThrow().lastLoginAt()).isEqualTo(PREVIOUS);
        verify(age).minorFlagOf(winnerId);
        verify(sessions, never()).issue(anyString(), anyLong());
    }

    @Test
    void denialCannotReleaseAReservationReacquiredAfterExpiry() throws Exception {
        long next = DENIED + configs.longParam("REQUEST_ID_TTL_SECONDS") * 1000L;
        when(age.minorFlagOf(anyString())).thenAnswer(call -> {
            time.set(next);
            assertThat(requests.tryClaim(requestId, next, 60_000L)).isPresent();
            return true;
        });
        login(requestId, DENIED, 15013);
        assertThat(requests.tryAcquire(requestId, next + 1, 60_000L)).isFalse();
        assertThat(players.findByDeviceId(device)).isEmpty();
    }

    @Test
    void unknownInsertOutcomeRetainsTheReservation() throws Exception {
        doAnswer(call -> {
            assertThat((boolean) call.callRealMethod()).isTrue();
            throw new BizException(ErrorCode.SYSTEM_ERROR, "模拟插入回执丢失");
        }).when(players).insertIfAbsent(any(PlayerSave.class));
        login(requestId, OPEN, ErrorCode.SYSTEM_ERROR.code());
        assertThat(players.findByDeviceId(device)).isPresent();
        assertThat(requests.tryAcquire(requestId, OPEN + 1, 60_000L)).isFalse();
        verify(sessions, never()).issue(anyString(), anyLong());
    }
}
