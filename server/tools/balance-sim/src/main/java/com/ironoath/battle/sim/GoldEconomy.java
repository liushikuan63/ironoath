package com.ironoath.battle.sim;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.core.JsonParser;
import com.ironoath.common.time.DayKey;
import com.ironoath.common.time.WeekKey;
import com.ironoath.common.num.FixedPoint;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ActivityCfg;
import com.ironoath.config.cfg.ChapterCfg;
import com.ironoath.config.cfg.ChestCfg;
import com.ironoath.config.cfg.ChestDropCfg;
import com.ironoath.config.cfg.GachaCfg;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.config.cfg.LevelRewardCfg;
import com.ironoath.config.cfg.MapmonsterCfg;
import com.ironoath.config.cfg.QuestCfg;
import com.ironoath.config.cfg.ResourceCfg;
import com.ironoath.config.cfg.ShopCfg;
import com.ironoath.config.cfg.SignInRewardCfg;
import com.ironoath.config.cfg.StageCfg;
import com.ironoath.core.activity.SignInProgress;
import com.ironoath.core.activity.ActivityWindow;
import com.ironoath.core.chest.ChestOpener;
import com.ironoath.core.reward.RewardType;
import com.ironoath.core.city.ResourceSettlement;
import com.ironoath.core.reward.GoldClaimReceipt;
import com.ironoath.core.reward.RewardContext;
import com.ironoath.core.reward.RewardPorts.Wallet.GoldRequest;

import java.io.IOException;
import java.nio.file.Path;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.Instant;
import java.time.YearMonth;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** 配置驱动、可重放的金币账本。输入事件只描述已满足生产资格的事实，不推断胜率或领取资格。 */
public final class GoldEconomy {
    private static final ObjectMapper MAPPER = new ObjectMapper()
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    public enum Type {
        SIGN_IN, QUEST_CLAIM, ACTIVITY_CLAIM, LEVEL_REWARD_CLAIM,
        STAGE_WIN, MONSTER_WIN, SEASON_RANK, WAR_GOAL_CLAIM, MAIL_CLAIM, CHEST_OPEN, ITEM_USE,
        GACHA_PULL, SHOP_BUY, STAMINA_BUY, ALLIANCE_CREATE,
        ALLIANCE_DONATION, DIRECT_SPEEDUP,
        PAID_CREDIT, OPS_CREDIT, TRANSFER_IN, TRANSFER_OUT, REFUND
    }

    public enum Origin { FREE, PAID, OPS, TRANSFER }

    public record Event(OffsetDateTime at, String key, Type type, String configId,
                        long count, boolean qualified, String windowId,
                        String seasonId, int rank, long amount, String reverses, Long seed, Origin origin) {
        public Event(OffsetDateTime at, String key, Type type, String configId,
                     long count, boolean qualified, String windowId,
                     String seasonId, int rank, long amount, String reverses) {
            this(at, key, type, configId, count, qualified, windowId, seasonId, rank, amount, reverses, null, null);
        }
    }
    public record Scenario(OffsetDateTime startAt, int days, int cityLevel, Long openingGold,
                           Set<String> clearedStages, List<Event> events) {
        public Scenario(OffsetDateTime startAt, int days, int cityLevel, List<Event> events) {
            this(startAt, days, cityLevel, null, Set.of(), events);
        }
        public Scenario(OffsetDateTime startAt, int days, int cityLevel, Long openingGold, List<Event> events) {
            this(startAt, days, cityLevel, openingGold, Set.of(), events);
        }
        public Scenario { clearedStages = Set.copyOf(clearedStages); events = List.copyOf(events); }
    }
    public record Entry(OffsetDateTime at, String key, Type type, long delta,
                        long balance, String result, String detail) {}
    public record Result(long initial, long ending, long freeIncome, long otherIncome,
                         long spending, long refunds, long transferIn, long transferOut,
                         long overflowPending, long overflowExpired, long mailClaimed, long refundUncredited,
                         long permanentIncome, Map<Type, Long> incomeBySource, Map<Type, Long> spendingByUse,
                         Map<Type, Long> walletCreditsBySource, Map<Type, Long> overflowBySource,
                         List<Entry> entries) {
        public Result {
            incomeBySource = Map.copyOf(incomeBySource);
            spendingByUse = Map.copyOf(spendingByUse);
            walletCreditsBySource = Map.copyOf(walletCreditsBySource);
            overflowBySource = Map.copyOf(overflowBySource);
            entries = List.copyOf(entries);
        }
    }

    private record OverflowMail(long amount, long expiresAt, Type sourceType, String sourceKey) {}

    private final ConfigRegistry configs;

    public GoldEconomy(ConfigRegistry configs) {
        this.configs = java.util.Objects.requireNonNull(configs);
    }

    public static Scenario readScenario(Path file) throws IOException {
        JsonNode root = MAPPER.readTree(file.toFile());
        requireObject(root, "scenario");
        requireOnly(root, Set.of("startAt", "days", "cityLevel", "openingGold", "clearedStages", "events"), "scenario");
        OffsetDateTime start = OffsetDateTime.parse(requiredText(root, "startAt"));
        int days = requiredInt(root, "days");
        int cityLevel = root.has("cityLevel") ? requiredInt(root, "cityLevel") : 1;
        Set<String> clearedStages = new HashSet<>();
        JsonNode cleared = root.get("clearedStages");
        if (cleared != null) {
            if (!cleared.isArray()) throw new IllegalArgumentException("scenario.clearedStages 必须是字符串数组");
            for (JsonNode stage : cleared) {
                if (!stage.isTextual() || stage.asText().isBlank())
                    throw new IllegalArgumentException("scenario.clearedStages 项必须是非空文本");
                clearedStages.add(stage.asText());
            }
        }
        JsonNode eventsNode = root.get("events");
        if (eventsNode == null || !eventsNode.isArray()) throw new IllegalArgumentException("scenario.events 必须是数组");
        List<Event> events = new ArrayList<>();
        for (JsonNode node : eventsNode) {
            requireObject(node, "event");
            Type type = Type.valueOf(requiredText(node, "type"));
            Set<String> allowed = new HashSet<>(Set.of("at", "key", "type", "configId", "count", "qualified",
                    "windowId", "seasonId", "rank", "amount", "reverses", "seed", "origin"));
            requireOnly(node, allowed, "event");
            events.add(new Event(OffsetDateTime.parse(requiredText(node, "at")), requiredText(node, "key"), type,
                    optionalText(node, "configId"), optionalLong(node, "count", 1),
                    optionalBoolean(node, "qualified", false), optionalText(node, "windowId"),
                    optionalText(node, "seasonId"), Math.toIntExact(optionalLong(node, "rank", 0)),
                    optionalLong(node, "amount", 0), optionalText(node, "reverses"),
                    node.has("seed") ? optionalLong(node, "seed", 0) : null,
                    node.has("origin") ? Origin.valueOf(requiredText(node, "origin")) : null));
        }
        Long openingGold = root.has("openingGold") ? optionalLong(root, "openingGold", 0) : null;
        return new Scenario(start, days, cityLevel, openingGold, clearedStages, events);
    }

