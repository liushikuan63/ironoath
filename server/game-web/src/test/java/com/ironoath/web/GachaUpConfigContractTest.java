package com.ironoath.web;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.common.json.JsonUtils;
import com.ironoath.common.num.FixedPoint;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigException;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.GachaCfg;
import com.ironoath.core.gacha.GachaEngine;
import com.ironoath.core.gacha.GachaLogStore;
import com.ironoath.core.gacha.GachaStateRepository;
import com.ironoath.core.gacha.Tier;
import com.ironoath.core.hero.HeroRepository;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.lock.PlayerLock;
import com.ironoath.core.reward.RewardPorts;
import com.ironoath.core.reward.RewardService;
import com.ironoath.web.dto.generated.GachaProbItem;
import com.ironoath.web.dto.generated.GachaProbResp;
import com.ironoath.web.quest.QuestEvents;
import com.ironoath.web.reward.ServerSeedSource;
import com.ironoath.web.service.GachaAppService;
import com.ironoath.web.service.GachaPoolFactory;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;

/** 真实表的独立副本验证 UP 参数消费与发布边界，不热更 Spring 共享注册表。 */
class GachaUpConfigContractTest {
    private static final String LIMITED = "gacha_pool_limited_ssr01";
    private static final String NEWBIE = "gacha_pool_newbie";
    private static final String STANDARD = "gacha_pool_standard";
    private static Map<String, String> sourceTables;

    @BeforeAll
    static void readSourceTables() throws IOException {
        Path root = Path.of("").toAbsolutePath();
        while (root != null && !Files.isDirectory(root.resolve("contract/config"))) {
            root = root.getParent();
        }
        if (root == null) {
            throw new IOException("找不到 contract/config，无法验证真实 UP 配置");
        }
        Map<String, String> tables = new LinkedHashMap<>();
        try (var paths = Files.list(root.resolve("contract/config"))) {
            for (Path path : paths.filter(p -> p.toString().endsWith(".json"))
                    .filter(p -> !p.getFileName().toString().startsWith("_"))
                    .filter(p -> !p.getFileName().toString().startsWith("."))
                    .sorted().toList()) {
                String name = path.getFileName().toString();
                tables.put(name.substring(0, name.length() - ".json".length()), Files.readString(path));
            }
        }
        sourceTables = Map.copyOf(tables);
    }

    @Test
    @DisplayName("真实表保留新手 SR 与限定 SSR 的 50%/3，标准池显式 0/0")
    void realDefaultsStayUnchanged() {
        ConfigRegistry configs = ConfigRegistry.loadFromJson(sourceTables);
        GachaPoolFactory factory = new GachaPoolFactory(configs);
        for (String id : new String[]{NEWBIE, LIMITED}) {
            GachaCfg cfg = configs.get(GachaCfg.class, id);
            assertThat(cfg.upShare()).isEqualTo(FixedPoint.parse("0.50"));
            assertThat(cfg.upGuaranteeAfter()).isEqualTo(3L);
            assertThat(factory.pool(cfg).upShareFixed()).isEqualTo(cfg.upShare());
            assertThat(factory.pool(cfg).upGuaranteeAfter()).isEqualTo(cfg.upGuaranteeAfter());
            assertDisclosure(configs, cfg, factory, id.equals(NEWBIE) ? Tier.SR : Tier.SSR, 4L, 7L);
        }
        GachaCfg standard = configs.get(GachaCfg.class, STANDARD);
        GachaEngine.Pool engine = factory.pool(standard);
        assertThat(standard.upShare()).isZero();
        assertThat(standard.upGuaranteeAfter()).isZero();
        assertThat(engine.upTier()).isNull();
        assertThat(engine.upShareFixed()).isZero();
        assertThat(engine.upGuaranteeAfter()).isZero();
        GachaProbResp response = service(configs, factory).probability(STANDARD);
        assertThat(response.items()).noneMatch(GachaProbItem::isUp);
        assertThat(response.pityRule().ssrUpGuarantee()).isZero();
        assertTierTotals(standard, response);
    }

