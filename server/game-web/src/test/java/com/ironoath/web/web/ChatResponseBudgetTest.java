package com.ironoath.web.web;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.BizException;
import com.ironoath.common.Result;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.dto.generated.ChatChannel;
import com.ironoath.web.dto.generated.ChatListResp;
import com.ironoath.web.dto.generated.ChatMessageView;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class ChatResponseBudgetTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private final ConfigRegistry configs = mock(ConfigRegistry.class);
    private final ChatResponseBudget budget = new ChatResponseBudget(mapper, configs);

    private static ChatMessageView row(String id) {
        return new ChatMessageView(id, ChatChannel.WORLD, "s", "星河", "路\"\\\n🚩", 99L);
    }

    private static Result<ChatListResp> page(boolean more, ChatMessageView... rows) {
        return Result.ok(new ChatListResp(List.of(rows), 200, more, 101L))
                .withTraceId("\\".repeat(64)).withServerNow(102L);
    }

    @Test
    void exactEnvelopeFitsAndOneByteLessKeepsNewestSuffix() throws Exception {
        var full = page(false, row("c"), row("b"), row("a"));
        long exact = mapper.writeValueAsBytes(full).length;
        when(configs.longParam("PERF_PAYLOAD_MAX_BYTES")).thenReturn(exact, exact - 1);
        assertThat(budget.fit(full, full.data())).isSameAs(full);
        assertThat(budget.fit(full, full.data())).isEqualTo(page(true, row("b"), row("a")));
    }

    @Test
    void keepsOriginalCursorSignalAndAllMetadataWhenItFits() {
        when(configs.longParam("PERF_PAYLOAD_MAX_BYTES")).thenReturn(20480L);
        var partial = page(true, row("b"), row("a"));
        var empty = page(false);
        assertThat(budget.fit(partial, partial.data())).isSameAs(partial);
        assertThat(budget.fit(empty, empty.data())).isSameAs(empty);
    }

    @Test
    void exactSuffixBoundaryUsesEscapedUtf8AndPreservesOrderForTies() throws Exception {
        var full = page(true, row("z"), row("x"), row("y"), row("a"));
        var target = page(true, row("y"), row("a"));
        long bytes = mapper.writeValueAsBytes(target).length;
        when(configs.longParam("PERF_PAYLOAD_MAX_BYTES")).thenReturn(bytes, bytes - 1);
        assertThat(budget.fit(full, full.data())).isEqualTo(target);
        assertThat(budget.fit(full, full.data())).isEqualTo(page(true, row("a")));
    }

    @Test
    void impossibleLegacyRowDoesNotBecomeAnEmptySuccess() throws Exception {
        var single = page(false, new ChatMessageView("a", ChatChannel.WORLD, "s", "甲", "雪", 99L));
        when(configs.longParam("PERF_PAYLOAD_MAX_BYTES")).thenReturn(mapper.writeValueAsBytes(single).length - 1L);
        assertThatThrownBy(() -> budget.fit(single, single.data())).isInstanceOf(BizException.class);
    }

    @Test
    void newMessageFitsWorstCaseEnvelopeButOneExtraByteDoesNot() throws Exception {
        var message = row("a");
        var envelope = Result.ok(new ChatListResp(List.of(message), 200, false, Long.MAX_VALUE))
                .withTraceId("\\".repeat(64)).withServerNow(Long.MAX_VALUE);
        long exact = mapper.writeValueAsBytes(envelope).length;
        when(configs.longParam("PERF_PAYLOAD_MAX_BYTES")).thenReturn(exact, exact - 1L);
        budget.requireReadable(message, 200);
        assertThatThrownBy(() -> budget.requireReadable(message, 200)).isInstanceOf(BizException.class);
    }
}
