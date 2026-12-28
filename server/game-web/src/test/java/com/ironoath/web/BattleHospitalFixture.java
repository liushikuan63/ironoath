package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.ironoath.battle.BattleType;
import com.ironoath.common.num.FixedPoint;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.city.BuildingInstance;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.resource.ResourceIds;
import com.ironoath.web.battle.BattleReportService;
import com.ironoath.web.battle.BattleRulesAssembler;
import com.ironoath.web.service.ArmyAppService;
import com.ironoath.web.dto.generated.TreatReq;
import com.ironoath.web.social.SocialStore;
import com.ironoath.web.social.TestSquads;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** 以城内存档与实际在途兵力独立核对战报，避免把战报自己的死亡和伤兵相加当作实损。 */
record BattleHospitalFixture(String player, long occupied, long vacant) {
    static BattleHospitalFixture prepare(String player, long vacant, CityRepository cities,
                                         ArmyRepository armies, ArmyAppService service) {
        long cityVersion = cities.versionOf(player);
        var city = cities.findByPlayerId(player).orElseThrow();
        city.restoreBuilding(new BuildingInstance("occupied-hospital", "hospital", 1, 4, 4));
        cities.save(player, city, cityVersion);
        long capacity = service.hospitalCapacity(player, city);
        long occupied = capacity - vacant;
        assertThat(occupied).isPositive();
        long version = armies.versionOf(player);
        var army = armies.findByPlayerId(player).orElseThrow();
        assertThat(army.totalWounded()).isZero();
        assertThat(army.admitWounded(Map.of("unit_infantry_t1", occupied), capacity)).isZero();
        armies.save(player, army, version);
        return new BattleHospitalFixture(player, occupied, vacant);
    }

    void checkAdmission(ArmyRepository armies) {
        assertThat(armies.findByPlayerId(player).orElseThrow().totalWounded() - occupied)
                .as("医院实收").isEqualTo(vacant);
    }

    void checkReport(BattleReportService reports, String owner, boolean attacker, long loss,
                     BattleType type, BattleRulesAssembler rules) {
        var list = reports.list(owner).reports();
        assertThat(list).hasSize(1);
        var brief = list.get(0);
        var result = reports.open(owner, brief.reportId()).result();
        long ratio = rules.rules().deadRatio(type, attacker);
        long directDead = FixedPoint.round(FixedPoint.mul(FixedPoint.of(loss), ratio));
        long overflow = loss - directDead - vacant;
        assertThat(overflow).as("必须发生医院溢出").isPositive();
        assertThat(attacker ? brief.attackerLoss() : brief.defenderLoss()).isEqualTo(loss);
        assertThat(attacker ? result.attackerWounded() : result.defenderWounded())
                .as("战报伤兵等于实收入院").isEqualTo(vacant);
        assertThat(attacker ? result.attackerDead() : result.defenderDead()).isEqualTo(loss - vacant);
        assertThat(attacker ? result.attackerOverflowDead() : result.defenderOverflowDead()).isEqualTo(overflow);
    }

    static String startTreatmentWithHelp(String player, PlayerRepository players,
                                         ArmyAppService service, SocialStore social) {
        var save = players.findByPlayerId(player).orElseThrow();
        for (String id : List.of(ResourceIds.WOOD, ResourceIds.STONE, ResourceIds.IRON, ResourceIds.GRAIN)) {
            var resource = save.resource(id);
            save.putResource(id, new PlayerResourceState(resource.cap(), resource.cap(), resource.protectedAmount(),
                    resource.perHour(), resource.lastSettle()));
        }
        players.save(save);
        service.treat(player, new TreatReq("req-" + UUID.randomUUID()));
        var requests = social.helpRequests().stream()
                .filter(r -> player.equals(r.fromPlayerId()) && "TREATING".equals(r.kind())).toList();
        assertThat(requests).hasSize(1);
        return requests.get(0).requestId();
    }

    /** 模拟治疗已加速到期、原求助仍存在。让实际行军结算负责归队和撤回。 */
    String dueTreatmentWithHelp(PlayerRepository players, ArmyRepository armies,
                                ArmyAppService service, SocialStore social) {
        TestSquads.leaderOf(social, player);
        String requestId = startTreatmentWithHelp(player, players, service, social);
        var army = armies.findByPlayerId(player).orElseThrow();
        assertThat(army.totalWounded()).isEqualTo(occupied);
        long now = System.currentTimeMillis();
        assertThat(social.helpRequest(requestId).orElseThrow().finishAt()).isGreaterThan(now);
        assertThat(army.speedUpTreatment(Long.MAX_VALUE, now - 1000L)).isPositive();
        armies.save(player, army, armies.versionOf(player));
        assertThat(social.helpRequest(requestId)).isPresent();
        return requestId;
    }

    void startDueTreatment(ArmyRepository armies) {
        var army = armies.findByPlayerId(player).orElseThrow();
        assertThat(army.totalWounded()).isEqualTo(occupied);
        army.startTreatment(occupied * 6L, Map.of("IRON", occupied * 9L), 1L);
        armies.save(player, army, armies.versionOf(player));
    }
}