    public Result simulate(Scenario scenario) {
        if (scenario.days() <= 0 || scenario.cityLevel() <= 0 || scenario.startAt() == null)
            throw new IllegalArgumentException("days、cityLevel、startAt 必须有效");
        long startMs = scenario.startAt().toInstant().toEpochMilli();
        if (startMs <= 0) throw new IllegalArgumentException("startAt 必须晚于 Unix epoch");
        long endMs = scenario.startAt().plusDays(scenario.days()).toInstant().toEpochMilli();
        long initial = scenario.openingGold() == null ? configs.get(ResourceCfg.class, "GOLD").initAmount() : scenario.openingGold();
        long goldCap = configs.get(ResourceCfg.class, "GOLD").initCap();
        if (initial < 0 || initial > goldCap) throw new IllegalArgumentException("openingGold 必须在金币容量以内");
        long balance = initial;
        ResourceCfg staminaCfg = configs.get(ResourceCfg.class, "STAMINA");
        long staminaCap = Math.addExact(configs.longParam("STAMINA_CAP_BASE"),
                Math.multiplyExact(configs.longParam("STAMINA_CAP_PER_LEVEL"), scenario.cityLevel() - 1L));
        long stamina = Math.min(staminaCfg.initAmount(), staminaCap);
        long staminaLastSettle = startMs;
        long staminaBuys = 0;
        String staminaBuyDay = "";
        long monsterWins = 0;
        String monsterDay = "";

        List<Event> events = new ArrayList<>(scenario.events());
        if (events.stream().anyMatch(e -> e.at() == null || e.type() == null))
            throw new IllegalArgumentException("每条事件必须有 at 和 type");
        // List.sort 保持同一时刻的输入顺序，使先收入再消费等事件能够确定性重放。
        events.sort(Comparator.comparing(e -> e.at().toInstant()));
        Map<String, Event> eventKeys = new HashMap<>();
        Set<String> claimKeys = new HashSet<>();
        Set<String> firstStageWins = new HashSet<>(scenario.clearedStages());
        Set<String> firstChapterClaims = completedChapters(firstStageWins);
        Map<String, Long> shopCounts = new HashMap<>();
        Map<String, Long> newbiePulls = new HashMap<>();
        Map<String, Long> debitKeys = new HashMap<>();
        Map<String, Long> refundsByDebit = new HashMap<>();
        Map<String, GoldClaimReceipt> signInReceipts = new LinkedHashMap<>();
        Map<String, OverflowMail> overflowMails = new LinkedHashMap<>();
        Map<Type, Long> incomeBySource = new LinkedHashMap<>();
        Map<Type, Long> spendingByUse = new LinkedHashMap<>();
        Map<Type, Long> walletCreditsBySource = new LinkedHashMap<>();
        List<Entry> ledger = new ArrayList<>();
        List<SignInProgress.Rule> signInRules = configs.all(SignInRewardCfg.class).stream()
                .map(c -> new SignInProgress.Rule(c.id(), c.name(), SignInProgress.Period.valueOf(c.period().name()),
                        SignInProgress.Metric.valueOf(c.metric().name()), c.targetDays(), c.allowedMissDays(), c.rewardGold()))
                .toList();
        long freeIncome = 0, otherIncome = 0, spending = 0, refunds = 0, transferIn = 0, transferOut = 0;
        long overflowExpired = 0, mailClaimed = 0, refundUncredited = 0;
        long permanentIncome = 0;

        for (Event event : events) {
            long now = event.at().toInstant().toEpochMilli();
            if (now < startMs || now >= endMs) throw new IllegalArgumentException("事件超出分析区间: " + event.key());
            if (event.key() == null || event.key().isBlank()) throw new IllegalArgumentException("事件必须有稳定幂等键");
            overflowExpired = Math.addExact(overflowExpired, expireMail(overflowMails, now));
            Event previous = eventKeys.get(event.key());
            if (previous != null) {
                if (!samePayload(previous, event)) throw new IllegalArgumentException("同一幂等键载荷冲突: " + event.key());
                ledger.add(new Entry(event.at(), event.key(), event.type(), 0, balance, "DUPLICATE", "幂等键已处理"));
                continue;
            }
            if (event.count() <= 0) throw new IllegalArgumentException("count 必须为正数: " + event.key());
            if (event.amount() < 0) throw new IllegalArgumentException("amount 不得为负数: " + event.key());
            if (event.count() != 1 && switch (event.type()) {
                case MONSTER_WIN, GACHA_PULL, SHOP_BUY, STAMINA_BUY, CHEST_OPEN, ITEM_USE -> false;
                default -> true;
            }) throw new IllegalArgumentException("该事件仅支持 count=1: " + event.type());
            if (requiresQualification(event.type()) && !event.qualified()) {
                ledger.add(new Entry(event.at(), event.key(), event.type(), 0, balance,
                        "REJECTED", "场景未确认领取、胜利或操作资格"));
                continue;
            }
            String detail = "";
            String status = "ACCEPTED";
            long delta = 0;
            boolean free = false;
            Type sourceType = event.type();
            String sourceKey = event.key();
            switch (event.type()) {
                case SIGN_IN -> {
                    SignInProgress.Quote quote = SignInProgress.quote(now, signInRules, signInReceipts);
                    for (GoldRequest request : quote.awards()) {
                        RewardContext context = request.context();
                        signInReceipts.put(context.traceId(), new GoldClaimReceipt(context.traceId(), context.source(),
                                context.sourceRef(), request.amount(), request.amount(), now, context.claimFacts(), null));
                        delta = Math.addExact(delta, request.amount());
                    }
                    free = true;
                    if (delta == 0) status = "NOOP";
                    detail = "复用 SignInProgress.quote，按北京时间04:00业务日及自然周/月";
                }
                case QUEST_CLAIM -> {
                    requireQualified(event);
                    QuestCfg quest = configs.get(QuestCfg.class, requiredConfigId(event));
                    String period = switch (quest.questType()) {
                        case DAILY -> DayKey.of(now);
                        case WEEKLY -> WeekKey.of(now);
                        default -> "PERMANENT";
                    };
                    String key = "quest:" + quest.id() + ':' + period;
                    if (!claimKeys.add(key)) { detail = "同一任务周期已领取"; status = "NOOP"; }
                    else {
                        delta = quest.rewardGold(); free = true;
                        if ("PERMANENT".equals(period)) permanentIncome = Math.addExact(permanentIncome, delta);
                        detail = "资格由场景事件明确给出";
                    }
                }
                case ACTIVITY_CLAIM -> {
                    requireQualified(event);
                    ActivityCfg activity = configs.get(ActivityCfg.class, requiredConfigId(event));
                    if (Boolean.TRUE.equals(activity.retired())) {
                        detail = "现行新实例模型排除退役活动；历史承诺需输入原实例快照";
                        status = "EXCLUDED";
                        break;
                    }
                    ActivityWindow.Span window = activityWindow(activity, startMs, now);
                    if (now < window.startAt() || !window.contains(now)
                            || !Long.toString(window.startAt()).equals(event.windowId())) {
                        detail = "活动尚未开放、已截止或窗口键不匹配";
                        status = "REJECTED";
                        break;
                    }
                    if (!claimKeys.add("activity:" + activity.id() + ':' + window.startAt())) { detail = "同一活动实例已领取"; status = "NOOP"; }
                    else { delta = activity.rewardGold(); free = true; detail = "显式活动实例与领取资格"; }
                }
                case LEVEL_REWARD_CLAIM -> {
                    requireQualified(event);
                    LevelRewardCfg reward = configs.get(LevelRewardCfg.class, requiredConfigId(event));
                    if (scenario.cityLevel() < reward.level()) {
                        detail = "等级奖励超出情景主城等级";
                        status = "REJECTED";
                        break;
                    }
                    if (!claimKeys.add("level:" + reward.id())) { detail = "等级奖励已领取"; status = "NOOP"; }
                    else {
                        delta = reward.rewardGold(); free = true;
                        permanentIncome = Math.addExact(permanentIncome, delta);
                        detail = "一次性等级奖励，资格由场景事件明确给出";
                    }
                }
                case STAGE_WIN -> {
                    requireQualified(event);
                    StageCfg stage = configs.get(StageCfg.class, requiredConfigId(event));
                    ChapterCfg chapter = configs.get(ChapterCfg.class, stage.chapterId());
                    String previousStage = previousStageId(stage, chapter);
                    if (scenario.cityLevel() < chapter.requireMainLevel()
                            || previousStage != null && !firstStageWins.contains(previousStage)) {
                        detail = "章节主城等级或前置关卡未满足";
                        status = "REJECTED";
                        break;
                    }
                    long cost = Math.multiplyExact(stage.staminaCost(), event.count());
                    var settled = ResourceSettlement.settle(stamina, staminaCap, staminaCfg.basePerHour(), staminaLastSettle, now);
                    stamina = settled.current();
                    staminaLastSettle = settled.lastSettle();
                    if (cost > stamina) { detail = "体力不足，生产路径拒绝整笔事件"; status = "REJECTED"; }
                    else {
                        stamina -= cost;
                        delta = Math.multiplyExact(stage.rewardGold(), event.count());
                        free = true;
                        if (firstStageWins.add(stage.id())) {
                            long wonInChapter = firstStageWins.stream().map(id -> configs.get(StageCfg.class, id))
                                    .filter(row -> row.chapterId().equals(chapter.id())).count();
                            if (wonInChapter >= chapter.stageCount() && firstChapterClaims.add(chapter.id())) {
                                delta = Math.addExact(delta, chapter.rewardGold());
                                permanentIncome = Math.addExact(permanentIncome, chapter.rewardGold());
                                stamina = Math.min(staminaCap, Math.addExact(stamina, chapter.rewardStamina()));
                            }
                        }
                        detail = "逐次胜利奖励；首次完整通关章节时追加宝箱";
                    }
                }
                case MONSTER_WIN -> {
                    requireQualified(event);
                    MapmonsterCfg monster = configs.get(MapmonsterCfg.class, requiredConfigId(event));
                    String day = DayKey.of(now);
                    if (!day.equals(monsterDay)) { monsterDay = day; monsterWins = 0; }
                    long maxDaily = configs.longParam("MONSTER_HUNT_DAILY_LIMIT");
                    long cost = Math.multiplyExact(monster.staminaCost(), event.count());
                    if (event.count() > maxDaily - monsterWins) { detail = "超过配置的每日讨伐上限"; status = "REJECTED"; }
                    else {
                        var settled = ResourceSettlement.settle(stamina, staminaCap, staminaCfg.basePerHour(), staminaLastSettle, now);
                        stamina = settled.current(); staminaLastSettle = settled.lastSettle();
                        if (cost > stamina) { detail = "体力不足，生产路径拒绝整笔事件"; status = "REJECTED"; }
                        else {
                            stamina -= cost; monsterWins += event.count();
                            delta = Math.multiplyExact(monster.dropGold(), event.count()); free = true;
                            detail = "按胜利次数发放配置掉落，频率由场景明确提供";
                        }
                    }
                }
                case SEASON_RANK -> {
                    requireQualified(event);
                    if (event.seasonId() == null || event.seasonId().isBlank() || event.rank() < 0)
                        throw new IllegalArgumentException("赛季结算需提供 seasonId 与冻结榜名次");
                    if (!claimKeys.add("season:" + event.seasonId())) { detail = "该赛季结算已处理"; status = "NOOP"; }
                    else {
                        long top = configs.longParam("SEASON_REWARDED_TOP_N");
                        if (event.rank() > 0 && event.rank() <= top) {
                            long coin = Math.multiplyExact(configs.longParam("SEASON_COIN_PER_RANK"), top - event.rank() + 1);
                            delta = coin / 2; free = true;
                        }
                        if (delta == 0) status = "NOOP";
                        detail = "冻结榜名次公式；不读取 SeasonCfg.rewardGold";
                    }
                }
                case WAR_GOAL_CLAIM -> {
                    if (!claimKeys.add("war:" + requiredConfigId(event))) {
                        status = "NOOP"; detail = "该战事全服目标已领取";
                    } else {
                        delta = configs.longParam("WAR_SERVER_GOAL_GOLD"); free = true;
                        detail = "战事标识、国籍、达标及领取窗口资格由场景提供";
                    }
                }
                case MAIL_CLAIM -> {
                    OverflowMail mail = overflowMails.remove(requiredConfigId(event));
                    if (mail == null) {
                        status = "REJECTED"; detail = "溢出邮件不存在、已领取或已过期";
                    } else {
                        delta = mail.amount(); sourceType = mail.sourceType(); sourceKey = mail.sourceKey();
                        detail = "领取溢出邮件；原来源=" + sourceType + "，原事件=" + sourceKey;
                    }
                }
                case CHEST_OPEN, ITEM_USE -> {
                    if (event.origin() == null)
                        throw new IllegalArgumentException("道具必须提供原始来源 origin");
                    if (event.type() == Type.CHEST_OPEN) {
                        ChestCfg chest = configs.get(ChestCfg.class, requiredConfigId(event));
                        if (event.seed() == null) throw new IllegalArgumentException("开箱必须提供 seed");
                        if (event.count() > chest.maxBatchCount()) {
                            status = "REJECTED"; detail = "超过配置的单次开箱上限";
                            break;
                        }
                        List<ChestOpener.Drop> drops = configs.all(ChestDropCfg.class).stream()
                                .filter(row -> row.chestId().equals(chest.id()))
                                .map(row -> new ChestOpener.Drop(row.rewardId(), RewardType.valueOf(row.rewardType().name()),
                                        row.weight(), row.count(), row.rare())).toList();
                        var rewards = ChestOpener.openBatch(new ChestOpener.Table(chest.id(), drops, chest.pityThreshold()),
                                event.seed(), Math.toIntExact(event.count()));
                        for (var reward : rewards) {
                            if (reward.type() == RewardType.RESOURCE && "GOLD".equals(reward.id()))
                                delta = Math.addExact(delta, reward.count());
                        }
                        detail = "复用 ChestOpener 批内保底，seed=" + event.seed();
                    } else {
                        ItemCfg item = configs.get(ItemCfg.class, requiredConfigId(event));
                        if (item.effectKind() != ItemCfg.EffectKind.GRANT_RESOURCE || !"GOLD".equals(item.effectTarget())) {
                            status = "EXCLUDED"; detail = "该道具不直接产生金币";
                            break;
                        }
                        delta = Math.multiplyExact(item.effectValue(), event.count());
                        detail = "按道具实际数量与 effectValue 换取金币";
                    }
                    switch (event.origin()) {
                        case FREE -> free = true;
                        case PAID, OPS -> otherIncome = Math.addExact(otherIncome, delta);
                        case TRANSFER -> transferIn = Math.addExact(transferIn, delta);
                    }
                    detail += "；持有与来源由场景确认，origin=" + event.origin();
                }
                case GACHA_PULL -> {
                    GachaCfg pool = configs.get(GachaCfg.class, requiredConfigId(event));
                    if (event.count() != 1 && event.count() != 10) throw new IllegalArgumentException("抽卡只接受单抽或十连");
                    long used = newbiePulls.getOrDefault(pool.id(), 0L);
                    if (pool.lifetimeLimit() > 0 && event.count() > pool.lifetimeLimit() - used) { detail = "超过卡池终身限抽"; status = "REJECTED"; }
                    else if (!"GOLD".equals(pool.costResource())) { detail = "该卡池消耗道具，金币模型跳过"; status = "EXCLUDED"; }
                    else {
                        delta = -Math.multiplyExact(pool.costCount(), event.count());
                        if (balance < -delta) detail = "金币不足，生产路径拒绝消费";
                        else { newbiePulls.put(pool.id(), used + event.count()); detail = "配置金币成本"; }
                    }
                }
                case SHOP_BUY -> {
                    ShopCfg shop = configs.get(ShopCfg.class, requiredConfigId(event));
                    if (shop.priceCurrency() != ShopCfg.PriceCurrency.GOLD) { detail = "该商品使用非金币货币"; status = "EXCLUDED"; }
                    else if (scenario.cityLevel() < shop.requireMainLevel()) { detail = "主城等级不足"; status = "REJECTED"; }
                    else {
                        String period = switch (shop.refreshType()) {
                            case DAILY -> DayKey.of(now);
                            case WEEKLY -> WeekKey.of(now);
                            case SEASON -> event.seasonId() == null ? "" : event.seasonId();
                            case NONE -> "LIFETIME";
                        };
                        if (period.isBlank()) throw new IllegalArgumentException("赛季商店事件必须提供 seasonId");
                        String key = shop.id() + ':' + period;
                        long already = shopCounts.getOrDefault(key, 0L);
                        if (shop.limitCount() > 0 && event.count() > shop.limitCount() - already) { detail = "超过配置限购"; status = "REJECTED"; }
                        else {
                            delta = -Math.multiplyExact(shop.price(), event.count());
                            if (balance < -delta) detail = "金币不足，生产路径拒绝消费";
                            else { shopCounts.put(key, already + event.count()); detail = "配置价格与限购周期"; }
                        }
                    }
                }
                case STAMINA_BUY -> {
                    String day = DayKey.of(now);
                    if (!day.equals(staminaBuyDay)) { staminaBuyDay = day; staminaBuys = 0; }
                    long limit = configs.longParam("STAMINA_BUY_DAILY_LIMIT");
                    if (staminaBuys >= limit) { detail = "超过配置的每日体力购买次数"; status = "REJECTED"; }
                    else {
                        long times = Math.min(event.count(), limit - staminaBuys);
                        long total = 0;
                        for (long i = 0; i < times; i++) {
                            long base = FixedPoint.of(configs.longParam("STAMINA_BUY_COST_BASE"));
                            long growth = configs.fixedParam("STAMINA_BUY_COST_GROWTH");
                            total = Math.addExact(total, FixedPoint.truncate(FixedPoint.mul(base,
                                    FixedPoint.powInt(growth, Math.toIntExact(staminaBuys + i)))));
                        }
                        delta = -total;
                        if (balance < -delta) detail = "金币不足，生产路径拒绝消费";
                        else {
                            var settled = ResourceSettlement.settle(stamina, staminaCap, staminaCfg.basePerHour(), staminaLastSettle, now);
                            stamina = Math.min(staminaCap, Math.addExact(settled.current(),
                                    Math.multiplyExact(configs.longParam("STAMINA_BUY_AMOUNT"), times)));
                            staminaLastSettle = settled.lastSettle(); staminaBuys += times;
                            detail = "按当日剩余次数成交" + times + "次，递增价计费并按体力上限截断";
                        }
                    }
                }
                case ALLIANCE_CREATE -> { requireQualified(event); delta = -configs.longParam("ALLIANCE_CREATE_COST_GOLD"); detail = "建盟等级、空闲身份及名称资格由场景断言"; }
                case ALLIANCE_DONATION -> {
                    requireQualified(event);
                    String key = "donation:" + DayKey.of(now);
                    if (claimKeys.contains(key)) { detail = "当日金币档已捐献"; status = "REJECTED"; }
                    else {
                        delta = -configs.longParam("DONATE_TIER_GOLD_COST");
                        if (balance >= -delta) claimKeys.add(key);
                        detail = "联盟成员及档位资格由场景断言，每业务日限一次";
                    }
                }
                case DIRECT_SPEEDUP -> {
                    requireQualified(event);
                    JsonNode row = configs.rawTable("city_rule").rowsById().get("city_rule_gold_speedup_cost");
                    if (row == null || !row.hasNonNull("value")) throw new IllegalStateException("缺少 city_rule_gold_speedup_cost");
                    delta = -row.get("value").asLong(); detail = "单次固定时长金币直加速；活动队列资格由场景断言";
                }
                case PAID_CREDIT, OPS_CREDIT, TRANSFER_IN -> {
                    requireAmount(event); delta = event.amount();
                    if (event.type() == Type.TRANSFER_IN) transferIn = Math.addExact(transferIn, delta);
                    else otherIncome = Math.addExact(otherIncome, delta);
                    detail = "独立非免费收入";
                }
                case TRANSFER_OUT -> { requireAmount(event); delta = -event.amount(); detail = "独立资金转移"; }
                case REFUND -> {
                    if (event.reverses() == null || event.reverses().isBlank()) throw new IllegalArgumentException("退款必须指定 reverses 原消费事件键");
                    long original = debitKeys.getOrDefault(event.reverses(), 0L);
                    long refunded = refundsByDebit.getOrDefault(event.reverses(), 0L);
                    long amount = event.amount() == 0 ? original - refunded : event.amount();
                    if (original == 0 || amount <= 0 || amount > original - refunded) { detail = "退款金额无对应原消费或超过原支出"; status = "REJECTED"; }
                    else { delta = amount; refundsByDebit.put(event.reverses(), refunded + amount); detail = "模拟直接钱包退款，超过容量部分未到账"; }
                }
            }

            if (delta < 0 && balance < -delta) {
                delta = 0;
                ledger.add(new Entry(event.at(), event.key(), event.type(), 0, balance, "REJECTED", "金币不足；" + detail));
                continue;
            }
            // 收入统计是原始奖励总额，邮件领取只移动已有资产。退款复用生产直接 grant 的截断语义。
            if (free && delta > 0) freeIncome = Math.addExact(freeIncome, delta);
            if (delta > 0) {
                if (event.type() != Type.MAIL_CLAIM && event.type() != Type.REFUND)
                    incomeBySource.merge(sourceType, delta, Math::addExact);
                long credited = Math.min(delta, goldCap - balance);
                long overflow = delta - credited;
                if (event.type() == Type.REFUND) {
                    refunds = Math.addExact(refunds, credited);
                    refundUncredited = Math.addExact(refundUncredited, overflow);
                } else if (overflow > 0) {
                    long expiresAt = Math.addExact(now, Math.multiplyExact(configs.longParam("MAIL_RETENTION_DAYS"), 86_400_000L));
                    overflowMails.put(event.key(), new OverflowMail(overflow, expiresAt, sourceType, sourceKey));
                }
                if (event.type() != Type.REFUND && credited > 0)
                    walletCreditsBySource.merge(sourceType, credited, Math::addExact);
                if (event.type() == Type.MAIL_CLAIM) mailClaimed = Math.addExact(mailClaimed, credited);
                detail += "；请求=" + delta + "，钱包入账=" + credited + "，超容量=" + overflow;
                delta = credited;
            }
            balance = Math.addExact(balance, delta);
            if (delta < 0 && event.type() != Type.TRANSFER_OUT) {
                spending = Math.addExact(spending, -delta);
                spendingByUse.merge(event.type(), -delta, Math::addExact);
                debitKeys.put(event.key(), -delta);
            }
            if (event.type() == Type.TRANSFER_OUT && delta < 0) transferOut = Math.addExact(transferOut, -delta);
            if (!"REJECTED".equals(status)) eventKeys.put(event.key(), event);
            ledger.add(new Entry(event.at(), event.key(), event.type(), delta, balance, status, detail));
        }
        long expected = Math.subtractExact(Math.subtractExact(Math.addExact(Math.addExact(Math.addExact(
                Math.addExact(initial, freeIncome), otherIncome), transferIn), refunds), spending), transferOut);
        overflowExpired = Math.addExact(overflowExpired, expireMail(overflowMails, endMs));
        long overflowPending = 0;
        Map<Type, Long> overflowBySource = new LinkedHashMap<>();
        for (OverflowMail mail : overflowMails.values()) {
            overflowPending = Math.addExact(overflowPending, mail.amount());
            overflowBySource.merge(mail.sourceType(), mail.amount(), Math::addExact);
        }
        if (Math.addExact(Math.addExact(balance, overflowPending), overflowExpired) != expected)
            throw new IllegalStateException("金币账本守恒校验失败");
        return new Result(initial, balance, freeIncome, otherIncome, spending, refunds, transferIn, transferOut,
                overflowPending, overflowExpired, mailClaimed, refundUncredited, permanentIncome,
                incomeBySource, spendingByUse, walletCreditsBySource, overflowBySource, ledger);
    }

