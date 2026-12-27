package com.ironoath.web.battle;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.ironoath.battle.BattleResult;
import com.ironoath.battle.BattleType;
import com.ironoath.battle.BossMechanic;
import com.ironoath.battle.RoundSnapshot;
import com.ironoath.battle.SkillTrigger;
import com.ironoath.battle.UnitType;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.Result;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.common.log.TraceContext;
import com.ironoath.common.num.FixedPoint;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.ConfigException;
import com.ironoath.config.cfg.SkillCfg;
import com.ironoath.web.dto.generated.BattlePlaybackParams;
import com.ironoath.web.dto.generated.BattleReportBrief;
import com.ironoath.web.dto.generated.BattleReportListResp;
import com.ironoath.web.dto.generated.BattleReportPageResp;
import com.ironoath.web.dto.generated.BattleReportResp;
import com.ironoath.web.dto.generated.BattleResultView;
import com.ironoath.web.dto.generated.BattleSide;
import com.ironoath.web.dto.generated.ChatChannel;
import com.ironoath.web.dto.generated.LootEntry;
import com.ironoath.web.dto.generated.ReportShareReq;
import com.ironoath.web.dto.generated.ReportShareResp;
import com.ironoath.web.dto.generated.RoundView;
import com.ironoath.web.dto.generated.SkillTriggerView;
import com.ironoath.web.dto.generated.UnitStack;
import com.ironoath.web.service.SocialAppService;
import com.ironoath.web.social.SocialStore.PendingShare;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 职责：战报的落库、查询与「内核战果 → 协议视图」的映射（B09 战报持久化）。
 * 依赖：game-battle 的战果类型、game-config（skill 表取中文名）、{@link BattleReportStore}。
 *
 * <p><b>为什么必须有战报，而不是让玩家看日志</b>：B05 已经交付了客户端的 BattlePlayback
 * （逐回合时间轴、1x/2x、跳过），它一直在等这份数据 —— 没有战报，
 * 玩家打完一场只看到「兵少了、资源多了」，中间发生了什么完全是黑箱。
 * 而战斗是这类游戏里最容易引发数值争议的地方：「我 3000 兵怎么打不过 2000 兵」
 * 若没有逐回合的减员系数与乘区可看，玩家的结论只会是「这游戏数值是假的」。
 *
 * <p><b>视图里刻意不含双方的完整属性</b>：{@code RoundView} 只有每回合的兵力、损失、
 * 有效攻击/防御与减员系数，没有对方的兵种属性表与武将明细。
 * 回放需要的是「发生了什么」，不是「对方有多强」—— 后者是侦查的职责（B07 §3），
 * 白送会让情报系统失去意义。
 *
 * <p>新战果在内核记录技能触发方。旧战报缺少该字段时才用「heroId 在哪一方的上阵名单里」
 * 兼容读取。同将旧档无法还原施放方，沿用原版攻方优先的显示顺序。
 */
@Service
public class BattleReportService {

    private static final Logger LOG = LoggerFactory.getLogger(BattleReportService.class);

    // 每次最多读 64 份完整战果和一条前瞻记录，实际出页仍以序列化后的响应预算为准。
    private static final int PAGE_LIMIT = 64;

    private final ConfigRegistry configs;
    private final BattleReportStore store;
    private final TimeService timeService;
    /**
     * 分享要把消息写进组织频道，而频道的资格/限流/送检都在聊天域里 ——
     * 那条路只此一条（见 {@code SocialAppService.postSharedReport} 的注释）。
     */
    private final SocialAppService social;
    /** 击杀上报（B23 的 KILL 榜）。战报域是所有战斗的唯一漏斗，所以击杀累计挂在这里。 */
    private final com.ironoath.web.rank.RankBoardService ranks;
    /** 国战击杀累计（B13 §7）：同一个漏斗的第二位读者 —— 见下面 record 里那段"为什么挂在这里"。 */
    private final com.ironoath.web.nation.WarStore wars;
    private final com.ironoath.web.nation.NationMembership membership;

