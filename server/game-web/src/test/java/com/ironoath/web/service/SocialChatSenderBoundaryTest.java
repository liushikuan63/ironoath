package com.ironoath.web.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.ApplicationEventPublisher;

import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.social.Alliance;
import com.ironoath.core.social.Squad;
import com.ironoath.web.dto.generated.ChatChannel;
import com.ironoath.web.dto.generated.ChatMessageView;
import com.ironoath.web.dto.generated.ChatSendReq;
import com.ironoath.web.lock.InJvmPlayerLock;
import com.ironoath.web.nation.NationLeaders;
import com.ironoath.web.nation.NationMembership;
import com.ironoath.web.nation.NationStore;
import com.ironoath.web.quest.QuestEvents;
import com.ironoath.web.reward.PlayerWallet;
import com.ironoath.web.security.ContentSecurityClient;
import com.ironoath.web.security.ContentSecurityClient.Scene;
import com.ironoath.web.security.ContentSecurityClient.Verdict;
import com.ironoath.web.security.ContentSecurityGuard;
import com.ironoath.web.social.ChatAcceptedEvent;
import com.ironoath.web.social.HelpRequestRegistrar;
import com.ironoath.web.social.SocialRulesAssembler;
import com.ironoath.web.social.SocialStore;
import com.ironoath.core.social.ChatRateLimiter;
import com.ironoath.web.store.memory.InMemorySocialStore;
import com.ironoath.web.ws.PushGateway;
import com.ironoath.web.ws.SocialPushPublisher;

/**
 * 从公开聊天发送入口验证发送者存档的复用与读取范围。
 * 真实规则、内存社交存储、玩家锁和内容安全守卫负责业务，玩家仓储与外部送检端口记录调用。
 *
 * <p>普通公开频道的送检与消息共享一次整档读取；私信通知有独立昵称读取，
 * 有序 WORLD 投递有两次成员资格复核。这些读取分别验收，不能笼统要求所有路径只读一次。
 */
class SocialChatSenderBoundaryTest {
    private static final long NOW = 1_795_823_200_000L;
    private static final String SENDER = "sender";
    private static final String PEER = "peer";
    private static final String TEXT = "集合出发";

    private ConfigRegistry configs;
    private SocialRulesAssembler rules;
    private InMemorySocialStore store;
    private PlayerRepository players;
    private ContentSecurityClient client;
    private ContentSecurityGuard guard;
    private ApplicationEventPublisher events;
    private SocialPushPublisher pushes;
    private SocialAppService service;

    @BeforeEach
    void setUp() throws Exception {
        configs = ConfigRegistry.loadFromDirectory(configDirectory());
        rules = new SocialRulesAssembler(configs);
        store = spy(new InMemorySocialStore());
        players = mock(PlayerRepository.class);
        client = mock(ContentSecurityClient.class);
        when(client.check(anyString(), eq(Scene.SOCIAL_LOG), anyString())).thenReturn(Verdict.ALLOWED);
        guard = new ContentSecurityGuard(client, players);
        events = mock(ApplicationEventPublisher.class);
        pushes = mock(SocialPushPublisher.class);
        service = new SocialAppService(store, rules, players, new InJvmPlayerLock(),
                mock(IdempotencyStore.class), mock(TimeService.class), configs,
                mock(PlayerWallet.class), pushes, mock(ArmyRepository.class),
                mock(AttackGuardService.class), mock(StrategicTargetCircleGuard.class),
                mock(NationStore.class), mock(NationLeaders.class), mock(NationMembership.class),
                mock(CityRepository.class), mock(HelpRequestRegistrar.class), mock(HeroAppService.class),
                mock(QuestEvents.class), events, guard, mock(PushGateway.class),
                new com.ironoath.web.web.ChatResponseBudget(new com.fasterxml.jackson.databind.ObjectMapper(), configs));
    }

