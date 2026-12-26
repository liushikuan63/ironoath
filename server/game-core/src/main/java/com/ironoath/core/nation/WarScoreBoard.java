package com.ironoath.core.nation;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;

/**
 * 职责：国战积分板、疲劳值与全服目标（B13 §一 §7，验收 6/7/10）。
 * 依赖：无（纯 Java，零框架）。
 *
 * <p><b>积分制存在的唯一理由是防「最后一秒偷家」</b>（验收 6 后半句）。
 * 若胜负只看「结束时谁占着王城」，那么整场战争的最优策略就是藏兵到最后一分钟再冲一次 ——
 * 打了 179 分钟的国家会因为最后 1 分钟没守住而全盘皆输。
 * 那种规则下没人愿意先投入，国战会退化成一场谁更能憋的比试。
 * 所以积分拆成三项：<b>占领时长</b>（每分钟计分，偷家只能拿到不到 1 分钟）、
 * <b>击杀</b>（打得凶也有回报）、<b>占领建筑</b>（让「先拿关卡再打王城」这条常规路线有分数）。
 *
 * <p><b>禁止项：不要让国战积分在数据库层聚合</b>。所以本类是纯内存对象，
 * 由 game-web 在国战开始时载入、结束时落盘一次。
 * 200 QPS 的行军事件若在数据库层做 SUM，MongoDB 会先于游戏逻辑崩掉。
 *
 * <p><b>疲劳值逼迫联盟调度而不是堆人数</b>（§7、验收 7）：
 * 行军与伤兵分别累积，超过上限后不能再行军。
 * 只有行军疲劳的话，玩家可以派一支小部队反复骚扰而不受惩罚；
 * 只有伤兵疲劳的话，玩家可以派大部队打一两次就休息。
 * 两条一起才让「轮换班次」成为唯一可持续的打法。
 *
 * <p><b>全服目标每人只领一次</b>（验收 10）：领取记录是一个 Set，
 * 而判定与写入在同一步完成 —— 分开的话并发两次领取会同时通过检查。
 */
public final class WarScoreBoard {

    /** 国战阶段。 */
    public enum Phase {
        /** 筹备：联盟争夺周边关卡以获得进攻资格 */
        PREPARATION,
        /** 王城战进行中 */
        SIEGE,
        /** 已结束，积分定格 */
        SETTLED
    }

    /**
     * @param durationMillis          王城战时长。来源 global.WAR_DURATION_MINUTES
     * @param gateCount               王城周边关卡数。来源 global.WAR_GATE_COUNT
     * @param occupyScorePerMinute    占领王城每分钟得分。来源 global.WAR_SCORE_OCCUPY_PER_MINUTE
     * @param killScorePerUnit        每击杀一个单位得分。来源 global.WAR_SCORE_KILL_PER_UNIT
     * @param buildingScorePerCapture 每占领一座建筑得分。来源 global.WAR_SCORE_BUILDING_PER_CAPTURE
     * @param fatiguePerMarch         每次行军累积的疲劳。来源 global.WAR_FATIGUE_PER_MARCH
     * @param fatiguePerWounded       每个伤兵累积的疲劳。来源 global.WAR_FATIGUE_PER_WOUNDED
     * @param fatigueMax              疲劳上限。来源 global.WAR_FATIGUE_MAX
     * @param serverGoalKills         全服累计击杀目标。来源 global.WAR_SERVER_GOAL_KILLS
     */
    public record Rules(long durationMillis, int gateCount, long occupyScorePerMinute,
                        long killScorePerUnit, long buildingScorePerCapture,
                        long fatiguePerMarch, long fatiguePerWounded, long fatigueMax,
                        long serverGoalKills) {
        public Rules {
            if (durationMillis <= 0) {
                throw new IllegalArgumentException("国战时长必须为正，实际=" + durationMillis);
            }
            if (gateCount < 1) {
                throw new IllegalArgumentException("关卡数必须 >= 1，实际=" + gateCount);
            }
            if (occupyScorePerMinute <= 0) {
                throw new IllegalArgumentException("占领分必须为正，否则「守得住」没有回报，实际="
                        + occupyScorePerMinute);
            }
            if (killScorePerUnit <= 0 || buildingScorePerCapture <= 0) {
                throw new IllegalArgumentException("击杀分与建筑分都必须为正");
            }
            if (fatiguePerMarch <= 0 && fatiguePerWounded <= 0) {
                throw new IllegalArgumentException("两项疲劳增量不能同时为 0：那样疲劳值形同不存在，"
                        + "而 §7 的设计意图是「逼迫联盟调度而非堆人数」");
            }
            if (fatigueMax <= 0) {
                throw new IllegalArgumentException("疲劳上限必须为正，实际=" + fatigueMax);
            }
            if (serverGoalKills <= 0) {
                throw new IllegalArgumentException("全服目标必须为正，实际=" + serverGoalKills);
            }
        }
    }

    /** 一个参战方的积分明细。三类分开存，因为验收 6 要求「三类积分计算正确」可分别核对。 */
    public record Score(long occupyScore, long killScore, long buildingScore) {
        public long total() {
            return occupyScore + killScore + buildingScore;
        }
    }

    /** 结算结果。 */
    public record Result(String winnerId, Map<String, Score> scores, long totalKills,
                         boolean serverGoalReached) {
        public Result {
            scores = Collections.unmodifiableMap(new LinkedHashMap<>(scores));
        }
    }

    private final Rules rules;
    private final long startedAt;
    /** 当前 CAPITAL_WAR 窗口终点；旧档缺字段为 null，开发档显式用 MAX_VALUE 无截止。 */
    private final Long preparationExpiresAt;
    /** 进入围城的服务端时刻；旧 SIEGE 快照缺它时沿用旧宣战锚点，避免发布时平白延长老战事。 */
    private Long siegeStartedAt;
    /** 窗口结束前未进入围城而作废；与正常围城结算分开，不能发赛季分。 */
    private boolean abandonedWithoutSiege;
    /**
     * 真正结算（围城打完）发生的服务端时刻；旧档与未结算的板子为 {@code null}。
     *
     * <p><b>为什么结算时刻必须落盘，而不是调用方记在局部变量里</b>：赛季分要发给
     * <b>结算时所在的那个赛季</b>。原先这个时刻只活在 {@code WarAppService} 的栈上，
     * 一旦发奖那一步失败（BUG #2459），下一次读能拿到的只有「现在」—— 用重试当天的赛季
     * 给一场旧仗发分，会把分记到一个玩家根本没打过的赛季榜上，而且不像错误、像正常发放。
     * 落盘之后，重试读到的是同一个时刻、同一个赛季（B13 #2460「只认 durable 事实」那条）。
     *
     * <p>它同时也是「这一场到底有没有真正结过」的第二个凭证：{@link #phase()} 为
     * {@code SETTLED} 有两种来路（围城打完 / 筹备逾期作废），只有前者带结算时刻。
     * 但仍要看 {@link #abandonedWithoutSiege()} —— 作废那一支刻意不带时刻，两者互为反证。
     */
    private Long settledAt;
    /**
     * 这一场的赛季分<b>投递完成</b>的服务端时刻；没投递过、或投递做到一半失败，都是 {@code null}。
     *
     * <p><b>为什么"发完没发完"必须落盘</b>：{@link #phase()} 为 {@code SETTLED} 只说明分算完了，
     * 不说明分进了赛季榜 —— 那是<b>另一次存储写入</b>（{@code SeasonBoardStore}），两个库不在一个事务里。
     * 原先发奖条件是「这一次调用把它结掉了」（{@code Settlement#settledNow}），于是进程崩在两次写之间以后，
     * 这句话永远是假的，那一场的分就<b>再也发不出去</b>，而且不报错（BUG #2459）。
     * 把它落盘以后，判据变成"这板子结过账、且还没投递过"，重试才有立足点。
     *
     * <p>它<b>不</b>单独充当幂等凭证：真正的防重发是赛季榜那一侧按 {@code (playerId, 战事主键)} 的
     * 作用域增量回执（见 {@code SeasonBoardStore#recordScopedIncrement}）。这个时刻只负责
     * 「已经发完了就别再算一遍」，并在故障复盘时回答"到底发到哪一步"。
     */
    private Long seasonAwardedAt;
    /**
     * 这一场要发的赛季分清单；{@code null} 表示<b>还没算过</b>，空计划表示<b>算过了、这一场不发</b>。
     *
     * <p>两者不是一回事：前者要去算一遍，后者是一次已经下过的决定（赛季没开，或没人够门槛），
     * 重试时不该再算。合并成一个 {@code null} 会让"判过不发"的那一场每次读面板都重算一遍，
     * 而重算的输入里含着可热更的配置表与可改的昵称 —— 那正是 #2460 说的「不能拿重试当天的东西当原始依据」。
     */
    private WarAwardPlan seasonAwardPlan;
    /** 仓储读副本的版本，不进业务快照；旧副本不能覆盖后来写入的行军回执。 */
    private long repositoryVersion = -1L;

    public long repositoryVersion() {
        return repositoryVersion;
    }

