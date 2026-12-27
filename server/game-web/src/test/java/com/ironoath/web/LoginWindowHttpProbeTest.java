package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.web.config.ClockSource;
import com.ironoath.web.dto.generated.PlayerInitReq;
import org.junit.jupiter.api.Test;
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

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@Import(LoginWindowHttpProbeTest.Clock.class)
class LoginWindowHttpProbeTest {
    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper mapper;
    @SpyBean private PlayerRepository players;
    private final String device = "window-" + UUID.randomUUID();
    private static final long BASE = 1_790_000_000_000L;

    @TestConfiguration
    static class Clock {
        static final AtomicLong NOW = new AtomicLong(BASE);
        @Bean @Primary ClockSource loginClock() { return NOW::get; }
    }

    private JsonNode login() throws Exception {
        var req = new PlayerInitReq(UUID.randomUUID().toString(), device, "登录校验", BASE, "");
        var response = mvc.perform(post("/player/init").contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsBytes(req))).andExpect(status().isOk()).andReturn().getResponse();
        var body = mapper.readTree(response.getContentAsByteArray());
        assertThat(body.path("code").asInt(-1)).isZero();
        return body.required("data");
    }

    @Test
    void simultaneousLoginsDoNotGetTheSameHourTwice() throws Exception {
        Clock.NOW.set(BASE);
        var initial = login();
        assertThat(initial.required("offlineReport").required("previousLoginAt").isNull()).isTrue();
        long now = BASE + 3_600_000L;
        Clock.NOW.set(now);
        var afterRead = new CyclicBarrier(2);
        // Make a split lookup and update expose the same old save to both requests.
        doAnswer(call -> {
            Object snapshot = call.callRealMethod();
            afterRead.await(10, TimeUnit.SECONDS);
            return snapshot;
        }).when(players).findByDeviceId(device);
        var start = new CyclicBarrier(2);
        Callable<JsonNode> request = () -> {
            start.await(10, TimeUnit.SECONDS);
            return login();
        };
        var pool = Executors.newFixedThreadPool(2);
        try {
            var responses = pool.invokeAll(List.of(request, request), 25, TimeUnit.SECONDS);
            var first = responses.get(0).get();
            var second = responses.get(1).get();
            for (var reply : List.of(first, second)) {
                assertThat(reply.required("playerId")).isEqualTo(initial.required("playerId"));
                assertThat(reply.required("serverNow").asLong()).isEqualTo(now);
                assertThat(reply.required("profile").required("lastLoginAt").asLong()).isEqualTo(now);
            }
            long a = first.required("offlineReport").required("previousLoginAt").asLong();
            long b = second.required("offlineReport").required("previousLoginAt").asLong();
            System.out.printf("LOGIN_WINDOW HTTP=3 prior=[%d,%d] now=%d%n", a, b, now);
            assertThat(List.of(a, b)).containsExactlyInAnyOrder(BASE, now);
        } finally {
            pool.shutdownNow();
        }
    }
}
