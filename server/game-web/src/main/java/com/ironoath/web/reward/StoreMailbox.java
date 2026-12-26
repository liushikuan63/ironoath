package com.ironoath.web.reward;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.reward.RewardContext;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardPorts;
import com.ironoath.web.mail.MailStore;
import com.ironoath.web.mail.MailStore.MailRecord;
import com.ironoath.web.mail.MailStore.RewardLine;

/**
 * 职责：把 B04 的「发奖溢出转邮件」落到<b>真邮件</b>上（B12 §2 的两个生产者之一）。
 * 依赖：{@link MailStore}、{@link RewardNames}（附件显示名与任务/背包同源）、TimeService、配置表。
 *
 * <p><b>它换掉的是 {@code TransientRewardPorts.TransientMailbox}</b>：那份实现返回
 * {@code mail_overflow_1} 这种<b>进程内序号</b>，玩家拿到的 mailId 谁都查不回来 ——
 * 而它记下的是「玩家该得但当下没拿到」的东西。收口清单 #143 那一句「有名字没读者」
 * 在这里是要紧的反面：<b>有号而查不到</b>比没号更糟，因为它看起来像有凭据。
 *
 * <p><b>正文必须写明溢出数量与原因</b>（B04 验收 2 原文），所以这一段是服务端生成的，
 * 不是给客户端一个 key 让它自己拼（铁律 2）。三件信息缺一不可：
 * 少了「哪些东西」玩家不知道少了什么；少了「多少」他以为全给了；
 * 少了「为什么」（背包满还是仓库满）他不知道下一步该清哪个。
 * 第三件在本仓库里由 {@code ctx.source()}/{@code sourceRef} 给出<b>是谁发的</b>，
 * 而「装不下的那一个容器」在发放器返回的溢出明细里 —— 这里如实写「放不进背包或超过上限」，
 * 不去猜具体是哪一个：猜错的表现是玩家清了仓库而东西还是领不到。
 */
public final class StoreMailbox implements RewardPorts.Mailbox {

    private static final Logger LOG = LoggerFactory.getLogger(StoreMailbox.class);
    private static final int RETENTION_FALLBACK_DAYS = 30;

    private final MailStore store;
    private final RewardNames names;
    private final TimeService timeService;
    private final ConfigRegistry configs;

    public StoreMailbox(MailStore store, RewardNames names, TimeService timeService,
                        ConfigRegistry configs) {
        this.store = store;
        this.names = names;
        this.timeService = timeService;
        this.configs = configs;
    }

    @Override
    public String sendOverflow(String playerId, List<RewardItem> overflow, RewardContext ctx) {
        long now = timeService.serverNow();
        int days = retentionDays();
        if (ctx.durableQuest() || (ctx.durableBattlePass() || ctx.durablePaid()) || (ctx.durableMailResources() || ctx.durableMailAttachments())) {
            String prefix = ctx.durableQuest() ? "quest-mail-" : ctx.durablePaid()?"paid-overflow-":ctx.durableBattlePass()?"battlepass-overflow-":"mail-overflow-";
            now = questMailTime(ctx, prefix + "created:");
            long expires = questMailTime(ctx, prefix + "expires:");
            long span = Math.subtractExact(expires, now);
            if (span <= 0 || span % 86_400_000L != 0) throw new IllegalArgumentException("任务邮件期限快照无效");
            days = Math.toIntExact(span / 86_400_000L);
        }
        String mailId = (ctx.durableGold() || ctx.durableItems() || ctx.durableQuest() || (ctx.durableBattlePass() || ctx.durablePaid()) || (ctx.durableMailResources() || ctx.durableMailAttachments()))
                ? "mail_" + UUID.nameUUIDFromBytes((playerId + "\u0000" + ctx.source() + "\u0000" + ctx.traceId())
                        .getBytes(java.nio.charset.StandardCharsets.UTF_8)).toString().replace("-", "")
                : "mail_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        // Delivery evidence survives config reload and must retain its first expiry/read/claim state.
        if ((ctx.durableGold() || ctx.durableItems() || ctx.durableQuest() || (ctx.durableBattlePass() || ctx.durablePaid()) || (ctx.durableMailResources() || ctx.durableMailAttachments())) && store.findById(playerId, mailId).isPresent()) return mailId;
        List<RewardLine> lines = new ArrayList<>(overflow.size());
        for (RewardItem item : overflow) {
            String name;
            try { name = names.nameOf(item); }
            catch (com.ironoath.config.ConfigException e) {
                if (!ctx.durableQuest() && !(ctx.durableBattlePass() || ctx.durablePaid()) && !(ctx.durableMailResources() || ctx.durableMailAttachments()) && (!ctx.durableItems() || item.type() != com.ironoath.core.reward.RewardType.ITEM)) throw e;
                // This item was already accepted with its receipt; removing a row cannot erase delivery.
                name = (ctx.durableMailResources() || ctx.durableMailAttachments()) ? "资源奖励" : item.type() == com.ironoath.core.reward.RewardType.HERO ? "未知武将" : "未知道具";
            }
            lines.add(new RewardLine(item.type().name(), item.id(), item.count(), name));
        }
        store.save(new MailRecord(mailId, playerId, "OVERFLOW", "奖励放不下，先存进邮箱",
                bodyOf(lines, ctx, days), lines, (ctx.durableMailResources() || ctx.durableMailAttachments()) ? ctx.sourceRef() : ctx.source() + ':' + ctx.sourceRef(), now,
                now + days * 86_400_000L, null, null));
        // INFO 而不是旧的 ERROR：溢出转邮件是设计好的路径，不是故障。
        // 真正的故障是「这批东西无处安放」，那会在领取时以 failed 的形式回到玩家面前
        LOG.info("溢出奖励已转邮件 playerId={} mailId={} 来源={}({}) 条数={} 保留={}天",
                playerId, mailId, ctx.source(), ctx.sourceRef(), lines.size(), days);
        return mailId;
    }