    public BattleReportService(ConfigRegistry configs, BattleReportStore store,
                               TimeService timeService, SocialAppService social,
                               com.ironoath.web.rank.RankBoardService ranks,
                               com.ironoath.web.nation.WarStore wars,
                               com.ironoath.web.nation.NationMembership membership) {
        this.configs = configs;
        this.store = store;
        this.timeService = timeService;
        this.social = social;
        this.ranks = ranks;
        this.wars = wars;
        this.membership = membership;
    }

    /**
     * 记录一场战斗。
     *
     * <p>PVP 时攻守双方应当各记一份（除 ownerId 外内容相同），
     * 这样两个人都能在自己的列表里看到同一场 —— 只记攻方的话，
     * 被打的那个人下线回来完全不知道自己是怎么输的，而那是他最想知道的时刻。
     * 两份记录相同，但列表里的「对手」与「胜/败」是<b>按主人视角渲染</b>的
     * （见 {@code BattleReport.opponentId()} / {@code won()}），
     * 所以两个人看到的是同一场战斗的两个视角，而不是两条重复数据。
     *
     * @param attackerName 攻方昵称。<b>PVE 调用方传 null</b>：那种战报的主人就是攻方，
     *                     对手名永远取守方名（野怪名或关卡名），这个字段用不上。
     *                     <b>PVP 必须传</b>：守方那一份的对手显示名取的正是它，
     *                     缺了它守方点开战报会看到「对手：我自己」
     */
    public BattleReport record(String ownerId, String attackerId, String defenderId,
                               String defenderName, String attackerName, BattleType battleType,
                               List<String> attackerHeroIds, List<String> defenderHeroIds,
                               BattleResult result, long now) {
        long ttlSeconds = configs.longParam("BATTLE_REPORT_TTL_SECONDS");
        BattleReport report = new BattleReport(
                "battle_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16),
                ownerId, attackerId, defenderId, defenderName, attackerName, battleType,
                attackerHeroIds, defenderHeroIds, result, now, now + ttlSeconds * 1000L);
        store.save(report);
        // 击杀累计（B23 §一 1 的 KILL 榜）：**按主人视角**算 —— 战报里攻守两方各存一份，
        // 所以"对方死掉的那些"才是这份记录主人的击杀。只算阵亡（wounded 是伤兵，治得回来）
        long kills = ownerId.equals(attackerId) ? result.defDead() : result.atkDead();
        ranks.reportKills(ownerId, nicknameOf(ownerId), kills);
        // 国战击杀累计（B13 §7）也挂在这个漏斗上，理由与 KILL 榜同一条：打野、打关卡、攻城、拦截
        // 四条战斗路径全都经过这里，写在任何一条 service 里都会漏掉另外三条 ——
        // 而"全服累计击杀"要的恰恰是<b>不打王城的人也算进来</b>。
        // 只算阵亡（上面那条三目已经是主人视角的阵亡数），伤兵治得回来，不算被消灭。
        //
        // PVP 双方各记一份战报，所以这一句会被两边各调一次，各自的击杀是对方阵亡的那些 ⇒
        // 全服总数 = 双方阵亡之和，每个死亡只被计一次（不是双计）。
        //
        // 刻意不包 try/catch：这一句与上一句、与战报落库是同级的写。给国战记账单独吞一次异常，
        // 症状是进度条悄悄不涨而没有任何地方报错 —— 那正是本仓反复防的"判定写了却没接上"。
        com.ironoath.web.nation.WarStore.KillResult warResult =
                wars.recordKills(membership.nationIdOf(ownerId), ownerId, kills, now);
        if (LOG.isDebugEnabled() && warResult != com.ironoath.web.nation.WarStore.KillResult.SKIPPED) {
            LOG.debug("国战击杀归属 ownerId={} 结果={} 击杀数={}", ownerId, warResult, kills);
        }
        // 国战疲劳（B13 §7）也挂在同一个漏斗上：与击杀同一条理由 —— 四条战斗路径全经过这里，
        // 写在任何一条 service 里都会漏掉另外三条。**只算伤兵**（治得回来，但那一轮出了力），
        // 与"击杀只算阵亡"刻意对称：阵亡进击杀账、伤兵进疲劳账，两笔账各记各的。
        // 按主人视角取自己这一方的伤兵（战报攻守双方各一份，与上面那条三目同一条口径）。
        long wounded = ownerId.equals(attackerId) ? result.atkWounded() : result.defWounded();
        com.ironoath.web.nation.WarStore.FatigueResult fatigueResult =
                wars.addFatigue(membership.nationIdOf(ownerId), ownerId, 0L, wounded);
        if (LOG.isDebugEnabled()
                && fatigueResult != com.ironoath.web.nation.WarStore.FatigueResult.SKIPPED) {
            LOG.debug("国战疲劳累积 ownerId={} 结果={} 伤兵={}", ownerId, fatigueResult, wounded);
        }
        LOG.info("战报已落库 reportId={} ownerId={} 类型={} 对手={} 结果={} 回合={} seed={} 过期={}",
                report.reportId(), ownerId, battleType, defenderId, result.winner(),
                result.totalRounds(), result.seed(), report.expiresAt());
        return report;
    }

