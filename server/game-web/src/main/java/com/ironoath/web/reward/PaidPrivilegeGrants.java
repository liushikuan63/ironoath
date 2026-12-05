package com.ironoath.web.reward;

import java.util.concurrent.TimeUnit;

import com.ironoath.config.ConfigException;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.PayProductCfg;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;

/**
 * 职责：把 {@code RewardType.PRIVILEGE} 这一类「不是东西、是状态位」的奖励落到玩家存档的付费权益上（B19）。
 * 依赖：{@link PlayerRepository}（读写 PlayerSave）、{@link ConfigRegistry}（读 pay_product 判类别）。
 *
 * <p><b>为什么特权要走发放器而不是让支付域自己写存档</b>：礼包、活动、邮件附件将来都会给特权
 * （B19 §一.3 的礼包就带免广告券）。每条通路各写一份「怎么延期、怎么登记」，
 * 就会有一处忘记叠期、另一处把已领的基金再登记一次 —— 而特权是付过钱的东西，分叉的代价是客诉。
 * 现在全库只有这一处会改 {@code PlayerPaid} 里的权益位（另一处是支付域自己的领取账本）。
 *
 * <p><b>返回 {@code count} 而不是「实际到账量」</b>：时间不会满仓，也没有「装不下所以转邮件」这回事。
 * 若照 {@code Wallet} 的语义返回小于 count 的值，发放器会把差额当成溢出（{@code RewardGrantor} 的
 * {@code rest > 0 → overflow}）并给玩家寄一封「特权 ×30」的邮件 —— 那是把 30 天当道具发第二遍。
 *
 * <p><b>调用方必须在玩家锁内</b>：这里做的是「读档 → 改 → 写档」，与 {@link PlayerWallet} 同一条纪律。
 *
 * <p><b>不认识的商品 id 一律抛</b>：静默返回 0 会让玩家看到「已获得月卡」而存档里什么都没有，
 * 那正是 B06 反复防的「假发放」。
 */
public final class PaidPrivilegeGrants {

    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(PaidPrivilegeGrants.class);

    private static final long MILLIS_PER_DAY = TimeUnit.DAYS.toMillis(1);

    private final PlayerRepository players;
    private final ConfigRegistry configs;
    /**
     * 战令解锁位与当季限定外观（B24 S-d-c）。
     *
     * <p><b>这里注入的是存储与规则，不是服务</b>：BattlePassService 依赖 RewardService，
     * 而本类是 RewardService 发放 PRIVILEGE 时的落库口 —— 注入服务会绕成一个环。
     * 于是「战令解锁位只有一个写者」这条落在本类上：谁都不该在别处写这一位。
     */
    private final com.ironoath.web.battlepass.BattlePassStore battlePassStore;
    private final com.ironoath.web.battlepass.BattlePassRules battlePassRules;

    public PaidPrivilegeGrants(PlayerRepository players, ConfigRegistry configs,
                               com.ironoath.web.battlepass.BattlePassStore battlePassStore,
                               com.ironoath.web.battlepass.BattlePassRules battlePassRules) {
        this.battlePassStore = battlePassStore;
        this.battlePassRules = battlePassRules;
        if (players == null || configs == null) {
            throw new IllegalArgumentException("PlayerRepository / ConfigRegistry 不得为 null");
        }
        this.players = players;
        this.configs = configs;
    }

    /**
     * 发一份特权。
     *
     * @param privilegeId {@code pay_product} 的行 id（月卡 / 基金 / 首充）—— 特权"是什么"由商品表定义
     * @param count 时长类特权（月卡）= 天数；登记类特权（基金、首充）= 必须为 1
     * @return 恒等于传入的 count（见类注释：时间没有溢出这一说）
     */
    public long grant(String playerId, String privilegeId, long count, long now) {
        if (playerId == null || playerId.isBlank()) {
            throw new IllegalArgumentException("playerId 不得为空");
        }
        if (count <= 0L) {
            throw new IllegalArgumentException("特权发放量必须为正：id=" + privilegeId + ", count=" + count);
        }
        PayProductCfg product = productOf(privilegeId);
        PlayerSave save = players.findByPlayerId(playerId)
                .orElseThrow(() -> new IllegalStateException("玩家存档不存在，特权无处安放: " + playerId));
        var paid = save.paid();
        switch (product.kind()) {
            case MONTHLY_CARD -> {
                save.setPaid(paid.withCardExtended(now, count * MILLIS_PER_DAY));
            }
            // 基金与首充是"一次性登记"，天数对它们没有意义：
            // 传 30 进来只可能是拼奖励的人把月卡的语义套用过来了，那种错必须当场炸
            case GROWTH_FUND -> {
                requireSingle(product, count);
                save.setPaid(paid.withFundPurchased(now));
            }
            case FIRST_CHARGE -> {
                requireSingle(product, count);
                save.setPaid(paid.withFirstCharged(now));
            }
            // 战令：解锁位落在战令进度里（按赛季分账），而当季限定外观随购买立即到账 ——
            // 「买了就有」是外观该有的语义，攒到某一档才给会让买断的人觉得自己被吊着
            case BATTLE_PASS -> {
                requireSingle(product, count);
                String seasonId = battlePassRules.seasonId();
                battlePassStore.update(seasonId, playerId,
                        cur -> cur.paidUnlocked() ? cur : cur.withPaidUnlocked());
                String frameId = battlePassRules.seasonFrameId();
                if (frameId == null) {
                    LOG.warn("本赛季（{}）在 battle_pass_season 表里没有配限定外观："
                            + "战令买了但这一季没有外观可送（playerId={}）", seasonId, playerId);
                } else if (!save.ownedAvatarFrames().contains(frameId)) {
                    save.ownAvatarFrame(frameId);
                    LOG.info("战令限定外观已到账 playerId={} 赛季={} 外观={}", playerId, seasonId, frameId);
                }
            }
            default -> throw new IllegalArgumentException("未支持的付费商品类别 " + product.kind()
                    + "（pay_product 新增 kind 时要在 " + getClass().getSimpleName() + " 里登记它怎么落库）");
        }
        players.save(save);
        return count;
    }

