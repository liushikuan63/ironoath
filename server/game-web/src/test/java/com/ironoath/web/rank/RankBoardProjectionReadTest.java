package com.ironoath.web.rank;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;

import com.ironoath.common.time.DayKey;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.nation.Nation;
import com.ironoath.core.player.PlayerBrief;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.season.SeasonSettlement;
import com.ironoath.core.season.SeasonTimeline;
import com.ironoath.core.social.Alliance;
import com.ironoath.web.bot.BotRegistry;
import com.ironoath.web.dto.generated.RankEntryView;
import com.ironoath.web.dto.generated.RankType;
import com.ironoath.web.nation.NationMembership;
import com.ironoath.web.nation.NationStore;
import com.ironoath.web.season.SeasonRulesAssembler;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.store.memory.InMemorySeasonBoardStore;

/**
 * 职责：从榜单公开读入口验证玩家投影的范围、次数与显示名，而非匹配源码写法。
 * 依赖：真实榜服务及内存榜/每日快照；玩家、组织、配置、时间与 Bot 闸门使用 Mockito 端口。
 *
 * <p>只读昵称也可能拿回整份档案，或把整榜/每行都读一遍而结果不变，所以同时断言
 * 完整响应、精确批读 id 和玩家端口没有额外调用。真实 Mongo 投影等价性由独立仓储测试负责。
 */
class RankBoardProjectionReadTest {

    private static final String SEASON = "S01";
    private static final long NOW = Instant.parse("2026-11-28T00:00:00Z").toEpochMilli();
    private static final String TODAY = DayKey.of(NOW);
    private static final String YESTERDAY = DayKey.of(NOW - 86_400_000L);
    private static final List<String> ALL_IDS = List.of("p1", "p2", "p3", "p4", "p5");

    private final InMemorySeasonBoardStore boards = new InMemorySeasonBoardStore();
    private final PlayerRepository players = mock(PlayerRepository.class);
    private final SocialStore social = mock(SocialStore.class);
    private final NationStore nations = mock(NationStore.class);
    private final ConfigRegistry configs = mock(ConfigRegistry.class);
    private RankBoardService ranks;

    @BeforeEach
    void setUp() {
        TimeService time = mock(TimeService.class);
        when(time.serverNow()).thenReturn(NOW);
        SeasonRulesAssembler assembler = mock(SeasonRulesAssembler.class);
        when(assembler.timelineRules(NOW)).thenReturn(new SeasonTimeline.Rules(
                List.of(new SeasonTimeline.Stage(1, SeasonTimeline.Phase.PREPARE, 0, 7)), SEASON));
        when(configs.longParam("RANK_PAGE_SIZE_MAX")).thenReturn(2L);
        when(configs.stringParam("RANK_BOT_SUPPRESSION")).thenReturn("TOP_N");
        BotRegistry bots = mock(BotRegistry.class);
        when(bots.mayEnterRankTop(anyString(), anyInt(), anyInt())).thenReturn(true);
        ranks = new RankBoardService(boards, social, nations, mock(NationMembership.class),
                players, bots, configs, assembler, time);
    }

    @ParameterizedTest
    @EnumSource(value = RankType.class, names = {"POWER", "KILL", "WAR"})
    @DisplayName("三种个人榜：第二页只批读 p3/p4 一次，我在页外也不多读玩家档")
    void listReadsOnlyVisiblePageInOneProjectedBatch(RankType type) {
        seed(type);
        when(players.findBriefs(anyCollection())).thenReturn(Map.of(
                "p3", brief("p3", "现名三"), "p4", brief("p4", "现名四")));

        var result = ranks.list("p5", type, 2, 2);

        assertThat(result.type()).isEqualTo(type);
        assertThat(result.entries()).containsExactly(
                new RankEntryView(3, "p3", "现名三", 300L, null),
                new RankEntryView(4, "p4", "现名四", 200L, null));
        assertThat(result.page()).isEqualTo(2);
        assertThat(result.pageSize()).isEqualTo(2);
        assertThat(result.hasMore()).isTrue();
        assertThat(result.myRank()).isEqualTo(5);
        assertThat(result.myValue()).isEqualTo(100L);
        assertThat(result.dayKey()).isEqualTo(TODAY);
        verify(players, times(1)).findBriefs(List.of("p3", "p4"));
        verifyNoMoreInteractions(players);
    }

