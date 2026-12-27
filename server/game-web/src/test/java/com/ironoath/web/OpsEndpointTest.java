package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.web.dto.generated.AppVersionReq;
import com.ironoath.web.dto.generated.ConfigManifestReq;
import com.ironoath.web.dto.generated.CrashReportReq;
import com.ironoath.web.dto.generated.TrackBatchReq;
import com.ironoath.web.dto.generated.TrackEvent;
import com.ironoath.web.ops.OpsTokenGuard;
import com.ironoath.web.ops.TrackEventStore;
import com.ironoath.web.ops.TrackFlusher;
import com.ironoath.web.release.ReleaseRulesAssembler;
import com.ironoath.web.service.OpsAppService;
import com.ironoath.web.store.memory.InMemoryTrackStore;

/**
 * 职责：B16 运维域的端到端验证 —— 验收 3（埋点批量）、7（热更生效）、8（强制更新）、9（崩溃上报带 traceId）。
 * 依赖：Spring Boot Test + MockMvc；test profile（内存存储）。
 *
 * <p><b>本类盯的四条有一个共同特征：功能测试全绿而线上失效</b>。
 * <ol>
 *   <li>埋点逐条上报在功能测试里完全正常（事件确实到了），只在弱网下把客户端拖垮</li>
 *   <li>热更若按版本号判定，「改了内容忘了升版本」时客户端认为自己是最新的 —— 而验收 7 会过，
 *       因为测试通常是「升了版本再改内容」</li>
 *   <li>强制更新若只返回一个布尔，客户端就只能硬编码文案，而提审期文案被要求改时只能发版</li>
 *   <li>崩溃上报若不带 traceId，后台收到的是一堆匿名堆栈，
 *       而线上排查的第一步永远是「这个玩家当时在做什么」</li>
 * </ol>
 *
 * <p><b>埋点断言的是「攒批」而不是「到达」</b>：只断言事件到了库里的话，
 * 逐条上报的实现也会全绿 —— 而那正是 B16 禁止项写了两遍的东西。
 * 所以这里显式断言：不足一批时库里是空的，条目还在缓冲区里。
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class OpsEndpointTest {

    private static final String TRACK_URL = "/ops/track/batch";
    private static final String CRASH_URL = "/ops/crash";
    private static final String VERSION_URL = "/ops/app/version";
    private static final String MANIFEST_URL = "/ops/config/manifest";
    private static final String RELOAD_URL = "/ops/config/reload";
    private static final String CRASH_DASHBOARD_URL = "/ops/crash/dashboard";
    private static final String CRASH_RECENT_URL = "/ops/crash/recent";
    private static final String CRASH_DETAIL_URL = "/ops/crash/detail";
    private static final String TRACK_RECENT_URL = "/ops/track/recent";
    private static final String PLAYER_HEADER = "X-Player-Id";
    /** 与 {@code application-test.yml} 的 {@code ironoath.ops.token} 一致（SeasonSettleAuthTest 同源）。 */
    private static final String OPS_TOKEN = "test-ops-token";
    private static final String TRACE_HEADER = "X-Trace-Id";

    @Autowired private MockMvc mockMvc;
    @Autowired private ConfigRegistry configs;
    @Autowired private OpsAppService ops;
    @Autowired private TrackFlusher flusher;
    @Autowired private TrackEventStore store;
    @Autowired private ReleaseRulesAssembler assembler;
    @Autowired private com.ironoath.common.time.TimeService time;
    @Autowired private com.ironoath.web.nation.NationStore nations;
    @Autowired private com.ironoath.web.nation.WarStore wars;

    @BeforeEach
    void resetStores() {
        // 先冲刷再清空：反过来的话上一个用例残留的缓冲区会在本用例里落库，
        // 于是「不足一批时库里是空的」这条断言会被上一个用例的事件污染
        flusher.flushNow("用例切换");
        ((InMemoryTrackStore) store).clear();
        ((com.ironoath.web.store.memory.InMemoryNationStore) nations).clear();
        ((com.ironoath.web.store.memory.InMemoryWarStore) wars).clear();
    }

    // ---------- 验收 3：埋点批量 ----------

    @Test
    @DisplayName("验收3：不足一批时事件停在缓冲区里，库里一条都没有（逐条上报的实现会让这条断言变红）")
    void eventsAreBufferedUntilBatchIsFull() throws Exception {
        int maxBatch = (int) configs.longParam("TRACK_BATCH_MAX_SIZE");

        JsonNode data = postTrack(events(maxBatch - 1), "p1");
        assertThat(data.get("accepted").asInt()).isEqualTo(maxBatch - 1);
        assertThat(data.get("failed").asInt()).isZero();
        assertThat(store.eventCount()).as("还差一条才攒满，不该落库").isZero();
        assertThat(flusher.pendingCount()).isEqualTo(maxBatch - 1);

        // 补上最后一条 ⇒ 攒满即落库
        postTrack(events(1), "p1");
        assertThat(store.eventCount()).as("攒满 %d 条触发一次批量写入", maxBatch).isEqualTo(maxBatch);
        assertThat(flusher.pendingCount()).isZero();
    }

    @Test
    @DisplayName("验收3：攒不满时超过 TRACK_BATCH_FLUSH_SECONDS 也要落库，否则低频玩家的事件永远发不出去")
    void bufferedEventsAreFlushedOnTimeout() throws Exception {
        postTrack(events(2), "p2");
        assertThat(store.eventCount()).isZero();

        long flushMillis = configs.longParam("TRACK_BATCH_FLUSH_SECONDS") * 1000L;
        assertThat(flusher.tick(System.currentTimeMillis() + flushMillis - 1000L))
                .as("还差 1 秒才到窗口").isZero();
        assertThat(store.eventCount()).isZero();

        assertThat(flusher.tick(System.currentTimeMillis() + flushMillis + 1000L))
                .as("超过窗口 ⇒ 冲刷").isEqualTo(2);
        assertThat(store.eventCount()).isEqualTo(2);
    }

    @Test
    @DisplayName("批数远小于事件数：这是「批量在生效」的直接证据")
    void batchCountIsMuchSmallerThanEventCount() throws Exception {
        int maxBatch = (int) configs.longParam("TRACK_BATCH_MAX_SIZE");
        int total = maxBatch * 5;
        // flusher 是单例，批数在整个测试类里累加，所以只能看本次请求带来的增量
        int batchesBefore = flusher.batchCount();
        // 一次性发 total 条：客户端本该分成 5 批，这里故意发一批来验证服务端不会被撑爆
        postTrack(events(total), "p3");
        assertThat(store.eventCount()).isEqualTo(total);
        assertThat(flusher.batchCount() - batchesBefore).as("服务端按 %d 条重新攒批", maxBatch).isEqualTo(5);
    }

    @Test
    @DisplayName("B14：超过入口软上限是截断而不是整批拒，且截断条数在 /ops/ingest 上看得见")
    void oversizedBatchIsTruncatedNotRejected() throws Exception {
        // 从表算而不是写死 100：软上限的定义就是"攒批上限 × 倍数"，写死了改参数会以无意义的方式红
        int softLimit = (int) (configs.longParam("TRACK_BATCH_MAX_SIZE")
                * configs.longParam("TRACK_INGEST_SOFT_LIMIT_FACTOR"));
        int total = softLimit + 30;
        long truncatedBefore = ingestHealth().get("truncatedEvents").asLong();

        JsonNode data = postTrack(events(total), "p-truncate");

        assertThat(data.get("accepted").asInt()).as("保留前面 %d 条（事件按发生顺序排）", softLimit)
                .isEqualTo(softLimit);
        assertThat(data.get("failed").asInt())
                .as("截掉的那 30 条计入 failed，而不是把整批变成一次错误 —— 丢看板数据比来噪音糟")
                .isEqualTo(total - softLimit);
        assertThat(store.eventCount()).as("落库的就是保留下来的那一段").isEqualTo(softLimit);

        JsonNode after = ingestHealth();
        assertThat(after.get("softLimitEvents").asInt())
                .as("当前生效的上限要随响应回出来，不要让运维记住一个数").isEqualTo(softLimit);
        assertThat(after.get("truncatedEvents").asLong() - truncatedBefore)
                .as("截断必须留下可查的累计数，否则「洪水必须可见」只是一句注释").isEqualTo(total - softLimit);
    }

    @Test
    @DisplayName("运维读数要令牌：不带与带错都回 OPS_UNAUTHORIZED，而不是回一个默认值")
    void ingestReadoutsRequireOpsToken() throws Exception {
        assertThat(codeOf(getRoot("/ops/ingest", null)))
                .isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());
        assertThat(codeOf(getRoot("/ops/ingest", "")))
                .as("带了个头但值是空的，等同于没带").isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());
        assertThat(codeOf(getRoot("/ops/pay/debt", "wrong-token")))
                .isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());
    }

    @Test
    @DisplayName("部分失败是正常返回：事件名为空的那条计入 failed，同批其它条目照常入库")
    void invalidEventsAreCountedNotRejected() throws Exception {
        List<TrackEvent> batch = new ArrayList<>(events(3));
        batch.add(new TrackEvent(" ", 1000L, Map.of()));
        batch.add(new TrackEvent(null, 1001L, Map.of()));

        JsonNode data = postTrack(batch, "p4");
        assertThat(data.get("accepted").asInt()).isEqualTo(3);
        assertThat(data.get("failed").asInt()).as("两条脏数据").isEqualTo(2);
        flusher.flushNow("断言前冲刷");
        assertThat(store.eventCount()).isEqualTo(3);
    }

    @Test
    @DisplayName("空批被拒（16000）：一个不含任何事件的请求没有存在的理由")
    void emptyBatchIsRejected() throws Exception {
        JsonNode root = postRoot(TRACK_URL, "p5", new TrackBatchReq(null, List.of()));
        assertThat(root.get("code").asInt()).isEqualTo(ErrorCode.TRACK_BATCH_EMPTY.code());
    }

    @Test
    @DisplayName("§6 全链路：落库的事件带着本次请求的 traceId，玩家报障时凭响应头就能捞出来")
    void storedEventsCarryTheRequestTraceId() throws Exception {
        MvcResult result = mockMvc.perform(post(TRACK_URL)
                        .header(PLAYER_HEADER, "p6")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JsonUtils.toJson(new TrackBatchReq(null, events(1)))))
                .andExpect(status().isOk()).andReturn();
        String headerTrace = result.getResponse().getHeader(TRACE_HEADER);
        assertThat(headerTrace).as("TraceIdFilter 必须回写响应头").isNotBlank();

        flusher.flushNow("断言前冲刷");
        List<TrackEventStore.TrackRecord> records = store.recentOf("p6", 10);
        assertThat(records).hasSize(1);
        assertThat(records.get(0).traceId()).isEqualTo(headerTrace);
        assertThat(records.get(0).playerId()).isEqualTo("p6");
        assertThat(records.get(0).serverTs()).as("留存口径按服务端时间算（铁律 5）").isPositive();
    }

    @Test
    @DisplayName("未登录也能上报：playerId 为空时事件仍然入库，那正是「进都没进就走了」这段漏斗的证据")
    void anonymousEventsAreStillStored() throws Exception {
        JsonNode data = postJson(TRACK_URL, new TrackBatchReq(null, events(1)));
        assertThat(data.get("accepted").asInt()).isEqualTo(1);
        flusher.flushNow("断言前冲刷");
        assertThat(store.eventCount()).isEqualTo(1);
    }

    @Test
    @DisplayName("客户端自报的丢弃批数会累加进运维读数：看板的「埋点丢弃数」客户端那一半")
    void clientDroppedBatchesAccumulateIntoTheHealthReading() throws Exception {
        // 客户端丢数据时它自己最清楚，而服务端从事件流里看不出来（丢就是没发）。
        // 所以由客户端随批自报增量、服务端累加 —— 报的是增量而不是累计值：
        // 累计值在服务端无法相加（重装、换设备、重复上报都会让总数对不上）。
        int before = ingestHealth().get("clientDroppedBatches").asInt();

        postRoot(TRACK_URL, "p-drop",
                new TrackBatchReq(3, List.of(new TrackEvent("startup", 1_700_000_000_000L, Map.of()))));
        postRoot(TRACK_URL, "p-drop",
                new TrackBatchReq(2, List.of(new TrackEvent("startup", 1_700_000_000_001L, Map.of()))));

        int after = ingestHealth().get("clientDroppedBatches").asInt();
        assertThat(after - before).as("两次自报 3 与 2，累加应当是 5").isEqualTo(5);
    }

    // ---------- 验收 9：崩溃上报 ----------

    @Test
    @DisplayName("验收9：后台收到完整堆栈 + traceId，且能按 traceId 捞回来")
    void crashReportIsStoredWithFullStackAndTraceId() throws Exception {
        String stack = "java.lang.NullPointerException: Cannot invoke ...\n\tat com.ironoath.Client.tick(Client.ts:42)";
        CrashReportReq req = new CrashReportReq("trace-abc", "空指针", stack, "1.0.0", "world", 1234L);

        JsonNode data = postJson(CRASH_URL, req);
        assertThat(data.get("accepted").asBoolean()).isTrue();

        TrackEventStore.CrashRecord saved = ops.crashOf("trace-abc");
        assertThat(saved.traceId()).isEqualTo("trace-abc");
        assertThat(saved.stack()).as("验收 9 要求「完整」").isEqualTo(stack);
        assertThat(saved.clientVersion()).isEqualTo("1.0.0");
        assertThat(saved.sceneName()).isEqualTo("world");
        assertThat(saved.serverTs()).isPositive();
    }

    @Test
    @DisplayName("崩溃上报幂等：同一条重复上报（客户端重启后补报）不会变成两条记录")
    void crashReportIsIdempotent() throws Exception {
        CrashReportReq req = new CrashReportReq("trace-dup", "崩溃", "stack", "1.0.0", null, 1L);
        postJson(CRASH_URL, req);
        postJson(CRASH_URL, req);
        assertThat(store.crashCount()).isEqualTo(1);
    }

    @Test
    @DisplayName("超长堆栈被截断时把原长写进内容：否则被截断的堆栈看起来和完整的没有区别")
    void overlongStackIsTruncatedWithOriginalLength() throws Exception {
        int cap = (int) assembler.perfBudget().payloadMaxBytes();
        String huge = "x".repeat(cap + 500);
        postJson(CRASH_URL, new CrashReportReq("trace-huge", "崩溃", huge, "1.0.0", "battle", 1L));

        TrackEventStore.CrashRecord saved = ops.crashOf("trace-huge");
        assertThat(saved.stack()).contains("服务端截断").contains(String.valueOf(cap + 500));
        assertThat(saved.stack().length()).isLessThan(huge.length());
    }

    @Test
    @DisplayName("崩溃上报缺项被拒（16003）：没有 traceId 的堆栈在后台无法与任何一次请求对上")
    void incompleteCrashReportIsRejected() throws Exception {
        JsonNode root = postRoot(CRASH_URL, null,
                new CrashReportReq(" ", "崩溃", "stack", "1.0.0", null, 1L));
        assertThat(root.get("code").asInt()).isEqualTo(ErrorCode.CRASH_REPORT_INCOMPLETE.code());
    }

    // ---------- 崩溃率看板（B16 §六，收口清单 #135）：读侧 ----------

    @Test
    @DisplayName("看板：崩溃率按客户端版本分组，分母只数 startup；有崩溃没启动的版本崩溃率是 null 而不是 0")
    void crashRateIsGroupedByClientVersion() throws Exception {
        // 9.9.9：3 次启动、2 次崩溃
        postTrack(startupEvents("9.9.9", 3), null);
        postJson(CRASH_URL, new CrashReportReq("t-a", "崩", "stack", "9.9.9", "world", 1L));
        postJson(CRASH_URL, new CrashReportReq("t-b", "崩", "stack", "9.9.9", "city", 2L));
        // 1.0.0：一条启动上报都没有，只有一条崩溃
        postJson(CRASH_URL, new CrashReportReq("t-c", "崩", "stack", "1.0.0", null, 3L));
        // 干扰项：同样带 clientVersion 参数，但事件名不是 startup —— 不该进分母
        postTrack(loginEvents("9.9.9", 5), null);
        flusher.flushNow("看板用例");

        JsonNode rows = dashboard(null).get("rows");
        assertThat(rows.size()).as("两个版本两行：%s", rows).isEqualTo(2);
        // 崩溃多的在前：大面积崩溃时第一屏就要看到它
        assertThat(rows.get(0).get("clientVersion").asText()).isEqualTo("9.9.9");
        assertThat(rows.get(0).get("crashes").asInt()).isEqualTo(2);
        assertThat(rows.get(0).get("startups").asInt()).as("分母是 3 次启动，不是 3+5").isEqualTo(3);
        assertThat(rows.get(0).get("crashRate").asDouble()).isCloseTo(2 / 3d, org.assertj.core.data.Offset.offset(1e-9));

        JsonNode noStartup = rows.get(1);
        assertThat(noStartup.get("clientVersion").asText()).isEqualTo("1.0.0");
        assertThat(noStartup.get("crashes").asInt()).isEqualTo(1);
        assertThat(noStartup.get("crashRate").isNull())
                .as("「一次启动都没收到」不能显示成 0，否则没数据的版本看起来最健康：%s", noStartup).isTrue();
    }

    @Test
    @DisplayName("读数把已到点的缓冲推进：安静在线的版本不能被报成「没人玩」（startups=0）")
    void dashboardFlushesTheDueBufferBeforeCounting() throws Exception {
        int maxBatch = (int) configs.longParam("TRACK_BATCH_MAX_SIZE");
        assertThat(maxBatch).as("这条用例要的是「少于攒批阈值」的那一档").isGreaterThan(3);
        postTrack(startupEvents("7.7.7", 3), null);
        // 不足一批不落库（这是 B16 验收 3 要的行为），此刻三条还卡在服务端二次攒批器里
        assertThat(store.eventCount()).as("没到攒批阈值，不该有东西落库").isZero();
        assertThat(flusher.pendingCount()).isEqualTo(3);

        JsonNode early = dashboard(null);
        assertThat(early.get("rows")).as("还没到攒批窗口 ⇒ 读数不硬刷：这条版本此刻不该成行（成行与否本身就是事实，"
                + "而报一个 startups=0 会把「有人在玩但数据还在缓冲」说成「没人玩」）：%s", early).isEmpty();

        // 等到窗口真的过点。刻意不由测试自己调 flusher.tick(未来时刻)：那样一来
        // 把被测的 advanceBuffer() 删掉也照样绿，这条断言就证不了任何东西
        Thread.sleep(configs.longParam("TRACK_BATCH_FLUSH_SECONDS") * 1000L + 400L);

        JsonNode row = versionRow(dashboard(null), "7.7.7");
        assertThat(row.get("startups").asInt())
                .as("读一次看板之前该把已到点的缓冲推进，否则分母少算").isEqualTo(3);
        assertThat(store.eventCount()).as("推进之后事件确实落了库").isEqualTo(3);
        assertThat(flusher.pendingCount()).as("缓冲已清空").isZero();
    }

    @Test
    @DisplayName("看板：窗口之外的崩溃不计入；不传 windowSeconds 就是查满保留期")
    void dashboardFiltersByWindowAndDefaultsToRetention() throws Exception {
        long twoDaysAgo = time.serverNow() - 2L * 86_400_000L;
        store.saveCrash(new TrackEventStore.CrashRecord("t-old", "两天前崩的", "stack", "8.8.8",
                null, twoDaysAgo, twoDaysAgo));
        postJson(CRASH_URL, new CrashReportReq("t-new", "刚崩的", "stack", "8.8.8", null, 1L));

        JsonNode hour = dashboard(3_600);
        assertThat(versionRow(hour, "8.8.8").get("crashes").asInt())
                .as("一小时窗口里只有刚发生的这一条").isEqualTo(1);
        JsonNode month = dashboard(null);
        assertThat(versionRow(month, "8.8.8").get("crashes").asInt())
                .as("默认查满保留期时两天前那条也在内").isEqualTo(2);
    }

    @Test
    @DisplayName("看板：窗口被夹时回显实际生效值（以为查 30 天而实际只查 60 秒，是静默的错）")
    void requestedWindowIsClampedAndEchoed() throws Exception {
        int max = dashboard(null).get("maxWindowSeconds").asInt();
        assertThat(max).as("上限来自 DASHBOARD_RETENTION_DAYS 最大值，不是另写的数")
                .isEqualTo(maxRetentionDays() * 86_400);

        assertThat(dashboard(999_999_999).get("windowSeconds").asInt()).isEqualTo(max);
        assertThat(dashboard(1).get("windowSeconds").asInt())
                .as("比一次崩溃还短的窗口没有意义，抬到下限").isEqualTo(60);
    }

    @Test
    @DisplayName("明细列表不带堆栈只带长度，且 total 与 listed 分开回（翻了第一页不等于看到全部）")
    void recentListCarriesNoStackButKeepsTotalAndListedApart() throws Exception {
        String stack = "java.lang.IllegalStateException: 队列已满\n\tat com.ironoath.Queue.push(Queue.ts:9)";
        postJson(CRASH_URL, new CrashReportReq("t-1", "崩一", stack, "1.0.0", "battle", 1L));
        postJson(CRASH_URL, new CrashReportReq("t-2", "崩二", "短堆栈", "1.0.0", null, 2L));

        JsonNode all = okData(getRoot(CRASH_RECENT_URL + "?limit=20", OPS_TOKEN));
        assertThat(all.get("total").asInt()).isEqualTo(2);
        assertThat(all.get("listed").asInt()).isEqualTo(2);
        List<Long> ts = serverTsOf(all.get("crashes"));
        assertThat(ts).as("每行都得带排序键，否则下面那条倒序断言是空转的").hasSize(2);
        // 断言「倒序」这个不变量，不断言「第 0 条是我最后发的那一条」：两次 POST 落在同一毫秒时
        // serverTs 相等，而存储层自己写明并列次序不是契约（InMemoryTrackStore.recentCrashes 的注释：
        // 内存版按插入序、生产版 Mongo 按 _id 定序）。拿具体某一条钉死位置，就是这条用例 flaky 的根因。
        // 「时刻严格不同时的先后」由 TrackStoreEquivalenceTest 用可控 serverTs 在两版存储上各自钉住。
        for (int i = 1; i < ts.size(); i++) {
            assertThat(ts.get(i - 1)).as("明细按服务端收到时刻倒序，第 %d 行不该比上一行新", i)
                    .isGreaterThanOrEqualTo(ts.get(i));
        }
        for (JsonNode row : all.get("crashes")) {
            assertThat(row.has("stack"))
                    .as("列表带堆栈会让只读端点变成全仓最大的响应（每一行都不带）").isFalse();
        }
        assertThat(stackCharsOf(all.get("crashes"), "t-1")).as("长度是「要不要去取明细」的依据")
                .isEqualTo(stack.length());
        assertThat(stackCharsOf(all.get("crashes"), "t-2")).as("短堆栈的长度按它自己算")
                .isEqualTo("短堆栈".length());

        JsonNode one = okData(getRoot(CRASH_RECENT_URL + "?limit=1", OPS_TOKEN));
        assertThat(one.get("listed").asInt()).isEqualTo(1);
        assertThat(one.get("total").asInt()).as("limit 只砍明细，不砍总数").isEqualTo(2);
        // 截断只能从最旧那头砍：留下的必须是最大 serverTs 那一条。这条不依赖两次 POST 谁先落库。
        assertThat(serverTsOf(one.get("crashes"))).as("limit 砍掉的是最新的，不是最旧的")
                .containsExactly(java.util.Collections.max(ts));
    }

    @Test
    @DisplayName("崩溃索引按最终响应计费，超限只压摘要，保留整页 traceId、顺序和可回查的原文")
    void crashIndexFitsBudgetWithoutHidingTraces() throws Exception {
        long budget = configs.longParam("PERF_PAYLOAD_MAX_BYTES");
        String stack = "错误起点\n  at City.update\n  at World.paint";
        for (int i = 0; i < 20; i++) {
            String message = i == 0 ? "短消息" : "崩溃" + i + "中\"\\\t🏰".repeat(82);
            store.saveCrash(new TrackEventStore.CrashRecord("index-" + i, message, stack,
                    "1.2.16", null, 100L + i, 200L + i / 2));
        }
        List<TrackEventStore.CrashRecord> expected = store.recentCrashes(20);
        for (String query : List.of("", "?limit=50", "?limit=1")) {
            byte[] bytes = crashIndexBytes(query);
            assertThat(bytes.length).as("%s 的完整 UTF-8 响应字节数", query).isLessThanOrEqualTo((int) budget);
            JsonNode root = JsonUtils.readTree(new String(bytes, StandardCharsets.UTF_8));
            assertThat(root.path("traceId").asText()).isEqualTo("t".repeat(64));
            JsonNode page = okData(root);
            int count = query.equals("?limit=1") ? 1 : 20;
            assertThat(page.path("total").asInt()).isEqualTo(20);
            assertThat(page.path("listed").asInt()).isEqualTo(count);
            assertThat(page.path("crashes").size()).isEqualTo(count);
            for (int i = 0; i < count; i++) {
                var original = expected.get(i);
                JsonNode item = page.path("crashes").get(i);
                assertThat(item.path("traceId").asText()).isEqualTo(original.traceId());
                assertThat(item.path("stackChars").asInt()).isEqualTo(stack.length());
                assertThat(item.has("stack")).isFalse();
                String summary = item.path("message").asText();
                if (count == 1 || original.message().equals("短消息")) {
                    assertThat(summary).isEqualTo(original.message());
                } else {
                    assertThat(summary).endsWith("…").hasSizeGreaterThan(1);
                    String prefix = summary.substring(0, summary.length() - 1);
                    assertThat(original.message()).startsWith(prefix);
                    assertThat(Character.isHighSurrogate(prefix.charAt(prefix.length() - 1))).isFalse();
                }
            }
        }
        var newest = expected.get(0);
        JsonNode detail = okData(getRoot(CRASH_DETAIL_URL + "?traceId=" + newest.traceId(), OPS_TOKEN));
        assertThat(detail.path("message").asText()).isEqualTo(newest.message());
        assertThat(detail.path("stack").asText()).isEqualTo(stack);
    }

    @Test
    @DisplayName("崩溃索引等于预算时原样返回，多一字节才压缩，单行也保留查详情的键")
    void crashIndexExactBudgetBoundary() throws Exception {
        int budget = Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"));
        int overhead = singleCrashIndex("x").length - 1;
        String fits = "x".repeat(budget - overhead);
        byte[] full = singleCrashIndex(fits);
        assertThat(full.length).isEqualTo(budget);
        assertThat(okData(JsonUtils.readTree(new String(full, StandardCharsets.UTF_8)))
                .path("crashes").get(0).path("message").asText()).isEqualTo(fits);
        byte[] squeezed = singleCrashIndex(fits + "x");
        assertThat(squeezed.length).isLessThanOrEqualTo(budget);
        JsonNode item = okData(JsonUtils.readTree(new String(squeezed, StandardCharsets.UTF_8)))
                .path("crashes").get(0);
        assertThat(item.path("traceId").asText()).isEqualTo("boundary");
        assertThat(item.path("message").asText()).endsWith("…");
    }

    @Test
    @DisplayName("崩溃详情按最终信封计费，恰好满额只返回一次，多一字节也可无损续读")
    void crashDetailExactBudgetAndNextByte() throws Exception {
        String id = "detail-boundary";
        int budget = Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"));
        saveDetail(id, "x");
        int overhead = readDetail(id, "0").getResponse().getContentAsByteArray().length - 1;
        String exact = "x".repeat(budget - overhead);
        saveDetail(id, exact);
        var response = readDetail(id, "0").getResponse();
        assertThat(response.getContentAsByteArray()).hasSize(budget);
        assertThat(response.getHeader("X-Crash-Stack-Next")).isNull();
        assertThat(okData(JsonUtils.readTree(response.getContentAsString(StandardCharsets.UTF_8)))
                .path("stack").asText()).isEqualTo(exact);
        assertDetailPages(id, exact + "x");
    }

    @Test
    @DisplayName("旧存档中的多字节堆栈按 UTF-16 边界续读，尾帧、转义符和原有截断标记均保留")
    void crashDetailRestoresLegacyStack() throws Exception {
        String stack = "  at ide://boot\n" + "🏰汉\t\"\\".repeat(3200)
                + "\n  at game.city\n...(服务端截断，原长 35000 字符)";
        assertDetailPages("detail-legacy", stack);
    }

    @Test
    @DisplayName("续读拒绝非法偏移，含落在代理对中间、越界和非数字的值")
    void crashDetailRejectsBrokenOffsets() throws Exception {
        saveDetail("detail-offset", "a🏰b");
        for (String offset : List.of("-1", "2", "4", "5", "xyz", "4294967296")) {
            var response = readDetail("detail-offset", offset).getResponse();
            var root = JsonUtils.readTree(response.getContentAsString(StandardCharsets.UTF_8));
            assertThat(root.path("code").asInt()).as("offset=%s", offset).isEqualTo(ErrorCode.PARAM_INVALID.code());
            assertThat(response.getHeader("X-Crash-Stack-Next")).isNull();
        }
    }

    private void assertDetailPages(String id, String stack) throws Exception {
        saveDetail(id, stack);
        StringBuilder read = new StringBuilder();
        int pages = 0;
        while (true) {
            var response = readDetail(id, String.valueOf(read.length())).getResponse();
            pages++;
            assertThat(response.getContentAsByteArray().length).isLessThanOrEqualTo(
                    Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES")));
            JsonNode data = okData(JsonUtils.readTree(response.getContentAsString(StandardCharsets.UTF_8)));
            assertThat(data.path("traceId").asText()).isEqualTo(id);
            assertThat(data.path("message").asText()).isEqualTo("崩溃摘要");
            String part = data.path("stack").asText();
            String next = response.getHeader("X-Crash-Stack-Next");
            if (next == null) {
                read.append(part);
                break;
            }
            int end = Integer.parseInt(next);
            assertThat(end).isGreaterThan(read.length()).isLessThan(stack.length());
            assertThat(Character.isLowSurrogate(stack.charAt(end))).isFalse();
            assertThat(part).isEqualTo(stack.substring(read.length(), end)
                    + "...(服务端截断，原长 " + stack.length() + " 字符)");
            read.append(part, 0, end - read.length());
        }
        assertThat(pages).isGreaterThan(1);
        assertThat(read.toString()).isEqualTo(stack);
        assertThat(ops.crashOf(id).stack()).isEqualTo(stack);
    }

    private void saveDetail(String id, String stack) {
        ((InMemoryTrackStore) store).clear();
        store.saveCrash(new TrackEventStore.CrashRecord(id, "崩溃摘要", stack, "1.0.0", "Boot", 1L, 2L));
    }

    private MvcResult readDetail(String id, String offset) throws Exception {
        return mockMvc.perform(get(CRASH_DETAIL_URL).param("traceId", id).header(OpsTokenGuard.HEADER, OPS_TOKEN)
                        .header(TRACE_HEADER, "D".repeat(64)).header("X-Crash-Stack-Offset", offset))
                .andExpect(status().isOk()).andReturn();
    }

    @Test
    @DisplayName("历史记录连元数据也超限时返回明确错误，不能被当作没有崩溃或无限续读")
    void crashMetadataTooLargeFailsVisibly() throws Exception {
        String version = "汉".repeat(Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES")));
        store.saveCrash(new TrackEventStore.CrashRecord("large", "摘要", "stack", version, null, 1L, 2L));
        JsonNode index = getRoot(CRASH_RECENT_URL, OPS_TOKEN);
        assertThat(index.path("code").asInt()).isEqualTo(ErrorCode.SYSTEM_ERROR.code());
        var detail = readDetail("large", "0").getResponse();
        assertThat(detail.getHeader("X-Crash-Stack-Next")).isNull();
        assertThat(JsonUtils.readTree(detail.getContentAsString(StandardCharsets.UTF_8)).path("code").asInt())
                .isEqualTo(ErrorCode.SYSTEM_ERROR.code());
    }

    @Test
    @DisplayName("旧记录缺版本时列表和详情沿用看板的空串分组，保留崩溃明细")
    void crashLegacyVersionIsUnknown() throws Exception {
        store.saveCrash(new TrackEventStore.CrashRecord("old-null", "旧错", "stack", null, null, 1L, 2L));
        store.saveCrash(new TrackEventStore.CrashRecord("old-blank", "旧错", "stack", "  ", null, 2L, 3L));
        JsonNode rows = okData(getRoot(CRASH_RECENT_URL, OPS_TOKEN)).path("crashes");
        assertThat(rows.size()).isEqualTo(2);
        for (JsonNode row : rows) {
            assertThat(row.path("clientVersion").textValue()).isEqualTo("");
            String traceId = row.path("traceId").textValue();
            JsonNode detail = okData(getRoot(CRASH_DETAIL_URL + "?traceId=" + traceId, OPS_TOKEN));
            assertThat(detail.path("clientVersion").textValue()).isEqualTo("");
            assertThat(detail.path("stack").textValue()).isEqualTo("stack");
        }
    }

    @Test
    @DisplayName("省略号比短消息占用更多字节时保留原文，剩下五字节仍能列出两行")
    void crashIndexAvoidsExpandingShortMessages() throws Exception {
        int budget = Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"));
        int overhead = twoCrashIndex("").length - "xyyyyy".length();
        byte[] result = twoCrashIndex("v".repeat(budget - overhead - 5));
        JsonNode rows = okData(JsonUtils.readTree(new String(result, StandardCharsets.UTF_8))).path("crashes");
        assertThat(rows.size()).isEqualTo(2);
        assertThat(rows.get(0).path("message").textValue()).isEqualTo("x");
        assertThat(rows.get(1).path("message").textValue()).isEqualTo("y…");
        assertThat(result.length).isEqualTo(budget);
    }

    private byte[] twoCrashIndex(String padding) throws Exception {
        ((InMemoryTrackStore) store).clear();
        store.saveCrash(new TrackEventStore.CrashRecord("first", "x", "stack", "v" + padding, null, 1L, 2L));
        store.saveCrash(new TrackEventStore.CrashRecord("second", "yyyyy", "stack", "v", null, 1L, 1L));
        return crashIndexBytes("");
    }

    private byte[] singleCrashIndex(String message) throws Exception {
        ((InMemoryTrackStore) store).clear();
        store.saveCrash(new TrackEventStore.CrashRecord("boundary", message, "stack", "1", "city", 10L, 11L));
        return crashIndexBytes("");
    }

    private byte[] crashIndexBytes(String query) throws Exception {
        return mockMvc.perform(get(CRASH_RECENT_URL + query).header(OpsTokenGuard.HEADER, OPS_TOKEN)
                        .header(TRACE_HEADER, "t".repeat(64)))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray();
    }

    /** 明细行的服务端收到时刻，按响应里的顺序给出。 */
    private static List<Long> serverTsOf(JsonNode crashes) {
        List<Long> out = new ArrayList<>();
        for (JsonNode row : crashes) {
            out.add(row.get("serverTs").asLong());
        }
        return out;
    }

    /** 按 traceId 取 stackChars —— 拿下标取会连带断言排序，而并列时刻的排序不是契约。 */
    private static int stackCharsOf(JsonNode crashes, String traceId) {
        for (JsonNode row : crashes) {
            if (traceId.equals(row.get("traceId").asText())) {
                return row.get("stackChars").asInt();
            }
        }
        throw new AssertionError("明细里没有 traceId=" + traceId + "，按 traceId 取的断言无从落地");
    }

    @Test
    @DisplayName("明细端点取回完整堆栈；未知 traceId 回 16005 而不是写侧的 16003")
    void crashDetailReturnsStackAndMissingIdHasItsOwnCode() throws Exception {
        String stack = "TypeError: cannot read property 'gridX' of undefined\n\tat WorldMap.paint(WorldMap.ts:88)";
        postJson(CRASH_URL, new CrashReportReq("t-detail", "地图崩了", stack, "2.3.4", "world", 1234L));

        JsonNode data = okData(getRoot(CRASH_DETAIL_URL + "?traceId=t-detail", OPS_TOKEN));
        assertThat(data.get("stack").asText()).as("验收 9 要的是「完整堆栈」").isEqualTo(stack);
        assertThat(data.get("clientVersion").asText()).isEqualTo("2.3.4");
        assertThat(data.get("sceneName").asText()).isEqualTo("world");
        assertThat(data.get("clientTs").asLong()).isEqualTo(1234L);

        JsonNode missing = getRoot(CRASH_DETAIL_URL + "?traceId=t-none", OPS_TOKEN);
        assertThat(missing.get("code").asInt()).isEqualTo(ErrorCode.CRASH_REPORT_NOT_FOUND.code());
        assertThat(missing.get("code").asInt()).as("「库里没有」与「你报的缺字段」是两个动作，不能共用一个码")
                .isNotEqualTo(ErrorCode.CRASH_REPORT_INCOMPLETE.code());
    }

    // ---------- 把客户端自检读回来（模拟器跑通的机器证据，收口清单 #143） ----------

    @Test
    @DisplayName("读事件端点：自检回执的 params 原样读得回来，eventName 回显、total 与 listed 分开")
    void recentTrackEventsReturnsTheBootReceipt() throws Exception {
        // 被强更挡住的这一次带身份（本地存着上次的 token），跑通的那一次没有身份
        postTrack(List.of(new TrackEvent("boot_check", 1_700_000_200_000L, Map.of(
                "platform", "wechat", "started", "false", "blocked", "force-update"))), "P-boot");
        postTrack(List.of(new TrackEvent("boot_check", 1_700_000_100_000L, Map.of(
                "platform", "wechat", "started", "true", "mountedPanels", "11", "bootMs", "2743"))), null);
        flusher.flushNow("读事件用例");

        JsonNode data = okData(getRoot(TRACK_RECENT_URL + "?name=boot_check&limit=5", OPS_TOKEN));
        assertThat(data.get("eventName").asText()).as("回显过滤条件：读错名字与真的没发生要分得开")
                .isEqualTo("boot_check");
        assertThat(data.get("total").asInt()).isEqualTo(2);
        assertThat(data.get("listed").asInt()).isEqualTo(2);

        List<JsonNode> serverTs = data.get("events").findValues("serverTs");
        for (int i = 1; i < serverTs.size(); i++) {
            assertThat(serverTs.get(i - 1).asLong())
                    .as("最新的在前").isGreaterThanOrEqualTo(serverTs.get(i).asLong());
        }

        // 两条各查各的：serverTs 由服务端在收下那一刻赋值，测试无法控制谁更新，
        // 所以按内容定位。「严格最新在前」由 TrackStoreEquivalenceTest 用固定 serverTs 钉住。
        JsonNode ran = rowWith(data, "bootMs");
        assertThat(ran.get("params").get("bootMs").asText()).as("自检字段必须原样读得回来").isEqualTo("2743");
        assertThat(ran.get("params").get("mountedPanels").asText()).isEqualTo("11");
        assertThat(ran.get("playerId").isNull() || ran.get("playerId").asText().isEmpty())
                .as("登录前的自检没有身份，这一格必须能表达「没有」而不是被丢掉").isTrue();
        assertThat(rowWith(data, "blocked").get("playerId").asText())
                .as("同一张表里带身份的那条也得读得回身份，否则上面那条「没有」只是因为全程没有").isEqualTo("P-boot");

        JsonNode onlyOne = okData(getRoot(TRACK_RECENT_URL + "?name=boot_check&limit=1", OPS_TOKEN));
        assertThat(onlyOne.get("listed").asInt()).as("limit 说话的就是这一页给几条").isEqualTo(1);
        assertThat(onlyOne.get("total").asInt()).as("总数不受 limit 影响：看板不能把「只列了 1 条」读成「只发生过 1 次」")
                .isEqualTo(2);
        assertThat(onlyOne.get("events").size()).isEqualTo(1);
    }

    /** 取 params 里含有某个键的那一条；没有则直接红，避免用下标赌排序。 */
    private static JsonNode rowWith(JsonNode data, String paramKey) {
        for (JsonNode row : data.get("events")) {
            if (row.get("params").has(paramKey)) {
                return row;
            }
        }
        throw new AssertionError("返回的 events 里没有一条带 params." + paramKey
                + "，实际=" + data.get("events"));
    }

    @Test
    @DisplayName("读事件把已到点的缓冲推进：模拟器只自检一次，之后再无流量，不推进就会一直读到空表")
    void recentTrackEventsFlushesTheDueBuffer() throws Exception {
        int maxBatch = (int) configs.longParam("TRACK_BATCH_MAX_SIZE");
        assertThat(maxBatch).as("这条用例要的是「不足一批」那一档").isGreaterThan(1);
        postTrack(List.of(new TrackEvent("boot_check", 1_700_000_300_000L,
                Map.of("platform", "wechat", "started", "true"))), null);
        assertThat(store.eventCount()).as("自检那一条还卡在服务端二次攒批器里").isZero();

        // 不由测试代调 flusher.tick(未来时刻)：那样把 recentTrackEvents 里的 advanceBuffer() 删了也照样绿
        Thread.sleep(configs.longParam("TRACK_BATCH_FLUSH_SECONDS") * 1000L + 400L);

        JsonNode data = okData(getRoot(TRACK_RECENT_URL + "?name=boot_check", OPS_TOKEN));
        assertThat(data.get("total").asInt())
                .as("读之前推进已到点的缓冲，否则「客户端发过自检」永远读不到：%s", data).isEqualTo(1);
        assertThat(flusher.pendingCount()).as("推进之后缓冲已清空").isZero();
    }

    @Test
    @DisplayName("读事件端点：没令牌拒绝；读一个没人发过的事件名回空表而不是报错")
    void recentTrackEventsGuardsAndDistinguishesEmpty() throws Exception {
        assertThat(codeOf(getRoot(TRACK_RECENT_URL + "?name=startup", null)))
                .isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());

        JsonNode data = okData(getRoot(TRACK_RECENT_URL + "?name=nobody_sends_this", OPS_TOKEN));
        assertThat(data.get("events")).isEmpty();
        assertThat(data.get("total").asInt()).isZero();
        assertThat(data.get("eventName").asText())
                .as("空表 + 回显的名字 = 能区分「这个事件真没发生」与「我读错了名字」").isEqualTo("nobody_sends_this");
    }

    @Test
    @DisplayName("看板三条端点没令牌一律拒绝：回的是全服聚合数与别人的崩溃现场")
    void crashDashboardEndpointsRefuseWithoutToken() throws Exception {
        for (String url : List.of(CRASH_DASHBOARD_URL, CRASH_RECENT_URL, CRASH_DETAIL_URL + "?traceId=x")) {
            assertThat(codeOf(getRoot(url, null))).as("%s 必须鉴权", url)
                    .isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());
        }
    }

    // ---------- 验收 8：强制更新与灰度 ----------

    @Test
    @DisplayName("验收8：低于最低可玩版本的客户端收到强制更新，且响应里带着可直接展示的文案")
    void outdatedClientIsForcedToUpdateWithNotice() throws Exception {
        String min = configs.stringParam("RELEASE_MIN_SUPPORTED_VERSION");
        String latest = configs.stringParam("RELEASE_LATEST_VERSION");

        JsonNode old = postJson(VERSION_URL, new AppVersionReq("0.0.1", "p7"));
        assertThat(old.get("forceUpdate").asBoolean()).as("0.0.1 低于最低可玩版本 %s", min).isTrue();
        assertThat(old.get("latest").asText()).isEqualTo(latest);
        assertThat(old.get("notice").asText()).as("文案必须下发，不能硬编码进客户端").isNotBlank();

        JsonNode current = postJson(VERSION_URL, new AppVersionReq(latest, "p7"));
        assertThat(current.get("forceUpdate").asBoolean()).isFalse();
        // 不强制更新时不该打扰玩家。序列化可能省略 null 字段，所以「缺失」与「JSON null」都算合格
        JsonNode notice = current.get("notice");
        assertThat(notice == null || notice.isNull()).as("不该下发文案，实际=%s", current).isTrue();

        // 4. 客服/退款入口：本 profile 没配 WECHAT_SUPPORT_* ⇒ 下发 null，但**字段要出现**，
        // 客户端据此显示入口并说明未配置（藏起来等于提审时「没有这个入口」）。
        // 配了的那条路由 SupportEntryEndpointTest 用它自己的上下文验。
        JsonNode support = current.get("support");
        assertThat(support == null || support.isNull())
                .as("未配置时下发 null（缺失或 JSON null 都算），实际=%s", current).isTrue();

        // 攒批策略必须随版本检查下发：客户端没有配置表加载器，写死就是硬编码，而且会与服务端漂移。
        // 下发的是「秒」而不是毫秒 —— 漏了换算的症状是攒批窗口只有 10 毫秒，也就是禁止项说的逐条上报
        JsonNode policy = current.get("trackPolicy");
        assertThat(policy).as("响应必须带埋点攒批策略").isNotNull();
        assertThat(policy.get("maxBatchSize").asInt()).isEqualTo((int) configs.longParam("TRACK_BATCH_MAX_SIZE"));
        assertThat(policy.get("flushSeconds").asInt()).isEqualTo((int) configs.longParam("TRACK_BATCH_FLUSH_SECONDS"));

        // 客户端网络层与对时的参数同理：这些数住在 global 表里，而**客户端没有配置表加载器**
        // （global.json 不进包）⇒ 客户端拿不到表，写死一份就会与服务端悄悄漂移
        // （症状是「谁都没报错」的偏差）。它们**必须在第一个请求之前**就位
        // （退避、超时、离线队列上限决定第一个请求怎么发）⇒ 只能随版本检查下发，
        // 而不是随 /player/init（那个要登录之后才有）。
        JsonNode tuning = current.get("networkTuning");
        assertThat(tuning).as("响应必须带客户端网络层与对时参数").isNotNull();
        assertThat(tuning.get("maxRetryAttempts").asInt())
                .as("重试次数必须来自 global 表").isEqualTo((int) configs.longParam("NET_RETRY_MAX_ATTEMPTS"));
        assertThat(tuning.get("retryBaseDelayMs").asInt())
                .as("退避起始时长必须来自 global 表").isEqualTo((int) configs.longParam("NET_RETRY_BASE_DELAY_MS"));
        assertThat(tuning.get("retryMaxDelayMs").asInt())
                .as("退避上限必须来自 global 表").isEqualTo((int) configs.longParam("NET_RETRY_MAX_DELAY_MS"));
        assertThat(tuning.get("offlineQueueMax").asInt())
                .as("离线队列上限必须来自 global 表").isEqualTo((int) configs.longParam("NET_OFFLINE_QUEUE_MAX"));
        assertThat(tuning.get("requestTimeoutMs").asInt())
                .as("单请求超时必须为正（它不在 global 表里，是客户端自己的数）").isPositive();
        // 对时参数：表里是 DECIMAL（0.2 / 3.0），下发的是定点 ×10000（2000 / 30000）。
        // 漏乘的症状是「alpha 变成 0.2 倍」⇒ 偏移平滑几乎不生效，倒计时会逐次跳变。
        assertThat(tuning.get("timeSyncAlphaFixed").asInt())
                .as("平滑系数必须按定点 ×10000 下发（不是表里的比率）")
                .isEqualTo((int) configs.fixedParam("TIME_SYNC_ALPHA"));
        assertThat(tuning.get("timeSyncJitterFactorFixed").asInt())
                .as("抖动剔除倍数必须按定点 ×10000 下发")
                .isEqualTo((int) configs.fixedParam("TIME_SYNC_JITTER_FACTOR"));
        assertThat(tuning.get("timeSyncInitialBestRttMs").asInt())
                .as("初始最佳 RTT 兜底必须来自 global 表")
                .isEqualTo((int) configs.longParam("TIME_SYNC_INITIAL_BEST_RTT_MS"));
    }

    @Test
    @DisplayName("灰度与强制更新正交：未登录的人不进灰度（灰度批次里的崩溃必须能归因到具体玩家）")
    void grayExcludesAnonymousAndIsIndependentOfForceUpdate() throws Exception {
        JsonNode anonymous = postJson(VERSION_URL, new AppVersionReq("0.0.1", null));
        assertThat(anonymous.get("forceUpdate").asBoolean()).isTrue();
        assertThat(anonymous.get("grayEnabled").asBoolean()).as("未登录不进灰度").isFalse();

        // 同一个玩家的灰度判定必须每次一致，否则他刷新一次就可能从灰度里掉出去
        boolean first = postJson(VERSION_URL, new AppVersionReq("1.0.0", "stable-player")).get("grayEnabled").asBoolean();
        for (int i = 0; i < 20; i++) {
            assertThat(postJson(VERSION_URL, new AppVersionReq("1.0.0", "stable-player")).get("grayEnabled").asBoolean())
                    .isEqualTo(first);
        }
    }

    @Test
    @DisplayName("缺少客户端版本号被拒（16004）：不知道版本就无法判断要不要强制更新")
    void missingClientVersionIsRejected() throws Exception {
        JsonNode root = postRoot(VERSION_URL, null, new AppVersionReq(" ", "p8"));
        assertThat(root.get("code").asInt()).isEqualTo(ErrorCode.RELEASE_VERSION_MISSING.code());
    }

    // ---------- 验收 7：配置热更 ----------

    @Test
    @DisplayName("配置热更：带令牌可调，文件没动过时如实回答「一张都没换」")
    void configReloadReportsWhatItActuallyChanged() throws Exception {
        // 仓库里的表在这条用例里没被改动，所以 changed 必然是空数组 —— 那也是一个要如实说出来的结果
        // （它是「我改的表到底是不是这张」的复核手段），不是错误。
        // 真正的「改了文件就生效」由 ConfigRegistryReloadTest 在临时目录副本上验。
        JsonNode data = okData(postWithOpsToken(RELOAD_URL, OPS_TOKEN));

        assertThat(data.get("changed")).as("没有文件改动就该是空数组：%s", data).isEmpty();
        assertThat(data.get("version").asText()).as("要报出热更后 live 的清单版本").isNotBlank();
    }

    @Test
    @DisplayName("配置热更没令牌一律拒绝：那是能改变全服数值的动作")
    void configReloadRefusesWithoutToken() throws Exception {
        assertThat(codeOf(postWithOpsToken(RELOAD_URL, null)))
                .as("热更能改全服数值，不能是任何人都能打的端点")
                .isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());
    }

    @Test
    @DisplayName("验收7：客户端 hash 与服务端一致时不需要更新；差一张或 hash 不同就要拉新表")
    void manifestReportsOutdatedTablesByHash() throws Exception {
        JsonNode full = postJson(MANIFEST_URL, new ConfigManifestReq(Map.of()));
        assertThat(full.get("version").asText()).isEqualTo(assembler.clientManifest().manifestVersion());
        JsonNode tables = full.get("tables");
        assertThat(tables.size()).as("清单只列**白名单内**的表（收口清单 #2287 ⑤：客户端热更首版限于显式白名单）")
                .isEqualTo(assembler.hotUpdateTables().size());
        assertThat(tables.get(0).get("name").asText()).isEqualTo("notice");
        assertThat(assembler.manifest().tables()).as("运维审计仍覆盖全部表")
                .hasSize(configs.tableNames().size());
        assertThat(full.get("outdated").size()).as("客户端一张表都没有 ⇒ 全都要拉").isEqualTo(tables.size());

        // 用服务端下发的 hash 回填 ⇒ 无需更新
        Map<String, String> upToDate = new HashMap<>();
        for (JsonNode meta : tables) {
            upToDate.put(meta.get("name").asText(), meta.get("hash").asText());
        }
        JsonNode none = postJson(MANIFEST_URL, new ConfigManifestReq(upToDate));
        assertThat(none.get("outdated").size()).isZero();

        upToDate.put("global", "irrelevant-stale-hash");
        assertThat(postJson(MANIFEST_URL, new ConfigManifestReq(upToDate)).get("outdated"))
                .as("白名单外 global 的自报 hash 不得进入客户端更新列表").isEmpty();

        // 只把白名单内那张表的 hash 改掉一位 ⇒ 只有它需要更新
        // （白名单外的表根本不在清单里 ⇒ 改它的 hash 不会让 outdated 变化）
        String whitelisted = tables.get(0).get("name").asText();
        upToDate.put(whitelisted, upToDate.get(whitelisted) + "-stale");
        JsonNode one = postJson(MANIFEST_URL, new ConfigManifestReq(upToDate));
        assertThat(one.get("outdated").size()).isEqualTo(1);
        assertThat(one.get("outdated").get(0).asText()).isEqualTo(whitelisted);
    }

    @Test
    @DisplayName("客户端下载清单只有 notice 且带 hash，运维全量表仍可审计")
    void manifestCarriesVersionAndHashPerTable() throws Exception {
        JsonNode full = postJson(MANIFEST_URL, new ConfigManifestReq(Map.of()));
        for (JsonNode meta : full.get("tables")) {
            String name = meta.get("name").asText();
            assertThat(meta.get("hash").asText()).as("表 %s 缺 hash", name).isNotBlank();
            assertThat(meta.get("version").asText()).as("表 %s 缺版本号", name).isNotBlank();
            if ("notice".equals(name)) {
                assertThat(meta.get("version").asText()).isEqualTo(String.valueOf(configs.rawTable("notice").version()));
            }
        }
    }

    @Test
    @DisplayName("热更范围与 B16 §5 要求的三类一致：配置表、引导脚本、活动")
    void hotUpdateScopeCoversTheThreeRequiredCategories() {
        assertThat(assembler.hotUpdateScope()).containsExactlyInAnyOrder("CONFIG", "GUIDE", "ACTIVITY");
    }

    // ---------- 辅助 ----------

    private static List<TrackEvent> events(int count) {
        List<TrackEvent> out = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            out.add(new TrackEvent("evt_" + i, 1000L + i, Map.of("index", String.valueOf(i))));
        }
        return out;
    }

    private JsonNode postTrack(List<TrackEvent> events, String playerId) throws Exception {
        return okData(postRoot(TRACK_URL, playerId, new TrackBatchReq(null, events)));
    }

    private JsonNode postJson(String url, Object req) throws Exception {
        return okData(postRoot(url, null, req));
    }

    private JsonNode postRoot(String url, String playerId, Object req) throws Exception {
        MockHttpServletRequestBuilder builder = post(url)
                .contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(req));
        if (playerId != null) {
            builder = builder.header(PLAYER_HEADER, playerId);
        }
        MvcResult result = mockMvc.perform(builder).andExpect(status().isOk()).andReturn();
        // MockMvc 默认按 ISO-8859-1 解码响应体，中文提示会变乱码
        return JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private static JsonNode okData(JsonNode root) {
        assertThat(root.get("code").asInt())
                .as("业务码必须为 0，实际响应=%s", root).isZero();
        return root.get("data");
    }

    /**
     * 读运维读数（带对令牌）。
     *
     * <p>令牌字面量与 {@code application-test.yml} 的 {@code ironoath.ops.token} 必须一致 ——
     * 两处不同步的症状是所有鉴权用例都以同一句"令牌不匹配"失败，看不出是测试坏了还是闸门坏了。
     * 与 {@code SeasonSettleAuthTest} 用的是同一个值。
     */
    private JsonNode ingestHealth() throws Exception {
        return okData(getRoot("/ops/ingest", OPS_TOKEN));
    }

    /** 带 {@code clientVersion} 参数的 startup 事件 —— 崩溃率的分母。 */
    private static List<TrackEvent> startupEvents(String clientVersion, int count) {
        return eventsWithVersion("startup", clientVersion, count);
    }

    /** 同样带版本、但事件名不是 startup 的干扰项。 */
    private static List<TrackEvent> loginEvents(String clientVersion, int count) {
        return eventsWithVersion("login", clientVersion, count);
    }

    private static List<TrackEvent> eventsWithVersion(String name, String clientVersion, int count) {
        List<TrackEvent> out = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            out.add(new TrackEvent(name, 1_700_000_000_000L + i, Map.of("clientVersion", clientVersion)));
        }
        return out;
    }

    /** 读崩溃率看板；{@code windowSeconds} 传 null 表示不带这个参数（即默认查满保留期）。 */
    private JsonNode dashboard(Integer windowSeconds) throws Exception {
        String url = windowSeconds == null ? CRASH_DASHBOARD_URL
                : CRASH_DASHBOARD_URL + "?windowSeconds=" + windowSeconds;
        return okData(getRoot(url, OPS_TOKEN));
    }

    private static JsonNode versionRow(JsonNode dashboard, String clientVersion) {
        for (JsonNode row : dashboard.get("rows")) {
            if (clientVersion.equals(row.get("clientVersion").asText())) {
                return row;
            }
        }
        throw new AssertionError("看板里没有 " + clientVersion + " 这一行：" + dashboard);
    }

    /** 用例自己从配置表解析保留期最大天数：与服务端共用一个私有方法会把这条断言变成同义反复。 */
    private int maxRetentionDays() {
        int max = 0;
        for (String part : configs.stringParam("DASHBOARD_RETENTION_DAYS").split(",")) {
            String trimmed = part.trim();
            if (!trimmed.isEmpty()) {
                max = Math.max(max, Integer.parseInt(trimmed));
            }
        }
        return max;
    }

    /** 发一条 POST，带运维令牌；{@code opsToken} 传 null 表示根本不带那个头。 */
    private JsonNode postWithOpsToken(String url, String opsToken) throws Exception {
        var builder = post(url).contentType(MediaType.APPLICATION_JSON).content("{}");
        if (opsToken != null) {
            builder = builder.header(OpsTokenGuard.HEADER, opsToken);
        }
        MvcResult result = mockMvc.perform(builder).andExpect(status().isOk()).andReturn();
        return JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    /** 发一条 GET。{@code opsToken} 传 null 表示根本不带那个头。 */
    private JsonNode getRoot(String url, String opsToken) throws Exception {
        var builder = get(url);
        if (opsToken != null) {
            builder = builder.header(OpsTokenGuard.HEADER, opsToken);
        }
        MvcResult result = mockMvc.perform(builder).andExpect(status().isOk()).andReturn();
        return JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private static int codeOf(JsonNode root) {
        return root.get("code").asInt();
    }
}