    /** The caller holds the player lock. The accepted action remains replayable after any save acknowledgement loss. */
    public long grantPaidOrderOnce(String playerId, com.ironoath.core.pay.PaidOrderPlan.Entry entry,
            com.ironoath.core.reward.RewardContext ctx, long acceptedAt) {
        if (playerId == null || playerId.isBlank() || entry == null || entry.privilege() == null
                || ctx == null || !ctx.durablePaidOrder() || !ctx.sourceRef().startsWith("paid_order:")
                || !ctx.traceId().startsWith(ctx.sourceRef() + ":part:"))
            throw new IllegalArgumentException("普通付费订单权益来源无效");
        var wanted = new com.ironoath.core.player.PlayerPaid.OrderPrivilegeReceipt(ctx.traceId(),
                entry.reward(), entry.privilege(), acceptedAt);
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        var paid = save.paid();
        var previous = paid.orderPrivileges().get(wanted.businessKey());
        if (previous != null && !previous.equals(wanted))
            throw new IllegalStateException("普通付费订单权益不能改变原冻结条款");
        var kind = entry.privilege().kind();
        var originalSeason = entry.privilege().battlePass();
        long count = entry.reward().count();
        if (previous == null) {
            switch (kind) {
                case MONTHLY_CARD -> {
                    long duration = Math.multiplyExact(count, MILLIS_PER_DAY);
                    long base = Math.max(acceptedAt, paid.cardExpireAt() == null ? acceptedAt : paid.cardExpireAt());
                    Math.addExact(base, duration);
                    paid = paid.withCardExtended(acceptedAt, duration);
                }
                case FIRST_CHARGE -> {
                    requireSingleOrder(entry.reward());
                    if (paid.firstCharged()) throw new IllegalStateException("本账号首充已由另一订单登记，需人工核验此笔收款");
                    paid = paid.withFirstCharged(acceptedAt);
                }
                case GROWTH_FUND -> {
                    requireSingleOrder(entry.reward());
                    if (paid.fundPurchased()) throw new IllegalStateException("本账号基金已由另一订单登记，需人工核验此笔收款");
                    paid = paid.withFundPurchased(acceptedAt);
                }
                case BATTLE_PASS -> {
                    requireSingleOrder(entry.reward());
                    boolean acceptedByAnother = paid.orderPrivileges().values().stream()
                            .anyMatch(receipt -> receipt.privilege().kind() == kind
                                && originalSeason.seasonId().equals(receipt.privilege().battlePass().seasonId()));
                    if (acceptedByAnother || battlePassStore.load(originalSeason.seasonId(), playerId).paidUnlocked())
                        throw new IllegalStateException("本季战令已由另一订单登记，需人工核验此笔收款");
                    if (originalSeason.frameId() != null) save.ownAvatarFrame(originalSeason.frameId());
                }
                default -> throw new IllegalArgumentException("礼包没有账号权益位");
            }
            // For battle pass this is a durable promise to finish the original-season unlock.
            save.setPaid(paid.withOrderPrivilege(wanted));
            players.save(save);
        }
        if (kind == com.ironoath.core.pay.PaidOrderPlan.Kind.BATTLE_PASS)
            battlePassStore.update(originalSeason.seasonId(), playerId,
                    current -> current.paidUnlocked() ? current : current.withPaidUnlocked());
        return count;
    }

    private static void requireSingleOrder(com.ironoath.core.reward.RewardItem reward) {
        if (reward.count() != 1) throw new IllegalArgumentException("登记类付费权益一次只能登记一份");
    }

    /** 特权 id 必须是 pay_product 的行 id：换一个字符串就是往第二个家写。 */
    private PayProductCfg productOf(String privilegeId) {
        if (privilegeId == null || privilegeId.isBlank()) {
            throw new IllegalArgumentException("PRIVILEGE 的 id 必须是 pay_product 的行 id，实际为空");
        }
        try {
            return configs.get(PayProductCfg.class, privilegeId);
        } catch (ConfigException e) {
            throw new IllegalArgumentException("PRIVILEGE 的 id 必须是 pay_product 的行 id，实际="
                    + privilegeId + "（表里没有这一行，特权无处落地）");
        }
    }

    private static void requireSingle(PayProductCfg product, long count) {
        if (count != 1L) {
            throw new IllegalArgumentException("登记类特权一次只能登记一份：" + product.id()
                    + " 收到 count=" + count + "。天数是月卡的语义，别套到" + product.kind() + "上");
        }
    }
}