    /** Persist the original COMBAT reports only; KILL and War effects have their own operation-scoped receipts. */
    public List<BattleReport> recordStrategic(StrategicBattleReportPlan plan,BattleResult result) {
        if(plan==null || result==null)throw new IllegalArgumentException("原战略战报计划/战果缺失");
        var saved=new ArrayList<BattleReport>(plan.recipients().size());
        for(var recipient:plan.recipients()) {
            var report=new BattleReport(recipient.reportId(),recipient.ownerId(),recipient.attackerId(),recipient.defenderId(),
                    recipient.defenderName(),recipient.attackerName(),plan.battleType(),recipient.attackerHeroIds(),
                    recipient.defenderHeroIds(),result,plan.createdAt(),plan.expiresAt());
            var persisted=store.saveExact(report);
            if(!report.equals(persisted))throw new IllegalStateException("战略战报精确写回执载荷不一致");
            var observed=store.findById(report.reportId())
                    .orElseThrow(()->new IllegalStateException("战略战报完整写入后独立读回缺失"));
            if(!report.equals(observed))throw new IllegalStateException("战略战报独立读回与原COMBAT载荷不一致");
            saved.add(observed);
        }
        return List.copyOf(saved);
    }

    /** 上报击杀时用的昵称：战报域不认识玩家账户，从社交域借一个（它已经有这一处查询）。 */
    private String nicknameOf(String playerId) {
        return social.nicknameOf(playerId);
    }

    /** 我的战报列表（先惰性清理过期的，再返回）。 */
    public BattleReportListResp list(String playerId) {
        requirePlayer(playerId);
        long now = timeService.serverNow();
        purgeExpired(now);
        return new BattleReportListResp(store.reportsOf(playerId).stream().map(this::brief).toList(), now);
    }