    public void bindRepositoryVersion(long version) {
        repositoryVersion = version;
    }
    /**
     * 发起这一场的国家 id；{@code null} 表示这一场没有发起方记录（历史档，或用例直接建的板子）。
     *
     * <p><b>为什么这件事必须记在板子上，而不是结算时推出来</b>：宣战与结算是<b>两次请求</b>，
     * 中间只有这一块板子活着（{@code WarStore} 的既定形状是"开战载入、结束落盘一次"），
     * 而今天没有任何一处存着"这一场谁先动的手"：
     * <ul>
     *   <li>{@code WarStore#findLatestBetween} 是<b>刻意对称</b>的（只挡发起国的话，被打的一方可以
     *       立刻反宣、把击杀刷满），拿它当发起方来源会先把这条防刷破掉；</li>
     *   <li>{@code Nation.diplomacyOf} 里的 HOSTILE 行记的是"我敌视他"，<b>跨场留存</b> —— 上一场由对面
     *       发起，这一场两边就都是敌对行，推不出谁先动手。</li>
     * </ul>
     *
     * <p><b>为什么不按"参战方里登记顺序的第一行"猜</b>：内核 {@link #settle(long)} 的平分判定确实按
     * 行序遍历（见 {@link Snapshot} 的注释），但那是同一次遍历里的<b>比较</b>，不是把行序当业务身份。
     * 把"第一行 = 发起国"当成发钱依据，任何一次改登记顺序（将来让盟友参战就会改）都会
     * <b>静默把加成发给另一个国家</b>，而这条错误既不报错也不留日志。
     *
     * <p>为 {@code null} 留着的后果是安全的：{@code WAR_SEASON_INITIATOR_BONUS} 那一档不发而已
     * （少发可以补，错发给别国再回收就是事故）。
     */
    private final String initiatorNationId;
    /** 被宣战国家；旧 War 快照缺此字段时保持 null，不按参战顺序推断。 */
    private final String targetNationId;
    private Phase phase = Phase.PREPARATION;
    /** 参战国家 id → 积分 */
    private final Map<String, long[]> scores = new LinkedHashMap<>();
    /** 参战国家 id → 已占领的关卡 id 集合 */
    private final Map<String, Set<String>> gates = new LinkedHashMap<>();
    /** 当前占着王城的国家；null 表示无人占领 */
    private String capitalHolder;
    /** 当前这段占领的起点时刻 */
    private long capitalHeldSince;
    /** 玩家 id → 疲劳值 */
    private final Map<String, Long> fatigue = new LinkedHashMap<>();
    /** 行军疲劳的永久回执：与疲劳同档，恢复出发时不再加第二次。 */
    private final Map<String, MarchFatigueReceipt> marchFatigueReceipts = new LinkedHashMap<>();
    /** 每目标仅保最近一代的全成员原战斗回执，不按每场/每成员无限追加历史。 */
    private final Map<String,BattleEvent> battleEvents = new LinkedHashMap<>();
    private final Map<String,BattleReservation> pendingBattleReservations = new LinkedHashMap<>();
    /**
     * 玩家 id → 这一场里他消灭的单位数。<b>赛季积分要按人发，所以"谁打的"必须留在这块板上</b>：
     * 只记国家维度的击杀，到了赛季结算就分不出该给谁加分，届时唯一的补救办法是回头翻战报 ——
     * 而战报有 {@code BATTLE_REPORT_TTL_SECONDS} 的 TTL（`BattleReportService` 落的就是这份档），
     * <b>过期就查无此账</b>。用一份会过期的档去推一份要永久计分的账，正是"账本住在易失的盒子里"那一族。
     */
    private final Map<String, Long> playerKills = new LinkedHashMap<>();
    /** 已领取全服奖励的玩家 id */
    private final Set<String> goalClaimed = new LinkedHashSet<>();
    private long totalKills;

    /** 建一块<b>没有发起方记录</b>的板子（{@code null} 那一档的含义见 {@link #initiatorNationId}）。 */
    public WarScoreBoard(Rules rules, long startedAt) {
        this(rules, startedAt, null);
    }

    /**
     * @param initiatorNationId 发起这一场的国家 id；{@code null} 表示没有发起方记录。
     *                        <b>宣战那条路必须传</b>（{@code WarAppService#declare}），否则
     *                        {@code WAR_SEASON_INITIATOR_BONUS} 永远发不出去，而它恰恰是 V18 那节的
     *                        <b>主钩子</b>（"发动成本在发起方"）—— 这一档为 null 的表现不是报错，
     *                        而是"宣战的人拿不到发起加成"，玩家只会觉得这游戏不公平。
     *                        不校验它已经在 {@code scores} 里：登记参战方是调用方下一步的事，
     *                        构造顺序反过来就会在这里抛，而那是夹具顺序问题不是数据问题。
     */
    public WarScoreBoard(Rules rules, long startedAt, String initiatorNationId) {
        this(rules, startedAt, initiatorNationId, Long.MAX_VALUE);
    }

    /** 新宣战档带当前王城窗口终点；Long.MAX_VALUE 是未启用赛季的开发档，null 只给旧存档。 */
    public WarScoreBoard(Rules rules, long startedAt, String initiatorNationId,
                         Long preparationExpiresAt) {
        this(rules, startedAt, initiatorNationId, null, preparationExpiresAt);
    }

    /** 新国战必须冻结被宣战国家身份，后续王城坐标从此 Nation 的当前快照解析。
     * @param targetNationId 被宣战国家 id；旧战事可以是 null，不按参战行序推断。
     */
    public WarScoreBoard(Rules rules, long startedAt, String initiatorNationId,
                         String targetNationId, Long preparationExpiresAt) {
        if (rules == null) {
            throw new IllegalArgumentException("rules 不得为 null");
        }
        if (preparationExpiresAt != null && preparationExpiresAt <= startedAt) {
            throw new IllegalArgumentException("筹备窗口终点必须晚于宣战时刻");
        }
        if (targetNationId != null && targetNationId.isBlank()) {
            throw new IllegalArgumentException("targetNationId 不得为空白");
        }
        if (targetNationId != null && targetNationId.equals(initiatorNationId)) {
            throw new IllegalArgumentException("targetNationId 不能等于 initiatorNationId");
        }
        this.rules = rules;
        this.startedAt = startedAt;
        this.preparationExpiresAt = preparationExpiresAt;
        this.initiatorNationId = initiatorNationId == null || initiatorNationId.isBlank()
                ? null : initiatorNationId;
        this.targetNationId = targetNationId;
    }

    public String targetNationId() { return targetNationId; }

    /** 加入一个参战方。 */
    public void registerNation(String nationId) {
        if (nationId == null || nationId.isBlank()) {
            throw new IllegalArgumentException("nationId 不得为空");
        }
        scores.computeIfAbsent(nationId, k -> new long[3]);
        gates.computeIfAbsent(nationId, k -> new LinkedHashSet<>());
    }

    /** 进入王城战阶段。要求至少一个参战国独自占齐规则指定的全部关卡。 */
    public void beginSiege(long now) {
        if (phase != Phase.PREPARATION) {
            throw new IllegalStateException("当前阶段不允许开始王城战：" + phase);
        }
        if (now >= preparationDeadlineAt()) {
            throw new IllegalStateException("本季王城战窗口已结束，筹备不能再进入围城");
        }
        boolean qualified = false;
        for (String nationId : gates.keySet()) {
            if (isQualified(nationId)) {
                qualified = true;
                break;
            }
        }
        if (!qualified) {
            throw new IllegalStateException("没有参战国独自占齐 " + rules.gateCount()
                    + " 座关卡，进攻资格不成立（B13 §7）");
        }
        phase = Phase.SIEGE;
        siegeStartedAt = now;
        capitalHeldSince = now;
    }

    /** 窗口终点仍未进入围城：只关闭战事，不产生赢家或任何赛季分结算结果。 */
    public void expirePreparation(long now) {
        if(hasPendingBattleReservations())throw new IllegalStateException("仍有原COMBAT事件待恢复，不能关闭筹备战事");
        if (phase != Phase.PREPARATION || now < preparationDeadlineAt()) {
            throw new IllegalStateException("筹备尚未到本季王城战窗口终点，不能作废");
        }
        phase = Phase.SETTLED;
        abandonedWithoutSiege = true;
    }

    /** 占领一座关卡（筹备阶段）。 */
    public void captureGate(String nationId, String gateId) {
        requireSiegeOrPrep();
        requireRegistered(nationId);
        if (gateId == null || gateId.isBlank()) {
            throw new IllegalArgumentException("gateId 不得为空");
        }
        // 同一方重复送达不是一次新占领；否则重投同一关卡就能无限刷建筑分。
        if (gates.get(nationId).contains(gateId)) {
            return;
        }
        // gateCount 是世界上实际关卡总数，不是可凭字符串扩出来的记分额度。
        // 已存在关卡换手照常允许；全图四关都入账后，第五个不同 id 必须拒绝且不改分。
        Set<String> knownGates = new LinkedHashSet<>();
        for (Set<String> held : gates.values()) {
            knownGates.addAll(held);
        }
        if (!knownGates.contains(gateId) && knownGates.size() >= rules.gateCount()) {
            throw new IllegalStateException("关卡数已达配置上限：" + rules.gateCount());
        }
        // 关卡是排他的：一座关卡同时只能属于一方
        for (Map.Entry<String, Set<String>> entry : gates.entrySet()) {
            entry.getValue().remove(gateId);
        }
        gates.get(nationId).add(gateId);
        scores.get(nationId)[2] += rules.buildingScorePerCapture();
    }

