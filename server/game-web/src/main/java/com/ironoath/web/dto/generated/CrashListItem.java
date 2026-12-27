// 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
// 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
package com.ironoath.web.dto.generated;

/**
 * GET /ops/crash/recent 的一条崩溃索引，含已落库堆栈长度。按 traceId 从 /ops/crash/detail 读取堆栈。
 */
public record CrashListItem(
        String traceId,   // 取明细的键：GET /ops/crash/detail?traceId=... 拿完整堆栈。
        String clientVersion,   // 崩溃时的客户端版本。历史记录版本缺失或全空白时返回空字符串。
        String message,   // 错误摘要。整页响应超出 PERF_PAYLOAD_MAX_BYTES 时保留所有索引行，按需缩短摘要并加 …，详情中可读原文。
        String sceneName,   // 崩溃时所在场景；null 表示崩在场景切换之间（不是「没取到」，那本身是定位信息）。
        long clientTs,   // 客户端毫秒时间戳。与 serverTs 之差就是该玩家的时钟偏移。
        long serverTs,   // 服务端收到时刻。排序与窗口都按它算（铁律 5）。
        int stackChars)   // 已落库堆栈的 UTF-16 代码单元数，包含落库截断标记。拼接所有详情分段后核对此长度。
{
}