    public BattleReportPageResp page(String playerId, Long afterCreatedAt, String afterReportId) {
        requirePlayer(playerId);
        if ((afterCreatedAt == null) != (afterReportId == null)
                || (afterCreatedAt != null && (afterCreatedAt < 0 || afterReportId.isBlank()))) {
            throw new BizException(ErrorCode.PARAM_INVALID, "战报分页需要上一条的生成时间和编号");
        }
        long now = timeService.serverNow();
        purgeExpired(now);
        List<BattleReport> candidates = store.reportsAfter(playerId, afterCreatedAt, afterReportId, PAGE_LIMIT + 1);
        // 与 ResultBodyAdvice 的完整信封对齐。外层时钟在回写时才取，用最长有效值留足空间。
        // false 比 true 多一字节。数组括号已计入空页，每多一行只再算该行和分隔逗号。
        var empty = new BattleReportPageResp(List.of(), now, false);
        long remaining = configs.longParam("PERF_PAYLOAD_MAX_BYTES")
                - wireBytes(Result.ok(empty).withTraceId(TraceContext.traceId()).withServerNow(Long.MAX_VALUE));
        List<BattleReportBrief> rows = new ArrayList<>();
        for (BattleReport report : candidates) {
            if (rows.size() == PAGE_LIMIT) break;
            BattleReportBrief row = brief(report);
            remaining -= wireBytes(row) + (rows.isEmpty() ? 0 : 1);
            if (remaining < 0) break;
            rows.add(row);
        }
        if (rows.isEmpty() && remaining < 0) {
            throw new BizException(ErrorCode.SYSTEM_ERROR, "战报摘要超过单次响应上限");
        }
        return new BattleReportPageResp(rows, now, rows.size() < candidates.size());
    }

    private static int wireBytes(Object value) {
        try {
            return JsonUtils.mapper().writeValueAsBytes(value).length;
        } catch (JsonProcessingException e) {
            throw new UncheckedIOException("战报摘要序列化失败", e);
        }
    }

    private BattleReportBrief brief(BattleReport report) {
        BattleResult result = report.result();
        return new BattleReportBrief(report.reportId(),
                com.ironoath.web.dto.generated.BattleType.valueOf(report.battleType().name()),
                report.opponentId(), report.opponentName(),
                BattleSide.valueOf(result.winner().name()), report.won(), result.totalRounds(),
                result.atkDead() + result.atkWounded(), result.defDead() + result.defWounded(),
                report.createdAt(), report.expiresAt());
    }

    /**
     * 打开一份战报的完整回放数据。
     *
     * <p><b>非本人且无当前频道分享权限的战报一律回「不存在」</b>，与 {@code MarchAppService.requireOwnMarch}
     * 同一条口径：回「不属于你」等于给了一个探测别人战报 id 的接口 ——
     * 而 PVP 战报里含对方的兵力构成，那是侦查才能拿到的情报。
     */
    public BattleReportResp open(String playerId, String reportId) {
        requirePlayer(playerId);
        if (reportId == null || reportId.isBlank()) {
            throw new BizException(ErrorCode.PARAM_INVALID, "reportId 不得为空");
        }
        long now = timeService.serverNow();
        BattleReport report = store.findById(reportId).orElse(null);
        if (report == null || !visibleTo(playerId, report, now)) {
            // 不是你的、又没有分享给你 ⇒ 一律按"不存在"回。分开说"存在但不是你的"
            // 等于给了一条探测别人战报 id 的通道，而玩家从中得不到任何可操作的信息
            throw new BizException(ErrorCode.BATTLE_REPORT_NOT_FOUND, "战报不存在: " + reportId);
        }
        if (report.expired(now)) {
            // 过期但还没被清理到：明确说清楚是过期，而不是回一个空的回放。
            // 玩家看到「8 回合的战斗、0 个回合数据」会以为战报坏了
            throw new BizException(ErrorCode.BATTLE_REPORT_EXPIRED,
                    "战报已过期（保留 " + configs.longParam("BATTLE_REPORT_TTL_SECONDS") / 3600L
                            + " 小时），无法回放");
        }
        // 回放时间参数随详情下发（与 TrackPolicy 随 /ops/app/version 下发同一条理由）：
        // 这两个数住在 global 表里，客户端再写一份就是同一个事实两个家。
        // **只发表里真有的这两条** —— 开场/结算/技能三段的时长表里没有，客户端按
        // 「与回合时长同量级」推导（BattleReportPanel.playbackOptionsOf），在这里再造三个数就是发明。
        return new BattleReportResp(report.reportId(), toView(report, now),
                report.createdAt(), report.expiresAt(), now,
                new BattlePlaybackParams(configs.longParam("BATTLE_ROUND_DISPLAY_MS"),
                        configs.stringParam("BATTLE_PLAYBACK_SPEEDS")));
    }

