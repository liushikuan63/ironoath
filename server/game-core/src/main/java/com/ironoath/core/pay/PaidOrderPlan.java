package com.ironoath.core.pay;

import java.util.List;
import java.util.Objects;

import com.ironoath.core.reward.FrozenMailReward;
import com.ironoath.core.reward.FrozenQuestReward;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardType;

/** Receipt of payment acceptance, followed by the immutable reward decision before any asset write. */
public record PaidOrderPlan(String orderId, String productId, long acceptedAt, long mailExpireAt,
                            Kind kind, BattlePassTerms battlePass, List<Entry> entries) {
    public enum Kind { FIRST_CHARGE, MONTHLY_CARD, GROWTH_FUND, GIFT, BATTLE_PASS }

    /** A null frame is the accepted absence of a frame in this original season. */
    public record BattlePassTerms(String seasonId, String frameId) {
        public BattlePassTerms {
            if (seasonId == null || seasonId.isBlank() || frameId != null && frameId.isBlank())
                throw new IllegalArgumentException("付费战令原季条款无效");
        }
    }

    public record Privilege(Kind kind, BattlePassTerms battlePass) {
        public Privilege {
            if (kind == null || kind == Kind.GIFT || (kind == Kind.BATTLE_PASS) != (battlePass != null))
                throw new IllegalArgumentException("付费权益冻结分类无效");
        }
    }

    /** Exactly one landing description belongs to each original reward line. */
    public record Entry(RewardItem reward, FrozenMailReward asset, FrozenQuestReward hero, Privilege privilege) {
        public Entry {
            if (reward == null || (asset == null ? 0 : 1) + (hero == null ? 0 : 1) + (privilege == null ? 0 : 1) != 1
                    || asset != null && !reward.equals(asset.reward())
                    || hero != null && (!reward.equals(hero.reward())
                        || reward.type() != RewardType.HERO && reward.type() != RewardType.HERO_FRAGMENT)
                    || privilege != null && reward.type() != RewardType.PRIVILEGE)
                throw new IllegalArgumentException("付费订单冻结奖励无效");
        }
    }

    public PaidOrderPlan {
        if (orderId == null || orderId.isBlank() || productId == null || productId.isBlank() || acceptedAt <= 0)
            throw new IllegalArgumentException("付费订单接受身份无效");
        entries = entries == null ? List.of() : List.copyOf(entries);
        if (entries.isEmpty() ? mailExpireAt != 0 : mailExpireAt <= acceptedAt || kind == null)
            throw new IllegalArgumentException("付费订单冻结窗口无效");
        if (battlePass != null && kind != Kind.BATTLE_PASS
                || !entries.isEmpty() && kind == Kind.BATTLE_PASS && battlePass == null)
            throw new IllegalArgumentException("只有战令商品可以接受原季条款");
        if (!entries.isEmpty()) {
            for (Entry entry : entries) {
                if (entry.privilege() != null && (entry.privilege().kind() != kind
                        || !Objects.equals(entry.privilege().battlePass(), battlePass)))
                    throw new IllegalArgumentException("付费权益必须符合原商品与原季条款");
            }
        }
    }

    /** An envelope records payment acceptance and makes no claim that reward config has been frozen. */
    public static PaidOrderPlan accepted(String orderId, String productId, long acceptedAt) {
        return new PaidOrderPlan(orderId, productId, acceptedAt, 0, null, null, List.of());
    }

    public boolean frozen() { return !entries.isEmpty(); }
    public String businessKey() { return "paid_order:" + orderId; }

    public PaidOrderPlan withContext(Kind acceptedKind, BattlePassTerms acceptedBattlePass) {
        var next = new PaidOrderPlan(orderId, productId, acceptedAt, mailExpireAt,
                acceptedKind, acceptedBattlePass, entries);
        requireEvolution(next);
        return next;
    }

    public PaidOrderPlan freeze(List<Entry> rewards, long expiresAt) {
        var next = new PaidOrderPlan(orderId, productId, acceptedAt, expiresAt, kind, battlePass, rewards);
        if (!next.frozen()) throw new IllegalArgumentException("付费订单不能冻结空奖励");
        requireEvolution(next);
        return next;
    }

    public void requireEvolution(PaidOrderPlan next) {
        if (!canEvolveTo(next))
            throw new IllegalStateException("已接受的付费订单身份、原季与完整计划不可改写");
    }

    /** Keep the more complete compatible decision when a wrapper and its caller hold separate snapshots. */
    public PaidOrderPlan reconcile(PaidOrderPlan persisted) {
        if (canEvolveTo(persisted)) return persisted;
        if (persisted != null && persisted.canEvolveTo(this)) return this;
        throw new IllegalStateException("付费订单查回计划与原接受身份或条款冲突");
    }

    private boolean canEvolveTo(PaidOrderPlan next) {
        return next != null && orderId.equals(next.orderId) && productId.equals(next.productId)
                && acceptedAt == next.acceptedAt && (!frozen() || equals(next))
                && (kind == null || kind == next.kind) && (battlePass == null || battlePass.equals(next.battlePass));
    }
}
