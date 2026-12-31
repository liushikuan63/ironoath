package com.ironoath.web.web;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.util.RawValue;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.Result;
import com.ironoath.common.log.TraceContext;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.dto.generated.ChatListResp;
import com.ironoath.web.dto.generated.ChatMessageView;
import com.ironoath.web.filter.TraceIdFilter;
import org.springframework.stereotype.Component;

import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.function.Predicate;

/** B16 的字节上限作用于补齐 traceId 和时间后的整个 JSON。B22 的条数上限仍用于历史保留。 */
@Component
public final class ChatResponseBudget {
    private final ObjectMapper mapper;
    private final ConfigRegistry configs;

    public ChatResponseBudget(ObjectMapper mapper, ConfigRegistry configs) {
        this.mapper = mapper;
        this.configs = configs;
    }

    /**
     * 新消息必须能被最小历史页完整读回，否则可能堵住双方游标。按实际 JSON 转义计量。
     * 预留最长时间戳和 HTTP 头可用字符的最大转义开销。单条列表比发送回执多出列表和分页字段。
     */
    public void requireReadable(ChatMessageView message, int historyCap) {
        var page = new ChatListResp(List.of(message), historyCap, false, Long.MAX_VALUE);
        var envelope = Result.ok(page).withTraceId("\\".repeat(TraceIdFilter.MAX_TRACE_ID_LENGTH))
                .withServerNow(Long.MAX_VALUE);
        if (bytes(envelope) > configs.longParam("PERF_PAYLOAD_MAX_BYTES")) {
            throw new BizException(ErrorCode.SOCIAL_CHAT_CONTENT_INVALID, "消息太长，请分开发送");
        }
    }

    /**
     * 历史单条按当前信封判定。空数组换成单条只增加该对象的 JSON 字节。
     * 用终页的 false 预留游标结束位。正文不能截断或替换，超限行保留在存储中。
     */
    public Predicate<ChatMessageView> readableRows(int historyCap, long now) {
        var empty = new ChatListResp(List.of(), historyCap, false, now);
        var envelope = Result.ok(empty).withTraceId(TraceContext.traceId()).withServerNow(now);
        long remaining = configs.longParam("PERF_PAYLOAD_MAX_BYTES") - bytes(envelope);
        return message -> {
            if (bytes(message) <= remaining) return true;
            RawValue compact = utf8Json(message);
            return compact != null && bytes(compact) <= remaining;
        };
    }

    Result<?> fit(Result<?> envelope, ChatListResp page) {
        long budget = configs.longParam("PERF_PAYLOAD_MAX_BYTES");
        if (bytes(envelope) <= budget) {
            return envelope;
        }

        // 服务端按时间升序返回。只取连续后缀，客户端用其首条 ID 续拉，不能改序、截正文或跳过中间项。
        int size = page.messages().size();
        int low = 1;
        int high = size - 1;
        Result<?> best = null;
        while (low <= high) {
            int count = low + (high - low) / 2;
            var suffix = page.messages().subList(size - count, size);
            var smaller = new ChatListResp(suffix, page.historyCap(), true, page.serverNow());
            var candidate = new Result<>(envelope.code(), envelope.msg(), smaller, envelope.traceId(),
                    envelope.serverNow(), envelope.detail());
            if (bytes(candidate) <= budget) {
                best = candidate;
                low = count + 1;
            } else {
                high = count - 1;
            }
        }
        if (best != null) return best;

        // 部分旧消息只有写成两段代理对转义才超限。仅在默认编码连一条都装不下时，
        // 用同一 mapper 生成的完整 JSON 直写 UTF-8。仍须以最终信封的实际字节数复核。
        if (size > 0) {
            var single = new ChatListResp(page.messages().subList(size - 1, size), page.historyCap(),
                    size > 1 || page.hasMore(), page.serverNow());
            RawValue compact = utf8Json(single);
            if (compact != null) {
                var candidate = new Result<>(envelope.code(), envelope.msg(), compact, envelope.traceId(),
                        envelope.serverNow(), envelope.detail());
                if (bytes(candidate) <= budget) return candidate;
            }
        }
        throw new BizException(ErrorCode.SYSTEM_ERROR, "聊天记录无法在响应预算内完整返回");
    }

    /** 只接受 Jackson 序列化结果，绝不拼接用户文本，也不替换无效代理对。 */
    private RawValue utf8Json(Object value) {
        try {
            String json = mapper.writeValueAsString(value);
            return StandardCharsets.UTF_8.newEncoder().canEncode(json) ? new RawValue(json) : null;
        } catch (JsonProcessingException e) {
            throw new UncheckedIOException("聊天响应序列化失败", e);
        }
    }

    private int bytes(Object value) {
        try {
            return mapper.writeValueAsBytes(value).length;
        } catch (JsonProcessingException e) {
            throw new UncheckedIOException("聊天响应序列化失败", e);
        }
    }
}
