// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

import java.util.List;

/**
 * POST /stage/sweep 响应体。
 */
public record SweepResp(
        List<SweepResult> results,   // 每次扫荡的结果，按执行顺序。**逐次下发而不是只给合计**：每次都是独立的一场战斗（各自的 seed 与浮动），只给合计会让玩家无法核对，也无法复现某一次
        List<StageReward> totalRewards,   // 按奖励类型聚合后的合计，供「一键领取」的飘字使用
        long staminaCost,
        long staminaCharged,
        int executed,   // 实际执行次数，含未通关的场次。提前停止时逐场结算已执行的战斗，奖励以 totalRewards 为准。
        String stopReason,   // 提前停止原因。INSUFFICIENT_STAMINA 表示体力不足，NO_ELIGIBLE_TROOPS 表示无符合关卡要求的可出战兵力。足次为 null，旧响应可缺省。
        StageProgressView progress,
        long serverNow)
{
}
