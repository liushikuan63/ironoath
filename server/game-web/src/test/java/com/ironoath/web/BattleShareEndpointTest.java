package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doCallRealMethod;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.reward.RewardService;
import com.ironoath.web.battle.BattleReport;
import com.ironoath.web.battle.BattleReportService;
import com.ironoath.web.battle.BattleReportStore;
import com.ironoath.web.dto.generated.AllianceCreateReq;
import com.ironoath.web.dto.generated.AllianceIdReq;
import com.ironoath.web.dto.generated.AllianceReviewReq;
import com.ironoath.web.dto.generated.AllianceSelfReq;
import com.ironoath.web.dto.generated.ChatChannel;
import com.ironoath.web.dto.generated.ChatListReq;
import com.ironoath.web.dto.generated.ChatSendReq;
import com.ironoath.web.dto.generated.ChallengeStageReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.ReportShareReq;
import com.ironoath.web.dto.generated.ShareChannel;
import com.ironoath.web.dto.generated.SquadCreateReq;
import com.ironoath.web.dto.generated.SquadIdReq;
import com.ironoath.web.dto.generated.SquadSelfReq;
import com.ironoath.web.dto.generated.StageUnit;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import com.ironoath.web.social.SocialStore;

/**
 * 职责：B22 §一 2「战报分享到聊天」的端到端验证 —— 验收 4 的三条（只能分享自己的、
 * 频道成员收得到且可点开回放、内容安全送检）+ 两条自己长出来的边界（非成员打不开、退盟即失效）。
 * 依赖：Spring Boot Test + MockMvc + 内存存储。
 *
 * <p><b>为什么用关卡战报做夹具</b>：它是本仓库里最便宜的一条"真的产生一份战报"的路
 * （不用世界地图、不用行军等待），而夹具必须走生产入口 —— 手搓一份 BattleReport 就是在测
 * 一个生产不再产生的形状。
 *
 * <p><b>分享的消息按正文里的 [report:id] 认</b>：这是服务端与客户端的约定
 * （`BattleReportService.shareText` ↔ 客户端 `ChatPanel.parseSharedReport`），
 * 用例断言的正是"收得到的那条里带得出被分享的战报 id"。
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class BattleShareEndpointTest {

    private static final String PLAYER_HEADER = "X-Player-Id";
    private static final String STAGE_1 = "stage_01_01";
    private static final String UNIT = "unit_infantry_t1";

    @Autowired private MockMvc mockMvc;
    @Autowired private PlayerInitService playerInitService;
    @Autowired private PlayerRepository players;
    @Autowired private ArmyRepository armies;
    @Autowired private BattleReportService battleReports;
    @SpyBean private BattleReportStore reports;
    @SpyBean private SocialStore socialStore;
    @SpyBean private RewardService rewards;
    @Autowired private ConfigRegistry configs;

    @Test
    void reportPagesRespectWireBudgetAndResumeAtTheStrictSuccessor() throws Exception {
        String owner = newPlayer(10);
        BattleReport sample = reports.findById(challengeOnce(owner)).orElseThrow();
        long budget = configs.longParam("PERF_PAYLOAD_MAX_BYTES");
        long stamp = sample.createdAt() + 1;
        String label = "关卡守军🏰".repeat(45);
        for (int i = 0; i < 96; i++) {
            reports.save(copyReport(sample, "report-" + i, label, stamp));
        }
        List<String> wanted = reports.reportsOf(owner).stream().map(BattleReport::reportId).toList();
        JsonNode legacy = get200("/battle/reports", owner);
        assertThat(legacy.has("hasMore")).isFalse();
        assertThat(legacy.get("reports").size()).isEqualTo(wanted.size());
        List<String> ids = new ArrayList<>();
        String next = "/battle/reports?paged=true";
        int pages = 0;
        while (true) {
            byte[] body = mockMvc.perform(get(next).header(PLAYER_HEADER, owner)
                    .header("X-Trace-Id", "t".repeat(64))).andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsByteArray();
            assertThat(body.length).isLessThanOrEqualTo((int) budget);
            JsonNode page = okData(JsonUtils.readTree(new String(body, StandardCharsets.UTF_8)));
            JsonNode rows = page.required("reports");
            assertThat(rows.size()).isPositive();
            rows.forEach(row -> ids.add(row.required("reportId").asText()));
            assertThat(++pages).isLessThanOrEqualTo(wanted.size());
            if (!page.required("hasMore").asBoolean()) break;
            if (pages == 1) reports.save(copyReport(sample, "inserted", label, stamp + 1));
            JsonNode last = rows.get(rows.size() - 1);
            next = "/battle/reports?paged=true&afterCreatedAt=" + last.required("createdAt").asLong()
                    + "&afterReportId=" + last.required("reportId").asText();
        }
        assertThat(pages).isGreaterThan(1);
        assertThat(ids).containsExactlyElementsOf(wanted);
        assertThat(get200("/battle/reports?paged=true", newPlayer(10)).required("reports").size()).isZero();
    }

    @Test
    void oversizedBriefFailsRatherThanSkippingOrReturningAnEmptyContinuation() throws Exception {
        String owner = newPlayer(10);
        BattleReport sample = reports.findById(challengeOnce(owner)).orElseThrow();
        int budget = Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"));
        long stamp = sample.createdAt() + 1;
        reports.save(copyReport(sample, "wide", "甲".repeat(budget / 3 + 1), stamp));
        reports.save(copyReport(sample, "head", "守军", stamp + 1));
        JsonNode first = get200("/battle/reports?paged=true", owner);
        assertThat(first.required("hasMore").asBoolean()).isTrue();
        assertThat(first.required("reports").size()).isEqualTo(1);
        assertThat(first.required("reports").get(0).required("reportId").asText()).isEqualTo("head");
        JsonNode error = getRaw("/battle/reports?paged=true&afterCreatedAt=" + (stamp + 1) + "&afterReportId=head", owner);
        assertThat(error.required("code").asInt()).isEqualTo(ErrorCode.SYSTEM_ERROR.code());
        assertThat(error.required("data").isNull()).isTrue();
    }

    @Test
    void invalidReportCursorsDoNotRestartTheList() throws Exception {
        String owner = newPlayer(10);
        for (String query : List.of("paged=true&afterCreatedAt=0", "paged=true&afterReportId=abc",
                "paged=true&afterCreatedAt=", "paged=true&afterCreatedAt=9223372036854775808&afterReportId=a",
                "paged=true&afterCreatedAt=-1&afterReportId=abc", "paged=true&afterCreatedAt=no&afterReportId=a",
                "paged=true&afterCreatedAt=0&afterReportId=", "afterCreatedAt=0&afterReportId=abc")) {
            assertThat(getRaw("/battle/reports?" + query, owner).required("code").asInt())
                    .as(query).isEqualTo(ErrorCode.PARAM_INVALID.code());
        }
    }

    private static BattleReport copyReport(BattleReport r, String id, String name, long stamp) {
        return new BattleReport(id, r.ownerId(), r.attackerId(), r.defenderId(), name, r.attackerName(),
                r.battleType(), r.attackerHeroIds(), r.defenderHeroIds(), r.result(), stamp, r.expiresAt());
    }

    @BeforeEach
    void resetStores() {
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryArmyStore) armies).clear();
        socialStore.clear();
    }

    @Test
    @DisplayName("同一分享回执丢失后重放，频道只留首条，换请求号仍按聊天窗口计数")
    void replayedShareKeepsOneMessageAndOneRateLimitSlot() throws Exception {
        String leader = newPlayer(10);
        post200("/alliance/create", leader, new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON"));
        String reportId = challengeOnce(leader);
        var request = new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE);
        JsonNode first = post200("/battle/share", leader, request);
        JsonNode replay = postRaw("/battle/share", leader, request);
        List<JsonNode> messages = messagesIn(leader, ChatChannel.ALLIANCE, null);
        assertThat(messages).as("重放码 %s，聊天消息数", replay.get("code")).hasSize(1);
        assertThat(messages.get(0).get("messageId")).isEqualTo(first.get("messageId"));
        assertThat(replay.get("code").asInt()).isEqualTo(ErrorCode.REQUEST_DUPLICATED.code());

        for (int i = 0; i < 2; i++) {
            post200("/battle/share", leader, new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));
        }
        JsonNode limited = postRaw("/battle/share", leader,
                new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));
        assertThat(limited.get("code").asInt()).isEqualTo(ErrorCode.SOCIAL_CHAT_RATE_LIMITED.code());
        assertThat(messagesIn(leader, ChatChannel.ALLIANCE, null)).hasSize(3);
    }

    @Test
    @DisplayName("消息落地后记账中断：原键重试仍报重复，但补齐分享账且保留唯一原消息")
    void duplicateShareRepairsLedgerWithoutReposting() throws Exception {
        String owner = newPlayer(10);
        String key = "SQUAD:" + createSquad(owner, "原小队");
        var request = new ReportShareReq(newRequestId(), challengeOnce(owner), ShareChannel.SQUAD);
        var posted = interruptShare(owner, request, key);

        assertDuplicateShare(owner, request);
        // 先查正式账，避免后续打开战报时的修复掩盖重试路径失效。
        assertThat(reports.sharedChannels(request.reportId())).containsExactly(key);
        assertThat(socialStore.chat(key, null, 2)).containsExactly(posted);
    }

    @Test
    @DisplayName("同时属于联盟和小队：已有联盟权限也要在首次打开时补齐小队账")
    void dualMembershipRepairsTheOtherChannelOnFirstOpen() throws Exception {
        String owner = newPlayer(10);
        String member = newPlayer(10);
        String allianceId = post200("/alliance/create", owner,
                new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON")).required("alliance").required("id").asText();
        post200("/alliance/apply", member, new AllianceIdReq(newRequestId(), allianceId));
        post200("/alliance/review", owner, new AllianceReviewReq(newRequestId(), member, true));
        String allianceKey = "ALLIANCE:" + allianceId;
        String squadKey = squadKeyWithMember(owner, member);
        String reportId = challengeOnce(owner);
        post200("/battle/share", owner, new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));
        var request = new ReportShareReq(newRequestId(), reportId, ShareChannel.SQUAD);
        var posted = interruptShare(owner, request, squadKey);
        assertThat(reports.sharedChannels(reportId)).containsExactly(allianceKey);
        assertThat(socialStore.pendingShares(squadKey, reportId, posted.sentAt())).hasSize(1);

        assertThat(get200("/battle/report?reportId=" + reportId, member).required("reportId").asText()).isEqualTo(reportId);
        assertThat(reports.sharedChannels(reportId)).containsExactlyInAnyOrder(allianceKey, squadKey);
        assertThat(socialStore.pendingShares(squadKey, reportId, posted.sentAt())).isEmpty();
        assertThat(socialStore.chat(squadKey, null, 2)).containsExactly(posted);
    }

    @Test
    @DisplayName("正式账已落地：连续三次确认失败仍可分享、重放和读取，再打开时清除原凭据")
    void confirmationFailuresPreserveResultsUntilNextMemberOpen() throws Exception {
        String owner = newPlayer(10);
        String member = newPlayer(10);
        String key = squadKeyWithMember(owner, member);
        String reportId = challengeOnce(owner);
        var request = new ReportShareReq(newRequestId(), reportId, ShareChannel.SQUAD);
        var failure = new IllegalStateException("fixture: confirmShare unavailable");
        doThrow(failure, failure, failure).doCallRealMethod().when(socialStore)
                .confirmShare(eq(key), argThat(share -> request.requestId().equals(share.requestId())));

        JsonNode receipt = post200("/battle/share", owner, request);
        var report = reports.findById(reportId).orElseThrow();
        var pending = new SocialStore.PendingShare(reportId, owner, request.requestId(),
                receipt.required("messageId").asText(), report.expiresAt());
        assertThat(reports.sharedChannels(reportId)).containsExactly(key);
        verify(socialStore).confirmShare(key, pending);
        assertThat(socialStore.pendingShares(key, reportId, report.createdAt())).containsExactly(pending);

        assertDuplicateShare(owner, request);
        verify(socialStore, times(2)).confirmShare(key, pending);
        assertThat(socialStore.pendingShares(key, reportId, report.createdAt())).containsExactly(pending);

        String url = "/battle/report?reportId=" + reportId;
        assertThat(get200(url, member).required("reportId").asText()).isEqualTo(reportId);
        verify(socialStore, times(3)).confirmShare(key, pending);
        assertThat(socialStore.pendingShares(key, reportId, report.createdAt())).containsExactly(pending);
        assertThat(get200(url, member).required("reportId").asText()).isEqualTo(reportId);
        assertThat(socialStore.pendingShares(key, reportId, report.createdAt())).isEmpty();
        assertThat(reports.sharedChannels(reportId)).containsExactly(key);
        assertThat(socialStore.chat(key, null, 2)).extracting(SocialStore.ChatMessage::messageId)
                .containsExactly(pending.messageId());
    }

    @Test
    @DisplayName("分享二次验资格时离队：拒绝后原键可重试，三次成功后才限流")
    void membershipChangeBeforeAppendConsumesNoRateLimitSlot() throws Exception {
        String owner = newPlayer(10);
        String key = "SQUAD:" + createSquad(owner, "原小队");
        String reportId = challengeOnce(owner);
        var request = new ReportShareReq(newRequestId(), reportId, ShareChannel.SQUAD);
        // 仅让第二次资格查询观察到离队，重试时恢复使用真实成员表。
        doCallRealMethod().doReturn(Optional.empty()).doCallRealMethod().when(socialStore).squadOf(owner);
        JsonNode rejected = postRaw("/battle/share", owner, request);
        assertThat(rejected.required("code").asInt()).isEqualTo(ErrorCode.SOCIAL_CHAT_CHANNEL_INVALID.code());
        assertThat(socialStore.chat(key, null, 1)).isEmpty();
        assertThat(reports.sharedChannels(reportId)).isEmpty();
        assertThat(socialStore.pendingShares(key, reportId, reports.findById(reportId).orElseThrow().createdAt())).isEmpty();

        post200("/battle/share", owner, request);
        for (int i = 0; i < 2; i++) {
            post200("/battle/share", owner, new ReportShareReq(newRequestId(), reportId, ShareChannel.SQUAD));
        }
        JsonNode fourth = postRaw("/battle/share", owner, new ReportShareReq(newRequestId(), reportId, ShareChannel.SQUAD));
        assertThat(fourth.required("code").asInt()).isEqualTo(ErrorCode.SOCIAL_CHAT_RATE_LIMITED.code());
        assertThat(socialStore.chat(key, null, 4)).hasSize(3);
    }

    @Test
    @DisplayName("记账静默失效：正式账读回为空时保留原凭据，原键重试补齐且不重发")
    void missingLedgerOnReadbackKeepsPendingShareForRetry() throws Exception {
        String owner = newPlayer(10);
        String key = "SQUAD:" + createSquad(owner, "原小队");
        String reportId = challengeOnce(owner);
        var request = new ReportShareReq(newRequestId(), reportId, ShareChannel.SQUAD);
        doNothing().doCallRealMethod().when(reports).markShared(reportId, key);
        MvcResult result = mockMvc.perform(post("/battle/share").header(PLAYER_HEADER, owner)
                .contentType(MediaType.APPLICATION_JSON).content(JsonUtils.toJson(request)))
                .andExpect(status().isInternalServerError()).andReturn();
        JsonNode error = JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(error.required("code").asInt()).isEqualTo(ErrorCode.SYSTEM_ERROR.code());
        verify(reports).markShared(reportId, key);
        assertThat(reports.sharedChannels(reportId)).isEmpty();
        var messages = socialStore.chat(key, null, 2);
        assertThat(messages).hasSize(1);
        var posted = messages.get(0);
        var pending = new SocialStore.PendingShare(reportId, owner, request.requestId(), posted.messageId(),
                reports.findById(reportId).orElseThrow().expiresAt());
        assertThat(socialStore.pendingShares(key, reportId, posted.sentAt())).containsExactly(pending);

        assertDuplicateShare(owner, request);
        assertThat(reports.sharedChannels(reportId)).containsExactly(key);
        assertThat(socialStore.pendingShares(key, reportId, posted.sentAt())).isEmpty();
        assertThat(socialStore.chat(key, null, 2)).containsExactly(posted);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    @DisplayName("分享被裁剪后，盟员首次打开可补账，已有小队分享仍保留，退盟即失效")
    void memberOpenRepairsClippedShare(boolean sharedToSquad) throws Exception {
        String owner = newPlayer(10);
        String member = newPlayer(10);
        String reportId = challengeOnce(owner);
        List<String> channels = new ArrayList<>();
        if (sharedToSquad) {
            channels.add("SQUAD:" + createSquad(owner, "原小队"));
            post200("/battle/share", owner, new ReportShareReq(newRequestId(), reportId, ShareChannel.SQUAD));
        }
        String allianceId = post200("/alliance/create", owner,
                new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON")).required("alliance").required("id").asText();
        post200("/alliance/apply", member, new AllianceIdReq(newRequestId(), allianceId));
        post200("/alliance/review", owner, new AllianceReviewReq(newRequestId(), member, true));
        String key = "ALLIANCE:" + allianceId;
        var request = new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE);
        clipShare(key, interruptShare(owner, request, key));

        String url = "/battle/report?reportId=" + reportId;
        assertThat(getRaw(url, newPlayer(10)).required("code").asInt()).isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND.code());
        assertThat(reports.sharedChannels(reportId)).containsExactlyElementsOf(channels);
        JsonNode replay = get200(url, member);
        assertThat(replay.required("reportId").asText()).isEqualTo(reportId);
        assertThat(replay.required("result").required("rounds")).isNotEmpty();
        channels.add(key);
        assertThat(reports.sharedChannels(reportId)).containsExactlyInAnyOrderElementsOf(channels);
        post200("/alliance/leave", member, new AllianceSelfReq(newRequestId()));
        assertThat(getRaw(url, member).required("code").asInt()).isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND.code());
    }

    @Test
    @DisplayName("分享人换队后，原键重试及本人照抄分享正文均不能授权新队")
    void retryAndCopiedChatCannotMoveShareToAnotherSquad() throws Exception {
        String owner = newPlayer(10);
        String oldLeader = newPlayer(10);
        String newLeader = newPlayer(10);
        String oldId = createSquad(oldLeader, "原小队");
        String newId = createSquad(newLeader, "新小队");
        post200("/squad/join", owner, new SquadIdReq(newRequestId(), oldId));
        var request = new ReportShareReq(newRequestId(), challengeOnce(owner), ShareChannel.SQUAD);
        String oldKey = "SQUAD:" + oldId;
        var posted = interruptShare(owner, request, oldKey);
        clipShare(oldKey, posted);
        post200("/squad/leave", owner, new SquadSelfReq(newRequestId()));
        post200("/squad/join", owner, new SquadIdReq(newRequestId(), newId));

        assertDuplicateShare(owner, request);
        assertThat(messagesIn(newLeader, ChatChannel.SQUAD, null)).isEmpty();
        post200("/chat/send", owner, new ChatSendReq(newRequestId(), ChatChannel.SQUAD, posted.content(), null));
        assertThat(messagesIn(newLeader, ChatChannel.SQUAD, null))
                .extracting(message -> message.required("content").asText()).containsExactly(posted.content());
        String url = "/battle/report?reportId=" + request.reportId();
        assertThat(getRaw(url, newLeader).required("code").asInt()).isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND.code());
        assertThat(get200(url, oldLeader).required("reportId").asText()).isEqualTo(request.reportId());
        assertThat(reports.sharedChannels(request.reportId())).containsExactly(oldKey);
    }

    @Test
    @DisplayName("并发分享同一请求只发送一次，另一方收到重复提交")
    void concurrentShareAppendsOnlyOnce() throws Exception {
        String leader = newPlayer(10);
        post200("/alliance/create", leader, new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON"));
        var request = new ReportShareReq(newRequestId(), challengeOnce(leader), ShareChannel.ALLIANCE);
        var barrier = new CyclicBarrier(2);
        Callable<Integer> share = () -> {
            barrier.await(10, TimeUnit.SECONDS);
            return postRaw("/battle/share", leader, request).get("code").asInt();
        };
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(share);
            var second = pool.submit(share);
            List<Integer> codes = List.of(first.get(15, TimeUnit.SECONDS), second.get(15, TimeUnit.SECONDS));
            assertThat(messagesIn(leader, ChatChannel.ALLIANCE, null)).as("并发码 %s，聊天消息数", codes).hasSize(1);
            assertThat(codes).containsExactlyInAnyOrder(0, ErrorCode.REQUEST_DUPLICATED.code());
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @DisplayName("尚未入盟的分享失败后，建盟可以用同一请求号重试，空请求号拒绝")
    void shareCanRetryAfterChannelRejection() throws Exception {
        String leader = newPlayer(10);
        String reportId = challengeOnce(leader);
        var request = new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE);
        JsonNode rejected = postRaw("/battle/share", leader, request);
        assertThat(rejected.get("code").asInt()).isEqualTo(ErrorCode.SOCIAL_CHAT_CHANNEL_INVALID.code());
        post200("/alliance/create", leader, new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON"));
        post200("/battle/share", leader, request);
        JsonNode missing = postRaw("/battle/share", leader, new ReportShareReq(" ", reportId, ShareChannel.ALLIANCE));
        assertThat(missing.get("code").asInt()).isEqualTo(ErrorCode.REQUEST_ID_MISSING.code());
        assertThat(messagesIn(leader, ChatChannel.ALLIANCE, null)).hasSize(1);
    }

    @Test
    @DisplayName("只能分享自己的战报：别人的一律回 REPORT_NOT_OWNED，且一条消息都不落频道")
    void onlyOwnReportsCanBeShared() throws Exception {
        String owner = newPlayer(10);
        String reportId = challengeOnce(owner);
        String stranger = newPlayer(10);
        post200("/alliance/create", stranger, new AllianceCreateReq(newRequestId(), "看客联盟", "WATCH"));

        JsonNode root = postRaw("/battle/share", stranger,
                new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));

        assertThat(root.get("code").asInt())
                .as("替别人分享等于替别人公开兵力构成与坐标")
                .isEqualTo(ErrorCode.REPORT_NOT_OWNED.code());
        assertThat(messagesIn(stranger, ChatChannel.ALLIANCE, null))
                .as("被拒的分享不许在频道里留下任何痕迹")
                .isEmpty();
    }

    @Test
    @DisplayName("未入盟的人分享到联盟频道：错误码与 /chat/send 完全一致（不另立一套资格判定）")
    void unaffiliatedPlayerGetsTheSameChannelErrorAsChatSend() throws Exception {
        String loner = newPlayer(10);
        String reportId = challengeOnce(loner);

        JsonNode share = postRaw("/battle/share", loner,
                new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));
        JsonNode chat = postRaw("/chat/send", loner,
                new ChatSendReq(newRequestId(), ChatChannel.ALLIANCE, "喂", null));

        assertThat(share.get("code").asInt()).isEqualTo(ErrorCode.SOCIAL_CHAT_CHANNEL_INVALID.code());
        assertThat(share.get("code").asInt())
                .as("两处资格判定必须同一个码：分享走的就是聊天那条路")
                .isEqualTo(chat.get("code").asInt());
    }

    @Test
    @DisplayName("验收 4：分享落进联盟频道，频道成员读得到那条、且点得开回放")
    void shareLandsInTheChannelAndMembersCanOpenTheReplay() throws Exception {
        String leader = newPlayer(10);
        String member = newPlayer(10);
        String allianceId = post200("/alliance/create", leader,
                new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON")).get("alliance").get("id").asText();
        post200("/alliance/apply", member, new AllianceIdReq(newRequestId(), allianceId));
        post200("/alliance/review", leader, new AllianceReviewReq(newRequestId(), member, true));

        String reportId = challengeOnce(leader);
        // 排除关卡结算本身发放的奖励，单独验证分享操作（B15）。
        clearInvocations(rewards);
        JsonNode resp = post200("/battle/share", leader,
                new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));
        verifyNoInteractions(rewards);
        assertThat(resp.fieldNames()).toIterable()
                .containsExactlyInAnyOrder("reportId", "channel", "messageId", "serverNow");
        assertThat(resp.get("reportId").asText()).isEqualTo(reportId);
        assertThat(resp.get("channel").asText()).isEqualTo("ALLIANCE");
        assertThat(resp.get("messageId").asText()).isNotEmpty();

        // 1) 频道里真的有那条（成员视角读）—— 正文以 [report:<id>] 结尾，客户端据此认出可点开
        List<JsonNode> messages = messagesIn(member, ChatChannel.ALLIANCE, null);
        JsonNode shared = messages.stream()
                .filter(m -> m.path("content").asText().contains("[report:" + reportId + "]"))
                .findFirst().orElse(null);
        assertThat(shared)
                .as("成员必须读得到那条分享：读不到就等于分享没发出去")
                .isNotNull();
        assertThat(shared.get("senderId").asText()).isEqualTo(leader);

        // 2) 成员点得开回放（不是本人也能开 —— 这正是"分享"要的效果）
        JsonNode replay = get200("/battle/report?reportId=" + reportId, member);
        assertThat(replay.get("reportId").asText()).isEqualTo(reportId);
        assertThat(replay.get("result").get("rounds"))
                .as("回放要真有逐回合数据，而不是一个空壳")
                .isNotEmpty();
    }

    @Test
    @DisplayName("分享不等于公开：不在那个频道的人拿着同一个 id 也打不开")
    void nonMembersCannotOpenSharedReport() throws Exception {
        String leader = newPlayer(10);
        String stranger = newPlayer(10);
        post200("/alliance/create", leader, new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON"));
        String reportId = challengeOnce(leader);
        post200("/battle/share", leader, new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));

        JsonNode root = getRaw("/battle/report?reportId=" + reportId, stranger);
        assertThat(root.get("code").asInt())
                .as("可见范围跟着频道走：不是成员就与没分享过一样")
                .isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND.code());
    }

    @Test
    @DisplayName("退盟即失效：分享的可见范围按「此刻在不在那个频道」算")
    void leavingTheAllianceRevokesAccess() throws Exception {
        String leader = newPlayer(10);
        String member = newPlayer(10);
        String allianceId = post200("/alliance/create", leader,
                new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON")).get("alliance").get("id").asText();
        post200("/alliance/apply", member, new AllianceIdReq(newRequestId(), allianceId));
        post200("/alliance/review", leader, new AllianceReviewReq(newRequestId(), member, true));

        String reportId = challengeOnce(leader);
        post200("/battle/share", leader, new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));
        assertThat(get200("/battle/report?reportId=" + reportId, member).get("reportId").asText())
                .as("退盟之前看得到").isEqualTo(reportId);

        post200("/alliance/leave", member, new AllianceSelfReq(newRequestId()));

        assertThat(getRaw("/battle/report?reportId=" + reportId, member).get("code").asInt())
                .as("离开频道之后就读不到了 —— 与 /chat/list 同一条口径（拉不到那个频道的消息）")
                .isEqualTo(ErrorCode.BATTLE_REPORT_NOT_FOUND.code());
    }

    @Test
    @DisplayName("分享走聊天限流：同一条战报 10 秒内第 4 次被拒（禁止项：不许为分享新开绕限流的通道）")
    void shareReusesTheChatRateLimiter() throws Exception {
        String leader = newPlayer(10);
        post200("/alliance/create", leader, new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON"));
        String reportId = challengeOnce(leader);

        for (int i = 0; i < 3; i++) {
            post200("/battle/share", leader, new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));
        }
        JsonNode fourth = postRaw("/battle/share", leader,
                new ReportShareReq(newRequestId(), reportId, ShareChannel.ALLIANCE));

        assertThat(fourth.get("code").asInt())
                .as("同一内容限流窗口内只能发 3 次（global.CHAT_RATE_LIMIT_*）——"
                        + "分享若能绕开它，就等于给了一条刷屏通道")
                .isEqualTo(ErrorCode.SOCIAL_CHAT_RATE_LIMITED.code());
        assertThat(messagesIn(leader, ChatChannel.ALLIANCE, null))
                .as("被限流那次不许落库")
                .hasSize(3);
    }

    @Test
    @DisplayName("过期战报不能分享：说清楚是过期，而不是往频道里贴一条点开就报错的链接")
    void expiredReportCannotBeShared() throws Exception {
        String leader = newPlayer(10);
        post200("/alliance/create", leader, new AllianceCreateReq(newRequestId(), "铁誓同盟", "IRON"));
        String freshId = challengeOnce(leader);
        // 领域记录从存储端口读（列表端点给的是展示视图，构造夹具要的是那条真实记录）
        BattleReport fresh = reports.reportsOf(leader).get(0);

        // 造一份"一生下来就过期"的战报：字段与生产产出的一模一样，只有过期时刻不同
        // （同 MonsterHuntEndpointTest 那条惰性清理用例的手法：过期是时间流逝的自然结果，
        // 服务端没有、也不该有"写一份过期战报"的入口，所以直接落存储端口）
        BattleReport expired = new BattleReport("battle_share_expired", fresh.ownerId(),
                fresh.attackerId(), fresh.defenderId(), fresh.defenderName(), fresh.attackerName(),
                fresh.battleType(), fresh.attackerHeroIds(), fresh.defenderHeroIds(),
                fresh.result(), fresh.createdAt(), fresh.createdAt());
        reports.save(expired);

        assertThat(freshId).isNotBlank();
        JsonNode root = postRaw("/battle/share", leader,
                new ReportShareReq(newRequestId(), expired.reportId(), ShareChannel.ALLIANCE));
        assertThat(root.get("code").asInt())
                .as("与「回放已过期」同一个码：分享一条点开就报错的链接不如当场说清楚")
                .isEqualTo(ErrorCode.BATTLE_REPORT_EXPIRED.code());
        assertThat(messagesIn(leader, ChatChannel.ALLIANCE, null)).isEmpty();
    }

    // ---------- 夹具 ----------

    private String squadKeyWithMember(String owner, String member) throws Exception {
        String id = createSquad(owner, "原小队");
        post200("/squad/join", member, new SquadIdReq(newRequestId(), id));
        return "SQUAD:" + id;
    }

    private String createSquad(String leader, String name) throws Exception {
        return post200("/squad/create", leader, new SquadCreateReq(newRequestId(), name))
                .required("squad").required("id").asText();
    }

    /** 只打断第一次记账，保留真实请求键、频道写入和后续补账行为。 */
    private SocialStore.ChatMessage interruptShare(String owner, ReportShareReq request, String key) throws Exception {
        var failure = new IllegalStateException("fixture: interrupted before markShared");
        doThrow(failure).doCallRealMethod().when(reports).markShared(request.reportId(), key);
        MvcResult result = mockMvc.perform(post("/battle/share").header(PLAYER_HEADER, owner)
                .contentType(MediaType.APPLICATION_JSON).content(JsonUtils.toJson(request)))
                .andExpect(status().isInternalServerError()).andReturn();
        assertThat(result.getResolvedException()).isSameAs(failure);
        JsonNode error = JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(error.required("code").asInt()).isEqualTo(ErrorCode.SYSTEM_ERROR.code());
        assertThat(reports.sharedChannels(request.reportId())).doesNotContain(key);
        List<SocialStore.ChatMessage> messages = socialStore.chat(key, null, 2);
        assertThat(messages).hasSize(1);
        var posted = messages.get(0);
        assertThat(posted.senderId()).isEqualTo(owner);
        assertThat(posted.content()).isEqualTo(BattleReportService.shareText(reports.findById(request.reportId()).orElseThrow()));
        return posted;
    }

    private void assertDuplicateShare(String owner, ReportShareReq request) throws Exception {
        JsonNode replay = postRaw("/battle/share", owner, request);
        assertThat(replay.required("code").asInt()).isEqualTo(ErrorCode.REQUEST_DUPLICATED.code());
    }

    private void clipShare(String key, SocialStore.ChatMessage posted) {
        int cap = Math.toIntExact(configs.longParam("CHAT_LOCAL_HISTORY_MAX"));
        for (int i = 0; i < cap; i++) {
            socialStore.appendChat(key, new SocialStore.ChatMessage("clip-" + i, posted.channel(),
                    posted.senderId(), posted.senderName(), "消息" + i, posted.sentAt() + i + 1), cap);
        }
        assertThat(socialStore.chat(key, null, cap + 1)).hasSize(cap)
                .extracting(SocialStore.ChatMessage::messageId).doesNotContain(posted.messageId());
    }

    /** 一个达到联盟门槛（10 级）的玩家，余额备足建盟要花的金币。 */
    private String newPlayer(int cityLevel) {
        String playerId = playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(), "分享测试", 1_700_000_000_000L, ""))
                .playerId();
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        save.setCityLevel(cityLevel);
        PlayerResourceState gold = save.resources().get("GOLD");
        if (gold != null) {
            save.putResource("GOLD", new PlayerResourceState(
                    100_000L, gold.cap(), gold.protectedAmount(), gold.perHour(), gold.lastSettle()));
        }
        players.save(save);
        return playerId;
    }

    /** 打一关拿一份真实战报（1 个兵必输，但输赢都会留下可回放的记录）。 */
    private String challengeOnce(String playerId) throws Exception {
        if (armies.findByPlayerId(playerId).isEmpty()) {
            armies.insertIfAbsent(playerId, new ArmyState());
        }
        ArmyState army = armies.findByPlayerId(playerId).orElseThrow();
        long version = armies.versionOf(playerId);
        army.add(UNIT, 1L);
        armies.save(playerId, army, version);
        return post200("/stage/challenge", playerId,
                new ChallengeStageReq(newRequestId(), STAGE_1, List.of(new StageUnit(UNIT, 1L)), List.of()))
                .get("reportId").asText();
    }

    private List<JsonNode> messagesIn(String playerId, ChatChannel channel, String toPlayerId)
            throws Exception {
        JsonNode data = post200("/chat/list", playerId,
                new ChatListReq(channel, toPlayerId, null, 50));
        List<JsonNode> out = new ArrayList<>();
        data.get("messages").forEach(out::add);
        return out;
    }

    private static String newRequestId() {
        return "req-" + UUID.randomUUID();
    }

    private JsonNode get200(String url, String playerId) throws Exception {
        return okData(perform(get(url).header(PLAYER_HEADER, playerId)));
    }

    private JsonNode getRaw(String url, String playerId) throws Exception {
        return perform(get(url).header(PLAYER_HEADER, playerId));
    }

    private JsonNode post200(String url, String playerId, Object req) throws Exception {
        return okData(perform(post(url)
                .header(PLAYER_HEADER, playerId)
                .contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(req))));
    }

    private JsonNode postRaw(String url, String playerId, Object req) throws Exception {
        return perform(post(url)
                .header(PLAYER_HEADER, playerId)
                .contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(req)));
    }

    private JsonNode perform(MockHttpServletRequestBuilder builder) throws Exception {
        MvcResult result = mockMvc.perform(builder).andExpect(status().isOk()).andReturn();
        return JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private static JsonNode okData(JsonNode root) {
        assertThat(root.get("code").asInt())
                .as("期望成功，实际：" + root).isZero();
        return root.get("data");
    }
}