    @Test
    @DisplayName("转义后超出历史页预算的正文不落库、不推送，也不消耗重复发送次数")
    void oversizeChatNeverCommits() {
        when(players.findByPlayerId(SENDER)).thenReturn(Optional.empty());
        ChatSendReq oversized = request(ChatChannel.WORLD, "🚩".repeat(1800));
        for (int i = 0; i < 4; i++) {
            assertBiz(() -> service.chatSend(SENDER, oversized, NOW), ErrorCode.SOCIAL_CHAT_CONTENT_INVALID);
        }
        assertThat(store.chat("WORLD", null, 200)).isEmpty();
        verifyNoInteractions(events, pushes);
        var accepted = service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW + 1);
        assertThat(accepted.message().content()).isEqualTo(TEXT);
        assertThat(store.chat("WORLD", null, 200)).hasSize(1);
    }

    @ParameterizedTest
    @EnumSource(value = ChatChannel.class, names = {"WORLD", "ALLIANCE", "SQUAD"})
    @DisplayName("普通公开频道：送检与消息共享一次发送者档，正文和存档不被改写")
    void publicChatReusesSenderForModerationAndMessage(ChatChannel channel) {
        String key = joinChannel(channel);
        PlayerSave save = player(SENDER, "wx:openid-a", "发送者甲");
        PlayerSave before = save.copy();
        when(players.findByPlayerId(SENDER)).thenReturn(Optional.of(save));

        var response = service.chatSend(SENDER, request(channel, "  " + TEXT + "  "), NOW);

        assertMessage(response.message(), channel, SENDER, "发送者甲", TEXT, NOW);
        assertThat(response.serverNow()).isEqualTo(NOW);
        SocialStore.ChatMessage stored = stored(response.message());
        assertThat(store.chat(key, null, 200)).containsExactly(stored);
        verify(events).publishEvent(new ChatAcceptedEvent(key, stored));
        verifyNoMoreInteractions(events);
        verifyNoInteractions(pushes);
        assertThat(save).usingRecursiveComparison().isEqualTo(before);
        verifySenderReads(1);
        verify(client).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
        assertThat(guard.notCheckedCount()).isZero();
    }

    @Test
    @DisplayName("发送者缺档仍回退 id，真实守卫记录未送检且不补读")
    void missingSenderKeepsIdFallbackWithoutAnotherRead() {
        when(players.findByPlayerId(SENDER)).thenReturn(Optional.empty());

        var response = service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW);

        assertMessage(response.message(), ChatChannel.WORLD, SENDER, SENDER, TEXT, NOW);
        assertThat(store.chat("WORLD", null, 200)).containsExactly(stored(response.message()));
        verifySenderReads(1);
        verifyNoInteractions(client);
        assertThat(guard.notCheckedCount()).isEqualTo(1L);
    }

    @Test
    @DisplayName("本地账号保留昵称并记录未送检，不因没有 openid 重读整档")
    void localAccountKeepsNicknameWithoutExternalModeration() {
        when(players.findByPlayerId(SENDER)).thenReturn(Optional.of(player(SENDER, "dev-owned", "本地发送者")));

        var response = service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW);

        assertMessage(response.message(), ChatChannel.WORLD, SENDER, "本地发送者", TEXT, NOW);
        verifySenderReads(1);
        verifyNoInteractions(client);
        assertThat(guard.notCheckedCount()).isEqualTo(1L);
    }

    @Test
    @DisplayName("下一次发送重新读取账号键与昵称，历史消息保持原昵称")
    void nextSendRefreshesAccountAndNickname() {
        when(players.findByPlayerId(SENDER)).thenReturn(
                Optional.of(player(SENDER, "wx:old-openid", "旧昵称")),
                Optional.of(player(SENDER, "wx:new-openid", "新昵称")));

        var first = service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW);
        var next = service.chatSend(SENDER, request(ChatChannel.WORLD, "第二条"), NOW + 1L);

        assertMessage(first.message(), ChatChannel.WORLD, SENDER, "旧昵称", TEXT, NOW);
        assertMessage(next.message(), ChatChannel.WORLD, SENDER, "新昵称", "第二条", NOW + 1L);
        assertThat(store.chat("WORLD", null, 200)).containsExactly(stored(first.message()), stored(next.message()));
        verifySenderReads(2);
        verify(client).check("old-openid", Scene.SOCIAL_LOG, TEXT);
        verify(client).check("new-openid", Scene.SOCIAL_LOG, "第二条");
        verifyNoMoreInteractions(client);
    }

    @Test
    @DisplayName("同一服务不同发送者分别读自己的档与送检身份")
    void differentSendersNeverShareTheirPlayerDocument() {
        when(players.findByPlayerId(SENDER)).thenReturn(Optional.of(player(SENDER, "wx:openid-a", "甲")));
        when(players.findByPlayerId(PEER)).thenReturn(Optional.of(player(PEER, "wx:openid-b", "乙")));

        var first = service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW);
        var next = service.chatSend(PEER, request(ChatChannel.WORLD, TEXT), NOW + 1L);

        assertMessage(first.message(), ChatChannel.WORLD, SENDER, "甲", TEXT, NOW);
        assertMessage(next.message(), ChatChannel.WORLD, PEER, "乙", TEXT, NOW + 1L);
        verify(players).findByPlayerId(SENDER);
        verify(players).findByPlayerId(PEER);
        verifyNoMoreInteractions(players);
        verify(client).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verify(client).check("openid-b", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
    }

    @ParameterizedTest
    @ValueSource(strings = {"null-channel", "null-content", "blank-content"})
    @DisplayName("频道为空或正文为空：在任何玩家读取、送检、落消息之前拒绝")
    void invalidInputDoesNotReadAPlayer(String invalid) {
        ChatChannel channel = invalid.equals("null-channel") ? null : ChatChannel.WORLD;
        String content = invalid.equals("null-content") ? null : invalid.equals("blank-content") ? " \n\t " : TEXT;
        ErrorCode expected = invalid.equals("null-channel") ? ErrorCode.PARAM_INVALID : ErrorCode.SOCIAL_CHAT_CONTENT_INVALID;

        assertBiz(() -> service.chatSend(SENDER, request(channel, content), NOW), expected);

        verifyNoInteractions(players, client, events, pushes);
        assertThat(store.chat("WORLD", null, 200)).isEmpty();
    }

    @Test
    @DisplayName("送检拒绝不落消息；同一请求下一次仍重新读档并可成功")
    void riskyContentRejectsAndNextAttemptReadsAgain() {
        stubSender();
        when(client.check("openid-a", Scene.SOCIAL_LOG, TEXT)).thenReturn(Verdict.RISKY, Verdict.ALLOWED);
        ChatSendReq req = request(ChatChannel.WORLD, TEXT);

        assertBiz(() -> service.chatSend(SENDER, req, NOW), ErrorCode.SOCIAL_CHAT_CONTENT_INVALID);
        assertThat(store.chat("WORLD", null, 200)).isEmpty();
        verifyNoInteractions(events, pushes);
        var recovered = service.chatSend(SENDER, req, NOW + 1L);

        assertMessage(recovered.message(), ChatChannel.WORLD, SENDER, "发送者甲", TEXT, NOW + 1L);
        assertThat(store.chat("WORLD", null, 200)).containsExactly(stored(recovered.message()));
        verifySenderReads(2);
        verify(client, times(2)).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
    }

    @Test
    @DisplayName("送检不可用沿现有口径放行并记数，仍只读发送者一次")
    void unavailableModerationKeepsExistingFailOpenPolicy() {
        stubSender();
        when(client.check("openid-a", Scene.SOCIAL_LOG, TEXT)).thenReturn(Verdict.UNAVAILABLE);

        var response = service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW);

        assertMessage(response.message(), ChatChannel.WORLD, SENDER, "发送者甲", TEXT, NOW);
        assertThat(store.chat("WORLD", null, 200)).containsExactly(stored(response.message()));
        assertThat(guard.notCheckedCount()).isEqualTo(1L);
        verifySenderReads(1);
        verify(client).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
    }

    @Test
    @DisplayName("读档异常原样传播且不送检；下一次发送重新读取并成功")
    void playerReadFailurePropagatesAndCanRetry() {
        var failure = new IllegalStateException("fixture: sender lookup unavailable");
        when(players.findByPlayerId(SENDER)).thenThrow(failure)
                .thenReturn(Optional.of(player(SENDER, "wx:openid-a", "发送者甲")));
        ChatSendReq req = request(ChatChannel.WORLD, TEXT);

        assertThatThrownBy(() -> service.chatSend(SENDER, req, NOW)).isSameAs(failure);
        verifyNoInteractions(client, events, pushes);
        assertThat(store.chat("WORLD", null, 200)).isEmpty();
        var recovered = service.chatSend(SENDER, req, NOW + 1L);

        assertMessage(recovered.message(), ChatChannel.WORLD, SENDER, "发送者甲", TEXT, NOW + 1L);
        verifySenderReads(2);
        verify(client).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
    }

    @Test
    @DisplayName("送检端口抛异常不落消息；重试不缓存上一份玩家档")
    void moderationExceptionDoesNotCacheThePlayerAcrossAttempts() {
        var failure = new IllegalStateException("fixture: moderation transport failed");
        when(players.findByPlayerId(SENDER)).thenReturn(
                Optional.of(player(SENDER, "wx:old-openid", "旧昵称")),
                Optional.of(player(SENDER, "wx:new-openid", "新昵称")));
        when(client.check("old-openid", Scene.SOCIAL_LOG, TEXT)).thenThrow(failure);
        ChatSendReq req = request(ChatChannel.WORLD, TEXT);

        assertThatThrownBy(() -> service.chatSend(SENDER, req, NOW)).isSameAs(failure);
        verifyNoInteractions(events, pushes);
        assertThat(store.chat("WORLD", null, 200)).isEmpty();
        var recovered = service.chatSend(SENDER, req, NOW + 1L);

        assertMessage(recovered.message(), ChatChannel.WORLD, SENDER, "新昵称", TEXT, NOW + 1L);
        verifySenderReads(2);
        verify(client).check("old-openid", Scene.SOCIAL_LOG, TEXT);
        verify(client).check("new-openid", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
    }

    @Test
    @DisplayName("达到真实同内容限流时仍只读一次；现有送检顺序与零新增消息明确可见")
    void rateLimitedAttemptReadsOnceAndAddsNoMessage() {
        stubSender();
        int allowed = (int) configs.longParam("CHAT_RATE_LIMIT_COUNT");
        for (int i = 0; i < allowed; i++) service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW + i);
        List<SocialStore.ChatMessage> before = store.chat("WORLD", null, 200);

        assertBiz(() -> service.chatSend(SENDER, request(ChatChannel.WORLD, TEXT), NOW + allowed),
                ErrorCode.SOCIAL_CHAT_RATE_LIMITED);

        assertThat(before).hasSize(allowed);
        assertThat(store.chat("WORLD", null, 200)).containsExactlyElementsOf(before);
        verifySenderReads(allowed + 1);
        // 真实生产顺序是先送检后限流；本专项记录这个事实，不把注释当成已实现的顺序。
        verify(client, times(allowed + 1)).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
        verify(events, times(allowed)).publishEvent(any(ChatAcceptedEvent.class));
        verifyNoMoreInteractions(events);
    }

    @ParameterizedTest
    @EnumSource(value = ChatChannel.class, names = {"ALLIANCE", "SQUAD"})
    @DisplayName("未入组织的拒绝路径：送检与发送者读取各一次，不落消息")
    void missingOrganizationRejectsWithoutExtraPlayerReads(ChatChannel channel) {
        stubSender();

        assertBiz(() -> service.chatSend(SENDER, request(channel, TEXT), NOW), ErrorCode.SOCIAL_CHAT_CHANNEL_INVALID);

        verifySenderReads(1);
        verify(client).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
        verifyNoInteractions(events, pushes);
    }

    @Test
    @DisplayName("私信首次通知另读昵称，未读通知去重后下一条只读一次发送者")
    void privateNotificationReadIsSeparateAndDeduplicated() {
        stubSender();
        ChatSendReq req = new ChatSendReq("private-owned", ChatChannel.PRIVATE, TEXT, PEER);

        var first = service.chatSend(SENDER, req, NOW);
        var next = service.chatSend(SENDER, req, NOW + 1L);

        assertMessage(first.message(), ChatChannel.PRIVATE, SENDER, "发送者甲", TEXT, NOW);
        assertMessage(next.message(), ChatChannel.PRIVATE, SENDER, "发送者甲", TEXT, NOW + 1L);
        assertThat(store.chat("PRIVATE:peer:sender", null, 200)).containsExactly(stored(first.message()), stored(next.message()));
        assertThat(store.unreadEvents(PEER)).singleElement().satisfies(event -> {
            assertThat(event.type()).isEqualTo("PRIVATE_MESSAGE");
            assertThat(event.relatedId()).isEqualTo(SENDER);
            assertThat(event.title()).contains("发送者甲");
        });
        verifySenderReads(3);
        verify(client, times(2)).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
        verify(pushes).publish(eq("PRIVATE_MESSAGE"), eq(List.of(PEER)), any());
        verifyNoMoreInteractions(pushes);
    }

    @ParameterizedTest
    @EnumSource(value = ChatChannel.class, names = {"ALLIANCE", "SQUAD"})
    @DisplayName("组织有序发送与水位重放：各一次发送者读，重放不新增消息或事件")
    void orderedOrganizationReplayUsesOneFreshSenderRead(ChatChannel channel) {
        String key = joinChannel(channel);
        when(players.findByPlayerId(SENDER)).thenReturn(
                Optional.of(player(SENDER, "wx:old-openid", "旧昵称")),
                Optional.of(player(SENDER, "wx:new-openid", "新昵称")));
        ChatSendReq req = request(channel, TEXT);

        var first = service.chatSendOrdered(SENDER, req, NOW, 7L, key, PEER);
        var replay = service.chatSendOrdered(SENDER, req, NOW + 1L, 7L, key, PEER);

        assertMessage(first.message(), channel, SENDER, "旧昵称", TEXT, NOW);
        assertMessage(replay.message(), channel, SENDER, "新昵称", TEXT, NOW + 1L);
        assertThat(replay.message().messageId()).isEqualTo("msg_" + req.requestId());
        assertThat(store.chat(key, null, 200)).containsExactly(stored(first.message()));
        assertThat(store.chatDeliverySequence(key, SENDER)).isEqualTo(7L);
        verify(events).publishEvent(new ChatAcceptedEvent(key, stored(first.message())));
        verifyNoMoreInteractions(events);
        verifySenderReads(2);
        verify(client).check("old-openid", Scene.SOCIAL_LOG, TEXT);
        verify(client).check("new-openid", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
    }

    @Test
    @DisplayName("WORLD 有序发送保留两次资格复核，水位重放仅做首次复核")
    void orderedWorldKeepsBothMembershipChecksAndReplayBoundary() {
        stubSender();
        when(players.findByPlayerId(PEER)).thenReturn(Optional.of(player(PEER, "dev-peer", "对话对象")));
        ChatSendReq req = request(ChatChannel.WORLD, TEXT);

        var first = service.chatSendOrdered(SENDER, req, NOW, 8L, "WORLD", PEER);
        var replay = service.chatSendOrdered(SENDER, req, NOW + 1L, 8L, "WORLD", PEER);

        assertMessage(first.message(), ChatChannel.WORLD, SENDER, "发送者甲", TEXT, NOW);
        assertMessage(replay.message(), ChatChannel.WORLD, SENDER, "发送者甲", TEXT, NOW + 1L);
        assertThat(store.chat("WORLD", null, 200)).containsExactly(stored(first.message()));
        assertThat(store.chatDeliverySequence("WORLD", SENDER)).isEqualTo(8L);
        verify(players, times(5)).findByPlayerId(SENDER);
        verify(players, times(3)).findByPlayerId(PEER);
        verifyNoMoreInteractions(players);
        verify(client, times(2)).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
        verify(events).publishEvent(new ChatAcceptedEvent("WORLD", stored(first.message())));
        verifyNoMoreInteractions(events);
    }

    @Test
    @DisplayName("组织反向索引仍在时，已离队对象不能触发有序补发")
    void orderedSendRejectsStaleMembershipIndex() {
        String key = joinChannel(ChatChannel.SQUAD);
        removePeerFromSquad();
        assertThat(store.squadOf(PEER)).as("夹具保留旧反向索引").isPresent();
        stubSender();

        assertBiz(() -> service.chatSendOrdered(SENDER, request(ChatChannel.SQUAD, TEXT), NOW, 9L, key, PEER),
                ErrorCode.SOCIAL_CHAT_CHANNEL_INVALID);

        assertThat(store.chat(key, null, 200)).isEmpty();
        assertThat(store.chatDeliverySequence(key, SENDER)).isZero();
        verifySenderReads(1);
        verify(client).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
        verifyNoInteractions(events, pushes);
    }

    @Test
    @DisplayName("首次资格通过后对象离队，落消息前的第二次复核仍必须拒绝")
    void orderedSendRechecksMembershipBeforeAppend() {
        String key = joinChannel(ChatChannel.SQUAD);
        stubSender();
        doAnswer(invocation -> {
            removePeerFromSquad();
            return invocation.callRealMethod();
        }).when(store).chatDeliverySequence(key, SENDER);

        assertBiz(() -> service.chatSendOrdered(SENDER, request(ChatChannel.SQUAD, TEXT), NOW, 10L, key, PEER),
                ErrorCode.SOCIAL_CHAT_CHANNEL_INVALID);

        assertThat(store.chat(key, null, 200)).isEmpty();
        verifySenderReads(1);
        verify(client).check("openid-a", Scene.SOCIAL_LOG, TEXT);
        verifyNoMoreInteractions(client);
        verifyNoInteractions(events, pushes);
    }

    @Test
    void rejectsOversizedPrivateBeforeModerationRateAccountingAndDelivery() {
        stubSender();
        int allowed = (int) configs.longParam("CHAT_RATE_LIMIT_COUNT");
        String key = "PRIVATE:peer:sender";
        var req = new ChatSendReq("retry-id", ChatChannel.PRIVATE, "🚩".repeat(1800), PEER);
        for (int i = 0; i <= allowed; i++) {
            assertBiz(() -> service.chatSend(SENDER, req, NOW), ErrorCode.SOCIAL_CHAT_CONTENT_INVALID);
        }
        assertThat(store.chat(key, null, 200)).isEmpty();
        assertThat(store.unreadEvents(PEER)).isEmpty();
        var limiter = (ChatRateLimiter) org.springframework.test.util.ReflectionTestUtils.getField(service, "chatLimiter");
        assertThat(limiter.trackedKeys(SENDER)).isZero();
        verifyNoInteractions(client, events, pushes);

        var retry = new ChatSendReq(req.requestId(), ChatChannel.PRIVATE, TEXT, PEER);
        var receipt = service.chatSend(SENDER, retry, NOW);
        assertThat(store.chat(key, null, 200)).containsExactly(stored(receipt.message()));
        assertThat(store.unreadEvents(PEER)).hasSize(1);
        verify(events).publishEvent(new ChatAcceptedEvent(key, stored(receipt.message())));
        verify(pushes).publish(eq("PRIVATE_MESSAGE"), eq(List.of(PEER)), any());
    }

    private void stubSender() {
        when(players.findByPlayerId(SENDER)).thenReturn(Optional.of(player(SENDER, "wx:openid-a", "发送者甲")));
    }

    private void verifySenderReads(int count) {
        verify(players, times(count)).findByPlayerId(SENDER);
        verifyNoMoreInteractions(players);
    }

    private String joinChannel(ChatChannel channel) {
        if (channel == ChatChannel.SQUAD) {
            Squad squad = Squad.create("owned-squad", "同行队", SENDER, rules.squadRules());
            squad.join(PEER, 8);
            store.saveSquad(squad, 0L);
            return "SQUAD:" + squad.id();
        }
        if (channel == ChatChannel.ALLIANCE) {
            Alliance alliance = Alliance.create("owned-alliance", "同行盟", "OWN", SENDER,
                    rules.allianceRules().createCostGold(), rules.allianceRules());
            alliance.join(PEER);
            store.saveAlliance(alliance, 0L);
            return "ALLIANCE:" + alliance.id();
        }
        return "WORLD";
    }

    private void removePeerFromSquad() {
        Squad squad = store.squadOf(SENDER).orElseThrow();
        long version = squad.version();
        squad.leave(PEER);
        store.saveSquad(squad, version);
    }

    private static ChatSendReq request(ChatChannel channel, String content) {
        return new ChatSendReq("owned-request", channel, content, null);
    }

    private static PlayerSave player(String id, String account, String nickname) {
        return PlayerSave.createNew(id, account, nickname, 1, NOW - 100L, 8,
                Map.of("GRAIN", new PlayerResourceState(123L, 1_000L, 10L, 20L, NOW - 100L)),
                PlayerPower.zero(), null);
    }

    private static SocialStore.ChatMessage stored(ChatMessageView view) {
        return new SocialStore.ChatMessage(view.messageId(), view.channel().name(), view.senderId(),
                view.senderName(), view.content(), view.sentAt());
    }

    private static void assertMessage(ChatMessageView view, ChatChannel channel, String sender,
                                      String nickname, String content, long now) {
        assertThat(view.messageId()).startsWith("msg_");
        assertThat(view.channel()).isEqualTo(channel);
        assertThat(view.senderId()).isEqualTo(sender);
        assertThat(view.senderName()).isEqualTo(nickname);
        assertThat(view.content()).isEqualTo(content);
        assertThat(view.sentAt()).isEqualTo(now);
    }

    private static void assertBiz(Runnable action, ErrorCode expected) {
        assertThatThrownBy(action::run).isInstanceOfSatisfying(BizException.class,
                error -> assertThat(error.errorCode()).isEqualTo(expected));
    }

    private static Path configDirectory() {
        Path directory = Path.of("").toAbsolutePath();
        while (directory != null) {
            Path config = directory.resolve("contract/config");
            if (Files.isDirectory(config)) return config;
            directory = directory.getParent();
        }
        throw new IllegalStateException("找不到 contract/config 目录");
    }

    @Test
    void filteredWindowsLeaveEveryReadableRowReachableOnTheWire() throws Exception {
        String viewer = java.util.UUID.randomUUID().toString();
        String hidden = java.util.UUID.randomUUID().toString();
        String sender = java.util.UUID.randomUUID().toString();
        int cap = Math.toIntExact(configs.longParam("CHAT_LOCAL_HISTORY_MAX"));
        long budget = configs.longParam("PERF_PAYLOAD_MAX_BYTES");
        var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
        var clock = mock(TimeService.class);
        when(clock.serverNow()).thenReturn(NOW + 1);
        var advice = new com.ironoath.web.web.ResultBodyAdvice(clock,
                new com.ironoath.web.config.GameProperties("", "memory", false), null,
                new com.ironoath.web.web.ChatResponseBudget(mapper, configs));
        var expected = new java.util.ArrayList<ChatMessageView>();
        store.block(viewer, hidden);
        // 尾部连续三窗全屏蔽，中部还夹着屏蔽行。所有可见消息同毫秒，不得按 ID 重排。
        for (int i = 0; i < 195; i++) {
            boolean blocked = i >= 150 || i < 140 && i % 10 == 2;
            var row = new ChatMessageView(java.util.UUID.randomUUID().toString(), ChatChannel.WORLD,
                    blocked ? hidden : sender, "春潮", i + "岸\"\\\n🚢".repeat(77), NOW);
            store.appendChat("WORLD", stored(row), cap);
            if (!blocked) expected.add(row);
        }
        assertThat(expected).hasSize(136);
        var seen = new java.util.ArrayList<ChatMessageView>();
        String cursor = null;
        com.ironoath.common.log.TraceContext.bindTrace("\\".repeat(64));
        try {
            for (int packet = 0; ; packet++) {
                assertThat(packet).isLessThan(136);
                var req = new com.ironoath.web.dto.generated.ChatListReq(ChatChannel.WORLD, null, cursor, 15);
                var page = service.chatList(viewer, req, NOW);
                var body = advice.beforeBodyWrite(com.ironoath.common.Result.ok(page), null, null, null, null, null);
                byte[] wire = mapper.writeValueAsBytes(body);
                assertThat(wire.length).isLessThanOrEqualTo((int) budget);
                var json = mapper.readTree(wire);
                assertThat(json.required("traceId").asText()).isEqualTo("\\".repeat(64));
                var delivered = mapper.treeToValue(json.required("data"), com.ironoath.web.dto.generated.ChatListResp.class);
                assertThat(delivered.messages()).isNotEmpty();
                if (packet == 0) assertThat(delivered.messages().size()).isLessThan(page.messages().size());
                seen.addAll(0, delivered.messages());
                if (!delivered.hasMore()) break;
                cursor = delivered.messages().get(0).messageId();
            }
            assertThat(seen).containsExactlyElementsOf(expected);
            store.block(viewer, sender);
            var empty = service.chatList(viewer,
                    new com.ironoath.web.dto.generated.ChatListReq(ChatChannel.WORLD, null, null, 15), NOW);
            assertThat(empty.messages()).isEmpty();
            assertThat(empty.hasMore()).isFalse();
            assertThat(store.chat("WORLD", null, cap)).hasSize(195);
        } finally {
            com.ironoath.common.log.TraceContext.clear();
        }
    }

    @Test
    void privateBudgetRejectsOneExtraByteWithoutChangingEitherSide() throws Exception {
        String id = java.util.UUID.randomUUID().toString();
        String peer = java.util.UUID.randomUUID().toString();
        String key = "PRIVATE:" + (id.compareTo(peer) < 0 ? id + ":" + peer : peer + ":" + id);
        String request = java.util.UUID.randomUUID().toString();
        when(players.findByPlayerId(id)).thenReturn(Optional.of(player(id, "wx:" + id, "青鸟")));
        var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
        int cap = Math.toIntExact(configs.longParam("CHAT_LOCAL_HISTORY_MAX"));
        int budget = Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"));
        String prefix = "帆\"\\\n🌊".repeat(150);
        var row = new ChatMessageView("msg_" + "a".repeat(16), ChatChannel.PRIVATE, id, "青鸟", prefix, NOW);
        var page = new com.ironoath.web.dto.generated.ChatListResp(List.of(row), cap, false, Long.MAX_VALUE);
        var result = com.ironoath.common.Result.ok(page).withTraceId("\\".repeat(64)).withServerNow(Long.MAX_VALUE);
        String fits = prefix + "x".repeat(budget - mapper.writeValueAsBytes(result).length);
        var tooLong = new ChatSendReq(request, ChatChannel.PRIVATE, fits + "y", peer);
        assertBiz(() -> service.chatSend(id, tooLong, NOW), ErrorCode.SOCIAL_CHAT_CONTENT_INVALID);
        assertThat(store.chat(key, null, cap)).isEmpty();
        assertThat(store.unreadEvents(peer)).isEmpty();
        assertThat(store.unreadEvents(id)).isEmpty();
        assertThat(store.chatDeliverySequence(key, id)).isZero();
        var limiter = (ChatRateLimiter) org.springframework.test.util.ReflectionTestUtils.getField(service, "chatLimiter");
        assertThat(limiter.trackedKeys(id)).isZero();
        verifyNoInteractions(client, events, pushes);

        var good = service.chatSend(id, new ChatSendReq(java.util.UUID.randomUUID().toString(),
                ChatChannel.PRIVATE, fits, peer), NOW);
        assertThat(store.chat(key, null, cap)).containsExactly(stored(good.message()));
        assertThat(store.unreadEvents(peer)).hasSize(1);
        verify(events).publishEvent(new ChatAcceptedEvent(key, stored(good.message())));
        for (String viewer : List.of(id, peer)) {
            var read = service.chatList(viewer, new com.ironoath.web.dto.generated.ChatListReq(
                    ChatChannel.PRIVATE, viewer.equals(id) ? peer : id, null, 1), Long.MAX_VALUE);
            assertThat(read.messages()).containsExactly(good.message());
            var envelope = com.ironoath.common.Result.ok(read).withTraceId("\\".repeat(64)).withServerNow(Long.MAX_VALUE);
            assertThat(mapper.writeValueAsBytes(envelope)).hasSize(budget);
        }
    }
}
