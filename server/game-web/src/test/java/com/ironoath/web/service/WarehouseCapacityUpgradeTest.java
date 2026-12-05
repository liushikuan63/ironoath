package com.ironoath.web.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ResourceCfg;
import com.ironoath.core.city.BuildingStatus;
import com.ironoath.core.city.CityState;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.resource.ResourceIds;
import com.ironoath.web.nation.NationPolicyBonuses;
import com.ironoath.web.nation.NationTechBonuses;
import com.ironoath.web.tech.TechEffects;

/** 仓储沿用已完成等级，升级暂停产率不应撤回已解锁容量。 */
class WarehouseCapacityUpgradeTest {
    private static final long START = 1_700_000_000_000L;
    private static final long FINISH = START + 3_600_000L;
    private final ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
    private final ResourceRateService service = new ResourceRateService(configs, mock(TechEffects.class),
            mock(NationTechBonuses.class), mock(NationPolicyBonuses.class));

    @Test void upgradingAndPausedWarehouseKeepCapacityForEveryBaseResource() {
        PlayerSave player = player(0, configs.getResource(ResourceIds.GRAIN).initCap());
        var idle = service.compute(warehouse(1, BuildingStatus.IDLE), player.tech(), player.playerId(), START);
        for (BuildingStatus status : List.of(BuildingStatus.UPGRADING, BuildingStatus.PAUSED)) {
            var during = service.compute(warehouse(1, status), player.tech(), player.playerId(), START);
            for (ResourceCfg resource : configs.allResources()) {
                assertThat(during.cap(resource.id())).as("%s %s", status, resource.id())
                        .isEqualTo(idle.cap(resource.id()));
                if (resource.kind() == ResourceCfg.Kind.BASE) {
                    assertThat(during.cap(resource.id())).isGreaterThan(resource.initCap());
                }
            }
        }
    }

    @Test void firstConstructionHasNoCapacityUntilItsFirstLevelIsFinished() {
        PlayerSave player = player(0, configs.getResource(ResourceIds.GRAIN).initCap());
        CityState city = warehouse(0, BuildingStatus.UPGRADING);
        var during = service.compute(city, player.tech(), player.playerId(), START);
        for (ResourceCfg resource : configs.allResources()) {
            if (resource.kind() == ResourceCfg.Kind.BASE) {
                assertThat(during.cap(resource.id())).isEqualTo(resource.initCap());
            }
        }
        var result = service.settle(player, city, FINISH);
        assertThat(result.harvested()).containsExactly("warehouse-instance");
        assertThat(city.building("warehouse-instance").level()).isEqualTo(1);
        assertThat(result.rates().cap(ResourceIds.GRAIN)).isGreaterThan(during.cap(ResourceIds.GRAIN));
    }

    @Test void readViewAndSettlementPreserveExistingStockAboveTheUnbuiltCapacity() {
        long initialCap = configs.getResource(ResourceIds.GRAIN).initCap();
        PlayerSave reference = player(0, initialCap);
        long oldCap = service.compute(warehouse(1, BuildingStatus.IDLE), reference.tech(),
                reference.playerId(), START).cap(ResourceIds.GRAIN);
        long held = initialCap + 691;
        assertThat(held).isLessThanOrEqualTo(oldCap);
        PlayerSave player = player(held, oldCap);
        CityState city = warehouse(1, BuildingStatus.UPGRADING);

        var view = service.settledView(player, city, START).get(ResourceIds.GRAIN);
        assertThat(view.current()).isEqualTo(held);
        assertThat(view.cap()).isEqualTo(oldCap);
        assertThat(player.resource(ResourceIds.GRAIN).current()).isEqualTo(held);

        var settled = service.settle(player, city, START).states().get(ResourceIds.GRAIN);
        assertThat(settled.current()).isEqualTo(held);
        assertThat(settled.cap()).isEqualTo(oldCap);
        assertThat(city.building("warehouse-instance").level()).isEqualTo(1);
    }

    @Test void completionRaisesCapacityAtTheBoundaryWithoutDestroyingFullStock() {
        long initialCap = configs.getResource(ResourceIds.GRAIN).initCap();
        PlayerSave reference = player(0, initialCap);
        long oldCap = service.compute(warehouse(1, BuildingStatus.IDLE), reference.tech(),
                reference.playerId(), START).cap(ResourceIds.GRAIN);
        PlayerSave player = player(oldCap, oldCap);
        CityState city = warehouse(1, BuildingStatus.UPGRADING);

        var result = service.settle(player, city, FINISH);
        assertThat(result.harvested()).containsExactly("warehouse-instance");
        assertThat(city.building("warehouse-instance").level()).isEqualTo(2);
        assertThat(result.states().get(ResourceIds.GRAIN).current()).isEqualTo(oldCap);
        assertThat(result.states().get(ResourceIds.GRAIN).cap()).isGreaterThan(oldCap);
        assertThat(result.credited()).doesNotContainKey(ResourceIds.GRAIN);
    }

    private PlayerSave player(long held, long cap) {
        return PlayerSave.createNew("warehouse-capacity", "warehouse-capacity-device", "仓储回归", 1,
                START, 1, Map.of(ResourceIds.GRAIN, new PlayerResourceState(held, cap, 0, 0, START)),
                PlayerPower.zero(), null);
    }

    private CityState warehouse(int level, BuildingStatus status) {
        return CityState.fromSnapshot(new CityState.Snapshot(List.of(new CityState.BuildingSnapshot(
                "warehouse-instance", "warehouse", level, 0, 0, status,
                status == BuildingStatus.IDLE ? null : FINISH,
                START, 3600, 3600, 0, START, 0, status == BuildingStatus.PAUSED ? START : 0)), 0));
    }
}
