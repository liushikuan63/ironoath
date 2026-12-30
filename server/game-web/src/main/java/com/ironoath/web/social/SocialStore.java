package com.ironoath.web.social;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import com.ironoath.core.social.Alliance;
import com.ironoath.core.social.Rally;
import com.ironoath.core.social.Squad;

/**
 * 职责：B10 社交域存储端口 —— 小队、联盟、入盟申请、帮助请求、社交事件、聊天记录、集结。
 * 依赖：game-core 的 {@link Squad} / {@link Alliance} / {@link Rally}。
 *
 * <p><b>为什么端口在 game-web 而不在 game-core</b>：与 {@code NationStore}、{@code BattleReportStore}
 * 同一条理由 —— core 里没有任何逻辑需要「列出全部联盟」或「扫描到期集结」，那是服务层的诉求。
 * 端口留在使用它的那一层，core 不为此多一个没人用的抽象。
 *
 * <p><b>为什么六个概念放在一个端口里而不是六个 Store</b>：它们的操作全都是「按 playerId 找组织，
 * 再改组织状态」，而 B10 的每个用例都同时触及其中三四个（创建联盟要查申请、写事件、发聊天）。
 * 拆成六个端口会让服务层每次操作都在六个 Bean 之间搬数据，而它们的生命周期完全一致。
 * Mongo 实现内部按集合拆分（见 {@code MongoSocialStore}），端口这一层不拆。
 *
 * <p><b>读出来的是副本，调用方改完必须写回</b>：{@link Squad} / {@link Alliance} / {@link Rally}
 * 都是可变对象，两套实现都不得把库里的引用直接交出去 —— 否则「忘记 {@code save}」在内存实现下
 * 完全看不出来，换到 Mongo 就是一次静默丢档。{@code SocialStoreEquivalenceTest} 在两侧钉住这条：
 * 读一次、就地改、不 save，再读必须看不到那笔改动。这条纪律与 {@code NationStore}、四个版本化仓储
 * 完全一致（见收口清单 #16 与 #54）。
 *
 * <p><b>并发口径（2026-09-12 起）</b>：{@link Squad} / {@link Alliance} / {@link Rally} 都自带
 * 内容版本（每次状态变化 +1），三个 {@code saveXxx} 都带 {@code expectedVersion} 做乐观锁（CAS）：
 * 读-改-写的调用方必须把「读到时的那一版」传回来，与库里当前版本不符就抛
 * {@link IllegalStateException}，而不是静默覆盖别人的改动。同名 / 同标签 / 同一入盟申请
 * 另有唯一索引原子拒绝。两套实现给出同一套结果，由 {@code SocialStoreEquivalenceTest} 的
 * CAS 用例逐条钉住。
 */
public interface SocialStore {

    /** A player's eligibility interval in one social alliance, using [fromAt, untilAt). */
    record AllianceMembershipEpoch(String allianceId,long fromAt,long untilAt) {
        public AllianceMembershipEpoch {
            if(allianceId==null || allianceId.isBlank() || fromAt<0 || untilAt<fromAt)
                throw new IllegalArgumentException("联盟成员时间段无效");
        }
        public boolean contains(long at,boolean beforeBoundary) {
            return beforeBoundary?fromAt<at && at<=untilAt:fromAt<=at && at<untilAt;
        }
    }

    /** A player's historical interval inside a named alliance, using [fromAt, untilAt). */
    record AllianceMemberEpoch(String playerId,long fromAt,long untilAt) {
        public AllianceMemberEpoch {
            if(playerId==null || playerId.isBlank() || fromAt<0 || untilAt<fromAt)
                throw new IllegalArgumentException("联盟历史成员时间段无效");
        }
    }

    /** 一条聊天记录。 */
    record ChatMessage(String messageId, String channel, String senderId, String senderName,
                       String content, long sentAt) {
    }

    /**
     * 事件的可响应窗口：三小时前的求援已经支援不上了（B10 验收 12：过期事件置灰不可跳转）。
     *
     * <p>放在端口上是因为它有两个使用者（社交服务与求助登记器），而"多久算过期"必须只有一处。
     */
    long EVENT_TTL_MILLIS = 3L * 3600L * 1000L;