    @ParameterizedTest
    @MethodSource("clampedPages")
    @DisplayName("页码和页宽先夹取：读取范围与实际返回页一致，0/负页宽仍用配置上限")
    void listClampsPagesAndSizesBeforeReadingPlayers(int requestedPage, int requestedSize,
                                                    int expectedPage, int expectedSize,
                                                    boolean hasMore, List<String> expectedIds) {
        seed(RankType.POWER);
        when(players.findBriefs(anyCollection())).thenReturn(Map.of());

        var result = ranks.list("viewer", RankType.POWER, requestedPage, requestedSize);

        assertThat(result.page()).isEqualTo(expectedPage);
        assertThat(result.pageSize()).isEqualTo(expectedSize);
        assertThat(result.entries()).extracting(RankEntryView::id).containsExactlyElementsOf(expectedIds);
        assertThat(result.hasMore()).isEqualTo(hasMore);
        verify(players, times(1)).findBriefs(expectedIds);
        verifyNoMoreInteractions(players);
    }

    private static Stream<Arguments> clampedPages() {
        return Stream.of(
                Arguments.of(-9, 99, 1, 2, true, List.of("p1", "p2")),
                Arguments.of(99, 1, 5, 1, false, List.of("p5")),
                Arguments.of(99, 0, 3, 2, false, List.of("p5")),
                Arguments.of(1, -1, 1, 2, true, List.of("p1", "p2")));
    }

    @Test
    @DisplayName("我的名次：已上榜读所在页，未上榜读第一页，各只一次投影批读")
    void meReadsTheCurrentPageOrFirstPageForAnUnrankedPlayer() {
        seed(RankType.POWER);
        when(players.findBriefs(anyCollection())).thenReturn(Map.of());

        var mine = ranks.me("p4", RankType.POWER);
        var absent = ranks.me("viewer", RankType.POWER);

        assertThat(mine.page()).isEqualTo(2);
        assertThat(mine.myRank()).isEqualTo(4);
        assertThat(mine.myValue()).isEqualTo(200L);
        assertThat(mine.entries()).extracting(RankEntryView::id).containsExactly("p3", "p4");
        assertThat(absent.page()).isEqualTo(1);
        assertThat(absent.myRank()).isNull();
        assertThat(absent.myValue()).isNull();
        assertThat(absent.entries()).extracting(RankEntryView::id).containsExactly("p1", "p2");
        var reads = inOrder(players);
        reads.verify(players).findBriefs(List.of("p3", "p4"));
        reads.verify(players).findBriefs(List.of("p1", "p2"));
        verifyNoMoreInteractions(players);
    }

    @Test
    @DisplayName("每次读当前昵称；null/空白/缺投影仍保留既有榜名或 id 回退")
    void currentNicknamesAndFallbacksComeFromEveryNewRead() {
        when(configs.longParam("RANK_PAGE_SIZE_MAX")).thenReturn(5L);
        seed(RankType.POWER);
        Map<String, PlayerBrief> firstBriefs = Map.of(
                "p1", brief("p1", "当前甲"), "p2", brief("p2", null),
                "p3", brief("p3", " \t "));
        Map<String, PlayerBrief> changedBriefs = Map.of(
                "p1", brief("p1", "改名乙"), "p2", brief("p2", null),
                "p3", brief("p3", " \t "));
        when(players.findBriefs(ALL_IDS)).thenReturn(firstBriefs, changedBriefs);

        var first = ranks.list("p1", RankType.POWER, 1, 0);
        var changed = ranks.list("p1", RankType.POWER, 1, 0);

        assertThat(first.entries()).extracting(RankEntryView::name)
                .containsExactly("当前甲", "旧二", "p3", "旧四", "p5");
        assertThat(changed.entries()).as("下一次公开读取必须看到新昵称")
                .extracting(RankEntryView::name)
                .containsExactly("改名乙", "旧二", "p3", "旧四", "p5");
        assertThat(boards.board(SEASON, SeasonSettlement.Board.POWER).get(0).name())
                .as("显示名刷新不改写上报时的榜名").isEqualTo("旧一");
        verify(players, times(2)).findBriefs(ALL_IDS);
        verifyNoMoreInteractions(players);
    }