    /** 只允许具备当前进攻资格的参战方在围城阶段占王城；换手时结算上一段占领分。 */
    public void captureCapital(String nationId, long now) {
        requireSiegeOrPrep();
        if (phase != Phase.SIEGE) {
            throw new IllegalStateException("王城战尚未开始，不能占领王城：" + phase);
        }
        requireRegistered(nationId);
        if (!isQualified(nationId)) {
            throw new IllegalStateException("未取得王城进攻资格：" + nationId);
        }
        settleOccupation(now);
        // 已经持有时仍要结算经过的整分钟，但不得把同一座王城再次算作新建筑。
        if (nationId.equals(capitalHolder)) {
            return;
        }
        capitalHolder = nationId;
        capitalHeldSince = now;
        scores.get(nationId)[2] += rules.buildingScorePerCapture();
    }

    /**
     * 结算到目前为止的占领时长积分。
     *
     * <p><b>这一项就是防偷家的全部机制</b>：占领分按分钟累积，
     * 最后一秒才占上去的国家只能拿到不到 1 分钟的分，
     * 而从头守到尾的按规则时长累计整分钟；时长由外层配置装配，不在内核写死。
     */
    private void settleOccupation(long now) {
        if (capitalHolder == null) {
            return;
        }
        long endAt = Math.addExact(siegeClockStartedAt(), rules.durationMillis());
        long minutes = Math.max(0L, (Math.min(now, endAt) - capitalHeldSince) / 60_000L);
        if (minutes > 0) {
            scores.get(capitalHolder)[0] += minutes * rules.occupyScorePerMinute();
        }
        // 起点推进到「已经结算到的整分钟」，避免不足一分钟的零头被反复计算或彻底丢掉
        capitalHeldSince += minutes * 60_000L;
    }

    /**
     * 记一次击杀（不知道或不该知道是谁打的时使用 —— 例如据点守军的自然减员）。
     *
     * <p>它只是 {@link #recordKill(String, String, long)} 传 null 的名字：<b>不记玩家维度账</b>，
     * 因此这一笔不会进任何人的赛季分。有真实击杀者的人请调三参版，
     * 否则赛季榜会少一块分而全服目标照样涨 —— 那种"两个数各对一半"最难查。
     */
    public void recordKill(String killerNationId, long units) {
        recordKill(killerNationId, null, units);
    }

    /**
     * 记一次击杀，并记下<b>是谁打的</b>。同时累加全服击杀数（全服目标）。
     *
     * <p><b>为什么国家分与个人账要在同一个方法里加</b>：这两个数必须永远同源。
     * 分成 {@code recordKill} 与 {@code addPlayerKills} 两个调用的话，任何一条调用路径漏抄第二个，
     * 症状就是"国家加了分、那个人在赛季榜上没动"，而不报错。
     *
     * @param killerPlayerId 击杀者的玩家 id；null 表示无主击杀（不计入赛季分）
     */
    public void recordKill(String killerNationId, String killerPlayerId, long units) {
        requireSiegeOrPrep();
        requireRegistered(killerNationId);
        if (units <= 0) {
            throw new IllegalArgumentException("击杀数必须为正，实际=" + units);
        }
        scores.get(killerNationId)[1] += units * rules.killScorePerUnit();
        totalKills += units;
        if (killerPlayerId != null && !killerPlayerId.isBlank()) {
            playerKills.merge(killerPlayerId, units, Long::sum);
        }
    }

    /**
     * 全服目标的另一种记法：<b>计入全服进度与个人账，但不给任何国家加分</b>。
     *
     * <p>为什么需要它而不是让调用方"自己判断要不要调 {@link #recordKill}"：B13 §7 明写
     * 「全服累计击杀包含不打国战的人的贡献（打野、打关卡都算）」，这是那一节唯一一条
     * 「不参战也有收益」的设计。若参战国之外的人干脆不上报，全服进度条就会在国战期间
     * <b>只涨于参战国的人</b>，而那句话正是这个玩法的存在理由。
     *
     * <p>同一条理由也决定了它<b>不能</b>顺手给国家加分：未参战的国家没有这一行的账，
     * {@code scores.get(nationId)} 会直接 NPE —— 那是"少一条判据就崩"的形状，不是设计。
     */
    public void recordServerKill(String killerPlayerId, long units) {
        requireSiegeOrPrep();
        if (units <= 0) {
            throw new IllegalArgumentException("击杀数必须为正，实际=" + units);
        }
        totalKills += units;
        if (killerPlayerId != null && !killerPlayerId.isBlank()) {
            playerKills.merge(killerPlayerId, units, Long::sum);
        }
    }

    /**
     * 某个玩家在这一场里的击杀数（赛季分的输入，见 {@link #playerKills} 那段）。
     * 没打过或无主击杀都回 0 —— 这条不抛，因为视图要能显示"你还没动手"而不是一句错误。
     */
    public long killsBy(String playerId) {
        return playerId == null ? 0L : playerKills.getOrDefault(playerId, 0L);
    }

    /** 这一场里所有有主击杀的账（不可变视图）。 */
    public Map<String, Long> playerKillLedger() {
        return Collections.unmodifiableMap(new LinkedHashMap<>(playerKills));
    }

    /**
     * 累积疲劳（验收 7）。
     *
     * @return 累积后的疲劳值
     */
    public long addFatigue(String playerId, long marches, long wounded) {
        if (playerId == null || playerId.isBlank()) {
            throw new IllegalArgumentException("playerId 不得为空");
        }
        if (marches < 0 || wounded < 0) {
            throw new IllegalArgumentException("行军次数与伤兵数都不得为负：marches=" + marches
                    + " wounded=" + wounded);
        }
        long added = marches * rules.fatiguePerMarch() + wounded * rules.fatiguePerWounded();
        long next = Math.min(rules.fatigueMax(), fatigue.getOrDefault(playerId, 0L) + added);
        fatigue.put(playerId, next);
        return next;
    }

    /** 某个玩家还能不能行军（验收 7：超过上限后无法继续行军）。 */
    public boolean canMarch(String playerId) {
        return fatigue.getOrDefault(playerId, 0L) < rules.fatigueMax();
    }

    /** 某个玩家的疲劳值。 */
    public long fatigueOf(String playerId) {
        return fatigue.getOrDefault(playerId, 0L);
    }

    /**
     * 全服目标是否达成。
     *
     * <p>全服累计击杀包含不打国战的人的贡献（打野、打关卡都算），
     * 这是 §7「让非参战玩家也有参与感」的落点。
     */
    public boolean serverGoalReached() {
        return totalKills >= rules.serverGoalKills();
    }

    /**
     * 领取全服奖励（验收 10：每人只领一次）。
     *
     * <p><b>判定与写入在同一步</b>：分成「先查有没有领过」和「领了再记」两步的话，
     * 并发两次领取会同时通过检查 —— 那是先查后改的经典变体，
     * 而全服奖励可重复领取就会变成国战期间的一个刷金入口。
     *
     * @return true 表示本次领取成功；false 表示已经领过或目标未达成
     */
    public boolean claimServerGoal(String playerId) {
        if (playerId == null || playerId.isBlank()) {
            throw new IllegalArgumentException("playerId 不得为空");
        }
        if (!serverGoalReached()) {
            return false;
        }
        return goalClaimed.add(playerId);
    }

    /** 已领取全服奖励的人数。 */
    public int serverGoalClaimed() {
        return goalClaimed.size();
    }

    /**
     * 这名玩家领过这一场的全服奖励没有。
     *
     * <p><b>为什么要问这个</b>：面板要能区分"还没达成""可以领""已经领过了"三种状态 ——
     * 只有 {@link #serverGoalReached()} 与"人数"两个读数时，第三种状态画不出来，
     * 于是玩家会对着一个点了就被拒的键反复点（而那正是验收 10 想避免的形状）。
     */
    public boolean goalClaimedBy(String playerId) {
        return playerId != null && goalClaimed.contains(playerId);
    }

    /** 结束国战并结算（验收 6）：最终王城持有国获胜；无人持有时没有胜者，积分仍作为独立战绩。 */
    public Result settle(long now) {
        if(hasPendingBattleReservations())throw new IllegalStateException("仍有原COMBAT事件待恢复，不能结算围城战事");
        if (phase == Phase.SETTLED) {
            throw new IllegalStateException("国战已经结算过了，重复结算会让积分被算两遍");
        }
        if (phase != Phase.SIEGE) {
            throw new IllegalStateException("尚未进入围城，不能按王城战结果结算");
        }
        settleOccupation(now);
        phase = Phase.SETTLED;
        // 结算时刻与「结过账」同一次落盘：它是赛季分的季节来源，重试必须读到同一个值
        settledAt = now;

        Map<String, Score> finalScores = new LinkedHashMap<>();
        String winner = capitalHolder;
        for (Map.Entry<String, long[]> entry : scores.entrySet()) {
            long[] parts = entry.getValue();
            Score score = new Score(parts[0], parts[1], parts[2]);
            finalScores.put(entry.getKey(), score);
        }
        return new Result(winner, finalScores, totalKills, serverGoalReached());
    }