    /** 一条社交事件（推送与离线补偿共用同一结构，B10 验收 5 / 12）。 */
    record SocialEvent(String eventId, String type, String title, String body,
                       Long coordX, Long coordY, String relatedId, long occurredAt,
                       long expireAt) {
        /** 是否已过期。过期事件必须置灰且不可跳转（与 B07 侦查情报同一条纪律）。 */
        public boolean expiredAt(long now) {
            return expireAt > 0L && now >= expireAt;
        }
    }

    /**
     * 一条待帮助请求。
     *
     * @param targetKey 加速要落到哪个目标上（建筑的 instanceId 等）。<b>与 targetDesc 分工不同</b>：
     *                  后者是给人看的文案，前者是给代码用的定位符 —— 早先只有 targetDesc，
     *                  于是"帮了忙"这件事根本找不到要加速的那栋楼
     */
    record HelpRequest(String requestId, String fromPlayerId, String fromPlayerName,
                       String kind, String targetKey, String targetDesc,
                       long finishAt, int helpedCount) {
    }

    // ---------- 小队 ----------

    /**
     * 写入或更新一支小队（乐观锁）。
     *
     * @param expectedVersion 创建时传 {@code 0}（语义是"我认为它还不存在"，
     *                        库里已有同 id 即冲突）；更新时传读到的 {@code squad.version()}
     * @return 写入后的版本号（等于 {@code squad.version()}
     *         —— 版本由领域层在每次状态变更时推进，存储层只校验与落库）
     * @throws IllegalStateException 期望版本与库里不一致（有并发写入，调用方必须重读重试）
     */
    long saveSquad(Squad squad, long expectedVersion);

    Optional<Squad> squadOf(String playerId);

    /**
     * 一批玩家各自所属的小队（playerId → 小队），口径与逐个 {@link #squadOf} 完全一致。
     *
     * <p>联盟成员装配要给每一行带上分队名（收口清单 #422），逐个 {@code squadOf} 在 150 人的盟里
     * 就是 150 次索引点查，而同一次装配真正需要的信息只有「这批人各在哪支队」—— 那是一趟
     * {@code members.playerId} 的 $in 查询（该字段有索引，见 {@code MongoIndexes}）。
     *
     * <p><b>为什么按玩家 id 批量而不是按小队 id</b>：联盟档案里不存「成员 → 小队」的映射
     * （{@code Alliance} 内没有任何 squad 字段），要拿到 squadId 必须先查一次小队，
     * 于是"按小队 id 去重后一次取回"在两步之内回不到一次往返。
     *
     * <p><b>约定</b>：没有小队的玩家直接不出现在结果里（不返回 null 值），与
     * {@code PlayerRepository.findByPlayerIds} 同一条口径；null 或空集合返回空 map。
     * 值与 {@link #squadOf} 一样是副本。
     */
    Map<String, Squad> squadsOf(Collection<String> playerIds);

    Optional<Squad> squadById(String squadId);

    /**
     * 全部**未解散**小队，按 id 升序（稳定顺序）。
     *
     * <p>给「可加入小队」列表用（收口清单 B26 S7）：在这之前 `/squad/join` 有写口、没发现口，
     * 玩家只能自己建一支。排序按 id 而不是按热度 —— 上层要按等级/人数重排，这里只保证
     * 同一份库存上每次读出来的起点一致（与 {@link #allAlliances()} 同一条理由）。
     *
     * <p>解散判据在这里过滤而不是交给调用方：内存版把已解散小队留在表里直到
     * {@link #unbindSquadMember} 收尾，Mongo 版则是整档删除 —— 两边过滤口径统一，
     * 才不会出现"同一支解散小队在一边看得见、另一边看不见"。
     */
    List<Squad> allSquads();

    boolean squadNameTaken(String name);

    /** 成员离开小队后清掉他的反查索引；小队解散时清掉全部成员与名字。 */
    void unbindSquadMember(String squadId, String playerId);

    // ---------- 联盟 ----------

    /**
     * 写入或更新一个联盟（乐观锁）。
     *
     * @param expectedVersion 创建时传 {@code 0}，更新时传读到的 {@code alliance.version()}
     * @return 写入后的版本号
     * @throws IllegalStateException 期望版本与库里不一致（有并发写入，调用方必须重读重试）
     */
    long saveAlliance(Alliance alliance, long expectedVersion);

