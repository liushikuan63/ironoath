package com.ironoath.web.mail;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.lock.PlayerLock;
import com.ironoath.core.reward.RewardContext;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardService;
import com.ironoath.core.reward.RewardType;
import com.ironoath.web.dto.generated.MailClaimAllReq;
import com.ironoath.web.dto.generated.MailClaimAllResp;
import com.ironoath.web.dto.generated.MailClaimFailure;
import com.ironoath.web.dto.generated.MailKind;
import com.ironoath.web.dto.generated.MailListResp;
import com.ironoath.web.dto.generated.MailReadReq;
import com.ironoath.web.dto.generated.MailReadResp;
import com.ironoath.web.dto.generated.MailReward;
import com.ironoath.web.dto.generated.MailView;
import com.ironoath.web.dto.generated.OpsMailSendReq;
import com.ironoath.web.dto.generated.OpsMailSendResp;
import com.ironoath.web.mail.MailStore.MailRecord;
import com.ironoath.web.mail.MailStore.RewardLine;
import com.ironoath.web.reward.RewardNames;

/**
 * 职责：邮件面板（B12 §2）—— 列表、一键领取、标已读、以及运营/客服补发的写入口。
 * 依赖：{@link MailStore}（两份实现语义一致）、发放器（奖励不得绕过它）、幂等、玩家锁、
 *       {@link RewardNames}（附件显示名与任务/背包同源）。
 *
 * <p><b>一键领取不带 mailId 列表</b>（B12 禁止项「不要让一键领邮件发 N 次请求」的实现侧含义）：
 * 「哪几封可领」是服务端状态，客户端只该说「全领」。带列表的版本会把判断搬到客户端，
 * 于是客户端缓存的列表与服务端的真实状态之间的窗口期就是重复领取的入口。
 *
 * <p>非金币普通资源、包含装备的邮件及相关混合附件先在邮件记录中原子接受整封冻结计划，再按稳定邮件ID写资源、金币、材料与装备收据。
 * 来源为 paid_claim:paid: 或 paid_order:paid_order: 的 OVERFLOW 邮件即使仅含金币或普通堆叠道具，也接受整封计划。
 * 已有旧附件领取收据的邮件保留原业务键，其余仅含金币或普通堆叠道具的邮件继续使用各自稳定领取收据。
 * 玩家锁内的列表和领取入口都会惰性续做未结计划；组件收据使进程中断后重放不会重复入账或重铸装备，
 * 背包容量或资源上限产生的溢出也沿稳定邮件身份恢复。既有 paid_item/paid_items/free_item 等溢出附件
 * 继续使用原业务键。计划范围之外的附件仍走先占领取状态再发奖、失败后由
 * {@link MailStore#releaseClaim} 退回的旧路径，该路径没有跨进程中断恢复能力。
 *
 * <p><b>溢出会再生成一封邮件</b>：附件发放时若背包/仓库满了，走的是 B04 的溢出转邮件
 * （{@code RewardContext.toMail}）。它<b>不会在本次请求里循环</b> ——
 * 本方法遍历的是进入时的那份快照，新邮件不在其中。跨请求的表现是「旧的一封变成新的一封」，
 * 而那是设计：玩家的奖励不会因为仓库满而消失，只会一直在邮箱里。
 */
@Service
public class MailAppService {

    private static final Logger LOG = LoggerFactory.getLogger(MailAppService.class);
    private static final long LOCK_TIMEOUT_MS = 5_000L;
    /** 一封邮件能带的附件条数上限。补发不是无限的，而一条无上限的附件列表会变成最大的那个响应。 */
    private static final int MAX_ATTACHMENTS = 32;
    private static final int MAX_TEXT_CHARS = 2_000;

    private final MailStore store;
    private final TimeService timeService;
    private final ConfigRegistry configs;
    private final RewardService rewardService;
    private final IdempotencyStore idempotency;
    private final PlayerLock playerLock;
    private final RewardNames names;
    private final MailResourceRecovery resourceClaims;

