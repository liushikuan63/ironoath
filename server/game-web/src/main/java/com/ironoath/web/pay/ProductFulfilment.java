package com.ironoath.web.pay;

import java.util.ArrayList;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.ironoath.config.cfg.PayProductCfg;
import com.ironoath.core.pay.PayOrder;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.reward.RewardContext;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardService;
import com.ironoath.core.reward.RewardType;
import com.ironoath.web.service.PayAppService;

/**
 * 职责：B19 三类商品的<b>发货</b>（替换 B15 留到现在的那个故意失败的桩）。
 * 依赖：{@link PaidProducts}（两张付费表）、{@link RewardService}（唯一的发奖通路）、
 *       {@link PlayerRepository}（读权益位判重复）。
 *
 * <p><b>三条节奏各走各的</b>（{@code pay_product.grantOccasion}）：
 * <ul>
 *   <li>{@code ON_PURCHASE}（首充）—— 买下即发：金币 + 玩家自己挑的那名 SR + 登记首充；</li>
 *   <li>{@code DAILY}（月卡）—— 买下<strong>只延一期有效期</strong>，日包靠每天领；</li>
 *   <li>{@code TIER}（成长基金）—— 买下只登记"买过"，六档按主城等级分批领。</li>
 * </ul>
 * 后两类在发货这一步故意什么都不发：把"买了月卡"直接当成"30 天日包全预发"，
 * 月卡就失去了"每天回来点一下"的留存语义（§五②a 的理由），而基金的返还节奏也会被一次性冲掉。
 *
 * <p><b>幂等键是 orderId，不是 productId</b>：同一笔订单的重复回调与补单必须只发一份；
 * 而"这个账号第二次买月卡"是合法的续期（§五②c），不能按 productId 挡。
 * 普通订单用永久权益和资产收据判重，{@code fulfilledOrderIds} 只保留近期完成投影。
 *
 * <p>普通订单先保存接受包络，再完整冻结奖励后触资。资产、英雄与权益各自用稳定订单收据恢复，
 * 订单历史按冻结计划和英雄持久决策重建累计交付。旧 paid 且无计划的订单需人工核验历史部分发放。
 */
public final class ProductFulfilment implements PayAppService.ProductFulfiller {

    private static final Logger LOG = LoggerFactory.getLogger(ProductFulfilment.class);

    private final PaidProducts catalog;
    private final RewardService rewardService;
    private final PlayerRepository players;
    private final com.ironoath.core.pay.PayOrderStore orders;
    private final com.ironoath.config.ConfigRegistry configs;
    private final com.ironoath.web.battlepass.BattlePassRules battlePassRules;

    public ProductFulfilment(PaidProducts catalog, RewardService rewardService, PlayerRepository players,
            com.ironoath.core.pay.PayOrderStore orders, com.ironoath.config.ConfigRegistry configs,
            com.ironoath.web.battlepass.BattlePassRules battlePassRules) {
        if (catalog == null || rewardService == null || players == null || orders == null
                || configs == null || battlePassRules == null)
            throw new IllegalArgumentException("普通付费订单发货依赖不得为空");
        this.catalog = catalog;
        this.rewardService = rewardService;
        this.players = players;
        this.orders = orders;
        this.configs = configs;
        this.battlePassRules = battlePassRules;
    }

    /** Read-only preparation runs before paid status and the acceptance envelope are saved together. */
    @Override
    public void prepareAcceptance(PayOrder order, long now) {
        if (order.line().cardTerms() != null || order.deliveryPlan().frozen()) return;
        var plan = order.deliveryPlan();
        var product = catalog.require(order.line().productId());
        if (product.kind() == PayProductCfg.Kind.MONTHLY_MATERIAL_CARD || product.kind() == PayProductCfg.Kind.MONTHLY_GOLD_CARD)
            throw new IllegalStateException("新月卡订单缺少购买时条款快照，请恢复原订单后补发");
        var kind = com.ironoath.core.pay.PaidOrderPlan.Kind.valueOf(product.kind().name());
        plan = plan.withContext(kind, plan.battlePass());
        order.updateDeliveryPlan(plan);
        if (kind == com.ironoath.core.pay.PaidOrderPlan.Kind.BATTLE_PASS && plan.battlePass() == null) {
            String seasonId = battlePassRules.seasonId();
            var season = configs.all(com.ironoath.config.cfg.BattlePassSeasonCfg.class).stream()
                    .filter(row -> seasonId.equals(row.id())).findFirst().orElse(null);
            String frameId = season == null ? null : season.frameId();
            order.updateDeliveryPlan(plan.withContext(kind,
                    new com.ironoath.core.pay.PaidOrderPlan.BattlePassTerms(seasonId, frameId)));
        }
    }

