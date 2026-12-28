package com.ironoath.config;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.ironoath.config.cfg.SeasonCfg;
import com.ironoath.config.model.GlobalCfg;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Set;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 配置表热更的证据（B16 §5 / 验收 7：修改配置表后客户端拉取新版本，不改包生效）。
 *
 * <p><b>这条链路此前是断的</b>：`reload(单表)` 早就写好并有用例，但它在生产代码里**零调用** ——
 * 改一张表只能重启。本测试盯的是新加的全量热更，两条性质各一条用例：
 * 改完真的生效、坏表不会把服务打成半套配置。
 *
 * <p><b>为什么用真实表做夹具</b>：热更判定与业务读取之间的关系（global 索引要不要一起换）
 * 只有拿真表才看得出来；自造一张两行的小表验不出「global 的强类型索引没跟着换」这类事故。
 */
class ConfigRegistryReloadTest {

    /** 从工作目录往上找仓库根：surefire 的 cwd 是模块目录，写死相对路径在别处会解析失败。 */
    private static Path locateRepoConfigDir() {
        for (Path cursor = Path.of("").toAbsolutePath(); cursor != null; cursor = cursor.getParent()) {
            Path candidate = cursor.resolve("contract/config");
            if (Files.isDirectory(candidate)) {
                return candidate;
            }
        }
        throw new IllegalStateException("找不到 contract/config 目录");
    }

    /** 把真实配置目录复制到临时目录：热更要改文件，不能在仓库里动手。 */
    private static Path copyOfRealConfig(Path tempDir) throws IOException {
        Path source = locateRepoConfigDir();
        Path target = tempDir.resolve("config");
        Files.createDirectories(target);
        try (Stream<Path> files = Files.list(source)) {
            for (Path file : files.filter(p -> p.getFileName().toString().endsWith(".json")).toList()) {
                Files.copy(file, target.resolve(file.getFileName()), StandardCopyOption.REPLACE_EXISTING);
            }
        }
        return target;
    }

    private static void rewriteParam(Path dir, String table, String paramId, long newValue) throws IOException {
        Path file = dir.resolve(table + ".json");
        String json = Files.readString(file, StandardCharsets.UTF_8);
        int at = json.indexOf("\"id\": \"" + paramId + "\"");
        assertThat(at).as("夹具里找不到参数 %s（表变了就改这里）", paramId).isGreaterThan(0);
        int valueAt = json.indexOf("\"value\":", at);
        String tail = json.substring(valueAt);
        String updated = tail.replaceFirst("\"value\":\\s*\\d+", "\"value\": " + newValue);
        Files.writeString(file, json.substring(0, valueAt) + updated, StandardCharsets.UTF_8);
    }

    @Test
    @DisplayName("改表之后不重启就生效：数值读出来是新的")
    void reloadAppliesNewValuesWithoutRestart(@TempDir Path tempDir) throws Exception {
        Path dir = copyOfRealConfig(tempDir);
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(dir);
        long before = registry.longParam("TRACK_BATCH_MAX_SIZE");

        rewriteParam(dir, "global", "TRACK_BATCH_MAX_SIZE", before + 7);
        registry.reloadAllFromDirectory(dir);

        assertThat(registry.longParam("TRACK_BATCH_MAX_SIZE"))
                .as("热更的全部意义就是这条：改文件之后不重启就该读到新值")
                .isEqualTo(before + 7);
    }

    @Test
    @DisplayName("坏表让整次热更原地不动：旧值照常读得到，服务不受影响")
    void brokenTableLeavesEverythingUntouched(@TempDir Path tempDir) throws Exception {
        Path dir = copyOfRealConfig(tempDir);
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(dir);
        long before = registry.longParam("TRACK_BATCH_MAX_SIZE");

        // 先把一张好表改成新值（这次改动本该生效），再把另一张表弄坏 —— 整次热更必须什么都不做
        rewriteParam(dir, "global", "TRACK_BATCH_MAX_SIZE", before + 7);
        Path broken = dir.resolve("unit.json");
        Files.writeString(broken, "{ \"table\": \"unit\", \"version\": 1, \"rows\": [ {", StandardCharsets.UTF_8);

        assertThatThrownBy(() -> registry.reloadAllFromDirectory(dir))
                .as("校验失败要响亮抛出，而不是部分生效")
                .isInstanceOf(ConfigException.class);

        assertThat(registry.longParam("TRACK_BATCH_MAX_SIZE"))
                .as("热更最坏的结果不是「没热上」，而是「热了一半」—— 那会留下一份没人设计过的表组合")
                .isEqualTo(before);
    }

