// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

import java.util.List;

/**
 * GET /equip/instances?paged=true 按字节分段。首页不传游标，续页须带首段 snapshot 与已收条数 offset。状态变化时整份重新读取。
 */
public record EquipInstancePageView(
        List<EquipInstanceView> instances,
        long serverNow,   // 服务端时钟（epoch 毫秒）。本机制没有任何到期时间，带上它只为与其他列表响应同形，省掉客户端一处特例。
        int totalCount,   // 含穿戴的完整件数。
        int offset,   // 本段在完整清单中的起始位置。
        String snapshot)   // 玩家及有序实例的快照，包含强化条件与穿戴归属。续页原样回传这 64 位小写十六进制串，每次请求仍需玩家身份。
{
}
