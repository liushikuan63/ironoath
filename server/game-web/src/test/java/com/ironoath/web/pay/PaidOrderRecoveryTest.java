package com.ironoath.web.pay;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.reset;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.core.env.Environment;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.BizException;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigException;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.BattlePassSeasonCfg;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.config.cfg.PayProductCfg;
import com.ironoath.config.cfg.ProductRewardCfg;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.hero.HeroRepository;
import com.ironoath.core.hero.HeroRoster;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.lock.PlayerLock;
import com.ironoath.core.pay.PaidOrderPlan;
import com.ironoath.core.pay.PayOrder;
import com.ironoath.core.pay.PayOrderStore;
import com.ironoath.core.pay.PopupThrottle;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerPaid;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.reward.RewardItem;
import com.ironoath.core.reward.RewardService;
import com.ironoath.core.reward.RewardType;
import com.ironoath.web.battlepass.BattlePassRules;
import com.ironoath.web.battlepass.BattlePassStore;
import com.ironoath.web.dto.generated.CreateOrderReq;
import com.ironoath.web.dto.generated.PayCallbackReq;
import com.ironoath.web.dto.generated.PayRetryReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.mail.MailStore;
import com.ironoath.web.security.InMemoryWeChatSessionKeyStore;
import com.ironoath.web.service.PayAppService;
import com.ironoath.web.service.PlayerInitService;

/**
 * Synthetic ordinary-order fault cuts through the real payment application service.
 * Rebuilding PayAppService exercises stored-state reload, while the Mongo subclass uses
 * production repositories in its own random database. No merchant callback is sent.
 */
