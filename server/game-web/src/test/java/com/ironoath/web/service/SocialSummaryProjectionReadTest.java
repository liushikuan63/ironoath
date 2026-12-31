package com.ironoath.web.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.lock.PlayerLock;
import com.ironoath.core.player.PlayerBrief;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.social.Squad;
import com.ironoath.web.dto.generated.SquadMember;
import com.ironoath.web.dto.generated.SquadRole;
import com.ironoath.web.nation.NationLeaders;
import com.ironoath.web.nation.NationMembership;
import com.ironoath.web.nation.NationStore;
import com.ironoath.web.quest.QuestEvents;
import com.ironoath.web.reward.PlayerWallet;
import com.ironoath.web.security.ContentSecurityGuard;
import com.ironoath.web.social.HelpRequestRegistrar;
import com.ironoath.web.social.SocialRulesAssembler;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.web.store.memory.InMemorySocialStore;
import com.ironoath.web.ws.PushGateway;
import com.ironoath.web.ws.SocialPushPublisher;
import org.springframework.context.ApplicationEventPublisher;

/**
 * 职责：从公开 summary 入口验证小队成员的投影读范围与返回口径。
 * 依赖：真实小队规则、领域对象和内存社交存储；玩家端口用 mock 精确记录读次数与 id 范围。
 *
 * <p>结果正确也可能把每人整档都读一遍，所以同时断言成员字段与精确一次批读，
 * 并拒绝玩家端口的任何额外调用。缺档沿用未知玩家 / 战力零 / 本次 now / 等级零；
 * 队长等级从同批成员行复用。这里不以源码文本包含某个方法名代替这些行为。
 */
class SocialSummaryProjectionReadTest {

    private static final long NOW = 1_795_823_200_000L;
    private static final String LEADER = "leader";
    private static final String MATE = "mate";

    private InMemorySocialStore store;
    private PlayerRepository players;
    private NationStore nations;
    private Squad.Rules squadRules;
    private SocialAppService service;

    @BeforeEach
    void setUp() throws Exception {
        ConfigRegistry configs = ConfigRegistry.loadFromDirectory(configDirectory());
        SocialRulesAssembler rules = new SocialRulesAssembler(configs);
        squadRules = rules.squadRules();
        store = new InMemorySocialStore();
        players = mock(PlayerRepository.class);
        nations = mock(NationStore.class);
        service = new SocialAppService(store, rules, players,
                mock(PlayerLock.class), mock(IdempotencyStore.class), mock(TimeService.class), configs,
                mock(PlayerWallet.class), mock(SocialPushPublisher.class), mock(ArmyRepository.class),
                mock(AttackGuardService.class), mock(StrategicTargetCircleGuard.class), nations,
                mock(NationLeaders.class), mock(NationMembership.class), mock(CityRepository.class),
                mock(HelpRequestRegistrar.class), mock(HeroAppService.class), mock(QuestEvents.class),
                mock(ApplicationEventPublisher.class), mock(ContentSecurityGuard.class), mock(PushGateway.class),
                mock(com.ironoath.web.web.ChatResponseBudget.class));
    }

    @ParameterizedTest
    @ValueSource(ints = {1, 3, 5})
    @DisplayName("一人到五人小队：仅成员 id 一次批读，行序与四个字段不串档")
    void summaryReadsOnlyMembersOnceInJoinOrder(int size) {
        Squad squad = newSquad("first", LEADER, size);
        List<String> ids = squad.memberIds();
        Map<String, PlayerBrief> briefs = new LinkedHashMap<>();
        List<SquadMember> expected = new ArrayList<>();
        for (int i = 0; i < size; i++) {
            String id = ids.get(i);
            expected.add(new SquadMember(id, "昵称" + i, 7_000L + i, NOW - 100L - i,
                    i == 0 ? SquadRole.LEADER : SquadRole.MEMBER, 8 + i));
        }
        // 故意倒置投影 map 的插入顺序，并多给一名非成员；成员行仍须按小队的加入顺序。
        briefs.put("outsider", new PlayerBrief("outsider", "不应出现", 99, NOW, 999_999L));
        for (int i = size - 1; i >= 0; i--) {
            String id = ids.get(i);
            briefs.put(id, new PlayerBrief(id, "昵称" + i, 8 + i, NOW - 100L - i, 7_000L + i));
        }
        when(players.findBriefs(ids)).thenReturn(briefs);

        var response = service.summary(LEADER, NOW);

        assertThat(response.squad().members()).containsExactlyElementsOf(expected);
        assertThat(response.squad().id()).isEqualTo(squad.id());
        assertThat(response.squad().leaderId()).isEqualTo(LEADER);
        assertThat(response.squad().memberCap()).isEqualTo(5L);
        assertThat(response.squad().serverNow()).isEqualTo(NOW);
        assertThat(response.serverNow()).isEqualTo(NOW);
        assertThat(response.alliance()).isNull();
        assertThat(response.nationId()).isNull();
        assertThat(store.squadOf(LEADER).orElseThrow().version()).isEqualTo(squad.version());
        verify(players, times(1)).findBriefs(ids);
        verifyNoMoreInteractions(players);
        verifyNoInteractions(nations);
    }

