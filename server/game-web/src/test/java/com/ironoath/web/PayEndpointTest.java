package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import com.fasterxml.jackson.databind.JsonNode;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.lock.PlayerLock;
import com.ironoath.core.pay.PayOrder;
import com.ironoath.web.dto.generated.CreateOrderReq;
import com.ironoath.web.dto.generated.OrderStatus;
import com.ironoath.web.dto.generated.OrderStatusResp;
import com.ironoath.web.dto.generated.PayCallbackReq;
import com.ironoath.web.dto.generated.PayRetryReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.ops.OpsTokenGuard;
import com.ironoath.web.service.PayAppService;
import com.ironoath.web.service.PlayerInitService;

/**
 * 职责：B15 支付域的端到端验证 —— 价格表同源、回调幂等（验收 2）、补单队列（验收 3）、验签、订单归属。
 * 依赖：Spring Boot Test + MockMvc；test profile（内存订单登记簿 + 本地验签实现）。
 *
 * <p><b>本类最重要的一条是「重复回调 3 次只发货一次」</b>（B15 验收 2）。
 * 微信在收不到及时响应时会重试，所以重复回调是常态而不是异常；
 * 而回调不幂等的后果是同一笔钱发三份货 —— 那是能直接亏穿一个服的经济漏洞，
 * 且它在功能测试里完全看不出来（手工点一次支付只会收到一次回调）。
 *
 * <p><b>发货本身在本 profile 下永远失败</b>（{@code PayBeansConfig} 的默认实现什么都不发，
 * 把订单推进补单队列），所以这里的断言落在<b>尝试次数</b>而不是「发出了什么」上：
 * 「只发货一次」的可观测形式就是 {@code fulfillAttempts == 1}。
 * 这不是绕过验证 —— 恰恰相反，发货失败正是补单队列（验收 3）需要的那种输入。
 *
 * <p>过期那一组测试没有走 HTTP：<b>没有任何端点能把服务端时钟拨快 25 小时</b>，
 * 而「未支付订单超时作废」这条规则只有跨过时间才看得见，所以它们直接构造服务实例并注入可控时钟。
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@org.springframework.test.context.TestPropertySource(properties = {
        "ironoath.pay.app-key-sandbox=test-only-app-key",
        "ironoath.pay.zone-id=zone-test",
        "ironoath.pay.superapp-signature-secret=test-secret-1234",
        "ironoath.pay.superapp-application-id=test-only-sas-app",
        "ironoath.pay.superapp-backend-config-id-prod=test-production-config",
        "ironoath.pay.superapp-backend-config-id-sandbox=test-sandbox-config"
})
class PayEndpointTest {

    private static final String PLAYER_HEADER = "X-Player-Id";
    /**
     * 发货替身。<b>本类测的是订单的机械正确性（幂等 / 补单 / 负债可见），不是"发了什么货"</b>，
     * 所以它需要一个能按用例要求失败或成功的实现。
     *
     * <p>B19 之前不需要替身：那时生产默认实现就是"什么都不发"，本类一半用例的前提是它必然失败。
     * 真发货实现接上之后那个前提不再由生产代码提供 —— 而"发货失败"这条路径恰恰是补单队列
     * 存在的理由，不能因为桩换掉了就没人测。真实现的用例在 PayEntitlementTest。
     */
    @org.springframework.boot.test.context.TestConfiguration
    static class StubFulfilment {

        @org.springframework.context.annotation.Primary
        @org.springframework.context.annotation.Bean
        StubPlan stubFulfiller() {
            return new StubPlan();
        }
    }

    /** 默认永不成功；{@link #succeedFromAttempt} 改成 1 就是"第一次就发出去"。 */
    static final class StubPlan implements PayAppService.ProductFulfiller {

        private final java.util.concurrent.atomic.AtomicInteger calls =
                new java.util.concurrent.atomic.AtomicInteger();
        private volatile int succeedFromAttempt = Integer.MAX_VALUE;

        void reset() {
            calls.set(0);
            succeedFromAttempt = Integer.MAX_VALUE;
        }

        int calls() {
            return calls.get();
        }

        void succeedFrom(int attempt) {
            succeedFromAttempt = attempt;
        }

        @Override
        public PayAppService.ProductFulfiller.Result deliver(String playerId, String orderId,
                PayOrder.Line line, long now) {
            int attempt = calls.incrementAndGet();
            if (attempt < succeedFromAttempt) {
                return PayAppService.ProductFulfiller.Result.failure(
                        "测试桩：第 " + attempt + " 次故意不发（测的是补单，不是发货内容）");
            }
            return new PayAppService.ProductFulfiller.Result(true,
                    java.util.List.of(new com.ironoath.core.reward.RewardItem(
                            com.ironoath.core.reward.RewardType.RESOURCE, "GOLD", 100L)), null);
        }
    }

    /** 与 {@code application-test.yml} 的 {@code ironoath.ops.token} 一致（OpsEndpointTest 同源）。 */
    private static final String OPS_TOKEN = "test-ops-token";
    private static final long MINUTE = 60_000L;

    @Autowired private MockMvc mockMvc;
    @Autowired private PlayerInitService playerInitService;
    @Autowired private ConfigRegistry configs;
    @Autowired private com.ironoath.web.battlepass.BattlePassService battlePass;
    @Autowired private PayOrder.Registry orders;
    @Autowired private PayAppService.SignatureVerifier verifier;
    @Autowired private PayAppService.ProductFulfiller fulfiller;
    @Autowired private PlayerLock playerLock;
    @Autowired private IdempotencyStore idempotency;
    @Autowired private Environment environment;
    @Autowired private com.ironoath.core.player.PlayerRepository players;
    /** 发货替身：见 {@link StubFulfilment} 为什么必须存在。 */
    @Autowired private StubPlan plan;
    /** 装配层给出的 legacy 政策 —— 与 {@code PayController} / {@code ProductionReadiness} 同一个 bean。 */
    @Autowired private com.ironoath.web.config.PayBeansConfig.LegacyCallbackPolicy legacyCallbackPolicy;
    /** 真 service，供下面「换个 profile 重装同一条端点」的两条用例使用。 */
    @Autowired private PayAppService payments;
    @Autowired private com.ironoath.web.pay.PaidClaimsAppService claims;
    @Autowired private com.ironoath.web.service.MidasGameItemWebhookService gameItemWebhook;

    /** 上下文是全类共享的，替身的计数与开关必须每条用例归零一次。 */
    @BeforeEach
    void resetFulfillmentStub() {
        plan.reset();
    }

    // ---------- 价格表 ----------

    @Test
    @DisplayName("价格表由服务端下发且与配置表同源：客户端内置价格的话，调价必须发版")
    void pricesComeFromTheConfigTable() throws Exception {
        JsonNode data = okData(perform(get("/pay/prices")));

        assertThat(data.get("region").asText()).isNotBlank();
        JsonNode products = data.get("products");
        assertThat(products.size())
                .as("五类在售主力商品（双月卡/基金/首充/战令）+ 三档礼包；旧月卡仅退新售保权益")
                .isEqualTo(8);
        long giftCents = configs.longParam("PRODUCT_GIFT_CENTS");
        int giftRows = 0;
        for (JsonNode product : products) {
            String id = product.get("productId").asText();
            long expected = switch (id) {
                case "monthly_gold_card" -> configs.longParam("PRODUCT_GOLD_MONTHLY_CARD_CENTS");
                case "monthly_material_card" -> configs.longParam("PRODUCT_MATERIAL_MONTHLY_CARD_CENTS");
                case "growth_fund" -> configs.longParam("PRODUCT_GROWTH_FUND_CENTS");
                case "first_charge" -> configs.longParam("PRODUCT_FIRST_CHARGE_CENTS");
                case "battle_pass" -> configs.longParam("PRODUCT_BATTLE_PASS_CENTS");
                // 三档礼包共用一枚参数：§五⑤ 说"与首充同档、不新增价格点"，
                // 而它讲的正是阶梯不许变多 —— 这里就按"三行同一个参数"来钉这句话
                case "gift_stuck_supply", "gift_building_celebration", "gift_defeat_relief" -> {
                    giftRows++;
                    yield giftCents;
                }
                default -> throw new AssertionError("未预期的商品 id: " + id);
            };
            assertThat(product.get("cents").asLong())
                    .as("%s 的价格必须来自 global 表（单位是分，不是元）", id).isEqualTo(expected);
            assertThat(product.get("currency").asText()).isNotBlank();
            JsonNode original = product.get("originalCents");
            assertThat(original == null || original.isNull())
                    .as("没有折扣时不得下发划线价：显示一个等于现价的划线价是价格欺诈的常见形态。"
                            + "序列化可能直接省略 null 字段，所以「缺失」与「JSON null」都算合格")
                    .isTrue();
        }
        assertThat(giftRows)
                .as("三档礼包都要出现在价格表里。少一档的常见原因是 PaidProducts.onSale 把它自己的价格参数"
                        + "校验跳过了（缺参数就跳过），而那种情况下礼包在弹窗里可见、在价格表里查不到 —— "
                        + "玩家点下去就是一笔下不了的单")
                .isEqualTo(3);
    }

    // ---------- 下单 ----------

    @Test
    @DisplayName("下单：GameItem 支付原串锁定服务端商品、数量、单价与平台订单号")
    void orderAmountIsDecidedByTheServer() throws Exception {
        String playerId = newWeChatPlayer();
        JsonNode data = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 2, "hero_sr_01")));

        String orderId = data.get("orderId").asText();
        assertThat(orderId).isNotBlank();
        JsonNode payParams = data.path("payParams");
        String signData = payParams.path("signData").asText();
        assertThat(payParams.path("outTradeNo").asText())
                .as("米大师通道订单号必须显式下发、可重复映射且不超过32字符")
                .matches("[0-9a-f]{32}");
        String expectedSignData = "{\"mode\":\"goods\",\"offerId\":\"test-offer-id\",\"buyQuantity\":2,"
                + "\"env\":1,\"currencyType\":\"CNY\",\"platform\":\"android\","
                + "\"productId\":\"first_charge\",\"goodsPrice\":"
                + configs.longParam("PRODUCT_FIRST_CHARGE_CENTS") + ",\"outTradeNo\":\""
                + payParams.path("outTradeNo").asText() + "\"}";
        assertThat(signData).as("GameItem 支付原串按官方类型/默认值和冻结单价序列化")
                .isEqualTo(expectedSignData);
        assertThat(payParams.path("paySig").asText())
                .isEqualTo(hmacHex("test-only-app-key", "requestMidasPaymentGameItem&" + signData));
        assertThat(payParams.path("signature").asText()).isEqualTo(hmacHex("dev-session-key", signData));
        assertThat(data.toString()).doesNotContain("dev-session-key");

        PayOrder order = orders.get(orderId);
        assertThat(order).isNotNull();
        assertThat(order.line().unitPriceCents())
                .isEqualTo(configs.longParam("PRODUCT_FIRST_CHARGE_CENTS"));
        assertThat(order.status()).isEqualTo(PayOrder.Status.PENDING);
    }

    @Test
    @DisplayName("未知商品被拒：客户端不能靠自造 productId 让服务端去查一个不存在的价格")
    void unknownProductIsRejected() throws Exception {
        JsonNode root = postJson("/pay/order", newPlayer(),
                new CreateOrderReq(newRequestId(), "one_yuan_monthly_card", 1, null));
        assertThat(root.get("code").asInt()).isEqualTo(ErrorCode.PAY_PRODUCT_OFFLINE.code());
    }

    // ---------- 验收 2：回调幂等 ----------

    @Test
    @DisplayName("验收2：同一订单重复回调 3 次，只发货一次")
    void duplicateCallbacksDeliverOnlyOnce() throws Exception {
        plan.succeedFrom(1);
        String playerId = newPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "monthly_gold_card", 1, null))).get("orderId").asText();

        for (int i = 0; i < 3; i++) {
            JsonNode data = okData(postJson("/pay/callback", null,
                    new PayCallbackReq(orderId, "txn-" + i, "sign-" + i, true)));
            assertThat(data.get("status").asText()).as("第 %d 次回调后订单都是 SUCCESS", i + 1)
                    .isEqualTo("SUCCESS");
        }

        PayOrder order = orders.get(orderId);
        assertThat(order.callbackCount()).as("三次回调都被记录下来（可审计）").isEqualTo(3);
        assertThat(order.fulfillAttempts())
                .as("验收 2 的本体：只发货一次。不幂等的后果是同一笔钱发三份货，"
                        + "那是能直接亏穿一个服的经济漏洞，而手工点一次支付永远只收到一次回调，"
                        + "所以这条漏洞在功能测试里完全看不出来")
                .isEqualTo(1);
        // fulfillAttempts 是订单侧的次数，这一条问的是发货实现<b>真的被调用了几次</b> ——
        // 只断言前者的话，"状态机挡住了但实现被重复调到"这一种错法测不出来
        assertThat(plan.calls()).as("发货实现只被调用一次").isEqualTo(1);
        assertThat(order.status()).as("货发出去了就是 SUCCESS（这一 profile 下桩会成功）")
                .isEqualTo(PayOrder.Status.SUCCESS);
        assertThat(order.rewards()).as("发货清单落在订单上，查单端点据此回放")
                .hasSize(1);
        assertThat(order.needsRetry()).as("已经结清，不该还在补单队列里").isFalse();
    }

    @Test
    @DisplayName("官方 GameItem 发货事件按 PayEventSig 和 outTradeNo 幂等履行")
    void repeatedOfficialGameItemEventsFulfillTheMappedOrderOnlyOnce() throws Exception {
        plan.succeedFrom(1);
        String playerId = newWeChatPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 2, "hero_sr_01"))).get("orderId").asText();
        String outTradeNo = orders.get(orderId).line().quote().outTradeNo();
        String accountKey = players.findByPlayerId(playerId).orElseThrow().deviceId();
        String openId = accountKey.substring(com.ironoath.web.security.WeChatCodeExchanger.WECHAT_ACCOUNT_PREFIX.length());
        long totalCents = orders.get(orderId).line().totalCents();
        // Deliberate spaces/order prove the verifier uses the original Payload string, not reserialized JSON.
        String payload = "{ \"OpenId\" : \"" + openId + "\", \"OutTradeNo\" : \""
                + outTradeNo + "\", \"GoodsInfo\" : { \"ProductId\" : \"first_charge\", \"Quantity\" : 2, "
                + "\"OrigPrice\" : \"" + formatCents(totalCents) + "\", \"ActualPrice\" : \"" + formatCents(totalCents)
                + "\", \"Attach\" : \"\", \"OrderSource\" : 1 }, \"PayInfo\" : "
                + "{ \"MchOrderNo\" : \"mch-test\", \"TransactionId\" : \"txn-test\", \"PaidTime\" : 1 } }";
        String event = "minigame_game_pay_goods_deliver_notify";
        String eventSig = hmacHex("test-only-app-key", event + "&" + payload);
        java.util.Map<String, Object> body = gameItemNotification(event, payload, eventSig, outTradeNo);

        for (int i = 0; i < 3; i++) {
            JsonNode ack = postGameItemNotification(body);
            assertThat(ack.path("returnCode").asText()).isEqualTo("0");
            assertThat(ack.path("returnMessage").asText()).isEqualTo("OK");
            assertThat(ack.path("requestId").asText()).isNotBlank();
        }
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.SUCCESS);
        assertThat(orders.get(orderId).callbackCount()).isEqualTo(3);
        assertThat(plan.calls()).isEqualTo(1);
    }

    @Test
    @DisplayName("错误 PayEventSig 不得确认订单或调用发货")
    void invalidGameItemEventSignatureDoesNotFulfill() throws Exception {
        String playerId = newWeChatPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();
        String outTradeNo = orders.get(orderId).line().quote().outTradeNo();
        String accountKey = players.findByPlayerId(playerId).orElseThrow().deviceId();
        String openId = accountKey.substring(com.ironoath.web.security.WeChatCodeExchanger.WECHAT_ACCOUNT_PREFIX.length());
        String payload = gameItemPayload(openId, outTradeNo, orders.get(orderId).line().totalCents());
        java.util.Map<String, Object> event = gameItemNotification(
                "minigame_game_pay_goods_deliver_notify", payload, "0".repeat(64), outTradeNo);

        JsonNode ack = postGameItemNotification(event);

        assertThat(ack.path("returnCode").asText()).isNotEqualTo("0");
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PENDING);
        assertThat(plan.calls()).isZero();
    }

    @Test
    @DisplayName("无效 TC-Signature 不得确认订单或调用发货")
    void invalidPlatformTimestampSignatureDoesNotFulfill() throws Exception {
        String playerId = newWeChatPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();
        String outTradeNo = orders.get(orderId).line().quote().outTradeNo();
        String accountKey = players.findByPlayerId(playerId).orElseThrow().deviceId();
        String openId = accountKey.substring(com.ironoath.web.security.WeChatCodeExchanger.WECHAT_ACCOUNT_PREFIX.length());
        String payload = gameItemPayload(openId, outTradeNo, orders.get(orderId).line().totalCents());
        String event = "minigame_game_pay_goods_deliver_notify";
        String payEventSig = hmacHex("test-only-app-key", event + "&" + payload);
        java.util.Map<String, Object> notification = gameItemNotification(event, payload, payEventSig, outTradeNo);
        long timestamp = java.time.Instant.now().getEpochSecond();

        JsonNode ack = perform(post("/pay/midas/game-item-callback")
                .header("TC-ApplicationID", "test-only-sas-app")
                .header("TC-BackendConfigID", "test-sandbox-config")
                .header("TC-Timestamp", Long.toString(timestamp))
                .header("TC-Signature", "00")
                .contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(notification)));

        assertThat(ack.path("returnCode").asText()).isNotEqualTo("0");
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PENDING);
        assertThat(plan.calls()).isZero();
    }

    @Test
    @DisplayName("GameItem 回调头中的应用身份与订单沙箱配置必须与服务端预期一致")
    void gameItemCallbackRejectsMismatchedApplicationAndBackendConfigHeaders() throws Exception {
        String playerId = newWeChatPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();
        String outTradeNo = orders.get(orderId).line().quote().outTradeNo();
        String accountKey = players.findByPlayerId(playerId).orElseThrow().deviceId();
        String openId = accountKey.substring(com.ironoath.web.security.WeChatCodeExchanger.WECHAT_ACCOUNT_PREFIX.length());
        String payload = gameItemPayload(openId, outTradeNo, orders.get(orderId).line().totalCents());
        String event = "minigame_game_pay_goods_deliver_notify";
        String payEventSig = hmacHex("test-only-app-key", event + "&" + payload);
        var notification = gameItemNotification(event, payload, payEventSig, outTradeNo);
        long timestamp = java.time.Instant.now().getEpochSecond();
        String signature = aesEcbHex("test-secret-1234", Long.toString(timestamp));

        JsonNode wrongApplication = perform(post("/pay/midas/game-item-callback")
                .header("TC-ApplicationID", "other-sas-app")
                .header("TC-BackendConfigID", "test-sandbox-config")
                .header("TC-Timestamp", Long.toString(timestamp))
                .header("TC-Signature", signature)
                .contentType(MediaType.APPLICATION_JSON).content(JsonUtils.toJson(notification)));
        assertThat(wrongApplication.path("returnCode").asText()).isNotEqualTo("0");
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PENDING);
        assertThat(plan.calls()).isZero();

        JsonNode wrongBackend = perform(post("/pay/midas/game-item-callback")
                .header("TC-ApplicationID", "test-only-sas-app")
                .header("TC-BackendConfigID", "production-backend")
                .header("TC-Timestamp", Long.toString(timestamp))
                .header("TC-Signature", signature)
                .contentType(MediaType.APPLICATION_JSON).content(JsonUtils.toJson(notification)));
        assertThat(wrongBackend.path("returnCode").asText()).isNotEqualTo("0");
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PENDING);
        assertThat(plan.calls()).isZero();
    }

    @Test
    @DisplayName("GameItem 回调缺少 SAS 应用或后端配置身份头时返回 400")
    void gameItemCallbackRequiresApplicationAndBackendConfigHeaders() throws Exception {
        long timestamp = java.time.Instant.now().getEpochSecond();
        String signature = aesEcbHex("test-secret-1234", Long.toString(timestamp));
        var body = "{}";

        MvcResult missingApplication = mockMvc.perform(post("/pay/midas/game-item-callback")
                        .header("TC-BackendConfigID", "test-sandbox-config")
                        .header("TC-Timestamp", Long.toString(timestamp))
                .header("TC-Signature", signature)
                .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk()).andReturn();
        JsonNode missingApplicationAck=JsonUtils.readTree(missingApplication.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(missingApplicationAck.path("returnCode").asText()).isNotEqualTo("0");
        assertThat(missingApplicationAck.path("requestId").asText())
                .isEqualTo(missingApplication.getResponse().getHeader("X-Trace-Id"));
        MvcResult missingBackend = mockMvc.perform(post("/pay/midas/game-item-callback")
                        .header("TC-ApplicationID", "test-only-sas-app")
                        .header("TC-Timestamp", Long.toString(timestamp))
                .header("TC-Signature", signature)
                .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk()).andReturn();
        JsonNode missingBackendAck=JsonUtils.readTree(missingBackend.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(missingBackendAck.path("returnCode").asText()).isNotEqualTo("0");
        assertThat(missingBackendAck.path("requestId").asText())
                .isEqualTo(missingBackend.getResponse().getHeader("X-Trace-Id"));
        assertThat(plan.calls()).isZero();
    }

    @Test
    @DisplayName("平台支付失败通知得到应答但绝不置为已付或发货")
    void paymentErrorEventDoesNotFulfill() throws Exception {
        String playerId = newWeChatPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();
        String outTradeNo = orders.get(orderId).line().quote().outTradeNo();
        String accountKey = players.findByPlayerId(playerId).orElseThrow().deviceId();
        String openId = accountKey.substring(com.ironoath.web.security.WeChatCodeExchanger.WECHAT_ACCOUNT_PREFIX.length());
        String payload = gameItemPayload(openId, outTradeNo, orders.get(orderId).line().totalCents());
        String event = "minigame_game_pay_goods_deliver_notify";
        String payEventSig = hmacHex("test-only-app-key", event + "&" + payload);
        java.util.Map<String, Object> notification = gameItemNotification(
                "TRANSACTION.PAYERROR", event, payload, payEventSig, outTradeNo);

        JsonNode ack = postGameItemNotification(notification);

        assertThat(ack.path("returnCode").asText()).isEqualTo("0");
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PENDING);
        assertThat(plan.calls()).isZero();
    }

    @Test
    @DisplayName("签名 Payload 用户必须与平台事件发送方一致")
    void gameItemEventRejectsOuterSenderMismatch() throws Exception {
        String playerId = newWeChatPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();
        String outTradeNo = orders.get(orderId).line().quote().outTradeNo();
        String accountKey = players.findByPlayerId(playerId).orElseThrow().deviceId();
        String openId = accountKey.substring(com.ironoath.web.security.WeChatCodeExchanger.WECHAT_ACCOUNT_PREFIX.length());
        String payload = gameItemPayload(openId, outTradeNo, orders.get(orderId).line().totalCents());
        String event = "minigame_game_pay_goods_deliver_notify";
        String eventSig = hmacHex("test-only-app-key", event + "&" + payload);
        java.util.Map<String, Object> notification = gameItemNotification(event, payload, eventSig,
                "different-out-trade-no");

        JsonNode ack = postGameItemNotification(notification);

        assertThat(ack.path("returnCode").asText()).isNotEqualTo("0");
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PENDING);
        assertThat(plan.calls()).isZero();
    }

    @Test
    @DisplayName("验收3：发货失败时订单进补单队列，状态查询如实告知「钱收了、货在处理中」")
    void failedFulfillmentIsQueuedForRetryAndVisible() throws Exception {
        String playerId = newPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "growth_fund", 1, null))).get("orderId").asText();
        okData(postJson("/pay/callback", null, new PayCallbackReq(orderId, "txn-1", "sign-1", true)));

        JsonNode status = okData(perform(get("/pay/order?orderId=" + orderId).header(PLAYER_HEADER, playerId)));
        assertThat(status.get("status").asText()).as("钱已经收了，订单不能是 FAILED").isEqualTo("SUCCESS");
        assertThat(status.get("retryQueued").asBoolean())
                .as("发货失败必须可见：客户端据此显示「处理中」并给出客服入口，而不是显示失败")
                .isTrue();
        assertThat(status.get("rewards").size()).as("没发出去就没有奖励可列").isZero();

        assertThat(orders.retryQueue(10)).extracting(PayOrder::orderId).contains(orderId);
    }

    @Test
    @DisplayName("补单可以重复触发：每次都仍然发不出去（桩实现不发货），但订单不会因此丢失或重复发货")
    void retryKeepsTheOrderAliveWithoutDoubleDelivering() throws Exception {
        String playerId = newPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "monthly_gold_card", 1, null))).get("orderId").asText();
        okData(postJson("/pay/callback", null, new PayCallbackReq(orderId, "txn-1", "sign-1", true)));
        int attemptsAfterCallback = orders.get(orderId).fulfillAttempts();

        okData(postJson("/pay/retry", playerId, new PayRetryReq(newRequestId(), orderId)));

        PayOrder order = orders.get(orderId);
        assertThat(order.fulfillAttempts()).as("补单又试了一次").isEqualTo(attemptsAfterCallback + 1);
        assertThat(order.status()).as("补单不改变已付款这个事实：仍然是一笔待发货的负债")
                .isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
    }

    // ---------- 负债出口（GET /ops/pay/debt） ----------

    @Test
    @DisplayName("B14：钱收了货没发出去的负债终于能被查到，而不是只活在一条 ERROR 日志里")
    void debtReadoutReportsEveryUnfulfilledOrder() throws Exception {
        // 本类的存储不在用例之间重置（Spring 上下文全程共享），所以这里看的是**增量**：
        // 断绝对值会让用例之间互相耦合，先跑哪个都会红
        JsonNode before = debt200(20);
        long centsBefore = before.get("unfulfilledCents").asLong();
        long countBefore = before.get("unfulfilledOrders").asLong();

        String first = paidButUnfulfilled("growth_fund");
        String second = paidButUnfulfilled("monthly_gold_card");
        long expected = orders.get(first).line().totalCents() + orders.get(second).line().totalCents();

        JsonNode after = debt200(20);
        assertThat(after.get("unfulfilledCents").asLong() - centsBefore)
                .as("两笔已付款未发货的订单都要进总额").isEqualTo(expected);
        assertThat(after.get("unfulfilledOrders").asLong() - countBefore)
                .as("笔数与总额一起看才分得清是一笔大的还是一堆小的").isEqualTo(2);
        assertThat(after.get("orders")).extracting(n -> n.get("orderId").asText())
                .as("只给一个总额，跟进的人不知道该给谁补发").contains(first, second);
        assertThat(after.get("listed").asInt()).isEqualTo(after.get("orders").size());
    }

    @Test
    @DisplayName("limit 只截明细、不截总额，而「没列全」这件事在响应里是看得见的")
    void debtListIsCappedButTheTotalIsNot() throws Exception {
        paidButUnfulfilled("growth_fund");
        paidButUnfulfilled("monthly_gold_card");

        JsonNode capped = debt200(1);
        assertThat(capped.get("listed").asInt()).as("明细受 limit 约束").isEqualTo(1);
        assertThat(capped.get("unfulfilledOrders").asLong())
                .as("总额与笔数不受 limit 影响，否则 limit 会把一笔负债藏成零").isGreaterThan(1L);
        assertThat(capped.get("listed").asInt())
                .as("listed < unfulfilledOrders 就是「还有没列出来的」的明确信号")
                .isLessThan(capped.get("unfulfilledOrders").asInt());
    }

    @Test
    @DisplayName("负债读数要运维令牌：它回的是全服订单，不属于任何一个玩家")
    void debtReadoutRequiresOpsToken() throws Exception {
        JsonNode noToken = perform(get("/ops/pay/debt"));
        assertThat(noToken.get("code").asInt()).isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());
        JsonNode wrong = perform(get("/ops/pay/debt").header(OpsTokenGuard.HEADER, "not-the-token"));
        assertThat(wrong.get("code").asInt()).isEqualTo(ErrorCode.OPS_UNAUTHORIZED.code());
    }

    /** 下一单并让回调确认收款 —— 发货桩默认不发东西，所以它必然停成一笔负债。 */
    private String paidButUnfulfilled(String productId) throws Exception {
        String playerId = newPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), productId, 1, null))).get("orderId").asText();
        okData(postJson("/pay/callback", null, new PayCallbackReq(orderId, "txn-" + orderId, "s", true)));
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
        return orderId;
    }

    private JsonNode debt200(int limit) throws Exception {
        return okData(perform(get("/ops/pay/debt?limit=" + limit).header(OpsTokenGuard.HEADER, OPS_TOKEN)));
    }

    // ---------- 安全边界 ----------

    @Test
    @DisplayName("验签失败必须拒绝：不验签的回调端点等于任何人 POST 一下就能给自己发货")
    void callbackWithoutSignatureIsRejected() throws Exception {
        String playerId = newPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();

        JsonNode root = postJson("/pay/callback", null, new PayCallbackReq(orderId, "txn-x", " ", true));
        assertThat(root.get("code").asInt()).isEqualTo(ErrorCode.PAY_SIGN_INVALID.code());
        assertThat(orders.get(orderId).status())
                .as("被拒的回调不得改变订单状态").isEqualTo(PayOrder.Status.PENDING);
    }

    @Test
    @DisplayName("未知订单号的回调被拒并留痕：可能是伪造回调，也可能是我们先丢了订单，两种都不能发货")
    void callbackForUnknownOrderIsRejected() throws Exception {
        JsonNode root = postJson("/pay/callback", null,
                new PayCallbackReq("order_nobody_" + UUID.randomUUID(), "txn-1", "sign-1", true));
        assertThat(root.get("code").asInt()).isEqualTo(ErrorCode.PAY_ORDER_DUPLICATE.code());
    }

    @Test
    @DisplayName("prod profile 下 legacy 回调必须真拒绝：200 + 明确业务码，不是 500，也不是静默放行")
    void prodProfileRejectsLegacyCallback() throws Exception {
        // 这一条<b>不能</b>用本类的 @SpringBootTest 上下文跑：prod 下 ProductionReadiness
        // 会在 afterPropertiesSet 里拒绝启动，整个上下文根本起不来（那正是它存在的理由）。
        // 所以只把那一段单独装配：真 PayController + 真 GlobalExceptionHandler + 真策略 + 真 service。
        // 用真 service 而非 mock，是为了让断言落在<b>业务可观察结果</b>上 ——
        // 「订单还是 PENDING」比「mock 没被调用」更接近事故本身长什么样
        // （顺带：MidasGameItemWebhookService 是 final 类，本来也 mock 不了）。
        var prodEnvironment = new org.springframework.mock.env.MockEnvironment();
        prodEnvironment.setActiveProfiles("prod");
        var prodPolicy = new com.ironoath.web.config.PayBeansConfig().legacyCallbackPolicy(prodEnvironment);
        assertThat(prodPolicy.enabled()).as("prod 下策略必须是禁用，否则下面测的就不是拒绝路径").isFalse();
        String orderId = okData(postJson("/pay/order", newPlayer(),
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.PENDING);

        MvcResult result = standaloneMvc(prodPolicy).perform(post("/pay/callback")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JsonUtils.toJson(new PayCallbackReq(orderId, "txn-x", "sign-x", true))))
                // 5xx 会让渠道把「这条通道不存在」理解成「对方挂了，待会儿重试」，于是被禁的端点
                // 会被反复打；而业务拒绝在渠道侧是该停的
                .andExpect(status().isOk())
                .andReturn();
        JsonNode root = JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(root.get("code").asInt())
                .as("必须是明确的业务拒绝码：0 是静默放行，SYSTEM_ERROR 是 500 崩，都不合格；实际响应=%s", root)
                .isEqualTo(ErrorCode.NOT_IMPLEMENTED.code());
        assertThat(orders.get(orderId).status())
                .as("拒绝必须发生在改单与发货之前：只断言响应码会漏掉「先发了货再回错误」那种实现")
                .isEqualTo(PayOrder.Status.PENDING);
    }

    @Test
    @DisplayName("dev/test 下 legacy 回调照旧放行：生产禁用不能把联调路径一起关掉")
    void nonProdProfileStillAcceptsLegacyCallback() throws Exception {
        // 与上一条配对的正向断言，且落在同一处业务可观察结果（订单被推进）上。
        // 少了它，「拒绝」那条在「端点被无条件拒绝」的错误实现下照样会绿 —— 那是个永远通过的假断言。
        var devPolicy = com.ironoath.web.config.PayBeansConfig.LegacyCallbackPolicy.forProfiles("dev");
        assertThat(devPolicy.enabled()).as("dev 下策略必须放行").isTrue();
        String orderId = okData(postJson("/pay/order", newPlayer(),
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();

        MvcResult result = standaloneMvc(devPolicy).perform(post("/pay/callback")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JsonUtils.toJson(new PayCallbackReq(orderId, "txn-y", "sign-y", true))))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode root = JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(root.get("code").asInt()).as("dev 下必须真的走到业务逻辑，实际响应=%s", root).isZero();
        assertThat(orders.get(orderId).status())
                .as("放行意味着订单真被推进了（发货桩默认失败，所以停在 PAID_UNFULFILLED）")
                .isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
    }

    @Test
    @DisplayName("本测试上下文自己走的是放行那一支：否则本类的回调用例测的就不是真实路径")
    void testProfileRunsWithLegacyCallbackEnabled() {
        // 元断言：整套 @SpringBootTest 用的都是 test profile。若策略在这里返回禁用，
        // 本类所有 callback 用例都会落到拒绝分支 —— 它们会红，但红的原因会指向错误的地方。
        // 钉住这一条，把「环境配错了」与「功能坏了」分开。
        assertThat(environment.getActiveProfiles()).contains("test");
        assertThat(legacyCallbackPolicy.enabled())
                .as("test profile 下装配层必须给出放行，否则本类的回调用例全部打在拒绝分支上")
                .isTrue();
        assertThat(legacyCallbackPolicy.prod()).isFalse();
    }

    /**
     * 只装 {@code /pay/callback} 那一段的最小 MVC：真 Controller + 真异常处理器 + 指定策略。
     *
     * <p>用它而不是另起一套 Spring 上下文，是因为 prod 上下文起不来（见上一条用例的说明），
     * 而这里要验的恰是「同一个 Controller 在两种策略下的两种行为」——
     * 换掉唯一那个自变量，其余全部复用本上下文的真 bean。
     */
    private MockMvc standaloneMvc(com.ironoath.web.config.PayBeansConfig.LegacyCallbackPolicy policy) {
        return org.springframework.test.web.servlet.setup.MockMvcBuilders
                .standaloneSetup(new com.ironoath.web.controller.PayController(
                        payments, claims, gameItemWebhook, policy))
                .setControllerAdvice(new com.ironoath.web.web.GlobalExceptionHandler())
                .build();
    }

    @Test
    @DisplayName("别人的订单一律回「不存在」：回「不属于你」等于给了一个探测订单号的接口")
    void otherPlayersOrderIsInvisible() throws Exception {
        String owner = newPlayer();
        String stranger = newPlayer();
        String orderId = okData(postJson("/pay/order", owner,
                new CreateOrderReq(newRequestId(), "first_charge", 1, "hero_sr_01"))).get("orderId").asText();

        JsonNode root = perform(get("/pay/order?orderId=" + orderId).header(PLAYER_HEADER, stranger));
        assertThat(root.get("code").asInt()).isEqualTo(ErrorCode.PAY_ORDER_DUPLICATE.code());
    }

    // ---------- PAY_ORDER_TTL_HOURS：未支付订单过期 ----------

    /**
     * 时间可控的服务实例。
     *
     * <p><b>刻意不去改上下文里那份 {@link TimeService}</b>：它是全服唯一时间基准，
     * 把它的时钟拨快 25 小时，同一个上下文里后面每一个测试都会在「未来」里跑
     * （资源产出、日切、赛季阶段全都跟着跳），那种串扰排查起来比这条功能本身还贵。
     * 所以另建一个被测实例，只让它读可控时钟 —— 与 SeasonSettlementTest 同一做法。
     */
    private PayAppService payWithClock(java.util.concurrent.atomic.AtomicLong clock) {
        return payWithClock(clock, environment);
    }

    private PayAppService payWithClock(java.util.concurrent.atomic.AtomicLong clock, Environment payEnvironment) {
        return new PayAppService(orders, verifier, fulfiller, configs, playerLock, idempotency,
                new TimeService(clock::get), payEnvironment,
                // 2026-09-11 由另一条工作线补：构造器多了这两个注入物，而本用例测的是订单 TTL。
                // 值与生产装配同源（PayBeansConfig），不是为测试编的一套数
                new com.ironoath.core.pay.PopupThrottle(new com.ironoath.core.pay.PopupThrottle.Rules(
                        configs.longParam("PAY_FIRST_PURCHASE_QUIET_HOURS") * 3_600_000L,
                        (int) configs.longParam("PAY_POPUP_PER_GIFT_DAILY_MAX"),
                        configs.longParam("PAY_POPUP_GLOBAL_COOLDOWN_MINUTES") * 60_000L)),
                // UNKNOWN 就是生产默认 bean：年龄未知 ⇒ 限额不拦，本用例的下单路径不会碰到 throttle
                com.ironoath.web.pay.MinorPaymentPolicy.UNKNOWN,
                new com.ironoath.web.pay.PaidProducts(configs, battlePass), players,
                new com.ironoath.web.pay.MidasGameItemSigner(payEnvironment,
                        new com.ironoath.web.security.InMemoryWeChatSessionKeyStore(),
                        new com.fasterxml.jackson.databind.ObjectMapper()));
    }

    @Test
    @DisplayName("下单同请求号跨时刻重放返回原待付订单与原支付参数")
    void sameRequestIdReplaysOriginalPendingOrder() {
        long base = 1_700_000_000_000L;
        java.util.concurrent.atomic.AtomicLong clock = new java.util.concurrent.atomic.AtomicLong(base);
        PayAppService pay = payWithClock(clock);
        String playerId = newPlayer();
        CreateOrderReq req = new CreateOrderReq("req-replay-" + UUID.randomUUID(),
                "monthly_gold_card", 1, null);
        var first = pay.createOrder(playerId, req);

        clock.set(base + MINUTE);
        var replay = pay.createOrder(playerId, req);

        assertThat(replay.orderId()).isEqualTo(first.orderId());
        assertThat(replay.payParams()).isEqualTo(first.payParams());
        assertThat(orders.get(first.orderId()).status()).isEqualTo(PayOrder.Status.PENDING);
    }

    @Test
    @DisplayName("部署 offerId 切换后同键回放仍给首次创建时锁定的渠道参数")
    void replayUsesOriginalQuoteAfterEnvironmentChanges() {
        java.util.concurrent.atomic.AtomicLong clock =
                new java.util.concurrent.atomic.AtomicLong(1_700_000_000_000L);
        String playerId = newPlayer();
        CreateOrderReq req = new CreateOrderReq("req-quote-" + UUID.randomUUID(),
                "monthly_gold_card", 1, null);
        var original = payWithClock(clock, new org.springframework.mock.env.MockEnvironment()
                .withProperty("ironoath.pay.offer-id", "offer-original")).createOrder(playerId, req);

        clock.addAndGet(MINUTE);
        var replay = payWithClock(clock, new org.springframework.mock.env.MockEnvironment()
                .withProperty("ironoath.pay.offer-id", "offer-new")).createOrder(playerId, req);

        assertThat(replay.orderId()).isEqualTo(original.orderId());
        assertThat(replay.payParams()).isEqualTo(original.payParams());
        assertThat(orders.get(original.orderId()).line().quote().offerId()).isEqualTo("offer-original");
    }

    @Test
    @DisplayName("旧 Java hashCode 碰撞的两个请求号也必须有不同订单号")
    void hashCodeCollisionDoesNotMergeDifferentOrders() {
        String playerId = newPlayer();
        PayAppService pay = payWithClock(new java.util.concurrent.atomic.AtomicLong(1_700_000_000_000L));
        String firstRequest = "req-Aa-" + playerId;
        String secondRequest = "req-BB-" + playerId;
        assertThat(firstRequest.hashCode()).isEqualTo(secondRequest.hashCode());

        String firstId = pay.createOrder(playerId,
                new CreateOrderReq(firstRequest, "monthly_gold_card", 1, null)).orderId();
        String secondId = pay.createOrder(playerId,
                new CreateOrderReq(secondRequest, "monthly_gold_card", 1, null)).orderId();

        assertThat(secondId).isNotEqualTo(firstId);
        assertThat(orders.get(firstId).status()).isEqualTo(PayOrder.Status.PENDING);
        assertThat(orders.get(secondId).status()).isEqualTo(PayOrder.Status.PENDING);
    }

    @Test
    @DisplayName("同请求号换购买内容不能借原单报价付款")
    void sameRequestIdWithDifferentContentsIsRejected() {
        PayAppService pay = payWithClock(new java.util.concurrent.atomic.AtomicLong(1_700_000_000_000L));
        String playerId = newPlayer();
        String requestId = "req-mismatch-" + UUID.randomUUID();
        pay.createOrder(playerId, new CreateOrderReq(requestId, "monthly_gold_card", 1, null));

        assertThatThrownBy(() -> pay.createOrder(playerId,
                new CreateOrderReq(requestId, "monthly_gold_card", 2, null)))
                .isInstanceOf(com.ironoath.common.BizException.class)
                .satisfies(e -> assertThat(((com.ironoath.common.BizException) e).errorCode())
                        .isEqualTo(ErrorCode.REQUEST_DUPLICATED));
    }

    @Test
    @DisplayName("已过期的同请求号不能换时间再造第二笔")
    void expiredRequestIdCannotCreateAnotherOrder() {
        long base = 1_700_000_000_000L;
        java.util.concurrent.atomic.AtomicLong clock = new java.util.concurrent.atomic.AtomicLong(base);
        PayAppService pay = payWithClock(clock);
        String playerId = newPlayer();
        CreateOrderReq req = new CreateOrderReq("req-expired-" + UUID.randomUUID(),
                "monthly_gold_card", 1, null);
        String orderId = pay.createOrder(playerId, req).orderId();

        clock.set(base + configs.longParam("PAY_ORDER_TTL_HOURS") * 3_600_000L + MINUTE);
        assertThat(pay.status(playerId, orderId).status()).isEqualTo(OrderStatus.FAILED);
        assertThatThrownBy(() -> pay.createOrder(playerId, req))
                .isInstanceOf(com.ironoath.common.BizException.class);
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.CANCELLED);
    }

    @Test
    @DisplayName("PAY_ORDER_TTL_HOURS：超时未付的订单在查单时作废，协议状态是 FAILED 而不是永远 PENDING")
    void unpaidOrderExpiresWhenPolled() {
        long base = 1_700_000_000_000L;
        long ttlMs = configs.longParam("PAY_ORDER_TTL_HOURS") * 3_600_000L;
        java.util.concurrent.atomic.AtomicLong clock = new java.util.concurrent.atomic.AtomicLong(base);
        PayAppService pay = payWithClock(clock);
        String playerId = newPlayer();
        String orderId = pay.createOrder(playerId,
                new CreateOrderReq("req-" + UUID.randomUUID(), "monthly_gold_card", 1, null)).orderId();
        assertThat(pay.status(playerId, orderId).status()).isEqualTo(OrderStatus.PENDING);

        clock.set(base + ttlMs + MINUTE);
        assertThat(pay.status(playerId, orderId).status())
                .as("轮询这个端点的人就是在等一个答复，未付的单子必须给出结论")
                .isEqualTo(OrderStatus.FAILED);
        PayOrder order = orders.get(orderId);
        assertThat(order.status()).isEqualTo(PayOrder.Status.CANCELLED);
        assertThat(order.needsRetry()).as("没有支付发生就不该进补单队列").isFalse();
        assertThat(order.paidAt()).as("作废不是支付：paidAt 必须留 0，否则对账会把它读成一笔收入")
                .isZero();
    }

    /**
     * 这条是本次接线存在的理由：过期关掉的是生产侧的账，而一条验签通过、带交易号的成功回调
     * 是渠道确认扣款的凭据。因为「我们以为它过期了」就不发货，玩家看到的就是付了钱什么都没拿到，
     * 而那正是 B15 §2 补单队列那段注释里点名要避免的东西。
     */
    @Test
    @DisplayName("过期之后迟到一条验签通过的成功回调：仍然确认收款并发货，且仍然只发一次")
    void lateCallbackAfterExpiryStillDelivers() {
        long base = 1_700_000_000_000L;
        long ttlMs = configs.longParam("PAY_ORDER_TTL_HOURS") * 3_600_000L;
        java.util.concurrent.atomic.AtomicLong clock = new java.util.concurrent.atomic.AtomicLong(base);
        PayAppService pay = payWithClock(clock);
        String playerId = newPlayer();
        String orderId = pay.createOrder(playerId,
                new CreateOrderReq("req-" + UUID.randomUUID(), "growth_fund", 1, null)).orderId();

        clock.set(base + ttlMs + MINUTE);
        pay.status(playerId, orderId);
        assertThat(orders.get(orderId).status()).isEqualTo(PayOrder.Status.CANCELLED);

        OrderStatusResp late = pay.callback(new PayCallbackReq(orderId, "txn-late", "sign-1", true));
        assertThat(late.status()).as("钱是实的：对玩家而言这是「已购买」，显示 FAILED 会引发一笔不该发生的退款")
                .isEqualTo(OrderStatus.SUCCESS);
        assertThat(late.retryQueued()).as("桩实现不发东西 ⇒ 这一单仍然是补单队列里的负债")
                .isTrue();
        assertThat(orders.get(orderId).fulfillAttempts()).as("迟到的回调同样要试一次发货").isEqualTo(1);

        pay.callback(new PayCallbackReq(orderId, "txn-late", "sign-1", true));
        pay.callback(new PayCallbackReq(orderId, "txn-new", "sign-2", true));
        assertThat(orders.get(orderId).fulfillAttempts())
                .as("重开只允许一次：确认收款之后的重复回调再发一次货，是能直接套现的漏洞").isEqualTo(1);
        assertThat(orders.get(orderId).transactionId()).isEqualTo("txn-late");
    }

    @Test
    @DisplayName("下单时顺带清扫：已付款的订单不会被扫掉，未支付的才会")
    void createOrderSweepsZombiesButKeepsDebts() {
        long base = 1_700_000_000_000L;
        long ttlMs = configs.longParam("PAY_ORDER_TTL_HOURS") * 3_600_000L;
        java.util.concurrent.atomic.AtomicLong clock = new java.util.concurrent.atomic.AtomicLong(base);
        PayAppService pay = payWithClock(clock);
        String playerId = newPlayer();
        // 用月卡而不是首充：B19 起「同一账号的第二次首充」会在下单处被拒，
        // 而本用例要的是同一个人手上同时有一条负债与一条僵尸单
        String stale = pay.createOrder(playerId,
                new CreateOrderReq("req-" + UUID.randomUUID(), "monthly_gold_card", 1, null)).orderId();
        String paid = pay.createOrder(playerId,
                new CreateOrderReq("req-" + UUID.randomUUID(), "monthly_gold_card", 1, null)).orderId();
        pay.callback(new PayCallbackReq(paid, "txn-paid", "sign-1", true));

        clock.set(base + ttlMs + MINUTE);
        String fresh = pay.createOrder(playerId,
                new CreateOrderReq("req-" + UUID.randomUUID(), "monthly_gold_card", 1, null)).orderId();

        assertThat(orders.get(stale).status()).as("下单是唯一让订单表变大的入口，不在这里扫表就只增不减")
                .isEqualTo(PayOrder.Status.CANCELLED);
        assertThat(orders.get(paid).status()).as("已确认收款是一笔负债，不在清扫范围内")
                .isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
        assertThat(orders.get(fresh).status()).isEqualTo(PayOrder.Status.PENDING);
    }

    // ---------- 夹具 ----------

    @Test
    @DisplayName("旧快照仅有 SUCCESS 但缺发货清单时不提供到账金额")
    void orderStatusDoesNotReportDeliveryForLegacyEmptySnapshot() throws Exception {
        String playerId = newPlayer();
        String orderId = newRequestId();
        PayOrder legacy = PayOrder.fromSnapshot(new PayOrder.Snapshot(orderId, playerId,
                "first_charge", 2, 600L, 1000L, PayOrder.Status.SUCCESS, "old-paid",
                1, 1, 2000L, 3000L, null, null, null));
        orders.insert(legacy);
        JsonNode result = okData(perform(get("/pay/order?orderId=" + orderId).header(PLAYER_HEADER, playerId)));
        assertThat(result.path("status").asText()).isEqualTo("SUCCESS");
        assertThat(result.path("rewards").size()).isZero();
        assertThat(result.hasNonNull("deliveredCents")).isFalse();
    }

    @Test
    @DisplayName("发货完成才回传原订单总分，重复查单金额一致")
    void orderStatusIncludesOriginalTotalOnlyAfterDelivery() throws Exception {
        String playerId = newPlayer();
        String orderId = okData(postJson("/pay/order", playerId,
                new CreateOrderReq(newRequestId(), "first_charge", 2, "hero_sr_01"))).path("orderId").asText();
        PayOrder.Line line = orders.get(orderId).line();
        assertThat(line.count()).isEqualTo(2);
        long total = line.totalCents();
        assertThat(total).isGreaterThan(line.unitPriceCents());
        String url = "/pay/order?orderId=" + orderId;
        JsonNode pending = okData(perform(get(url).header(PLAYER_HEADER, playerId)));
        assertThat(pending.path("status").asText()).isEqualTo("PENDING");
        assertThat(pending.hasNonNull("deliveredCents")).isFalse();
        okData(postJson("/pay/callback", null, new PayCallbackReq(orderId, "txn-1", "sign-1", true)));
        JsonNode queued = okData(perform(get(url).header(PLAYER_HEADER, playerId)));
        assertThat(queued.path("status").asText()).isEqualTo("SUCCESS");
        assertThat(queued.path("retryQueued").asBoolean()).isTrue();
        assertThat(queued.hasNonNull("deliveredCents")).isFalse();
        plan.succeedFrom(plan.calls() + 1);
        JsonNode delivered = okData(postJson("/pay/retry", playerId, new PayRetryReq(newRequestId(), orderId)));
        assertThat(delivered.path("status").asText()).isEqualTo("SUCCESS");
        assertThat(delivered.path("retryQueued").asBoolean()).isFalse();
        assertThat(delivered.path("rewards").size()).isPositive();
        assertThat(delivered.path("deliveredCents").asLong()).isEqualTo(total);
        for (int i = 0; i < 2; i++) {
            assertThat(okData(perform(get(url).header(PLAYER_HEADER, playerId)))).isEqualTo(delivered);
        }
        assertThat(plan.calls()).isEqualTo(2);
    }

    private String newPlayer() {
        return playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(), "支付测试", 1_700_000_000_000L, ""))
                .playerId();
    }

    private String newWeChatPlayer() {
        return playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "wx-device-" + UUID.randomUUID(), "支付测试",
                1_700_000_000_000L, "wx-login-" + UUID.randomUUID())).playerId();
    }

    private static String hmacHex(String key, String value) throws Exception {
        javax.crypto.Mac mac = javax.crypto.Mac.getInstance("HmacSHA256");
        mac.init(new javax.crypto.spec.SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return java.util.HexFormat.of().formatHex(mac.doFinal(value.getBytes(StandardCharsets.UTF_8)));
    }

    private static String formatCents(long cents) {
        return java.math.BigDecimal.valueOf(cents, 2).toPlainString();
    }

    private static java.util.Map<String, Object> gameItemNotification(
            String event, String payload, String payEventSig, String outTradeNo) {
        return gameItemNotification("TRANSACTION.SUCCESS", event, payload, payEventSig, outTradeNo);
    }

    private static java.util.Map<String, Object> gameItemNotification(
            String eventType, String event, String payload, String payEventSig, String outTradeNo) {
        return java.util.Map.of("eventType", eventType, "event", event,
                "payload", payload, "payEventSig", payEventSig, "outTradeNo", outTradeNo);
    }

    private static String gameItemPayload(String openId, String outTradeNo, long totalCents) {
        return "{\"OpenId\":\"" + openId + "\",\"OutTradeNo\":\"" + outTradeNo
                + "\",\"GoodsInfo\":{\"ProductId\":\"first_charge\",\"Quantity\":1,"
                + "\"OrigPrice\":\"" + formatCents(totalCents) + "\",\"ActualPrice\":\"" + formatCents(totalCents)
                + "\",\"Attach\":\"\",\"OrderSource\":1},\"PayInfo\":{\"MchOrderNo\":\"mch-test\","
                + "\"TransactionId\":\"txn-test\",\"PaidTime\":1}}";
    }

    private JsonNode postGameItemNotification(Object notification) throws Exception {
        long timestamp = java.time.Instant.now().getEpochSecond();
        String signature = aesEcbHex("test-secret-1234", Long.toString(timestamp));
        MvcResult response=mockMvc.perform(post("/pay/midas/game-item-callback")
                .header("TC-ApplicationID", "test-only-sas-app")
                .header("TC-BackendConfigID", "test-sandbox-config")
                .header("TC-Timestamp", Long.toString(timestamp))
                .header("TC-Signature", signature)
                .contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(notification)))
                .andExpect(status().isOk()).andReturn();
        JsonNode ack=JsonUtils.readTree(response.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(ack.path("requestId").asText())
                .as("渠道ACK requestId必须回显本次HTTP trace，便于回调对账")
                .isEqualTo(response.getResponse().getHeader("X-Trace-Id"));
        return ack;
    }

    private static String aesEcbHex(String key, String value) throws Exception {
        javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("AES/ECB/PKCS5Padding");
        cipher.init(javax.crypto.Cipher.ENCRYPT_MODE,
                new javax.crypto.spec.SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "AES"));
        return java.util.HexFormat.of().formatHex(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)));
    }

    private static String newRequestId() {
        return "req-" + UUID.randomUUID();
    }

    private JsonNode postJson(String url, String playerId, Object req) throws Exception {
        MockHttpServletRequestBuilder builder = post(url)
                .contentType(MediaType.APPLICATION_JSON)
                .content(JsonUtils.toJson(req));
        if (playerId != null) {
            builder = builder.header(PLAYER_HEADER, playerId);
        }
        return perform(builder);
    }

    private JsonNode perform(MockHttpServletRequestBuilder builder) throws Exception {
        MvcResult result = mockMvc.perform(builder).andExpect(status().isOk()).andReturn();
        // MockMvc 默认按 ISO-8859-1 解码响应体，中文提示会变乱码
        return JsonUtils.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private static JsonNode okData(JsonNode root) {
        assertThat(root.get("code").asInt())
                .as("业务码必须为 0，实际响应=%s", root).isZero();
        return root.get("data");
    }
}