@SpringBootTest
@ActiveProfiles("test")
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class PaidOrderRecoveryTest {
    private static final long NOW = 1_700_000_000_000L;
    private static final long DAY = 86_400_000L;

    /** An abrupt process stop must escape catch-and-compensate RuntimeException paths. */
    static final class Interrupted extends Error {
        private static final long serialVersionUID = 1L;
    }

    @Autowired PlayerInitService init;
    @Autowired PayAppService pay;
    @Autowired PaidProducts catalog;
    @Autowired PayOrderStore orders;
    @Autowired PayAppService.SignatureVerifier verifier;
    @Autowired PayAppService.ProductFulfiller fulfiller;
    @Autowired PlayerLock locks;
    @Autowired IdempotencyStore idempotency;
    @Autowired Environment environment;
    @Autowired RewardService rewardService;
    @Autowired BattlePassStore battlePassStore;
    @SpyBean PlayerRepository players;
    @SpyBean HeroRepository heroes;
    @SpyBean InventoryRepository inventories;
    @SpyBean MailStore mails;
    @SpyBean ConfigRegistry configs;
    @SpyBean TimeService time;
    @SpyBean BattlePassRules battlePassRules;

    @BeforeEach
    void resetFaults() {
        reset(players, heroes, inventories, mails, configs, time, battlePassRules);
        doReturn(NOW).when(time).serverNow();
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void paymentAndAcceptanceEnvelopeSurviveOnlyAnAcknowledgedOrAcceptedSave(boolean saveAccepted) {
        Purchase purchase = firstCharge();
        var detached = new SnapshotOrders(orders);
        AtomicBoolean armed = detached.cutSave(saveAccepted, order -> order.orderId().equals(purchase.orderId())
                && order.deliveryPlan() != null && !order.deliveryPlan().frozen());
        PayAppService interrupted = rebuilt(detached);

        assertThatThrownBy(() -> interrupted.callback(callback(purchase.orderId())))
                .isInstanceOf(Interrupted.class);
        assertThat(armed).isFalse();
        PayOrder persisted = orders.get(purchase.orderId());
        assertNoFirstChargeAssets(purchase);
        if (saveAccepted) {
            assertThat(persisted.paymentConfirmed()).isTrue();
            assertThat(persisted.status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
            assertThat(persisted.deliveryPlan()).isNotNull();
            assertThat(persisted.deliveryPlan().frozen()).isFalse();
            assertThat(persisted.deliveryPlan().acceptedAt()).isEqualTo(NOW);
            assertThat(persisted.transactionId()).isEqualTo("fixture-txn-" + purchase.orderId());
        } else {
            assertThat(persisted.status()).isEqualTo(PayOrder.Status.PENDING);
            assertThat(persisted.paymentConfirmed()).isFalse();
            assertThat(persisted.deliveryPlan()).isNull();
            assertThat(persisted.transactionId()).isNull();
        }

        doReturn(NOW + DAY).when(time).serverNow();
        if (saveAccepted) {
            retryAndAssertComplete(purchase, rebuilt(detached));
            assertThat(orders.get(purchase.orderId()).deliveryPlan().acceptedAt()).isEqualTo(NOW);
        } else {
            rebuilt(detached).callback(callback(purchase.orderId()));
            assertThat(orders.get(purchase.orderId()).status()).isEqualTo(PayOrder.Status.SUCCESS);
            assertThat(orders.get(purchase.orderId()).deliveryPlan().acceptedAt()).isEqualTo(NOW + DAY);
        }
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(heroCount(purchase.playerId())).isEqualTo(purchase.heroCountBefore() + 1);
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @ParameterizedTest
    @ValueSource(strings = {"acceptance-context", "reward-plan"})
    void freezeFailureKeepsPaidEnvelopeAndSpecificReasonUntilConfigurationCanBeReadAgain(String unavailable) {
        Purchase purchase = firstCharge();
        String reason = "fixture reward plan temporarily unavailable";
        if (unavailable.equals("acceptance-context")) {
            doThrow(new IllegalStateException(reason)).when(configs).get(PayProductCfg.class, purchase.productId());
        } else {
            doThrow(new ConfigException(reason)).when(configs).all(ProductRewardCfg.class);
        }

        pay.callback(callback(purchase.orderId()));

        PayOrder accepted = orders.get(purchase.orderId());
        assertThat(accepted.status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
        assertThat(accepted.paymentConfirmed()).isTrue();
        assertThat(accepted.deliveryPlan()).isNotNull();
        assertThat(accepted.deliveryPlan().acceptedAt()).isEqualTo(NOW);
        assertThat(accepted.deliveryPlan().frozen()).isFalse();
        assertThat(accepted.failureReason()).contains(reason);
        assertNoFirstChargeAssets(purchase);
        reset(configs);
        doReturn(NOW + DAY).when(time).serverNow();

        retryAndAssertComplete(purchase);
        assertThat(orders.get(purchase.orderId()).deliveryPlan().acceptedAt()).isEqualTo(NOW);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @Test
    void completePlanSaveRejectedBeforeAcceptanceLeavesOnlyEnvelopeAndTouchesNoAssets() {
        Purchase purchase = firstCharge();
        var detached = new SnapshotOrders(orders);
        AtomicBoolean armed = detached.cutSave(false, order -> order.orderId().equals(purchase.orderId())
                && order.deliveryPlan() != null && order.deliveryPlan().frozen());

        assertInterruptedCallback(rebuilt(detached), purchase, armed);
        assertThat(orders.get(purchase.orderId()).deliveryPlan().frozen()).isFalse();
        assertNoFirstChargeAssets(purchase);

        retryAndAssertComplete(purchase, rebuilt(detached));
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @ParameterizedTest
    @ValueSource(strings = {"changed-rewards", "removed-product"})
    void acceptedCompletePlanRecoversBeforeFirstAssetEvenAfterConfigurationChange(String change) {
        Purchase purchase = firstCharge();
        var detached = new SnapshotOrders(orders);
        AtomicBoolean armed = detached.cutSave(true, order -> order.orderId().equals(purchase.orderId())
                && order.deliveryPlan() != null && order.deliveryPlan().frozen());

        assertInterruptedCallback(rebuilt(detached), purchase, armed);
        var originalPlan = orders.get(purchase.orderId()).deliveryPlan();
        assertThat(originalPlan.frozen()).isTrue();
        assertNoFirstChargeAssets(purchase);
        changeProductConfiguration(purchase, change);
        doReturn(NOW + DAY).when(time).serverNow();

        retryAndAssertComplete(purchase, rebuilt(detached));
        assertThat(orders.get(purchase.orderId()).deliveryPlan()).isEqualTo(originalPlan);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @Test
    void legacyPaidOrderWithoutAcceptancePlanKeepsDebtAndUnknownPartialAssetsForManualReview() {
        Purchase purchase = firstCharge();
        PayOrder legacy = orders.get(purchase.orderId());
        legacy.confirmCallback("fixture-txn-" + purchase.orderId(), true, NOW);
        orders.save(legacy);
        assertThat(orders.get(purchase.orderId()).deliveryPlan()).isNull();
        PlayerSave partial = player(purchase.playerId());
        PlayerResourceState original = partial.resource("GOLD");
        partial.putResource("GOLD", new PlayerResourceState(original.current() + 1L, original.cap(),
                original.protectedAmount(), 0L, NOW));
        players.save(partial);
        var paidBefore = player(purchase.playerId()).paid();
        var heroesBefore = heroes.findByPlayerId(purchase.playerId()).map(HeroRoster::snapshot);
        var bagBefore = inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot);

        rebuilt().retry(purchase.playerId(), new PayRetryReq(id(), purchase.orderId()));
        rebuilt().callback(callback(purchase.orderId()));

        PayOrder debt = orders.get(purchase.orderId());
        assertThat(debt.status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
        assertThat(debt.paymentConfirmed()).isTrue();
        assertThat(debt.deliveryPlan()).isNull();
        assertThat(debt.rewards()).isEmpty();
        assertThat(debt.failureReason()).contains("历史部分发放状态未知", "人工核验");
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + 1L);
        assertThat(player(purchase.playerId()).paid()).isEqualTo(paidBefore);
        assertThat(heroes.findByPlayerId(purchase.playerId()).map(HeroRoster::snapshot)).isEqualTo(heroesBefore);
        assertThat(inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot)).isEqualTo(bagBefore);
        assertThat(orderMails(purchase, NOW)).isEmpty();
    }

    @ParameterizedTest
    @CsvSource({"accepted-envelope,true", "accepted-envelope,false", "frozen-plan,true", "privilege-save,true"})
    void battlePassRecoveryKeepsAcceptedOriginalSeasonAndFrame(String cut, boolean hasOriginalFrame) {
        String uid = newPlayer();
        var originalFrames = player(uid).ownedAvatarFrames();
        String originalSeason = "fixture-original-" + id();
        String nextSeason = "fixture-next-" + id();
        String configuredFrame = configs.all(BattlePassSeasonCfg.class).stream().map(BattlePassSeasonCfg::frameId)
                .filter(frame -> frame != null && !originalFrames.contains(frame)).findFirst()
                .orElseThrow(() -> new IllegalStateException("fixture needs an unowned configured paid-season frame"));
        String originalFrame = hasOriginalFrame ? configuredFrame : null;
        String nextFrame = "fixture-next-frame-" + id();
        doReturn(originalSeason).when(battlePassRules).seasonId();
        doReturn(hasOriginalFrame ? List.of(new BattlePassSeasonCfg(originalSeason, originalFrame)) : List.of())
                .when(configs).all(BattlePassSeasonCfg.class);
        PayProductCfg product = catalog.requireKind(PayProductCfg.Kind.BATTLE_PASS);
        String orderId = pay.createOrder(uid, new CreateOrderReq(id(), product.id(), 1, null)).orderId();
        var detached = new SnapshotOrders(orders);
        AtomicBoolean armed;
        if (cut.equals("privilege-save")) {
            armed = new AtomicBoolean(true);
            doAnswer(call -> {
                Object result = call.callRealMethod();
                PlayerSave written = call.getArgument(0);
                if (written.playerId().equals(uid)
                        && written.paid().orderPrivileges().keySet().stream()
                                .anyMatch(key -> key.startsWith("paid_order:" + orderId + ":part:"))
                        && armed.compareAndSet(true, false)) {
                    throw new Interrupted();
                }
                return result;
            }).when(players).save(any(PlayerSave.class));
        } else {
            boolean frozen = cut.equals("frozen-plan");
            armed = detached.cutSave(true, order -> order.orderId().equals(orderId)
                    && order.deliveryPlan() != null && order.deliveryPlan().frozen() == frozen);
        }
        assertThatThrownBy(() -> rebuilt(detached).callback(callback(orderId))).isInstanceOf(Interrupted.class);
        assertThat(armed).isFalse();
        var accepted = orders.get(orderId).deliveryPlan();
        assertThat(accepted.battlePass().seasonId()).isEqualTo(originalSeason);
        assertThat(accepted.battlePass().frameId()).isEqualTo(originalFrame);
        reset(players);
        doReturn(nextSeason).when(battlePassRules).seasonId();
        doReturn(List.of(new BattlePassSeasonCfg(nextSeason, nextFrame)))
                .when(configs).all(BattlePassSeasonCfg.class);
        doReturn(NOW + 100 * DAY).when(time).serverNow();

        rebuilt(detached).retry(uid, new PayRetryReq(id(), orderId));

        PayOrder recovered = orders.get(orderId);
        assertThat(recovered.status()).isEqualTo(PayOrder.Status.SUCCESS);
        assertThat(recovered.deliveryPlan().acceptedAt()).isEqualTo(NOW);
        assertThat(recovered.deliveryPlan().battlePass()).isEqualTo(accepted.battlePass());
        assertThat(battlePassStore.load(originalSeason, uid).paidUnlocked()).isTrue();
        assertThat(battlePassStore.load(nextSeason, uid).paidUnlocked()).isFalse();
        if (hasOriginalFrame) {
            var expectedFrames = new java.util.HashSet<>(originalFrames);
            expectedFrames.add(originalFrame);
            assertThat(player(uid).ownedAvatarFrames()).isEqualTo(expectedFrames);
        } else {
            assertThat(player(uid).ownedAvatarFrames()).isEqualTo(originalFrames);
        }
        assertThat(player(uid).ownedAvatarFrames()).doesNotContain(nextFrame);
        assertThat(player(uid).paid().orderPrivileges().values()).hasSize(1).allSatisfy(receipt -> {
            assertThat(receipt.acceptedAt()).isEqualTo(NOW);
            assertThat(receipt.privilege().battlePass()).isEqualTo(accepted.battlePass());
        });
        var originalProgress = battlePassStore.load(originalSeason, uid);
        var paid = player(uid).paid();
        rebuilt(detached).callback(callback(orderId));
        assertThat(battlePassStore.load(originalSeason, uid)).isEqualTo(originalProgress);
        assertThat(battlePassStore.load(nextSeason, uid).paidUnlocked()).isFalse();
        assertThat(player(uid).paid()).isEqualTo(paid);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void fourArgumentBattlePassWrapperKeepsOriginalContextWhenRewardPlanningCannotReadProduct(
            boolean hasOriginalFrame) {
        String uid = newPlayer();
        var originalFrames = player(uid).ownedAvatarFrames();
        String originalSeason = "fixture-original-" + id();
        String nextSeason = "fixture-next-" + id();
        String configuredFrame = configs.all(BattlePassSeasonCfg.class).stream().map(BattlePassSeasonCfg::frameId)
                .filter(frame -> frame != null && !originalFrames.contains(frame)).findFirst()
                .orElseThrow(() -> new IllegalStateException("fixture needs an unowned configured paid-season frame"));
        String originalFrame = hasOriginalFrame ? configuredFrame : null;
        String nextFrame = "fixture-next-frame-" + id();
        doReturn(originalSeason).when(battlePassRules).seasonId();
        doReturn(hasOriginalFrame ? List.of(new BattlePassSeasonCfg(originalSeason, originalFrame)) : List.of())
                .when(configs).all(BattlePassSeasonCfg.class);
        PayProductCfg product = catalog.requireKind(PayProductCfg.Kind.BATTLE_PASS);
        String orderId = pay.createOrder(uid, new CreateOrderReq(id(), product.id(), 1, null)).orderId();
        var detached = new SnapshotOrders(orders);
        var production = new ProductFulfilment(catalog, rewardService, players, detached, configs,
                battlePassRules);
        var productReads = new AtomicInteger();
        var productReadFaults = new AtomicInteger();
        var faultArmed = new AtomicBoolean(true);
        PayAppService.ProductFulfiller wrapper = (playerId, wrapperOrderId, line, now) -> {
            doAnswer(call -> {
                if (productReads.incrementAndGet() == 2 && faultArmed.compareAndSet(true, false)) {
                    productReadFaults.incrementAndGet();
                    throw new IllegalStateException("fixture product read failed after original battle-pass context");
                }
                return call.callRealMethod();
            }).when(configs).get(PayProductCfg.class, product.id());
            return production.deliver(playerId, wrapperOrderId, line, now);
        };

        var response = rebuilt(detached, wrapper).callback(callback(orderId));

        assertThat(response.retryQueued()).isTrue();
        assertThat(productReads.get()).isEqualTo(2);
        assertThat(productReadFaults.get()).isEqualTo(1);
        assertThat(faultArmed).isFalse();
        PayOrder interrupted = orders.get(orderId);
        assertThat(interrupted.status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
        assertThat(interrupted.rewards()).isEmpty();
        assertThat(interrupted.failureReason()).contains("fixture product read failed after original battle-pass context");
        var accepted = interrupted.deliveryPlan();
        assertThat(accepted).isNotNull();
        assertThat(accepted.frozen()).isFalse();
        assertThat(accepted.acceptedAt()).isEqualTo(NOW);
        assertThat(accepted.kind()).isEqualTo(PaidOrderPlan.Kind.BATTLE_PASS);
        assertThat(accepted.battlePass()).isEqualTo(new PaidOrderPlan.BattlePassTerms(originalSeason, originalFrame));
        assertThat(battlePassStore.load(originalSeason, uid).paidUnlocked()).isFalse();
        assertThat(player(uid).paid().orderPrivileges()).isEmpty();
        assertThat(player(uid).ownedAvatarFrames()).isEqualTo(originalFrames);

        reset(configs);
        doReturn(nextSeason).when(battlePassRules).seasonId();
        doReturn(List.of(new BattlePassSeasonCfg(nextSeason, nextFrame)))
                .when(configs).all(BattlePassSeasonCfg.class);
        doReturn(NOW + DAY).when(time).serverNow();

        var recoveredResponse = rebuilt(detached).retry(uid, new PayRetryReq(id(), orderId));

        assertThat(recoveredResponse.retryQueued()).isFalse();
        assertThat(productReadFaults.get()).isEqualTo(1);
        PayOrder recovered = orders.get(orderId);
        assertThat(recovered.status()).isEqualTo(PayOrder.Status.SUCCESS);
        assertThat(recovered.rewards()).containsExactlyElementsOf(PaidProducts.toOrderRows(
                List.of(new RewardItem(RewardType.PRIVILEGE, product.id(), 1L))));
        assertThat(recovered.deliveryPlan().frozen()).isTrue();
        assertThat(recovered.deliveryPlan().acceptedAt()).isEqualTo(NOW);
        assertThat(recovered.deliveryPlan().kind()).isEqualTo(PaidOrderPlan.Kind.BATTLE_PASS);
        assertThat(recovered.deliveryPlan().battlePass()).isEqualTo(accepted.battlePass());
        assertThat(battlePassStore.load(originalSeason, uid).paidUnlocked()).isTrue();
        assertThat(battlePassStore.load(nextSeason, uid).paidUnlocked()).isFalse();
        if (hasOriginalFrame) {
            var expectedFrames = new java.util.HashSet<>(originalFrames);
            expectedFrames.add(originalFrame);
            assertThat(player(uid).ownedAvatarFrames()).isEqualTo(expectedFrames);
        } else {
            assertThat(player(uid).ownedAvatarFrames()).isEqualTo(originalFrames);
        }
        assertThat(player(uid).ownedAvatarFrames()).doesNotContain(nextFrame);
        assertThat(player(uid).paid().orderPrivileges().values()).hasSize(1).allSatisfy(receipt -> {
            assertThat(receipt.acceptedAt()).isEqualTo(NOW);
            assertThat(receipt.privilege().battlePass()).isEqualTo(accepted.battlePass());
        });
        var originalProgress = battlePassStore.load(originalSeason, uid);
        var paid = player(uid).paid();
        rebuilt(detached).callback(callback(orderId));
        assertThatThrownBy(() -> rebuilt(detached).retry(uid, new PayRetryReq(id(), orderId)))
                .isInstanceOf(BizException.class);
        assertThat(battlePassStore.load(originalSeason, uid)).isEqualTo(originalProgress);
        assertThat(battlePassStore.load(nextSeason, uid).paidUnlocked()).isFalse();
        assertThat(player(uid).paid()).isEqualTo(paid);
    }

    @Test
    void thirtyTwoNewerHistoryEntriesCannotErasePermanentReceiptsOfAnInterruptedOrder() {
        Purchase purchase = firstCharge();
        var detached = new SnapshotOrders(orders);
        AtomicBoolean armed = detached.cutSave(false, order -> order.orderId().equals(purchase.orderId())
                && order.status() == PayOrder.Status.SUCCESS);
        assertInterruptedCallback(rebuilt(detached), purchase, armed);
        assertThat(player(purchase.playerId()).paid().fulfilled(purchase.orderId())).isTrue();
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        var privilegeReceipts = player(purchase.playerId()).paid().orderPrivileges();
        var goldReceipts = player(purchase.playerId()).goldClaims();
        var heroesBefore = heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot();
        var bagBefore = inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot);
        assertThat(privilegeReceipts).isNotEmpty();
        assertThat(goldReceipts).isNotEmpty();
        PlayerSave saved = player(purchase.playerId());
        PlayerPaid paid = saved.paid();
        for (int index = 0; index < PlayerPaid.FULFILL_LEDGER_MAX; index++) {
            paid = paid.withFulfilledOrder("fixture-newer-" + index + "-" + id());
        }
        saved.setPaid(paid);
        players.save(saved);
        assertThat(player(purchase.playerId()).paid().fulfilledOrderIds()).hasSize(32);
        assertThat(player(purchase.playerId()).paid().fulfilled(purchase.orderId())).isFalse();
        assertThat(player(purchase.playerId()).paid().orderPrivileges()).isEqualTo(privilegeReceipts);

        retryAndAssertComplete(purchase, rebuilt(detached));

        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(player(purchase.playerId()).goldClaims()).isEqualTo(goldReceipts);
        assertThat(player(purchase.playerId()).paid().orderPrivileges()).isEqualTo(privilegeReceipts);
        assertThat(heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot()).isEqualTo(heroesBefore);
        assertThat(inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot)).isEqualTo(bagBefore);
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @ParameterizedTest
    @CsvSource({"result-failure,changed-rewards", "result-failure,removed-product",
            "exception,removed-product", "success,removed-product"})
    void fourArgumentWrapperCannotOverwritePersistedCompletePlanWithItsStaleEnvelope(
            String wrapperResult, String change) {
        Purchase purchase = firstCharge();
        var detached = new SnapshotOrders(orders);
        var production = new ProductFulfilment(catalog, rewardService, players, detached, configs,
                battlePassRules);
        PayAppService.ProductFulfiller wrapper = (uid, orderId, line, now) -> {
            var result = production.deliver(uid, orderId, line, now);
            assertThat(result.delivered()).isTrue();
            if (wrapperResult.equals("exception")) {
                throw new IllegalStateException("fixture wrapper interrupted after real delivery");
            }
            return wrapperResult.equals("result-failure")
                    ? PayAppService.ProductFulfiller.Result.failure("fixture wrapper lost delivery acknowledgement")
                    : result;
        };

        rebuilt(detached, wrapper).callback(callback(purchase.orderId()));

        PayOrder afterWrapper = orders.get(purchase.orderId());
        var fullPlan = afterWrapper.deliveryPlan();
        assertThat(fullPlan).isNotNull();
        assertThat(fullPlan.frozen()).as("outer service must retain the inner fulfiller's accepted plan").isTrue();
        assertThat(fullPlan.acceptedAt()).isEqualTo(NOW);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        var goldReceipts = player(purchase.playerId()).goldClaims();
        var privilegeReceipts = player(purchase.playerId()).paid().orderPrivileges();
        var heroesBefore = heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot();
        changeProductConfiguration(purchase, change);
        doReturn(NOW + DAY).when(time).serverNow();
        if (wrapperResult.equals("success")) {
            assertThat(afterWrapper.status()).isEqualTo(PayOrder.Status.SUCCESS);
            assertThat(afterWrapper.rewards()).containsExactlyElementsOf(PaidProducts.toOrderRows(purchase.rewards()));
            rebuilt(detached).callback(callback(purchase.orderId()));
            assertThatThrownBy(() -> rebuilt(detached).retry(purchase.playerId(),
                    new PayRetryReq(id(), purchase.orderId()))).isInstanceOf(BizException.class);
        } else {
            assertThat(afterWrapper.status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
            assertThat(afterWrapper.rewards()).isEmpty();
            assertThat(afterWrapper.failureReason()).contains("fixture wrapper");
            retryAndAssertComplete(purchase, rebuilt(detached));
        }
        assertThat(orders.get(purchase.orderId()).deliveryPlan()).isEqualTo(fullPlan);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(player(purchase.playerId()).goldClaims()).isEqualTo(goldReceipts);
        assertThat(player(purchase.playerId()).paid().orderPrivileges()).isEqualTo(privilegeReceipts);
        assertThat(heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot()).isEqualTo(heroesBefore);
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @ParameterizedTest
    @ValueSource(strings = {"runtime-exception", "missing-order", "missing-plan"})
    void fourArgumentWrapperKeepsFrozenPlanWhenPostDeliveryReadbackCannotBeVerified(String readbackFailure) {
        addFirstChargeAsset("item_res_wood_10k");
        Purchase purchase = firstCharge();
        long itemBefore = itemCount(purchase.playerId(), "item_res_wood_10k");
        var detached = new SnapshotOrders(orders);
        var production = new ProductFulfilment(catalog, rewardService, players, detached, configs,
                battlePassRules);
        var readbackArmed = new AtomicBoolean(false);
        var realDeliveryCompleted = new AtomicBoolean(false);
        var frozenBeforeReadback = new AtomicReference<PaidOrderPlan>();
        var lookupFailure = new IllegalStateException("fixture frozen-plan readback unavailable");
        detached.afterGet = persisted -> {
            if (persisted == null || !persisted.orderId().equals(purchase.orderId())
                    || !readbackArmed.compareAndSet(true, false)) {
                return persisted;
            }
            if (readbackFailure.equals("runtime-exception")) throw lookupFailure;
            if (readbackFailure.equals("missing-order")) return null;
            var state = persisted.snapshot();
            return PayOrder.fromSnapshot(new PayOrder.Snapshot(state.orderId(), state.playerId(),
                    state.productId(), state.count(), state.unitPriceCents(), state.createdAt(), state.status(),
                    state.transactionId(), state.callbackCount(), state.fulfillAttempts(), state.paidAt(),
                    state.fulfilledAt(), state.failureReason(), state.heroChoice(), state.rewards(),
                    state.cardTerms(), state.quote()));
        };
        PayAppService.ProductFulfiller wrapper = (uid, orderId, line, now) -> {
            var result = production.deliver(uid, orderId, line, now);
            assertThat(result.delivered()).isTrue();
            var persistedPlan = orders.get(orderId).deliveryPlan();
            assertThat(persistedPlan.frozen()).isTrue();
            frozenBeforeReadback.set(persistedPlan);
            realDeliveryCompleted.set(true);
            readbackArmed.set(true);
            return result;
        };
        PayAppService interrupted = rebuilt(detached, wrapper);

        if (readbackFailure.equals("runtime-exception")) {
            assertThatThrownBy(() -> interrupted.callback(callback(purchase.orderId()))).isSameAs(lookupFailure);
        } else {
            assertThatThrownBy(() -> interrupted.callback(callback(purchase.orderId())))
                    .isInstanceOf(IllegalStateException.class);
        }

        assertThat(realDeliveryCompleted).isTrue();
        assertThat(readbackArmed).isFalse();
        PayOrder afterReadbackFailure = orders.get(purchase.orderId());
        assertThat(afterReadbackFailure.status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
        assertThat(afterReadbackFailure.rewards()).isEmpty();
        var fullPlan = afterReadbackFailure.deliveryPlan();
        assertThat(fullPlan).isEqualTo(frozenBeforeReadback.get());
        assertThat(fullPlan.frozen()).isTrue();
        assertThat(fullPlan.acceptedAt()).isEqualTo(NOW);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(heroCount(purchase.playerId())).isEqualTo(purchase.heroCountBefore() + 1);
        assertThat(itemCount(purchase.playerId(), "item_res_wood_10k")).isEqualTo(itemBefore + 1L);
        var goldReceipts = player(purchase.playerId()).goldClaims();
        var privilegeReceipts = player(purchase.playerId()).paid().orderPrivileges();
        var heroesBeforeRetry = heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot();
        var bagBeforeRetry = inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot);
        var equipmentBeforeRetry = inventories.findByPlayerId(purchase.playerId()).map(Inventory::equipSnapshot);
        assertThat(goldReceipts).isNotEmpty();
        assertThat(privilegeReceipts).isNotEmpty();
        changeProductConfiguration(purchase, "removed-product");
        doReturn(NOW + DAY).when(time).serverNow();

        retryAndAssertComplete(purchase, rebuilt(detached));

        assertThat(orders.get(purchase.orderId()).deliveryPlan()).isEqualTo(fullPlan);
        assertThat(orders.get(purchase.orderId()).deliveryPlan().acceptedAt()).isEqualTo(NOW);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(player(purchase.playerId()).goldClaims()).isEqualTo(goldReceipts);
        assertThat(player(purchase.playerId()).paid().orderPrivileges()).isEqualTo(privilegeReceipts);
        assertThat(heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot()).isEqualTo(heroesBeforeRetry);
        assertThat(inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot)).isEqualTo(bagBeforeRetry);
        assertThat(inventories.findByPlayerId(purchase.playerId()).map(Inventory::equipSnapshot))
                .isEqualTo(equipmentBeforeRetry);
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @Test
    void firstChargePrivilegeSaveThenProcessStopRecoversOriginalGoldAndChosenHero() {
        Purchase purchase = firstCharge();
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            PlayerSave written = call.getArgument(0);
            if (written.playerId().equals(purchase.playerId())
                    && written.paid().firstCharged()
                    && !written.paid().fulfilled(purchase.orderId())
                    && written.resource("GOLD").current() == purchase.goldBefore()
                    && armed.compareAndSet(true, false)) {
                throw new Interrupted();
            }
            return result;
        }).when(players).save(any(PlayerSave.class));

        assertInterruptedCallback(purchase, armed);
        assertThat(player(purchase.playerId()).paid().firstCharged()).isTrue();
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore());
        reset(players);

        retryAndAssertComplete(purchase);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(heroCount(purchase.playerId())).isEqualTo(purchase.heroCountBefore() + 1);
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @Test
    void acceptedGoldSaveWithLostAcknowledgementDoesNotCreditAgainOnRetry() {
        Purchase purchase = firstCharge();
        AtomicBoolean armed = cutAfterGoldSave(purchase);

        assertInterruptedCallback(purchase, armed);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        reset(players);

        retryAndAssertComplete(purchase);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @Test
    void acceptedHeroSaveWithLostAcknowledgementDoesNotConvertReplayIntoFragments() {
        Purchase purchase = firstCharge();
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            HeroRoster written = call.getArgument(1);
            if (written.owns(purchase.heroId()) && armed.compareAndSet(true, false)) {
                throw new Interrupted();
            }
            return result;
        }).when(heroes).save(eq(purchase.playerId()), any(HeroRoster.class), anyLong());

        assertInterruptedCallback(purchase, armed);
        assertThat(owns(purchase.playerId(), purchase.heroId())).isTrue();
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
        reset(heroes);

        retryAndAssertComplete(purchase);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(heroCount(purchase.playerId())).isEqualTo(purchase.heroCountBefore() + 1);
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @ParameterizedTest
    @ValueSource(strings = {"changed-rewards", "removed-product"})
    void interruptedAcceptedOrderKeepsOriginalDeliveryAcrossConfigurationChange(String change) {
        Purchase purchase = firstCharge();
        AtomicBoolean armed = cutAfterGoldSave(purchase);
        assertInterruptedCallback(purchase, armed);
        reset(players);

        changeProductConfiguration(purchase, change);
        doReturn(NOW + DAY).when(time).serverNow();

        retryAndAssertComplete(purchase);
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore() + purchase.goldReward());
        assertThat(heroCount(purchase.playerId())).isEqualTo(purchase.heroCountBefore() + 1);
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
    }

    @ParameterizedTest
    @ValueSource(strings = {"item_res_wood_10k", "eq_iron_sword"})
    void acceptedBagSaveKeepsOriginalClassificationAndEquipmentIdentity(String itemId) {
        addFirstChargeAsset(itemId);
        Purchase purchase = firstCharge();
        long before = itemCount(purchase.playerId(), itemId);
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            Inventory written = call.getArgument(1);
            if (written.countOf(itemId) == before + 1 && armed.compareAndSet(true, false)) {
                throw new Interrupted();
            }
            return result;
        }).when(inventories).save(eq(purchase.playerId()), any(Inventory.class), anyLong());

        assertInterruptedCallback(purchase, armed);
        assertThat(itemCount(purchase.playerId(), itemId)).isEqualTo(before + 1);
        var acceptedEquipment = inventory(purchase.playerId()).equipSnapshot();
        reset(inventories);
        ItemCfg original = configs.get(ItemCfg.class, itemId);
        ItemCfg.Type changedType = original.type() == ItemCfg.Type.EQUIP
                ? ItemCfg.Type.MATERIAL : ItemCfg.Type.EQUIP;
        doReturn(new ItemCfg(original.id(), original.name(), changedType, original.rarity(),
                original.effectKind(), original.effectValue(), original.effectTarget(), 999L,
                original.obtainFrom())).when(configs).get(ItemCfg.class, itemId);

        retryAndAssertComplete(purchase);
        assertThat(itemCount(purchase.playerId(), itemId)).isEqualTo(before + 1);
        assertThat(inventory(purchase.playerId()).equipSnapshot()).isEqualTo(acceptedEquipment);
    }

    @Test
    void overflowMailAcceptedThenReplyLostKeepsOneOriginalPackAndExpiryAcrossRetry() {
        String itemId = "item_res_wood_10k";
        addFirstChargeAsset(itemId);
        doReturn(7L).when(configs).longParam("MAIL_RETENTION_DAYS");
        Purchase purchase = firstCharge();
        PlayerSave save = player(purchase.playerId());
        PlayerResourceState gold = save.resource("GOLD");
        save.putResource("GOLD", new PlayerResourceState(gold.cap(), gold.cap(),
                gold.protectedAmount(), 0L, NOW));
        players.save(save);
        inventories.insertIfAbsent(purchase.playerId(), Inventory.empty(1));
        Inventory bag = inventory(purchase.playerId());
        bag.add("item_mat_hero_frag_n", 1L, 99L);
        bag.setCapacityMax(1);
        inventories.save(purchase.playerId(), bag, inventories.versionOf(purchase.playerId()));
        Map<String, Long> fragmentsBefore = fragments(purchase.playerId());

        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            MailStore.MailRecord written = call.getArgument(0);
            if (written.playerId().equals(purchase.playerId())
                    && written.sourceRef().contains(purchase.orderId())
                    && armed.compareAndSet(true, false)) {
                throw new Interrupted();
            }
            return result;
        }).when(mails).save(any(MailStore.MailRecord.class));

        assertInterruptedCallback(purchase, armed);
        var first = orderMails(purchase, NOW);
        assertThat(first).hasSize(1);
        MailStore.MailRecord accepted = first.get(0);
        assertThat(accepted.createdAt()).isEqualTo(NOW);
        assertThat(accepted.expireAt()).isEqualTo(NOW + 7 * DAY);
        assertThat(accepted.rewards().stream()
                .map(row -> new RewardItem(RewardType.valueOf(row.type()), row.id(), row.count())).toList())
                .containsExactlyInAnyOrder(new RewardItem(RewardType.RESOURCE, "GOLD", purchase.goldReward()),
                        new RewardItem(RewardType.ITEM, itemId, 1L));
        reset(mails);
        doReturn(1L).when(configs).longParam("MAIL_RETENTION_DAYS");
        doReturn(NOW + 2 * DAY).when(time).serverNow();

        retryAndAssertComplete(purchase);
        assertThat(orderMails(purchase, NOW + 2 * DAY)).containsExactly(accepted);
        assertThat(gold(purchase.playerId())).isEqualTo(gold.cap());
        assertThat(itemCount(purchase.playerId(), itemId)).isZero();
        assertThat(fragments(purchase.playerId())).isEqualTo(fragmentsBefore);
    }

    private AtomicBoolean cutAfterGoldSave(Purchase purchase) {
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            PlayerSave written = call.getArgument(0);
            if (written.playerId().equals(purchase.playerId())
                    && written.resource("GOLD").current() == purchase.goldBefore() + purchase.goldReward()
                    && armed.compareAndSet(true, false)) {
                throw new Interrupted();
            }
            return result;
        }).when(players).save(any(PlayerSave.class));
        return armed;
    }

    private void assertInterruptedCallback(Purchase purchase, AtomicBoolean armed) {
        assertInterruptedCallback(pay, purchase, armed);
    }

    private void assertInterruptedCallback(PayAppService service, Purchase purchase, AtomicBoolean armed) {
        assertThatThrownBy(() -> service.callback(callback(purchase.orderId())))
                .isInstanceOf(Interrupted.class);
        assertThat(armed).as("the selected accepted write must be the process-stop cut").isFalse();
        PayOrder stored = orders.get(purchase.orderId());
        assertThat(stored.status()).isEqualTo(PayOrder.Status.PAID_UNFULFILLED);
        assertThat(stored.rewards()).isEmpty();
        assertThat(stored.transactionId()).isEqualTo("fixture-txn-" + purchase.orderId());
    }

    private void retryAndAssertComplete(Purchase purchase) {
        retryAndAssertComplete(purchase, rebuilt());
    }

    private void retryAndAssertComplete(Purchase purchase, PayAppService resumed) {
        var response = resumed.retry(purchase.playerId(), new PayRetryReq(id(), purchase.orderId()));
        assertThat(response.retryQueued()).isFalse();
        PayOrder stored = orders.get(purchase.orderId());
        assertThat(stored.status()).isEqualTo(PayOrder.Status.SUCCESS);
        assertThat(stored.rewards()).containsExactlyElementsOf(PaidProducts.toOrderRows(purchase.rewards()));
        assertThat(owns(purchase.playerId(), purchase.heroId())).isTrue();
        long goldBeforeReplay = gold(purchase.playerId());
        var heroesBeforeReplay = heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot();
        var bagBeforeReplay = inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot);
        List<MailStore.MailRecord> mailBeforeReplay = orderMails(purchase, time.serverNow());

        resumed.callback(callback(purchase.orderId()));
        assertThatThrownBy(() -> rebuilt().retry(purchase.playerId(),
                new PayRetryReq(id(), purchase.orderId()))).isInstanceOf(BizException.class);

        assertThat(gold(purchase.playerId())).isEqualTo(goldBeforeReplay);
        assertThat(heroes.findByPlayerId(purchase.playerId()).orElseThrow().snapshot())
                .isEqualTo(heroesBeforeReplay);
        assertThat(inventories.findByPlayerId(purchase.playerId()).map(Inventory::snapshot))
                .isEqualTo(bagBeforeReplay);
        assertThat(orderMails(purchase, time.serverNow())).isEqualTo(mailBeforeReplay);
        assertThat(orders.get(purchase.orderId()).rewards())
                .containsExactlyElementsOf(PaidProducts.toOrderRows(purchase.rewards()));
    }

    private Purchase firstCharge() {
        String uid = newPlayer();
        PayProductCfg product = catalog.requireKind(PayProductCfg.Kind.FIRST_CHARGE);
        String chosen = catalog.heroChoices(product).stream().filter(hero -> !owns(uid, hero))
                .findFirst().orElseThrow(() -> new IllegalStateException("fixture needs an unowned selectable hero"));
        var expected = new ArrayList<RewardItem>();
        expected.add(new RewardItem(RewardType.PRIVILEGE, product.id(), 1L));
        expected.addAll(catalog.toDomainRewards(catalog.alwaysRows(product.id()), 1L));
        expected.add(new RewardItem(RewardType.HERO, chosen, 1L));
        long promisedGold = expected.stream()
                .filter(row -> row.type() == RewardType.RESOURCE && row.id().equals("GOLD"))
                .mapToLong(RewardItem::count).sum();
        assertThat(promisedGold).as("fixture must exercise a paid gold asset").isPositive();
        long before = gold(uid);
        int heroCount = heroCount(uid);
        Map<String, Long> fragments = fragments(uid);
        String orderId = pay.createOrder(uid, new CreateOrderReq(id(), product.id(), 1, chosen)).orderId();
        return new Purchase(uid, orderId, product.id(), chosen, before, promisedGold,
                heroCount, fragments, List.copyOf(expected));
    }

    private void addFirstChargeAsset(String itemId) {
        PayProductCfg product = catalog.requireKind(PayProductCfg.Kind.FIRST_CHARGE);
        var rows = new ArrayList<>(configs.all(ProductRewardCfg.class));
        rows.add(new ProductRewardCfg("fixture_paid_order_" + id(), product.id(), null,
                ProductRewardCfg.RewardType.ITEM, itemId, 1L));
        doReturn(List.copyOf(rows)).when(configs).all(ProductRewardCfg.class);
    }

    private String newPlayer() {
        return init.init(new PlayerInitReq(id(), "paid-order-recovery-" + id(),
                "普通支付恢复合成夹具", NOW, "")).playerId();
    }

    private void assertNoFirstChargeAssets(Purchase purchase) {
        assertThat(player(purchase.playerId()).paid().firstCharged()).isFalse();
        assertThat(gold(purchase.playerId())).isEqualTo(purchase.goldBefore());
        assertThat(owns(purchase.playerId(), purchase.heroId())).isFalse();
        assertThat(heroCount(purchase.playerId())).isEqualTo(purchase.heroCountBefore());
        assertThat(fragments(purchase.playerId())).isEqualTo(purchase.fragmentsBefore());
        assertThat(orderMails(purchase, NOW)).isEmpty();
        assertThat(player(purchase.playerId()).paid().orderPrivileges()).isEmpty();
        assertThat(player(purchase.playerId()).goldClaims()).isEmpty();
    }

    private void changeProductConfiguration(Purchase purchase, String change) {
        if (change.equals("removed-product")) {
            doThrow(new ConfigException("fixture product removed after plan acceptance"))
                    .when(configs).get(PayProductCfg.class, purchase.productId());
        } else {
            List<ProductRewardCfg> changed = configs.all(ProductRewardCfg.class).stream()
                    .map(row -> row.productId().equals(purchase.productId())
                            ? new ProductRewardCfg(row.id(), row.productId(), row.requireMainLevel(),
                                    row.rewardType(), row.rewardId(), row.count() + 999L)
                            : row)
                    .toList();
            doReturn(changed).when(configs).all(ProductRewardCfg.class);
        }
    }

    private PayAppService rebuilt() {
        return rebuilt(orders, fulfiller);
    }

    private PayAppService rebuilt(SnapshotOrders detached) {
        return rebuilt(detached, new ProductFulfilment(catalog, rewardService, players, detached, configs,
                battlePassRules));
    }

    private PayAppService rebuilt(PayOrderStore store, PayAppService.ProductFulfiller productFulfiller) {
        return new PayAppService(store, verifier, productFulfiller, configs, locks, idempotency, time,
                environment, new PopupThrottle(new PopupThrottle.Rules(
                        configs.longParam("PAY_FIRST_PURCHASE_QUIET_HOURS") * 3_600_000L,
                        (int) configs.longParam("PAY_POPUP_PER_GIFT_DAILY_MAX"),
                        configs.longParam("PAY_POPUP_GLOBAL_COOLDOWN_MINUTES") * 60_000L)),
                MinorPaymentPolicy.UNKNOWN, catalog, players,
                new MidasGameItemSigner(environment, new InMemoryWeChatSessionKeyStore(), new ObjectMapper()));
    }

    private PlayerSave player(String uid) {
        return players.findByPlayerId(uid).orElseThrow();
    }

    private Inventory inventory(String uid) {
        return inventories.findByPlayerId(uid).orElseThrow();
    }

    private long gold(String uid) {
        return player(uid).resource("GOLD").current();
    }

    private long itemCount(String uid, String itemId) {
        return inventories.findByPlayerId(uid).map(bag -> bag.countOf(itemId)).orElse(0L);
    }

    private boolean owns(String uid, String heroId) {
        return heroes.findByPlayerId(uid).map(roster -> roster.owns(heroId)).orElse(false);
    }

    private int heroCount(String uid) {
        return heroes.findByPlayerId(uid).map(HeroRoster::heroCount).orElse(0);
    }

    private Map<String, Long> fragments(String uid) {
        return inventories.findByPlayerId(uid).map(Inventory::snapshot).orElse(Map.of()).entrySet().stream()
                .filter(entry -> entry.getKey().startsWith("item_mat_hero_frag_"))
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue));
    }

    private List<MailStore.MailRecord> orderMails(Purchase purchase, long now) {
        return mails.listOf(purchase.playerId(), now).stream()
                .filter(mail -> mail.sourceRef().contains(purchase.orderId())).toList();
    }

    private PayCallbackReq callback(String orderId) {
        return new PayCallbackReq(orderId, "fixture-txn-" + orderId, "dev-test", true);
    }

    private String id() {
        return UUID.randomUUID().toString();
    }

    /** Every boundary has persistence semantics even when the wrapped implementation keeps live objects. */
    private static final class SnapshotOrders implements PayOrderStore {
        private final PayOrderStore delegate;
        private Consumer<PayOrder> beforeSave = order -> {};
        private Consumer<PayOrder> afterSave = order -> {};
        private UnaryOperator<PayOrder> afterGet = order -> order;

        private SnapshotOrders(PayOrderStore delegate) {
            this.delegate = delegate;
        }

        private AtomicBoolean cutSave(boolean accepted, Predicate<PayOrder> boundary) {
            var armed = new AtomicBoolean(true);
            Consumer<PayOrder> cut = order -> {
                if (boundary.test(order) && armed.compareAndSet(true, false)) throw new Interrupted();
            };
            if (accepted) afterSave = cut;
            else beforeSave = cut;
            return armed;
        }

        private static PayOrder detached(PayOrder order) {
            return order == null ? null : PayOrder.fromSnapshot(order.snapshot());
        }

        @Override
        public PayOrder get(String orderId) {
            return afterGet.apply(detached(delegate.get(orderId)));
        }

        @Override
        public PayOrder findByOutTradeNo(String outTradeNo) {
            return detached(delegate.findByOutTradeNo(outTradeNo));
        }

        @Override
        public void insert(PayOrder order) {
            delegate.insert(detached(order));
        }

        @Override
        public void save(PayOrder order) {
            beforeSave.accept(order);
            delegate.save(detached(order));
            afterSave.accept(order);
        }

        @Override
        public List<PayOrder> retryQueue(int limit) {
            return delegate.retryQueue(limit).stream().map(SnapshotOrders::detached).toList();
        }

        @Override
        public long unfulfilledCents() {
            return delegate.unfulfilledCents();
        }

        @Override
        public long unfulfilledOrderCount() {
            return delegate.unfulfilledOrderCount();
        }

        @Override
        public long paidCentsSince(String playerId, long sinceMillis) {
            return delegate.paidCentsSince(playerId, sinceMillis);
        }

        @Override
        public int expireUnpaid(long ttlMillis, long now) {
            return delegate.expireUnpaid(ttlMillis, now);
        }
    }

    private record Purchase(String playerId, String orderId, String productId, String heroId,
                            long goldBefore, long goldReward, int heroCountBefore,
                            Map<String, Long> fragmentsBefore, List<RewardItem> rewards) {}
}
