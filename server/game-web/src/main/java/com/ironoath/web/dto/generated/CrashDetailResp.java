// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

/**
 * GET /ops/crash/detail 按 traceId 读取已落库的崩溃详情（只读，需运维令牌）。
 *
 * 首请求省略 X-Crash-Stack-Offset。若响应头含 X-Crash-Stack-Next，将其值作为下一次请求的 X-Crash-Stack-Offset，沿用同一 traceId。偏移从 0 开始，以 UTF-16 代码单元计。
 */
public record CrashDetailResp(
        String traceId,   // 全链路 id，可与服务端日志按同一条链路对齐。
        String clientVersion,   // 崩溃时的客户端版本。历史记录版本缺失或全空白时返回空字符串。
        String message,   // 错误摘要。
        String sceneName,   // 崩溃时所在场景；null 表示崩在场景切换之间。
        long clientTs,   // 客户端毫秒时间戳。
        long serverTs,   // 服务端收到时刻。
        String stack)   // 本段堆栈。仅在有续读头时移除段尾的 ...(服务端截断，原长 N 字符)，N 等于索引的 stackChars。无续读头时保留原文，包括落库时写入的截断提示。各段依次拼接后应与 stackChars 等长。
{
}