    /** Versioned alliance save that atomically records member additions/removals at {@code changedAt}. */
    default long saveAlliance(Alliance alliance,long expectedVersion,long changedAt) {
        return saveAlliance(alliance,expectedVersion);
    }

    Optional<Alliance> allianceOf(String playerId);

    record AllianceSyncState(Alliance alliance, AllianceMemberSync sync) {}

    /** 一起读取业务版本和上次同步的展示数据，首次同步时 sync 为空。 */
    Optional<AllianceSyncState> allianceSyncState(String playerId);

    /** 只更新成员同步字段。业务写或另一轮同步先完成则返回 false，由调用方重读。 */
    boolean saveMemberSync(String allianceId, long expectedCursor, AllianceMemberSync next);


    /**
     * 一批玩家各自所属的联盟（playerId → 联盟），口径与逐个 {@link #allianceOf} 完全一致。
     *
     * <p>组织榜是投影：{@code RankBoardService.projectOrgBoard} 要把<b>整张 POWER 榜</b>按成员归到
     * 盟里加起来，而那张榜不截断。逐个 {@code allianceOf} 等于每人在 {@code /rank/list} 这条人人都
     * 要拉的读路径上一次索引点查 —— 一万人上榜就是一万次，每次请求。与 {@link #squadsOf} 同一条
     * 理由、同一个索引字段（{@code members.playerId}，见 {@code MongoIndexes}），省的是往返不是扫描量。
     *
     * <p><b>为什么按玩家 id 批量</b>：{@code Alliance} 里没有"成员 → 小队"那样的反查需要，但榜上给出
     * 的是玩家 id，要拿到他的盟必须先问一次成员关系 —— 与 {@link #squadsOf} 注释里那条同形。
     *
     * <p><b>约定</b>：不在任何联盟的玩家直接不出现在结果里（不返回 null 值），与
     * {@link #squadsOf}、{@code PlayerRepository.findByPlayerIds} 同一条口径；null 或空集合返回空
     * 表。值是副本，与 {@link #allianceOf} 一样。
     */
    Map<String, Alliance> alliancesOf(Collection<String> playerIds);

    /**
     * 全部联盟，按 id 升序（稳定顺序）。
     *
     * <p>给 Bot 的入盟申请挑目标用（收口清单 #94）：它需要一个"世界上有哪些联盟"的读法，
     * 而按 id 排序是为了让同一份库存上每次跑出来的结果可复现 —— 随机顺序会让
     * "为什么这个 Bot 申请了那个联盟"变成不可复现的问题。
     */
    List<Alliance> allAlliances();

    Optional<Alliance> allianceById(String allianceId);

    /** Historical alliance membership for lazy resource settlement; implementations must retain closed intervals. */
    default List<AllianceMembershipEpoch> allianceMembershipEpochs(String playerId) {
        return List.of();
    }

    /**
     * All retained membership epochs for one alliance, including closed and disbanded-alliance history.
     * Results are stable by {@code fromAt}, then {@code playerId}; intervals are half-open.
     */
    default List<AllianceMemberEpoch> allianceMemberEpochs(String allianceId) {
        return List.of();
    }

    /**
     * Snapshot retained membership epochs and lazily open an epoch at {@code observedAt} when a current
     * member predates history storage. Implementations should persist that conservative legacy baseline.
     */
    default List<AllianceMembershipEpoch> allianceMembershipEpochs(
            String playerId,String currentAllianceId,long observedAt) {
        List<AllianceMembershipEpoch> epochs=new java.util.ArrayList<>(allianceMembershipEpochs(playerId));
        boolean hasOpenCurrent=currentAllianceId!=null && epochs.stream().anyMatch(epoch->
                currentAllianceId.equals(epoch.allianceId()) && epoch.untilAt()==Long.MAX_VALUE);
        if(currentAllianceId!=null && !hasOpenCurrent)
            epochs.add(new AllianceMembershipEpoch(currentAllianceId,observedAt,Long.MAX_VALUE));
        return epochs.stream().sorted(java.util.Comparator.comparingLong(AllianceMembershipEpoch::fromAt)
                .thenComparing(AllianceMembershipEpoch::allianceId)).toList();
    }

    boolean allianceNameTaken(String name);

    boolean allianceTagTaken(String tag);

    void unbindAllianceMember(String allianceId, String playerId);

    void removeAlliance(Alliance alliance);

    // ---------- 解散保护期（验收 7） ----------