    static Stream<Arguments> upPools() {
        return Stream.of(Arguments.of(LIMITED, Tier.SSR), Arguments.of(NEWBIE, Tier.SR));
    }

    static Stream<Arguments> comprehensiveUpRates() {
        return Stream.of(
                Arguments.of("0.0001", 0L, 300L, 0L),
                Arguments.of("0.0001", 1L, 300L, 300L),
                Arguments.of("0.50", 3L, 300L, 171L),
                Arguments.of("0.25", 4L, 300L, 109L),
                Arguments.of("0.25", 4L, 174L, 63L),
                Arguments.of("0.25", 4L, 175L, 64L),
                Arguments.of("0.25", 4L, 176L, 64L),
                Arguments.of("0.50", 3L, 7L, 4L),
                Arguments.of("0.50", 13L, 8_191L, 4_096L),
                Arguments.of("0.50", 14L, 10_000L, 5_000L),
                Arguments.of("0.50", 2L, 3L, 2L),
                Arguments.of("0.0001", 2L, 10_000L, 5_000L),
                Arguments.of("0.0001", 3L, 10_000L, 3_333L),
                Arguments.of("1", 3L, 300L, 300L),
                Arguments.of("0.50", 3L, 0L, 0L),
                Arguments.of("0.9999", 270_000L, 9_999L, 9_998L),
                Arguments.of("0.0001", 269_999L, 10_000L, 1L),
                Arguments.of("0.0001", 270_000L, 10_000L, 1L),
                Arguments.of("0.0001", Long.MAX_VALUE, 300L, 0L));
    }

    @ParameterizedTest
    @MethodSource("comprehensiveUpRates")
    @DisplayName("逐武将综合公示包含强保，独立有理数反例覆盖舍入与极大阈值")
    void individualDisclosureIncludesUpGuarantee(String share, long guarantee, long tierRate, long expected) {
        ObjectNode table = gacha();
        ObjectNode configured = row(table, LIMITED);
        configured.put("upShare", share).put("upGuaranteeAfter", guarantee);
        configured.put("ssrChance", java.math.BigDecimal.valueOf(tierRate, 4).toPlainString());
        configured.put("srChance", "0").put("rChance", "0")
                .put("nChance", java.math.BigDecimal.valueOf(10_000L - tierRate, 4).toPlainString());
        ConfigRegistry configs = registry(table);
        GachaCfg cfg = configs.get(GachaCfg.class, LIMITED);
        GachaProbResp response = service(configs, new GachaPoolFactory(configs)).probability(LIMITED);
        assertThat(response.items()).filteredOn(GachaProbItem::isUp).singleElement()
                .extracting(GachaProbItem::rateFixed).isEqualTo(expected);
        assertTierTotals(cfg, response);
    }

    @Test
    @DisplayName("该档只有UP武将时，引擎回退与综合公示均把整个档位分给UP")
    void onlyCandidateGetsTheWholeTier() {
        ConfigRegistry configs = ConfigRegistry.loadFromJson(sourceTables);
        GachaEngine.Pool original = new GachaPoolFactory(configs).pool(configs.get(GachaCfg.class, LIMITED));
        Map<Tier, List<String>> heroes = new LinkedHashMap<>(original.heroesByTier());
        heroes.put(Tier.SSR, List.of(original.upHeroId()));
        GachaEngine.Pool single = new GachaEngine.Pool(original.poolId(), original.baseChances(),
                original.ssrPity(), original.srPity(), heroes, original.upHeroId(), 1L, 0L);
        assertThat(GachaPoolFactory.disclosedUpRate(single, 300L)).isEqualTo(300L);
        assertThat(GachaEngine.draw(single, 42L, 10_000, new GachaEngine.Counters(0L, 0L, 0L)).draws())
                .filteredOn(draw -> draw.tier() == Tier.SSR)
                .allMatch(draw -> draw.heroId().equals(original.upHeroId()));
    }

