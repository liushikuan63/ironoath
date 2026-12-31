// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

import java.util.List;

/**
 * GET /battle/reports?paged=true 按生成时间降序、同刻按战报编号升序取一页。首次省略游标。hasMore 为真时用本页末行的 createdAt 和 reportId 作为 afterCreatedAt 和 afterReportId 接着取，两项必须同时提供。
 */
public record BattleReportPageResp(
        List<BattleReportBrief> reports,
        long serverNow,
        boolean hasMore)
{
}
