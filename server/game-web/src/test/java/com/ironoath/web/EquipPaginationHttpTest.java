package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.hero.HeroInstance;
import com.ironoath.core.hero.HeroRepository;
import com.ironoath.core.hero.HeroRoster;
import com.ironoath.web.dto.generated.EquipForgeBlockReason;
import com.ironoath.web.dto.generated.EquipInstanceListView;
import com.ironoath.web.dto.generated.EquipInstanceView;
import com.ironoath.web.dto.generated.EquipRarity;
import com.ironoath.web.dto.generated.EquipSlot;
import com.ironoath.web.dto.generated.HeroEquipReq;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.equip.EquipAppService;
import com.ironoath.web.equip.EquipPages;
import com.ironoath.web.security.PlayerIdentityVerifier;
import com.ironoath.web.service.HeroAppService;
import com.ironoath.web.service.PlayerInitService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/** 用内存账号跑真实控制器、结算、追踪过滤器和响应增强器。只量成功的完整 UTF-8 信封。 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class EquipPaginationHttpTest {
    private static final String PATH = "/equip/instances";
    private static final String TRACE = "\"\\".repeat(32);
    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper mapper;
    @Autowired private ConfigRegistry configs;
    @Autowired private PlayerInitService init;
    @Autowired private InventoryRepository inventories;
    @Autowired private HeroRepository heroes;
    @Autowired private HeroAppService heroService;
    @Autowired private EquipPages pages;
    @MockBean private PlayerIdentityVerifier verifier;

    private String player(int count) {
        String id = init.init(new PlayerInitReq("req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(),
                "装备分页", 1_700_000_000_000L, "")).playerId();
        if (count == 0) return id;
        Inventory bag = new Inventory(count);
        var rows = IntStream.rangeClosed(1, count)
                .mapToObj(i -> new Inventory.EquipInstance("e" + i, "eq_iron_sword", i % 11, false)).toList();
        bag.restore(Map.of(), rows, count, count + 1, key -> false);
        assertThat(inventories.insertIfAbsent(id, bag)).isTrue();
        return id;
    }

    private void wearLast(String player, int count) {
        HeroRoster roster = new HeroRoster();
        roster.restoreHero(new HeroInstance("hero_ssr_01", 25, 0L, 1, 0, 1, 1));
        heroes.insertIfAbsent(player, roster);
        heroService.equip(player, new HeroEquipReq("req-" + UUID.randomUUID(),
                "hero_ssr_01", EquipSlot.WEAPON, "e" + count));
    }

    private byte[] body(String player, MockHttpServletRequestBuilder request) throws Exception {
        if (player != null) request.header("X-Player-Id", player);
        var response = mvc.perform(request.header("X-Trace-Id", TRACE)).andReturn().getResponse();
        assertThat(response.getStatus()).isEqualTo(200);
        return response.getContentAsByteArray();
    }

    private JsonNode success(byte[] bytes) throws Exception {
        JsonNode root = mapper.readTree(bytes);
        assertThat(root.required("code").intValue()).isZero();
        assertThat(root.required("traceId").textValue()).isEqualTo(TRACE);
        assertThat(root.required("serverNow").longValue()).isPositive();
        return root.required("data");
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1, 216})
    void pagesMatchEveryLegacyRowWithinTheWireBudget(int count) throws Exception {
        String id = player(count);
        if (count > 1) wearLast(id, count);
        long budget = configs.longParam("PERF_PAYLOAD_MAX_BYTES");
        byte[] legacy = body(id, get(PATH));
        JsonNode old = success(legacy);
        assertThat(old.size()).isEqualTo(2);
        assertThat(old.required("instances").size()).isEqualTo(count);
        assertThat(success(body(id, get(PATH).param("paged", "false"))).required("instances"))
                .isEqualTo(old.required("instances"));
        var assembled = mapper.createArrayNode();
        List<Integer> lengths = new ArrayList<>();
        String snapshot = null;
        do {
            var request = get(PATH).param("paged", "true");
            if (snapshot != null) request.param("snapshot", snapshot).param("offset", String.valueOf(assembled.size()));
            byte[] bytes = body(id, request);
            JsonNode data = success(bytes);
            assertThat(bytes.length).isLessThanOrEqualTo((int) budget);
            lengths.add(bytes.length);
            assertThat(data.required("offset").intValue()).isEqualTo(assembled.size());
            assertThat(data.required("totalCount").intValue()).isEqualTo(count);
            assertThat(data.required("serverNow").longValue()).isPositive();
            if (snapshot == null) snapshot = data.required("snapshot").textValue();
            assertThat(snapshot).matches("[a-f0-9]{64}").isEqualTo(data.required("snapshot").textValue());
            JsonNode rows = data.required("instances");
            assertThat(rows.isArray()).isTrue();
            if (count > 0) {
                assertThat(rows.size()).isPositive();
                assertThat(bytes.length).isGreaterThan(new String(bytes, StandardCharsets.UTF_8).length());
            }
            rows.forEach(assembled::add);
        } while (assembled.size() < count);
        assertThat(assembled).isEqualTo(old.required("instances"));
        if (count > 1) {
            assertThat(legacy.length).isGreaterThan((int) budget);
            assertThat(lengths.size()).isGreaterThan(2);
            assertThat(assembled.get(count - 1).required("wornByHeroId").textValue()).isEqualTo("hero_ssr_01");
        }
        System.out.printf("B16 rows=%d legacy=%d limit=%d pages=%s%n", count, legacy.length, budget, lengths);
    }

    @Test
    void lateChangeAfterTwoPagesRequiresRestartAndDeliversTheNewTail() throws Exception {
        int count = 317;
        String id = player(count);
        JsonNode first = success(body(id, get(PATH).param("paged", "true")));
        String version = first.required("snapshot").textValue();
        int start = first.required("instances").size();
        JsonNode second = success(body(id, next(String.valueOf(start), version)));
        int cursor = start + second.required("instances").size();
        assertThat(cursor).isBetween(start + 1, count - 1);
        wearLast(id, count);
        reject(id, next(String.valueOf(cursor), version), ErrorCode.PARAM_INVALID);
        reject(player(count), next(String.valueOf(cursor), version), ErrorCode.PARAM_INVALID);

        // 已交付两页也不能拼接新快照。重读后按真实信封大小核对，包含被转义的追踪号。
        int limit = Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"));
        byte[] full = body(id, get(PATH));
        var expected = success(full).required("instances");
        var received = mapper.createArrayNode();
        List<Integer> lengths = new ArrayList<>();
        String fresh = null;
        do {
            var request = fresh == null ? get(PATH).param("paged", "true") : next(String.valueOf(received.size()), fresh);
            byte[] bytes = body(id, request);
            assertThat(bytes.length).isLessThanOrEqualTo(limit);
            lengths.add(bytes.length);
            var data = success(bytes);
            if (fresh == null) fresh = data.required("snapshot").textValue();
            assertThat(fresh).isNotEqualTo(version);
            assertThat(data.required("snapshot").textValue()).isEqualTo(fresh);
            assertThat(data.required("offset").intValue()).isEqualTo(received.size());
            assertThat(data.required("totalCount").intValue()).isEqualTo(count);
            var rows = data.required("instances");
            assertThat(rows.size()).isPositive();
            rows.forEach(received::add);
        } while (received.size() < count);
        assertThat(received).isEqualTo(expected);
        assertThat(received.get(count - 1).required("wornByHeroId").textValue()).isEqualTo("hero_ssr_01");
        System.out.printf("B16 restart cursor=%d rows=%d full=%d limit=%d pages=%s%n",
                cursor, count, full.length, limit, lengths);
    }

    private void reject(String player, MockHttpServletRequestBuilder request, ErrorCode error) throws Exception {
        JsonNode root = mapper.readTree(body(player, request));
        assertThat(root.required("code").intValue()).isEqualTo(error.code());
        assertThat(root.path("data").isNull() || root.path("data").isMissingNode()).isTrue();
    }

    @Test
    void validSnapshotDoesNotReplaceTheIdentityCheckOnAnyPage() throws Exception {
        String id = player(100);
        when(verifier.productionReady()).thenReturn(true);
        when(verifier.verify(new PlayerIdentityVerifier.Claim(id, null, PATH)))
                .thenReturn(PlayerIdentityVerifier.Verdict.deny("缺少测试票据"));
        when(verifier.verify(new PlayerIdentityVerifier.Claim(id, "fixture", PATH)))
                .thenReturn(PlayerIdentityVerifier.Verdict.allow());
        reject(id, get(PATH), ErrorCode.PLAYER_IDENTITY_UNVERIFIED);
        reject(id, get(PATH).param("paged", "true"), ErrorCode.PLAYER_IDENTITY_UNVERIFIED);
        JsonNode first = success(body(id, get(PATH).param("paged", "true")
                .header("Authorization", "Bearer fixture")));
        String offset = String.valueOf(first.required("instances").size());
        String version = first.required("snapshot").textValue();
        reject(id, next(offset, version), ErrorCode.PLAYER_IDENTITY_UNVERIFIED);
        JsonNode tail = success(body(id, next(offset, version).header("Authorization", "Bearer fixture")));
        assertThat(tail.required("offset").intValue()).isEqualTo(first.required("instances").size());
    }

    @Test
    void continuationIsBoundToThePlayerAndAllRowsEvenOutsideTheFirstPage() throws Exception {
        String id = player(100);
        JsonNode first = success(body(id, get(PATH).param("paged", "true")));
        int offset = first.required("instances").size();
        assertThat(offset).isBetween(1, 99);
        String version = first.required("snapshot").textValue();
        reject(null, get(PATH).param("paged", "true"), ErrorCode.PARAM_INVALID);
        reject(" ", get(PATH).param("paged", "true"), ErrorCode.PLAYER_NOT_FOUND);
        reject(player(100), next(String.valueOf(offset), version), ErrorCode.PARAM_INVALID);
        reject(id, next(String.valueOf(offset), "0".repeat(64)), ErrorCode.PARAM_INVALID);
        wearLast(id, 100);
        reject(id, next(String.valueOf(offset), version), ErrorCode.PARAM_INVALID);
        assertThat(success(body(id, get(PATH).param("paged", "true"))).required("snapshot").textValue())
                .isNotEqualTo(version);
    }

    private MockHttpServletRequestBuilder next(String offset, String snapshot) {
        return get(PATH).param("paged", "true").param("offset", offset).param("snapshot", snapshot);
    }

    @Test
    void cursorRequiresAPairAndACanonicalInRangeOffset() throws Exception {
        String id = player(2);
        String version = pages.page(id, null, null).snapshot();
        for (String offset : List.of("", "0", "01", "-1", "+1", " 1", "1.0", "2", "3", "2147483648", "12345678901")) {
            reject(id, next(offset, version), ErrorCode.PARAM_INVALID);
        }
        for (String invalid : List.of("", "a".repeat(63), "A".repeat(64), "g".repeat(64))) {
            reject(id, next("1", invalid), ErrorCode.PARAM_INVALID);
        }
        reject(id, get(PATH).param("paged", "true").param("offset", "1"), ErrorCode.PARAM_INVALID);
        reject(id, get(PATH).param("paged", "true").param("snapshot", version), ErrorCode.PARAM_INVALID);
        reject(id, get(PATH).param("offset", "1").param("snapshot", version), ErrorCode.PARAM_INVALID);
        reject(id, get(PATH).param("paged", "false").param("offset", "1"), ErrorCode.PARAM_INVALID);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "1", "on", "yes", " true ", "bogus"})
    void ambiguousPageModesNeverFallBackToTheUnboundedResponse(String mode) throws Exception {
        reject(player(1), get(PATH).param("paged", mode), ErrorCode.PARAM_INVALID);
    }

    @Test
    void oneOversizedRowFailsInsteadOfReturningANonAdvancingPage() {
        EquipAppService service = mock(EquipAppService.class);
        var row = new EquipInstanceView("e1", "eq_iron_sword",
                "剑".repeat(Math.toIntExact(configs.longParam("PERF_PAYLOAD_MAX_BYTES"))),
                EquipSlot.WEAPON, EquipRarity.N, 0, 10, 120000L, 0, 0, 840L, true, EquipForgeBlockReason.NONE, null);
        when(service.list("sample")).thenReturn(new EquipInstanceListView(List.of(row), 1L));
        assertThatThrownBy(() -> new EquipPages(service, mapper, configs).page("sample", null, null))
                .isInstanceOfSatisfying(BizException.class, ex -> assertThat(ex.errorCode()).isEqualTo(ErrorCode.SYSTEM_ERROR));
    }

    @Test
    void repeatedParametersAreRejected() throws Exception {
        String id = player(2);
        String version = pages.page(id, null, null).snapshot();
        reject(id, get(PATH).param("paged", "false", "true"), ErrorCode.PARAM_INVALID);
        reject(id, next("1", version).param("offset", "1"), ErrorCode.PARAM_INVALID);
        reject(id, next("1", version).param("snapshot", version), ErrorCode.PARAM_INVALID);
    }
}