    @ParameterizedTest
    @ValueSource(strings = {LEADER, MATE})
    @DisplayName("成员缺投影：四项兜底完整保留，缺队长也不追加读档")
    void missingMemberKeepsAllFourFallbacks(String missingId) {
        Squad squad = twoMemberSquad();
        var briefs = new LinkedHashMap<>(twoBriefs(8));
        briefs.remove(missingId);
        when(players.findBriefs(squad.memberIds())).thenReturn(briefs);

        var view = service.summary(MATE, NOW).squad();

        assertThat(view.members()).hasSize(2);
        SquadMember missing = view.members().stream().filter(row -> row.id().equals(missingId))
                .findFirst().orElseThrow();
        assertThat(missing).isEqualTo(new SquadMember(missingId, "未知玩家", 0L, NOW,
                missingId.equals(LEADER) ? SquadRole.LEADER : SquadRole.MEMBER, 0));
        assertThat(view.memberCap()).isEqualTo(missingId.equals(LEADER) ? 5L : 8L);
        String presentId = missingId.equals(LEADER) ? MATE : LEADER;
        assertThat(view.members().stream().filter(row -> row.id().equals(presentId)).findFirst().orElseThrow())
                .isEqualTo(presentId.equals(LEADER)
                        ? new SquadMember(LEADER, "队长甲", 1_100L, NOW - 20L, SquadRole.LEADER, 8)
                        : new SquadMember(MATE, "队员乙", 2_200L, NOW - 30L, SquadRole.MEMBER, 16));
        verify(players, times(1)).findBriefs(squad.memberIds());
        verifyNoMoreInteractions(players);
    }

    @ParameterizedTest
    @CsvSource({"5,16,5", "8,1,8", "16,1,8"})
    @DisplayName("二级小队人数上限只看同批队长等级，不能拿查看者等级代替")
    void memberCapUsesProjectedLeaderLevel(int leaderLevel, int viewerLevel, long expectedCap) {
        Squad squad = twoMemberSquad();
        when(players.findBriefs(squad.memberIds())).thenReturn(Map.of(
                LEADER, new PlayerBrief(LEADER, "队长", leaderLevel, NOW - 1L, 10L),
                MATE, new PlayerBrief(MATE, "查看者", viewerLevel, NOW - 2L, 20L)));

        var view = service.summary(MATE, NOW).squad();

        assertThat(view.memberCap()).isEqualTo(expectedCap);
        assertThat(view.members()).extracting(SquadMember::mainCityLevel)
                .containsExactly(leaderLevel, viewerLevel);
        verify(players, times(1)).findBriefs(squad.memberIds());
        verifyNoMoreInteractions(players);
    }

    @Test
    @DisplayName("合法零值投影仍是存在的玩家，登录零不能被本次 now 替代")
    void validZeroFieldsAreNotTreatedAsAMissingPlayer() {
        Squad squad = newSquad("zero", LEADER, 1);
        when(players.findBriefs(squad.memberIds())).thenReturn(Map.of(
                LEADER, new PlayerBrief(LEADER, "合法零值", 0, 0L, 0L)));

        var view = service.summary(LEADER, NOW).squad();

        assertThat(view.members()).containsExactly(
                new SquadMember(LEADER, "合法零值", 0L, 0L, SquadRole.LEADER, 0));
        assertThat(view.memberCap()).isEqualTo(5L);
        verify(players, times(1)).findBriefs(squad.memberIds());
        verifyNoMoreInteractions(players);
    }