    /** Four-argument wrappers retain their old entry point and recover the persisted acceptance identity. */
    @Override
    public Result deliver(String playerId, String orderId, PayOrder.Line line, long now) {
        if (line.cardTerms() != null) return deliverMonthlyPurchase(playerId, orderId, line, now);
        PayOrder order = orders.get(orderId);
        if (order == null || !playerId.equals(order.playerId()) || !line.equals(order.line()))
            return Result.failure("普通付费订单身份不存在或不一致，需人工核验");
        return deliver(order, now);
    }

    @Override
    public Result deliver(PayOrder order, long now) {
        String playerId = order.playerId();
        String orderId = order.orderId();
        if (!order.rewards().isEmpty()) return new Result(true, PaidProducts.fromProtocolRows(order.rewards()), null);
        if (order.line().cardTerms() != null) return deliverMonthlyPurchase(playerId, orderId, order.line(), now);
        if (order.deliveryPlan() == null) {
            var save = players.findByPlayerId(playerId).orElseThrow();
            if (save.paid().fulfilled(orderId))
                return new Result(true, plannedRewards(catalog.require(order.line().productId()), order.line()), null);
            return Result.failure("旧已付款订单缺少发货接受计划，历史部分发放状态未知，需人工核验后补发");
        }
        if (!order.deliveryPlan().frozen()) {
            var previous = order.deliveryPlan();
            prepareAcceptance(order, now);
            var plan = order.deliveryPlan();
            // A four-argument wrapper cannot prepare the outer callback instance. Keep the
            // original kind and season even if reading the reward rows fails before freezing.
            if (!plan.equals(previous)) orders.save(order);
            List<com.ironoath.core.pay.PaidOrderPlan.Entry> entries = plannedRewards(
                    catalog.require(order.line().productId()), order.line()).stream().map(item -> freeze(item, plan)).toList();
            long expires = Math.addExact(plan.acceptedAt(),
                    Math.multiplyExact(configs.longParam("MAIL_RETENTION_DAYS"), 86_400_000L));
            order.updateDeliveryPlan(plan.freeze(entries, expires));
            // The complete decision must be durable before privileges, heroes, wallet or bag can change.
            orders.save(order);
        }
        var plan = order.deliveryPlan();
        var facts = java.util.Set.of("paid-plan-owned", "paid-overflow-created:" + plan.acceptedAt(),
                "paid-overflow-expires:" + plan.mailExpireAt());
        var result = rewardService.grantPaidOrder(playerId, plan,
                new RewardContext("paid_order", plan.businessKey(), plan.businessKey(), true, facts));
        markFulfilled(playerId, orderId);
        return new Result(true, result.granted(), null);
    }

    private com.ironoath.core.pay.PaidOrderPlan.Entry freeze(RewardItem reward,
            com.ironoath.core.pay.PaidOrderPlan plan) {
        if (reward.type() == RewardType.PRIVILEGE)
            return new com.ironoath.core.pay.PaidOrderPlan.Entry(reward, null, null,
                    new com.ironoath.core.pay.PaidOrderPlan.Privilege(plan.kind(), plan.battlePass()));
        if (reward.type() == RewardType.HERO || reward.type() == RewardType.HERO_FRAGMENT) {
            var hero = configs.get(com.ironoath.config.cfg.HeroCfg.class, reward.id());
            long count = reward.type() == RewardType.HERO_FRAGMENT ? reward.count()
                    : configs.get(com.ironoath.config.cfg.HeroRarityCfg.class, hero.rarity().name()).dupFragment();
            com.ironoath.core.reward.FrozenQuestReward.ItemConversion conversion = null;
            if (count > 0) {
                String id = "item_mat_hero_frag_" + hero.rarity().name().toLowerCase(java.util.Locale.ROOT);
                var item = configs.get(com.ironoath.config.cfg.ItemCfg.class, id);
                if (item.type() == com.ironoath.config.cfg.ItemCfg.Type.EQUIP)
                    throw new IllegalStateException("付费武将重复折算必须是堆叠碎片材料");
                conversion = new com.ironoath.core.reward.FrozenQuestReward.ItemConversion(id, count, item.stackMax());
            }
            return new com.ironoath.core.pay.PaidOrderPlan.Entry(reward, null,
                    new com.ironoath.core.reward.FrozenQuestReward(reward, conversion), null);
        }
        boolean equipment = false;
        long stackMax = 0;
        if (reward.type() == RewardType.ITEM) {
            var item = configs.get(com.ironoath.config.cfg.ItemCfg.class, reward.id());
            equipment = item.type() == com.ironoath.config.cfg.ItemCfg.Type.EQUIP;
            stackMax = item.stackMax();
        }
        return new com.ironoath.core.pay.PaidOrderPlan.Entry(reward,
                new com.ironoath.core.reward.FrozenMailReward(reward, equipment, stackMax), null, null);
    }

