// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

import java.util.List;

/**
 * GET /equip/instances 无参响应及客户端合并后的完整清单。包含穿戴和在包中的全部实例。
 */
public record EquipInstanceListView(
        List<EquipInstanceView> instances,
        long serverNow)   // 服务端时钟（epoch 毫秒）。本机制没有任何到期时间，带上它只为与其他列表响应同形，省掉客户端一处特例。
{
}