    public MailAppService(MailStore store, TimeService timeService, ConfigRegistry configs,
                          RewardService rewardService, IdempotencyStore idempotency,
                          PlayerLock playerLock, RewardNames names) {
        this.store = store;
        this.timeService = timeService;
        this.configs = configs;
        this.rewardService = rewardService;
        this.idempotency = idempotency;
        this.playerLock = playerLock;
        this.names = names;
        this.resourceClaims = new MailResourceRecovery(store, configs, rewardService);
    }

    // ---------- 读 ----------

    /**
     * 邮件列表。<b>读的时候顺手清过期</b>（B12 禁止项：不跑定时器），
     * 与战报 {@code purgeExpired}、埋点保留期同一形状。
     */
    public MailListResp list(String playerId) {
        return playerLock.runLocked(playerId, LOCK_TIMEOUT_MS, () -> {
            resourceClaims.recover(playerId);
            return listAfterRecovery(playerId);
        });
    }
    private MailListResp listAfterRecovery(String playerId) {
        long now = timeService.serverNow();
        int purged = store.purgeExpired(now);
        if (purged > 0) {
            LOG.info("邮件按保留期清理 {} 封 playerId={} 保留天数={}（来源 global.MAIL_RETENTION_DAYS）",
                    purged, playerId, retentionDays());
        }
        List<MailRecord> records = store.listOf(playerId, now);
        List<MailView> views = new ArrayList<>(records.size());
        int unread = 0;
        int settled = 0;
        for (MailRecord record : records) {
            boolean claimed = record.claimedAt() != null || !record.hasAttachment();
            if (record.readAt() == null) {
                unread++;
            }
            if (claimed) {
                settled++;
            }
            views.add(new MailView(record.mailId(), MailKind.valueOf(record.kind()), record.title(),
                    record.text(), rewardViews(record.rewards()), claimed, record.readAt() != null,
                    record.createdAt(), record.expireAt(), record.sourceRef()));
        }
        return new MailListResp(List.copyOf(views), unread, settled);
    }

    /** 红点判据：有没有<b>没读过</b>的邮件（含没附件的公告 —— 未读就是未读，别把两件事合并）。 */
    public boolean hasUnread(String playerId) {
        long now = timeService.serverNow();
        for (MailRecord record : store.listOf(playerId, now)) {
            if (record.readAt() == null) {
                return true;
            }
        }
        return false;
    }

    // ---------- 写 ----------

