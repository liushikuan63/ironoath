package com.ironoath.web;

import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigException;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ChestCfg;
import com.ironoath.config.cfg.ChestDropCfg;
import com.ironoath.config.cfg.ItemCfg;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.bag.InventoryRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.reward.RewardPorts;
import com.ironoath.core.reward.RewardService;
import com.ironoath.web.dto.generated.ItemUseReq;
import com.ironoath.web.dto.generated.OpenBatchReq;
import com.ironoath.web.lock.InJvmPlayerLock;
import com.ironoath.web.reward.RewardNames;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.service.BagAppService;
import com.ironoath.web.service.CityAppService;
import com.ironoath.web.store.memory.InMemoryIdempotencyStore;
import com.ironoath.web.tech.TechAppService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** 坏配置用独立注册表替身构造，验证公开服务入口与原异常原因，不改 Spring 共享配置。 */
class BagPublicErrorTest {

    private static final String PLAYER = "private-fixture-player";
    private static final String ITEM = "private-fixture-item";
    private final ConfigRegistry configs = mock(ConfigRegistry.class);
    private final InventoryRepository inventories = mock(InventoryRepository.class);
    private final RewardPorts.Bag bag = mock(RewardPorts.Bag.class);
    private final PlayerRepository players = mock(PlayerRepository.class);
    private final RewardService rewards = mock(RewardService.class);
    private final BagAppService service = new BagAppService(configs, inventories, bag, players,
            new InJvmPlayerLock(), new InMemoryIdempotencyStore(), new TimeService(() -> 1000L),
            rewards, mock(CityAppService.class), mock(ArmyAppService.class), mock(TechAppService.class),
            () -> 123L, mock(RewardNames.class));

    @BeforeEach
    void setUp() {
        when(players.findByPlayerId(PLAYER)).thenReturn(Optional.of(mock(PlayerSave.class)));
        when(configs.longParam("REQUEST_ID_TTL_SECONDS")).thenReturn(60L);
    }

    @Test
    void listMissingChestLimitHidesIdsAndRetainsConfigCause() {
        ItemCfg item = item(ItemCfg.Type.CHEST, ItemCfg.EffectKind.GRANT_RANDOM_RESOURCE, null);
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(item);
        Inventory inventory = Inventory.empty(10);
        inventory.add(ITEM, 1L, 10L);
        when(inventories.findByPlayerId(PLAYER)).thenReturn(Optional.of(inventory));
        ConfigException cause = new ConfigException("private chest row " + ITEM);
        when(configs.get(ChestCfg.class, ITEM)).thenThrow(cause);

        BizException error = expectFailure(() -> service.list(PLAYER, ""),
                ErrorCode.CONFIG_INVALID, "宝箱信息异常，请稍后重试");

        assertThat(error.getCause()).isSameAs(cause);
        assertThat(inventory.countOf(ITEM)).isEqualTo(1L);
        verifyNoInteractions(bag, rewards);
    }

    @Test
    void invalidSpeedupEffectHidesItemAndEnumBeforeConsumption() {
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(
                item(ItemCfg.Type.SPEEDUP, ItemCfg.EffectKind.GRANT_RESOURCE, "WOOD"));

        expectFailure(() -> service.useItem(PLAYER, new ItemUseReq("private-request", ITEM, 1L, "private-target")),
                ErrorCode.ITEM_CANNOT_USE, "该加速道具暂不能使用，请稍后重试");

        verifyNoInteractions(bag, rewards);
    }

    @Test
    void invalidResourceEffectHidesItemAndEnumBeforeConsumption() {
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(
                item(ItemCfg.Type.RESOURCE, ItemCfg.EffectKind.GRANT_SHIELD, null));

        expectFailure(() -> service.useItem(PLAYER, request()),
                ErrorCode.ITEM_CANNOT_USE, "该资源道具暂不能使用，请稍后重试");

        verifyNoInteractions(bag, rewards);
    }

    @Test
    void missingResourceTargetHidesConfigurationFieldBeforeConsumption() {
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(
                item(ItemCfg.Type.RESOURCE, ItemCfg.EffectKind.GRANT_RESOURCE, null));

        expectFailure(() -> service.useItem(PLAYER, request()),
                ErrorCode.CONFIG_INVALID, "资源道具信息异常，请稍后重试");

        verifyNoInteractions(bag, rewards);
    }

    @Test
    void invalidResourceEnumKeepsOriginalParameterCodeAndCauseBeforeConsumption() {
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(
                item(ItemCfg.Type.RESOURCE, ItemCfg.EffectKind.GRANT_RESOURCE, "private-resource-id"));

        BizException error = expectFailure(() -> service.useItem(PLAYER, request()),
                ErrorCode.PARAM_INVALID, "资源道具信息异常，请稍后重试");

        assertThat(error.getCause()).isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("private-resource-id");
        verifyNoInteractions(bag, rewards);
    }

