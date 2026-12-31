package com.ironoath.web.mail;

import java.util.List;
import java.util.Optional;

/**
 * 职责：邮件存储端口（B12 §2）—— 一封属于某玩家的、带附件与过期时刻的运行期记录。
 * 依赖：无（纯接口 + 本文件内的 record）。
 *
 * <p><b>为什么端口放在 game-web 而不是 game-core</b>：与 {@code BattleReportStore} 同一条理由 ——
 * game-core 里没有任何逻辑要读邮件（发奖溢出是<b>写</b>，读取的玩家侧全在 web），
 * 而端口的形状（按玩家查、按 id 原子改状态、按时刻清）只有 web 的存储实现需要满足。
 * 放到 core 就得把 {@code RewardLine} 再拆一遍裸 long，那是为迁就分层而扔掉类型信息。
 *
 * <p><b>为什么「领过没有」是端口上的一个原子动作而不是 service 里的两步</b>：
 * 领取必须恰好一次。{@code 读列表 → 判断没领过 → 发奖 → 写回已领} 这条路径在任何两个并发请求之间
 * 都会插进来（同一玩家换两个 requestId 点两下、或运维工单重投），结果是同一封邮件发两遍奖励 ——
 * 而重复发奖是经济口子，不是显示问题。所以这里只给 {@link #claim}：
 * <b>只有从「未领」翻到「已领」的那一次返回 true</b>，其余一律 false。
 * 发奖失败时用 {@link #releaseClaim} 把这一格翻回去，邮件于是仍然留在列表里等下一次领
 * （B12 验收 5 要求「失败邮件保留并提示」）。
 *
 * <p>内存版供 dev/test，Mongo 版供生产；两者语义必须逐条一致，
 * 由 {@code MailStoreEquivalenceTest} 按同一次调用比对返回值与异常文本来钉。
 */
public interface MailStore {

    /** 一封邮件。<b>没领的东西就写在这里</b>，所以 {@code rewards} 是这一记录的一部分而不是另一张表。 */
    record MailRecord(String mailId, String playerId, String kind, String title, String text,
                      List<RewardLine> rewards, String sourceRef, long createdAt, long expireAt,
                      Long readAt, Long claimedAt, MailClaimPlan acceptedPlan) {
        public MailRecord(String mailId, String playerId, String kind, String title, String text,
                          List<RewardLine> rewards, String sourceRef, long createdAt, long expireAt,
                          Long readAt, Long claimedAt) {
            this(mailId,playerId,kind,title,text,rewards,sourceRef,createdAt,expireAt,readAt,claimedAt,null);
        }

        public MailRecord {
            require(mailId, "mailId");
            require(playerId, "playerId");
            require(kind, "kind");
            require(title, "title");
            require(text, "text");
            require(sourceRef, "sourceRef");
            if (expireAt <= createdAt) {
                throw new IllegalArgumentException("mail.expireAt 必须晚于 createdAt：过期早于生成等于这封邮件从不存在");
            }
            rewards = rewards == null ? List.of() : List.copyOf(rewards);
        }

        /** 有没有附件可领。纯通知类邮件（运营公告）没有。 */
        public boolean hasAttachment() {
            return !rewards.isEmpty();
        }

        /** 还能不能领：有附件且没领过。 */
        public boolean claimable(long now) {
            return hasAttachment() && claimedAt == null && now < expireAt;
        }

        // StoreMailbox 的稳定投递用完整 UUID，普通随机邮件只取 16 位。
        public static final java.util.regex.Pattern GOLD_OVERFLOW_ID =
                java.util.regex.Pattern.compile("^mail_[0-9a-f]{32}$");
        public static final java.util.regex.Pattern GOLD_OVERFLOW_SOURCE =
                java.util.regex.Pattern.compile("^(?:season|free_gold|paid_gold):");

        /** 首封邮件也是投递回执。到期后只供恢复识别，不能再次领取。 */
        public boolean durableGrantReceipt() {
            if ("BATTLE_PASS".equals(kind)) return sourceRef.startsWith("battlePassRecovery:");
            return "OVERFLOW".equals(kind) && GOLD_OVERFLOW_ID.matcher(mailId).matches()
                    && GOLD_OVERFLOW_SOURCE.matcher(sourceRef).find();
        }

        private static void require(String value, String field) {
            if (value == null || value.isBlank()) {
                throw new IllegalArgumentException("mail." + field + " 不得为空：一封没有" + field + "的邮件发不出去也查不回来");
            }
        }
    }