    @ParameterizedTest
    @EnumSource(value = RankType.class, names = {"POWER", "KILL", "WAR"})
    @DisplayName("空个人榜：列表、我的页及两种快照都不读取玩家档")
    void emptyPersonalBoardsDoNotReadPlayers(RankType type) {
        var list = ranks.list("viewer", type, 99, 0);
        var mine = ranks.me("viewer", type);
        var ops = ranks.opsSnapshot(type, TODAY, 99);
        var snapshot = ranks.snapshot("viewer", type, TODAY);

        assertThat(list.entries()).isEmpty();
        assertThat(list.page()).isEqualTo(1);
        assertThat(list.hasMore()).isFalse();
        assertThat(list.myRank()).isNull();
        assertThat(mine.entries()).isEmpty();
        assertThat(ops.entries()).isEmpty();
        assertThat(ops.totalPeople()).isZero();
        assertThat(ops.page()).isEqualTo(1);
        assertThat(snapshot.myRank()).isNull();
        assertThat(snapshot.myValue()).isNull();
        verifyNoInteractions(players);
    }

    @Test
    @DisplayName("运营历史快照只读该页昵称；冻结分数与玩家自己的历史查询不受实时榜改动影响")
    void opsSnapshotsReadOnlyTheirClampedPageAndKeepFrozenScores() {
        boards.saveDailyIfAbsent(SEASON, SeasonSettlement.Board.POWER, YESTERDAY,
                new SeasonSettlement.Snapshot(SeasonSettlement.Board.POWER, NOW - 86_400_000L, rows()));
        boards.report(SEASON, SeasonSettlement.Board.POWER,
                new SeasonSettlement.Entry("p5", "后来上报", 9_999L));
        when(players.findBriefs(anyCollection())).thenReturn(Map.of(
                "p3", brief("p3", "现名三"), "p4", brief("p4", "现名四")));

        var page = ranks.opsSnapshot(RankType.POWER, YESTERDAY, 2);
        var last = ranks.opsSnapshot(RankType.POWER, YESTERDAY, 99);
        var personal = ranks.snapshot("p4", RankType.POWER, YESTERDAY);

        assertThat(page.entries()).containsExactly(
                new RankEntryView(3, "p3", "现名三", 300L, null),
                new RankEntryView(4, "p4", "现名四", 200L, null));
        assertThat(page.totalPeople()).isEqualTo(5);
        assertThat(page.page()).isEqualTo(2);
        assertThat(page.pageSize()).isEqualTo(2);
        assertThat(page.hasMore()).isTrue();
        assertThat(page.snapshotAt()).isEqualTo(NOW - 86_400_000L);
        assertThat(last.page()).isEqualTo(3);
        assertThat(last.hasMore()).isFalse();
        assertThat(last.entries()).containsExactly(new RankEntryView(5, "p5", "p5", 100L, null));
        assertThat(personal.myRank()).isEqualTo(4);
        assertThat(personal.myValue()).isEqualTo(200L);
        var reads = inOrder(players);
        reads.verify(players).findBriefs(List.of("p3", "p4"));
        reads.verify(players).findBriefs(List.of("p5"));
        verifyNoMoreInteractions(players);
    }