    /**
     * 把一份自己的战报分享到小队 / 联盟频道（B22 §一 2）。
     *
     * <p><b>为什么只能分享自己的</b>：战报里有自己的兵力构成、坐标与上阵武将 ——
     * 替别人分享等于替别人公开。所以先按 `ownerId` 判归属，再谈频道。
     *
     * <p><b>分享不发奖励</b>（B15 禁止诱导分享）：这里没有、也不该有任何 reward 逻辑。
     * 分享本身只是"把这一场贴给战友看"。
     *
     * <p>消息和待确认凭据一同写进频道，原请求重试或成员打开时可据此恢复中断的记账。
     * 先写频道（可能因资格/限流/送检失败），成功之后才记账 ——
     * 反过来的话，一次被限流拒绝的分享也会让这份战报对频道成员可见，
     * 而那件事没有任何人看得见（消息根本没发出去）。
     */
    public ReportShareResp share(String playerId, ReportShareReq req, long now) {
        requirePlayer(playerId);
        if (req == null || req.reportId() == null || req.reportId().isBlank()) {
            throw new BizException(ErrorCode.PARAM_INVALID, "reportId 不得为空");
        }
        if (req.channel() == null) {
            throw new BizException(ErrorCode.PARAM_INVALID, "channel 不得为空");
        }
        BattleReport report = store.findById(req.reportId()).orElse(null);
        if (report == null) {
            throw new BizException(ErrorCode.BATTLE_REPORT_NOT_FOUND, "战报不存在: " + req.reportId());
        }
        if (!report.ownerId().equals(playerId)) {
            throw new BizException(ErrorCode.REPORT_NOT_OWNED, "只能分享自己的战报");
        }
        if (report.expired(now)) {
            throw new BizException(ErrorCode.BATTLE_REPORT_EXPIRED,
                    "战报已过期（保留 " + configs.longParam("BATTLE_REPORT_TTL_SECONDS") / 3600L
                            + " 小时），不能分享");
        }
        ChatChannel channel = ChatChannel.valueOf(req.channel().name());
        SocialAppService.SharedPost post;
        try {
            post = social.postSharedReport(playerId, channel, shareText(report), req.requestId(),
                    report.reportId(), report.expiresAt(), now);
        } catch (BizException e) {
            if (e.errorCode() == ErrorCode.REQUEST_DUPLICATED) {
                // 只补原频道内同一次投递。换队、换盟后绝不能把旧消息的权限带到新组织。
                for (String key : social.channelKeysOf(playerId)) {
                    if (key.startsWith(channel.name() + ":")) {
                        repairShares(key, report, req.requestId(), now);
                    }
                }
            }
            throw e;
        }
        recordShare(post.channelKey(), post.share());
        String messageId = post.share().messageId();
        LOG.info("战报已分享 reportId={} 分享人={} 频道={} 消息={}",
                report.reportId(), playerId, channel, messageId);
        return new ReportShareResp(report.reportId(), req.channel(), messageId, now);
    }

    /**
     * 分享消息的正文。
     *
     * <p><b>格式是契约</b>：客户端靠结尾的 {@code [report:<id>]} 认出"这条可以点开回放"
     * （`game/social/ChatPanel.parseSharedReport`），显示时会把这一段摘掉。
     * 前缀可以随便改文案（对手名在后文），**但那一段标记必须原样保留** ——
     * 它是结构化引用，不是文案。
     */
    public static String shareText(BattleReport report) {
        return "分享了战报：" + report.opponentName() + " [report:" + report.reportId() + "]";
    }