    /** 一键领取全部可领附件。只发一次请求（验收 5），失败的邮件保留并带原因。 */
    public MailClaimAllResp claimAll(String playerId, MailClaimAllReq req) {
        return playerLock.runLocked(playerId, LOCK_TIMEOUT_MS, () -> {
            var resumed = resourceClaims.recover(playerId);
            long now = timeService.serverNow();
            IdempotencyStore.Claim requestClaim = acquire(req == null ? null : req.requestId(), now);
            try {
                List<MailRecord> snapshot = store.listOf(playerId, timeService.serverNow());
                int claimed = resumed.size();
                Map<String, Long> grantedByLine = new LinkedHashMap<>();
                Map<String, String> nameOfLine = new LinkedHashMap<>();
                for (var delivered : resumed) addResourceGrant(delivered.plan(), delivered.result(), grantedByLine, nameOfLine);
                List<MailClaimFailure> failed = new ArrayList<>();
                for (MailRecord mail : snapshot) {
                    long eligibleAt = timeService.serverNow();
                    if (!mail.claimable(eligibleAt)) {
                        continue;
                    }
                    // 新金币溢出已带持久业务收据：先原子发金币再标邮件，崩溃后仍可重试。
                    boolean durableGold = "OVERFLOW".equals(mail.kind()) && mail.rewards().size() == 1
                            && "RESOURCE".equals(mail.rewards().get(0).type()) && "GOLD".equals(mail.rewards().get(0).id())
                            && (mail.sourceRef().startsWith("free_gold:") || mail.sourceRef().startsWith("paid_gold:"));
                    String itemSource=mail.sourceRef().startsWith("paid_items:")?"paid_items":mail.sourceRef().startsWith("free_item:")?"free_item":"paid_item";
                    boolean durableItems = "OVERFLOW".equals(mail.kind()) && (mail.sourceRef().startsWith("paid_item:")||mail.sourceRef().startsWith("paid_items:")||mail.sourceRef().startsWith("free_item:"))
                            && !mail.rewards().isEmpty() && mail.rewards().stream().allMatch(line -> "ITEM".equals(line.type()));
                    boolean ordinaryCandidate = !mail.rewards().isEmpty() && mail.rewards().stream().allMatch(line ->
                            "ITEM".equals(line.type()) || ("RESOURCE".equals(line.type()) && "GOLD".equals(line.id())));
                    boolean resourcePlan = resourceClaims.supports(mail);
                    boolean durable = durableGold || durableItems || ordinaryCandidate || resourcePlan;
                    try {
                        if (resourcePlan) {
                            var plan = resourceClaims.freeze(mail, eligibleAt);
                            if (!store.acceptClaim(playerId, mail.mailId(), eligibleAt, plan)) continue;
                            var result = resourceClaims.deliverAndFinish(playerId, plan);
                            addResourceGrant(plan, result, grantedByLine, nameOfLine);
                            claimed++;
                            continue;
                        }
                        if (ordinaryCandidate && !durableGold && !durableItems)
                            durable = rewardService.hasMailAttachmentClaim(playerId, mail.mailId()) || validateDurableAttachments(mail);
                        if (!durable && !store.claim(playerId, mail.mailId(), eligibleAt)) {
                            LOG.info("邮件已被另一次领取占走 playerId={} mailId={}", playerId, mail.mailId());
                            continue;
                        }
                        List<List<RewardLine>> batches = durableItems ? List.of(mail.rewards())
                                : durable ? List.of(mail.rewards().stream().filter(line -> "RESOURCE".equals(line.type())).toList(),
                                        mail.rewards().stream().filter(line -> "ITEM".equals(line.type())).toList())
                                : mail.rewards().stream().map(line -> List.of(line)).toList();
                        for (List<RewardLine> batch : batches) {
                            if (batch.isEmpty()) continue;
                            List<RewardItem> items = batch.stream().map(line -> new RewardItem(RewardType.valueOf(line.type()),line.id(),line.count())).toList();
                            var result = rewardService.grant(playerId, items,
                                    durableItems ? RewardContext.toMail(itemSource, "overflow:" + mail.mailId(),
                                            ("paid_items".equals(itemSource)?"mail_items:":"mail_item:") + mail.mailId())
                                    : durableGold ? RewardContext.toMail(
                                            mail.sourceRef().startsWith("paid_gold:") ? "paid_gold" : "free_gold",
                                            "overflow:" + mail.mailId(), "mail_gold:" + mail.mailId())
                                            : durable ? durableMailContext(mail, "ITEM".equals(batch.get(0).type()))
                                            : RewardContext.toMail("mail", mail.mailId(), mail.mailId() + ":" + req.requestId()));
                            if (result.hasCompensation()) {
                                throw new IllegalStateException("发放进入补偿队列 compensationId="
                                        + result.compensationId());
                            }
                            for (RewardItem got : result.granted()) {
                                String key = got.type().name() + ':' + got.id();
                                grantedByLine.merge(key, got.count(), Long::sum);
                                // 只在第一次见到这条时记名字：LinkedHashMap 的插入序就是明细的展示序
                                nameOfLine.putIfAbsent(key, names.nameOf(got));
                            }
                        }
                        if (durable && !store.claim(playerId, mail.mailId(), eligibleAt))
                            throw new IllegalStateException("邮件状态已变化，附件领取收据已保留");
                        claimed++;
                    } catch (RuntimeException e) {
                        if (!durable) store.releaseClaim(playerId, mail.mailId());
                        String reason = reasonOf(e);
                        failed.add(new MailClaimFailure(mail.mailId(), reason));
                        LOG.warn("邮件附件领取未完成，保留状态与收据 playerId={} mailId={} 附件={} 原因={}",
                                playerId, mail.mailId(), mail.rewards(), reason, e);
                    }
                }
                List<MailReward> rewards = new ArrayList<>(nameOfLine.size());
                for (Map.Entry<String, String> entry : nameOfLine.entrySet()) {
                    int split = entry.getKey().indexOf(':');
                    rewards.add(new MailReward(entry.getKey().substring(0, split),
                            entry.getKey().substring(split + 1),
                            grantedByLine.getOrDefault(entry.getKey(), 0L), entry.getValue()));
                }
                LOG.info("一键领取邮件 playerId={} 领到 {} 封、失败 {} 封", playerId, claimed, failed.size());
                return new MailClaimAllResp(claimed, List.copyOf(rewards), List.copyOf(failed));
            } catch (RuntimeException e) {
                idempotency.releaseClaim(requestClaim);
                throw e;
            }
        });
    }
    private static void addResourceGrant(MailClaimPlan plan, com.ironoath.core.reward.GrantResult result,
            Map<String,Long> counts, Map<String,String> names) {
        for (var got : result.granted()) {
            String key = got.type().name() + ':' + got.id();
            counts.merge(key, got.count(), Math::addExact);
            String name = plan.attachments().stream().filter(line -> line.type().equals(got.type().name()) && line.id().equals(got.id()))
                    .map(MailStore.RewardLine::name).filter(n -> !n.isBlank()).findFirst().orElse("资源奖励");
            names.putIfAbsent(key, name);
        }
    }

