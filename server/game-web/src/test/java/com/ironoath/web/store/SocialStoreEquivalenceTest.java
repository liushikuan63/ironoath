package com.ironoath.web.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.spy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.mongodb.core.MongoTemplate;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.social.Alliance;
import com.ironoath.core.social.AllianceRole;
import com.ironoath.core.social.Rally;
import com.ironoath.core.social.Squad;
import com.ironoath.core.social.SquadRole;
import com.ironoath.web.social.SocialRulesAssembler;
import com.ironoath.web.dto.generated.AllianceMember;
import com.ironoath.web.social.AllianceMemberSync;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.store.memory.InMemorySocialStore;
import com.ironoath.web.store.mongo.MongoSocialStore;
import com.ironoath.web.store.mongo.SocialReportDocument;

/**
 * 职责：社交存储在<b>内存与 Mongo 上必须给出同一个结果</b>（收口清单 #16 的最后一档）。
 * 依赖：真实配置表（小队/联盟规则现取）+ 本机 MongoDB（见 {@link TestMongo}）。
 *
 * <p><b>这一档的核心风险是"读返回副本"</b>：内存版原先直接把库里的对象交给调用方，
 * 于是"改了没 save"在 dev 下完全看不出来、换 Mongo 就是一次静默丢档。所以每个往返用例
 * 之外都有一条副本语义用例；没有它，Mongo 版天然是副本这件事会让测试以为两侧一致，
 * 而真相是内存版在替调用方掩盖错误。
 *
 * <p><b>夹具刻意用 {@code restore(...)} 直接构造富状态</b>：走领域方法一条条把
 * level/fund/tech/donatedToday 攒出来，会把"某个字段没被映射"淹没在长长的业务路径里。
 * 直接给每个字段一个非默认值，再用 describe 逐字段比对，漏字段会当场变成一行差异。
 */
class SocialStoreEquivalenceTest {

    private static final long T0 = 1_800_000_000_000L;
    private static final String DAY = "2026-09-12";
    private static ConfigRegistry configs;
    private static SocialRulesAssembler rules;
    private static TestMongo db;

    @BeforeAll
    static void setUp() {
        configs = ConfigRegistry.loadFromDirectory(locateConfigDir());
        rules = new SocialRulesAssembler(configs);
        db = TestMongo.tryOpen();
    }

    @Test
    @DisplayName("举报留痕与拉黑名单两套实现同一条：倒序口径、限频计数、幂等与顺序")
    void reportsAndBlocksBehaveTheSameOnBothStores() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();

            // 举报：留痕 + 窗口 + 倒序（同刻按 reportId 降序，后落的 id 更大）
            store.appendReport(new SocialStore.ReportRecord("report_b", "A", "B", "msg_1", "ABUSE", "先说", T0));
            store.appendReport(new SocialStore.ReportRecord("report_c", "A", "B", "msg_2", "SPAM", "", T0));
            store.appendReport(new SocialStore.ReportRecord("report_a", "C", "D", null, "OTHER", "旧的", T0 - 60_000L));

            assertThat(store.reportsSince(T0 - 1L, 10))
                    .as("%s 只带窗口内的，且最新的在前（同刻按 id 降序）", label)
                    .extracting(SocialStore.ReportRecord::reportId)
                    .containsExactly("report_c", "report_b");
            assertThat(store.reportsSince(T0 - 1L, 1))
                    .as("%s limit 是硬上限", label).hasSize(1);
            assertThat(store.reportTotalSince(T0 - 1L))
                    .as("%s 总数不受 limit 影响", label).isEqualTo(2);
            assertThat(store.reportCount("A", "B", T0 - 1L))
                    .as("%s 限频计数按（谁, 谁, 窗口）", label).isEqualTo(2);
            assertThat(store.reportCount("A", "B", T0 + 1L))
                    .as("%s 窗口之外的不计", label).isZero();

