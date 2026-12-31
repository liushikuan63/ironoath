package com.ironoath.web.season;

import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.lock.PlayerLock;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.reward.RewardContext;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardService;
import com.ironoath.core.reward.RewardType;
import com.ironoath.core.season.SeasonSettlement;
import com.ironoath.core.season.SeasonTier;
import com.ironoath.core.season.SeasonTimeline;
import com.ironoath.core.resource.ResourceIds;
import com.ironoath.web.dto.generated.SeasonSettleReq;
import com.ironoath.web.dto.generated.SeasonSettleResp;
import com.ironoath.web.service.ServerCalendar;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;

/**
 * 职责：驱动 {@link SeasonSettlement} —— 实时榜上报、按快照结算、发奖、归档（B14 §3/§4/§5）。
 * 依赖：game-config（规则装配）、game-core 领域件、{@link RewardService}、{@link SeasonLedgerStore}。
 *
 * <p><b>为什么由请求驱动而不是 {@code @Scheduled}</b>：B14 禁止项明写「不要用 @Scheduled 触发结算」，
 * 分层检查也禁止常驻定时调度。所以结算是一个<b>幂等的、可重复调用的运营入口</b>
 * （{@code POST /season/settle}）：外部调度系统按时钟打一次，打三次也只发一次。
 * 快照同样是惰性的 —— 第一次结算请求进来时才拍，因此「最后一秒刷分」的时间窗是
 * <b>调度延迟</b>而不是「随时可刷」，而快照一旦拍下去就冻结了。
 *
 * <p><b>结算对象只来自榜，不去扫玩家表</b>：{@code PlayerRepository} 刻意没有全表遍历接口
 * （有它就有人会写全表扫描）。有名次的本来就只有报过战力的那批人，
 * 而没上榜的人奖励恒为 0 —— 遍历他们不会改变任何结果，只会把一次结算变成一次全服锁表。
 *
 * <p><b>Bot 不进这张榜</b>（B11 §七 / B13 §四 / B16 上线清单 §七 2）：
 * 榜是名次的唯一来源 —— 快照、{@code myRank}、发奖全从它派生，所以合规排除落在
 * <b>上榜入口</b>（{@link #report}）与 <b>读榜</b>（{@link #humanBoard}）两处：
 * 前者保证新写入里没有 Bot，后者保证存储里若有历史 Bot 也不会被重新装回名次。
 * 到结算那一刻再筛是错的：那时 Bot 已经占着名次（真人被挤到第 4），
 * 而"摘掉"的本意是连坑位一起让出来 —— 也让展示名次与发奖名次永远只有一个口径。
 */
@Service
public class SeasonSettlementService {

    private static final Logger LOG = LoggerFactory.getLogger(SeasonSettlementService.class);

    private final ConfigRegistry configs;
    private final TimeService timeService;
    private final SeasonRulesAssembler assembler;
    private final PlayerRepository players;
    private static final long LOCK_TIMEOUT_MS = 3000L;
    private final RewardService rewardService;
    private final PlayerLock playerLock;
    // 归档会跨季读账、删榜，必须与所有季的建账互斥。多实例共用 Redisson 时先取结算锁，
    // 再逐人取玩家锁。普通上报不取结算锁，同一实例仍在本地排队。
    private static final String SETTLEMENT_LOCK = "@season:settlement";
    private final Object settlementMutex = new Object();
    private final SeasonLedgerStore ledger;
    /**
     * 榜与快照的持久化。<b>它与账本一起才构成"可重放"</b>：账本管名次、应发金额和金币收据键，
     * 它管"结算依据是什么"。少了后者，重启后再点结算会从一张冷榜拍快照，
     * 而快照不可重拍 + 账本记成"已付过" ⇒ 名次算错的那批人永久拿不到（见 {@code SeasonBoardStore}）。
     */
    private final SeasonBoardStore boards;
    private final IdempotencyStore idempotency;
    /**
     * Bot 合规红线（§七 2「不占前 N 名奖励坑位」）的唯一判定入口。
     * 领域层刻意不知道 Bot 的存在（{@code check-no-bot-privilege.sh} 禁止身份渗进游戏逻辑），
     * 所以排除只能长在 web 这一侧的榜入口上。
     */
    private final com.ironoath.web.bot.BotRegistry bots;
    /**
     * 战令的赛季末补发（B24 验收 2：未领的奖励不静默作废）。
     *
     * <p><b>为什么挂在结算这一步而不是战令自己的读路径</b>：补发的前提是"这个赛季结束了"，
     * 而赛季结束这件事只有结算知道（`SeasonTimeline` 是纯时间轴，它不知道有没有人来结算过）。
     * 结算一年只跑一次、且已经带幂等键，所以这里不需要第二套触发机制。
     *
     * <p><b>受众与榜单不同</b>：结算的循环走的是榜单前 N 名，而战令的受众是本赛季打过分的所有人 ——
     * 所以补发按战令存储枚举，与上面那个循环各自独立。
     */
    private final com.ironoath.web.battlepass.BattlePassService battlePass;