    @Test
    @DisplayName("下一次摘要重新读取昵称、展示战力、最近登录与等级，并刷新上限")
    void nextSummaryRefreshesAllProjectedFields() {
        Squad squad = twoMemberSquad();
        long later = NOW + 60_000L;
        when(players.findBriefs(squad.memberIds())).thenReturn(twoBriefs(5), Map.of(
                LEADER, new PlayerBrief(LEADER, "改名队长", 8, later - 4L, 3_300L),
                MATE, new PlayerBrief(MATE, "改名队员", 17, later - 5L, 4_400L)));

        var first = service.summary(MATE, NOW).squad();
        var changed = service.summary(MATE, later).squad();

        assertThat(first.members()).containsExactly(
                new SquadMember(LEADER, "队长甲", 1_100L, NOW - 20L, SquadRole.LEADER, 5),
                new SquadMember(MATE, "队员乙", 2_200L, NOW - 30L, SquadRole.MEMBER, 16));
        assertThat(first.memberCap()).isEqualTo(5L);
        assertThat(changed.members()).containsExactly(
                new SquadMember(LEADER, "改名队长", 3_300L, later - 4L, SquadRole.LEADER, 8),
                new SquadMember(MATE, "改名队员", 4_400L, later - 5L, SquadRole.MEMBER, 17));
        assertThat(changed.memberCap()).isEqualTo(8L);
        assertThat(changed.serverNow()).isEqualTo(later);
        assertThat(store.squadOf(MATE).orElseThrow().version()).isEqualTo(squad.version());
        verify(players, times(2)).findBriefs(squad.memberIds());
        verifyNoMoreInteractions(players);
    }

    @Test
    @DisplayName("换队长并替换成员：下一次摘要只读新名单、保持加入序并按新队长算上限")
    void nextSummaryReadsChangedRosterAndLeader() {
        Squad squad = newSquad("roster", LEADER, 3);
        squad.addExp(squadRules.expBase());
        long version = store.squadOf(LEADER).orElseThrow().version();
        store.saveSquad(squad, version);
        List<String> originalIds = squad.memberIds();
        when(players.findBriefs(originalIds)).thenReturn(Map.of(
                LEADER, new PlayerBrief(LEADER, "原队长", 16, NOW - 1L, 10L),
                "roster-1", new PlayerBrief("roster-1", "离队者", 8, NOW - 2L, 20L),
                "roster-2", new PlayerBrief("roster-2", "新队长", 5, NOW - 3L, 30L)));
        var first = service.summary(LEADER, NOW).squad();

        version = squad.version();
        squad.transferLeadership(LEADER, "roster-2");
        squad.leave("roster-1");
        squad.join("new-member", 5);
        store.saveSquad(squad, version);
        store.unbindSquadMember(squad.id(), "roster-1");
        List<String> changedIds = List.of(LEADER, "roster-2", "new-member");
        when(players.findBriefs(changedIds)).thenReturn(Map.of(
                LEADER, new PlayerBrief(LEADER, "原队长", 16, NOW - 1L, 10L),
                "roster-2", new PlayerBrief("roster-2", "新队长", 5, NOW - 3L, 30L),
                "new-member", new PlayerBrief("new-member", "新队员", 20, NOW - 4L, 40L)));

        var changed = service.summary(LEADER, NOW + 1L).squad();

        assertThat(first.memberCap()).isEqualTo(8L);
        assertThat(first.members()).extracting(SquadMember::id).containsExactlyElementsOf(originalIds);
        assertThat(changed.leaderId()).isEqualTo("roster-2");
        assertThat(changed.memberCap()).isEqualTo(5L);
        assertThat(changed.members()).containsExactly(
                new SquadMember(LEADER, "原队长", 10L, NOW - 1L, SquadRole.MEMBER, 16),
                new SquadMember("roster-2", "新队长", 30L, NOW - 3L, SquadRole.LEADER, 5),
                new SquadMember("new-member", "新队员", 40L, NOW - 4L, SquadRole.MEMBER, 20));
        var reads = inOrder(players);
        reads.verify(players).findBriefs(originalIds);
        reads.verify(players).findBriefs(changedIds);
        verifyNoMoreInteractions(players);
    }