    /** 这份战报对这名玩家是否可见：本人的，或分享到了他此刻所在的某个频道。 */
    private boolean visibleTo(String playerId, BattleReport report, long now) {
        if (report.ownerId().equals(playerId)) {
            return true;
        }
        List<String> keys = social.channelKeysOf(playerId);
        if (keys.isEmpty()) return false;
        // 同时在小队和联盟时，一个频道已有授权，另一个频道仍可能需要补账。
        for (String key : keys) {
            repairShares(key, report, null, now);
        }
        // 另一请求可能已在两次查询间补账并移除凭据。以最新的正式账和成员资格为准。
        List<String> confirmed = store.sharedChannels(report.reportId());
        return social.channelKeysOf(playerId).stream().anyMatch(confirmed::contains);
    }

    /** 重试只修复原请求。成员打开时，依据服务端凭据修复该频道，消息正文不参与授权。 */
    private void repairShares(String key, BattleReport report, String requestId, long now) {
        for (PendingShare share : social.pendingShares(key, report.reportId(), now)) {
            if (report.ownerId().equals(share.ownerId()) && report.expiresAt() == share.expiresAt()
                    && (requestId == null || requestId.equals(share.requestId()))) {
                recordShare(key, share);
            }
        }
    }

    private void recordShare(String key, PendingShare share) {
        store.markShared(share.reportId(), key);
        // markShared 在战报已清理时会静默返回。正式账可读后才能删除这一条消息的凭据。
        if (!store.sharedChannels(share.reportId()).contains(key)) {
            throw new IllegalStateException("战报分享记账未生效：" + share.reportId());
        }
        try {
            social.confirmShare(key, share);
        } catch (RuntimeException e) {
            // 正式账已读回。保留凭据，原请求重试或成员再次打开时继续清理。
            LOG.warn("战报分享凭据清理失败 reportId={} 频道={} 消息={}",
                    share.reportId(), key, share.messageId(), e);
        }
    }

    /** 清理过期战报。惰性调用（列表与详情入口都会触发），不跑定时器。 */
    public int purgeExpired(long now) {
        int removed = store.purgeExpired(now);
        if (removed > 0) {
            LOG.info("清理过期战报 数量={} 截止={}", removed, now);
        }
        return removed;
    }

    /** 内核战果 → 协议视图。 */
    private BattleResultView toView(BattleReport report, long now) {
        BattleResult result = report.result();
        List<RoundView> rounds = new ArrayList<>(result.rounds().size());
        for (RoundSnapshot round : result.rounds()) {
            List<SkillTriggerView> skills = new ArrayList<>(round.skills().size());
            for (SkillTrigger trigger : round.skills()) {
                skills.add(triggerView(trigger, report));
            }
            rounds.add(new RoundView(round.round(),
                    stacks(round.atkUnits()), stacks(round.defUnits()),
                    round.atkLoss(), round.defLoss(),
                    round.atkAttack(), round.defDefense(), round.attritionFixed(),
                    skills));
        }
        return new BattleResultView(
                BattleSide.valueOf(result.winner().name()),
                com.ironoath.web.dto.generated.BattleType.valueOf(report.battleType().name()),
                result.totalRounds(),
                rounds,
                stacks(result.atkSurvivors()),
                stacks(result.defSurvivors()),
                result.atkDead(), result.atkWounded(), result.atkOverflowDead(),
                result.defDead(), result.defWounded(), result.defOverflowDead(),
                lootOf(result.loot()),
                result.lootCapacity(),
                result.seed(),
                now);
    }