    private static long expireMail(Map<String, OverflowMail> mails, long now) {
        long expired = 0;
        var iterator = mails.values().iterator();
        while (iterator.hasNext()) {
            OverflowMail mail = iterator.next();
            if (now >= mail.expiresAt()) {
                expired = Math.addExact(expired, mail.amount());
                iterator.remove();
            }
        }
        return expired;
    }

    public void printScenario(Scenario scenario) {
        Result result = simulate(scenario);
        System.out.printf("=== 金币条件账本 · %d 日 · 主城%d级 ===%n", scenario.days(), scenario.cityLevel());
        System.out.printf("期初=%d 免费收入=%d 其他收入=%d 消费=%d 退款=%d 转入=%d 转出=%d 期末=%d%n",
                result.initial(), result.freeIncome(), result.otherIncome(), result.spending(), result.refunds(),
                result.transferIn(), result.transferOut(), result.ending());
        System.out.printf("待领溢出=%d 已过期=%d 邮件转入钱包=%d 退款未到账=%d%n",
                result.overflowPending(), result.overflowExpired(), result.mailClaimed(), result.refundUncredited());
        System.out.printf("一次性免费收入=%d 循环/条件免费收入=%d%n", result.permanentIncome(), result.freeIncome() - result.permanentIncome());
        System.out.println("原始收入按来源=" + result.incomeBySource());
        System.out.println("实际支出按用途=" + result.spendingByUse());
        System.out.println("钱包实际收入按原来源=" + result.walletCreditsBySource());
        System.out.println("待领溢出按原来源=" + result.overflowBySource());
        for (Entry entry : result.entries())
            System.out.printf("%s %-18s %+d -> %d %-10s %s%n", entry.at(), entry.type(), entry.delta(),
                    entry.balance(), entry.result(), entry.detail());
        Map<Type, Long> totals = new LinkedHashMap<>();
        for (Entry entry : result.entries()) {
            totals.merge(entry.type(), entry.delta(), Math::addExact);
        }
        System.out.println("事件分类净额=" + totals);
        System.out.println("业务日期末余额=" + dailyBalances(scenario, result));
        System.out.println("金币不足阻断次数=" + goldBlocked(result));
    }