    @ParameterizedTest
    @MethodSource("upPools")
    @DisplayName("默认50%及第三次强保的真实引擎长期UP份额接近4/7")
    void actualEngineIncludesTheGuaranteeInItsUpShare(String id, Tier tier) {
        ConfigRegistry configs = ConfigRegistry.loadFromJson(sourceTables);
        GachaEngine.Pool pool = new GachaPoolFactory(configs).pool(configs.get(GachaCfg.class, id));
        GachaEngine.Batch batch = GachaEngine.draw(pool, 42_424_242L, 200_000,
                new GachaEngine.Counters(0L, 0L, 0L));
        long tierCount = batch.draws().stream().filter(draw -> draw.tier() == tier).count();
        long upCount = batch.draws().stream().filter(draw -> draw.heroId().equals(pool.upHeroId())).count();
        assertThat(tierCount).isGreaterThan(1_000L);
        assertThat(Math.abs(upCount * 7L - tierCount * 4L)).isLessThan(tierCount / 7L);
    }

    @ParameterizedTest
    @MethodSource("upPools")
    @DisplayName("隔离 25%/4 配置同时驱动实际池与逐武将公示，UP 档位不写死 SSR")
    void configuredParametersReachFactoryAndDisclosure(String id, Tier tier) {
        ObjectNode table = gacha();
        row(table, id).put("upShare", "0.25").put("upGuaranteeAfter", 4L);
        ConfigRegistry configs = registry(table);
        GachaCfg cfg = configs.get(GachaCfg.class, id);
        GachaPoolFactory factory = new GachaPoolFactory(configs);
        GachaEngine.Pool engine = factory.pool(cfg);
        assertThat(engine.upShareFixed()).isEqualTo(FixedPoint.parse("0.25"));
        assertThat(engine.upGuaranteeAfter()).isEqualTo(4L);
        assertThat(engine.upTier()).isEqualTo(tier);
        assertDisclosure(configs, cfg, factory, tier, 64L, 175L);
    }

    @ParameterizedTest
    @ValueSource(longs = {0L, 1L})
    @DisplayName("强保 0 关闭、1 立即启用，配置原值到达池与公示")
    void zeroAndOneGuaranteesKeepTheirMeaning(long guarantee) {
        ObjectNode table = gacha();
        ObjectNode configured = row(table, LIMITED);
        configured.put("upShare", "0.0001").put("upGuaranteeAfter", guarantee);
        configured.put("ssrBaseChance", "1").put("srBaseChance", "0")
                .put("rBaseChance", "0").put("nBaseChance", "0");
        ConfigRegistry configs = registry(table);
        GachaCfg cfg = configs.get(GachaCfg.class, LIMITED);
        GachaPoolFactory factory = new GachaPoolFactory(configs);
        GachaEngine.Pool engine = factory.pool(cfg);
        assertThat(engine.upGuaranteeAfter()).isEqualTo(guarantee);
        assertThat(service(configs, factory).probability(LIMITED).pityRule().ssrUpGuarantee())
                .isEqualTo(guarantee);
        GachaEngine.Batch batch = GachaEngine.draw(engine, 424242L, 10,
                new GachaEngine.Counters(0L, 0L, 999L));
        if (guarantee == 1L) {
            assertThat(batch.draws()).allMatch(draw -> draw.heroId().equals(cfg.upHeroId()));
        } else {
            assertThat(batch.draws()).anyMatch(draw -> !draw.heroId().equals(cfg.upHeroId()));
        }
    }

    @Test
    @DisplayName("工厂不把无 UP 池的残留参数静默清零，领域校验仍能拒绝旁路误配")
    void factoryDoesNotMaskInvalidNoUpParameters() {
        ConfigRegistry configs = ConfigRegistry.loadFromJson(sourceTables);
        GachaPoolFactory factory = new GachaPoolFactory(configs);
        GachaCfg cfg = spy(configs.get(GachaCfg.class, STANDARD));
        doReturn(2500L).when(cfg).upShare();
        assertThatThrownBy(() -> factory.pool(cfg))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("没有 upHeroId");
        doReturn(0L).when(cfg).upShare();
        doReturn(4L).when(cfg).upGuaranteeAfter();
        assertThatThrownBy(() -> factory.pool(cfg))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("没有 upHeroId");
    }