    /** 标一封为已读，顺带回新的未读封数（省一次重拉）。 */
    public MailReadResp markRead(String playerId, MailReadReq req) {
        long now = timeService.serverNow();
        IdempotencyStore.Claim requestClaim = acquire(req == null ? null : req.requestId(), now);
        try {
            String mailId = req.mailId();
            if (mailId == null || mailId.isBlank()) {
                throw new BizException(ErrorCode.PARAM_INVALID, "mailId 不得为空");
            }
            if (!store.markRead(playerId, mailId, now)) {
                throw new BizException(ErrorCode.MAIL_NOT_FOUND, "mailId=" + mailId);
            }
            int unread = 0;
            for (MailRecord record : store.listOf(playerId, now)) {
                if (record.readAt() == null) {
                    unread++;
                }
            }
            return new MailReadResp(mailId, unread);
        } catch (RuntimeException e) {
            idempotency.releaseClaim(requestClaim);
            throw e;
        }
    }

    /**
     * 运营/客服补发一封邮件。**唯一一条能凭空给玩家发奖励的通路**，所以它同时受三道闸门：
     * 运维令牌（控制器侧）、幂等键（这里）、审计日志（WARN 级，带操作者）。
     */
    public OpsMailSendResp sendByOps(OpsMailSendReq req) {
        long now = timeService.serverNow();
        IdempotencyStore.Claim requestClaim = acquire(req == null ? null : req.requestId(), now);
        try {
            if (req.playerId() == null || req.playerId().isBlank()) {
                throw new BizException(ErrorCode.PARAM_INVALID, "playerId 不得为空");
            }
            if (req.rewards() != null && req.rewards().size() > MAX_ATTACHMENTS) {
                throw new BizException(ErrorCode.PARAM_INVALID, "一封邮件最多带 " + MAX_ATTACHMENTS + " 条附件");
            }
            List<RewardLine> lines = new ArrayList<>();
            for (MailReward reward : req.rewards() == null ? List.<MailReward>of() : req.rewards()) {
                // 类型与 id 现在就校验：错了不该等到玩家点领取那一刻才发现（那时已经发不出去）
                RewardType type = typeOf(reward.type());
                if (reward.id() == null || reward.id().isBlank()) {
                    throw new BizException(ErrorCode.PARAM_INVALID, "附件 id 不得为空，type=" + type);
                }
                if (reward.count() <= 0) {
                    throw new BizException(ErrorCode.PARAM_INVALID, "附件数量必须为正，实际=" + reward.count());
                }
                lines.add(new RewardLine(type.name(), reward.id(), reward.count(), names.nameOf(
                        new RewardItem(type, reward.id(), reward.count()))));
            }
            MailRecord mail = new MailRecord(newId(), req.playerId(), MailKind.SYSTEM.name(),
                    requireText(req.title(), "title", 120), requireText(req.text(), "text", MAX_TEXT_CHARS),
                    lines, "ops:" + requireText(req.actor(), "actor", 64), now,
                    now + retentionDays() * 86_400_000L, null, null);
            store.save(mail);
            LOG.warn("运营补发邮件 playerId={} mailId={} 附件={} 操作者={}（幂等键 {}）",
                    req.playerId(), mail.mailId(), lines.size(), req.actor(), req.requestId());
            return new OpsMailSendResp(mail.mailId(), mail.expireAt(), lines.size());
        } catch (RuntimeException e) {
            idempotency.releaseClaim(requestClaim);
            throw e;
        }
    }

