package com.ironoath.web.pay;

import java.util.List;
import java.util.Set;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.core.pay.PaidClaimPlan;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.reward.*;

/** Called under the player lock, before current date/config eligibility checks. */
final class PaidClaimRecovery {
    private final PlayerRepository players;
    private final RewardService rewards;
    private final ConfigRegistry configs;

    PaidClaimRecovery(PlayerRepository players, RewardService rewards, ConfigRegistry configs) {
        this.players = players;
        this.rewards = rewards;
        this.configs = configs;
    }

    PaidClaimPlan freeze(String key, PaidClaimPlan.Kind kind, String productId, String tierId,
            long days, Long throughAt, List<RewardItem> items, long now) {
        long expires = Math.addExact(now, Math.multiplyExact(configs.longParam("MAIL_RETENTION_DAYS"), 86_400_000L));
        return new PaidClaimPlan(key, kind, productId, tierId, days, throughAt, items.stream().map(item -> {
            if (item.type() != RewardType.ITEM) return new FrozenMailReward(item, false, 0);
            var cfg = configs.get(ItemCfg.class, item.id());
            return new FrozenMailReward(item, cfg.type() == ItemCfg.Type.EQUIP, cfg.stackMax());
        }).toList(), now, expires);
    }

    void recover(String playerId) {
        var save = players.findByPlayerId(playerId).orElseThrow();
        for (var plan : save.paid().pendingClaims()) deliverAndFinish(playerId, plan);
    }

    GrantResult deliverAndFinish(String playerId, PaidClaimPlan plan) {
        var facts = Set.of("paid-plan-owned", "paid-overflow-created:" + plan.acceptedAt(),
                "paid-overflow-expires:" + plan.mailExpireAt());
        var result = rewards.grantPaid(playerId, plan.rewards(),
                new RewardContext("paid_claim", "paid:" + plan.productId(), plan.businessKey(), true, facts));
        // Asset receipts and overflow-mail proof must all be durable before dropping the promise.
        var save = players.findByPlayerId(playerId).orElseThrow();
        save.setPaid(save.paid().withoutPendingClaim(plan.businessKey()));
        players.save(save);
        return result;
    }
}