    /**
     * 主动把一批奖励发进邮箱（不是溢出、也不是补偿）。
     *
     * <p><b>与 {@link #sendOverflow} 分开的理由是正文</b>：溢出那封要告诉玩家「背包满了，清一清」——
     * 那是他可以去处理的事；而赛季结束未领的奖励与背包状态毫无关系，正文写"放不下"就是一句假话，
     * 玩家会去背包里翻一个根本不存在的容量问题。两件事在数据上同形、在对玩家的解释上完全不同，
     * 所以宁可多一个方法，也不让同一封邮件说两种话。
     *
     * @return 邮件 id
     */
    public String sendGrant(String playerId, String kind, String title, List<RewardItem> items,
                            String reason, RewardContext ctx) {
        long now=timeService.serverNow();
        return sendGrantTo(playerId,kind,title,items,reason,ctx,"mail_"+UUID.randomUUID().toString().replace("-", "").substring(0,16),now,now+retentionDays()*86_400_000L);
    }

    /** Stable identity is accepted by MailStore without overwriting read or claimed state. */
    public MailRecord sendGrantOnce(String playerId,String kind,String title,List<RewardItem> items,String reason,RewardContext ctx) {
        String id="mail_"+UUID.nameUUIDFromBytes((playerId+"\u0000"+ctx.source()+"\u0000"+ctx.traceId())
                .getBytes(java.nio.charset.StandardCharsets.UTF_8)).toString().replace("-", "");
        var existing=store.findById(playerId,id);
        if(existing.isPresent())return existing.get();
        long now=timeService.serverNow();
        sendGrantTo(playerId,kind,title,items,reason,ctx,id,now,Math.addExact(now,Math.multiplyExact(retentionDays(),86_400_000L)));
        return store.findById(playerId,id).orElseThrow(()->new IllegalStateException("稳定补发邮件未读回，保留活动计划重试"));
    }

    public java.util.Optional<MailRecord> findGrantOnce(String playerId,RewardContext ctx) {
        String id="mail_"+UUID.nameUUIDFromBytes((playerId+"\u0000"+ctx.source()+"\u0000"+ctx.traceId()).getBytes(java.nio.charset.StandardCharsets.UTF_8)).toString().replace("-","");
        return store.findById(playerId,id);
    }
    /** Original payload and retention duration come from an accepted plan; stored first-mail proof fixes the actual window. */
    public MailRecord sendFrozenGrantOnce(String playerId,String title,List<RewardLine> lines,String reason,RewardContext ctx,long createdAt,long expireAt) {
        if(!"battlePassRecovery".equals(ctx.source())||createdAt<=0||expireAt<=createdAt||lines==null||lines.isEmpty())throw new IllegalArgumentException("原季邮件计划无效");
        var existing=findGrantOnce(playerId,ctx);if(existing.isPresent())return existing.get();
        // No stored mail means no retention has elapsed: freeze duration, start at the actual first write.
        long duration=Math.subtractExact(expireAt,createdAt);
        createdAt=timeService.serverNow();expireAt=Math.addExact(createdAt,duration);
        String id="mail_"+UUID.nameUUIDFromBytes((playerId+"\u0000"+ctx.source()+"\u0000"+ctx.traceId()).getBytes(java.nio.charset.StandardCharsets.UTF_8)).toString().replace("-","");
        var text=new StringBuilder(reason);for(var line:lines)text.append("\n· ").append(line.name()).append(" ×").append(line.count());
        text.append("\n请在 ").append((expireAt-createdAt)/86400000L).append(" 天内领取。");
        store.save(new MailRecord(id,playerId,"BATTLE_PASS",title,text.toString(),List.copyOf(lines),ctx.source()+":"+ctx.sourceRef(),createdAt,expireAt,null,null));
        return findGrantOnce(playerId,ctx).orElseThrow(()->new IllegalStateException("战令稳定邮件未落地，保留原计划"));
    }