    public void printConditionalModels() {
        System.out.println("条件情景账本：2026-11-01北京04:00起；既定等级、胜利和领取资格为输入条件，按配置结算收支。");
        for (int days : List.of(30, 90, 180)) {
            for (var model : conditionalScenarios(days).entrySet()) {
                Result result = simulate(model.getValue());
                long rejected = result.entries().stream().filter(e -> "REJECTED".equals(e.result())).count();
                System.out.printf("%3d日 %s 免费收入=%d 消费=%d 期末=%d 待领溢出=%d 已过期=%d 拒绝事件=%d 金币不足=%d%n",
                        days, model.getKey(), result.freeIncome(), result.spending(), result.ending(),
                        result.overflowPending(), result.overflowExpired(), rejected, goldBlocked(result));
                System.out.println("  一次性=" + result.permanentIncome() + " 收入来源=" + result.incomeBySource()
                        + " 实际钱包收入=" + result.walletCreditsBySource() + " 支出用途=" + result.spendingByUse());
                System.out.println("  业务日期末余额=" + dailyBalances(model.getValue(), result));
            }
        }
        System.out.println("战斗次数、等级与日周常达成为情景条件。普通资源、刷新、行军、战损、补兵及长期可达性继续独立验证。");
        System.out.println("价格差异保留：直加速读取 city_rule_gold_speedup_cost，商店1小时建造令读取 shop 配置价。");
    }

