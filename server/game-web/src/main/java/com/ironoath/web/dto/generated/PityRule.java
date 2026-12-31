// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

/**
 * 保底规则。全部来自 gacha 表，客户端不得自行推算。
 */
public record PityRule(
        long ssrPity,   // 累计多少抽未出 SSR 则必出
        long srPity,
        long ssrUpGuarantee)   // 命中UP武将所属档位的强保阈值，支持SR或SSR。n>0时连续n-1次命中该档但非UP，则下一次命中该档必为UP；1表示每次该档均为UP，0表示关闭。字段名保留兼容。逐武将rateFixed包含此强保的综合影响
{
}
