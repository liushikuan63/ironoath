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
import java.util.function.Consumer;
import java.util.function.Predicate;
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
 * Baseline-compatible RED draft. This file has not been compiled or executed.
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

    private record Purchase(String playerId, String orderId, String productId, String heroId,
                            long goldBefore, long goldReward, int heroCountBefore,
                            Map<String, Long> fragmentsBefore, List<RewardItem> rewards) {}
}