    public Map<String, Scenario> conditionalScenarios(int days) {
        Map<String, Scenario> scenarios = new LinkedHashMap<>();
        Set<DayOfWeek> everyDay = Set.of(DayOfWeek.values());
        List<String> soloQuests = List.of("quest_daily_01", "quest_daily_02");
        List<String> socialQuests = List.of("quest_daily_01", "quest_daily_02", "quest_daily_03");
        scenarios.put("仅签到·主城1", dailyScenario(days, everyDay, List.of(), 1, 0, false, 1, false));
        scenarios.put("休闲四日训练", dailyScenario(days,
                Set.of(DayOfWeek.MONDAY, DayOfWeek.WEDNESDAY, DayOfWeek.FRIDAY, DayOfWeek.SUNDAY),
                List.of("quest_daily_02"), 1, 0, false, 3, true));
        scenarios.put("日常低阶PvE·主城5", dailyScenario(days, everyDay, soloQuests, 1, 3, false, 5, true));
        scenarios.put("协作全达成·主城12", dailyScenario(days, everyDay, socialQuests, 5, 3, true, 12, true));
        scenarios.put("Lv40条件压力", dailyScenario(days, everyDay, List.of(), 40, 1, false, 40, false));
        return scenarios;
    }

    private Scenario dailyScenario(int days, Set<DayOfWeek> activeDays, List<String> dailyQuests,
                                   int monsterLevel, int dailyWins, boolean weekly, int cityLevel, boolean consumes) {
        OffsetDateTime start = OffsetDateTime.parse("2026-11-01T04:00:00+08:00");
        List<Event> events = new ArrayList<>();
        LocalDate first = start.toLocalDate();
        Map<String, Long> activityWins = new HashMap<>();
        Set<String> activityClaimed = new HashSet<>();
        MapmonsterCfg monster = configs.all(MapmonsterCfg.class).stream().filter(m -> m.level() == monsterLevel).findFirst().orElseThrow();
        if (consumes) {
            // 输入快照假定这些档位的免费等级奖励均未领取，不把主城等级当作模拟升级结果。
            for (LevelRewardCfg row : configs.all(LevelRewardCfg.class)) {
                if (row.level() <= cityLevel) events.add(scenarioEvent(start.plusMinutes(5), "level-" + row.id(),
                        Type.LEVEL_REWARD_CLAIM, row.id(), 1));
            }
        }
        for (int day = 0; day < days; day++) {
            LocalDate date = first.plusDays(day);
            if (!activeDays.contains(date.getDayOfWeek())) continue;
            OffsetDateTime at = date.atTime(5, 0).atOffset(DayKey.CALENDAR_ZONE);
            events.add(new Event(at, "signin-" + date, Type.SIGN_IN, null, 1, true, null, null, 0, 0, null));
            for (int win = 1; win <= dailyWins; win++) events.add(new Event(at.plusMinutes(10L + win),
                    "monster-" + date + '-' + win, Type.MONSTER_WIN, monster.id(), 1, true, null, null, 0, 0, null));
            for (String id : dailyQuests)
                events.add(scenarioEvent(at.plusMinutes(20), "quest-" + date + '-' + id, Type.QUEST_CLAIM, id, 1));
            for (ActivityCfg row : configs.all(ActivityCfg.class)) {
                if (Boolean.TRUE.equals(row.retired()) || row.cycleMonths() == null) continue;
                var window = activityWindow(row, start.toInstant().toEpochMilli(), at.toInstant().toEpochMilli());
                if (at.toInstant().toEpochMilli() < window.startAt() || !window.contains(at.toInstant().toEpochMilli())) continue;
                String key = row.id() + '-' + window.startAt();
                long wins = activityWins.merge(key, (long) dailyWins, Math::addExact);
                if (wins >= row.conditionValue() && activityClaimed.add(key))
                    events.add(new Event(at.plusMinutes(25), "activity-" + key, Type.ACTIVITY_CLAIM, row.id(),
                            1, true, Long.toString(window.startAt()), null, 0, 0, null));
            }
            if (weekly && date.getDayOfWeek() == DayOfWeek.SUNDAY && day >= 6) {
                for (String id : List.of("quest_weekly_01", "quest_weekly_02"))
                    events.add(new Event(date.atTime(23, 0).atOffset(DayKey.CALENDAR_ZONE), "quest-" + date + '-' + id,
                            Type.QUEST_CLAIM, id, 1, true, null, null, 0, 0, null));
            }
            if (consumes) {
                events.add(scenarioEvent(at.plusHours(1), "supply-" + date, Type.SHOP_BUY, "shop_res_wood_10k", 1));
                if (date.getDayOfWeek() == DayOfWeek.SUNDAY) {
                    events.add(scenarioEvent(at.plusHours(2), "stamina-" + date, Type.STAMINA_BUY, null, 1));
                    events.add(scenarioEvent(at.plusHours(3), "gacha-" + date, Type.GACHA_PULL, "gacha_pool_standard", 1));
                }
                if (weekly) events.add(scenarioEvent(at.plusHours(4), "donate-" + date, Type.ALLIANCE_DONATION, null, 1));
                if (day == 0 && cityLevel >= 5) {
                    for (int stage = 1; stage <= 10; stage++)
                        events.add(scenarioEvent(at.plusMinutes(30L + stage), "first-stage-" + stage,
                                Type.STAGE_WIN, "stage_01_%02d".formatted(stage), 1));
                }
                if (day > 0 && cityLevel >= 5)
                    events.add(scenarioEvent(at.plusMinutes(40), "stage-repeat-" + date, Type.STAGE_WIN, "stage_01_10", 1));
            }
        }
        return new Scenario(start, days, cityLevel, events);
    }