    static Stream<Arguments> invalidParameters() {
        return Stream.of(
                Arguments.of(LIMITED, "upShare", "\"0\""),
                Arguments.of(LIMITED, "upShare", "\"1.0001\""),
                Arguments.of(LIMITED, "upShare", "\"-0.25\""),
                Arguments.of(LIMITED, "upShare", "0.25"),
                Arguments.of(LIMITED, "upShare", "null"),
                Arguments.of(LIMITED, "upShare", "MISSING"),
                Arguments.of(LIMITED, "upShare", "\"not_decimal\""),
                Arguments.of(LIMITED, "upShare", "\"0.00001\""),
                Arguments.of(LIMITED, "upGuaranteeAfter", "-1"),
                Arguments.of(LIMITED, "upGuaranteeAfter", "1.5"),
                Arguments.of(LIMITED, "upGuaranteeAfter", "\"4\""),
                Arguments.of(LIMITED, "upGuaranteeAfter", "null"),
                Arguments.of(LIMITED, "upGuaranteeAfter", "MISSING"),
                Arguments.of(LIMITED, "upGuaranteeAfter", "9223372036854775808"),
                Arguments.of(STANDARD, "upShare", "\"0.25\""),
                Arguments.of(STANDARD, "upGuaranteeAfter", "1"));
    }

    @ParameterizedTest
    @MethodSource("invalidParameters")
    @DisplayName("非法 UP 配置加载与两种热更均拒绝，失败保留旧强类型与原始表")
    void invalidParametersNeverPublish(String id, String field, String jsonValue,
                                       @TempDir Path directory) throws IOException {
        ObjectNode changed = gacha();
        ObjectNode target = row(changed, id);
        if (jsonValue.equals("MISSING")) {
            target.remove(field);
        } else {
            target.set(field, JsonUtils.readTree(jsonValue));
        }
        Map<String, String> badTables = tablesWith(changed);
        assertThatThrownBy(() -> ConfigRegistry.loadFromJson(badTables))
                .isInstanceOf(ConfigException.class).hasMessageContaining(field);

        ConfigRegistry configs = ConfigRegistry.loadFromJson(sourceTables);
        GachaCfg previous = configs.get(GachaCfg.class, id);
        String previousRaw = JsonUtils.toJson(configs.rawTable("gacha").rows());
        assertThatThrownBy(() -> configs.reload("gacha", GachaCfg.class, changed.toString()))
                .isInstanceOf(ConfigException.class).hasMessageContaining(field);
        assertUnchanged(configs, id, previous, previousRaw);

        writeTables(directory, badTables);
        assertThatThrownBy(() -> configs.reloadAllFromDirectory(directory))
                .isInstanceOf(ConfigException.class).hasMessageContaining(field);
        assertUnchanged(configs, id, previous, previousRaw);
    }

    @Test
    @DisplayName("旧版完整配置缺少 UP 两列时拒绝加载及热更，不能回填旧常量")
    void oldTableWithoutUpColumnsIsRejected(@TempDir Path directory) throws IOException {
        ObjectNode old = gacha();
        old.put("version", 3);
        ObjectNode declarations = (ObjectNode) old.path("fieldTypes");
        for (String field : new String[]{"upShare", "upGuaranteeAfter"}) {
            declarations.remove(field);
            old.path("rows").forEach(item -> ((ObjectNode) item).remove(field));
        }
        assertThatThrownBy(() -> registry(old)).isInstanceOf(ConfigException.class)
                .hasMessageContaining("gacha.fieldTypes.upShare")
                .hasMessageContaining("gacha.fieldTypes.upGuaranteeAfter");
        ConfigRegistry configs = ConfigRegistry.loadFromJson(sourceTables);
        GachaCfg previous = configs.get(GachaCfg.class, LIMITED);
        String previousRaw = JsonUtils.toJson(configs.rawTable("gacha").rows());
        assertThatThrownBy(() -> configs.reload("gacha", GachaCfg.class, old.toString()))
                .isInstanceOf(ConfigException.class).hasMessageContaining("必须声明为必填");
        assertUnchanged(configs, LIMITED, previous, previousRaw);
        writeTables(directory, tablesWith(old));
        assertThatThrownBy(() -> configs.reloadAllFromDirectory(directory))
                .isInstanceOf(ConfigException.class).hasMessageContaining("必须声明为必填");
        assertUnchanged(configs, LIMITED, previous, previousRaw);
    }

