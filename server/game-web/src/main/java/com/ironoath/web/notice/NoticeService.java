package com.ironoath.web.notice;

import java.util.Comparator;
import java.util.List;
import java.util.stream.Stream;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import com.ironoath.common.Result;
import com.ironoath.common.time.TimeService;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.ConfigException;
import com.ironoath.config.cfg.NoticeCfg;
import com.ironoath.web.dto.generated.NoticeItem;
import com.ironoath.web.dto.generated.NoticeListResp;
import com.ironoath.web.filter.TraceIdFilter;
import com.ironoath.web.release.HotUpdateTableService;
import com.ironoath.web.release.ReleaseRulesAssembler;

/**
 * 职责：运营公告的读侧（收口清单 #2287 ⑤ / V26-1）。
 * 依赖：game-config（notice 表）、game-common（时间）。
 *
 * <p><b>为什么公告是「客户端热更白名单」的第一张表</b>：热更要能改东西，而**能改的必须是
 * 不影响玩家判定的展示内容** —— 战斗与经济数值改了却不同步发版，玩家的账就与别人的不一样。
 * 公告只有标题、正文、生效窗口与排序权重；窗口和优先级是展示元数据，
 * **没有战斗、经济或奖励数值**，所以改它不会动到任何人的结算。
 *
 * <p><b>生效窗口与排序都由服务端算</b>：客户端的时钟可以被玩家改，所以「这条公告该不该显示」
 * 若由客户端判，症状就是「该显示时没显示 / 过期了还在显示」，而两边都觉得自己没错。
 * 同理排序也在服务端做完（客户端不重排 —— 重排就会出现第二个排序真源）。
 *
 * <p><b>why 不下发</b>：{@code NoticeCfg} 带 why（生成物把表结构如实搬过来），但 why 是给
 * 下一个改表的人看的内部说明，**不印给玩家** ⇒ 响应里只放 id/title/body/priority 四项。
 */
@Service
public class NoticeService {

    // 每个 UTF-16 单元在 JSON 中最多转义为 6 字节。用可达到该上界的控制字符占位。
    private static final String BUDGET_TRACE_ID = "\001".repeat(TraceIdFilter.MAX_TRACE_ID_LENGTH);

    private final ObjectMapper mapper;
    private final ConfigRegistry configs;
    private final TimeService timeService;

    public NoticeService(ConfigRegistry configs, TimeService timeService,
                         ReleaseRulesAssembler release) {
        this(configs, timeService, release, JsonUtils.mapper());
    }

    @Autowired
    public NoticeService(ConfigRegistry configs, TimeService timeService,
                         ReleaseRulesAssembler release, ObjectMapper mapper) {
        this.configs = configs;
        this.timeService = timeService;
        this.mapper = mapper;
        validate(configs, release);
        configs.addReloadGuard("notice", this::validateCandidate);
        configs.addReloadGuard("global", this::validateCandidate);
    }

    /**
     * 当前生效的公告（按 priority 倒序：数字大者在前）。
     *
     * <p>空列表是合法结果 —— 没有公告时客户端不画面板，而不是画一个空的公告位。
     */
    public NoticeListResp list() {
        return listAt(timeService.serverNow());
    }

    /** 固定服务端时刻的纯读路径，供边界用例验证窗口翻转时的可见内容版本。 */
    NoticeListResp listAt(long now) {
        return project(configs.all(NoticeCfg.class).stream().filter(row -> inWindow(row, now)));
    }

    private static NoticeListResp project(Stream<NoticeCfg> rows) {
        List<NoticeItem> live = rows
                .sorted(Comparator.comparingLong(NoticeCfg::priority).reversed()
                        .thenComparing(NoticeCfg::id))
                .map(row -> new NoticeItem(row.id(), row.title(), row.body(), row.priority()))
                .toList();
        return new NoticeListResp(ReleaseRulesAssembler.contentHash(JsonUtils.toJson(live)), live);
    }

    /**
     * 生效窗口：{@code startAt}/{@code endAt} 为 0 表示该侧不限。
     *
     * <p>为什么 0 表示不限而不是「1970 年」：表里绝大多数公告是长期有效的，用一个具体时间戳
     * 去表达「没有边界」既啰嗦又容易写错 ⇒ 约定 0 = 不限，另一侧照常判。
     */
    private static boolean inWindow(NoticeCfg row, long now) {
        if (row.startAt() > 0L && now < row.startAt()) {
            return false;
        }
        return row.endAt() == 0L || now < row.endAt();
    }

    private void validateCandidate(ConfigRegistry candidate) {
        validate(candidate, new ReleaseRulesAssembler(candidate));
    }

    /** 初载和热更都按同一份候选配置校验，包括单独修改全局预算的情况。 */
    private void validate(ConfigRegistry candidate, ReleaseRulesAssembler release) {
        List<NoticeCfg> rows = candidate.all(NoticeCfg.class);
        for (NoticeCfg row : rows) {
            if (row.endAt() != 0L && row.endAt() <= row.startAt()) {
                throw new ConfigException("公告生效窗口无效：" + row.id());
            }
        }
        long budget = candidate.longParam("PERF_PAYLOAD_MAX_BYTES");
        // 所有窗口的可见列表都是全集的子集，版本指纹等长。下载还要计入整表 JSON 的二次转义。
        checkSize("/notice/list", project(rows.stream()), budget);
        var tables = new HotUpdateTableService(candidate, release);
        checkSize("/config/table", tables.table("notice"), budget);
    }

    private void checkSize(String endpoint, Object data, long budget) {
        var response = Result.ok(data).withTraceId(BUDGET_TRACE_ID).withServerNow(Long.MIN_VALUE);
        try {
            int bytes = mapper.writeValueAsBytes(response).length;
            if (bytes > budget) {
                throw new ConfigException("公告 " + endpoint + " 响应上界 " + bytes
                        + " B 超出 PERF_PAYLOAD_MAX_BYTES=" + budget + " B");
            }
        } catch (JsonProcessingException e) {
            throw new ConfigException("公告 " + endpoint + " 响应序列化失败", e);
        }
    }
}