    /** 一条附件。与协议里的 {@code MailReward} 同形，字段名保持一致以免两侧各有一套叫法。 */
    record RewardLine(String type, String id, long count, String name) {

        public RewardLine {
            if (type == null || type.isBlank() || id == null || id.isBlank()) {
                throw new IllegalArgumentException("附件的 type/id 不得为空：领不到又说不清少了什么");
            }
            if (count <= 0) {
                throw new IllegalArgumentException("附件 count 必须为正，实际=" + count
                        + "：0 条附件的正确表达是不放进列表，而不是放一条 0 —— 后者玩家会看到一个「×0」");
            }
            name = name == null ? "" : name;
        }
    }

    /** 写入一封邮件。同一 mailId 重复写入视为幂等（不覆盖），与战报端口同一约定。 */
    void save(MailRecord mail);

    /** 某玩家未过期的邮件，按 {@code createdAt} 倒序。<b>过期的一律不出现</b>（清理顺带发生在读路径）。 */
    List<MailRecord> listOf(String playerId, long nowMillis);

    Optional<MailRecord> findById(String playerId, String mailId);

    /**
     * 原子地把一封邮件从「未领」翻成「已领」。
     *
     * @return true 表示这一次赢得领取权；false 表示它已被领过、已过期或压根不存在
     */
    boolean claim(String playerId, String mailId, long nowMillis);

    /** Atomically accepts claimedAt and frozen plan. Legacy stores must not emulate this with two writes. */
    default boolean acceptClaim(String playerId, String mailId, long eligibleAt, MailClaimPlan plan) {
        throw new UnsupportedOperationException("邮件存储未实现原子领取计划");
    }
    /** Includes expired accepted promises; old stores cannot accept such plans and safely return empty. */
    default List<MailRecord> pendingOf(String playerId) { return List.of(); }
    default boolean completeAccepted(String playerId, String mailId, String businessKey) {
        throw new UnsupportedOperationException("邮件存储未实现计划结案");
    }
    static boolean planMatches(MailRecord mail, MailClaimPlan plan, long eligibleAt) {
        return plan != null && plan.mailId().equals(mail.mailId()) && plan.acceptedAt() == eligibleAt
                && plan.attachments().equals(mail.rewards());
    }

    /** 把刚拿到的领取权退回未领（发奖失败时用），返回是否退回成功。 */
    boolean releaseClaim(String playerId, String mailId);

    /** 标成已读。返回是否命中（不存在或已过期时 false）。已读过的再标一次仍是 true（幂等）。 */
    boolean markRead(String playerId, String mailId, long nowMillis);

    /** 清理过期邮件，返回清理条数。惰性调用，不跑定时器（B00 陷阱 2、B12 禁止项）。 */
    int purgeExpired(long nowMillis);

    /**
     * 运维侧读回：<b>某个时间窗内</b>（按 {@code createdAt}）发出的、且<b>还没过期</b>的邮件，最新的在前。
     *
     * <p>{@code playerId} 为 null 或空串表示不按人筛（全服）。最多给 {@code limit} 条，
     * 总数由 {@link #countRecent} 单独问 —— 两个数分开给是为了不让「只列了 20 条」
     * 被读成「一共只有 20 次」。
     *
     * <p><b>过期的一律不出现，与 {@link #listOf} 同一条</b>：一封已过期的邮件按定义就是
     * 「下一次有人读列表时会被清掉」的那一封，把它计入窗口统计会让总数随清理时机漂移，
     * 也会让运维以为一条已经不存在的记录还躺在玩家邮箱里。代价如实写在这里：
     * <b>超出保留期的补发历史今天不存在</b> —— 本端点扫的就是这份存储。
     *
     * <p>排序两侧必须逐键一致：{@code createdAt} 倒序，同刻按 {@code mailId} 升序
     * （与 {@link #listOf} 同一条约定，理由也同一条）。
     */
    List<MailRecord> recent(String playerId, long sinceCreatedAtMillis, long nowMillis, int limit);

    /** 与 {@link #recent} 同一套过滤条件（含未过期这条）下的总封数，不受 limit 影响。 */
    int countRecent(String playerId, long sinceCreatedAtMillis, long nowMillis);

    /** 当前存量条数（健康度与测试用）。 */
    int count();

    /** 测试辅助：清空。 */
    void clear();
}
