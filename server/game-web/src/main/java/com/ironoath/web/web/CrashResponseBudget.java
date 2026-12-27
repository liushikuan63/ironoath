package com.ironoath.web.web;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.Result;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.dto.generated.CrashDetailResp;
import com.ironoath.web.dto.generated.CrashListItem;
import com.ironoath.web.dto.generated.CrashListResp;
import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Component;

import java.io.UncheckedIOException;
import java.util.List;

/**
 * 开发者工具从最近一页按版本筛查崩溃。不能靠少返回几行缩小响应，
 * 否则排在后面的产品崩溃会被漏掉。索引只压摘要，详情按原记录分段取回完整堆栈。
 */
@Component
public final class CrashResponseBudget {
    private final ObjectMapper mapper;
    private final ConfigRegistry configs;

    public CrashResponseBudget(ObjectMapper mapper, ConfigRegistry configs) {
        this.mapper = mapper;
        this.configs = configs;
    }

    Result<?> fit(Result<?> envelope, CrashListResp page) {
        long budget = configs.longParam("PERF_PAYLOAD_MAX_BYTES");
        if (bytes(envelope) <= budget) {
            return envelope;
        }

        // 以实际 MVC 序列化结果为准，计入信封、转义、UTF-8 和省略标记。
        int low = 0;
        int high = page.crashes().stream().mapToInt(item -> item.message().length()).max().orElse(0);
        Result<?> best = null;
        while (low <= high) {
            int limit = low + (high - low) / 2;
            List<CrashListItem> items = page.crashes().stream().map(item -> preview(item, limit)).toList();
            var shorter = new CrashListResp(page.total(), items.size(), items);
            var candidate = withData(envelope, shorter);
            if (bytes(candidate) <= budget) {
                best = candidate;
                low = limit + 1;
            } else {
                high = limit - 1;
            }
        }
        if (best == null) {
            // 极端历史数据的非摘要字段单独超限。失败要可见，不能以空列表冒充没有崩溃。
            throw new BizException(ErrorCode.SYSTEM_ERROR, "崩溃索引元数据超出响应预算，请减小 limit");
        }
        return best;
    }

    private CrashListItem preview(CrashListItem item, int limit) {
        String message = item.message();
        if (message.length() <= limit) {
            return item;
        }
        int end = limit;
        if (end > 0 && Character.isHighSurrogate(message.charAt(end - 1))) {
            end--;
        }
        String summary = message.substring(0, end) + "…";
        // 省略号占 3 个 UTF-8 字节，可能比剩余原文还长。取较短者，保证二分时字节数单调。
        if (bytes(summary) >= bytes(message)) {
            return item;
        }
        return new CrashListItem(item.traceId(), item.clientVersion(), summary,
                item.sceneName(), item.clientTs(), item.serverTs(), item.stackChars());
    }

    /**
     * 按存储的 UTF-16 字符位置续读。最后一页不加标记，旧工具也能从非末页尾部识别截断。
     * 逐次计入实际 traceId 和 JSON 转义开销，不能用 String.length() 推断字节数。
     */
    Result<?> fitDetail(Result<?> envelope, CrashDetailResp detail, HttpHeaders request, HttpHeaders response) {
        String stack = detail.stack();
        int start = stackOffset(request.getFirst("X-Crash-Stack-Offset"), stack);
        long budget = configs.longParam("PERF_PAYLOAD_MAX_BYTES");
        Result<?> remaining = start == 0 ? envelope : withStack(envelope, detail, stack.substring(start));
        if (bytes(remaining) <= budget) {
            return remaining;
        }

        String marker = "...(服务端截断，原长 " + stack.length() + " 字符)";
        int low = start + 1;
        int high = stack.length() - 1;
        int next = start;
        Result<?> best = null;
        while (low <= high) {
            int mid = low + (high - low) / 2;
            int end = Character.isHighSurrogate(stack.charAt(mid - 1)) ? mid - 1 : mid;
            var part = withStack(envelope, detail, stack.substring(start, end) + marker);
            if (bytes(part) <= budget) {
                best = part;
                next = end;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }
        if (next == start) {
            throw new BizException(ErrorCode.SYSTEM_ERROR, "崩溃详情元数据超出响应预算");
        }
        response.set("X-Crash-Stack-Next", String.valueOf(next));
        return best;
    }

    private static int stackOffset(String raw, String stack) {
        if (raw == null) {
            return 0;
        }
        int offset;
        try {
            offset = Integer.parseInt(raw);
        } catch (NumberFormatException e) {
            throw new BizException(ErrorCode.PARAM_INVALID, "堆栈续读位置必须为整数");
        }
        if (offset < 0 || offset >= stack.length() || Character.isLowSurrogate(stack.charAt(offset))) {
            throw new BizException(ErrorCode.PARAM_INVALID, "堆栈续读位置无效");
        }
        return offset;
    }

    private static Result<?> withStack(Result<?> envelope, CrashDetailResp detail, String stack) {
        return withData(envelope, new CrashDetailResp(detail.traceId(), detail.clientVersion(), detail.message(),
                detail.sceneName(), detail.clientTs(), detail.serverTs(), stack));
    }

    private static Result<?> withData(Result<?> envelope, Object data) {
        return new Result<>(envelope.code(), envelope.msg(), data, envelope.traceId(),
                envelope.serverNow(), envelope.detail());
    }

    private int bytes(Object response) {
        try {
            return mapper.writeValueAsBytes(response).length;
        } catch (JsonProcessingException e) {
            throw new UncheckedIOException("崩溃响应序列化失败", e);
        }
    }
}