    /** 只延长不缩短：连续解散两次不该让第二次的保护期覆盖掉第一次更长的剩余时间。 */
    void protectFromCreating(String playerId, long until);

    long disbandProtectedUntil(String playerId);

    // ---------- 入盟申请 ----------

    /** @return false 表示这名玩家已经申请过这个联盟（同一条申请只算一次）。 */
    boolean addApplication(String allianceId, String playerId);

    boolean removeApplication(String allianceId, String playerId);

    boolean hasApplication(String allianceId, String playerId);

    /** 某个联盟的待处理申请数（红点数据源之一）。 */
    int pendingApplicationCount(String allianceId);

    /**
     * 本盟待处理的申请（申请人 id，升序）。
     *
     * <p>给「入盟申请审核」那一屏用（收口清单 B26 S8）：{@code /alliance/review} 早就有，
     * 但整个存储端口只能问"这个人申过没有"和"一共几条"，问不出"申的是谁" ⇒
     * 那颗批准按钮在任何客户端上都按不下去。
     *
     * <p>排序按 id 升序（与 {@link #allAlliances()} 同一条理由）：同一份库存上每次读出来的
     * 顺序一致，"为什么这批先审谁"才可复现。
     */
    List<String> applicantsOf(String allianceId);

    // ---------- 聊天 ----------

    /**
     * 追加一条消息。
     *
     * @param historyCap 每个频道保留的条数上限。来源 global.CHAT_LOCAL_HISTORY_MAX ——
     *                   超出丢最旧：聊天记录不是账目，旧消息的价值随时间迅速衰减
     * @throws IllegalStateException 同一频道里出现了重复的 messageId
     *
     * <p><b>为什么撞号要响而不是悄悄收下</b>：翻页游标就是按 id 定位的（{@link #chat}），
     * 同一个 id 出现两次意味着"从这条往前翻"永远落在第一条上 —— 第二条连同它之前的一起被跳过。
     * 那是一句静默丢失的聊天，玩家只会说"我朋友发的消息我这儿没显示"，而日志里什么都没有。
     */
    void appendChat(String channelKey, ChatMessage message, int historyCap);

    /** 仅由战报分享入口创建。频道由实际落库的聊天文档确定，凭据寿命跟随战报。 */
    record PendingShare(String reportId, String ownerId, String requestId, String messageId, long expiresAt) {
        public void validate(String channelKey, ChatMessage message, int historyCap) {
            if (historyCap < 1 || expiresAt <= message.sentAt() || !message.messageId().equals(messageId)
                    || !message.senderId().equals(ownerId) || !channelKey.startsWith(message.channel() + ":")
                    || reportId == null || reportId.isBlank() || requestId == null || requestId.isBlank()) {
                throw new IllegalArgumentException("战报分享凭据与消息不符或容量无效");
            }
        }
    }

    /** 消息与待确认凭据一起写入。普通聊天和消息裁剪不产生或删除凭据。 */
    void appendSharedReport(String channelKey, ChatMessage message, int historyCap, PendingShare share);

    /** 只返回这一频道及战报的有效凭据，惰性清理到期项。 */
    List<PendingShare> pendingShares(String channelKey, String reportId, long now);

    /** 正式分享账读回成功后逐条确认，保留同一战报的并发分享。 */
    void confirmShare(String channelKey, PendingShare share);

    /** 同一频道/说话人递增投递，水位与追加原子写，历史裁剪不丢幂等事实。 */
    boolean appendChatOrdered(String channelKey, ChatMessage message, int historyCap, long sequence);

    long chatDeliverySequence(String channelKey, String senderId);

    /**
     * 取某频道的最近消息，按时间升序。
     *
     * <p><b>给了游标却在这段历史里找不到 ⇒ 空页</b>，而不是退回到"最新一页"：
     * 两种找不到（已被保留窗口淘汰、以及根本是别处的 id）要的都是同一个答案。
     * 退化成最新一页的表现是"往下翻反而看到刚才那一屏"，客户端会把它当新消息追加，
     * 于是同一句话在界面上出现两次。
     *
     * @param beforeMessageId 游标；null 表示从最新往回取
     */
    List<ChatMessage> chat(String channelKey, String beforeMessageId, int limit);

    boolean hasMore(String channelKey, String beforeMessageId, int limit);