    @ParameterizedTest
    @CsvSource({
            "SEASON_ARCHIVE_RETENTION,0", "SEASON_ARCHIVE_RETENTION,4294967297",
            "SEASON_REWARDED_TOP_N,0", "SEASON_REWARDED_TOP_N,4294967297",
            "SEASON_SETTLE_PAGE_SIZE,-1", "SEASON_SETTLE_PAGE_SIZE,0",
            "SEASON_SETTLE_PAGE_SIZE,4294967296", "SEASON_COIN_PER_RANK,-1",
            "SEASON_COIN_PER_RANK,18446744073709551617",
            "SEASON_COIN_PER_RANK,4611686018427387904",
            "SEASON_COIN_PER_RANK,4000000000000000000",
            "SEASON_SETTLE_BOARD,\"UNKNOWN\"", "SEASON_REWARDED_TOP_N,1.5"
    })
    @DisplayName("赛季结算参数越界时拒绝初载与两种热更，原表和全局索引保持一致")
    void rejectsInvalidSettlementConfig(String id, String value, @TempDir Path temp) throws IOException {
        Path dir = copyOfRealConfig(temp);
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(dir);
        var original = registry.rawTable("global");
        GlobalCfg published = registry.getGlobal(id);
        Path file = dir.resolve("global.json");
        var table = ConfigRegistry.parse(Files.readString(file));
        for (var row : table.path("rows")) {
            if (id.equals(row.path("id").asText())) {
                ((ObjectNode) row).set("value", ConfigRegistry.parse(value));
            } else if ("SEASON_REWARDED_TOP_N".equals(row.path("id").asText())) {
                ((ObjectNode) row).put("value", 2);
            }
        }
        Files.writeString(file, table.toString());
        assertThatThrownBy(() -> ConfigRegistry.loadFromDirectory(dir))
                .as("初载应拒绝 %s=%s", id, value)
                .isInstanceOf(ConfigException.class).hasMessageContaining(id);
        assertThatThrownBy(() -> registry.reload("global", GlobalCfg.class, table.toString()))
                .isInstanceOf(ConfigException.class).hasMessageContaining(id);
        assertThat(registry.rawTable("global")).isSameAs(original);
        assertThat(registry.getGlobal(id)).isSameAs(published);
        assertThatThrownBy(() -> registry.reloadAllFromDirectory(dir))
                .isInstanceOf(ConfigException.class).hasMessageContaining(id);
        assertThat(registry.rawTable("global")).isSameAs(original);
        assertThat(registry.getGlobal(id)).isSameAs(published);
    }

    @ParameterizedTest
    @ValueSource(strings = {"SEASON_REWARDED_TOP_N", "SEASON_COIN_PER_RANK",
            "SEASON_ARCHIVE_RETENTION", "SEASON_SETTLE_PAGE_SIZE", "SEASON_SETTLE_BOARD", "all"})
    @DisplayName("配置含赛季表时，缺结算键不得初载、单表替换或整表发布")
    void missingSettlementKeyBlocksPublication(String missing, @TempDir Path temp) throws IOException {
        Path dir = copyOfRealConfig(temp);
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(dir);
        var original = registry.rawTable("global");
        long sentinel = registry.longParam("TRACK_BATCH_MAX_SIZE");
        rewriteParam(dir, "global", "TRACK_BATCH_MAX_SIZE", sentinel + 7);
        Path file = dir.resolve("global.json");
        var table = ConfigRegistry.parse(Files.readString(file));
        var rows = (ArrayNode) table.path("rows");
        var keys = Set.of("SEASON_SETTLE_BOARD", "SEASON_REWARDED_TOP_N", "SEASON_COIN_PER_RANK",
                "SEASON_ARCHIVE_RETENTION", "SEASON_SETTLE_PAGE_SIZE");
        int count = rows.size();
        for (int i = count - 1; i >= 0; i--) {
            String key = rows.get(i).path("id").asText();
            if ("all".equals(missing) ? keys.contains(key) : missing.equals(key)) {
                rows.remove(i);
            }
        }
        assertThat(count - rows.size()).isEqualTo("all".equals(missing) ? keys.size() : 1);
        String expected = "all".equals(missing) ? "SEASON_SETTLE_PAGE_SIZE" : missing;
        Files.writeString(file, table.toString());
        assertThatThrownBy(() -> ConfigRegistry.loadFromDirectory(dir))
                .isInstanceOf(ConfigException.class).hasMessageContaining(expected);
        assertThatThrownBy(() -> registry.reload("global", GlobalCfg.class, table.toString()))
                .isInstanceOf(ConfigException.class).hasMessageContaining(expected);
        assertThat(registry.rawTable("global")).isSameAs(original);
        assertThat(registry.longParam("TRACK_BATCH_MAX_SIZE")).isEqualTo(sentinel);
        assertThatThrownBy(() -> registry.reloadAllFromDirectory(dir))
                .isInstanceOf(ConfigException.class).hasMessageContaining(expected);
        assertThat(registry.rawTable("global")).isSameAs(original);
        assertThat(registry.longParam("TRACK_BATCH_MAX_SIZE")).isEqualTo(sentinel);
    }