    public SeasonSettlementService(ConfigRegistry configs, TimeService timeService,
                                   SeasonRulesAssembler assembler, PlayerRepository players,
                                   RewardService rewardService, SeasonLedgerStore ledger,
                                   SeasonBoardStore boards, IdempotencyStore idempotency,
                                   com.ironoath.web.bot.BotRegistry bots,
                                   com.ironoath.web.battlepass.BattlePassService battlePass,
                                   PlayerLock playerLock) {
        this.configs = configs;
        this.timeService = timeService;
        this.assembler = assembler;
        this.players = players;
        this.rewardService = rewardService;
        this.playerLock = playerLock;
        this.ledger = ledger;
        this.boards = boards;
        this.idempotency = idempotency;
        this.bots = bots;
        this.battlePass = battlePass;
    }

    /**
     * 上报实时战力到榜（由 {@code PowerRefreshService} 在每次重算后调用）。
     *
     * <p>未配置赛季锚点时静默跳过：那意味着这个服还没启用赛季，而不是「榜应该是空的」。
     *
     * <p><b>Bot 在这里被摘掉</b>（B11 §七：不得占据需真人竞争的前 N 名排行奖励坑位）：
     * 它不落库、不进实时榜，于是快照、{@code myRank} 与发奖同时不含它。
     * "落选不是错误"，所以走 {@code humanOnly} 的静默形状而不是拒绝 —— Bot 战力照常刷新，
     * 只是不参与这张榜。判定本体仍只有一个家：注册表（真人一律通过）。
     */
    public void report(String playerId, String name, long matchPower) {
        if (ServerCalendar.seasonStartOrZero(configs) == 0L) {
            return;
        }
        if (bots.humanOnly(playerId, "赛季榜奖励坑位") == null) {
            return;
        }
        String seasonId = assembler.timelineRules(timeService.serverNow()).seasonId();
        boards.report(seasonId, assembler.settlementBoard(),
                new SeasonSettlement.Entry(playerId, name == null ? playerId : name, matchPower));
    }

    /**
     * 玩家在<b>实时榜</b>上的名次（1-based；0 = 还没上报过战力，也就是未上榜）。
     *
     * <p>刻意不是快照榜：快照只在第一次结算时拍下，面板要显示的是「我现在第几名」，
     * 而结算只认快照（B14 禁止项）。同一个方法名读两份数据会迟早接错，所以这里不叫 rank。
     */
    public int liveRank(String playerId) {
        if (ServerCalendar.seasonStartOrZero(configs) == 0L) {
            return 0;
        }
        return liveRank(playerId, assembler.timelineRules(timeService.serverNow()));
    }

    int liveRank(String playerId, SeasonTimeline.Rules timeline) {
        var entries = humanBoard(timeline.seasonId(), assembler.settlementBoard());
        for (int i = 0; i < entries.size(); i++) {
            if (entries.get(i).id().equals(playerId)) {
                return i + 1;
            }
        }
        return 0;
    }