    // ---------- 只读访问 ----------

    public Phase phase() {
        return phase;
    }

    public long startedAt() {
        return startedAt;
    }

    /** 围城起点；PREPARATION 与旧 SIEGE 快照可为空。 */
    public Long siegeStartedAt() {
        return siegeStartedAt;
    }

    public Long preparationExpiresAt() {
        return preparationExpiresAt;
    }

    /** 旧档无窗口字段沿历史宣战计时到点关闭，避免升级后永久占住全服单场名额。 */
    public long preparationDeadlineAt() {
        return preparationExpiresAt == null ? startedAt + rules.durationMillis() : preparationExpiresAt;
    }

    public boolean abandonedWithoutSiege() {
        return abandonedWithoutSiege;
    }

    /**
     * 真正结算（围城打完）发生的服务端时刻；筹备逾期作废与未结算都是 {@code null}。
     *
     * <p>调用方拿它去定「这一场该发哪个赛季的分」—— <b>用重试当天的时刻算赛季是错的</b>，
     * 那会把奖励记到玩家没打过的赛季上（见字段注释）。为 null 时只有一个正确反应：不发，
     * 而不是猜一个。
     */
    public Long settledAt() {
        return settledAt;
    }

    /**
     * 这一场的赛季分投递完成时刻；没投递过（含投递做到一半失败）为 {@code null}。
     *
     * <p>调用方据此判断「还要不要再发一次」。<b>非 null 只表示上一次投递跑完了，
     * 不表示每一行都落库</b> —— 中途失败时它保持 null，重试由赛季榜那侧的作用域回执去重。
     */
    public Long seasonAwardedAt() {
        return seasonAwardedAt;
    }

    /**
     * 记下「这一场的赛季分已经投递完了」。
     *
     * <p><b>只允许在投递真的跑完之后调</b>，而且<b>必须随板子落盘</b>（{@code WarStore#save}）——
     * 只改内存副本的话，下一次读拿到的还是旧档，重试照样会再算一遍。
     *
     * <p>重复调只有第一次生效：后来的调用不覆盖原时刻，那个时刻是「第一次跑完」的凭证，
     * 覆盖它会让故障复盘失去"到底哪一次成功"这个读数。
     */
    public void markSeasonAwarded(long now) {
        if (phase != Phase.SETTLED || abandonedWithoutSiege) {
            throw new IllegalStateException("战事未真正结算，不能标记赛季分投递完成");
        }
        if (seasonAwardPlan == null) {
            throw new IllegalStateException("国战奖分计划尚未定格，不能标记投递完成");
        }
        if (seasonAwardedAt == null) {
            seasonAwardedAt = now;
        }
    }

    /** 上一次算好并落盘的奖分计划；{@code null} 表示还没算过（不是"不发"）。 */
    public WarAwardPlan seasonAwardPlan() {
        return seasonAwardPlan;
    }

    /**
     * 把这一场该发的分<b>定格</b>下来。只在 {@code seasonAwardPlan == null} 时接受新计划。
     *
     * <p><b>不接受覆盖是刻意的</b>：计划一旦落盘，它就是"这一场欠谁多少分"的唯一依据。
     * 允许覆盖意味着改一次配置表或改一个昵称就能让已经投递了一半的那一场换一份载荷 ——
     * 赛季榜那侧会把它判成「同代次原事件载荷冲突」而整场卡死，而症状只是"有的人没拿到分"。
     *
     * <p>要重算只有一个正当时机：故障之后发现这份计划本身就是错的（例如赛季 id 取自错误的时刻）。
     * 那种情况下应当由人把这一格修好再发布，而不是让代码在运行时悄悄改写已发过一半的账。
     *
     * @throws IllegalStateException 计划已存在且与 {@code plan} 不同
     */
    public void freezeSeasonAwardPlan(WarAwardPlan plan) {
        if (plan == null) {
            throw new IllegalArgumentException("战事不能接受空计划：不发的意思是给一份 active()==false 的计划");
        }
        if (phase != Phase.SETTLED || abandonedWithoutSiege) {
            throw new IllegalStateException("只有真正结算的战事才能冻结赛季分计划");
        }
        if (plan.warStartedAt() != startedAt) {
            throw new IllegalArgumentException("国战奖分计划不属于本战事：plan.startedAt="
                    + plan.warStartedAt() + " board.startedAt=" + startedAt);
        }
        if (seasonAwardPlan != null) {
            if (!seasonAwardPlan.equals(plan)) {
                throw new IllegalStateException("国战奖分计划已定格，不允许改写：startedAt="
                        + seasonAwardPlan.warStartedAt() + " 已定格人数=" + seasonAwardPlan.size()
                        + " 新计划人数=" + plan.size());
            }
            return;
        }
        seasonAwardPlan = plan;
    }

    /**
     * 由<b>已结算</b>的这块板子重建结算结果。
     *
     * <p><b>为什么可以重建</b>：{@link #settle(long)} 返回的 {@link Result} 三个来源都在板上 ——
     * 胜者是当时的 {@code capitalHolder}、名次表就是 {@link #snapshot()}、击杀数与全服目标也都是字段。
     * 结算之后这些字段<b>不再被任何路径改动</b>（{@code settle} 第二次调直接抛），所以重建出来的是同一份。
     *
     * <p><b>为什么需要重建</b>：{@code Result} 原先只活在结算那一次调用的栈上。进程在「结算已落盘、
     * 奖分还没发」之间停下，重启后没有任何地方能再产生它，于是那一场的分永远发不出去（BUG #2459）。
     * 把结果当作可以从持久事实重算的派生值，而不是必须被传递的一等对象，这条路才闭合。
     *
     * @throws IllegalStateException 板子还没结算 —— 那时没有"结果"可言，不猜
     */
    public Result settledResult() {
        if (phase != Phase.SETTLED || abandonedWithoutSiege) {
            throw new IllegalStateException("战事未真正结算，没有可重建的结算结果：phase=" + phase
                    + " abandonedWithoutSiege=" + abandonedWithoutSiege);
        }
        Map<String, Score> finalScores = new LinkedHashMap<>();
        for (Map.Entry<String, long[]> entry : scores.entrySet()) {
            long[] parts = entry.getValue();
            finalScores.put(entry.getKey(), new Score(parts[0], parts[1], parts[2]));
        }
        return new Result(capitalHolder, finalScores, totalKills, serverGoalReached());
    }

    /** 新战事从入围城起算；旧存档缺字段时保留历史宣战锚点。仅在 SIEGE 时消费。 */
    public long siegeClockStartedAt() {
        return siegeStartedAt == null ? startedAt : siegeStartedAt;
    }

    /** 发起这一场的国家 id；没有发起方记录时为 {@code null}（含义见 {@link #initiatorNationId}）。 */
    public String initiatorNationId() {
        return initiatorNationId;
    }

    /** 剩余秒数（验收用的 WarStatusResp.remainingSec）。已结束为 0，绝不为负。 */
    public long remainingSeconds(long now) {
        if (phase != Phase.SIEGE) {
            return 0L;
        }
        return Math.max(0L, (siegeClockStartedAt() + rules.durationMillis() - now) / 1000L);
    }

    public String capitalHolder() {
        return capitalHolder;
    }

    public long totalKills() {
        return totalKills;
    }

    /** 某个国家已占领的关卡数。 */
    public int gateCount(String nationId) {
        Set<String> held = gates.get(nationId);
        return held == null ? 0 : held.size();
    }

    /** 读取唯一持有关卡的国家；无归属返回 null，重复归属属于破损快照。 */
    public String gateOwnerOf(String gateId) {
        if(gateId==null || gateId.isBlank())throw new IllegalArgumentException("gateId不得为空");
        String owner=null;
        for(var entry:gates.entrySet())if(entry.getValue().contains(gateId)) {
            if(owner!=null)throw new IllegalStateException("同一关卡被多个国家同时持有："+gateId);
            owner=entry.getKey();
        }
        return owner;
    }

    /** 某一方是否有进攻资格（同国持有全部关卡；门槛来自 Rules.gateCount）。 */
    public boolean isQualified(String nationId) {
        return gateCount(nationId) == rules.gateCount();
    }

    public Set<String> registeredNations() {
        return Collections.unmodifiableSet(new LinkedHashSet<>(scores.keySet()));
    }

    public Rules rules() {
        return rules;
    }

    private void requireSiegeOrPrep() {
        if (phase == Phase.SETTLED) {
            throw new IllegalStateException("国战已结算，不能再改积分");
        }
    }