    private static void assertUnchanged(ConfigRegistry configs, String id, GachaCfg previous,
                                         String previousRaw) {
        assertThat(configs.get(GachaCfg.class, id)).isEqualTo(previous);
        assertThat(JsonUtils.toJson(configs.rawTable("gacha").rows())).isEqualTo(previousRaw);
    }

    private static void assertDisclosure(ConfigRegistry configs, GachaCfg cfg,
                                         GachaPoolFactory factory, Tier tier, long numerator, long denominator) {
        GachaProbResp response = service(configs, factory).probability(cfg.id());
        assertThat(response.items()).filteredOn(GachaProbItem::isUp).singleElement().satisfies(item -> {
            assertThat(item.heroId()).isEqualTo(cfg.upHeroId());
            assertThat(item.rarity().name()).isEqualTo(tier.name());
            assertThat(item.rateFixed()).isEqualTo(
                    GachaPoolFactory.disclosedRate(cfg, tier) * numerator / denominator);
        });
        assertThat(response.pityRule().ssrUpGuarantee()).isEqualTo(cfg.upGuaranteeAfter());
        assertThat(response.disclosureText()).isEqualTo(cfg.disclosureText());
        assertTierTotals(cfg, response);
    }

    private static void assertTierTotals(GachaCfg cfg, GachaProbResp response) {
        assertThat(response.items()).allMatch(item -> item.rateFixed() >= 0L);
        for (Tier tier : Tier.values()) {
            long total = response.items().stream().filter(item -> item.rarity().name().equals(tier.name()))
                    .mapToLong(GachaProbItem::rateFixed).sum();
            assertThat(total).as("%s 的 %s 逐武将公示之和", cfg.id(), tier)
                    .isEqualTo(GachaPoolFactory.disclosedRate(cfg, tier));
        }
        assertThat(response.items().stream().mapToLong(GachaProbItem::rateFixed).sum())
                .isEqualTo(FixedPoint.SCALE);
    }

    private static GachaAppService service(ConfigRegistry configs, GachaPoolFactory factory) {
        return new GachaAppService(configs, mock(HeroRepository.class), factory,
                mock(GachaStateRepository.class), mock(GachaLogStore.class),
                mock(RewardPorts.Bag.class), mock(RewardPorts.Wallet.class), mock(RewardService.class),
                mock(PlayerLock.class), mock(IdempotencyStore.class), new TimeService(() -> 1_700_000_000_000L),
                mock(ServerSeedSource.class), mock(QuestEvents.class));
    }

    private static ObjectNode gacha() {
        return (ObjectNode) JsonUtils.readTree(sourceTables.get("gacha"));
    }

    private static ObjectNode row(ObjectNode table, String id) {
        for (var row : table.path("rows")) {
            if (id.equals(row.path("id").asText())) {
                return (ObjectNode) row;
            }
        }
        throw new AssertionError("配置缺少卡池 " + id);
    }

    private static Map<String, String> tablesWith(ObjectNode table) {
        Map<String, String> tables = new LinkedHashMap<>(sourceTables);
        tables.put("gacha", table.toString());
        return tables;
    }

    private static ConfigRegistry registry(ObjectNode table) {
        return ConfigRegistry.loadFromJson(tablesWith(table));
    }

    private static void writeTables(Path directory, Map<String, String> tables) throws IOException {
        for (var entry : tables.entrySet()) {
            Files.writeString(directory.resolve(entry.getKey() + ".json"), entry.getValue(), StandardCharsets.UTF_8);
        }
    }
}