    /**
     * 结算本赛季。可重复调用：幂等键是 {@code requestId} + 领域层的 {@code seasonId:playerId}。
     *
     * @throws BizException 赛季未启用、本赛季还在进行中（没到结算期）、或快照无法冻结
     */
    public SeasonSettleResp settle(SeasonSettleReq req) {
        long now = timeService.serverNow();
        String requestId = req == null ? null : req.requestId();
        if (requestId == null || requestId.isBlank()) {
            throw new BizException(ErrorCode.REQUEST_ID_MISSING, "赛季结算必须带 requestId");
        }
        long ttlMs = configs.longParam("REQUEST_ID_TTL_SECONDS") * 1000L;
        var requestClaim = idempotency.tryClaim(requestId, now, ttlMs)
                .orElseThrow(() -> new BizException(ErrorCode.REQUEST_DUPLICATED, "requestId=" + requestId));
        try {
            synchronized (settlementMutex) {
                return playerLock.runLocked(SETTLEMENT_LOCK, LOCK_TIMEOUT_MS, () -> doSettle(req, now));
            }
        } catch (RuntimeException e) {
            idempotency.releaseClaim(requestClaim);
            throw e;
        }
    }

    private SeasonSettleResp doSettle(SeasonSettleReq req, long now) {
        // 锚点、阶段、奖励、分页和段位都来自同一次发布。只在持锁结算时复制一次。
        ConfigRegistry snapshot = configs.readOnlySnapshot();
        var frozenRules = new SeasonRulesAssembler(snapshot, timeService);
        long seasonStart = ServerCalendar.seasonStartOrZero(snapshot);
        if (seasonStart == 0L) {
            throw new BizException(ErrorCode.PARAM_INVALID,
                    "未配置 SEASON_START_AT，赛季未启用，没有可结算的赛季");
        }
        // 阶段守卫、快照和账本必须共用受理请求时的赛季，不能在锁内重读时钟跨到下一季。
        var resolved = frozenRules.resolveForSettlement(now, seasonStart);
        var period = resolved.period();
        SeasonTimeline timeline = period.timeline();
        seasonStart = period.startAt();
        SeasonTimeline.Phase phase = timeline.phaseAtTime(now, seasonStart);
        if (phase != SeasonTimeline.Phase.SETTLE && phase != SeasonTimeline.Phase.REST) {
            // 提前结算会把人按还没打完的榜发奖，而发出去的奖励收不回来；到点没结算则是漏发
            throw new BizException(ErrorCode.PARAM_INVALID,
                    "当前是" + phase.name() + "阶段，只有结算期或休赛期能结算（赛季第 "
                            + (SeasonTimeline.dayIndexOf(now, seasonStart) + 1) + " 天 / 共 "
                            + timeline.rules().totalDays() + " 天）");
        }
        // 同季也可能热更规则。一次结算只取一份规则，已入账金额仍由 pay 按原账恢复。
        var rules = SeasonRulesAssembler.settlementRules(snapshot);
        var settlement = new SeasonSettlement(timeline.rules().seasonId(), rules);
        var board = rules.snapshotBoard();
        var frozen = boards.snapshot(settlement.seasonId(), board);
        var entries = humanBoard(settlement.seasonId(), board);
        if (frozen == null) {
            var proposal = new SeasonSettlement.Snapshot(board, now, entries);
            if (boards.saveSnapshotIfAbsent(settlement.seasonId(), proposal)) {
                frozen = proposal;
                LOG.info("赛季快照已拍下并落库 seasonId={} 榜={} 条目={} 时刻={}",
                        settlement.seasonId(), board, entries.size(), now);
            } else {
                // 另一实例抢先拍榜。它拍榜前可能又有人上榜，分页名单也必须重读。
                frozen = boards.snapshot(settlement.seasonId(), board);
                entries = humanBoard(settlement.seasonId(), board);
            }
        }
        if (frozen == null || frozen.board() != board) {
            throw new BizException(ErrorCode.SYSTEM_ERROR,
                    "赛季快照未能就绪（落库与读取不一致）：拒绝按实时榜结算，请检查赛季榜存储");
        }
        // 只有持久化成功或读回的胜方快照才能发奖。写入抛错时整个工作集随请求丢弃。
        settlement.restoreSnapshot(frozen);
        long snapshotAt = frozen.snapshotAt();

        int pageSize = pageSize(req.pageSize(), snapshot);
        SeasonTier tier = new SeasonTier(frozenRules.tierRules());
        int fresh = 0;
        long coinTotal = 0L;
        long goldTotal = 0L;
        // 分页而不是全表：一页失败只影响这一页，而幂等键保证已结算的人不会被再发一次
        for (int from = 0; from < entries.size();) {
            int end = from + Math.min(pageSize, entries.size() - from);
            var slice = entries.subList(from, end);
            from = end;
            List<String> page = new ArrayList<>(slice.size());
            for (SeasonSettlement.Entry entry : slice) {
                page.add(entry.id());
            }
            for (SeasonSettlement.Award award : settlement.settlePage(page,
                    playerId -> tier.place(powerOf(playerId)).tier())) {
                // firstTime 只描述本轮金额计算。跨请求按账本和发奖收据恢复。
                String seasonId = settlement.seasonId();
                long remaining = Long.MAX_VALUE - goldTotal;
                Payment payment = playerLock.runLocked(award.playerId(), LOCK_TIMEOUT_MS,
                        () -> pay(seasonId, award, remaining));
                if (payment.newRecord()) {
                    fresh++;
                    coinTotal = Math.addExact(coinTotal, award.seasonCoin());
                }
                goldTotal = Math.addExact(goldTotal, payment.gold());
            }
        }
        List<String> expired = settlement.archive(settlement.seasonId());
        if (!expired.isEmpty()) {
            LOG.warn("领域层判定有赛季超出归档保留数：{}（有账季和无账季分别判定保留窗口，"
                    + "理由见 recoverAndPurgeOlderSeasons 的注释）", expired);
        }
        // distributedGold 按本次首次受理的金额统计，恢复旧账不增加当季人数或赛季币。
        goldTotal = recoverAndPurgeOlderSeasons(resolved, rules.archiveCollections(), goldTotal);
        LOG.info("赛季结算 seasonId={} 本次新结算={}人 发金币={} 发赛季币={} 依据快照={} 榜单人数={}",
                settlement.seasonId(), fresh, goldTotal, coinTotal, snapshotAt, entries.size());
        // 战令：把"已达成但没领"的档位奖励按档发进邮箱。**补发失败不回滚结算** ——
        // 结算发的是赛季币与金币（账本是凭据），战令补发是另一本账；
        // 让一个域的失败挡住另一个域已经落库的发奖，只会让"结算了一半"变成常态
        try {
            battlePass.sweepSeasonToMail(settlement.seasonId());
        } catch (RuntimeException e) {
            LOG.error("战令赛季末补发失败 seasonId={}：结算已完成，补发可以重跑"
                    + "（补发的幂等靠战令进度里的已领标记，重跑不会重复发）", settlement.seasonId(), e);
        }
        return new SeasonSettleResp(settlement.seasonId(), fresh, coinTotal, goldTotal,
                snapshotAt, now);
    }