    private void requireRegistered(String nationId) {
        if (!scores.containsKey(nationId)) {
            throw new IllegalStateException("该国家未登记为参战方：" + nationId);
        }
    }

    /** 积分明细快照（供中途查询，不结算占领分）。 */
    public Map<String, Score> snapshot() {
        Map<String, Score> out = new LinkedHashMap<>();
        for (Map.Entry<String, long[]> entry : scores.entrySet()) {
            long[] parts = entry.getValue();
            out.put(entry.getKey(), new Score(parts[0], parts[1], parts[2]));
        }
        return Collections.unmodifiableMap(out);
    }

    /** 永久行军回执，身份用于确认恢复请求确实对应同一次出发。 */
    public record MarchFatigueReceipt(String marchId, String fatigueNationId,
                                      String playerId, long departedAt) {
        public MarchFatigueReceipt {
            if (marchId == null || marchId.isBlank() || playerId == null || playerId.isBlank()
                    || departedAt < 0L) {
                throw new IllegalArgumentException("行军疲劳回执必须有 March ID、玩家及有效出发时间");
            }
        }
    }

    /** 查已入账的行军；只读，回执自身不可变。 */
    public MarchFatigueReceipt marchFatigueReceipt(String marchId) {
        return marchFatigueReceipts.get(marchId);
    }

    /** 只在这块板子上修改：仓储必须把疲劳和回执在同一步持久化。 */
    public boolean addMarchFatigueOnce(MarchFatigueReceipt receipt) {
        if (receipt == null) {
            throw new IllegalArgumentException("行军疲劳回执不得为空");
        }
        MarchFatigueReceipt previous = marchFatigueReceipts.get(receipt.marchId());
        if (previous != null) {
            if (!previous.equals(receipt)) {
                throw new IllegalArgumentException("同一 March ID 的疲劳回执身份发生变化");
            }
            return false;
        }
        addFatigue(receipt.playerId(), 1L, 0L);
        marchFatigueReceipts.put(receipt.marchId(), receipt);
        return true;
    }

    public record BattleImpact(String playerId,String nationId,long kills,long ownWounded) {
        public BattleImpact {
            if(playerId==null || playerId.isBlank() || nationId!=null && nationId.isBlank() || kills<0 || ownWounded<0)
                throw new IllegalArgumentException("原成员国战贡献身份/数量无效");
        }
    }
    /** 预留时已知的成员战果身份；医院准入后的伤兵数在完成事件时补入。 */
    public record BattleMember(String playerId,String nationId,long kills) {
        public BattleMember {
            if(playerId==null || playerId.isBlank() || nationId!=null && nationId.isBlank() || kills<0)
                throw new IllegalArgumentException("原战斗预留成员身份/击杀无效");
        }
    }
    public record ReservedBattleEffect(BattleMember member,boolean participant) {
        public ReservedBattleEffect {
            if(member==null || participant && member.nationId()==null)
                throw new IllegalArgumentException("原战斗预留参战归属缺失");
        }
    }
    /**
     * 持久闭战屏障。它在目标 COMBAT 操作写入前落在同一份 War 快照里，冻结原战事、系数和参战资格；
     * 到达事件的医院 admitted-wounds 数量随后补齐。只要预留未被最终 COMBAT 恢复显式释放，战事不得关闭。
     */
    public record BattleReservation(String sourceId,long sequence,String operationId,long warStartedAt,long happenedAt,
                                    ContributionRates rates,List<ReservedBattleEffect> effects) {
        public BattleReservation {
            if(sourceId==null || sourceId.isBlank() || operationId==null || operationId.isBlank() || sequence<1
                    || warStartedAt<0 || happenedAt<warStartedAt || rates==null || effects==null || effects.isEmpty())
                throw new IllegalArgumentException("原战斗预留身份/时点/成员缺失");
            effects=List.copyOf(effects);var players=new LinkedHashSet<String>();
            for(var effect:effects) {
                if(effect==null || !players.add(effect.member().playerId()))throw new IllegalArgumentException("原战斗预留成员重复或缺失");
                Math.multiplyExact(effect.member().kills(),rates.killScorePerUnit());
            }
        }
    }
    /** 只冻结本次已发生效果所需系数，不冻结整块战事的现行规则。 */
    public record ContributionRates(long killScorePerUnit,long fatiguePerWounded,long fatigueMax) {
        public ContributionRates {
            if(killScorePerUnit<=0 || fatiguePerWounded<0 || fatigueMax<=0)throw new IllegalArgumentException("原战斗记账系数无效");
        }
    }
    public record BattleEffect(BattleImpact impact,boolean participant) {
        public BattleEffect {
            if(impact==null || participant && impact.nationId()==null)throw new IllegalArgumentException("原成员参战归属缺失");
        }
    }
    /** 原战事/目标操作/全成员事实；载荷验证不是原成员授权，调用者仍须持目标操作屏障。 */
    public record BattleEvent(String sourceId,long sequence,String operationId,long warStartedAt,long happenedAt,
                              ContributionRates rates,List<BattleEffect> effects) {
        public BattleEvent {
            if(sourceId==null || sourceId.isBlank() || operationId==null || operationId.isBlank() || sequence<1
                    || warStartedAt<0 || happenedAt<warStartedAt || rates==null || effects==null || effects.isEmpty())
                throw new IllegalArgumentException("原战斗事件身份/时点/成员缺失");
            effects=List.copyOf(effects);var players=new LinkedHashSet<String>();long kills=0;
            for(var effect:effects) {
                if(effect==null || !players.add(effect.impact().playerId()))throw new IllegalArgumentException("原战斗成员重复或缺失");
                kills=Math.addExact(kills,effect.impact().kills());
                if(effect.participant()) {
                    Math.multiplyExact(effect.impact().kills(),rates.killScorePerUnit());
                    Math.multiplyExact(effect.impact().ownWounded(),rates.fatiguePerWounded());
                }
            }
        }
    }

    /** 必须从同一捕获配置物化的原战事冻结，不读取时钟/当前成员或数据库。 */
    public BattleEvent freezeBattleEvent(String sourceId,long sequence,String operationId,long happenedAt,List<BattleImpact> impacts) {
        if(happenedAt<startedAt)throw new IllegalArgumentException("战斗不能早于原战事");
        requireSiegeOrPrep();
        long deadline=phase==Phase.SIEGE?Math.addExact(siegeClockStartedAt(),rules.durationMillis()):preparationDeadlineAt();
        if(happenedAt>=deadline)throw new IllegalStateException("原战事时点已结束，不能冻结新贡献");
        if(impacts==null)throw new IllegalArgumentException("原战斗成员缺失");
        var effects=new ArrayList<BattleEffect>();for(var impact:impacts){if(impact==null)throw new IllegalArgumentException("原战斗成员缺失");effects.add(new BattleEffect(impact,impact.nationId()!=null && scores.containsKey(impact.nationId())));}
        return new BattleEvent(sourceId,sequence,operationId,startedAt,happenedAt,
                new ContributionRates(rules.killScorePerUnit(),rules.fatiguePerWounded(),rules.fatigueMax()),effects);
    }

    public BattleEvent battleEvent(String sourceId) {
        if(sourceId==null || sourceId.isBlank())throw new IllegalArgumentException("原目标来源缺失");
        return battleEvents.get(sourceId);
    }

    public Optional<BattleReservation> pendingBattleReservation(String operationId) {
        if(operationId==null || operationId.isBlank())return Optional.empty();
        return pendingBattleReservations.values().stream().filter(r->r.operationId().equals(operationId)).findFirst();
    }

    public List<BattleReservation> pendingBattleReservations() {
        return List.copyOf(pendingBattleReservations.values());
    }

    /** 同一 War 快照内冻结 COMBAT 的原成员资格与系数；重复调用必须是完全相同的计划。 */
    public Optional<BattleReservation> reserveBattle(String sourceId,long sequence,String operationId,long happenedAt,
                                                     List<BattleMember> members) {
        if(happenedAt<startedAt)return Optional.empty();
        if(phase==Phase.SETTLED) {
            long closedAt=abandonedWithoutSiege?preparationDeadlineAt():Math.addExact(siegeClockStartedAt(),rules.durationMillis());
            if(happenedAt<closedAt)throw new IllegalStateException("原战斗发生在已闭战窗口内但没有预留回执，拒绝发布COMBAT");
            return Optional.empty();
        }
        long deadline=phase==Phase.SIEGE?Math.addExact(siegeClockStartedAt(),rules.durationMillis()):preparationDeadlineAt();
        if(happenedAt>=deadline)return Optional.empty();
        if(members==null || members.isEmpty())throw new IllegalArgumentException("原战斗预留成员缺失");
        var effects=new ArrayList<ReservedBattleEffect>();
        for(var member:members) {
            if(member==null)throw new IllegalArgumentException("原战斗预留成员缺失");
            effects.add(new ReservedBattleEffect(member,member.nationId()!=null && scores.containsKey(member.nationId())));
        }
        var reservation=new BattleReservation(sourceId,sequence,operationId,startedAt,happenedAt,
                new ContributionRates(rules.killScorePerUnit(),rules.fatiguePerWounded(),rules.fatigueMax()),effects);
        var old=pendingBattleReservations.get(sourceId);
        if(old!=null) {
            if(!old.equals(reservation))throw new IllegalStateException("同一目标原战斗预留载荷冲突");
            return Optional.of(old);
        }
        var previous=battleEvents.get(sourceId);
        if(previous!=null && (sequence<=previous.sequence() || operationId.equals(previous.operationId())))
            throw new IllegalStateException("原COMBAT War预留代次必须递增且不能复用已记账operationId");
        if(pendingBattleReservations.values().stream().anyMatch(r->r.operationId().equals(operationId)))
            throw new IllegalStateException("原战斗操作已在其他目标预留");
        requireSiegeOrPrep();pendingBattleReservations.put(sourceId,reservation);return Optional.of(reservation);
    }