    /** 完整计划保存前读取这一单的奖励，旧 fulfilled 兼容回放也沿用原有读表行为。 */
    private List<RewardItem> plannedRewards(PayProductCfg product, PayOrder.Line line) {
        List<RewardItem> out = new ArrayList<>();
        switch (product.grantOccasion()) {
            // 登记位与资产都属于同一份冻结计划，各自用稳定订单回执恢复。
            case ON_PURCHASE -> {
                // 首充/基金这一类要落一个"账号级登记位"，礼包不在此列：它没有任何永久语义，
                // 每天可以重买一次同样的内容。给它登记一条 PRIVILEGE 的后果不是多一个字段，
                // 而是 PaidPrivilegeGrants 的 switch 里没有 GIFT 这一支 ⇒ 默认分支当场抛，
                // 玩家付了钱而发货失败、进补单队列反复重试。所以这里按 kind 分流。
                if (product.kind() != PayProductCfg.Kind.GIFT) {
                    out.add(new RewardItem(RewardType.PRIVILEGE, product.id(), 1L));
                }
                out.addAll(catalog.toDomainRewards(
                        catalog.alwaysRows(product.id()), 1L));
                RewardItem hero = heroChoiceReward(product, line);
                if (hero != null) {
                    out.add(hero);
                }
            }
            // 月卡：发货只买回"有效期"，日包是另一件事（每天领）
            case DAILY -> {
                Long days = product.durationDays();
                if (days == null) {
                    throw new IllegalStateException("商品 " + product.id()
                            + " 的 grantOccasion=DAILY 但 durationDays 为空：日包没有可延的周期");
                }
                out.add(new RewardItem(RewardType.PRIVILEGE, product.id(), days));
            }
            case TIER -> out.add(new RewardItem(RewardType.PRIVILEGE, product.id(), 1L));
            default -> throw new IllegalStateException("未支持的发货节奏 " + product.grantOccasion()
                    + "（pay_product 新增取值时要在 " + getClass().getSimpleName() + " 里登记它怎么发）");
        }
        return List.copyOf(out);
    }

    /** 首充的三选一。武将是玩家下单时自己挑的，这里只照着他挑的发（B19 §五②e）。 */
    private RewardItem heroChoiceReward(PayProductCfg product, PayOrder.Line line) {
        List<String> candidates = catalog.heroChoices(product);
        if (candidates.isEmpty()) {
            return null;
        }
        String picked = line.heroChoice();
        if (picked == null || !candidates.contains(picked)) {
            throw new IllegalStateException("商品 " + product.id() + " 要求从 " + candidates
                    + " 里挑一名武将，订单里记的是 " + picked
                    + "：发货时不替玩家补一个默认值（那是把一次本该由玩家做的决定替他做了）");
        }
        return new RewardItem(RewardType.HERO, picked, 1L);
    }

    /** Bounded history is a projection. Permanent asset and privilege receipts own recovery identity. */
    private void markFulfilled(String playerId, String orderId) {
        PlayerSave save = players.findByPlayerId(playerId)
                .orElseThrow(() -> new IllegalStateException("回读存档失败：playerId=" + playerId));
        save.setPaid(save.paid().withFulfilledOrder(orderId));
        players.save(save);
    }

    /** 周期先持久接受一次，初始金币由稳定订单回执发放；丢ack补单不会再延一期。 */
    private Result deliverMonthlyPurchase(String playerId, String orderId, PayOrder.Line line, long now) {
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        var purchase = save.paid().monthlyPurchases().get(orderId);
        if (purchase == null) {
            long lastEnd = save.paid().monthlyPurchases().values().stream()
                    .filter(p -> p.productId().equals(line.productId())).mapToLong(p -> p.expiresAt()).max().orElse(now);
            long start = Math.max(now, lastEnd);
            long duration = Math.multiplyExact(Math.multiplyExact(line.cardTerms().durationDays(), line.count()), 86_400_000L);
            purchase = new com.ironoath.core.pay.MonthlyCardPurchase(orderId, line.productId(), line.cardTerms(),
                    start, Math.addExact(start, duration), line.count(), 0);
            save.setPaid(save.paid().withMonthlyPurchase(purchase));
            players.save(save);
        } else if (!purchase.productId().equals(line.productId()) || !purchase.terms().equals(line.cardTerms())
                || purchase.quantity() != line.count()) {
            throw new IllegalStateException("月卡稳定订单身份不可对应不同购买条款");
        }
        long initial = Math.multiplyExact(purchase.terms().initialGold(), purchase.quantity());
        List<RewardItem> granted = new ArrayList<>();
        granted.add(new RewardItem(RewardType.PRIVILEGE, purchase.productId(), purchase.totalDays()));
        if (initial > 0) {
            var result = rewardService.grant(playerId, List.of(new RewardItem(RewardType.RESOURCE, "GOLD", initial)),
                    new RewardContext("paid_gold", orderId, "monthly:purchase:" + orderId, true,
                            java.util.Set.of("monthly-product:" + purchase.productId())));
            // 订单历史记录累计已交付（含转邮件），丢ack补单的本次delta=0仍不能漏掉原300。
            granted.add(new RewardItem(RewardType.RESOURCE, "GOLD", initial));
        }
        markFulfilled(playerId, orderId);
        return new Result(true, List.copyOf(granted), null);
    }

}