    private SkillTriggerView triggerView(SkillTrigger trigger, BattleReport report) {
        String side = sideOf(trigger, report);
        String id = trigger.skillId();
        // 治疗量和减益可能受上限截断，回放只投影实际生效值。
        long applied = trigger.appliedFixed();
        String mechanism = null;
        if (BattleSide.DEFENDER.name().equals(side) && BossMechanic.TRIGGER_SOURCE.equals(trigger.heroId())) {
            // 内核的增援、反击存人数，护盾存定点防御增量。只在输出时统一为协议定点值。
            switch (id) {
                case "boss_reinforcement" -> {
                    mechanism = "增援";
                    applied = FixedPoint.of(applied);
                }
                case "boss_shield_phase" -> mechanism = "护盾阶段";
                case "boss_counter_strike" -> {
                    mechanism = "反击";
                    applied = FixedPoint.of(applied);
                }
            }
        }
        return new SkillTriggerView(com.ironoath.web.dto.generated.SkillPhase.valueOf(trigger.phase().name()),
                id, mechanism != null ? mechanism : skillName(id), side, trigger.heroId(), applied);
    }

    /** 技能是哪一方触发的。新记录使用内核固化的 side，旧记录才走名单回退。 */
    private static String sideOf(SkillTrigger trigger, BattleReport report) {
        if (trigger.side() != null) {
            return trigger.side().name();
        }
        String heroId = trigger.heroId();
        if (BossMechanic.TRIGGER_SOURCE.equals(heroId)) {
            // BOSS 机制不是武将发出的，它永远属于守方。
            // 必须在「查上阵名单」之前拦下来，否则会掉进下面那个 IllegalStateException ——
            // 而这个异常会在玩家点开 BOSS 战报的那一刻抛出，战斗其实早就打完了
            return BattleSide.DEFENDER.name();
        }
        if (heroId != null && report.attackerHeroIds().contains(heroId)) {
            return BattleSide.ATTACKER.name();
        }
        if (heroId != null && report.defenderHeroIds().contains(heroId)) {
            return BattleSide.DEFENDER.name();
        }
        // 默认算攻方是错的：那会把守方的治疗显示成攻方的技能，
        // 而这种错误在回放里看起来完全合理，没人会发现，只会觉得数值对不上
        // 走到这里意味着内核新增了一种「非武将来源」的触发却没在这里登记
        throw new IllegalStateException("技能触发的来源 " + heroId + " 不在任何一方的上阵名单里，"
                + "无法判定归属。reportId=" + report.reportId()
                + ", 攻方=" + report.attackerHeroIds() + ", 守方=" + report.defenderHeroIds());
    }

    private String skillName(String skillId) {
        try {
            return configs.get(SkillCfg.class, skillId).name();
        } catch (ConfigException e) {
            // 历史技能可能已从配置移除，旧版本也可能遇到未知机制。
            // 回退成 id 而不是抛异常：战报是历史记录，不该因为今天的表变了就打不开
            LOG.warn("技能 {} 在 skill 表里已不存在，战报里用 id 代替中文名", skillId);
            return skillId;
        }
    }

    /** 按 UnitType 声明顺序展开成列表：顺序确定，客户端才能稳定复用节点。 */
    private static List<UnitStack> stacks(Map<UnitType, Long> units) {
        List<UnitStack> out = new ArrayList<>(UnitType.values().length);
        for (UnitType type : UnitType.values()) {
            Long count = units.get(type);
            if (count != null && count > 0L) {
                out.add(new UnitStack(
                        com.ironoath.web.dto.generated.UnitType.valueOf(type.name()), count));
            }
        }
        return out;
    }

    private static List<LootEntry> lootOf(Map<String, Long> loot) {
        List<LootEntry> out = new ArrayList<>(loot.size());
        loot.forEach((resourceType, amount) -> {
            if (amount > 0L) {
                out.add(new LootEntry(resourceType, amount));
            }
        });
        return out;
    }

    private static void requirePlayer(String playerId) {
        if (playerId == null || playerId.isBlank()) {
            throw new BizException(ErrorCode.PLAYER_NOT_FOUND, "playerId 不得为空");
        }
    }
}