    private static Event scenarioEvent(OffsetDateTime at, String key, Type type, String configId, long count) {
        return new Event(at, key, type, configId, count, true, null, null, 0, 0, null);
    }

    /** 无事件的日期沿用前一日余额，避免休闲情景把停玩日从曲线隐去。 */
    static Map<String, Long> dailyBalances(Scenario scenario, Result result) {
        Map<String, Long> balances = new LinkedHashMap<>();
        int cursor = 0;
        long balance = result.initial();
        long finish = scenario.startAt().plusDays(scenario.days()).toInstant().toEpochMilli();
        LocalDate date = DayKey.businessDateOf(scenario.startAt().toInstant().toEpochMilli());
        while (date.atTime(DayKey.RESET_HOUR, 0).toInstant(DayKey.CALENDAR_ZONE).toEpochMilli() < finish) {
            long end = Math.min(finish, date.plusDays(1).atTime(DayKey.RESET_HOUR, 0)
                    .toInstant(DayKey.CALENDAR_ZONE).toEpochMilli());
            while (cursor < result.entries().size() && result.entries().get(cursor).at().toInstant().toEpochMilli() < end)
                balance = result.entries().get(cursor++).balance();
            balances.put(DayKey.of(date.atTime(DayKey.RESET_HOUR, 0).toInstant(DayKey.CALENDAR_ZONE).toEpochMilli()), balance);
            date = date.plusDays(1);
        }
        return balances;
    }