    private String sendGrantTo(String playerId,String kind,String title,List<RewardItem> items,String reason,RewardContext ctx,String mailId,long now,long expireAt) {
        int days = (int)((expireAt-now)/86_400_000L);
        List<RewardLine> lines = new ArrayList<>(items.size());
        for (RewardItem item : items) {
            String name;
            try { name = names.nameOf(item); }
            catch (com.ironoath.config.ConfigException missing) {
                // Old accepted tiers keep their item identity/count even if the new season removes its display row.
                if (!"BATTLE_PASS".equals(kind) || !"battlePassRecovery".equals(ctx.source())
                        || !ctx.traceId().startsWith("activity-battle-pass:")
                        || item.type() != com.ironoath.core.reward.RewardType.ITEM) throw missing;
                name = "未知道具";
            }
            lines.add(new RewardLine(item.type().name(), item.id(), item.count(), name));
        }
        // 正文必须逐条写出「什么、多少」：只写"有 N 档没领"的邮件等于让玩家拿着信去问客服 ——
        // 而这封信正是为了"不静默作废"才发的，说不清内容就失败了
        StringBuilder text = new StringBuilder(reason);
        for (RewardLine line : lines) {
            text.append("\n· ").append(line.name()).append(" ×").append(line.count());
        }
        text.append("\n请在 ").append(days).append(" 天内领取。");
        store.save(new MailRecord(mailId, playerId, kind, title, text.toString(), lines,
                ctx.source() + ':' + ctx.sourceRef(), now, expireAt, null, null));
        LOG.info("奖励已发进邮箱 playerId={} mailId={} 类型={} 来源={}({}) 条数={} 保留={}天",
                playerId, mailId, kind, ctx.source(), ctx.sourceRef(), lines.size(), days);
        return mailId;
    }

    /** 正文：逐条写「什么、多少」，再写一句为什么与多久之内要领。 */
    private static String bodyOf(List<RewardLine> lines, RewardContext ctx, int days) {
        StringBuilder text = new StringBuilder("这次发放有一部分放不下（背包或仓库已满、或资源超过上限），"
                + "已先存进这封邮件，请在 ").append(days).append(" 天内领取：\n");
        for (RewardLine line : lines) {
            text.append("· ").append(line.name()).append(" ×").append(line.count()).append('\n');
        }
        boolean mailAttachment = ctx.traceId().startsWith("mail_gold:") || ctx.traceId().startsWith("mail_item:")
                || ctx.traceId().startsWith("mail_items:");
        boolean battle="battle".equals(ctx.source());
        boolean ordinaryMail="mail".equals(ctx.source());
        text.append("来源：").append(ctx.durablePaid()?"付费权益奖励":ctx.durableBattlePass()?"战令奖励":(ctx.durableMailResources() || ctx.durableMailAttachments()) ? "邮件附件奖励" : ctx.durableQuest() || "quest_item".equals(ctx.source()) ? "任务奖励" : battle ? "战斗掠夺奖励" : ordinaryMail || mailAttachment && (ctx.durableGold() || ctx.durableItems() || ctx.durableQuest() || (ctx.durableBattlePass() || ctx.durablePaid()) || (ctx.durableMailResources() || ctx.durableMailAttachments())) ? "邮件附件奖励"
                : ctx.durableItems() ? ("free_item".equals(ctx.source())?"活动材料奖励":"月卡材料奖励") : ctx.durableGold()
                ? goldSource(ctx.source()) : ctx.source());
        if (!battle && !ordinaryMail && !ctx.durableGold() && !ctx.durableItems() && !ctx.durableQuest() && !(ctx.durableBattlePass() || ctx.durablePaid()) && !(ctx.durableMailResources() || ctx.durableMailAttachments()) && !ctx.sourceRef().isBlank()) {
            text.append('（').append(ctx.sourceRef()).append('）');
        }
        return text.toString().stripTrailing();
    }

    private static String goldSource(String source) {
        return switch (source) {
            case "season" -> "赛季奖励";
            case "paid_gold" -> "月卡金币奖励";
            default -> "签到与成长奖励";
        };
    }

    private static long questMailTime(RewardContext ctx, String prefix) {
        var values = ctx.claimFacts().stream().filter(f -> f.startsWith(prefix)).toList();
        if (values.size() != 1) throw new IllegalArgumentException("任务邮件缺少唯一期限快照");
        long value = Long.parseLong(values.get(0).substring(prefix.length()));
        if (value <= 0) throw new IllegalArgumentException("任务邮件期限必须为正");
        return value;
    }

    private int retentionDays() {
        try {
            return (int) configs.longParam("MAIL_RETENTION_DAYS");
        } catch (RuntimeException e) {
            // 参数读不出来就用 B12 §2 的原文天数，但要把这件事喊出来：
            // 静默用一个默认值会让「改表没生效」变成永久且无人知晓的口径分叉
            LOG.error("读不到 global.MAIL_RETENTION_DAYS，本封邮件按 {} 天保留 —— "
                    + "配置表是保留天数的唯一来源，这条 ERROR 必须在上线前消失", RETENTION_FALLBACK_DAYS, e);
            return RETENTION_FALLBACK_DAYS;
        }
    }
}