    /**
     * 归档保留的物理执行者：把超出保留数的旧赛季从账本与榜/快照两处删掉（B14 §五 3「保留 3 个赛季」，
     * 2026-09-13 裁决 C17）。挂在结算之后而不是开一个新端点 —— 结算是唯一的写者，
     * 多一个运维入口就是第二个真相。
     *
     * <p><b>为什么不直接用领域层 {@code SeasonSettlement.archive()} 的返回值</b>：那份
     * {@code archived} 集合是<b>进程内</b>的，而本服务每次结算都新建一个 settlement 实例，
     * 所以它每次只装得下当前这一季 ⇒ 恒返回空。照它写清理代码会是一段永远跑不到的死码，
     * 症状与"清理根本没写"一模一样。真源换成存储里确实存在过的季号（{@code ledger.seasonIds()}）。
     *
     * <p><b>季号字典序为什么能当时间序用</b>：{@code season.json} 的行 id 形如
     * {@code season_01_phase_3}，季号补零到两位，所以字典序与时间序一致。
     *
     * <p><b>两条 fail-safe</b>：当前季永不进候选；且只有<b>严格小于</b>当前季号的才会被删。
     * 万一将来季号格式不再补零，最坏结果是少删（旧档多留一阵，仍然安全），
     * 而不是删掉一个还在申诉窗口内的赛季（不可恢复）。
     */
    private long recoverAndPurgeOlderSeasons(SeasonRulesAssembler.ResolvedPeriod resolved, int keep,
                                             long goldTotal) {
        String currentSeasonId = resolved.period().timeline().rules().seasonId();
        Set<String> recorded = ledger.seasonIds();
        List<String> older = new ArrayList<>();
        for (String seen : recorded) {
            if (seen.compareTo(currentSeasonId) < 0) {
                older.add(seen);
            }
        }
        older.sort(Comparator.reverseOrder());
        // 换季后原榜不再参与结算。归档前必须先还原所有旧季的有键账，失败由原请求重试。
        for (String seasonId : older) {
            for (var record : ledger.goldClaims(seasonId)) {
                long remaining = Long.MAX_VALUE - goldTotal;
                long paid = playerLock.runLocked(record.playerId(), LOCK_TIMEOUT_MS,
                        () -> payGold(seasonId, record, false, remaining));
                goldTotal = Math.addExact(goldTotal, paid);
            }
        }
        // keep 里要给当前季留一个位子：B14 那句"保留 3 个赛季"含正在跑的这一季
        for (int i = Math.max(0, keep - 1); i < older.size(); i++) {
            String stale = older.get(i);
            // 重试靠账本枚举季号。榜和两类快照都清完后才删账，中途失败可按原季再次清理。
            int boardRows = boards.purgeSeason(stale);
            int records = ledger.purgeSeason(stale);
            LOG.warn("归档超出保留期（保留 {} 个赛季），已删除 seasonId={} 结算记录={} 榜与快照条目={}："
                    + "删除不可恢复，这一季之后不再能用于申诉", keep, stale, records, boardRows);
        }
        // 空榜结算也会拍快照，旧版在删账后中断也可能留下榜。只清理配置能证明已超期的无账季。
        // 不能把它们并入上面的排序，否则会提前删掉仍在申诉期内的有账季。
        List<String> prior = resolved.priorSeasonIds();
        for (int i = 0; i < prior.size() - (keep - 1); i++) {
            String stale = prior.get(i);
            if (recorded.contains(stale)) {
                continue;
            }
            int removed = boards.purgeSeason(stale);
            if (removed > 0) {
                LOG.warn("归档清理超期无账季 seasonId={} 保留季数={} 榜与快照条目={}", stale, keep, removed);
            }
        }
        return goldTotal;
    }