    // ---------- 内部 ----------

    /** Validate the entire pack before accepting either aggregate; equipment retains its instance path. */
    private boolean validateDurableAttachments(MailRecord mail) {
        boolean equipment = false;
        Map<String, Long> totals = new LinkedHashMap<>();
        for (RewardLine line : mail.rewards()) {
            if (line.count() <= 0) throw new IllegalArgumentException("邮件附件数量必须为正");
            totals.merge(line.type() + ":" + line.id(), line.count(), Math::addExact);
            if ("ITEM".equals(line.type()) && configs.get(ItemCfg.class, line.id()).type() == ItemCfg.Type.EQUIP)
                equipment = true;
        }
        return !equipment;
    }

    private static RewardContext durableMailContext(MailRecord mail, boolean items) {
        return new RewardContext(items ? "free_item" : "free_gold", "mail:" + mail.mailId(),
                (items ? "mail_item:" : "mail_gold:") + mail.mailId(), true,
                java.util.Set.of("mail_source:" + mail.sourceRef()));
    }

    /**
     * 运维读回补发记录（B12 §2 的「补发必须可核对」）。
     *
     * <p><b>窗口夹在 [60 秒, 保留期]</b>，与崩溃率看板同一条理由：比保留期更早的邮件本就被清了，
     * 给一个更大的窗口只会得到一张「那段时间没人补发」的假表 —— 而那正是这张表最容易骗人的读法。
     * 夹过就回夹后的值并打 WARN，不静默按调用方给的数算。
     *
     * <p>{@code playerId} 传空或不传就是全服。回显过滤条件、{@code total} 与 {@code listed} 分开，
     * 与 {@code /ops/track/recent} 同一条形状。
     */
    public com.ironoath.web.dto.generated.OpsMailRecentResp recentForOps(String playerId,
                                                                        Long windowSeconds, int limit) {
        long now = timeService.serverNow();
        long retentionSeconds = retentionDays() * 86_400L;
        long window = retentionSeconds;
        if (windowSeconds != null) {
            if (windowSeconds < WINDOW_MIN_SECONDS || windowSeconds > retentionSeconds) {
                LOG.warn("补发读回的窗口被夹：请求 {} 秒 → 实际 {} 秒（下限 {}、上限=保留期 {} 秒；"
                                + "比上限更早的邮件已被惰性清理，给更大窗口只会算出一张「没人补发」的假表）",
                        windowSeconds, clamp(windowSeconds, retentionSeconds), WINDOW_MIN_SECONDS, retentionSeconds);
            }
            window = clamp(windowSeconds, retentionSeconds);
        }
        String who = playerId == null ? "" : playerId.trim();
        int capped = Math.max(1, Math.min(limit, OPS_MAIL_LIST_MAX));
        long since = now - window * 1000L;
        List<MailRecord> records = store.recent(who, since, now, capped);
        List<com.ironoath.web.dto.generated.OpsMailRow> rows = new ArrayList<>(records.size());
        for (MailRecord record : records) {
            rows.add(new com.ironoath.web.dto.generated.OpsMailRow(record.mailId(), record.playerId(),
                    com.ironoath.web.dto.generated.MailKind.valueOf(record.kind()), record.title(),
                    actorOf(record.sourceRef()), record.sourceRef(), rewardViews(record.rewards()),
                    record.claimedAt() != null || !record.hasAttachment(), record.readAt() != null,
                    record.createdAt(), record.expireAt()));
        }
        return new com.ironoath.web.dto.generated.OpsMailRecentResp(who, window,
                store.countRecent(who, since, now), rows.size(), List.copyOf(rows));
    }