    private static long goldBlocked(Result result) {
        return result.entries().stream().filter(e -> "REJECTED".equals(e.result()) && e.detail().contains("金币不足")).count();
    }

    private String previousStageId(StageCfg stage, ChapterCfg chapter) {
        if (stage.stageNo() > 1) return "stage_%02d_%02d".formatted(chapter.chapterNo(), stage.stageNo() - 1);
        if (chapter.preChapter() == null || chapter.preChapter().isBlank()) return null;
        ChapterCfg previous = configs.get(ChapterCfg.class, chapter.preChapter());
        return "stage_%02d_%02d".formatted(previous.chapterNo(), previous.stageCount());
    }

    private Set<String> completedChapters(Set<String> clearedStages) {
        Set<String> completed = new HashSet<>();
        for (ChapterCfg chapter : configs.all(ChapterCfg.class)) {
            long cleared = clearedStages.stream().map(id -> configs.get(StageCfg.class, id))
                    .filter(stage -> stage.chapterId().equals(chapter.id())).count();
            if (cleared >= chapter.stageCount()) completed.add(chapter.id());
        }
        return completed;
    }

    /** 日历主题按配置锚点开窗，账号在已开放窗口中进入仍可参与。旧滚动活动假设开服时刻等于场景起点。 */
    static ActivityWindow.Span activityWindow(ActivityCfg row, long scenarioStart, long now) {
        if (row.cycleMonths() == null) {
            if (row.cycleAnchorAt() != null || row.cycleMonthOffset() != null || row.cycleDay() != null)
                throw new IllegalArgumentException("主题活动日历字段不完整");
            return ActivityWindow.current(scenarioStart, row.durationDays(), now);
        }
        if (row.cycleAnchorAt() == null || row.cycleMonthOffset() == null || row.cycleDay() == null
                || row.cycleMonths() < 1 || row.cycleMonths() > 12 || row.cycleMonthOffset() < 0
                || row.cycleMonthOffset() >= row.cycleMonths() || row.cycleDay() < 1 || row.cycleDay() > 28
                || row.durationDays() <= 0 || row.cycleDay() + row.durationDays() > 29)
            throw new IllegalArgumentException("主题活动日历不合法");
        var anchorTime = Instant.ofEpochMilli(row.cycleAnchorAt()).atOffset(DayKey.CALENDAR_ZONE);
        if (anchorTime.getDayOfMonth() != 1 || anchorTime.getHour() != DayKey.RESET_HOUR
                || anchorTime.getMinute() != 0 || anchorTime.getSecond() != 0 || anchorTime.getNano() != 0)
            throw new IllegalArgumentException("主题活动锚点必须是北京时间每月1日04:00");
        LocalDate anchor = anchorTime.toLocalDate();
        LocalDate date = DayKey.businessDateOf(Math.max(now, row.cycleAnchorAt()));
        long months = ChronoUnit.MONTHS.between(YearMonth.from(anchor), YearMonth.from(date));
        long cycle = months / row.cycleMonths();
        LocalDate startDate = anchor.plusMonths(Math.addExact(Math.multiplyExact(cycle, row.cycleMonths()), row.cycleMonthOffset()))
                .withDayOfMonth(row.cycleDay().intValue());
        long end = startDate.plusDays(row.durationDays()).atTime(DayKey.RESET_HOUR, 0).toInstant(DayKey.CALENDAR_ZONE).toEpochMilli();
        if (now >= end) startDate = startDate.plusMonths(row.cycleMonths());
        long start = startDate.atTime(DayKey.RESET_HOUR, 0).toInstant(DayKey.CALENDAR_ZONE).toEpochMilli();
        end = startDate.plusDays(row.durationDays()).atTime(DayKey.RESET_HOUR, 0).toInstant(DayKey.CALENDAR_ZONE).toEpochMilli();
        return new ActivityWindow.Span(start, end);
    }