    @Test
    void emptyChestDropTableReturnsChineseAndRunsExistingRefund() {
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(
                item(ItemCfg.Type.CHEST, ItemCfg.EffectKind.GRANT_RANDOM_RESOURCE, null));
        when(configs.get(ChestCfg.class, ITEM)).thenReturn(new ChestCfg(ITEM, "测试宝箱", 0L, 10L));
        when(configs.all(ChestDropCfg.class)).thenReturn(List.of());
        when(bag.remove(PLAYER, ITEM, 1L)).thenReturn(1L);
        when(bag.add(PLAYER, ITEM, 1L)).thenReturn(1L);

        expectFailure(() -> service.openBatch(PLAYER, new OpenBatchReq("private-request", ITEM, 1)),
                ErrorCode.CONFIG_INVALID, "宝箱奖励信息异常，请稍后重试");

        verify(bag).remove(PLAYER, ITEM, 1L);
        verify(bag).add(PLAYER, ITEM, 1L);
        verifyNoInteractions(rewards);
    }

    @Test
    void missingChestRowKeepsConfigCodeAndCauseWithoutItemId() {
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(
                item(ItemCfg.Type.CHEST, ItemCfg.EffectKind.GRANT_RANDOM_RESOURCE, null));
        ConfigException cause = new ConfigException("private chest row " + ITEM);
        when(configs.get(ChestCfg.class, ITEM)).thenThrow(cause);

        BizException error = expectFailure(() -> service.openBatch(PLAYER, new OpenBatchReq("private-request", ITEM, 1)),
                ErrorCode.CONFIG_INVALID, "宝箱信息异常，请稍后重试");

        assertThat(error.getCause()).isSameAs(cause);
        verifyNoInteractions(bag, rewards);
    }

    @Test
    void unsupportedGachaKeepsBusinessCodeAndOriginalConfigCause() {
        when(configs.get(ItemCfg.class, ITEM)).thenReturn(
                item(ItemCfg.Type.CHEST, ItemCfg.EffectKind.OPEN_GACHA, null));
        ConfigException cause = new ConfigException("private gacha row " + ITEM);
        when(configs.get(ChestCfg.class, ITEM)).thenThrow(cause);

        BizException error = expectFailure(() -> service.openBatch(PLAYER, new OpenBatchReq("private-request", ITEM, 1)),
                ErrorCode.NOT_IMPLEMENTED, "武将招募匣暂不支持批量开启");

        assertThat(error.getCause()).isSameAs(cause);
        verifyNoInteractions(bag, rewards);
    }

    @Test
    void unknownItemKeepsNotFoundCodeAndOriginalConfigCause() {
        ConfigException cause = new ConfigException("private item row " + ITEM);
        when(configs.get(ItemCfg.class, ITEM)).thenThrow(cause);

        BizException error = expectFailure(() -> service.useItem(PLAYER, request()),
                ErrorCode.ITEM_NOT_FOUND, "道具信息不可用，请稍后重试");

        assertThat(error.getCause()).isSameAs(cause);
        verifyNoInteractions(bag, rewards);
    }

    @Test
    void invalidTypeKeepsParameterCodeAndOriginalEnumCause() {
        BizException error = expectFailure(() -> service.list(PLAYER, "private-unknown-type"),
                ErrorCode.PARAM_INVALID, "道具分类无效，请重新选择");

        assertThat(error.getCause()).isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("PRIVATE-UNKNOWN-TYPE");
        verifyNoInteractions(bag, rewards);
    }

    @Test
    void playerValidationUsesChineseWithoutEchoingPlayerId() {
        expectFailure(() -> service.list("", ""), ErrorCode.PLAYER_NOT_FOUND, "请先登录后再操作");
        expectFailure(() -> service.list("private-missing-player", ""),
                ErrorCode.PLAYER_NOT_FOUND, "角色存档不存在，请重新登录");
        verifyNoInteractions(bag, rewards);
    }

    private static ItemCfg item(ItemCfg.Type type, ItemCfg.EffectKind effect, String target) {
        return new ItemCfg(ITEM, "测试道具", type, ItemCfg.Rarity.N, effect, 1L, target, 10L, "测试来源");
    }

    private static ItemUseReq request() {
        return new ItemUseReq("private-request", ITEM, 1L, null);
    }

    private static BizException expectFailure(Executable action, ErrorCode code, String detail) {
        BizException error = assertThrows(BizException.class, action);
        assertThat(error.errorCode()).isEqualTo(code);
        assertThat(error.detail()).isEqualTo(detail);
        return error;
    }
}