    // ---------- 社交事件（验收 5 / 12） ----------

    void pushEvent(String playerId, SocialEvent event);

    List<SocialEvent> unreadEvents(String playerId);

    /**
     * 标记已读。空列表表示全部标记。
     *
     * @return 实际标记掉的条数
     */
    int ackEvents(String playerId, List<String> eventIds);

    // ---------- 集结（B10 §5） ----------

    /** 跨集结/军队文档的持久结清计划。先记计划，再取消/退出，最后逐人幂等退兵。 */
    record RallySettlement(String settlementId, String rallyId, String groupId, String quitterId,
                           boolean abortDeparture, Map<String, Map<String, Long>> refunds,
                           Boolean refreshPower) {
        // 旧日志缺字段时为 null。只有明确标记的到期退款需要第二阶段。
        public RallySettlement(String settlementId, String rallyId, String groupId, String quitterId,
                               boolean abortDeparture, Map<String, Map<String, Long>> refunds) {
            this(settlementId, rallyId, groupId, quitterId, abortDeparture, refunds, null);
        }

        public RallySettlement {
            java.util.LinkedHashMap<String, Map<String, Long>> copy = new java.util.LinkedHashMap<>();
            refunds.forEach((player, troops) -> copy.put(player, Map.copyOf(troops)));
            refunds = java.util.Collections.unmodifiableMap(copy);
        }
    }

    /** 同一结清键只建一次；返回首次保存的计划，不能覆盖已开始执行的退款口径。 */
    RallySettlement putRallySettlementIfAbsent(RallySettlement settlement);

    /** 包括已取消集结的未结清计划，不能只扫描 PREPARING。 */
    List<RallySettlement> pendingRallySettlementsOf(String groupId);

    /** 包括已取消且没有出发计划的国家集结。此处只发现任务，不推断兵力已经提交。 */
    List<RallySettlement> pendingRallyPowerRefreshes();

    /** 退兵入档且所需战力刷新成功后才移除计划。军队凭据保留，防止删除响应丢失后的重放。 */
    void removeRallySettlement(String settlementId);

    /** 出发恢复日志；完整行军快照在首次建立行军之前冻结，恢复不会改出发时间/武将/目标。 */
    record RallyDeparturePlan(String rallyId, String groupId, long departAt,
                              String fatigueNationId, com.ironoath.core.march.March.Snapshot march) {
        public String marchId() { return "march_rally_" + rallyId; }
    }

    RallyDeparturePlan putRallyDepartureIfAbsent(RallyDeparturePlan plan);
    Optional<RallyDeparturePlan> rallyDepartureOf(String rallyId);
    List<RallyDeparturePlan> pendingRallyDepartures();
    /** 只冻结首次快照，重复调用返回已落档那份，不能按恢复时刻重算出发。 */
    RallyDeparturePlan attachRallyDepartureMarch(String rallyId, com.ironoath.core.march.March.Snapshot march);
    void removeRallyDeparture(String rallyId);

    /**
     * 写入或更新一次集结（乐观锁）。Rally 是可变对象，调用方改完必须写回来。
     *
     * @param expectedVersion 创建时传 {@code 0}，更新时传读到的 {@code rally.version()}
     * @return 写入后的版本号
     * @throws IllegalStateException 期望版本与库里不一致（有并发写入，调用方必须重读重试）
     */
    long saveRally(Rally rally, long expectedVersion);

    Optional<Rally> rallyOf(String rallyId);

    /**
     * 某个组织（小队 / 联盟 / 国家）里进行中的集结，按创建时刻升序。
     *
     * <p>只返回 PREPARING 的：已出发/已取消的集结留在面板上没有意义，
     * 而「点进去发现早就出发了」比「看不到」更让人困惑。
     */
    List<Rally> preparingRalliesOf(String groupId);

    /**
     * 全部<b>已到出发时刻但仍在准备中</b>的集结，按创建时刻升序。
     *
     * <p><b>为什么需要一次跨组织的扫描</b>：出发是请求驱动的（服务端不跑定时器），
     * 触发点是任意一次行军到期扫描 —— 而发起扫描的那个玩家跟这些集结毫无关系。
     * 只按组织查就得先知道「有哪些组织有集结」，那等于再维护一份会漂移的索引。
     */
    List<Rally> dueRallies(long now);