    /**
     * 我的荣耀三件套 —— <b>缓存的唯一写者，也是唯一读口</b>。
     *
     * <p>口径只有一句：<b>账本是真相，主存档那份是缓存</b>。所以答案永远取自
     * {@code ledger.gloryOf} 的派生值；只有主存档里那份与它不一致时才顺手写回一次。
     * 这同时就是「重启之后缓存怎么自愈」的答案 —— 不需要迁移脚本：老号从没写过、
     * 或上次结算写回时撞了乐观锁被跳过，都会在<b>第一次被读到</b>的那一刻对上一次账。
     *
     * <p><b>写回失败只记 WARN，不影响返回</b>：缓存落后不是结算失败，
     * 不该让玩家看不到自己荣耀等级的同时还得不到一个诚实的回答。
     */
    public com.ironoath.core.player.PlayerGlory gloryOf(String playerId) {
        com.ironoath.core.player.PlayerGlory derived = ledger.gloryOf(playerId);
        com.ironoath.core.player.PlayerSave save = players.findByPlayerId(playerId).orElse(null);
        if (save == null) {
            return derived;
        }
        if (derived.equals(save.glory())) {
            return derived;
        }
        save.setGlory(derived);
        try {
            players.save(save);
        } catch (RuntimeException e) {
            LOG.warn("荣耀缓存写回失败，本次仍返回账本派生值 playerId={} 原因={}"
                    + "（缓存落后不是结算失败，下一次读会再对一次账）", playerId, e.getMessage());
        }
        return derived;
    }