    /** 仅在对应 WarEvent 已完整记账后释放屏障；精确重放安全。 */
    public boolean completeBattleOperation(String operationId) {
        var reservation=pendingBattleReservation(operationId).orElse(null);
        if(reservation==null)return hasBattleOperationReceipt(operationId);
        var event=battleEvents.get(reservation.sourceId());
        if(event==null || event.sequence()!=reservation.sequence() || !event.operationId().equals(operationId)
                || event.warStartedAt()!=reservation.warStartedAt() || !matches(reservation,event))
            throw new IllegalStateException("原COMBAT未有精确WarEvent回执，不能释放闭战屏障");
        pendingBattleReservations.remove(reservation.sourceId());return true;
    }

    public boolean hasBattleOperationReceipt(String operationId) {
        if(operationId==null || operationId.isBlank())return false;
        return battleEvents.values().stream().anyMatch(event->event.operationId().equals(operationId));
    }

    public boolean hasPendingBattleReservations() { return !pendingBattleReservations.isEmpty(); }

    /** 只从持久预留还原 WarEvent；伤兵口必须给出医院实际 admitted-wounds，资格与系数绝不重读当前战事。 */
    public BattleEvent freezeReservedBattleEvent(String operationId,Map<String,Long> admittedWounds) {
        var reservation=pendingBattleReservation(operationId)
                .orElseThrow(()->new IllegalStateException("原COMBAT闭战预留缺失，不能重算War贡献"));
        if(admittedWounds==null)throw new IllegalArgumentException("医院准入伤兵回执缺失");
        var expected=new LinkedHashSet<String>();reservation.effects().forEach(e->expected.add(e.member().playerId()));
        if(!admittedWounds.keySet().equals(expected))throw new IllegalArgumentException("医院准入伤兵成员与原COMBAT预留不一致");
        var effects=new ArrayList<BattleEffect>();
        for(var reserved:reservation.effects()) {
            var member=reserved.member();var wounds=admittedWounds.get(member.playerId());
            if(wounds==null || wounds<0)throw new IllegalArgumentException("医院准入伤兵数量无效");
            effects.add(new BattleEffect(new BattleImpact(member.playerId(),member.nationId(),member.kills(),wounds),reserved.participant()));
        }
        return new BattleEvent(reservation.sourceId(),reservation.sequence(),reservation.operationId(),
                reservation.warStartedAt(),reservation.happenedAt(),reservation.rates(),effects);
    }

    /** 全成员算完且无溢出后一次变更；仓储须将所有效果与回执在同一CAS快照持久化。 */
    public boolean applyBattleEvent(BattleEvent event) {
        if(event==null || event.warStartedAt()!=startedAt)throw new IllegalArgumentException("原战斗不属于这场战事");
        var previous=battleEvents.get(event.sourceId());
        if(previous!=null) {
            if(previous.sequence()==event.sequence()) {
                if(!previous.equals(event))throw new IllegalStateException("同代次原战斗载荷冲突");
                return false;
            }
            if(event.sequence()<previous.sequence() || event.operationId().equals(previous.operationId()))
                throw new IllegalStateException("原战斗过期或新代复用了当前回执操作");
        }
        var reservation=pendingBattleReservations.get(event.sourceId());
        if(reservation!=null && !matches(reservation,event))
            throw new IllegalStateException("原WarEvent与持久COMBAT预留的身份/系数/成员来源不一致");
        requireSiegeOrPrep();
        var nextScores=new LinkedHashMap<String,long[]>();scores.forEach((id,parts)->nextScores.put(id,parts.clone()));
        var nextPlayers=new LinkedHashMap<>(playerKills);var nextFatigue=new LinkedHashMap<>(fatigue);long nextTotal=totalKills;
        for(var effect:event.effects()) {
            var member=effect.impact();long kills=member.kills();
            if(kills>0) {
                nextTotal=Math.addExact(nextTotal,kills);nextPlayers.put(member.playerId(),Math.addExact(nextPlayers.getOrDefault(member.playerId(),0L),kills));
                if(effect.participant()) {
                    var parts=nextScores.get(member.nationId());if(parts==null)throw new IllegalStateException("原参战国家行缺失");
                    parts[1]=Math.addExact(parts[1],Math.multiplyExact(kills,event.rates().killScorePerUnit()));
                }
            }
            if(effect.participant()) {
                if(!nextScores.containsKey(member.nationId()))throw new IllegalStateException("原参战国家行缺失");
                if(member.ownWounded()>0) {
                    long current=nextFatigue.getOrDefault(member.playerId(),0L),limit=event.rates().fatigueMax();
                    if(current<0)throw new IllegalStateException("原玩家疲劳存档损坏");
                    // 旧事件仅消耗原上限内剩余额度，不能抹掉后来已提交的更高疲劳。
                    if(current<limit) {
                        long delta=Math.multiplyExact(member.ownWounded(),event.rates().fatiguePerWounded());
                        current=delta>=limit-current?limit:Math.addExact(current,delta);
                    }
                    nextFatigue.put(member.playerId(),current);
                }
            }
        }
        scores.clear();scores.putAll(nextScores);playerKills.clear();playerKills.putAll(nextPlayers);fatigue.clear();fatigue.putAll(nextFatigue);
        totalKills=nextTotal;battleEvents.put(event.sourceId(),event);return true;
    }

    private static boolean matches(BattleReservation reservation,BattleEvent event) {
        if(!reservation.sourceId().equals(event.sourceId()) || reservation.sequence()!=event.sequence()
                || !reservation.operationId().equals(event.operationId()) || reservation.warStartedAt()!=event.warStartedAt()
                || reservation.happenedAt()!=event.happenedAt() || !reservation.rates().equals(event.rates())
                || reservation.effects().size()!=event.effects().size())return false;
        var byPlayer=new LinkedHashMap<String,ReservedBattleEffect>();
        reservation.effects().forEach(e->byPlayer.put(e.member().playerId(),e));
        for(var effect:event.effects()) {
            var prior=byPlayer.get(effect.impact().playerId());if(prior==null)return false;
            var member=prior.member();
            if(!Objects.equals(member.nationId(),effect.impact().nationId()) || member.kills()!=effect.impact().kills()
                    || prior.participant()!=effect.participant())return false;
        }
        return true;
    }

    /**
     * 落盘用的完整快照：除 {@code rules} 之外，{@link #restore} 要吃的每一项都在这里。
     *
     * <p><b>为什么已有的 {@link #snapshot()} 不够</b>：那份只回积分明细，是给面板中途查询用的。
     * 重建一块板还必须知道 phase、关卡归属、王城持有者、<b>当前这段占领的起点</b>、疲劳表、
     * 已领取名单、全服击杀数。少带任何一项的表现都不是报错，而是<b>复活出一个假状态</b>：
     * <ul>
     *   <li>少 {@code capitalHeldSince}：同一段占领会被重新累积一遍（占领分翻倍）；</li>
     *   <li>少 {@code goalClaimed}：验收 10 的「每人只领一次」变成「重启就能再领一次」——那是刷金入口；</li>
     *   <li>少 {@code fatigue}：验收 7 的疲劳上限每次重启清零，「逼迫联盟调度」这条设计当场作废；</li>
     *   <li>少 {@code phase}：一场已结算的仗会被当成还在打，而 {@link #settle} 会再结算一次。</li>
     *   <li>少 {@code siegeStartedAt}：新围城会退回宣战锚点，筹备久了就变成零秒战。</li>
     *   <li>少 {@code preparationExpiresAt}：新筹备会退回旧90分钟或永久占住单场名额；</li>
     *   <li>少 {@code abandonedWithoutSiege}：作废战事会被误当正常结算并发赛季分。</li>
      *   <li>少 {@code seasonAwardPlan}：故障恢复会按重试时的配置、名单或昵称重算，导致同一回执载荷冲突。</li>
      *   <li>少 {@code seasonAwardedAt}：已发完的战事会被误认为待恢复；赛季榜作用域回执仍能防止双加，但会重复走流程。</li>
     * </ul>
     *
     * <p><b>{@code rules} 刻意不进快照</b>，与 {@code Nation.Snapshot} 同一条理由：规则来自配置表且会热更，
     * 把某一次的值冻进存档，症状是改了 {@code global} 的 WAR_* 那几行对已有战事不生效且不报错。
     * 所以重建必须现取规则 —— 见 {@code WarRulesAssembler}。
     *
     * <p><b>{@code initiatorNationId} 与 {@code targetNationId} 都是战事事实，必须进快照</b>：
     * 旧档缺 {@code targetNationId} 时保留 null，不能从参战行序推断目标国。
     * 发起方同样不能结算时推断，因为它们是事实而不是规则，
     * 而结算发发起加成发生在<b>另一次请求</b>里（宣战那次不会发奖）。不带它的表现是
     * "内存板上有、落盘再读回来就没了" —— 于是 dev 上一切正常、生产上发起方永远领不到加成。
     *
     * <p><b>为什么这里用 {@code List<NationRow>} 而不是内部的 {@code Map<String, long[]>}</b>：
     * 落盘形状只允许用<b>已经在 Mongo 那边验证过</b>的容器（List、Map&lt;String,Long&gt;、嵌套 record），
     * 原始类型数组进档在本仓没有先例，而这类转换问题只在真 Mongo 上炸、单测在内存实现上全绿
     * （同族前例：投影打在 record 文档上抛 {@code avatarId must not be null}）。
     * 顺带把「行序」变成显式的：{@link #settle} 的平分判定依赖遍历顺序，List 比 map 更诚实。
     */

