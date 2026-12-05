package com.ironoath.core.pay;

import java.util.List;
import com.ironoath.core.reward.FrozenMailReward;

/** Accepted paid claim. Cursor/claimed mark and this promise share the PlayerSave CAS. */
public record PaidClaimPlan(String businessKey, Kind kind, String productId, String tierId,
        long days, Long throughAt, List<FrozenMailReward> rewards, long acceptedAt, long mailExpireAt) {
    public enum Kind { LEGACY_MONTHLY, FUND }

    public PaidClaimPlan {
        if (businessKey == null || businessKey.isBlank() || kind == null
                || productId == null || productId.isBlank() || days <= 0
                || acceptedAt <= 0 || mailExpireAt <= acceptedAt || rewards == null || rewards.isEmpty())
            throw new IllegalArgumentException("付费领取计划缺少稳定身份、奖励或原始期限");
        if (kind == Kind.LEGACY_MONTHLY && (throughAt == null || throughAt <= 0 || tierId != null)
                || kind == Kind.FUND && (tierId == null || tierId.isBlank() || throughAt != null || days != 1))
            throw new IllegalArgumentException("付费领取计划与权益类型不符");
        rewards = List.copyOf(rewards);
    }
}