    private static boolean samePayload(Event previous, Event next) {
        return previous.at().toInstant().equals(next.at().toInstant())
                && previous.type() == next.type() && Objects.equals(previous.configId(), next.configId())
                && previous.count() == next.count() && previous.qualified() == next.qualified()
                && Objects.equals(previous.windowId(), next.windowId()) && Objects.equals(previous.seasonId(), next.seasonId())
                && previous.rank() == next.rank() && previous.amount() == next.amount()
                && Objects.equals(previous.reverses(), next.reverses())
                && Objects.equals(previous.seed(), next.seed()) && previous.origin() == next.origin();
    }

    private static boolean requiresQualification(Type type) {
        return switch (type) {
            case QUEST_CLAIM, ACTIVITY_CLAIM, LEVEL_REWARD_CLAIM, STAGE_WIN, MONSTER_WIN, SEASON_RANK,
                    WAR_GOAL_CLAIM, ALLIANCE_CREATE, ALLIANCE_DONATION, DIRECT_SPEEDUP, CHEST_OPEN, ITEM_USE -> true;
            default -> false;
        };
    }
    private static String requiredConfigId(Event event) {
        if (event.configId() == null || event.configId().isBlank()) throw new IllegalArgumentException("事件必须有 configId: " + event.key());
        return event.configId();
    }
    private static void requireQualified(Event event) {
        if (!event.qualified()) throw new IllegalArgumentException("事件缺少生产资格证明: " + event.key());
    }
    private static void requireAmount(Event event) {
        if (event.amount() <= 0) throw new IllegalArgumentException(event.type() + " 必须提供正 amount");
    }
    private static void requireObject(JsonNode node, String name) {
        if (node == null || !node.isObject()) throw new IllegalArgumentException(name + " 必须是 JSON 对象");
    }
    private static void requireOnly(JsonNode node, Set<String> allowed, String name) {
        node.fieldNames().forEachRemaining(field -> { if (!allowed.contains(field)) throw new IllegalArgumentException(name + " 有未知字段: " + field); });
    }
    private static String requiredText(JsonNode node, String field) {
        if (!node.hasNonNull(field) || !node.get(field).isTextual() || node.get(field).asText().isBlank())
            throw new IllegalArgumentException("缺少文本字段 " + field);
        return node.get(field).asText();
    }
    private static String optionalText(JsonNode node, String field) {
        return node.hasNonNull(field) ? requiredText(node, field) : null;
    }
    private static int requiredInt(JsonNode node, String field) {
        if (!node.hasNonNull(field) || !node.get(field).isIntegralNumber() || !node.get(field).canConvertToInt())
            throw new IllegalArgumentException("缺少整数 " + field);
        return node.get(field).asInt();
    }
    private static long optionalLong(JsonNode node, String field, long fallback) {
        if (!node.has(field)) return fallback;
        if (!node.get(field).isIntegralNumber() || !node.get(field).canConvertToLong()) throw new IllegalArgumentException(field + " 必须是整数");
        return node.get(field).asLong();
    }
    private static boolean optionalBoolean(JsonNode node, String field, boolean fallback) {
        if (!node.has(field)) return fallback;
        if (!node.get(field).isBoolean()) throw new IllegalArgumentException(field + " 必须是布尔值");
        return node.get(field).asBoolean();
    }
}
