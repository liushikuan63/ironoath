package com.ironoath.core.pay;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 职责：支付订单生命周期 —— 下单、回调幂等、发货失败进补单队列（B15 §2，验收 1/2/3）。
 * 依赖：无（纯 Java，零框架）。
 *
 * <p><b>金额一律用「分」的 long</b>（禁止项：不要用 double 表示金额）。
 * 0.1 + 0.2 != 0.3 这件事在支付上是致命的：一次对账差一分钱，
 * 财务就无法证明账是平的，而「无法证明账是平的」在监管口径上等同于账不平。
 * 用 BigDecimal 也可以，但 long 分更快且没有精度陷阱 —— 本项目的定点数纪律（×10000）
 * 已经是同一套思路，金额不必再引入第二种数值类型。
 *
 * <p><b>回调幂等用 orderId 做唯一键</b>（验收 2、禁止项写了两遍）。
 * 微信的回调会在超时后重试，同一个订单收到 3 次回调是常态而不是异常；
 * 没有幂等的话就是发三次货，而那是可以直接套现的漏洞。
 *
 * <p><b>回调里不做重逻辑</b>（禁止项：快速落库后异步发货，避免微信回调超时重试）。
 * 所以本类把「确认支付」与「发放奖励」拆成两步：
 * {@link #confirmCallback} 只做状态迁移与落库，{@link #fulfill} 才发货，
 * 而发货失败进补单队列（验收 3）而不是让回调失败 ——
 * 回调失败会触发微信重试，重试又会撞上幂等键，于是订单永远停在「已支付未发货」。
 *
 * <p><b>四条支付路径都有明确终态</b>（验收 1）：
 * 断网 → PENDING（可由客户端主动查询或等回调）；
 * 支付取消 → CANCELLED（不进补单队列，因为根本没有支付发生）；
 * 下单了一直没付 → 超过 PAY_ORDER_TTL_HOURS 由读路径惰性作废，同样转 CANCELLED；
 * 支付成功但发货失败 → PAID + 补单队列（钱收了就必须发货，这是负债）。
 *
 * <p><b>「已作废」不等于「永远不收货」</b>：本类判重复回调的闸门是
 * <b>这笔订单有没有确认过收款</b>，不是「当前状态是不是 PENDING」。
 * 因为 pay.schema.json 写明 orderId 是幂等唯一键的理由正是
 * 「取消后重新支付会产生新的 transactionId，而那是同一笔订单」—— 所以
 * 「一条验签通过、带交易号的成功回调打到一单已作废的订单上」是<b>正常业务</b>，不是攻击。
 * 两种错法的后果也不对称：错在重开，最多是重复发货，而那已经被闸门挡住；
 * 错在不收，是「玩家付了钱什么都没拿到」，追不回来。
 * 所以过期只关生产侧的账（不再等这笔钱、订单表不被僵尸撑大），不关渠道侧的账。
 */
public final class PayOrder {

    /** 订单状态。 */
    public enum Status {
        /** 已下单，等待支付结果 */
        PENDING,
        /** 支付成功且已发货。唯一的良好终态 */
        SUCCESS,
        /** 支付成功但发货失败，已进补单队列。<b>这是一笔负债</b>：钱收了货没发 */
        PAID_UNFULFILLED,
        /**
         * 没有支付发生，订单关闭：玩家取消、或超过 PAY_ORDER_TTL_HOURS 未付而作废。
         * 不进补单队列 —— 没有支付就没有发货义务。
         * <b>但它不是不可逆的终态</b>：一条验签通过的成功回调可以把它重开（见类注释）。
         */
        CANCELLED,
        /** 支付平台明确拒绝（签名错误、订单不存在等） */
        FAILED
    }

    /**
     * "钱已经收到"的两个状态 —— <b>唯一的一份定义</b>。
     *
     * <p>领域侧的 {@link #paymentConfirmed()} 与存储侧按状态过滤的查询都必须用它：
     * 月度付费限额、负债总额这类查询如果在 Java 侧另抄一遍状态名，
     * 将来加一个"部分退款"之类的状态时，一侧改了另一侧没改，
     * 症状不是报错而是"玩家这个月的额度算少了" —— 那是要拿账单对质的数。
     */
    public static final java.util.EnumSet<Status> CONFIRMED_STATUSES =
            java.util.EnumSet.of(Status.SUCCESS, Status.PAID_UNFULFILLED);

    /** 给存储层查询用的状态名列表（Mongo 存的是 {@code name()}）。 */
    public static final List<String> CONFIRMED_STATUS_NAMES =
            List.copyOf(CONFIRMED_STATUSES).stream().map(Enum::name).toList();

    /** 创建订单时锁定的渠道参数；GameItem signData 的数量/单价由本订单行重建。 */
    public record Quote(String mode, String offerId, String env, String currencyType, String signature,
                        String outTradeNo, String zoneId, String platform) {
        /** 老订单快照与不带渠道映射的历史测试仍可读取；新建订单必须显式带 outTradeNo。 */
        public Quote(String mode,String offerId,String env,String currencyType,String signature) {
            this(mode,offerId,env,currencyType,signature,null,"1","android");
        }
        /** Existing persisted quotes predate the optional GameItem zone/platform fields. */
        public Quote(String mode,String offerId,String env,String currencyType,String signature,String outTradeNo) {
            this(mode,offerId,env,currencyType,signature,outTradeNo,"1","android");
        }
        public Quote {
            if (mode == null || mode.isBlank() || offerId == null || offerId.isBlank()
                    || env == null || env.isBlank() || currencyType == null || currencyType.isBlank()) {
                throw new IllegalArgumentException("支付报价的渠道字段不得为空");
            }
            if(zoneId==null || zoneId.isBlank()) zoneId="1";
            if(platform==null || platform.isBlank()) platform="android";
            if(outTradeNo!=null && !outTradeNo.matches("[0-9a-f]{32}"))
                throw new IllegalArgumentException("米大师outTradeNo必须是32位小写十六进制订单映射");
        }
    }

    /**
     * 一笔支付的商品与锁价。
     * @param productId 商品 id（shop 表的行 id）
     * @param unitPriceCents 单价（分），只由服务端配置确定
     * @param heroChoice 玩家自己选择的武将；发货可延迟，故必须随单保存
     * @param quote 创建时的渠道参数；旧订单快照可为 null
     */
    public record Line(String productId, int count, long unitPriceCents, long createdAt,
                       String heroChoice, MonthlyCardTerms cardTerms, Quote quote) {
        public Line(String productId, int count, long unitPriceCents, long createdAt,
                    String heroChoice, MonthlyCardTerms cardTerms) {
            this(productId, count, unitPriceCents, createdAt, heroChoice, cardTerms, null);
        }
        public Line(String productId, int count, long unitPriceCents, long createdAt, String heroChoice) {
            this(productId, count, unitPriceCents, createdAt, heroChoice, null, null);
        }
        public Line {
            if (productId == null || productId.isBlank()) {
                throw new IllegalArgumentException("productId 不得为空");
            }
            if (count < 1) {
                throw new IllegalArgumentException("购买数量必须 >= 1，实际=" + count);
            }
            if (unitPriceCents < 0) {
                throw new IllegalArgumentException("单价不得为负，实际=" + unitPriceCents);
            }
            if (heroChoice != null && heroChoice.isBlank()) {
                // 空串会被发货实现读成"有选择但选了一个不存在的武将"，
                // 或者读成"没选择"——两种读法给出的结果不一样，必须当场拒
                throw new IllegalArgumentException("heroChoice 要么是真武将 id，要么是 null");
            }
        }

        /** 总价（分）。用 long 乘法，不用 double。 */
        public long totalCents() {
            long total = unitPriceCents * count;
            if (count != 0 && total / count != unitPriceCents) {
                throw new ArithmeticException("总价溢出：单价 " + unitPriceCents + " × 数量 " + count
                        + "。溢出后金额会变成负数或一个小得离谱的值，"
                        + "而支付平台会照那个值扣款 —— 这是可以直接套现的漏洞");
            }
            return total;
        }
    }

    /**
     * 一次回调的结果。
     *
     * @param reopened 本单先因未付而关闭、这次回调把它重开。<b>调用方必须把它记下来</b>：
     *                 偶发是正常业务（取消后重付、弱网下迟到的回调），大量出现则说明
     *                 PAY_ORDER_TTL_HOURS 设得比支付时长还短。核心层不记日志，所以只能靠这个标志位传出去
     */
    public record CallbackOutcome(boolean firstTime, Status statusAfter, String reason, boolean reopened) {
    }

    /** 一次发货的结果。 */
    public record FulfillOutcome(boolean delivered, boolean queuedForRetry, String reason) {
    }

    /**
     * 一笔订单实际发出的一项奖励（B19 §一.1「发货结果写进订单，查单端点回放给玩家对账」）。
     *
     * <p>定义在 core 而不是直接用协议的 {@code PayRewardItem}：分层卡口不允许 game-core 看见
     * game-web 的 DTO。字段与协议同名同序，转换只发生在 {@code PayAppService} 一处。
     */
    public record RewardRow(String type, String id, long count) {
        public RewardRow {
            if (type == null || type.isBlank() || id == null || id.isBlank()) {
                throw new IllegalArgumentException("奖励行的 type 与 id 都不得为空");
            }
            if (count <= 0) {
                // 零与负数的"奖励"不是奖励：记进订单之后玩家看到一个 0，只会以为发货发漏了
                throw new IllegalArgumentException("奖励数量必须为正，type=" + type + " id=" + id
                        + " count=" + count);
            }
        }
    }

    private final String orderId;
    private final String playerId;
    private final Line line;
    private Status status;
    private String transactionId;
    /** 回调次数。埋点用：一个订单被回调几十次说明微信侧在超时重试，那是发货太慢的信号 */
    private int callbackCount;
    /** 发货尝试次数。补单队列按它决定还要不要重试 */
    private int fulfillAttempts;
    private long paidAt;
    private long fulfilledAt;
    private String failureReason;
    /** 本次发货实际发出的奖励；空 = 还没发出去（不是"发了一份空奖励"）。 */
    private List<RewardRow> rewards = List.of();
    /** Null belongs to an old order whose partial delivery cannot be inferred safely. */
    private PaidOrderPlan deliveryPlan;

    private PayOrder(String orderId, String playerId, Line line) {
        this.orderId = orderId;
        this.playerId = playerId;
        this.line = line;
        this.status = Status.PENDING;
    }

    /** 下单。 */
    public static PayOrder create(String orderId, String playerId, Line line) {
        if (orderId == null || orderId.isBlank()) {
            throw new IllegalArgumentException("orderId 不得为空：它是回调幂等的唯一键");
        }
        if (playerId == null || playerId.isBlank()) {
            throw new IllegalArgumentException("playerId 不得为空");
        }
        if (line == null) {
            throw new IllegalArgumentException("line 不得为 null");
        }
        return new PayOrder(orderId, playerId, line);
    }

    /**
     * 支付回调（验收 2：同一订单重复回调只发货一次）。
     *
     * <p><b>幂等靠状态机而不是靠一张去重表</b>：闸门是「这笔订单确认过收款没有」，
     * 而「已确认收款」恰好就是 PAID_UNFULFILLED 与 SUCCESS 两个状态 —— 没有任何迁移能把它们
     * 退回未确认，所以这两个状态本身就是确认过的记录，不需要第二份真相。
     * 用去重表的话，表与订单状态会各自漂移；用「状态是不是 PENDING」做闸门的话，
     * 会把先作废后付款的单子静默丢掉（见类注释）。
     *
     * @param transactionId 支付平台的交易号。落库但不参与幂等判定 ——
     *                      微信重试时可能带不同的 transactionId，用它做键就挡不住重复
     * @param success       支付平台是否确认收款成功
     */
    public CallbackOutcome confirmCallback(String transactionId, boolean success, long now) {
        callbackCount++;
        if (paymentConfirmed()) {
            // 重复回调：照实返回「不是第一次」，不改动任何状态。
            // 抛错会让微信继续重试（它把非 2xx 当成失败），而重复回调本身不是错误
            return new CallbackOutcome(false, status, "订单已处于 " + status + "，本次回调被忽略", false);
        }
        if (!success) {
            // 只有还在等的订单需要被告知「没收到钱」。已经作废的订单本来就按没收钱处理，
            // 把它改成 FAILED 会让取消与渠道拒付两种关闭原因在账上混成一谈
            if (status != Status.PENDING) {
                return new CallbackOutcome(false, status, "订单已处于 " + status + "，本次回调被忽略", false);
            }
            status = Status.FAILED;
            failureReason = "支付平台未确认收款";
            return new CallbackOutcome(true, status, failureReason, false);
        }
        if (transactionId == null || transactionId.isBlank()) {
            // 收款成功却没有交易号：这是签名或数据被篡改的信号，宁可停在 PENDING 也不发货。
            // 停在 PENDING 的后果是玩家付了钱没拿到货，但那可以靠补单与客服解决；
            // 发货的后果是无法追回。已作废的订单同样不重开：没有交易号就没有可追讨的凭据
            String why = "回调缺少 transactionId，拒绝发货";
            if (status == Status.PENDING) {
                failureReason = why;
            }
            return new CallbackOutcome(false, status, why, false);
        }
        // 走到这里：渠道确认扣款 + 有交易号。作废过的订单照样重开 —— 钱是实的
        boolean reopened = status != Status.PENDING;
        this.transactionId = transactionId;
        this.paidAt = now;
        this.failureReason = null;
        // 先落「已支付未发货」，再由 fulfill 发货：回调里不做重逻辑（禁止项），
        // 否则微信回调超时会重试，重试又撞上幂等键，订单永远停在已支付未发货
        status = Status.PAID_UNFULFILLED;
        return new CallbackOutcome(true, status,
                reopened ? "订单关闭后又收到确认收款回调，已重新确认收款" : "支付已确认，等待发货",
                reopened);
    }

    /**
     * 这笔订单是否已确认过收款 —— 回调幂等的唯一判据。
     *
     * <p>刻意不新增一个布尔字段：PAID_UNFULFILLED 与 SUCCESS 只能由「确认收款」进入，
     * 也进不去别的状态，所以状态本身就带了这份信息。再加一个字段就是两份真相，
     * 而支付域最怕的正是这两份真相在某次改动后开始漂移。
     */
    public boolean paymentConfirmed() {
        return CONFIRMED_STATUSES.contains(status);
    }

    /**
     * 玩家取消支付（验收 1 的第二条路径）。
     *
     * <p>取消不进补单队列：没有支付发生就没有发货义务。
     * 把取消也塞进补单队列的话，队列里会全是永远不会成功的单子，
     * 而运维看到的就是「补单队列一直在涨」。
     */
    public CallbackOutcome cancel(long now) {
        if (status != Status.PENDING) {
            return new CallbackOutcome(false, status, "订单已处于 " + status + "，不能取消", false);
        }
        status = Status.CANCELLED;
        // 不写 paidAt：它是「支付完成时刻」，而取消根本没有支付。
        // 把关闭时刻塞进这个字段，对账时 paidAt != 0 就会看成「钱进来了」，
        // 而本类判幂等的依据正是「有没有一次真实的收款确认」
        failureReason = "玩家取消支付";
        return new CallbackOutcome(true, status, failureReason, false);
    }

    /**
     * 未支付订单超时作废（global.PAY_ORDER_TTL_HOURS，B15 §2）。
     *
     * <p><b>过期是转 CANCELLED，不是删除记录</b>：删掉之后迟到的回调会在订单表里查不到这一单，
     * 而那条路径记的是「伪造回调，需人工核查」的 ERROR —— 一次完全正常的弱网迟到回调
     * 会被伪装成一次攻击，然后没人再去追那笔钱。
     *
     * <p>由读路径惰性调用（与战报清理、行军到期同一套纪律，B00 陷阱 2：服务端不跑定时器）。
     *
     * @param ttlMillis 未支付订单的存活时长；<= 0 表示永不过期 —— 把 TTL 配成 0
     *                  的实际效果是「刚下的单在下一次任意请求里就作废」，那是配置写错而不是产品意图，
     *                  所以不照字面执行
     * @return firstTime=true 表示本次真的把这一单关掉了
     */
    public CallbackOutcome expireIfUnpaid(long ttlMillis, long now) {
        if (status != Status.PENDING) {
            return new CallbackOutcome(false, status,
                    paymentConfirmed() ? "已确认收款的订单不会因为超时而作废" : "订单已处于 " + status, false);
        }
        if (ttlMillis <= 0L || now - line.createdAt() < ttlMillis) {
            return new CallbackOutcome(false, status, "未到过期时间", false);
        }
        status = Status.CANCELLED;
        failureReason = "超过 PAY_ORDER_TTL_HOURS 未支付，订单作废";
        return new CallbackOutcome(true, status, failureReason, false);
    }

    /**
     * 发货（验收 3：发货失败进补单队列，重试后成功发货）。
     *
     * @param deliver 实际发货动作。<b>由调用方注入</b>（走 B04 的 RewardGrantor），
     *                本类不知道奖励系统长什么样 —— 那是分层要求，也让本类可以在单测里
     *                模拟「第一次失败、第二次成功」
     * @return 发货结果。失败时订单留在 PAID_UNFULFILLED，由补单队列重试
     */
    public FulfillOutcome fulfill(java.util.function.Supplier<Boolean> deliver, int maxAttempts, long now) {
        if (status == Status.SUCCESS) {
            return new FulfillOutcome(false, false, "已发货，重复调用被忽略");
        }
        if (status != Status.PAID_UNFULFILLED) {
            return new FulfillOutcome(false, false, "订单状态 " + status + " 不允许发货：只有已支付未发货的订单能发");
        }
        if (deliver == null) {
            throw new IllegalArgumentException("deliver 不得为 null");
        }
        if (maxAttempts < 1) {
            throw new IllegalArgumentException("maxAttempts 必须 >= 1，实际=" + maxAttempts);
        }
        fulfillAttempts++;
        boolean ok;
        try {
            ok = Boolean.TRUE.equals(deliver.get());
        } catch (RuntimeException e) {
            ok = false;
            failureReason = "发货抛异常：" + e.getMessage();
        }
        if (ok) {
            status = Status.SUCCESS;
            fulfilledAt = now;
            failureReason = null;
            return new FulfillOutcome(true, false, "发货成功");
        }
        boolean retry = fulfillAttempts < maxAttempts;
        if (failureReason == null) {
            failureReason = "发货返回失败";
        }
        // 失败也留在 PAID_UNFULFILLED：钱已经收了，这笔负债不能因为发货失败就消失。
        // 把它改成 FAILED 会让对账时看不出「这笔钱到底收没收到」
        return new FulfillOutcome(false, retry,
                retry ? "发货失败，已进补单队列（第 " + fulfillAttempts + " 次）"
                        : "发货失败且已达最大重试次数（" + maxAttempts + "），需人工介入");
    }

    /** 是否需要补单重试。 */
    public boolean needsRetry() {
        return status == Status.PAID_UNFULFILLED;
    }

    /**
     * 记下这次发货发出了什么（B19 §一.1 统一纪律最后一条）。
     *
     * <p><b>只准写一次，第二次直接抛</b>：这一份清单是玩家对账「我付了钱拿到什么」的依据，
     * 也是补单判断「这单到底发过没有」的依据。允许覆盖的话，症状是一条订单先后显示两套奖励，
     * 而客服拿到的截图与数据库里的都对不上。
     *
     * @throws IllegalStateException 订单未确认收款，或清单已经记过
     */
    public void recordRewards(List<RewardRow> granted) {
        if (granted == null || granted.isEmpty()) {
            // 空清单不是"发过货"：记下来之后查单端点会把这一单读成"已结清但什么都没给"，
            // 而补单的回放守卫（rewards 非空即已发过）也会因此失效
            throw new IllegalArgumentException("发货清单不得为空：什么都没发就别记，让订单留在补单队列里");
        }
        if (!paymentConfirmed()) {
            throw new IllegalStateException("订单 " + orderId + " 还没确认收款（状态 " + status
                    + "），不能记下发货结果：记了就等于在账面上承认发过货");
        }
        if (!rewards.isEmpty()) {
            throw new IllegalStateException("订单 " + orderId + " 的发货清单已经记过（" + rewards.size()
                    + " 项），不覆盖：两套奖励清单同时存在时没人能判断哪一套真发出去了");
        }
        this.rewards = List.copyOf(granted);
    }

    /** 本单实际发出的奖励清单；空表示还没发出去。 */
    public List<RewardRow> rewards() {
        return rewards;
    }

    /** Called only for the first successful payment confirmation, before the very same order save. */
    public void acceptDelivery(long now) {
        if (status != Status.PAID_UNFULFILLED)
            throw new IllegalStateException("只有已确认收款的未发货订单可以接受发货");
        if (deliveryPlan == null) deliveryPlan = PaidOrderPlan.accepted(orderId, line.productId(), now);
    }

    public void updateDeliveryPlan(PaidOrderPlan plan) {
        if (status != Status.PAID_UNFULFILLED || deliveryPlan == null)
            throw new IllegalStateException("付费订单必须先持久接受收款身份");
        deliveryPlan.requireEvolution(plan);
        deliveryPlan = plan;
    }

    public PaidOrderPlan deliveryPlan() { return deliveryPlan; }

    public void recordDeliveryFailure(String reason) {
        if (status != Status.PAID_UNFULFILLED || reason == null || reason.isBlank())
            throw new IllegalArgumentException("只有未履行的收款订单可以记录具体发货失败原因");
        failureReason = reason;
    }

    // ---------- 只读访问 ----------

    public String orderId() {
        return orderId;
    }

    public String playerId() {
        return playerId;
    }

    public Line line() {
        return line;
    }

    public Status status() {
        return status;
    }

    public String transactionId() {
        return transactionId;
    }

    public int callbackCount() {
        return callbackCount;
    }

    public int fulfillAttempts() {
        return fulfillAttempts;
    }

    public long paidAt() {
        return paidAt;
    }

    public long fulfilledAt() {
        return fulfilledAt;
    }

    public String failureReason() {
        return failureReason;
    }

    /**
     * 一笔订单的完整状态。
     *
     * <p><b>为什么需要它</b>：内存登记簿把订单对象本身存着，{@code get()} 返回的就是那个实例，
     * 所以"回调改完状态、不写回登记簿"在内存版上看不出来 —— 而换成任何真存储（Mongo/Redis）后，
     * 读出来的是副本，不显式写回就是<b>整笔丢失：钱收了、订单还停在 PENDING、补单队列里查不到</b>。
     * 收口清单 #22 记的那三处就地改写就是这么写的。有了快照，端口可以要求实现"必须写回"，
     * 并且这件事能被测试（见 {@code PayOrderStoreEquivalenceTest}）。
     *
     * @param callbackCount   回调次数：埋点用，一个订单被回调几十次说明渠道在超时重试
     * @param fulfillAttempts 发货尝试次数，补单队列据此决定是否还要重试
     * @param heroChoice      下单时玩家选的武将（B19 起有值；老快照与不带候选的商品为 null）
     * @param rewards         实际发出的奖励清单（B19 起有值；老快照与没发出去的是 null 或空）
     */
    public record Snapshot(String orderId, String playerId, String productId, int count,
                           long unitPriceCents, long createdAt, Status status, String transactionId,
                           int callbackCount, int fulfillAttempts, long paidAt, long fulfilledAt,
                           String failureReason, String heroChoice, List<RewardRow> rewards,
                           MonthlyCardTerms cardTerms, Quote quote, PaidOrderPlan deliveryPlan) {
        public Snapshot(String orderId, String playerId, String productId, int count,
                        long unitPriceCents, long createdAt, Status status, String transactionId,
                        int callbackCount, int fulfillAttempts, long paidAt, long fulfilledAt,
                        String failureReason, String heroChoice, List<RewardRow> rewards,
                        MonthlyCardTerms cardTerms, Quote quote) {
            this(orderId, playerId, productId, count, unitPriceCents, createdAt, status, transactionId,
                    callbackCount, fulfillAttempts, paidAt, fulfilledAt, failureReason, heroChoice, rewards,
                    cardTerms, quote, null);
        }
        public Snapshot(String orderId, String playerId, String productId, int count,
                        long unitPriceCents, long createdAt, Status status, String transactionId,
                        int callbackCount, int fulfillAttempts, long paidAt, long fulfilledAt,
                        String failureReason, String heroChoice, List<RewardRow> rewards, MonthlyCardTerms cardTerms) {
            this(orderId, playerId, productId, count, unitPriceCents, createdAt, status, transactionId,
                    callbackCount, fulfillAttempts, paidAt, fulfilledAt, failureReason, heroChoice, rewards,
                    cardTerms, null);
        }
        public Snapshot(String orderId, String playerId, String productId, int count,
                        long unitPriceCents, long createdAt, Status status, String transactionId,
                        int callbackCount, int fulfillAttempts, long paidAt, long fulfilledAt,
                        String failureReason, String heroChoice, List<RewardRow> rewards) {
            this(orderId, playerId, productId, count, unitPriceCents, createdAt, status, transactionId,
                    callbackCount, fulfillAttempts, paidAt, fulfilledAt, failureReason, heroChoice, rewards, null, null);
        }
    }

    public Snapshot snapshot() {
        return new Snapshot(orderId, playerId, line.productId(), line.count(),
                line.unitPriceCents(), line.createdAt(), status, transactionId, callbackCount,
                fulfillAttempts, paidAt, fulfilledAt, failureReason, line.heroChoice(), rewards,
                line.cardTerms(), line.quote(), deliveryPlan);
    }

    /**
     * 由快照重建订单。
     *
     * <p>走私有构造器而不是 {@link #create}：<code>create</code> 会把状态钉在 PENDING，
     * 而重建必须能还原任意状态（包括 PAID_UNFULFILLED 这笔没清掉的负债）。
     *
     * <p><b>B19 新加的两项按"缺席即没有"读</b>：老快照没有 heroChoice 与 rewards，
     * 读成 null / 空清单才是对的 —— 把缺失当成"有一条空奖励"会让查单端点对老订单说谎。
     */
    public static PayOrder fromSnapshot(Snapshot s) {
        if (s == null) {
            throw new IllegalArgumentException("快照不得为 null：没有快照就没有重建");
        }
        if (s.orderId() == null || s.orderId().isBlank()) {
            throw new IllegalArgumentException("orderId 不得为空：它是回调幂等的唯一键");
        }
        PayOrder order = new PayOrder(s.orderId(), s.playerId(),
                new Line(s.productId(), s.count(), s.unitPriceCents(), s.createdAt(),
                        s.heroChoice(), s.cardTerms(), s.quote()));
        order.status = s.status() == null ? Status.PENDING : s.status();
        order.transactionId = s.transactionId();
        order.callbackCount = s.callbackCount();
        order.fulfillAttempts = s.fulfillAttempts();
        order.paidAt = s.paidAt();
        order.fulfilledAt = s.fulfilledAt();
        order.failureReason = s.failureReason();
        order.rewards = s.rewards() == null ? List.of() : List.copyOf(s.rewards());
        order.deliveryPlan = s.deliveryPlan();
        if (order.deliveryPlan != null && (!order.orderId.equals(order.deliveryPlan.orderId())
                || !order.line.productId().equals(order.deliveryPlan.productId())))
            throw new IllegalArgumentException("订单快照中的发货计划身份不一致");
        return order;
    }

    /**
     * 补单队列：从一批订单里挑出需要重试的。
     *
     * <p><b>分页而不是全量</b>（与 B14 结算同一条纪律）：补单队列在支付平台故障时会瞬间涨到
     * 几千条，一次全量载入并逐条发货会让补单任务本身超时。
     *
     * @param orders 全部订单
     * @param limit  本次最多处理几条
     */
    public static List<PayOrder> retryQueue(List<PayOrder> orders, int limit) {
        if (orders == null) {
            throw new IllegalArgumentException("orders 不得为 null");
        }
        if (limit < 1) {
            throw new IllegalArgumentException("limit 必须 >= 1，实际=" + limit);
        }
        List<PayOrder> out = new ArrayList<>();
        for (PayOrder order : orders) {
            if (order.needsRetry()) {
                out.add(order);
                if (out.size() >= limit) {
                    break;
                }
            }
        }
        return Collections.unmodifiableList(out);
    }

    /**
     * 简单的内存订单表 —— {@link PayOrderStore} 的内存实现，服务于单测与本地开发
     * （与其它 {@code InMemory*Store} 同一身份）。生产用 MongoDB（orderId 唯一索引）。
     */
    public static final class Registry implements PayOrderStore {
        private final Map<String, PayOrder> orders = new LinkedHashMap<>();

        public synchronized PayOrder put(PayOrder order) {
            if (order == null) {
                // 与 MongoPayOrderStore.insert 同一条：原先这里 order.orderId() 直接 NPE，
                // 而换到 Mongo 抛的是带原因的 IllegalArgumentException —— 同一个非法调用两种炸法，
                // 调用方按哪一侧写断言，到另一侧就会吃到意料之外的异常类型
                throw new IllegalArgumentException("订单不得为 null");
            }
            if(orders.containsKey(order.orderId())) {
                throw new IllegalStateException("订单号重复：" + order.orderId()
                        + "。orderId 是回调幂等的唯一键，重复就等于两笔支付共用一个幂等键");
            }
            String outTradeNo=order.line().quote()==null?null:order.line().quote().outTradeNo();
            if(outTradeNo!=null && orders.values().stream().anyMatch(existing->existing.line().quote()!=null
                    && outTradeNo.equals(existing.line().quote().outTradeNo())))
                throw new IllegalStateException("米大师outTradeNo重复："+outTradeNo);
            PayOrder previous = orders.putIfAbsent(order.orderId(), order);
            if (previous != null) {
                throw new IllegalStateException("订单号重复：" + order.orderId()
                        + "。orderId 是回调幂等的唯一键，重复就等于两笔支付共用一个幂等键");
            }
            return order;
        }

        @Override
        public void insert(PayOrder order) {
            put(order);
        }

        /**
         * get 返回活对象，但显式 save 也必须接受从持久快照重建的副本。
         *
         * <p>但调用方<b>必须照样调它</b>：这条写回在内存版是免费的，在真存储版是全部。
         * 少调一次的结果不是报错而是"那笔已付款订单从未被记录"，而唯一能发现它的地方是
         * 跨实现等价测试（{@code PayOrderStoreEquivalenceTest} 会在 Mongo 侧重新读一遍并比对）。
         */
        @Override
        public synchronized void save(PayOrder order) {
            if (order == null) {
                throw new IllegalArgumentException("待保存的订单不得为 null");
            }
            if (!orders.containsKey(order.orderId())) {
                throw new IllegalStateException("订单不存在，无法更新：orderId=" + order.orderId()
                        + "。先 insert 再 save —— 静默插进去会让重复幂等键绕过唯一性检查");
            }
            orders.put(order.orderId(), order);
        }

        @Override
        public synchronized PayOrder get(String orderId) {
            return orders.get(orderId);
        }

        @Override
        public synchronized PayOrder findByOutTradeNo(String outTradeNo) {
            if(outTradeNo==null || outTradeNo.isBlank())return null;
            return orders.values().stream().filter(order->order.line().quote()!=null
                    && outTradeNo.equals(order.line().quote().outTradeNo())).findFirst().orElse(null);
        }

        public synchronized List<PayOrder> all() {
            return Collections.unmodifiableList(new ArrayList<>(orders.values()));
        }

        public synchronized List<PayOrder> retryQueue(int limit) {
            return PayOrder.retryQueue(all(), limit);
        }

        /**
         * 把超时未支付的订单作废，返回关掉的条数。
         *
         * <p>惰性调用（下单、查单、补单队列三个入口都会触发），不跑定时器（B00 陷阱 2）。
         * 与战报清理 {@code purgeExpired} 同一形状：<b>只改状态不删记录</b>，
         * 因为迟到的回调仍然要能在表里找到这一单。
         */
        public synchronized int expireUnpaid(long ttlMillis, long now) {
            int expired = 0;
            for (PayOrder order : orders.values()) {
                if (order.expireIfUnpaid(ttlMillis, now).firstTime()) {
                    expired++;
                }
            }
            return expired;
        }

        /** 未发货的负债总额（分）。对账用：这个数必须最终归零。 */
        public synchronized long unfulfilledCents() {
            long total = 0L;
            for (PayOrder order : orders.values()) {
                if (order.needsRetry()) {
                    total += order.line().totalCents();
                }
            }
            return total;
        }

        /**
         * 未发货的订单笔数。与 {@link #unfulfilledCents()} 共用同一个判据
         * {@code needsRetry()} —— 什么算负债只许有一处定义，否则两个数会各自漂移。
         */
        public synchronized long unfulfilledOrderCount() {
            long count = 0L;
            for (PayOrder order : orders.values()) {
                if (order.needsRetry()) {
                    count++;
                }
            }
            return count;
        }

        /**
         * 月度限额用的"本月已花"。按 {@code paidAt} 而不是 {@code createdAt} 算 ——
         * 月末 23:59 下单、月初 00:01 付掉的这笔，钱是下个月花的，占用下个月的额度。
         */
        @Override
        public synchronized long paidCentsSince(String playerId, long sinceMillis) {
            if (playerId == null || playerId.isBlank()) {
                throw new IllegalArgumentException("playerId 不得为空");
            }
            long total = 0L;
            for (PayOrder order : orders.values()) {
                if (playerId.equals(order.playerId()) && order.paymentConfirmed()
                        && order.paidAt() >= sinceMillis) {
                    total += order.line().totalCents();
                }
            }
            return total;
        }

        public synchronized void clear() {
            orders.clear();
        }
    }
}