    // ---------- 帮助请求 ----------

    void putHelpRequest(HelpRequest request);

    Optional<HelpRequest> helpRequest(String requestId);

    /**
     * 「谁和我在同一个组织里」：小队队友 + 联盟盟友，去重、不含自己。
     *
     * <p><b>为什么这条查询住在存储而不是某个服务里</b>：它读的就是本端口持有的两张成员表，
     * 而它同时被两条路径需要（求助请求的广播、以及其它通知）；放在服务里会让另一个服务
     * 为了发一条通知去依赖那个服务 —— {@code CityAppService → SocialAppService} 正是这么成环的。
     */
    List<String> peerPlayerIds(String playerId);

    void removeHelpRequest(String requestId);

    /** 全部待帮助请求。红点与「一键帮助」都基于它。 */
    List<HelpRequest> helpRequests();

    /** 帮助次数 +1。 */
    void markHelped(String requestId);

    // ---------- 举报与拉黑（B22 §一 3） ----------

    /**
     * 一条举报留痕（B22 §一 3）。**只记不改**：它是运营查证用的台账，
     * 处理结果（封不封、封多久）不在服务端 —— 那是运营侧的决定（§五 裁决②）。
     */
    record ReportRecord(String reportId, String reporterId, String targetPlayerId,
                        String messageId, String reason, String detail, long createdAt) {
        public ReportRecord {
            if (reportId == null || reportId.isBlank()) {
                throw new IllegalArgumentException("reportId 不得为空");
            }
            if (reporterId == null || reporterId.isBlank()) {
                throw new IllegalArgumentException("reporterId 不得为空");
            }
            if (targetPlayerId == null || targetPlayerId.isBlank()) {
                throw new IllegalArgumentException("targetPlayerId 不得为空");
            }
            if (reason == null || reason.isBlank()) {
                throw new IllegalArgumentException("reason 不得为空");
            }
        }
    }

    /** 落一条举报留痕。 */
    void appendReport(ReportRecord report);

    /**
     * {@code sinceMillis} 之后的举报记录，<b>按时间倒序</b>（同刻按 reportId 定序，两个实现必须一致），
     * 最多 {@code limit} 条。只读出口是运维令牌那一个端点（B22 §一 3 的"留痕必须可查"）。
     */
    List<ReportRecord> reportsSince(long sinceMillis, int limit);

    /** {@code sinceMillis} 之后的举报条数，**不受 limit 影响**（运营侧那一行的"窗口内共几条"）。 */
    int reportTotalSince(long sinceMillis);

    /** 某人在 {@code sinceMillis} 之后举报了某个目标几次（限频防刷用，见 global.SOCIAL_REPORT_DAILY_LIMIT）。 */
    int reportCount(String reporterId, String targetPlayerId, long sinceMillis);

    /** 拉黑。已在名单里就是幂等成功（不产生第二条账）。 */
    void block(String playerId, String targetPlayerId);

    /** 取消拉黑。不在名单里也是幂等成功。 */
    void unblock(String playerId, String targetPlayerId);

    /** 我拉黑的玩家，最近的在前。 */
    List<String> blockedPlayers(String playerId);

    /** {@code blocker} 是否拉黑了 {@code blocked}（方向敏感：两个方向要分开问，错误文案才说得清是谁拒收了谁）。 */
    boolean hasBlocked(String blocker, String blocked);

    // ---------- 关注（B22 §一 4） ----------

    /**
     * 关注一个人（单向）。已经在名单里就是幂等成功。
     *
     * <p>**单向**（§五 裁决④）：对方不需要做任何事，也不会收到"谁关注了你" ——
     * 那等于把"谁在看你"透出去，而关注是轻社交，不是互加好友的半步审批。
     */
    void follow(String playerId, String targetPlayerId);

    /** 原子检查名额并关注。已有目标保持原位置并返回 true，只有新增且无名额时返回 false。 */
    boolean followIfRoom(String playerId, String targetPlayerId, long cap);

    /** 取消关注。不在名单里也是幂等成功。 */
    void unfollow(String playerId, String targetPlayerId);

    /** 我关注的人，最近关注的在前。 */
    List<String> followedPlayers(String playerId);

    // ---------- 测试与运维 ----------

    int counts();

    /** 清空全部状态。单测在 {@code @BeforeEach} 里调用。 */
    void clear();
}