    @Test
    void standaloneGlobalNeedsNoSeasonKeys() {
        var table = ConfigRegistry.parse("""
                { "table":"global", "version":1,
                  "fieldTypes":{"id":"STRING_KEY", "valueType":"ENUM:LONG,DECIMAL,BOOL,STRING", "value":"AUTO:valueType"},
                  "rows":[{"id":"OK_LONG","valueType":"LONG","value":8}] }
                """);
        assertThat(ConfigValidator.validateTable("global", table)).isEmpty();
    }

    @Test
    @DisplayName("单价可为零，三个正整数上界和全榜恰好 long 上界均可发布")
    void allowsSettlementBoundaries(@TempDir Path temp) throws IOException {
        Path dir = copyOfRealConfig(temp);
        rewriteParam(dir, "global", "SEASON_ARCHIVE_RETENTION", Integer.MAX_VALUE);
        rewriteParam(dir, "global", "SEASON_REWARDED_TOP_N", Integer.MAX_VALUE);
        rewriteParam(dir, "global", "SEASON_SETTLE_PAGE_SIZE", Integer.MAX_VALUE);
        rewriteParam(dir, "global", "SEASON_COIN_PER_RANK", 0);
        ConfigRegistry registry = ConfigRegistry.loadFromDirectory(dir);
        assertThat(registry.longParam("SEASON_COIN_PER_RANK")).isZero();
        rewriteParam(dir, "global", "SEASON_REWARDED_TOP_N", 1);
        rewriteParam(dir, "global", "SEASON_COIN_PER_RANK", Long.MAX_VALUE);
        registry.reloadAllFromDirectory(dir);
        assertThat(registry.longParam("SEASON_COIN_PER_RANK")).isEqualTo(Long.MAX_VALUE);
    }

    @Test
    @DisplayName("精简配置可不启用赛季，首次热加赛季表必须先补齐全局结算参数")
    void addingSeasonRequiresCompleteGlobals(@TempDir Path temp) throws IOException {
        Path dir = copyOfRealConfig(temp);
        String season = Files.readString(Files.move(dir.resolve("season.json"), temp.resolve("season.json")));
        Path global = dir.resolve("global.json");
        String original = Files.readString(global);
        var table = ConfigRegistry.parse(original);
        var rows = (ArrayNode) table.path("rows");
        for (int i = rows.size() - 1; i >= 0; i--) {
            if ("SEASON_SETTLE_PAGE_SIZE".equals(rows.get(i).path("id").asText())) {
                rows.remove(i);
            }
        }
        Files.writeString(global, table.toString());
        var registry = ConfigRegistry.loadFromDirectory(dir);
        assertThatThrownBy(() -> registry.reload("season", SeasonCfg.class, season))
                .isInstanceOf(ConfigException.class).hasMessageContaining("SEASON_SETTLE_PAGE_SIZE");
        registry.reload("global", GlobalCfg.class, original);
        registry.reload("season", SeasonCfg.class, season);
        assertThat(registry.all(SeasonCfg.class)).isNotEmpty();
    }
}