    /** 一条只读端点最多带几条（与埋点读回同一条纪律：读侧不能成为最大的那个响应）。 */
    private static final int OPS_MAIL_LIST_MAX = 50;
    private static final long WINDOW_MIN_SECONDS = 60L;

    private static long clamp(long requested, long retentionSeconds) {
        return Math.max(WINDOW_MIN_SECONDS, Math.min(requested, retentionSeconds));
    }

    /** 补发那类的 sourceRef 形如 {@code ops:工单-6}；其余（溢出）没有人工操作者，如实回空串。 */
    private static String actorOf(String sourceRef) {
        return sourceRef != null && sourceRef.startsWith("ops:") ? sourceRef.substring(4) : "";
    }

    private static String newId() {
        return "mail_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
    }

    private int retentionDays() {
        return (int) configs.longParam("MAIL_RETENTION_DAYS");
    }

    private static RewardType typeOf(String value) {
        try {
            return RewardType.valueOf(value == null ? "" : value);
        } catch (IllegalArgumentException e) {
            throw new BizException(ErrorCode.PARAM_INVALID, "附件类型 " + value + " 不是已知的奖励类型（可选："
                    + java.util.Arrays.toString(RewardType.values()) + "）");
        }
    }

    private static String requireText(String value, String field, int maxChars) {
        if (value == null || value.isBlank()) {
            throw new BizException(ErrorCode.PARAM_INVALID, field + " 不得为空");
        }
        if (value.length() > maxChars) {
            throw new BizException(ErrorCode.PARAM_INVALID,
                    field + " 最长 " + maxChars + " 字符，实际=" + value.length());
        }
        return value;
    }

    private static String reasonOf(RuntimeException e) {
        String message = e.getMessage();
        return e.getClass().getSimpleName() + (message == null || message.isBlank() ? "" : "：" + message);
    }

    private IdempotencyStore.Claim acquire(String requestId, long now) {
        if (requestId == null || requestId.isBlank()) {
            throw new BizException(ErrorCode.REQUEST_ID_MISSING, "写邮件必须带 requestId");
        }
        long ttlMs = configs.longParam("REQUEST_ID_TTL_SECONDS") * 1000L;
        return idempotency.tryClaim(requestId, now, ttlMs)
                .orElseThrow(() -> new BizException(ErrorCode.REQUEST_DUPLICATED, "requestId=" + requestId));
    }

    private static List<MailReward> rewardViews(List<RewardLine> lines) {
        List<MailReward> out = new ArrayList<>(lines.size());
        for (RewardLine line : lines) {
            out.add(new MailReward(line.type(), line.id(), line.count(), line.name()));
        }
        return List.copyOf(out);
    }
}
