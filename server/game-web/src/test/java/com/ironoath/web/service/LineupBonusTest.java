package com.ironoath.web.service;

import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.EquipCfg;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.bag.Inventory;
import com.ironoath.core.hero.EquipSlot;
import com.ironoath.core.hero.HeroInstance;
import com.ironoath.core.hero.HeroRoster;
import com.ironoath.web.dto.generated.SetLineupReq;
import com.ironoath.web.dto.generated.SetLineupResp;
import com.ironoath.web.hero.EquipLedgers;
import com.ironoath.web.hero.EquipWearer;
import com.ironoath.web.lock.InJvmPlayerLock;
import com.ironoath.web.reward.PlayerBag;
import com.ironoath.web.store.memory.InMemoryHeroStore;
import com.ironoath.web.store.memory.InMemoryIdempotencyStore;
import com.ironoath.web.store.memory.InMemoryInventoryStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class LineupBonusTest {
    private static final String PLAYER = "lineup-availability";
    private static final String MAIN = "hero_sr_02";
    private static final String FIRST = "hero_ssr_01";
    private static final String SECOND = "hero_ssr_03";
    private final ConfigRegistry configs = ConfigRegistry.loadFromDirectory(Path.of("contract/config"));
    private final InMemoryHeroStore heroes = new InMemoryHeroStore();
    private final InMemoryInventoryStore inventories = new InMemoryInventoryStore();
    private final HeroStatsService stats = new HeroStatsService(configs);
    private final EquipLedgers equips = new EquipLedgers(inventories, configs);
    private final PowerService power = new PowerService(configs, stats, equips);
    private final HeroAppService service = new HeroAppService(configs, heroes, stats,
            new PlayerBag(inventories, configs), equips, new EquipWearer(inventories), inventories,
            new InJvmPlayerLock(), new InMemoryIdempotencyStore(), new TimeService(() -> 1_800_000_000_000L));
    private final ArmyState army = new ArmyState();

    @BeforeEach
    void prepare() {
        HeroRoster roster = new HeroRoster();
        Inventory bag = Inventory.empty(10);
        HeroInstance first = new HeroInstance(FIRST, 20, 0L, 1, 0, 1, 1);
        for (String id : List.of("eq_pojun_blade", "eq_pojun_plate")) {
            String uid = bag.mintEquips(id, 1).get(0);
            bag.markWorn(uid, true);
            first.equip(EquipSlot.valueOf(configs.get(EquipCfg.class, id).slot().name()), uid);
        }
        roster.restoreHero(new HeroInstance(MAIN, 1, 0L, 1, 0, 1, 1));
        roster.restoreHero(first);
        roster.restoreHero(new HeroInstance(SECOND, 1, 0L, 1, 0, 1, 1));
        heroes.insertIfAbsent(PLAYER, roster);
        inventories.insertIfAbsent(PLAYER, bag);
        army.add("unit_infantry_t1", 100L);
    }

    @Test
    void removingMainPreservesSlotsAndOwnershipButClearsTeamBonusesUntilRestored() {
        var formed = set("formed", 0, MAIN);
        assertThat(formed.troopCap()).isPositive();
        assertThat(formed.lineup().activeBonds()).hasSize(1);
        assertThat(setAttack()).isPositive();
        long ownedPower = power.heroesPower(equips.of(PLAYER), roster());
        long matchPower = power.matchPowerOf(PLAYER, army, roster());
        assertThat(matchPower).isGreaterThan(power.troopsPower(army));

        var unformed = set("remove-main", 0, null);
        var list = service.list(PLAYER);
        assertThat(list.lineups().get(0)).isEqualTo(unformed.lineup());
        assertThat(unformed.lineup().sub1()).isEqualTo(FIRST);
        assertThat(unformed.lineup().sub2()).isEqualTo(SECOND);
        assertThat(unformed.lineup().activeBonds()).isEmpty();
        assertThat(unformed.lineup().bonus().breakdown()).isEmpty();
        assertThat(unformed.troopCap()).isZero();
        assertThat(list.troopCap()).isZero();
        assertThat(service.troopCapSnapshot(PLAYER).maximumFor(PLAYER)).isZero();
        assertThat(setAttack()).isZero();
        assertThat(power.heroesPower(equips.of(PLAYER), roster())).isEqualTo(ownedPower);
        assertThat(power.matchPowerOf(PLAYER, army, roster())).isEqualTo(power.troopsPower(army));
        service.requireOnMarch(PLAYER, List.of(SECOND, FIRST));

        var restored = set("restore-main", 0, MAIN);
        assertThat(restored.lineup()).isEqualTo(formed.lineup());
        assertThat(restored.troopCap()).isEqualTo(formed.troopCap());
        assertThat(power.matchPowerOf(PLAYER, army, roster())).isEqualTo(matchPower);
    }

    @Test
    void unformedSparePresetDoesNotBorrowOrChangePrimaryCapacity() {
        var formed = set("primary", 0, MAIN);
        var spare = set("spare", 1, null);
        assertThat(spare.troopCap()).isZero();
        assertThat(spare.lineup().bonus().atkFixed()).isZero();
        assertThat(spare.lineup().bonus().defFixed()).isZero();
        assertThat(spare.lineup().bonus().skillFixed()).isZero();
        assertThat(spare.lineup().bonus().commandValue()).isZero();
        assertThat(service.list(PLAYER).troopCap()).isEqualTo(formed.troopCap());
    }

    private SetLineupResp set(String request, int preset, String main) {
        return service.setLineup(PLAYER, new SetLineupReq(request, preset, main, FIRST, SECOND));
    }

    private HeroRoster roster() {
        return heroes.findByPlayerId(PLAYER).orElseThrow();
    }

    private long setAttack() {
        HeroRoster roster = roster();
        return stats.equipSetBonuses(equips.of(PLAYER), roster.lineup(0, stats.rules()), roster)[0];
    }
}
