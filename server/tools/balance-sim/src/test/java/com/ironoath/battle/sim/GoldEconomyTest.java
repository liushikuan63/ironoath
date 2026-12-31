package com.ironoath.battle.sim;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ResourceCfg;
import com.ironoath.config.cfg.ActivityCfg;
import com.ironoath.config.cfg.ChapterCfg;
import com.ironoath.config.cfg.ChestCfg;
import com.ironoath.config.cfg.ChestDropCfg;
import com.ironoath.config.cfg.ShopCfg;
import com.ironoath.config.cfg.StageCfg;
import com.ironoath.core.chest.ChestOpener;
import com.ironoath.core.reward.RewardType;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static com.ironoath.battle.sim.GoldEconomy.Type.*;

/** 验证满仓后的真实钱包额度，防止条件收入被误报为可花费余额。 */
class GoldEconomyTest {
    private static final OffsetDateTime START = OffsetDateTime.parse("2026-06-01T04:00:00+08:00");
    private final ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
    private final GoldEconomy economy = new GoldEconomy(configs);
    private final long cap = configs.get(ResourceCfg.class, "GOLD").initCap();

    @TempDir Path temp;

    @Test
    void fullWalletKeepsOverflowOutOfSpendableBalance() {
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, cap - 5,
                List.of(event(0, "sign", GoldEconomy.Type.SIGN_IN, null, 0, null))));
        assertThat(result.ending()).isEqualTo(cap);
        assertThat(result.entries().get(0).delta()).isEqualTo(5);
        assertThat(result.freeIncome()).isEqualTo(20);
        assertThat(result.overflowPending()).isEqualTo(15);
        assertThat(result.overflowBySource()).containsEntry(SIGN_IN, 15L);
    }

    @Test
    void refundCreditsOnlyRemainingCapacity() {
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, cap,
                List.of(event(0, "buy", GoldEconomy.Type.DIRECT_SPEEDUP, null, 0, null),
                        event(1, "paid", GoldEconomy.Type.PAID_CREDIT, null, 100, null),
                        event(2, "refund", GoldEconomy.Type.REFUND, null, 0, "buy"))));
        assertThat(result.ending()).isEqualTo(cap);
        assertThat(result.refunds()).isZero();
        assertThat(result.entries().get(2).delta()).isZero();
        assertThat(result.refundUncredited()).isEqualTo(100);
    }

    @Test
    void rejectedConsumptionCanRetryWithoutTakingQuotaOrIdempotencyKey() {
        var buy = event(0, "buy", GACHA_PULL, "gacha_pool_newbie", 0, null);
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, 0L, List.of(buy,
                event(0, "fund", OPS_CREDIT, null, 200, null), buy, buy,
                event(0, "second", GACHA_PULL, "gacha_pool_newbie", 0, null))));
        assertThat(result.entries()).extracting(GoldEconomy.Entry::result)
                .containsExactly("REJECTED", "ACCEPTED", "ACCEPTED", "DUPLICATE", "REJECTED");
        assertThat(result.ending()).isEqualTo(50);
        assertThat(result.spending()).isEqualTo(150);
        assertThat(result.freeIncome()).isZero();
    }

    @Test
    void acceptedIdempotencyKeyRejectsChangedPayload() {
        assertThatThrownBy(() -> economy.simulate(new GoldEconomy.Scenario(START, 1, 1,
                List.of(event(0, "key", OPS_CREDIT, null, 100, null),
                        event(0, "key", OPS_CREDIT, null, 101, null)))))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("载荷冲突");
    }

    @Test
    void equalTimeEventsKeepInputOrderAndUnfundedOperationsDoNotExecute() {
        var debit = event(0, "debit", DIRECT_SPEEDUP, null, 0, null);
        var credit = event(0, "credit", OPS_CREDIT, null, 100, null);
        var earlyDebit = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, 0L, List.of(debit, credit)));
        var lateDebit = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, 0L, List.of(credit, debit)));
        assertThat(earlyDebit.ending()).isEqualTo(100);
        assertThat(lateDebit.ending()).isZero();
    }

    @Test
    void everyUnfundedDebitRecordsGoldShortageAndPreservesItsOperationDetail() {
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, 0L, List.of(
                event(0, "create", ALLIANCE_CREATE, null, 0, null),
                event(0, "donate", ALLIANCE_DONATION, null, 0, null),
                event(0, "speed", DIRECT_SPEEDUP, null, 0, null),
                event(0, "transfer", TRANSFER_OUT, null, 10, null))));
        assertThat(result.entries()).allSatisfy(entry -> {
            assertThat(entry.result()).isEqualTo("REJECTED");
            assertThat(entry.detail()).startsWith("金币不足");
            assertThat(entry.balance()).isZero();
        });
        assertThat(result.entries().get(2).detail()).contains("直加速");
        assertThat(result.spending()).isZero();
        assertThat(result.transferOut()).isZero();
    }

    @Test
    void signInUsesFourAmBusinessDayAndNaturalWeekMonth() {
        var start = OffsetDateTime.parse("2026-11-01T03:59:00+08:00");
        var result = economy.simulate(new GoldEconomy.Scenario(start, 1, 1, List.of(
                at(start, "old-day", SIGN_IN, null, 1), at(start.plusSeconds(30), "same-day", SIGN_IN, null, 1),
                at(start.plusMinutes(1), "new-day", SIGN_IN, null, 1))));
        assertThat(result.freeIncome()).isEqualTo(40);
        assertThat(result.entries().get(1).result()).isEqualTo("NOOP");
        var events = new ArrayList<GoldEconomy.Event>();
        for (int day = 0; day < 30; day++) events.add(at(START.plusDays(day), "sign-" + day, SIGN_IN, null, 1));
        var month = economy.simulate(new GoldEconomy.Scenario(START, 30, 1, events));
        // 每日20，四个完整自然周各120，六月允许漏3天的月满勤160。
        assertThat(month.freeIncome()).isEqualTo(30 * 20 + 4 * 120 + 160);
    }

    @Test
    void questClaimsResetAtNaturalWeekBoundaryAndPermanentClaimsStaySingle() {
        var sunday = OffsetDateTime.parse("2026-11-01T23:00:00+08:00");
        var result = economy.simulate(new GoldEconomy.Scenario(sunday, 2, 1, List.of(
                at(sunday, "week-a", QUEST_CLAIM, "quest_weekly_01", 1),
                at(sunday.plusHours(1), "same-week", QUEST_CLAIM, "quest_weekly_01", 1),
                at(sunday.plusHours(5), "week-b", QUEST_CLAIM, "quest_weekly_01", 1),
                at(sunday, "main-a", QUEST_CLAIM, "quest_main_04", 1),
                at(sunday.plusDays(1), "main-b", QUEST_CLAIM, "quest_main_04", 1))));
        assertThat(result.freeIncome()).isEqualTo(500);
        assertThat(result.permanentIncome()).isEqualTo(100);
        assertThat(result.entries().stream().filter(e -> "NOOP".equals(e.result())).count()).isEqualTo(2);
    }

    @Test
    void activityRequiresCorrectOpenWindowAndCannotReusePastWindow() {
        var start = OffsetDateTime.parse("2026-11-01T03:59:00+08:00");
        ActivityCfg activity = configs.get(ActivityCfg.class, "activity_theme_major");
        String window = Long.toString(activity.cycleAnchorAt());
        var events = List.of(activity(start, "before", activity.id(), window),
                activity(start.plusMinutes(1), "start", activity.id(), window),
                activity(start.plusMinutes(2), "again", activity.id(), window),
                activity(start.plusDays(14).plusMinutes(1), "end", activity.id(), window));
        var result = economy.simulate(new GoldEconomy.Scenario(start, 15, 1, events));
        assertThat(result.entries()).extracting(GoldEconomy.Entry::result)
                .containsExactly("REJECTED", "ACCEPTED", "NOOP", "REJECTED");
        assertThat(result.freeIncome()).isEqualTo(activity.rewardGold());
    }

    @Test
    void retiredActivityDoesNotMintGold() {
        var result = simulate(List.of(activity(START, "legacy", "activity_login_7d", "unused")));
        assertThat(result.freeIncome()).isZero();
        assertThat(result.entries().get(0).result()).isEqualTo("EXCLUDED");
    }

    @Test
    void stagesRequirePredecessorAndPayChapterChestOnce() {
        List<GoldEconomy.Event> events = new ArrayList<>();
        events.add(event(0, "out-of-order", STAGE_WIN, "stage_01_10", 0, null));
        for (int stage = 1; stage <= 10; stage++)
            events.add(event(stage, "stage-" + stage, STAGE_WIN, "stage_01_%02d".formatted(stage), 0, null));
        events.add(event(11, "repeat", STAGE_WIN, "stage_01_10", 0, null));
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 5, events));
        long chapterGold = configs.get(ChapterCfg.class, "chapter_01").rewardGold();
        long stageGold = configs.all(StageCfg.class).stream().filter(r -> r.chapterId().equals("chapter_01"))
                .mapToLong(StageCfg::rewardGold).sum();
        assertThat(result.entries().get(0).result()).isEqualTo("REJECTED");
        assertThat(result.freeIncome()).isEqualTo(stageGold + chapterGold + configs.get(StageCfg.class, "stage_01_10").rewardGold());
        assertThat(result.permanentIncome()).isEqualTo(chapterGold);
    }

    @Test
    void levelGateAndExistingClearSnapshotPreventDoubleFirstRewards() {
        var blocked = simulate(List.of(event(0, "stage", STAGE_WIN, "stage_01_01", 0, null)));
        assertThat(blocked.entries().get(0).result()).isEqualTo("REJECTED");
        Set<String> cleared = new java.util.HashSet<>();
        for (int stage = 1; stage <= 10; stage++) cleared.add("stage_01_%02d".formatted(stage));
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 5, null, cleared,
                List.of(event(0, "repeat", STAGE_WIN, "stage_01_10", 0, null))));
        assertThat(result.permanentIncome()).isZero();
    }

    @Test
    void stageFactsMustDescribeIndividualBattles() {
        assertThatThrownBy(() -> simulate(List.of(at(START, "batch", STAGE_WIN, "stage_01_01", 2))))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("count=1");
    }

    @Test
    void staminaPurchaseClampsToRemainingDailyQuotaAndResetsAtFourAm() {
        long limit = configs.longParam("STAMINA_BUY_DAILY_LIMIT");
        var result = economy.simulate(new GoldEconomy.Scenario(START, 2, 1, cap, List.of(
                at(START, "first", STAMINA_BUY, null, limit - 1),
                at(START, "clamped", STAMINA_BUY, null, 2),
                at(START, "exhausted", STAMINA_BUY, null, 1),
                at(START.plusDays(1), "reset", STAMINA_BUY, null, 1))));
        assertThat(result.entries()).extracting(GoldEconomy.Entry::result)
                .containsExactly("ACCEPTED", "ACCEPTED", "REJECTED", "ACCEPTED");
        assertThat(result.entries().get(3).delta()).isEqualTo(-50);
        var allAtOnce = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, cap,
                List.of(at(START, "all", STAMINA_BUY, null, limit))));
        assertThat(result.spending()).isEqualTo(allAtOnce.spending() + 50);
    }

    @Test
    void staminaPurchasePreservesFractionalRecoveryClock() {
        // 初始100，50级野怪耗5，连续20次耗尽；3分钟时买20，6分钟时应额外恢复1。
        List<GoldEconomy.Event> events = new ArrayList<>();
        for (int i = 0; i < 20; i++) events.add(event(0, "drain-" + i, MONSTER_WIN, "mapmonster_lv50", 0, null));
        events.add(event(3, "buy", STAMINA_BUY, null, 0, null));
        for (int i = 0; i < 21; i++) events.add(event(6, "use-" + i, STAGE_WIN, "stage_01_01", 0, null));
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 40, 1000L, events));
        assertThat(result.entries().stream().filter(e -> "REJECTED".equals(e.result())).count()).isZero();
    }

    @Test
    void insufficientStaminaAndDailyMonsterQuotaRejectWithoutRewards() {
        var result = economy.simulate(new GoldEconomy.Scenario(START, 1, 1, List.of(
                at(START, "daily", MONSTER_WIN, "mapmonster_lv01", configs.longParam("MONSTER_HUNT_DAILY_LIMIT")),
                at(START, "too-many", MONSTER_WIN, "mapmonster_lv01", 1))));
        assertThat(result.entries().get(1).result()).isEqualTo("REJECTED");
        var stamina = economy.simulate(new GoldEconomy.Scenario(START, 1, 40, List.of(
                at(START, "drain", MONSTER_WIN, "mapmonster_lv50", 20),
                at(START, "empty", STAGE_WIN, "stage_01_01", 1),
                at(START.plusMinutes(6), "recovered", STAGE_WIN, "stage_01_01", 1))));
        assertThat(stamina.entries().get(1).result()).isEqualTo("REJECTED");
        assertThat(stamina.entries().get(2).result()).isEqualTo("ACCEPTED");
    }

    @Test
    void shopUsesConfiguredPeriodLimitAndRejectedPurchaseDoesNotSpend() {
        ShopCfg shop = configs.get(ShopCfg.class, "shop_speedup_build_1h");
        var result = economy.simulate(new GoldEconomy.Scenario(START, 2, 1, cap, List.of(
                at(START, "limit", SHOP_BUY, shop.id(), shop.limitCount()),
                at(START, "over", SHOP_BUY, shop.id(), 1),
                at(START.plusDays(1), "reset", SHOP_BUY, shop.id(), 1))));
        assertThat(result.entries().get(1).result()).isEqualTo("REJECTED");
        assertThat(result.spending()).isEqualTo(shop.price() * (shop.limitCount() + 1));
    }

    @Test
    void overflowCanBeClaimedInPartsAndKeepsOriginalIncomeSource() {
        var result = economy.simulate(new GoldEconomy.Scenario(START, 2, 1, cap, List.of(
                event(0, "overflow", OPS_CREDIT, null, 200, null),
                event(1, "spend", DIRECT_SPEEDUP, null, 0, null),
                event(2, "claim", MAIL_CLAIM, "overflow", 0, null),
                event(3, "claim-again", MAIL_CLAIM, "overflow", 0, null))));
        assertThat(result.otherIncome()).isEqualTo(200);
        assertThat(result.overflowPending()).isEqualTo(100);
        assertThat(result.overflowBySource()).containsEntry(OPS_CREDIT, 100L);
        assertThat(result.mailClaimed()).isEqualTo(100);
        assertThat(result.incomeBySource()).containsOnlyKeys(OPS_CREDIT);
        assertThat(result.entries().get(3).result()).isEqualTo("REJECTED");
    }

    @Test
    void overflowExpiresAtExactDeadlineAndCannotBeClaimed() {
        long retention = configs.longParam("MAIL_RETENTION_DAYS");
        var result = economy.simulate(new GoldEconomy.Scenario(START, Math.toIntExact(retention + 1), 1, cap,
                List.of(event(0, "overflow", OPS_CREDIT, null, 200, null),
                        at(START.plusDays(retention), "expired", MAIL_CLAIM, "overflow", 1))));
        assertThat(result.overflowExpired()).isEqualTo(200);
        assertThat(result.overflowPending()).isZero();
        assertThat(result.entries().get(1).result()).isEqualTo("REJECTED");
    }

    @Test
    void refundCannotExceedAcceptedOriginalDebitAndIsNotFreeIncome() {
        var result = simulate(List.of(event(0, "buy", DIRECT_SPEEDUP, null, 0, null),
                event(1, "part", REFUND, null, 40, "buy"), event(2, "rest", REFUND, null, 0, "buy"),
                event(3, "over", REFUND, null, 1, "buy")));
        assertThat(result.refunds()).isEqualTo(100);
        assertThat(result.freeIncome()).isZero();
        assertThat(result.ending()).isEqualTo(result.initial());
        assertThat(result.entries().get(3).result()).isEqualTo("REJECTED");
    }

    @Test
    void chestUsesProductionRandomAndPityAndKeepsFundingOrigin() {
        ChestCfg chest = configs.get(ChestCfg.class, "item_chest_resource");
        var drops = configs.all(ChestDropCfg.class).stream().filter(r -> r.chestId().equals(chest.id()))
                .map(r -> new ChestOpener.Drop(r.rewardId(), RewardType.valueOf(r.rewardType().name()), r.weight(), r.count(), r.rare())).toList();
        long expected = ChestOpener.openBatch(new ChestOpener.Table(chest.id(), drops, chest.pityThreshold()), 17, 100)
                .stream().filter(r -> r.type() == RewardType.RESOURCE && r.id().equals("GOLD")).mapToLong(r -> r.count()).sum();
        assertThat(expected).isPositive();
        for (var origin : GoldEconomy.Origin.values()) {
            var open = new GoldEconomy.Event(START, "chest", CHEST_OPEN, chest.id(), 100, true, null, null, 0, 0, null, 17L, origin);
            var result = simulate(List.of(open, open));
            assertThat(result.ending()).isEqualTo(result.initial() + expected);
            assertThat(result.freeIncome()).isEqualTo(origin == GoldEconomy.Origin.FREE ? expected : 0);
            assertThat(result.transferIn()).isEqualTo(origin == GoldEconomy.Origin.TRANSFER ? expected : 0);
            assertThat(result.otherIncome()).isEqualTo(origin == GoldEconomy.Origin.PAID || origin == GoldEconomy.Origin.OPS ? expected : 0);
            assertThat(result.entries().get(1).result()).isEqualTo("DUPLICATE");
        }
    }

    @Test
    void chestNeedsSeedOriginQualificationAndBatchLimit() {
        assertThatThrownBy(() -> simulate(List.of(event(0, "missing", CHEST_OPEN, "item_chest_resource", 0, null))))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("origin");
        var oversized = new GoldEconomy.Event(START, "over", CHEST_OPEN, "item_chest_resource", 101,
                true, null, null, 0, 0, null, 17L, GoldEconomy.Origin.FREE);
        assertThat(simulate(List.of(oversized)).entries().get(0).result()).isEqualTo("REJECTED");
    }

    @Test
    void goldBagUsesConfigAmountAndRequiresOriginalFundingSource() {
        var bag = new GoldEconomy.Event(START, "bag", ITEM_USE, "item_gold_1000", 2, true,
                null, null, 0, 0, null, null, GoldEconomy.Origin.OPS);
        var result = simulate(List.of(bag));
        assertThat(result.otherIncome()).isEqualTo(2000);
        assertThat(result.freeIncome()).isZero();
        assertThat(result.ending()).isEqualTo(result.initial() + 2000);
    }

    @Test
    void scenarioReaderRejectsUnknownDuplicateTrailingAndWrongTypeFields() throws Exception {
        String valid = "{\"startAt\":\"2026-06-01T04:00:00+08:00\",\"days\":1,\"events\":[]}";
        for (String invalid : List.of(valid + "{}", valid.replace("\"days\":1", "\"days\":1,\"days\":2"),
                valid.replace("\"days\":1", "\"days\":1,\"typo\":true"), valid.replace("\"days\":1", "\"days\":1.0"),
                valid.replace("[]", "[{\"at\":\"2026-06-01T04:00:00+08:00\",\"key\":\"x\",\"type\":\"SIGN_IN\",\"qualified\":\"true\"}]"))) {
            Path input = Files.writeString(temp.resolve("invalid.json"), invalid);
            assertThatThrownBy(() -> GoldEconomy.readScenario(input)).isInstanceOf(Exception.class);
        }
        assertThat(GoldEconomy.readScenario(Files.writeString(temp.resolve("valid.json"), valid)).days()).isEqualTo(1);
    }

    @Test
    void allFifteenDefaultScenariosRunAndKeepEveryDayInBalanceCurve() {
        for (int days : List.of(30, 90, 180)) {
            var scenarios = economy.conditionalScenarios(days);
            assertThat(scenarios).hasSize(5);
            for (var scenario : scenarios.values()) {
                var result = economy.simulate(scenario);
                assertThat(GoldEconomy.dailyBalances(scenario, result)).hasSize(days);
                assertThat(result.entries()).noneMatch(e -> e.type() == CHEST_OPEN);
                assertThat(result.ending() + result.overflowPending() + result.overflowExpired())
                        .isEqualTo(result.initial() + result.freeIncome() + result.otherIncome() + result.transferIn()
                                + result.refunds() - result.spending() - result.transferOut());
            }
        }
    }

    private GoldEconomy.Result simulate(List<GoldEconomy.Event> events) {
        return economy.simulate(new GoldEconomy.Scenario(START, 1, 1, events));
    }

    private static GoldEconomy.Event at(OffsetDateTime at, String key, GoldEconomy.Type type, String id, long count) {
        return new GoldEconomy.Event(at, key, type, id, count, true, null, null, 0, 0, null);
    }

    private static GoldEconomy.Event activity(OffsetDateTime at, String key, String id, String window) {
        return new GoldEconomy.Event(at, key, ACTIVITY_CLAIM, id, 1, true, window, null, 0, 0, null);
    }

    private static GoldEconomy.Event event(int minutes, String key, GoldEconomy.Type type,
                                           String configId, long amount, String reverses) {
        return new GoldEconomy.Event(START.plusMinutes(minutes), key, type, configId,
                1, true, null, null, 0, amount, reverses);
    }
}