    @Test
    @DisplayName("未加入小队的摘要不读取任何玩家档")
    void noSquadDoesNotReadPlayers() {
        var response = service.summary("lonely", NOW);

        assertThat(response.squad()).isNull();
        assertThat(response.alliance()).isNull();
        assertThat(response.nationId()).isNull();
        assertThat(response.pendingInvites()).isZero();
        assertThat(response.pendingHelps()).isZero();
        assertThat(response.events()).isEmpty();
        assertThat(response.serverNow()).isEqualTo(NOW);
        verifyNoInteractions(players, nations);
    }

    @Test
    @DisplayName("投影读取失败原样传播，下一次摘要重新读且不落空缓存")
    void projectionFailurePropagatesAndNextSummaryRetries() {
        Squad squad = twoMemberSquad();
        var failure = new IllegalStateException("synthetic projection unavailable");
        when(players.findBriefs(squad.memberIds())).thenThrow(failure).thenReturn(twoBriefs(8));

        assertThatThrownBy(() -> service.summary(MATE, NOW)).isSameAs(failure);
        var retried = service.summary(MATE, NOW + 1L).squad();

        assertThat(retried.members()).extracting(SquadMember::name).containsExactly("队长甲", "队员乙");
        assertThat(retried.memberCap()).isEqualTo(8L);
        assertThat(store.squadOf(MATE).orElseThrow().version()).isEqualTo(squad.version());
        verify(players, times(2)).findBriefs(squad.memberIds());
        verifyNoMoreInteractions(players);
    }

    @Test
    @DisplayName("同一服务读取另一个小队时使用该队的新投影，不能复用上一队的数据")
    void anotherSquadReadsItsOwnProjection() {
        Squad firstSquad = newSquad("first", LEADER, 1);
        Squad secondSquad = newSquad("second", "other-leader", 1);
        when(players.findBriefs(firstSquad.memberIds())).thenReturn(Map.of(
                LEADER, new PlayerBrief(LEADER, "第一队长", 8, NOW - 1L, 10L)));
        when(players.findBriefs(secondSquad.memberIds())).thenReturn(Map.of(
                "other-leader", new PlayerBrief("other-leader", "第二队长", 16, NOW - 2L, 20L)));

        var first = service.summary(LEADER, NOW).squad();
        var second = service.summary("other-leader", NOW + 1L).squad();

        assertThat(first.members()).containsExactly(
                new SquadMember(LEADER, "第一队长", 10L, NOW - 1L, SquadRole.LEADER, 8));
        assertThat(second.members()).containsExactly(
                new SquadMember("other-leader", "第二队长", 20L, NOW - 2L, SquadRole.LEADER, 16));
        var reads = inOrder(players);
        reads.verify(players).findBriefs(firstSquad.memberIds());
        reads.verify(players).findBriefs(secondSquad.memberIds());
        verifyNoMoreInteractions(players);
    }

    private Squad newSquad(String suffix, String leaderId, int size) {
        Squad squad = Squad.create("squad-" + suffix, "同路人-" + suffix, leaderId, squadRules);
        for (int i = 1; i < size; i++) {
            squad.join(suffix + "-" + i, 8);
        }
        store.saveSquad(squad, 0L);
        return squad;
    }

    private Squad twoMemberSquad() {
        Squad squad = Squad.create("squad-two", "同路人", LEADER, squadRules);
        squad.join(MATE, 8);
        squad.addExp(squadRules.expBase());
        assertThat(squad.level()).as("夹具必须达到第二档小队等级").isEqualTo(2);
        store.saveSquad(squad, 0L);
        return squad;
    }

    private static Map<String, PlayerBrief> twoBriefs(int leaderLevel) {
        return Map.of(LEADER, new PlayerBrief(LEADER, "队长甲", leaderLevel, NOW - 20L, 1_100L),
                MATE, new PlayerBrief(MATE, "队员乙", 16, NOW - 30L, 2_200L));
    }

    private static Path configDirectory() {
        Path directory = Path.of("").toAbsolutePath();
        while (directory != null) {
            Path config = directory.resolve("contract/config");
            if (Files.isDirectory(config)) {
                return config;
            }
            directory = directory.getParent();
        }
        throw new IllegalStateException("找不到 contract/config 目录");
    }
}
