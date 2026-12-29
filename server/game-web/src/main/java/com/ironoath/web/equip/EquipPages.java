package com.ironoath.web.equip;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.Result;
import com.ironoath.common.log.TraceContext;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.dto.generated.EquipInstancePageView;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;

/** 仅切分传输。穿戴中的实例不占背包格子，不能按背包容量截断。 */
@Service
public final class EquipPages {
    private final EquipAppService equipment;
    private final ObjectMapper mapper;
    private final ConfigRegistry configs;

    public EquipPages(EquipAppService equipment, ObjectMapper mapper, ConfigRegistry configs) {
        this.equipment = equipment;
        this.mapper = mapper;
        this.configs = configs;
    }

    public EquipInstancePageView page(String player, String offset, String snapshot) {
        int start = parseOffset(offset, snapshot);
        var full = equipment.list(player);
        var rows = full.instances();
        if (start != 0 && start >= rows.size()) throw invalid();

        // 结算时铁量可变化。版本覆盖完整展示状态（含可强化判定），忽略时钟与无展示影响的变化。
        var digest = digest();
        digest.update(json(player));
        int[] sizes = new int[rows.size()];
        for (int i = 0; i < rows.size(); i++) {
            byte[] row = json(rows.get(i));
            digest.update((byte) '\n');
            digest.update(row);
            sizes[i] = row.length;
        }
        String version = HexFormat.of().formatHex(digest.digest());
        if (snapshot != null && !snapshot.equals(version)) {
            throw new BizException(ErrorCode.PARAM_INVALID, "装备状态已变化，请重新查看");
        }

        // 与响应拦截器同一追踪号，顶层时钟按最长正整数预留。紧凑 JSON 空数组已含中括号。
        var empty = new EquipInstancePageView(List.of(), full.serverNow(), rows.size(), start, version);
        long free = configs.longParam("PERF_PAYLOAD_MAX_BYTES")
                - json(Result.ok(empty).withTraceId(TraceContext.traceId()).withServerNow(Long.MAX_VALUE)).length;
        int end = start;
        while (end < rows.size()) {
            long cost = sizes[end] + (end == start ? 0L : 1L);
            if (cost > free) break;
            free -= cost;
            end++;
        }
        if (free < 0 || (start == end && start < rows.size())) {
            throw new BizException(ErrorCode.SYSTEM_ERROR, "装备信息超过单次响应上限");
        }
        return new EquipInstancePageView(List.copyOf(rows.subList(start, end)), full.serverNow(),
                rows.size(), start, version);
    }

    private static int parseOffset(String offset, String snapshot) {
        if (offset == null && snapshot == null) return 0;
        if (offset == null || !offset.matches("[1-9][0-9]{0,9}") ||
                snapshot == null || !snapshot.matches("[a-f0-9]{64}")) throw invalid();
        try {
            return Integer.parseInt(offset);
        } catch (NumberFormatException ex) {
            throw invalid();
        }
    }

    private static BizException invalid() {
        return new BizException(ErrorCode.PARAM_INVALID, "装备清单分页参数无效");
    }

    private static MessageDigest digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private byte[] json(Object value) {
        try {
            return mapper.writeValueAsBytes(value);
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }
}
