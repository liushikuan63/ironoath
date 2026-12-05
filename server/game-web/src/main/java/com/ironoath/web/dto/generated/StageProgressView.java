// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

/**
 * 一关的历史最好成绩。三个条件分别记录是否曾经达成，跨次挑战按 OR 累计，不要求在同一次挑战中全部满足。
 */
public record StageProgressView(
        String stageId,
        int stars,   // 历史最好星级。**只升不降**：重试打得更差不该扣星，否则玩家会因为怕掉星而不敢重试，而重试正是养成的动力
        boolean cleared,   // 历史上是否曾经通关。未挑战或只有败绩时为 false，与 attempted 分开表达
        boolean noLoss,   // 历史上是否曾经无损通关，语义与 StageStars.noLoss 一致。跨次挑战累计，后续失败不清除
        boolean withinRounds,   // 历史上是否曾经在回合上限内通关。跨次挑战累计，可能与无损条件在不同挑战中达成
        int bestRounds,   // 历史最少回合数，0 表示尚未通关
        long clearedAt,   // 首次通关的服务端时刻；未通关为 0
        long sweepCount)   // 累计扫荡次数。埋点用：扫荡占比过高说明关卡内容被消耗完了
{
}