    public record Snapshot(long startedAt, Phase phase, String initiatorNationId, String targetNationId,
                           List<NationRow> nations,
                           String capitalHolder, long capitalHeldSince,
                           Map<String, Long> fatigue, Map<String, Long> playerKills,
                           List<String> goalClaimed, long totalKills,
                           List<MarchFatigueReceipt> marchFatigueReceipts, Long siegeStartedAt,
                           Long preparationExpiresAt, Boolean abandonedWithoutSiege,List<BattleEvent> battleEvents,
                           List<BattleReservation> pendingBattleReservations,
                           /* 真正结算时刻；旧快照缺失时保持 null，不猜结算赛季 */
                           Long settledAt,
                           /* 赛季分投递完成时刻；旧快照缺失时保持 null，触发幂等恢复 */
                           Long seasonAwardedAt, WarAwardPlan seasonAwardPlan) {

        /** 旧19字段快照：计划后加；缺失按「尚未定格」处理，保留恢复机会。 */
        public Snapshot(long startedAt, Phase phase, String initiatorNationId, String targetNationId,
                        List<NationRow> nations, String capitalHolder, long capitalHeldSince,
                        Map<String, Long> fatigue, Map<String, Long> playerKills, List<String> goalClaimed,
                        long totalKills, List<MarchFatigueReceipt> marchFatigueReceipts, Long siegeStartedAt,
                        Long preparationExpiresAt, Boolean abandonedWithoutSiege, List<BattleEvent> battleEvents,
                        List<BattleReservation> pendingBattleReservations, Long settledAt, Long seasonAwardedAt) {
            this(startedAt, phase, initiatorNationId, targetNationId, nations, capitalHolder, capitalHeldSince,
                    fatigue, playerKills, goalClaimed, totalKills, marchFatigueReceipts, siegeStartedAt,
                    preparationExpiresAt, abandonedWithoutSiege, battleEvents, pendingBattleReservations,
                    settledAt, seasonAwardedAt, null);
        }

        /** 旧18字段快照：结算时刻之外也缺投递标记与计划；按未投递/未定格恢复。 */
        public Snapshot(long startedAt, Phase phase, String initiatorNationId, String targetNationId,
                        List<NationRow> nations, String capitalHolder, long capitalHeldSince,
                        Map<String, Long> fatigue, Map<String, Long> playerKills, List<String> goalClaimed,
                        long totalKills, List<MarchFatigueReceipt> marchFatigueReceipts, Long siegeStartedAt,
                        Long preparationExpiresAt, Boolean abandonedWithoutSiege, List<BattleEvent> battleEvents,
                        List<BattleReservation> pendingBattleReservations, Long settledAt) {
            this(startedAt, phase, initiatorNationId, targetNationId, nations, capitalHolder, capitalHeldSince,
                    fatigue, playerKills, goalClaimed, totalKills, marchFatigueReceipts, siegeStartedAt,
                    preparationExpiresAt, abandonedWithoutSiege, battleEvents, pendingBattleReservations,
                    settledAt, null);
        }

        /** 旧17字段快照：结算时刻是后加的，缺它就当「没留下结账凭证」，读时兼容、不回写。 */
        public Snapshot(long startedAt, Phase phase, String initiatorNationId, String targetNationId,
                        List<NationRow> nations, String capitalHolder, long capitalHeldSince,
                        Map<String, Long> fatigue, Map<String, Long> playerKills, List<String> goalClaimed,
                        long totalKills, List<MarchFatigueReceipt> marchFatigueReceipts, Long siegeStartedAt,
                        Long preparationExpiresAt, Boolean abandonedWithoutSiege, List<BattleEvent> battleEvents,
                        List<BattleReservation> pendingBattleReservations) {
            this(startedAt, phase, initiatorNationId, targetNationId, nations, capitalHolder, capitalHeldSince,
                    fatigue, playerKills, goalClaimed, totalKills, marchFatigueReceipts, siegeStartedAt,
                    preparationExpiresAt, abandonedWithoutSiege, battleEvents, pendingBattleReservations,
                    null, null);
        }

        /** 旧战略回执快照：没有闭战预留，读时兼容，不迁移回写。 */
        public Snapshot(long startedAt,Phase phase,String initiatorNationId,List<NationRow> nations,
                        String capitalHolder,long capitalHeldSince,Map<String,Long> fatigue,Map<String,Long> playerKills,
                        List<String> goalClaimed,long totalKills,List<MarchFatigueReceipt> marchFatigueReceipts,Long siegeStartedAt,
                        Long preparationExpiresAt,Boolean abandonedWithoutSiege,List<BattleEvent> battleEvents) {
            this(startedAt,phase,initiatorNationId,null,nations,capitalHolder,capitalHeldSince,fatigue,playerKills,goalClaimed,
                    totalKills,marchFatigueReceipts,siegeStartedAt,preparationExpiresAt,abandonedWithoutSiege,battleEvents,List.of(),
                    null,null);
        }

        /** 旧战略回执快照：没有闭战预留；缺 targetNationId 时保留历史未知，不推断参战顺序。 */
        public Snapshot(long startedAt,Phase phase,String initiatorNationId,String targetNationId,List<NationRow> nations,
                        String capitalHolder,long capitalHeldSince,Map<String,Long> fatigue,Map<String,Long> playerKills,
                        List<String> goalClaimed,long totalKills,List<MarchFatigueReceipt> marchFatigueReceipts,Long siegeStartedAt,
                        Long preparationExpiresAt,Boolean abandonedWithoutSiege,List<BattleEvent> battleEvents) {
            this(startedAt,phase,initiatorNationId,targetNationId,nations,capitalHolder,capitalHeldSince,fatigue,playerKills,goalClaimed,
                    totalKills,marchFatigueReceipts,siegeStartedAt,preparationExpiresAt,abandonedWithoutSiege,battleEvents,List.of(),
                    null,null);
        }

        /** 旧14字段快照：没有战略战斗回执，读时兼容，不迁移回写。 */
        public Snapshot(long startedAt,Phase phase,String initiatorNationId,List<NationRow> nations,
                        String capitalHolder,long capitalHeldSince,Map<String,Long> fatigue,Map<String,Long> playerKills,
                        List<String> goalClaimed,long totalKills,List<MarchFatigueReceipt> marchFatigueReceipts,Long siegeStartedAt,
                        Long preparationExpiresAt,Boolean abandonedWithoutSiege) {
            this(startedAt,phase,initiatorNationId,null,nations,capitalHolder,capitalHeldSince,fatigue,playerKills,goalClaimed,
                    totalKills,marchFatigueReceipts,siegeStartedAt,preparationExpiresAt,abandonedWithoutSiege,List.of(),List.of(),
                    null,null);
        }

        public Snapshot(long startedAt, Phase phase, String initiatorNationId,
                        List<NationRow> nations, String capitalHolder, long capitalHeldSince,
                        Map<String, Long> fatigue, Map<String, Long> playerKills,
                        List<String> goalClaimed, long totalKills,
                        List<MarchFatigueReceipt> marchFatigueReceipts, Long siegeStartedAt) {
            this(startedAt, phase, initiatorNationId, nations, capitalHolder, capitalHeldSince,
                    fatigue, playerKills, goalClaimed, totalKills, marchFatigueReceipts,
                    siegeStartedAt, null, false);
        }

        /** 旧快照形状：缺围城起点时按原宣战计时兼容，不悄悄延长既有战事。 */
        public Snapshot(long startedAt, Phase phase, String initiatorNationId,
                        List<NationRow> nations, String capitalHolder, long capitalHeldSince,
                        Map<String, Long> fatigue, Map<String, Long> playerKills,
                        List<String> goalClaimed, long totalKills,
                        List<MarchFatigueReceipt> marchFatigueReceipts) {
            this(startedAt, phase, initiatorNationId, nations, capitalHolder, capitalHeldSince,
                    fatigue, playerKills, goalClaimed, totalKills, marchFatigueReceipts, null);
        }

        public Snapshot {
            if (phase == null) {
                throw new IllegalArgumentException("phase 不得为 null：没有 phase 就不知道该不该继续记分");
            }
            if (targetNationId != null && targetNationId.isBlank()) {
                throw new IllegalArgumentException("targetNationId 不得为空白");
            }
            abandonedWithoutSiege = Boolean.TRUE.equals(abandonedWithoutSiege);
            if (seasonAwardPlan != null && (phase != Phase.SETTLED || abandonedWithoutSiege)) {
                throw new IllegalArgumentException("赛季分计划只能附在真正结算的战事上");
            }
            if (seasonAwardPlan != null && seasonAwardPlan.warStartedAt() != startedAt) {
                throw new IllegalArgumentException("存档国战奖分计划与战事 startedAt 不匹配");
            }
            nations = List.copyOf(nations == null ? List.of() : nations);
            fatigue = Collections.unmodifiableMap(new LinkedHashMap<>(
                    fatigue == null ? Map.of() : fatigue));
            playerKills = Collections.unmodifiableMap(new LinkedHashMap<>(
                    playerKills == null ? Map.of() : playerKills));
            goalClaimed = List.copyOf(goalClaimed == null ? List.of() : goalClaimed);
            marchFatigueReceipts = List.copyOf(
                    marchFatigueReceipts == null ? List.of() : marchFatigueReceipts);
            battleEvents=List.copyOf(battleEvents==null?List.of():battleEvents);
            pendingBattleReservations=List.copyOf(pendingBattleReservations==null?List.of():pendingBattleReservations);
            var sources=new LinkedHashSet<String>();var operations=new LinkedHashSet<String>();
            for(var reservation:pendingBattleReservations) {
                if(reservation==null || reservation.warStartedAt()!=startedAt || !sources.add(reservation.sourceId())
                        || !operations.add(reservation.operationId()))throw new IllegalArgumentException("存档原COMBAT闭战预留身份重复或不属于本战事");
            }
        }
    }