    private record Payment(boolean newRecord, long gold) {}

    /** 持有同一玩家锁，避免与其他入口并发改写钱包、收据或荣耀缓存。 */
    private Payment pay(String seasonId, SeasonSettlement.Award award, long remaining) {
        String id = award.playerId();
        SeasonLedgerStore.Record record = ledger.find(seasonId, id);
        boolean fresh = false;
        if (record == null) {
            // 已有账可能来自旧版高额规则，必须在占用下一笔新账前检查本次响应容量。
            requireGoldCapacity(award.gold(), remaining);
            String key = award.gold() > 0 ? "season:" + seasonId + ":" + id : null;
            record = new SeasonLedgerStore.Record(id, award.rank(), award.tier(),
                    award.seasonCoin(), award.gold(), key);
            fresh = ledger.recordIfAbsent(seasonId, record);
            if (!fresh) {
                record = ledger.find(seasonId, id);
                if (record == null) {
                    throw new IllegalStateException("赛季账本冲突后记录不可读：" + seasonId + ":" + id);
                }
            }
        }
        if (fresh) {
            gloryOf(id);
        }
        return new Payment(fresh, payGold(seasonId, record, fresh, remaining));
    }

    private static void requireGoldCapacity(long amount, long remaining) {
        if (amount > remaining) {
            throw new BizException(ErrorCode.SYSTEM_ERROR, "本次结算金币总额将溢出，保留未处理账本供重试");
        }
    }

    /** 只在玩家锁内按原账、原键补发；跨进程竞争由钱包的版本条件写和持久收据兜底。 */
    private long payGold(String seasonId, SeasonLedgerStore.Record record, boolean fresh, long remaining) {
        if (record.goldClaimKey() == null) {
            return 0L;
        }
        String id = record.playerId();
        var receipt = fresh ? null : players.findByPlayerId(id).orElseThrow()
                .goldClaims().get(record.goldClaimKey());
        if (receipt != null && !receipt.pendingOverflow()) {
            return 0L;
        }
        // 有收据时只补溢出邮件，原金额不计入本次。新账在写入前已校验。
        if (!fresh) {
            if (receipt == null) {
                requireGoldCapacity(record.gold(), remaining);
            }
            gloryOf(id);
        }
        var result = rewardService.grant(id,
                List.of(new RewardItem(RewardType.RESOURCE, ResourceIds.GOLD, record.gold())),
                RewardContext.toMail("season", seasonId, record.goldClaimKey()));
        // 满仓首次转信仍算发放。只补溢出邮件或另一实例已受理时，不重复统计。
        return receipt == null && !result.reusedGoldReceipt() ? record.gold() : 0L;
    }

    /** 段位要按结算那一刻的战力现算，所以读存档；读不到按 0 战力（青铜）。 */
    private long powerOf(String playerId) {
        return players.findByPlayerId(playerId).map(PlayerSave::power)
                .map(power -> power.matchPower()).orElse(0L);
    }

    private static int pageSize(Integer requested, ConfigRegistry snapshot) {
        int max = Math.toIntExact(snapshot.longParam("SEASON_SETTLE_PAGE_SIZE"));
        if (requested == null || requested <= 0) {
            return max;
        }
        return Math.min(requested, max);
    }

    /** 存储已按分数降序、同分按 id 升序排列。一次批量剔除历史 Bot，保留真人顺序。 */
    private List<SeasonSettlement.Entry> humanBoard(String seasonId, SeasonSettlement.Board board) {
        var entries = boards.board(seasonId, board);
        var humans = bots.humansIn(entries.stream().map(SeasonSettlement.Entry::id).toList());
        if (humans.size() == entries.size()) {
            return entries;
        }
        var ids = Set.copyOf(humans);
        return entries.stream().filter(entry -> ids.contains(entry.id())).toList();
    }
}
