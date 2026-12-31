// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

/**
 * 邮件来源类别。SYSTEM 为运营或客服补发，OVERFLOW 为发奖溢出，BATTLE_PASS 为赛季结算或迟到积分恢复时补发的战令奖励。
 */
public enum MailKind {
    SYSTEM,
    OVERFLOW,
    BATTLE_PASS
}