    @ParameterizedTest
    @EnumSource(value = RankType.class, names = {"ALLIANCE", "NATION"})
    @DisplayName("非空组织榜：实时页、我的页、运营快照和本人快照均不读取玩家档")
    void organizationBoardsDoNotReadPlayerProfiles(RankType type) {
        Alliance alliance = mock(Alliance.class);
        when(alliance.id()).thenReturn("a1");
        when(alliance.name()).thenReturn("甲盟");
        when(alliance.tag()).thenReturn("JIA");
        Nation nation = mock(Nation.class);
        when(nation.id()).thenReturn("n1");
        when(nation.name()).thenReturn("铁誓王国");
        when(social.alliancesOf(anyCollection())).thenReturn(Map.of("p1", alliance, "p2", alliance));
        when(social.allianceById("a1")).thenReturn(Optional.of(alliance));
        when(nations.nationsByAlliance(anyCollection())).thenReturn(Map.of("a1", nation));
        boards.report(SEASON, SeasonSettlement.Board.POWER, new SeasonSettlement.Entry("p1", "甲", 200L));
        boards.report(SEASON, SeasonSettlement.Board.POWER, new SeasonSettlement.Entry("p2", "乙", 100L));
        RankEntryView expected = type == RankType.ALLIANCE
                ? new RankEntryView(1, "a1", "甲盟[JIA]", 300L, "JIA")
                : new RankEntryView(1, "n1", "铁誓王国", 300L, null);

        var list = ranks.list("p1", type, 1, 0);
        var mine = ranks.me("p1", type);
        var ops = ranks.opsSnapshot(type, TODAY, 1);
        var snapshot = ranks.snapshot("p1", type, TODAY);

        assertThat(list.entries()).containsExactly(expected);
        assertThat(list.myRank()).isEqualTo(1);
        assertThat(list.myValue()).isEqualTo(300L);
        assertThat(mine.entries()).containsExactly(expected);
        assertThat(ops.entries()).containsExactly(expected);
        assertThat(snapshot.myRank()).isEqualTo(1);
        assertThat(snapshot.myValue()).isEqualTo(300L);
        verifyNoInteractions(players);
    }

    @Test
    @DisplayName("投影读取失败照常传播；下一次公开调用重新读取，不用失败结果充当缺档")
    void failedProjectedReadIsRetriedOnNextCall() {
        boards.report(SEASON, SeasonSettlement.Board.POWER, new SeasonSettlement.Entry("p1", "旧一", 100L));
        when(players.findBriefs(List.of("p1")))
                .thenThrow(new IllegalStateException("projection unavailable"))
                .thenReturn(Map.of("p1", brief("p1", "恢复后昵称")));

        assertThatThrownBy(() -> ranks.list("p1", RankType.POWER, 1, 0))
                .isInstanceOf(IllegalStateException.class).hasMessage("projection unavailable");
        assertThat(ranks.list("p1", RankType.POWER, 1, 0).entries())
                .containsExactly(new RankEntryView(1, "p1", "恢复后昵称", 100L, null));
        verify(players, times(2)).findBriefs(List.of("p1"));
        verifyNoMoreInteractions(players);
    }

    private void seed(RankType type) {
        for (var row : rows()) {
            boards.report(SEASON, SeasonSettlement.Board.valueOf(type.name()), row);
        }
    }

    private static List<SeasonSettlement.Entry> rows() {
        return List.of(new SeasonSettlement.Entry("p1", "旧一", 500L),
                new SeasonSettlement.Entry("p2", "旧二", 400L),
                new SeasonSettlement.Entry("p3", null, 300L),
                new SeasonSettlement.Entry("p4", "旧四", 200L),
                new SeasonSettlement.Entry("p5", null, 100L));
    }

    private static PlayerBrief brief(String id, String name) {
        return new PlayerBrief(id, name, 3, NOW, 100L);
    }
}
