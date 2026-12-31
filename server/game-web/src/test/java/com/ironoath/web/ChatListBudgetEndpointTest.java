package com.ironoath.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.Result;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.dto.generated.ChatChannel;
import com.ironoath.web.dto.generated.ChatListReq;
import com.ironoath.web.dto.generated.ChatListResp;
import com.ironoath.web.dto.generated.ChatMessageView;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.social.SocialStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 从原始 HTTP 响应体计量，覆盖消息以外的追踪头回显、时间和分页字段。 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class ChatListBudgetEndpointTest {
    private static final String TRACE = "a\\b\"".repeat(16);
    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper mapper;
    @Autowired private ConfigRegistry configs;
    @Autowired private SocialStore store;
    @Autowired private TimeService time;
    @Autowired private PlayerInitService init;
    private String viewer;
    private int cap;
    private int budget;
    private long now;

    @BeforeEach
    void setup() {
        store.clear();
        now = time.serverNow();
        viewer = init.init(new PlayerInitReq(UUID.randomUUID().toString(), "dev-" + UUID.randomUUID(),
                "明月", now, "")).playerId();
        cap = Math.toIntExact(configs.longParam("CHAT_LOCAL_HISTORY_MAX"));
        budget = Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"));
    }

    private ChatMessageView row(String id, String text) {
        return new ChatMessageView(id, ChatChannel.WORLD, viewer, "明月", text, now);
    }

    private void append(ChatMessageView row) {
        store.appendChat("WORLD", new SocialStore.ChatMessage(row.messageId(), row.channel().name(),
                row.senderId(), row.senderName(), row.content(), row.sentAt()), cap);
    }

    private int envelopeSize(ChatMessageView... rows) throws Exception {
        var page = new ChatListResp(List.of(rows), cap, false, now);
        return mapper.writeValueAsBytes(Result.ok(page).withTraceId(TRACE).withServerNow(now)).length;
    }

    private byte[] read(String before) throws Exception {
        return read(before, cap);
    }

    private byte[] read(String before, int limit) throws Exception {
        var req = new ChatListReq(ChatChannel.WORLD, null, before, limit);
        var response = mvc.perform(post("/chat/list").header("X-Player-Id", viewer)
                        .header("X-Trace-Id", TRACE).contentType(MediaType.APPLICATION_JSON)
                        .content(mapper.writeValueAsBytes(req)))
                .andExpect(status().isOk()).andReturn().getResponse();
        byte[] bytes = response.getContentAsByteArray();
        assertThat(bytes.length).isLessThanOrEqualTo(budget);
        assertThat(response.getHeader("X-Trace-Id")).isEqualTo(TRACE);
        assertThat(mapper.readTree(bytes).path("traceId").asText()).isEqualTo(TRACE);
        return bytes;
    }

    private void assertPage(byte[] body, boolean more, ChatMessageView... expected) throws Exception {
        JsonNode result = mapper.readTree(body);
        assertThat(result.required("code").intValue()).isZero();
        var page = mapper.treeToValue(result.required("data"), ChatListResp.class);
        assertThat(page.historyCap()).isEqualTo(cap);
        assertThat(page.hasMore()).isEqualTo(more);
        assertThat(page.messages()).containsExactly(expected);
    }

    @Test
    void exactBudgetReturnsAllRows() throws Exception {
        var older = row("z", "城门\"西\"\\路线\n🚩");
        var newer = row("a", "界".repeat(100));
        int padding = budget - envelopeSize(older, newer);
        newer = row("a", newer.content() + "x".repeat(padding));
        append(older);
        append(newer);
        var bytes = read(null);
        assertThat(bytes.length).isEqualTo(budget);
        assertPage(bytes, false, older, newer);
    }

    @Test
    void oneByteOverReturnsNewestContiguousSuffixAndCursorRecoversRest() throws Exception {
        var older = row("z", "行军\n🚩");
        var middle = row("b", "山\"\\雨");
        var newer = row("a", "月");
        int padding = budget + 1 - envelopeSize(older, middle, newer);
        older = row("z", older.content() + "x".repeat(padding));
        append(older);
        append(middle);
        append(newer);
        assertThat(envelopeSize(older, middle, newer)).isEqualTo(budget + 1);
        assertPage(read(null), true, middle, newer);
        assertPage(read(middle.messageId()), false, older);
        assertPage(read(older.messageId()), false);
    }

    @Test
    void blockedWindowsDoNotStrandTheOnlyOlderVisibleMessage() throws Exception {
        var older = row("z", "更早");
        var latest = row("a", "最新");
        store.block(viewer, "blocked");
        for (int i = 0; i < 8; i++) {
            if (i == 2) append(older);
            if (i == 5) append(latest);
            append(new ChatMessageView("hidden-" + i, ChatChannel.WORLD, "blocked", "白云", "屏蔽", now));
        }
        assertPage(read(null, 1), true, latest);
        assertPage(read(latest.messageId(), 1), false, older);
        assertPage(read(older.messageId(), 1), false);
    }

    @Test
    void oversizedLegacyRowsDoNotHideReadableHistoryOrChangeStorage() throws Exception {
        var older = row("z", "更早的消息");
        var newer = row("a", "日出");
        String huge = "风".repeat(budget / 3 + 1);
        append(row("first", huge));
        append(older);
        append(row("b", huge));
        append(newer);
        append(row("last", huge));
        var before = store.chat("WORLD", null, cap);
        assertPage(read(null, 1), true, newer);
        assertPage(read(newer.messageId(), 1), false, older);
        assertPage(read(older.messageId(), 1), false);
        assertThat(store.chat("WORLD", null, cap)).containsExactlyElementsOf(before);
    }

    @Test
    void legacyEscapedUnicodeFitsWithoutChangingContentOrCursor() throws Exception {
        var older = row("z", "更早");
        var escaped = row("b", "🚩".repeat(1800) + "\"\\\n\t借道");
        var newer = row("a", "最后");
        assertThat(envelopeSize(escaped)).isGreaterThan(budget);
        append(older);
        append(escaped);
        append(newer);
        assertPage(read(null), true, newer);
        assertPage(read(newer.messageId()), true, escaped);
        assertPage(read(escaped.messageId()), false, older);
    }

    @Test
    void onlyUnencodableHistoryStopsWithoutInventingACursor() throws Exception {
        append(row("first", "山".repeat(8000)));
        assertPage(read(null), false);
        assertThat(store.chat("WORLD", null, cap)).hasSize(1);
    }
}