    /**
     * 快照里一个参战方的那一行：积分三项 + 它已占领的关卡。
     *
     * <p>关卡用 {@code List} 而不是 {@code Set}：落盘要保序，而「这座关卡归谁」本来就是排他的
     * （见 {@link #captureGate}），重复关卡是脏数据而不是另一种状态。
     */
    public record NationRow(String nationId, Score score, List<String> gates) {

        public NationRow {
            if (nationId == null || nationId.isBlank()) {
                throw new IllegalArgumentException("nationId 不得为空：空 id 的参战行谁都查不到");
            }
            if (score == null) {
                throw new IllegalArgumentException("score 不得为 null：少一份积分就没有那一方的名次");
            }
            gates = List.copyOf(gates == null ? List.of() : gates);
        }
    }

    /** 完整快照（落盘用）。与 {@link #snapshot()} 那份积分明细不是一件事，理由见 {@link Snapshot}。 */
    public Snapshot toSnapshot() {
        List<NationRow> rows = new ArrayList<>(scores.size());
        for (Map.Entry<String, long[]> entry : scores.entrySet()) {
            long[] parts = entry.getValue();
            Set<String> held = gates.get(entry.getKey());
            rows.add(new NationRow(entry.getKey(),
                    new Score(parts[0], parts[1], parts[2]),
                    held == null ? List.of() : List.copyOf(held)));
        }
        return new Snapshot(startedAt, phase, initiatorNationId, targetNationId, rows, capitalHolder, capitalHeldSince,
                new LinkedHashMap<>(fatigue), new LinkedHashMap<>(playerKills),
                List.copyOf(goalClaimed), totalKills, List.copyOf(marchFatigueReceipts.values()), siegeStartedAt,
                preparationExpiresAt, abandonedWithoutSiege,List.copyOf(battleEvents.values()),List.copyOf(pendingBattleReservations.values()),
                settledAt, seasonAwardedAt, seasonAwardPlan);
    }

    /**
     * 由完整快照重建。
     *
     * @param rules 当前配置下的国战规则。<b>必须由调用方注入</b>：它不进快照（理由见 {@link Snapshot}），
     *              没有它就连「还剩多少秒」「还能不能再行军」都算不出来
     */
    public static WarScoreBoard fromSnapshot(Snapshot snapshot, Rules rules) {
        if (snapshot == null) {
            throw new IllegalArgumentException("快照不得为 null：没有快照就没有重建");
        }
        Map<String, long[]> scoreMap = new LinkedHashMap<>();
        Map<String, Set<String>> gateMap = new LinkedHashMap<>();
        for (NationRow row : snapshot.nations()) {
            Score score = row.score();
            scoreMap.put(row.nationId(),
                    new long[]{score.occupyScore(), score.killScore(), score.buildingScore()});
            gateMap.put(row.nationId(), new LinkedHashSet<>(row.gates()));
        }
        WarScoreBoard board = restore(rules, snapshot.startedAt(), snapshot.phase(),
                snapshot.initiatorNationId(), snapshot.targetNationId(), scoreMap, gateMap,
                snapshot.capitalHolder(), snapshot.capitalHeldSince(), snapshot.fatigue(),
                snapshot.playerKills(), new LinkedHashSet<>(snapshot.goalClaimed()),
                snapshot.totalKills(), snapshot.preparationExpiresAt());
        board.siegeStartedAt = snapshot.siegeStartedAt();
        board.abandonedWithoutSiege = snapshot.abandonedWithoutSiege();
        // 结算时刻只在「围城打完」那一支有值；作废档缺它是正确的，不是丢字段
        board.settledAt = snapshot.settledAt();
        // 投递标记缺它就当「没投递过」：旧档读出来能发一次，而赛季榜那侧的作用域回执挡住重发
        board.seasonAwardedAt = snapshot.seasonAwardedAt();
        board.seasonAwardPlan = snapshot.seasonAwardPlan();
        for (MarchFatigueReceipt receipt : snapshot.marchFatigueReceipts()) {
            MarchFatigueReceipt previous = board.marchFatigueReceipts.putIfAbsent(receipt.marchId(), receipt);
            if (previous != null && !previous.equals(receipt)) {
                throw new IllegalArgumentException("存档中同一 March ID 有相互冲突的疲劳回执");
            }
        }
        for(var event:snapshot.battleEvents()) {
            if(event.warStartedAt()!=snapshot.startedAt() || board.battleEvents.putIfAbsent(event.sourceId(),event)!=null)
                throw new IllegalArgumentException("存档原战斗回执战事不匹配或目标来源重复");
        }
        for(var reservation:snapshot.pendingBattleReservations()) {
            if(board.pendingBattleReservations.putIfAbsent(reservation.sourceId(),reservation)!=null
                    || board.pendingBattleReservations.values().stream().filter(r->r.operationId().equals(reservation.operationId())).count()>1)
                throw new IllegalArgumentException("存档原COMBAT闭战预留来源或操作重复");
        }
        return board;
    }

    /** 供仓储重建。 */
    public static WarScoreBoard restore(Rules rules, long startedAt, Phase phase,
                                        String initiatorNationId,
                                        Map<String, long[]> scores, Map<String, Set<String>> gates,
                                        String capitalHolder, long capitalHeldSince,
                                        Map<String, Long> fatigue, Map<String, Long> playerKills,
                                        Set<String> goalClaimed, long totalKills) {
        return restore(rules, startedAt, phase, initiatorNationId, null, scores, gates,
                capitalHolder, capitalHeldSince, fatigue, playerKills, goalClaimed, totalKills, null);
    }

    private static WarScoreBoard restore(Rules rules, long startedAt, Phase phase,
                                         String initiatorNationId,
                                         String targetNationId,
                                         Map<String, long[]> scores, Map<String, Set<String>> gates,
                                         String capitalHolder, long capitalHeldSince,
                                         Map<String, Long> fatigue, Map<String, Long> playerKills,
                                         Set<String> goalClaimed, long totalKills,
                                         Long preparationExpiresAt) {
        WarScoreBoard board = new WarScoreBoard(rules, startedAt, initiatorNationId, targetNationId, preparationExpiresAt);
        board.phase = phase;
        // 逐份 clone 数组：传进来的那份 map 常常就是调用方手里的活对象，共享数组等于读返回别名
        for (Map.Entry<String, long[]> entry : scores.entrySet()) {
            board.scores.put(entry.getKey(), entry.getValue().clone());
        }
        for (Map.Entry<String, Set<String>> entry : gates.entrySet()) {
            board.gates.put(entry.getKey(), new LinkedHashSet<>(entry.getValue()));
        }
        board.capitalHolder = capitalHolder;
        board.capitalHeldSince = capitalHeldSince;
        board.fatigue.putAll(fatigue);
        board.playerKills.putAll(playerKills);
        board.goalClaimed.addAll(goalClaimed);
        board.totalKills = totalKills;
        return board;
    }
}
