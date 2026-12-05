package com.ironoath.web.pay;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;

import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.PayProductCfg;
import com.ironoath.config.cfg.ProductRewardCfg;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.reward.RewardContext;
import com.ironoath.core.reward.RewardService;
import com.ironoath.web.dto.generated.*;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.mail.MailStore;
import com.ironoath.web.reward.PlayerWallet;

/** Isolated paid-entitlement fixtures. No merchant callback or real player database. */
@SpringBootTest
@ActiveProfiles("test")
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class PaidClaimRecoveryTest {
    private static final long NOW = 1_700_000_000_000L;
    private static final long DAY = 86_400_000L;
    static class Interrupted extends Error {}

    @Autowired PaidClaimsAppService claims;
    @Autowired PaidProducts catalog;
    @Autowired PlayerInitService init;
    @SpyBean PlayerRepository players;
    @SpyBean RewardService rewards;
    @SpyBean TimeService time;
    @SpyBean ConfigRegistry configs;
    @SpyBean InventoryRepository inventories;
    @SpyBean PlayerWallet wallet;
    @SpyBean MailStore mails;
    @Autowired com.ironoath.core.lock.PlayerLock locks;
    @Autowired com.ironoath.core.idempotency.IdempotencyStore idempotency;
    @Autowired com.ironoath.web.reward.RewardNames names;

    @BeforeEach void resetFaults() {
        reset(rewards, time, players, configs, inventories, wallet, mails);
        doReturn(NOW).when(time).serverNow();
    }
    private String id() { return UUID.randomUUID().toString(); }
    private String player() {
        return init.init(new PlayerInitReq(id(), "paid-recovery-" + id(), "付费恢复合成夹具", NOW, "")).playerId();
    }
    private long gold(String uid) { return players.findByPlayerId(uid).orElseThrow().resource("GOLD").current(); }
    private PaidClaimsAppService rebuilt() {
        return new PaidClaimsAppService(players, locks, idempotency, time, configs, rewards, catalog, inventories, names);
    }
    private void cutAfterDelivery(String uid) {
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            if (armed.compareAndSet(true, false)) throw new Interrupted();
            return result;
        }).when(rewards).grantPaid(eq(uid), anyList(), any(RewardContext.class));
    }
    @Test void monthlyLostDeliveryReplyCannotRepeatWithAnotherRequestId() {
        String uid = player();
        var save = players.findByPlayerId(uid).orElseThrow();
        save.setPaid(save.paid().withCardExtended(NOW, 30 * DAY));
        players.save(save);
        long before = gold(uid);
        long expected = catalog.toDomainRewards(catalog.alwaysRows(catalog.requireKind(PayProductCfg.Kind.MONTHLY_CARD).id()), 1)
                .stream().filter(r -> r.id().equals("GOLD")).mapToLong(r -> r.count()).sum();
        cutAfterDelivery(uid);
        assertThatThrownBy(() -> claims.claimCard(uid, new CardClaimReq(id(), null))).isInstanceOf(Interrupted.class);
        rebuilt().cardStatus(uid);
        assertThatThrownBy(() -> claims.claimCard(uid, new CardClaimReq(id(), null))).isInstanceOf(com.ironoath.common.BizException.class);
        assertThat(gold(uid)).isEqualTo(before + expected);
    }
    @Test void fundLostDeliveryReplyCannotRepeatWithAnotherRequestId() {
        String uid = player();
        var row = catalog.fundTiers(catalog.requireKind(PayProductCfg.Kind.GROWTH_FUND).id()).get(0);
        var save = players.findByPlayerId(uid).orElseThrow();
        save.setPaid(save.paid().withFundPurchased(NOW));
        save.setCityLevel(row.requireMainLevel().intValue());
        players.save(save);
        long before = gold(uid);
        cutAfterDelivery(uid);
        assertThatThrownBy(() -> claims.claimFund(uid, new FundClaimReq(id(), row.id()))).isInstanceOf(Interrupted.class);
        rebuilt().fundStatus(uid);
        assertThatThrownBy(() -> claims.claimFund(uid, new FundClaimReq(id(), row.id()))).isInstanceOf(com.ironoath.common.BizException.class);
        assertThat(gold(uid)).isEqualTo(before + row.count());
    }

    private void cutAfterAcceptedSave(String uid) {
        var armed = new AtomicBoolean(true);
        doAnswer(call -> {
            Object result = call.callRealMethod();
            var written = (com.ironoath.core.player.PlayerSave) call.getArgument(0);
            if (written.playerId().equals(uid) && !written.paid().pendingClaims().isEmpty()
                    && armed.compareAndSet(true, false)) throw new Interrupted();
            return result;
        }).when(players).save(any(com.ironoath.core.player.PlayerSave.class));
    }
    private void giveLegacyCard(String uid) {
        var save = players.findByPlayerId(uid).orElseThrow();
        save.setPaid(save.paid().withCardExtended(NOW, 30 * DAY));
        players.save(save);
    }
    @ParameterizedTest
    @ValueSource(strings = {"cardStatus", "fundStatus", "cardClaim", "fundClaim"})
    void everyPaidEntryRecoversAcceptedMonthlyPlanAfterExpiry(String entry) {
        String uid = player();
        giveLegacyCard(uid);
        long before = gold(uid);
        cutAfterAcceptedSave(uid);
        assertThatThrownBy(() -> claims.claimCard(uid, new CardClaimReq(id(), null))).isInstanceOf(Interrupted.class);
        var frozen = players.findByPlayerId(uid).orElseThrow().paid().pendingClaims().get(0);
        long promised = frozen.rewards().stream().filter(r -> r.reward().id().equals("GOLD")).mapToLong(r -> r.reward().count()).sum();
        assertThat(players.findByPlayerId(uid).orElseThrow().paid().cardClaimedToday(NOW)).isTrue();
        assertThat(gold(uid)).isEqualTo(before);
        reset(players);
        doReturn(NOW + 31 * DAY).when(time).serverNow();
        var resumed = rebuilt();
        if (entry.equals("cardStatus")) resumed.cardStatus(uid);
        else if (entry.equals("fundStatus")) resumed.fundStatus(uid);
        else if (entry.equals("cardClaim")) assertThatThrownBy(() -> resumed.claimCard(uid, new CardClaimReq(id(), null))).isInstanceOf(com.ironoath.common.BizException.class);
        else assertThatThrownBy(() -> resumed.claimFund(uid, new FundClaimReq(id(), ""))).isInstanceOf(com.ironoath.common.BizException.class);
        resumed.fundStatus(uid);
        assertThat(gold(uid)).isEqualTo(before + promised);
        assertThat(players.findByPlayerId(uid).orElseThrow().paid().pendingClaims()).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {"gold", "resource", "item", "equipment"})
    void acceptedFundKeepsOriginalRewardAndAssetReceiptAfterSaveReplyIsLost(String kind) {
        String uid = player();
        var original = catalog.fundTiers(catalog.requireKind(PayProductCfg.Kind.GROWTH_FUND).id()).get(0);
        String assetId = switch (kind) { case "gold" -> "GOLD"; case "resource" -> "WOOD"; case "equipment" -> "eq_iron_sword"; default -> "item_res_wood_10k"; };
        boolean resource = kind.equals("gold") || kind.equals("resource");
        var row = new ProductRewardCfg(original.id(), original.productId(), original.requireMainLevel(),
                resource ? ProductRewardCfg.RewardType.RESOURCE : ProductRewardCfg.RewardType.ITEM, assetId, resource ? 17 : 1);
        doReturn(row).when(configs).get(ProductRewardCfg.class, row.id());
        var save = players.findByPlayerId(uid).orElseThrow();
        save.setPaid(save.paid().withFundPurchased(NOW));
        save.setCityLevel(row.requireMainLevel().intValue());
        players.save(save);
        long before = resource ? save.resource(assetId).current() : inventories.findByPlayerId(uid).map(b -> b.countOf(assetId)).orElse(0L);
        var armed = new AtomicBoolean(true);
        if (resource) {
            doAnswer(call -> { Object result = call.callRealMethod();
                if (armed.compareAndSet(true, false)) throw new Interrupted(); return result;
            }).when(wallet).grantPaidResourceOnce(eq(uid), any(), any(), anyLong());
            if (kind.equals("gold")) doAnswer(call -> { Object result = call.callRealMethod();
                if (armed.compareAndSet(true, false)) throw new Interrupted(); return result;
            }).when(wallet).grantGoldOnce(eq(uid), anyLong(), any(), anyLong());
        } else {
            doAnswer(call -> { Object result = call.callRealMethod();
                if (armed.compareAndSet(true, false)) throw new Interrupted(); return result;
            }).when(inventories).save(eq(uid), any(), anyLong());
        }
        assertThatThrownBy(() -> claims.claimFund(uid, new FundClaimReq(id(), row.id()))).isInstanceOf(Interrupted.class);
        var pending = players.findByPlayerId(uid).orElseThrow().paid().pendingClaims().get(0);
        assertThat(pending.rewards().get(0).reward().count()).isEqualTo(row.count());
        doReturn(new ProductRewardCfg(row.id(), row.productId(), row.requireMainLevel(), row.rewardType(), row.rewardId(), 999))
                .when(configs).get(ProductRewardCfg.class, row.id());
        rebuilt().fundStatus(uid);
        rebuilt().fundStatus(uid);
        long after = resource ? players.findByPlayerId(uid).orElseThrow().resource(assetId).current()
                : inventories.findByPlayerId(uid).orElseThrow().countOf(assetId);
        assertThat(after).isEqualTo(before + row.count());
        assertThat(players.findByPlayerId(uid).orElseThrow().paid().pendingClaims()).isEmpty();
        if (kind.equals("gold")) assertThat(players.findByPlayerId(uid).orElseThrow().goldClaims().get(pending.businessKey() + ":gold").source()).isEqualTo("paid_gold");
        if (kind.equals("item")) assertThat(inventories.findByPlayerId(uid).orElseThrow().itemClaims().get(pending.businessKey() + ":items").source()).isEqualTo("paid_item");
    }

    @Test void combinedOverflowMailLostReplyHasOneFrozenPackAndGenericRecoveryCannotSplitIt() {
        String uid = player();
        giveLegacyCard(uid);
        var save = players.findByPlayerId(uid).orElseThrow();
        var state = save.resource("GOLD");
        save.putResource("GOLD", new com.ironoath.core.player.PlayerResourceState(state.cap(), state.cap(), 0, 0, NOW));
        players.save(save);
        inventories.insertIfAbsent(uid, com.ironoath.core.bag.Inventory.empty(1));
        var bag = inventories.findByPlayerId(uid).orElseThrow();
        bag.add("item_mat_hero_frag_n", 1, 99);
        bag.setCapacityMax(1);
        inventories.save(uid, bag, inventories.versionOf(uid));
        var armed = new AtomicBoolean(true);
        doAnswer(call -> { Object result = call.callRealMethod();
            if (armed.compareAndSet(true, false)) throw new Interrupted(); return result;
        }).when(mails).save(any(MailStore.MailRecord.class));
        assertThatThrownBy(() -> claims.claimCard(uid, new CardClaimReq(id(), null))).isInstanceOf(Interrupted.class);
        var frozen = players.findByPlayerId(uid).orElseThrow().paid().pendingClaims().get(0);
        var first = mails.listOf(uid, NOW).get(0);
        assertThat(first.rewards()).hasSize(3);
        doReturn(1L).when(configs).longParam("MAIL_RETENTION_DAYS");
        doReturn(NOW + DAY).when(time).serverNow();
        rewards.recoverGoldClaims(uid);
        rewards.recoverItemClaims(uid);
        assertThat(mails.listOf(uid, NOW)).containsExactly(first);
        claims.fundStatus(uid);
        claims.fundStatus(uid);
        assertThat(mails.listOf(uid, NOW)).containsExactly(first);
        assertThat(first.createdAt()).isEqualTo(frozen.acceptedAt());
        assertThat(first.expireAt()).isEqualTo(frozen.mailExpireAt());
        assertThat(first.text()).contains("付费权益奖励");
        assertThat(players.findByPlayerId(uid).orElseThrow().paid().pendingClaims()).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {"item", "equipment", "removed"})
    void acceptedClassificationSurvivesConfigChangeBeforeFirstAssetWrite(String kind) {
        String uid = player();
        var original = catalog.fundTiers(catalog.requireKind(PayProductCfg.Kind.GROWTH_FUND).id()).get(0);
        String item = kind.equals("equipment") ? "eq_iron_sword" : "item_res_wood_10k";
        var row = new ProductRewardCfg(original.id(), original.productId(), original.requireMainLevel(), ProductRewardCfg.RewardType.ITEM, item, 1);
        doReturn(row).when(configs).get(ProductRewardCfg.class, row.id());
        var save = players.findByPlayerId(uid).orElseThrow();
        save.setPaid(save.paid().withFundPurchased(NOW));
        save.setCityLevel(row.requireMainLevel().intValue());
        players.save(save);
        cutAfterAcceptedSave(uid);
        assertThatThrownBy(() -> claims.claimFund(uid, new FundClaimReq(id(), row.id()))).isInstanceOf(Interrupted.class);
        reset(players);
        var cfg = configs.get(com.ironoath.config.cfg.ItemCfg.class, item);
        if (kind.equals("removed")) doThrow(new com.ironoath.config.ConfigException("fixture removed item"))
                .when(configs).get(com.ironoath.config.cfg.ItemCfg.class, item);
        else doReturn(new com.ironoath.config.cfg.ItemCfg(cfg.id(), cfg.name(),
                kind.equals("equipment") ? com.ironoath.config.cfg.ItemCfg.Type.MATERIAL : com.ironoath.config.cfg.ItemCfg.Type.EQUIP,
                cfg.rarity(), cfg.effectKind(), cfg.effectValue(), cfg.effectTarget(), 999, cfg.obtainFrom()))
                .when(configs).get(com.ironoath.config.cfg.ItemCfg.class, item);
        rebuilt().fundStatus(uid);
        var bag = inventories.findByPlayerId(uid).orElseThrow();
        assertThat(bag.countOf(item)).isEqualTo(1);
        if (kind.equals("equipment")) assertThat(bag.equipSnapshot()).singleElement().satisfies(e -> assertThat(e.equipId()).isEqualTo(item));
        else assertThat(bag.snapshot()).containsEntry(item, 1L);
        assertThat(players.findByPlayerId(uid).orElseThrow().paid().pendingClaims()).isEmpty();
    }

    @Test void failureBeforeAcceptedSaveLeavesEligibilityAndAssetsUntouched() {
        String uid = player();
        giveLegacyCard(uid);
        var before = players.findByPlayerId(uid).orElseThrow();
        doThrow(new IllegalStateException("synthetic pre-commit failure")).when(players).save(any());
        assertThatThrownBy(() -> claims.claimCard(uid, new CardClaimReq(id(), null))).isInstanceOf(IllegalStateException.class);
        var after = players.findByPlayerId(uid).orElseThrow();
        assertThat(after.paid()).isEqualTo(before.paid());
        assertThat(gold(uid)).isEqualTo(before.resource("GOLD").current());
        verify(rewards, never()).grantPaid(eq(uid), anyList(), any());
        reset(players);
        assertThat(claims.claimCard(uid, new CardClaimReq(id(), null)).claimedDays()).isEqualTo(1);
    }
}