            // 拉黑：幂等 + 最近的在前 + 方向敏感
            store.block("A", "B");
            store.block("A", "C");
            store.block("A", "B");
            assertThat(store.blockedPlayers("A")).as("%s 重复拉黑不产生第二条，最近的在最前", label)
                    .containsExactly("C", "B");
            assertThat(store.hasBlocked("A", "B")).as("%s 方向敏感", label).isTrue();
            assertThat(store.hasBlocked("B", "A")).as("%s 反向没拉黑就是没拉黑", label).isFalse();
            store.unblock("A", "B");
            assertThat(store.blockedPlayers("A")).as("%s 取消之后只剩一个", label).containsExactly("C");
            store.unblock("A", "不存在的玩家");
            assertThat(store.blockedPlayers("A")).as("%s 取消一个不在名单里的人也是幂等的", label)
                    .containsExactly("C");
        }
    }

    @Test
    void reportInsertRecoversOnlyTheExactCommittedRow() {
        requireMongo();
        MongoTemplate mongo = spy(db.template());
        MongoSocialStore store = new MongoSocialStore(mongo, rules);
        doAnswer(call -> {
            call.callRealMethod();
            throw new IllegalStateException("写后回执丢失");
        }).doCallRealMethod().when(mongo).insert(any(SocialReportDocument.class), eq(SocialReportDocument.COLLECTION));
        var report = new SocialStore.ReportRecord("report_ack", "A", "B", "msg", "ABUSE", "原文", T0);
        store.appendReport(report);
        var other = new SocialStore.ReportRecord("report_ack", "A", "B", "msg", "ABUSE", "其他", T0);
        assertThatThrownBy(() -> store.appendReport(other)).isInstanceOf(DuplicateKeyException.class);
        assertThat(newMongoStore().reportsSince(T0, 10)).containsExactly(report);
    }

    @Test
    void reportRecoveryRetainsTheOriginalFailure() {
        requireMongo();
        MongoTemplate mongo = spy(db.template());
        var failed = new IllegalStateException("写入结果未知");
        var unreadable = new IllegalStateException("读回失败");
        var report = new SocialStore.ReportRecord("report_unknown", "A", "B", null, "ABUSE", "", T0);
        doThrow(failed).when(mongo).insert(any(SocialReportDocument.class), eq(SocialReportDocument.COLLECTION));
        doThrow(unreadable).when(mongo).findById(report.reportId(), SocialReportDocument.class,
                SocialReportDocument.COLLECTION);
        var store = new MongoSocialStore(mongo, rules);
        assertThatThrownBy(() -> store.appendReport(report)).isSameAs(failed).hasSuppressedException(unreadable);
        assertThat(newMongoStore().reportTotalSince(T0)).isZero();
    }

    @Test
    @DisplayName("关注名单两套实现同一条：幂等、最近的在前、取关与再关注的位置语义")
    void followListBehavesTheSameOnBothStores() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            assertThat(store.followedPlayers("A")).as("%s 没关注过就是空表", label).isEmpty();

            store.follow("A", "B");
            store.follow("A", "C");
            store.follow("A", "B");
            assertThat(store.followedPlayers("A"))
                    .as("%s 重复关注不产生第二条，最近的在最前", label).containsExactly("C", "B");
            assertThat(store.followedPlayers("B")).as("%s 单向：对方那边什么都没有", label).isEmpty();

            store.unfollow("A", "B");
            assertThat(store.followedPlayers("A")).as("%s 取关之后只剩一个", label).containsExactly("C");
            store.unfollow("A", "不在名单里的人");
            assertThat(store.followedPlayers("A")).as("%s 取关一个没关注的人也是幂等的", label)
                    .containsExactly("C");

            // 取关再关注：位置语义必须一致（两边都是"重新排到最前"）
            store.follow("A", "B");
            assertThat(store.followedPlayers("A")).as("%s 再关注会排到最前", label)
                    .containsExactly("B", "C");
        }
    }

    @BeforeEach
    void clearSocial() {
        if (db != null) {
            newMongoStore().clear();
        }
    }

    @AfterAll
    static void release() {
        if (db != null) {
            db.close();
            db = null;
        }
    }

    // ---------- 小队 ----------

    @Test
    @DisplayName("小队全字段往返：成员角色、金币、经验、联盟归属与解散状态都要读得回来")
    void squadRoundTripsEveryField() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            Squad squad = richSquad("SQ-1", "铁血");
            store.saveSquad(squad, 0L);

            assertThat(describe(store.squadById("SQ-1").orElseThrow()))
                    .as("%s：按 id 读回来的小队必须逐字段等于写进去的那份", label)
                    .isEqualTo(describe(squad));
            assertThat(describe(store.squadOf("P-2").orElseThrow()))
                    .as("%s：按成员反查也要落到同一支小队", label)
                    .isEqualTo(describe(squad));
            assertThat(store.squadNameTaken("铁血")).as("%s：名字已被占用", label).isTrue();
            assertThat(store.squadNameTaken("别的名字")).as("%s：未占用", label).isFalse();
        }
    }

    @Test
    @DisplayName("读返回副本：改了不 save，两套实现都必须看不到那笔改动")
    void squadReadReturnsADetachedCopy() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveSquad(richSquad("SQ-1", "铁血"), 0L);
            Squad copy = store.squadById("SQ-1").orElseThrow();
            int before = copy.memberCount();
            copy.join("P-9", 30);

            assertThat(store.squadById("SQ-1").orElseThrow().memberCount())
                    .as("%s：内存版返回活对象时这条永远测不出来，换 Mongo 就是「改了没存也不报错」", label)
                    .isEqualTo(before);
        }
    }

    @Test
    @DisplayName("小队同名冲突：两套实现都要响亮拒绝，而不是让其中一支从名字上消失")
    void squadNameCollisionIsRefused() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveSquad(richSquad("SQ-1", "铁血"), 0L);
            assertThatThrownBy(() -> store.saveSquad(richSquad("SQ-2", "铁血"), 0L))
                    .as("%s：同名写入必须被拒", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("小队名已被其它小队占用", 0L);
        }
    }

    @Test
    @DisplayName("解散小队被 unbind 收尾：两套实现都要让名字与成员查询同时释放")
    void disbandedSquadIsRemovedByUnbind() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            Squad squad = richSquad("SQ-1", "铁血");
            squad.disband(T0 + 1_000L);
            store.saveSquad(squad, 0L);
            store.unbindSquadMember("SQ-1", "P-1");

            assertThat(store.squadById("SQ-1")).as("%s：解散后按 id 查不到", label).isEmpty();
            assertThat(store.squadOf("P-2")).as("%s：解散后成员也查不到", label).isEmpty();
            assertThat(store.squadNameTaken("铁血")).as("%s：名字要释放", label).isFalse();
        }
    }

    // ---------- 联盟 ----------

    @Test
    @DisplayName("联盟全字段往返：贡献、当日捐献、科技等级、资金、版本与解散状态都要字字对上")
    void allianceRoundTripsEveryField() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            Alliance alliance = richAlliance("AL-1", "铁盟", "IRON");
            store.saveAlliance(alliance, 0L);

            assertThat(describe(store.allianceById("AL-1").orElseThrow()))
                    .as("%s：按 id 往返", label).isEqualTo(describe(alliance));
            assertThat(describe(store.allianceOf("P-2").orElseThrow()))
                    .as("%s：按成员反查", label).isEqualTo(describe(alliance));
            assertThat(store.allAlliances()).as("%s：allAlliances 也要包含它", label)
                    .extracting(Alliance::id).containsExactly("AL-1");
            assertThat(store.allianceNameTaken("铁盟")).as("%s：名字占用", label).isTrue();
            assertThat(store.allianceTagTaken("IRON")).as("%s：标签占用", label).isTrue();
        }
    }

    @Test
    @DisplayName("联盟读返回副本：改了不 save 必须看不到")
    void allianceReadReturnsADetachedCopy() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveAlliance(richAlliance("AL-1", "铁盟", "IRON"), 0L);
            Alliance copy = store.allianceById("AL-1").orElseThrow();
            long before = copy.fund();
            copy.addFund(999L);

            assertThat(store.allianceById("AL-1").orElseThrow().fund())
                    .as("%s：没 save 的加钱不许出现在库里", label).isEqualTo(before);
        }
    }

    @Test
    @DisplayName("联盟名与标签冲突：两套实现都要拒绝，且文案能区分是哪一条撞了")
    void allianceNameAndTagCollisionsAreRefused() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveAlliance(richAlliance("AL-1", "铁盟", "IRON"), 0L);
            assertThatThrownBy(() -> store.saveAlliance(richAlliance("AL-2", "铁盟", "GOLD"), 0L))
                    .as("%s：重名", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("联盟名已被其它联盟占用", 0L);
            assertThatThrownBy(() -> store.saveAlliance(richAlliance("AL-3", "别的盟", "IRON"), 0L))
                    .as("%s：重标签", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("联盟标签已被其它联盟占用", 0L);
        }
    }

    @Test
    @DisplayName("解散联盟：removeAlliance 之后名字、标签与成员反查同时释放")
    void removeAllianceFreesEveryLookup() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            Alliance alliance = richAlliance("AL-1", "铁盟", "IRON");
            store.saveAlliance(alliance, 0L);
            alliance.disband("P-1",T0+1);
            store.removeAlliance(alliance);

            assertThat(store.allianceById("AL-1")).as("%s：按 id 查不到", label).isEmpty();
            assertThat(store.allianceOf("P-2")).as("%s：成员反查查不到", label).isEmpty();
            assertThat(store.allianceNameTaken("铁盟")).as("%s：名字释放", label).isFalse();
            assertThat(store.allianceTagTaken("IRON")).as("%s：标签释放", label).isFalse();
        }
    }

    @Test
    @DisplayName("联盟重读后仍可重放退盟增量，重入覆盖删除，普通更新保留历史")
    void memberDiffSurvivesStorageAndRejoin() {
        for (SocialStore store : bothStores()) {
            String id = "AL-DIFF";
            store.saveAlliance(allianceWith(id, "历史盟", "HIST", "P-1", "P-2"), 0L, T0);
            Alliance alliance = store.allianceById(id).orElseThrow();
            long cursor = alliance.version();
            alliance.leave("P-2");
            store.saveAlliance(alliance, cursor, T0 + 100L);

            var departure = new Alliance.MemberDiff(List.of(), List.of("P-2"));
            assertThat(store.allianceById(id).orElseThrow().memberDiff(cursor)).isEqualTo(departure);
            alliance = store.allianceOf("P-1").orElseThrow();
            assertThat(alliance.memberDiff(cursor)).isEqualTo(departure);
            long left = alliance.version();
            alliance.join("P-2");
            store.saveAlliance(alliance, left, T0 + 200L);

            alliance = store.allianceOf("P-2").orElseThrow();
            var rejoined = new Alliance.MemberDiff(List.of("P-2"), List.of());
            assertThat(alliance.memberDiff(cursor)).isEqualTo(rejoined);
            long joined = alliance.version();
            alliance.transferLeadership("P-1", "P-2");
            store.saveAlliance(alliance, joined);
            alliance = store.allianceById(id).orElseThrow();
            assertThat(alliance.memberDiff(joined).changed()).containsExactly("P-1", "P-2");
            assertThat(alliance.memberDiff(cursor).removed()).isEmpty();
        }
    }

    @Test
    @DisplayName("联盟成员加入、退出、重入与解散按精确时点保留经济资格区间")
    void allianceMembershipEpochsSurviveLeaveRejoinAndDisband() {
        for(SocialStore store:bothStores()) {
            String label=store.getClass().getSimpleName();
            store.saveAlliance(allianceWith("AL-EPOCH","历史盟","HIST","P-1"),0L,T0);
            Alliance alliance=store.allianceById("AL-EPOCH").orElseThrow();
            long expected=alliance.version();
            alliance.join("P-2");
            store.saveAlliance(alliance,expected,T0+100L);

            alliance=store.allianceById("AL-EPOCH").orElseThrow();
            expected=alliance.version();
            alliance.leave("P-2");
            store.saveAlliance(alliance,expected,T0+200L);

            alliance=store.allianceById("AL-EPOCH").orElseThrow();
            expected=alliance.version();
            alliance.join("P-2");
            store.saveAlliance(alliance,expected,T0+300L);
            alliance=store.allianceById("AL-EPOCH").orElseThrow();
            alliance.disband("P-1",T0+400L);
            store.removeAlliance(alliance);
            store.removeAlliance(alliance);

            assertThat(store.allianceMembershipEpochs("P-2")).as("%s retains both closed membership intervals",label)
                    .containsExactly(
                            new SocialStore.AllianceMembershipEpoch("AL-EPOCH",T0+100L,T0+200L),
                            new SocialStore.AllianceMembershipEpoch("AL-EPOCH",T0+300L,T0+400L));
            assertThat(store.allianceMembershipEpochs("P-1")).as("%s closes founder epoch at disband",label)
                    .containsExactly(new SocialStore.AllianceMembershipEpoch("AL-EPOCH",T0,T0+400L));
            assertThat(store.allianceMemberEpochs("AL-EPOCH"))
                    .as("%s reverse lookup includes every closed epoch from the disbanded archive",label)
                    .containsExactly(
                            new SocialStore.AllianceMemberEpoch("P-1",T0,T0+400L),
                            new SocialStore.AllianceMemberEpoch("P-2",T0+100L,T0+200L),
                            new SocialStore.AllianceMemberEpoch("P-2",T0+300L,T0+400L));
            assertThat(store.allianceById("AL-EPOCH")).as("%s hides disbanded alliance",label).isEmpty();
            assertThat(store.allianceOf("P-2")).as("%s removes active member lookup",label).isEmpty();
            assertThat(store.allianceNameTaken("历史盟")).as("%s releases archived name",label).isFalse();
            assertThat(store.allianceTagTaken("HIST")).as("%s releases archived tag",label).isFalse();
        }
    }

    @Test
    @DisplayName("旧联盟成员首次读取只从观察时刻建立资格基线，且基线持久幂等")
    void legacyAllianceMemberStartsAtFirstObservedTimeWithoutInventedPast() {
        for(SocialStore store:bothStores()) {
            String label=store.getClass().getSimpleName();
            store.saveAlliance(allianceWith("AL-LEGACY","旧盟","OLD","P-1"),0L);
            assertThat(store.allianceMemberEpochs("AL-LEGACY"))
                    .as("%s does not invent a historical roster before a durable legacy baseline exists",label)
                    .isEmpty();
            var first=store.allianceMembershipEpochs("P-1","AL-LEGACY",T0+500L);
            assertThat(first).as("%s never invents an unknown join time before the first observed baseline",label)
                    .containsExactly(new SocialStore.AllianceMembershipEpoch("AL-LEGACY",T0+500L,Long.MAX_VALUE));
            assertThat(store.allianceMembershipEpochs("P-1","AL-LEGACY",T0+900L))
                    .as("%s keeps the durable baseline across later resource reads",label)
                    .containsExactly(new SocialStore.AllianceMembershipEpoch("AL-LEGACY",T0+500L,Long.MAX_VALUE));
            assertThat(store.allianceMemberEpochs("AL-LEGACY"))
                    .as("%s reverse lookup exposes only the defensible baseline and its observed start",label)
                    .containsExactly(new SocialStore.AllianceMemberEpoch("P-1",T0+500L,Long.MAX_VALUE));
        }
    }

    @Test
    @DisplayName("解散提交沿用被解散前的版本CAS，不能归档并发更新后的新档")
    void staleDisbandCannotArchiveNewerAllianceVersion() {
        for(SocialStore store:bothStores()) {
            store.saveAlliance(allianceWith("AL-DISBAND-CAS","并发解散盟","CAS","P-1"),0L,T0);
            Alliance stale=store.allianceById("AL-DISBAND-CAS").orElseThrow();
            Alliance current=store.allianceById("AL-DISBAND-CAS").orElseThrow();
            long expected=current.version();
            current.addFund(1L);
            store.saveAlliance(current,expected);
            stale.disband("P-1",T0+100L);

            assertThatThrownBy(()->store.removeAlliance(stale))
                    .isInstanceOf(IllegalStateException.class).hasMessageContaining("乐观锁冲突");
            assertThat(store.allianceById("AL-DISBAND-CAS")).isPresent();
        }
    }

    // ---------- 入盟申请与解散保护期 ----------

    @Test
    @DisplayName("入盟申请：同一对联盟+玩家只算一次，计数与移除两侧一致")
    void applicationsAreIdempotent() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            assertThat(store.addApplication("AL-1", "P-1")).as("%s：第一次申请成功", label).isTrue();
            assertThat(store.addApplication("AL-1", "P-1")).as("%s：重复申请返回 false", label).isFalse();
            store.addApplication("AL-1", "P-2");
            store.addApplication("AL-2", "P-1");

            assertThat(store.hasApplication("AL-1", "P-1")).as("%s：查得到", label).isTrue();
            assertThat(store.pendingApplicationCount("AL-1")).as("%s：AL-1 两条", label).isEqualTo(2);
            assertThat(store.removeApplication("AL-1", "P-1")).as("%s：移除成功", label).isTrue();
            assertThat(store.removeApplication("AL-1", "P-1")).as("%s：再移除 false", label).isFalse();
            assertThat(store.pendingApplicationCount("AL-1")).as("%s：剩一条", label).isEqualTo(1);
        }
    }

    @Test
    @DisplayName("解散保护期：只延长不缩短，两套实现同一条")
    void protectFromCreatingOnlyExtends() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.protectFromCreating("P-1", T0 + 100L);
            store.protectFromCreating("P-1", T0 + 50L);
            assertThat(store.disbandProtectedUntil("P-1")).as("%s：短的不许覆盖长的", label)
                    .isEqualTo(T0 + 100L);
            store.protectFromCreating("P-1", T0 + 200L);
            assertThat(store.disbandProtectedUntil("P-1")).as("%s：更长的要生效", label)
                    .isEqualTo(T0 + 200L);
            assertThat(store.disbandProtectedUntil("P-9")).as("%s：没记录的人回 0", label).isZero();
        }
    }

    // ---------- 聊天 ----------

    @Test
    @DisplayName("聊天分页：保留上限、游标定位、找不到游标回空页，三条语义两侧一致")
    void chatPagingAndRetentionMatch() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.appendChat("WORLD", chat("m1", 1L), 3);
            store.appendChat("WORLD", chat("m2", 2L), 3);
            store.appendChat("WORLD", chat("m3", 3L), 3);
            store.appendChat("WORLD", chat("m4", 4L), 3);

            assertThat(ids(store.chat("WORLD", null, 10)))
                    .as("%s：上限 3，最旧的 m1 已被裁掉", label)
                    .containsExactly("m2", "m3", "m4");
            assertThat(ids(store.chat("WORLD", "m3", 10)))
                    .as("%s：游标之前只回 m2", label).containsExactly("m2");
            assertThat(ids(store.chat("WORLD", "m1", 10)))
                    .as("%s：游标已被裁掉 → 空页，而不是退回最新一页", label).isEmpty();
            assertThat(store.hasMore("WORLD", "m4", 1)).as("%s：m4 之前有 2 条 > 1", label).isTrue();
            assertThat(store.hasMore("WORLD", "m4", 2)).as("%s：2 条不再有更多", label).isFalse();
            assertThat(store.hasMore("WORLD", "gone", 1)).as("%s：陌生游标没有更多", label).isFalse();
        }
    }

    @Test
    @DisplayName("同一频道内 messageId 撞号必须响亮拒绝：静默收下会让翻页跳过一整段")
    void chatDuplicateMessageIdIsRefused() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.appendChat("WORLD", chat("m1", 1L), 10);
            assertThatThrownBy(() -> store.appendChat("WORLD", chat("m1", 2L), 10))
                    .as("%s：同频道重复 id 必须抛", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("聊天消息 id 在同一个频道里重复了");
        }
    }

    @Test
    @DisplayName("旧频道无待确认分享，普通与有序聊天裁剪后同一战报的两笔分享仍能逐笔确认")
    void pendingSharesSurviveChatRetentionAndConfirmIndividually() {
        String key = "SQUAD:SQ-1";
        var first = new SocialStore.PendingShare("r1", "P-1", "req1", "m1", T0 + 100L);
        var second = new SocialStore.PendingShare("r1", "P-1", "req2", "m2", T0 + 100L);
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.appendChat(key, chat("SQUAD", "old", T0), 2);
            assertThat(store.pendingShares(key, "r1", T0)).as("%s 旧频道", label).isEmpty();
            store.appendSharedReport(key, chat("SQUAD", "m1", T0 + 1), 2, first);
            store.appendSharedReport(key, chat("SQUAD", "m2", T0 + 2), 2, second);
            assertThat(ids(store.chat(key, null, 3))).containsExactly("m1", "m2");

            store.appendChat(key, chat("SQUAD", "m3", T0 + 3), 2);
            assertThat(store.appendChatOrdered(key, chat("SQUAD", "m4", T0 + 4), 2, 1L)).isTrue();
            assertThat(ids(store.chat(key, null, 3))).containsExactly("m3", "m4");
            assertThat(store.pendingShares(key, "r1", T0 + 4)).as("%s 两条原消息都已裁剪", label)
                    .containsExactlyInAnyOrder(first, second);

            store.confirmShare(key, first);
            assertThat(store.pendingShares(key, "r1", T0 + 4)).containsExactly(second);
            store.confirmShare(key, first);
            assertThat(store.pendingShares(key, "r1", T0 + 4)).as("%s 重复确认", label).containsExactly(second);
            store.confirmShare(key, second);
            assertThat(store.pendingShares(key, "r1", T0 + 4)).isEmpty();
            assertThat(ids(store.chat(key, null, 3))).containsExactly("m3", "m4");
            assertThat(store.chatDeliverySequence(key, "P-1")).isEqualTo(1L);
        }
    }

    @Test
    @DisplayName("待确认分享按频道和战报隔离，到期当刻清除，保留其他有效分享和聊天")
    void pendingSharesAreScopedAndRemovedAtExpiry() {
        String key = "SQUAD:SQ-1";
        String otherKey = "SQUAD:SQ-2";
        long expiry = T0 + 100L;
        var first = new SocialStore.PendingShare("r1", "P-1", "req1", "m1", expiry);
        var otherReport = new SocialStore.PendingShare("r2", "P-1", "req2", "m2", expiry + 1);
        var otherChannel = new SocialStore.PendingShare("r1", "P-1", "req3", "m3", expiry);
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.appendSharedReport(key, chat("SQUAD", "m1", T0), 2, first);
            store.appendSharedReport(key, chat("SQUAD", "m2", T0 + 1), 2, otherReport);
            store.appendSharedReport(otherKey, chat("SQUAD", "m3", T0 + 2), 2, otherChannel);
            store.confirmShare(otherKey, first);
            assertThat(store.pendingShares(otherKey, "r1", expiry - 1)).containsExactly(otherChannel);
            assertThat(store.pendingShares(key, "r1", expiry - 1)).containsExactly(first);
            assertThat(store.pendingShares(key, "r1", expiry)).as("%s 到期边界", label).isEmpty();
            assertThat(store.pendingShares(key, "r1", expiry - 1)).as("%s 回拨后已清除项不能重现", label).isEmpty();
            assertThat(store.pendingShares(key, "r2", expiry)).containsExactly(otherReport);
            assertThat(ids(store.chat(key, null, 3))).containsExactly("m1", "m2");
        }
    }

    @Test
    @DisplayName("原消息已裁剪时，未确认的分享编号仍不能再次投递")
    void clippedPendingShareCannotBeAppendedTwice() {
        String key = "SQUAD:SQ-1";
        var share = new SocialStore.PendingShare("r1", "P-1", "req1", "m1", T0 + 100L);
        var message = chat("SQUAD", "m1", T0);
        for (SocialStore store : bothStores()) {
            store.appendSharedReport(key, message, 1, share);
            store.appendChat(key, chat("SQUAD", "m2", T0 + 1), 1);
            assertThatThrownBy(() -> store.appendSharedReport(key, message, 1, share))
                    .isInstanceOf(IllegalStateException.class);
            assertThatThrownBy(() -> store.appendChat(key, message, 1))
                    .isInstanceOf(IllegalStateException.class);
            assertThatThrownBy(() -> store.appendChatOrdered(key, message, 1, 1L))
                    .isInstanceOf(IllegalStateException.class);
            assertThat(store.chatDeliverySequence(key, "P-1")).isZero();
            assertThat(ids(store.chat(key, null, 2))).containsExactly("m2");
            assertThat(store.pendingShares(key, "r1", T0 + 2)).containsExactly(share);
            store.confirmShare(key, share);
            assertThat(store.pendingShares(key, "r1", T0 + 2)).isEmpty();
            assertThat(store.appendChatOrdered(key, message, 1, 1L)).isTrue();
            assertThat(store.appendChatOrdered(key, message, 1, 1L)).isFalse();
            assertThat(store.chatDeliverySequence(key, "P-1")).isEqualTo(1L);
            assertThat(store.chat(key, null, 2)).containsExactly(message);
        }
    }

    @Test
    @DisplayName("有序投递与分享消息撞号时拒绝，水位不能推进")
    void orderedChatCannotReuseVisibleShareId() {
        String key = "SQUAD:SQ-1";
        var share = new SocialStore.PendingShare("r1", "P-1", "req1", "m1", T0 + 100L);
        var message = chat("SQUAD", "m1", T0);
        for (SocialStore store : bothStores()) {
            store.appendSharedReport(key, message, 2, share);
            assertThatThrownBy(() -> store.appendChatOrdered(key, message, 2, 1L))
                    .isInstanceOf(IllegalStateException.class);
            assertThat(store.chatDeliverySequence(key, "P-1")).isZero();
            assertThat(store.chat(key, null, 2)).containsExactly(message);
            assertThat(store.pendingShares(key, "r1", T0 + 1)).containsExactly(share);
        }
    }

    @Test
    @DisplayName("消息已裁剪时，分享凭据到期即释放编号，无需先读频道")
    void shareAppendClearsExpiredReservationBeforeCheckingId() {
        String key = "SQUAD:SQ-1";
        var old = new SocialStore.PendingShare("r1", "P-1", "req1", "m1", T0 + 2);
        var fresh = new SocialStore.PendingShare("r2", "P-1", "req2", "m1", T0 + 10);
        for (SocialStore store : bothStores()) {
            store.appendSharedReport(key, chat("SQUAD", "m1", T0), 1, old);
            store.appendChat(key, chat("SQUAD", "m2", T0 + 1), 1);
            store.appendSharedReport(key, chat("SQUAD", "m1", T0 + 2), 1, fresh);
            store.confirmShare(key, old);
            assertThat(store.pendingShares(key, "r2", T0 + 2)).containsExactly(fresh);
            assertThat(ids(store.chat(key, null, 2))).containsExactly("m1");
        }
    }

    @Test
    @DisplayName("非正容量普通追加跳过写入，保留已有聊天和分享凭据")
    void nonPositiveCapacityChatPreservesVisibleShare() {
        String key = "SQUAD:SQ-1";
        var share = new SocialStore.PendingShare("r1", "P-1", "req1", "m1", T0 + 100L);
        for (SocialStore store : bothStores()) {
            store.appendSharedReport(key, chat("SQUAD", "m1", T0), 1, share);
            for (int cap : List.of(0, -1)) {
                store.appendChat(key, chat("SQUAD", "m2", T0 + 1), cap);
            }
            assertThat(ids(store.chat(key, null, 2))).containsExactly("m1");
            assertThat(store.pendingShares(key, "r1", T0 + 1)).containsExactly(share);
        }
    }

    @Test
    @DisplayName("非法分享容量在写入前拒绝，频道、消息和待确认分享均无残留")
    void invalidShareCapacityLeavesNoChannelOrPendingShare() {
        String key = "SQUAD:SQ-1";
        var share = new SocialStore.PendingShare("r1", "P-1", "req1", "m1", T0 + 100L);
        for (SocialStore store : bothStores()) {
            for (int cap : List.of(0, -1)) {
                assertThatThrownBy(() -> store.appendSharedReport(key, chat("SQUAD", "m1", T0), cap, share))
                        .as("%s 容量 %d", store.getClass().getSimpleName(), cap)
                        .isInstanceOf(IllegalArgumentException.class);
                assertThat(store.counts()).isZero();
                assertThat(store.chat(key, null, 1)).isEmpty();
                assertThat(store.pendingShares(key, "r1", T0)).isEmpty();
            }
        }
    }

    // ---------- 社交事件与帮助请求 ----------

    @Test
    @DisplayName("社交事件：按条标记与全部标记的返回值、剩余列表两侧一致")
    void eventsAckMatches() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.pushEvent("P-1", event("e1", T0));
            store.pushEvent("P-1", event("e2", T0 + 1L));

            assertThat(store.ackEvents("P-1", List.of("e1"))).as("%s：标掉一条", label).isEqualTo(1);
            assertThat(idsOfEvents(store.unreadEvents("P-1"))).as("%s：剩 e2", label)
                    .containsExactly("e2");
            assertThat(store.ackEvents("P-1", List.of("no-such-id")))
                    .as("%s：陌生 id 标 0 条", label).isZero();
            assertThat(store.ackEvents("P-1", List.of())).as("%s：空列表=全标", label).isEqualTo(1);
            assertThat(store.unreadEvents("P-1")).as("%s：全标后为空", label).isEmpty();
            assertThat(store.ackEvents("P-9", List.of())).as("%s：没有事件的玩家回 0", label).isZero();
        }
    }

    @Test
    @DisplayName("帮助请求：写入、+1、移除三段都要在两侧成立")
    void helpRequestsRoundTrip() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.putHelpRequest(help("H-1"));
            assertThat(store.helpRequest("H-1").orElseThrow()).as("%s：原样读回", label)
                    .isEqualTo(help("H-1"));

            store.markHelped("H-1");
            assertThat(store.helpRequest("H-1").orElseThrow().helpedCount())
                    .as("%s：帮助次数 +1", label).isEqualTo(1);
            assertThat(store.helpRequests()).as("%s：列表里有它", label)
                    .extracting(SocialStore.HelpRequest::requestId).containsExactly("H-1");

            store.removeHelpRequest("H-1");
            assertThat(store.helpRequest("H-1")).as("%s：移除后读不到", label).isEmpty();
        }
    }

    @Test
    @DisplayName("同组织成员并集：小队队友 + 联盟盟友去重、不含自己，顺序两侧一致")
    void peerUnionMatches() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveSquad(richSquad("SQ-1", "铁血"), 0L);
            store.saveAlliance(richAlliance("AL-1", "铁盟", "IRON"), 0L);

            assertThat(store.peerPlayerIds("P-1"))
                    .as("%s：P-2/P-3 来自小队，P-4 只来自联盟，去重且不含自己", label)
                    .containsExactly("P-2", "P-3", "P-4");
        }
    }

    // ---------- 集结 ----------

    @Test
    @DisplayName("集结往返：进行中的查询、到期扫描、参与者与出发结果都要对得上")
    void ralliesRoundTrip() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            Rally preparing = richRally("R-1", Rally.Status.PREPARING, null, T0 + 60_000L);
            Rally departed = richRally("R-2", Rally.Status.DEPARTED,
                    new Rally.Departure(Map.of("unit_infantry_t1", 150L), 150L, 2, T0 + 60_000L),
                    T0 + 60_000L);
            store.saveRally(preparing, 0L);
            store.saveRally(departed, 0L);

            assertThat(describe(store.rallyOf("R-1").orElseThrow()))
                    .as("%s：进行中的集结逐字段往返", label).isEqualTo(describe(preparing));
            assertThat(describe(store.rallyOf("R-2").orElseThrow()))
                    .as("%s：已出发的集结包含 departure", label).isEqualTo(describe(departed));
            assertThat(store.preparingRalliesOf("SQ-1")).as("%s：只回 PREPARING", label)
                    .extracting(Rally::rallyId).containsExactly("R-1");
            assertThat(store.dueRallies(T0 + 30_000L)).as("%s：还没到点", label).isEmpty();
            assertThat(store.dueRallies(T0 + 90_000L)).as("%s：到点后回 R-1", label)
                    .extracting(Rally::rallyId).containsExactly("R-1");
        }
    }

    // ---------- 乐观锁（CAS） ----------

    @Test
    @DisplayName("小队乐观锁：两个句柄读到同一版，后写的那次必须被拒，赢家的改动不许被盖掉")
    void staleSquadSaveIsRefused() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveSquad(richSquad("SQ-1", "铁血"), 0L);
            Squad first = store.squadById("SQ-1").orElseThrow();
            Squad second = store.squadById("SQ-1").orElseThrow();
            long firstExpected = first.version();
            long secondExpected = second.version();
            assertThat(secondExpected).as("%s：两个句柄读到的必须是同一版", label).isEqualTo(firstExpected);

            first.completeDailyQuest(5L, 1L);
            long written = store.saveSquad(first, firstExpected);
            assertThat(written).as("%s：返回写入后的版本", label).isEqualTo(first.version());

            second.completeDailyQuest(9L, 1L);
            assertThatThrownBy(() -> store.saveSquad(second, secondExpected))
                    .as("%s：拿旧版本的写入必须被拒", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("乐观锁冲突");
            assertThat(store.squadById("SQ-1").orElseThrow().squadCoinOf("P-1"))
                    .as("%s：赢家 7+5=12 必须还在，而不是被 7+9 盖掉", label)
                    .isEqualTo(12L);
        }
    }

    @Test
    @DisplayName("联盟乐观锁：后写的旧版本被拒，资金改动不被覆盖")
    void staleAllianceSaveIsRefused() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveAlliance(richAlliance("AL-1", "铁盟", "IRON"), 0L);
            Alliance first = store.allianceById("AL-1").orElseThrow();
            Alliance second = store.allianceById("AL-1").orElseThrow();
            long firstExpected = first.version();
            long secondExpected = second.version();

            first.addFund(1_000L);
            store.saveAlliance(first, firstExpected);
            second.addFund(5_000L);
            assertThatThrownBy(() -> store.saveAlliance(second, secondExpected))
                    .as("%s：旧版本写入被拒", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("乐观锁冲突");
            assertThat(store.allianceById("AL-1").orElseThrow().fund())
                    .as("%s：库里是赢家的 50_000+1_000", label).isEqualTo(51_000L);
        }
    }

    @Test
    @DisplayName("集结乐观锁：两个人同时加入时，后写的那次被拒且不抹掉前一个人的兵")
    void staleRallySaveIsRefused() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveRally(richRally("R-1", Rally.Status.PREPARING, null, T0 + 60_000L), 0L);
            Rally first = store.rallyOf("R-1").orElseThrow();
            Rally second = store.rallyOf("R-1").orElseThrow();
            long firstExpected = first.version();
            long secondExpected = second.version();

            first.join("P-3", Map.of("unit_infantry_t1", 10L), List.of());
            store.saveRally(first, firstExpected);
            second.join("P-4", Map.of("unit_infantry_t1", 20L), List.of());
            assertThatThrownBy(() -> store.saveRally(second, secondExpected))
                    .as("%s：旧版本写入被拒", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("乐观锁冲突");
            assertThat(store.rallyOf("R-1").orElseThrow().memberIds())
                    .as("%s：赢家加进来的 P-3 必须还在，P-4 不在", label)
                    .contains("P-3").doesNotContain("P-4");
        }
    }

    @Test
    @DisplayName("建档口径：expectedVersion=0 表示「我认为它不存在」，重复建档必须被拒")
    void createWithZeroVersionConflictsWhenAlreadyExists() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveSquad(richSquad("SQ-1", "铁血"), 0L);
            assertThatThrownBy(() -> store.saveSquad(richSquad("SQ-1", "别的名字"), 0L))
                    .as("%s：小队同 id 重复建档", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("已存在，不能用 expectedVersion<=0 建档");

            store.saveAlliance(richAlliance("AL-1", "铁盟", "IRON"), 0L);
            assertThatThrownBy(() -> store.saveAlliance(richAlliance("AL-1", "别盟", "GOLD"), 0L))
                    .as("%s：联盟同 id 重复建档", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("已存在，不能用 expectedVersion<=0 建档");

            store.saveRally(richRally("R-1", Rally.Status.PREPARING, null, T0 + 60_000L), 0L);
            assertThatThrownBy(() -> store.saveRally(
                    richRally("R-1", Rally.Status.PREPARING, null, T0 + 60_000L), 0L))
                    .as("%s：集结同 id 重复建档", label)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("已存在，不能用 expectedVersion<=0 建档");
        }
    }
    // ---------- 计数与清空 ----------

    @Test
    @DisplayName("counts 口径与 clear 行为两侧一致")
    void countsAndClearMatch() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveSquad(richSquad("SQ-1", "铁血"), 0L);
            store.saveAlliance(richAlliance("AL-1", "铁盟", "IRON"), 0L);
            store.appendChat("WORLD", chat("m1", 1L), 10);
            store.putHelpRequest(help("H-1"));

            assertThat(store.counts()).as("%s：1+1+1 频道+1", label).isEqualTo(4);
            store.clear();
            assertThat(store.counts()).as("%s：清空归零", label).isZero();
            assertThat(store.squadById("SQ-1")).as("%s：小队也清掉", label).isEmpty();
            assertThat(store.allianceById("AL-1")).as("%s：联盟也清掉", label).isEmpty();
        }
    }

    @Test
    @DisplayName("allSquads：两版都按 id 升序给出未解散小队，解散掉的那一档不出现（B26 S7 的发现口）")
    void allSquadsMatchOnOrderAndDisbandFilter() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            // 故意倒着存：判的是"按 id 升序"这条稳定顺序，不是插入顺序
            store.saveSquad(richSquad("SQ-2", "第二队"), 0L);
            store.saveSquad(richSquad("SQ-1", "第一队"), 0L);
            store.saveSquad(disbandedSquad("SQ-3", "已经没了"), 0L);

            assertThat(store.allSquads().stream().map(Squad::id).toList())
                    .as("%s：解散的那支不许留在列表里，否则玩家点它吃一条 squadId 找不到", label)
                    .containsExactly("SQ-1", "SQ-2");
        }
    }

    @Test
    @DisplayName("squadsOf 批量口：与逐个 squadOf 一字不差（含副本语义与缺失口径），两版同一条（#425）")
    void squadsOfMatchesPointLookupsOnBothStores() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveSquad(squadWith("SQ-1", "甲队", "P-1", "P-2", "P-3"), 0L);
            store.saveSquad(squadWith("SQ-2", "乙队", "P-4"), 0L);

            assertThat(store.squadsOf(List.of())).as("%s：空集合不该去库里捞一趟", label).isEmpty();
            assertThat(store.squadsOf(null)).as("%s：null 同样回空表，不抛", label).isEmpty();

            Map<String, Squad> batch = store.squadsOf(List.of("P-1", "P-2", "P-4", "P-9", "P-1"));
            assertThat(batch.keySet())
                    .as("%s：没小队的玩家（P-9）直接不出现，重复的 id 不产生两份", label)
                    .containsExactlyInAnyOrder("P-1", "P-2", "P-4");

            for (String memberId : List.of("P-1", "P-2", "P-4")) {
                assertThat(describe(batch.get(memberId)))
                        .as("%s：%s 的批量读数与点查必须一字不差（联盟成员装配靠的就是这一条）",
                                label, memberId)
                        .isEqualTo(describe(store.squadOf(memberId).orElseThrow()));
            }
            assertThat(batch.get("P-1"))
                    .as("%s：同队的两个人各拿一份副本，不共享同一个对象", label)
                    .isNotSameAs(batch.get("P-2"));

            // 副本语义：批量交出去的对象就地改，不许让库里的档跟着变（本类的核心风险）
            batch.get("P-1").attachToAlliance("AL-OTHER");
            assertThat(store.squadOf("P-1").orElseThrow().allianceId())
                    .as("%s：忘记 save 的改动不该看得见", label).isEqualTo("AL-1");
            // 只查一部分成员时，同队没被点名的成员不许被顺带塞进结果
            assertThat(store.squadsOf(List.of("P-3")).keySet())
                    .as("%s：结果只含被点名的玩家", label).containsExactly("P-3");
        }
    }

    @Test
    @DisplayName("alliancesOf 批量口：与逐个 allianceOf 一字不差（含副本语义与缺失口径），两版同一条")
    void alliancesOfMatchesPointLookupsOnBothStores() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveAlliance(allianceWith("AL-1", "甲盟", "JIA", "P-1", "P-2", "P-3"), 0L);
            store.saveAlliance(allianceWith("AL-2", "乙盟", "YI", "P-4"), 0L);

            assertThat(store.alliancesOf(List.of())).as("%s：空集合不该去库里捞一趟", label).isEmpty();
            assertThat(store.alliancesOf(null)).as("%s：null 同样回空表，不抛", label).isEmpty();

            Map<String, Alliance> batch = store.alliancesOf(List.of("P-1", "P-2", "P-4", "P-9", "P-1"));
            assertThat(batch.keySet())
                    .as("%s：不在任何盟的玩家（P-9）直接不出现，重复的 id 不产生两份", label)
                    .containsExactlyInAnyOrder("P-1", "P-2", "P-4");

            for (String memberId : List.of("P-1", "P-2", "P-4")) {
                assertThat(describe(batch.get(memberId)))
                        .as("%s：%s 的批量读数与点查必须一字不差（组织榜投影的名字与合计全靠这一条）",
                                label, memberId)
                        .isEqualTo(describe(store.allianceOf(memberId).orElseThrow()));
            }
            assertThat(batch.get("P-1"))
                    .as("%s：同盟的两个人各拿一份副本，不共享同一个对象", label)
                    .isNotSameAs(batch.get("P-2"));

            // 副本语义：批量交出去的对象就地改，不许让库里的档跟着变（本类的核心风险）
            batch.get("P-1").disband("P-1", T0);
            assertThat(store.allianceOf("P-2").orElseThrow().disbandedAt())
                    .as("%s：忘记 save 的解散不该看得见", label).isZero();
            // 只查一部分成员时，同盟没被点名的成员不许被顺带塞进结果
            assertThat(store.alliancesOf(List.of("P-3")).keySet())
                    .as("%s：结果只含被点名的玩家", label).containsExactly("P-3");
        }
    }

    @Test
    @DisplayName("applicantsOf：两版都按申请人 id 升序给出本盟待审的人，别盟的不混进来（B26 S8 的审核口）")
    void applicantsOfMatchOnOrderAndScope() {
        for (SocialStore store : bothStores()) {
            String label = store.getClass().getSimpleName();
            store.saveAlliance(richAlliance("AL-1", "铁盟", "IRON"), 0L);
            store.saveAlliance(richAlliance("AL-2", "铜盟", "COPPER"), 0L);
            assertThat(store.addApplication("AL-1", "P-9")).as("%s：首次申请算新增", label).isTrue();
            assertThat(store.addApplication("AL-1", "P-9")).as("%s：重复申请算 false（同一条申请不该记两次）", label).isFalse();
            store.addApplication("AL-1", "P-2");
            store.addApplication("AL-2", "P-7");

            assertThat(store.applicantsOf("AL-1"))
                    .as("%s：只给本盟的、按 id 升序", label)
                    .containsExactly("P-2", "P-9");
            store.removeApplication("AL-1", "P-2");
            assertThat(store.applicantsOf("AL-1")).as("%s：批完就要少一条", label)
                    .containsExactly("P-9");
            assertThat(store.applicantsOf("AL-2")).as("%s：别盟的不受影响", label)
                    .containsExactly("P-7");
        }
    }
    @Test
    @DisplayName("成员同步按游标和业务版本双重 CAS，拒绝覆盖新档案和并发退盟")
    void memberSyncRejectsStaleProjectionAndBusinessState() {
        for (SocialStore store : bothStores()) {
            Alliance alliance = allianceWith("AL-SYNC", "同步盟", "SYNC", "P-1", "P-2");
            String id = alliance.id();
            long version = store.saveAlliance(alliance, 0L, T0);
            assertThat(store.allianceSyncState("P-1").orElseThrow().sync()).isNull();
            var leader = com.ironoath.web.dto.generated.AllianceRole.LEADER;
            var initial = new AllianceMember("P-1", "甲", 1L, leader, 0L, T0, null, null);
            var other = new AllianceMember("P-2", "乙", 1L, com.ironoath.web.dto.generated.AllianceRole.MEMBER,
                    0L, T0, null, null);
            var baseline = AllianceMemberSync.refresh(null, version, List.of(initial, other));
            assertThat(store.saveMemberSync(id, 0, baseline)).isTrue();
            assertThat(store.saveMemberSync(id, 0, baseline)).isFalse();
            var newer = new AllianceMember("P-1", "甲", 2L, leader, 0L, T0, "S1", "小队");
            var current = AllianceMemberSync.refresh(baseline, version, List.of(newer, other));
            assertThat(store.saveMemberSync(id, baseline.cursor(), current)).isTrue();
            assertThat(store.saveMemberSync(id, baseline.cursor(), baseline)).isFalse();
            assertThat(store.allianceSyncState("P-1").orElseThrow().sync()).isEqualTo(current);
            alliance.leave("P-2");
            store.saveAlliance(alliance, version, T0 + 1);
            assertThat(store.saveMemberSync(id, current.cursor(), baseline)).isFalse();
            assertThat(store.allianceSyncState("P-2")).isEmpty();
            assertThat(store.allianceSyncState("P-1").orElseThrow().sync()).isEqualTo(current);
        }
    }

    // ---------- 夹具 ----------

    /** 两个实现都要跑：内存版恒定，Mongo 版在本机没有 Mongo 时整体跳过（Skipped 会显示出来）。 */
    private List<SocialStore> bothStores() {
        requireMongo();
        return List.of(new InMemorySocialStore(), newMongoStore());
    }

    private static MongoSocialStore newMongoStore() {
        requireMongo();
        return new MongoSocialStore(db.template(), rules);
    }

    private static void requireMongo() {
        Assumptions.assumeTrue(db != null,
                "本机没有可用的 MongoDB（" + TestMongo.uri() + "）—— 社交存储在 Mongo 上的等价性今天没有被验证");
    }

    /** 富状态小队：每个持久化字段都刻意取非默认值。 */
    private static Squad richSquad(String id, String name) {
        Map<String, SquadRole> members = new LinkedHashMap<>();
        members.put("P-1", SquadRole.LEADER);
        members.put("P-2", SquadRole.MEMBER);
        members.put("P-3", SquadRole.MEMBER);
        Map<String, Long> coins = new LinkedHashMap<>();
        coins.put("P-1", 7L);
        coins.put("P-2", 3L);
        coins.put("P-3", 0L);
        return Squad.restore(id, name, "P-1", rules.squadRules(), members, 3, 250L,
                "AL-1", coins, 10L, 4L, 0L, 7L);
    }

    /** 成员名单由用例点名的 squad（批量口要按人分小队，richSquad 那三个人不够分）。 */
    private static Squad squadWith(String id, String name, String... memberIds) {
        Map<String, SquadRole> members = new LinkedHashMap<>();
        for (int i = 0; i < memberIds.length; i++) {
            members.put(memberIds[i], i == 0 ? SquadRole.LEADER : SquadRole.MEMBER);
        }
        return Squad.restore(id, name, memberIds[0], rules.squadRules(), members,
                memberIds.length, 250L, "AL-1", Map.of(), 10L, 4L, 0L, 7L);
    }

    /** 已解散的小队：档案还在库里（内存版要等 unbindSquadMember 才摘），但发现列表不该再给出它。 */
    private static Squad disbandedSquad(String id, String name) {
        Map<String, SquadRole> members = new LinkedHashMap<>();
        members.put("P-1", SquadRole.LEADER);
        return Squad.restore(id, name, "P-1", rules.squadRules(), members, 1, 0L,
                null, Map.of(), 0L, 0L, T0, 1L);
    }

    /** 富状态联盟：含当日捐献与科技两张容易被旧 restore 丢掉的表。 */
    private static Alliance richAlliance(String id, String name, String tag) {
        Map<String, AllianceRole> members = new LinkedHashMap<>();
        members.put("P-1", AllianceRole.LEADER);
        members.put("P-2", AllianceRole.OFFICER);
        members.put("P-3", AllianceRole.ELDER);
        members.put("P-4", AllianceRole.MEMBER);
        Map<String, Long> contributions = new LinkedHashMap<>();
        contributions.put("P-1", 120L);
        contributions.put("P-2", 30L);
        contributions.put("P-3", 5L);
        Map<String, Integer> donated = new LinkedHashMap<>();
        donated.put("P-1:" + DAY, 2);
        donated.put("P-2:" + DAY, 1);
        Map<String, Integer> techs = new LinkedHashMap<>();
        techs.put("tech_atk", 3);
        techs.put("tech_def", 1);
        return Alliance.restore(id, name, tag, "P-1", rules.allianceRules(), members,
                contributions, donated, techs, 4, 900L, 50_000L, 7, 2, 42L, 0L);
    }

    /** 成员可指定的富状态联盟：批量口要拿"同盟两人各拿一份副本"当判据，就得有两个成员可点名。 */
    private static Alliance allianceWith(String id, String name, String tag, String... memberIds) {
        Map<String, AllianceRole> members = new LinkedHashMap<>();
        Map<String, Long> contributions = new LinkedHashMap<>();
        for (int i = 0; i < memberIds.length; i++) {
            members.put(memberIds[i], i == 0 ? AllianceRole.LEADER : AllianceRole.MEMBER);
            contributions.put(memberIds[i], 120L - 30L * i);
        }
        Map<String, Integer> donated = new LinkedHashMap<>();
        donated.put(memberIds[0] + ":" + DAY, 2);
        Map<String, Integer> techs = new LinkedHashMap<>();
        techs.put("tech_atk", 3);
        return Alliance.restore(id, name, tag, memberIds[0], rules.allianceRules(), members,
                contributions, donated, techs, memberIds.length, 900L, 50_000L, 7, 2, 42L, 0L);
    }

    private static Rally richRally(String id, Rally.Status status, Rally.Departure departure, long prepareUntil) {
        Map<String, Rally.Participant> participants = new LinkedHashMap<>();
        participants.put("P-1", new Rally.Participant("P-1",
                Map.of("unit_infantry_t1", 100L), List.of("hero_ssr_01")));
        participants.put("P-2", new Rally.Participant("P-2",
                Map.of("unit_archer_t1", 50L), List.of()));
        return Rally.restore(id, Rally.Scope.SQUAD, "SQ-1", "P-1", 5, 2, T0, prepareUntil,
                participants, status, departure, 10L, 20L, "MONSTER", 7L);
    }

    private static SocialStore.ChatMessage chat(String messageId, long sentAt) {
        return chat("WORLD", messageId, sentAt);
    }

    private static SocialStore.ChatMessage chat(String channel, String messageId, long sentAt) {
        return new SocialStore.ChatMessage(messageId, channel, "P-1", "甲", "内容-" + messageId, sentAt);
    }

    private static SocialStore.SocialEvent event(String eventId, long occurredAt) {
        return new SocialStore.SocialEvent(eventId, "HELP_REQUEST", "标题", "正文", null, null,
                "H-1", occurredAt, occurredAt + 60_000L);
    }

    private static SocialStore.HelpRequest help(String requestId) {
        return new SocialStore.HelpRequest(requestId, "P-1", "甲", "BUILDING", "bld_1", "兵营", T0, 0);
    }

    private static List<String> ids(List<SocialStore.ChatMessage> messages) {
        List<String> out = new ArrayList<>();
        for (SocialStore.ChatMessage message : messages) {
            out.add(message.messageId());
        }
        return out;
    }

    private static List<String> idsOfEvents(List<SocialStore.SocialEvent> events) {
        List<String> out = new ArrayList<>();
        for (SocialStore.SocialEvent event : events) {
            out.add(event.eventId());
        }
        return out;
    }

    /** 逐字段描述。新增状态字段时必须在这里出现，否则"映射少带一个字段"没人能发现。 */
    private static String describe(Squad squad) {
        StringBuilder b = new StringBuilder();
        b.append(squad.id()).append('#').append(squad.name()).append('#').append(squad.leaderId())
                .append('#').append(squad.level()).append('#').append(squad.exp())
                .append('#').append(squad.allianceId()).append('#').append(squad.squadCoinPool())
                .append('#').append(squad.dailyQuestProgress()).append('#').append(squad.disbandedAt())
                .append("#members=");
        for (Map.Entry<String, SquadRole> entry : squad.members().entrySet()) {
            b.append(entry.getKey()).append('=').append(entry.getValue()).append(';');
        }
        b.append("#coins=");
        for (Map.Entry<String, Long> entry : squad.squadCoins().entrySet()) {
            b.append(entry.getKey()).append('=').append(entry.getValue()).append(';');
        }
        return b.toString();
    }

    private static String describe(Alliance alliance) {
        StringBuilder b = new StringBuilder();
        b.append(alliance.id()).append('#').append(alliance.name()).append('#').append(alliance.tag())
                .append('#').append(alliance.leaderId()).append('#').append(alliance.level())
                .append('#').append(alliance.exp()).append('#').append(alliance.fund())
                .append('#').append(alliance.territoryCount()).append('#').append(alliance.paidCapTier())
                .append('#').append(alliance.version()).append('#').append(alliance.disbandedAt())
                .append("#members=");
        for (Map.Entry<String, AllianceRole> entry : alliance.members().entrySet()) {
            b.append(entry.getKey()).append('=').append(entry.getValue()).append(';');
        }
        b.append("#contributions=").append(alliance.contributions())
                .append("#donated=").append(alliance.donatedTodayByKey())
                .append("#techs=").append(alliance.techLevels());
        return b.toString();
    }

    private static String describe(Rally rally) {
        StringBuilder b = new StringBuilder();
        b.append(rally.rallyId()).append('#').append(rally.scope()).append('#').append(rally.groupId())
                .append('#').append(rally.initiatorId()).append('#').append(rally.maxMembers())
                .append('#').append(rally.minMembersRequired()).append('#').append(rally.createdAt())
                .append('#').append(rally.prepareUntil()).append('#').append(rally.status())
                .append('#').append(rally.targetX()).append(',').append(rally.targetY())
                .append('#').append(rally.targetType()).append("#participants=");
        for (Map.Entry<String, Rally.Participant> entry : rally.participants().entrySet()) {
            b.append(entry.getKey()).append('=').append(entry.getValue().troops())
                    .append('/').append(entry.getValue().heroes()).append(';');
        }
        Rally.Departure departure = rally.departure();
        b.append("#departure=");
        if (departure != null) {
            b.append(departure.mergedTroops()).append('/').append(departure.totalTroops())
                    .append('/').append(departure.memberCount()).append('/').append(departure.departAt());
        }
        return b.toString();
    }

    private static Path locateConfigDir() {
        Path dir = Path.of("").toAbsolutePath();
        while (dir != null) {
            Path candidate = dir.resolve("contract/config");
            if (Files.isDirectory(candidate)) {
                return candidate;
            }
            dir = dir.getParent();
        }
        throw new IllegalStateException("找不到 contract/config 目录");
    }
}
