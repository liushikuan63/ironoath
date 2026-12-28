package com.ironoath.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

import com.ironoath.battle.BattleModifier;
import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.core.army.ArmyRepository;
import com.ironoath.core.army.ArmyState;
import com.ironoath.core.city.CityRepository;
import com.ironoath.core.march.March;
import com.ironoath.core.march.MarchDueQueue;
import com.ironoath.core.march.MarchRepository;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.core.world.Coord;
import com.ironoath.core.world.WorldRepository;
import com.ironoath.web.battle.BattleReportStore;
import com.ironoath.web.battle.BattleReportService;
import com.ironoath.web.dto.generated.BattleReportBrief;
import com.ironoath.web.dto.generated.BattleType;
import com.ironoath.web.dto.generated.MarchAction;
import com.ironoath.web.dto.generated.MarchReq;
import com.ironoath.web.dto.generated.MarchUnit;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.service.MarchAppService;
import com.ironoath.web.service.PlayerInitService;
import com.ironoath.web.service.PowerRefreshService;
import com.ironoath.web.store.memory.InMemoryArmyStore;
import com.ironoath.web.store.memory.InMemoryCityStore;
import com.ironoath.web.store.memory.InMemoryGachaLogStore;
import com.ironoath.web.store.memory.InMemoryGachaStateStore;
import com.ironoath.web.store.memory.InMemoryHeroStore;
import com.ironoath.web.store.memory.InMemoryInventoryStore;
import com.ironoath.web.store.memory.InMemoryMarchStore;
import com.ironoath.web.store.memory.InMemoryPlayerStore;
import com.ironoath.web.store.memory.InMemoryWorldStore;
import com.ironoath.web.store.memory.SortedMarchDueQueue;

/**
 * 职责：玩家城 PVP 的端到端验证 —— 双方战损、掠夺、暴虐值、受害护盾、双方各一份战报。
 * 依赖：Spring Boot Test；test profile（内存存储 + JVM 内锁 + 内存到期队列）。
 *
 * <p><b>与 {@code MonsterHuntEndpointTest} 同样必须走完整行军链路</b>（出征 → 到期扫描 → 战斗 → 返程），
 * 而不是直接调 PlayerCityBattleService：链上有三处容易断的接缝（到期扫描的异常处理、
 * 行军状态机推进、战斗打不成时队伍怎么办），单独测结算会把它们全部跳过。
 *
 * <p><b>PVP 特有的、PVE 里根本不存在的两件事，本类专门盯着</b>：
 * <ol>
 *   <li><b>守方不是这次请求的发起人</b>。他的兵被扣了、资源被搬了、护盾被推了、战力变了，
 *       而 HTTP 边界的战力重算拦截器只覆盖请求发起人 —— 所以守方的战力必须被显式重算。
 *       漏掉的表现是「我被人打了，战力没变」，不会让任何测试变红</li>
 *   <li><b>战报要两份</b>。只记攻方的话，被打的那个人下线回来完全不知道自己是怎么输的，
 *       而那是他最想知道的时刻</li>
 * </ol>
 */
@SpringBootTest
@ActiveProfiles("test")
class PlayerCityAttackEndpointTest {

    @Autowired private PlayerInitService playerInitService;
    @Autowired private MarchAppService marchAppService;
    @Autowired private com.ironoath.web.battle.PlayerCityBattleService playerCityBattleService;
    @Autowired private PowerRefreshService powerRefreshService;
    @Autowired private BattleReportService battleReportService;
    @Autowired private com.ironoath.web.service.WorldAppService worldAppService;
    @Autowired private com.ironoath.config.ConfigRegistry configs;

    @Autowired private PlayerRepository players;
    @Autowired private CityRepository cities;
    @Autowired private com.ironoath.core.bag.InventoryRepository inventories;
    @Autowired private ArmyRepository armies;
    @Autowired private com.ironoath.web.service.ArmyAppService armyAppService;
    @Autowired private com.ironoath.web.battle.BattleRulesAssembler battleRules;
    @Autowired private com.ironoath.core.hero.HeroRepository heroes;
    @Autowired private WorldRepository world;
    @Autowired private MarchRepository marches;
    @Autowired private MarchDueQueue dueQueue;
    @Autowired private com.ironoath.core.gacha.GachaStateRepository gachaStates;
    @Autowired private com.ironoath.core.gacha.GachaLogStore gachaLogs;
    @Autowired private com.ironoath.core.limit.DailyCounter dailyCounter;
    @Autowired private BattleReportStore battleReports;
    @Autowired private com.ironoath.web.nation.WarStore wars;
    @Autowired private com.ironoath.web.nation.WarRulesAssembler warRules;
    @Autowired private com.ironoath.web.nation.NationStore nations;
    @Autowired private com.ironoath.web.nation.NationRulesAssembler nationRules;
    @Autowired private com.ironoath.web.social.SocialStore social;
    @Autowired private com.ironoath.web.social.SocialRulesAssembler socialRules;
    @Autowired private com.ironoath.common.time.TimeService timeService;

    @org.springframework.boot.test.mock.mockito.SpyBean private com.ironoath.web.mail.MailStore overflowMailStore;
    @Autowired private com.ironoath.web.mail.MailAppService overflowMailAppService;

    @BeforeEach
    void resetStores() {
        org.mockito.Mockito.reset(overflowMailStore);
        overflowMailStore.clear();
        ((InMemoryPlayerStore) players).clear();
        ((InMemoryCityStore) cities).clear();
        ((InMemoryInventoryStore) inventories).clear();
        ((InMemoryArmyStore) armies).clear();
        ((InMemoryHeroStore) heroes).clear();
        ((InMemoryWorldStore) world).clear();
        ((InMemoryMarchStore) marches).clear();
        ((SortedMarchDueQueue) dueQueue).clear();
        ((InMemoryGachaStateStore) gachaStates).clear();
        ((InMemoryGachaLogStore) gachaLogs).clear();
        ((com.ironoath.web.limit.InMemoryDailyCounter) dailyCounter).clear();
        battleReports.clear();
        wars.clear();
        social.clear();
        nations.clear();
    }

    // ---------- 完整结算 ----------

    @Test
    @DisplayName("国战疲劳接上了：参战方发起一次行军 +1、一仗的伤兵按系数入账，而没参战的人一分不记")
    void warFatigueAccumulatesForParticipantsOnly() {
        Fixture f = readyPair(1_800L, 1_000L);
        enrollAttackerIntoWar(f.attacker(), timeService.serverNow());

        // ① 发起行军那一下：+1 份行军疲劳（挂在 createMarch 上，个人出征与集结共用）
        String marchId = sendAttack(f.attacker(), f.defenderCoord(), Map.of("unit_infantry_t1", 1_800L));
        assertThat(wars.findLatest().orElseThrow().fatigueOf(f.attacker()))
                .as("参战方发起一次行军 = 一份行军疲劳（WAR_FATIGUE_PER_MARCH）")
                .isEqualTo(warRules.rules().fatiguePerMarch());

        // ② 真打起来：伤兵按系数入账（与击杀只算阵亡刻意对称：阵亡进击杀账、伤兵进疲劳账）
        // ② 真打起来：战斗漏斗那一句也要跑一遍（它按**伤兵**入账）。
        //    ⚠️ 本夹具里攻方的伤兵恒为 0：新号没有医院 ⇒ `BattleSimulator` 的医院溢出规则
        //    把全部损失算成阵亡（`casualties()`：overflow = wounded - hospitalCapacity，
        //    hospitalCapacity=0 时 killed = 全部）。所以这一条的等式**退化成只有行军那一项** ——
        //    伤兵那一项的可失败证据在 `WarStoreEquivalenceTest#fatigueAccumulatesOnBothStores`
        //    （那边直接按 0 行军 + N 伤兵调存储口，断言值等于 N × 系数）。
        arriveAndProcess(marchId);
        assertThat(totalWounded(f.attacker()))
                .as("夹具前提：新号没有医院 ⇒ 这一仗的损失全是阵亡、伤兵为 0（见上面那段说明）")
                .isZero();
        assertThat(wars.findLatest().orElseThrow().fatigueOf(f.attacker()))
                .as("伤兵为 0 时战斗漏斗那一句是一笔 0 点的加账：值不该被它改变")
                .isEqualTo(warRules.rules().fatiguePerMarch());
        // ③ 守方没有国籍（没登记进参战方）：一分都不记 —— 这道闸只挡参战的人
        assertThat(wars.findLatest().orElseThrow().fatigueOf(f.defender()))
                .as("不参战的人不吃国战疲劳：把别人的仗变成全服日常的负担不是设计者写过的东西")
                .isZero();
    }
    @Test void fullWarehousePlunderIsMailedAndCanBeClaimedOnce() { verifyPlunderOverflow(0L); }
    @Test void partialWarehousePlunderConservesBagAndMail() { verifyPlunderOverflow(10L); }

    private static final List<String> PLUNDER_RESOURCES=List.of("WOOD","STONE","IRON","GRAIN","GOLD");
    private void verifyPlunderOverflow(long room) {
        Fixture f=readyPair(1_800L,1_000L);
        fillWarehouse(f.attacker,room);
        var defenderBefore=resourceSnapshot(f.defender);
        var attackerBefore=resourceSnapshot(f.attacker);
        String id=sendAttack(f.attacker,f.defenderCoord,Map.of("unit_infantry_t1",1_800L));
        arriveAndProcess(id);
        long lost=PLUNDER_RESOURCES.stream().mapToLong(t->defenderBefore.get(t)-resourceOf(f.defender,t)).sum();
        assertThat(lost).as("真实胜利必须确实扣过守方资源，量具才能判别溢出丢失").isPositive();
        var mails=overflowMailStore.listOf(f.attacker,timeService.serverNow());
        assertThat(mails).as("满仓战利品不能只从守方扣掉，未入仓部分必须进邮箱").isNotEmpty();
        var mailed=new java.util.LinkedHashMap<String,Long>();
        mails.forEach(mail->{
            assertThat(mail.kind()).isEqualTo("OVERFLOW");
            assertThat(mail.sourceRef()).isEqualTo("battle:"+id);
            assertThat(mail.text()).contains("战斗").doesNotContain(id).doesNotContain("battle");
            mail.rewards().forEach(line->{
                assertThat(line.type()).isEqualTo("RESOURCE");
                assertThat(line.name()).isEqualTo(configs.getResource(line.id()).name());
                mailed.merge(line.id(),line.count(),Long::sum);
            });
        });
        long inBag=0L;
        for(String type:PLUNDER_RESOURCES) {
            long gained=resourceOf(f.attacker,type)-attackerBefore.get(type);
            inBag+=gained;
            assertThat(gained+mailed.getOrDefault(type,0L)).as(type+"扣减必须等于实际入仓加补发附件")
                    .isEqualTo(defenderBefore.get(type)-resourceOf(f.defender,type));
            for(String owner:List.of(f.attacker,f.defender)) {
                var report=battleReportService.open(owner,battleReportService.list(owner).reports().get(0).reportId());
                assertThat(report.result().loot().stream().filter(x->type.equals(x.resourceType())).mapToLong(x->x.amount()).sum())
                        .as("双方战报继续只记实际入仓，不混入待领邮件").isEqualTo(gained);
            }
        }
        assertThat(mailed.values().stream().mapToLong(Long::longValue).sum()).isPositive();
        if(room>0) assertThat(inBag).isPositive();
        if(room==0) {
            for(String type:PLUNDER_RESOURCES) setResource(f.attacker,type,0L);
            overflowMailAppService.claimAll(f.attacker,new com.ironoath.web.dto.generated.MailClaimAllReq(UUID.randomUUID().toString()));
            mails.forEach(mail->assertThat(overflowMailStore.findById(f.attacker,mail.mailId()).orElseThrow().claimedAt()).isNotNull());
            for(String type:PLUNDER_RESOURCES) assertThat(resourceOf(f.attacker,type)).isEqualTo(mailed.getOrDefault(type,0L));
            var afterClaim=resourceSnapshot(f.attacker);
            overflowMailAppService.claimAll(f.attacker,new com.ironoath.web.dto.generated.MailClaimAllReq(UUID.randomUUID().toString()));
            assertThat(resourceSnapshot(f.attacker)).as("已领补发不随新请求重发").isEqualTo(afterClaim);
        }
    }
    private void fillWarehouse(String playerId,long room) {
        for(String type:PLUNDER_RESOURCES) setResource(playerId,type,players.findByPlayerId(playerId).orElseThrow().resource(type).cap()-room);
    }
    private Map<String,Long> resourceSnapshot(String playerId) {
        var result=new java.util.LinkedHashMap<String,Long>();
        PLUNDER_RESOURCES.forEach(type->result.put(type,resourceOf(playerId,type)));return result;
    }

    @Test void materialOverflowReclaimKeepsQuantityAndHidesInternalMailReference() {
        Fixture f=readyPair(1_800L,1_000L);fillWarehouse(f.attacker,0L);
        for(String type:PLUNDER_RESOURCES) setResource(f.defender,type,0L);
        long protectedWood=players.findByPlayerId(f.defender).orElseThrow().resource("WOOD").protectedAmount();
        setResource(f.defender,"WOOD",Math.addExact(protectedWood,configs.getResource("WOOD").initCap()*100L));
        String id=sendAttack(f.attacker,f.defenderCoord,Map.of("unit_infantry_t1",1_800L));arriveAndProcess(id);
        long mailedBefore=overflowMailStore.listOf(f.attacker,timeService.serverNow()).stream()
                .flatMap(mail->mail.rewards().stream()).filter(line->"WOOD".equals(line.id())).mapToLong(line->line.count()).sum();
        assertThat(mailedBefore).as("必须真实掠夺并补发非金币资源，覆盖普通邮件附件分支").isPositive();
        overflowMailAppService.claimAll(f.attacker,new com.ironoath.web.dto.generated.MailClaimAllReq(UUID.randomUUID().toString()));
        var pending=overflowMailStore.listOf(f.attacker,timeService.serverNow()).stream().filter(mail->mail.claimedAt()==null).toList();
        assertThat(pending.stream().flatMap(mail->mail.rewards().stream()).filter(line->"WOOD".equals(line.id())).mapToLong(line->line.count()).sum())
                .as("仓库仍满时再补发保原数量").isEqualTo(mailedBefore);
        pending.forEach(mail->{
            assertThat(mail.sourceRef()).startsWith("mail:");
            assertThat(mail.text()).contains("来源：邮件附件奖励").doesNotContain("mail_").doesNotContain("march_");
        });
    }

    @Test void lostOverflowMailReplyDoesNotReplayBattleOrPlunder() {
        Fixture f=readyPair(1_800L,1_000L);fillWarehouse(f.attacker,0L);
        var fired=new java.util.concurrent.atomic.AtomicBoolean();
        org.mockito.Mockito.doAnswer(invocation->{
            invocation.callRealMethod();
            if(fired.compareAndSet(false,true)) throw new org.springframework.dao.DataAccessResourceFailureException("owned committed overflow mail reply loss");
            return null;
        }).when(overflowMailStore).save(org.mockito.ArgumentMatchers.any(com.ironoath.web.mail.MailStore.MailRecord.class));
        String id=sendAttack(f.attacker,f.defenderCoord,Map.of("unit_infantry_t1",1_800L));arriveAndProcess(id);
        assertThat(fired).as("必须经过真实战斗溢出邮件存储").isTrue();
        assertThat(marches.findById(id).orElseThrow().status()).isEqualTo(March.Status.FIGHTING);
        var victimAfter=resourceSnapshot(f.defender);int mailCount=overflowMailStore.listOf(f.attacker,timeService.serverNow()).size();
        marchAppService.processDue(f.attacker,timeService.serverNow()+3_600_000L);
        assertThat(resourceSnapshot(f.defender)).isEqualTo(victimAfter);
        assertThat(overflowMailStore.listOf(f.attacker,timeService.serverNow())).hasSize(mailCount);
        assertThat(marches.findById(id).orElseThrow().status()).isEqualTo(March.Status.FIGHTING);
    }

    @Test
    @DisplayName("压倒性进攻：守方掉兵掉资源、攻方拿到掠夺、攻方带着残兵返程")
    void overwhelmingAttackSettlesBothSides() {
        Fixture f = readyPair(1_800L, 1_000L);
        long defenderTroopsBefore = totalTroops(f.defender);
        // 用金币断言掠夺：ResourceProtection 对货币类的保护额度恒为 0，所以金币一定可掠。
        // 木石粮有保护额度，填到容量一半时可能整份落在保护额度里 —— 那时「掠夺量为 0」
        // 既可能是口径错了也可能只是保护生效了，断言就失去了判别力
        long defenderGoldBefore = resourceOf(f.defender, "GOLD");
        long attackerGoldBefore = resourceOf(f.attacker, "GOLD");
        long defenderStaminaBefore = resourceOf(f.defender, "STAMINA");

        String marchId = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L));
        arriveAndProcess(marchId);

        assertThat(totalTroops(f.defender)).as("守方必须有战损").isLessThan(defenderTroopsBefore);
        assertThat(resourceOf(f.defender, "GOLD")).as("守方金币被掠走").isLessThan(defenderGoldBefore);
        assertThat(resourceOf(f.attacker, "GOLD")).as("攻方金币增加").isGreaterThan(attackerGoldBefore);
        for (String owner : List.of(f.attacker, f.defender)) {
            var brief = battleReportService.list(owner).reports().get(0);
            long reportedGold = battleReportService.open(owner, brief.reportId()).result().loot().stream()
                    .filter(entry -> "GOLD".equals(entry.resourceType())).mapToLong(entry -> entry.amount()).sum();
            assertThat(reportedGold).as("双方胜利战报中的金币与实际攻方到账相符")
                    .isEqualTo(resourceOf(f.attacker, "GOLD") - attackerGoldBefore);
        }
        assertThat(resourceOf(f.defender, "STAMINA"))
                .as("体力住在 resource 表里但不是仓库存货：掠走它等于替对方决定接下来几天能做什么。"
                        + "用「不少于开战前」而不是「等于」，因为体力会随时间惰性恢复")
                .isGreaterThanOrEqualTo(defenderStaminaBefore);

        March march = marches.findById(marchId).orElseThrow();
        assertThat(march.status()).as("打完就返程，占领属 B13").isEqualTo(March.Status.RETURNING);
        assertThat(march.totalUnits()).as("攻方也必须有战损，且不是全灭").isPositive();
        assertThat(totalTroops(f.attacker)).as("攻方在外的兵还没归队，所以城内兵力此时为 0")
                .isZero();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(longs = {0, 1})
    @DisplayName("满院与余一床攻城：双方战报、国战击杀和参战疲劳按实收结算")
    void occupiedHospitalCity(long vacant) {
        Fixture f = readyPair(1_800L, 1_000L);
        enrollAttackerIntoWar(f.attacker, timeService.serverNow());
        String id = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_700L));
        var attack = BattleHospitalFixture.prepare(f.attacker, vacant, cities, armies, armyAppService);
        var defense = BattleHospitalFixture.prepare(f.defender, 1 - vacant, cities, armies, armyAppService);
        arriveAndProcess(id);

        long attackLoss = 1_700L - marches.findById(id).orElseThrow().totalUnits();
        long defenseLoss = 1_000L - totalTroops(f.defender);
        assertThat(totalTroops(f.attacker)).isEqualTo(100L);
        attack.checkAdmission(armies);
        defense.checkAdmission(armies);
        for (String owner : List.of(f.attacker, f.defender)) {
            var type = com.ironoath.battle.BattleType.PVP_SOLO;
            attack.checkReport(battleReportService, owner, true, attackLoss, type, battleRules);
            defense.checkReport(battleReportService, owner, false, defenseLoss, type, battleRules);
        }
        var war = wars.findLatest().orElseThrow();
        assertThat(war.killsBy(f.attacker)).isEqualTo(defenseLoss - defense.vacant());
        assertThat(war.killsBy(f.defender)).isEqualTo(attackLoss - attack.vacant());
        assertThat(war.totalKills()).isEqualTo(attackLoss + defenseLoss - 1L);
        assertThat(war.fatigueOf(f.attacker)).isEqualTo(warRules.rules().fatiguePerMarch()
                + attack.vacant() * warRules.rules().fatiguePerWounded());
        assertThat(war.fatigueOf(f.defender)).isZero();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"100,false","400,false","100,true","400,true"})
    @DisplayName("攻方只派部分兵：真实战损不得再次扣城内留守兵，到家总数按战果守恒")
    void attackingLossesNeverDeductUnsentCityReserve(long reserve,boolean hospital) {
        Fixture f=readyPair(1_800L,1_000L);
        if(hospital) {
            long version=cities.versionOf(f.attacker);var city=cities.findByPlayerId(f.attacker).orElseThrow();
            city.restoreBuilding(new com.ironoath.core.city.BuildingInstance("owned-reserve-hospital","hospital",1,4,4));
            cities.save(f.attacker,city,version);powerRefreshService.refresh(f.attacker);
        }
        long sent=1_800L-reserve;
        String marchId=sendAttack(f.attacker,f.defenderCoord,Map.of("unit_infantry_t1",sent));
        assertThat(totalTroops(f.attacker)).as("出征已从城内预扣，仅留下未参战部队").isEqualTo(reserve);
        arriveAndProcess(marchId);
        var returning=marches.findById(marchId).orElseThrow();
        assertThat(returning.status()).isEqualTo(March.Status.RETURNING);
        assertThat(returning.totalUnits()).as("量具须有真实战损").isLessThan(sent);
        assertThat(totalTroops(f.attacker)).as("未参战城内兵不承担行军的第二份损失").isEqualTo(reserve);
        long wounded=totalWounded(f.attacker);
        if(hospital)assertThat(wounded).as("医院仍收容本场真实伤兵").isPositive();
        else assertThat(wounded).isZero();
        long survivors=returning.totalUnits();
        marchAppService.processDue(f.attacker,returning.returnArriveAt()+1L);
        assertThat(marches.findById(marchId)).isEmpty();
        assertThat(totalTroops(f.attacker)).as("归队=原留守兵+幸存行军兵").isEqualTo(reserve+survivors);
        marchAppService.processDue(f.attacker,returning.returnArriveAt()+2L);
        assertThat(totalTroops(f.attacker)).isEqualTo(reserve+survivors);
        assertThat(totalWounded(f.attacker)).as("到家不重复收容伤兵").isEqualTo(wounded);
    }

    @Test
    @DisplayName("PVP 战报双方各一份：内容同一场，ownerId 不同 —— 被打的人回来必须看得到自己是怎么输的")
    void bothSidesGetTheirOwnReport() {
        Fixture f = readyPair(1_800L, 1_000L);
        String marchId = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L));
        arriveAndProcess(marchId);

        List<BattleReportBrief> attackerReports = battleReportService.list(f.attacker).reports();
        List<BattleReportBrief> defenderReports = battleReportService.list(f.defender).reports();
        assertThat(attackerReports).as("攻方有一份").hasSize(1);
        assertThat(defenderReports).as("守方也有一份").hasSize(1);

        BattleReportBrief mine = attackerReports.get(0);
        BattleReportBrief theirs = defenderReports.get(0);
        assertThat(mine.battleType()).isEqualTo(BattleType.PVP_SOLO);
        assertThat(theirs.battleType()).isEqualTo(BattleType.PVP_SOLO);
        assertThat(mine.opponentId()).as("攻方看到的对手是守方").isEqualTo(f.defender);
        assertThat(theirs.opponentId()).as("守方看到的对手是攻方").isEqualTo(f.attacker);
        assertThat(mine.won()).isTrue();
        assertThat(theirs.won()).as("同一场战斗，守方的视角必须是输").isFalse();
        assertThat(mine.totalRounds()).isEqualTo(theirs.totalRounds());
        assertThat(mine.attackerLoss()).isEqualTo(theirs.attackerLoss());
        assertThat(mine.defenderLoss()).isEqualTo(theirs.defenderLoss());
        assertThat(mine.reportId()).as("两份是两个 id，不是一条被两个人共享").isNotEqualTo(theirs.reportId());
    }

    @Test
    @DisplayName("平局或守方胜利：双方真实战报不得声称掠走未扣的资源")
    void nonWinningReportsContainOnlySettledLoot() {
        Fixture f = readyPair(1_000L, 1_000L);
        long goldBefore = resourceOf(f.defender, "GOLD");
        String marchId = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_000L));
        arriveAndProcess(marchId);
        var actual = battleReports.reportsOf(f.attacker).get(0).result();
        assertThat(actual.winner()).isNotEqualTo(com.ironoath.battle.Winner.ATTACKER);
        assertThat(resourceOf(f.defender, "GOLD")).isEqualTo(goldBefore);
        for (String owner : List.of(f.attacker, f.defender)) {
            var brief = battleReportService.list(owner).reports().get(0);
            assertThat(battleReportService.open(owner, brief.reportId()).result().loot())
                    .as("双方玩家看到的是实际结算收益，未获胜没有搬资源").isEmpty();
        }
    }

    // ---------- 暴虐值 ----------

    @Test
    @DisplayName("区间内的正常对抗不记暴虐值：R 未过阈值时一分不加（B08 头号禁止项是不得限制强者打弱者）")
    void evenFightDoesNotAccumulateTyranny() {
        Fixture f = readyPair(1_000L, 1_000L);
        String marchId = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_000L));
        arriveAndProcess(marchId);

        assertThat(tyrannyOf(f.attacker))
                .as("势均力敌的一场仗不该把人推上公敌档").isZero();
    }

    @Test
    @DisplayName("碾压才记暴虐值：R 高于阈值时累积为正 —— 而 R 又必须落在圈层内，否则出征就被拦下")
    void crushingAttackAccumulatesTyranny() {
        // 1.8 倍是一个刻意选出来的窄区间：高于暴虐阈值 1.5 才会累积，
        // 又必须低于 B08 圈层的 2.0 上限才出得了征 —— 用更大的兵力比（例如 40 倍）
        // 会在出征那一刻就被 AttackGuardService 拦下，暴虐值这条路径根本走不到，
        // 于是「碾压要留痕迹」这条规则永远测不出来
        Fixture f = readyPair(1_800L, 1_000L);
        String marchId = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L));
        arriveAndProcess(marchId);

        assertThat(tyrannyOf(f.attacker)).as("碾压必须留下痕迹").isPositive();
    }

    // ---------- 乘区 F：反击加成必须真的进到结算里（C01 §4 / B08 验收 9）----------

    @Test
    @DisplayName("复仇 +15% 不再恒为 0：被 A 打过的 B 反打 A 时，喂进内核的攻方乘区 F 带上 BONUS_REVENGE")
    void revengeBonusReachesTheKernel() {
        Fixture f = readyPair(2_000L, 2_000L);
        // 第一仗刻意走完整链路：目的是让「谁打过我」这本账由真实结算写下，而不是测试自己伪造一本
        arriveAndProcess(sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 500L)));
        assertThat(attackerHitsOf(f.defender)).as("被打的人的受害账本必须记下打他的人")
                .containsKey(f.attacker);

        BattleModifier bonus = settleOneMarch(f.defender, f.attackerCoord, 500L);
        assertThat(bonus.revenge())
                .as("反打仇人必须拿到 global.BONUS_REVENGE —— 恒为 0 正是这次要消灭的那个 bug")
                .isEqualTo(configs.fixedParam("BONUS_REVENGE"));
    }

    @Test
    @DisplayName("判别性对照：没挨过打的人反打也没有复仇、目标不是公敌也没有围剿")
    void noHistoryMeansNoCounterplayBonus() {
        Fixture f = readyPair(2_000L, 2_000L);
        BattleModifier bonus = settleOneMarch(f.attacker, f.defenderCoord, 500L);
        assertThat(bonus.revenge()).as("没人打过他，复仇就该是 0").isZero();
        assertThat(bonus.crusade()).as("目标暴虐值为 0，围剿就该是 0").isZero();
    }

    @Test
    @DisplayName("围剿 +15% 接上了调用点：打暴虐档以上的人，攻方吃到 BONUS_SIEGE_PUBLIC_ENEMY")
    void crusadeBonusAppliesAgainstBrute() {
        Fixture f = readyPair(2_000L, 2_000L);
        raiseTyranny(f.defender, 350L, System.currentTimeMillis());
        assertThat(settleOneMarch(f.attacker, f.defenderCoord, 500L).crusade())
                .as("C01 §3 的「全服围剿令」不能只活在 Tyranny 的判定函数里")
                .isEqualTo(configs.fixedParam("BONUS_SIEGE_PUBLIC_ENEMY"));
    }

    @Test
    @DisplayName("围剿按衰减后的暴虐值定档：十二个日切前的 350 点早该掉出围剿名单")
    void crusadeFollowsDecayedTyrannyNotStoredValue() {
        Fixture f = readyPair(2_000L, 2_000L);
        raiseTyranny(f.defender, 350L, System.currentTimeMillis() - 12L * 24 * 3_600_000L);
        assertThat(settleOneMarch(f.attacker, f.defenderCoord, 500L).crusade())
                .as("直接拿存档裸值定档会把三个月前的旧账当成现状 —— 那正好取消化了「靶子是打出来的」")
                .isZero();
    }

    @Test
    @DisplayName("跨过坐标暴露线那一刻，所在块的版本号必须变新（否则持有该块的客户端永远不会重新拉）")
    void crossingExposureThresholdInvalidatesOwnChunk() {
        Fixture f = readyPair(1_800L, 1_000L);
        // 90 分 + 一次碾压必须跨过 100（强横档 = 坐标不再受迷雾保护）。刻意不从 0 开始：
        // 从 0 累积到跨过 100 需要两个不同目标，那会把「防刷」那条规则也牵进这条断言
        raiseTyranny(f.attacker, 90L, System.currentTimeMillis());
        String homeChunk = f.attackerCoord.chunkKey(worldAppService.rules().chunkSize());
        long versionBefore = world.chunkVersion(homeChunk);

        arriveAndProcess(sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L)));

        assertThat(tyrannyOf(f.attacker)).as("夹具必须真的跨过 100，否则版本号那条断言什么也没验")
                .isGreaterThanOrEqualTo(100L);
        assertThat(world.chunkVersion(homeChunk))
                .as("档位跨过暴露线却不让块变新，「坐标可见」就只写在协议里：客户端手里那块是"
                        + "「已知版本、无实体」，版本号不动它就不会再来要")
                .isGreaterThan(versionBefore);
    }

    @Test
    @DisplayName("防刷：同一对玩家第二次互攻不再累积，单日对同一目标也只记一次")
    void tyrannyIsNotFarmable() {
        Fixture f = readyPair(1_800L, 1_000L);
        String first = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L));
        arriveAndProcess(first);
        long afterFirst = tyrannyOf(f.attacker);
        assertThat(afterFirst).isPositive();

        // 把兵补回去再打一次：这一对已经互相攻击过，防刷判定应当把它拦下。
        // **补兵之后必须重算守方战力**：圈层校验读的是守方存档里的匹配战力，
        // 而 giveTroops 只改了军队没刷新存档，存档里还是上一仗打完后的峰值地板（64000），
        // 落在攻方可攻击区间（72000 起）之下会被正当拒绝。
        // 这不是缺陷，是夹具漏了一步 —— 真实玩家补兵后打开面板就会触发重算
        // 守方要补得比攻方多：第二次出征能不能成，卡的不是战斗而是 B08 圈层 ——
        // 攻方的兵一部分还在上一仗的返程路上、一部分是新补的，重算后的战力比第一次更高，
        // 而守方只剩残兵，比值会冲破 2.0 的上限被正当拒绝（实测 2.35）。
        // 补到两边大致持平即可：这两条用例断言的是「暴虐值不再累积」与「护盾不被单人推起」，
        // 都只要求第二仗**打得起来**，不要求攻方赢
        giveTroops(f.attacker, Map.of("unit_infantry_t1", 1_800L));
        giveTroops(f.defender, Map.of("unit_infantry_t1", 3_000L));
        powerRefreshService.refresh(f.defender);
        powerRefreshService.refresh(f.attacker);
        String second = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L));
        arriveAndProcess(second);

        assertThat(tyrannyOf(f.attacker))
                .as("同一对玩家反复互攻不能把暴虐值刷上去，否则「两个小号轮流让大号打」就是完整套利链")
                .isEqualTo(afterFirst);
    }

    // ---------- 受害护盾 ----------

    @Test
    @DisplayName("受害护盾按不同攻击者计数：同一个人连打两次不触发，否则大佬能把目标永久锁进护盾")
    void victimShieldCountsDistinctAttackers() {
        Fixture f = readyPair(1_800L, 1_000L);
        String first = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L));
        arriveAndProcess(first);
        assertThat(players.findByPlayerId(f.defender).orElseThrow().pvp().attackerHits())
                .as("第一次攻击必须被记账").containsKey(f.attacker);

        // 守方要补得比攻方多：第二次出征能不能成，卡的不是战斗而是 B08 圈层 ——
        // 攻方的兵一部分还在上一仗的返程路上、一部分是新补的，重算后的战力比第一次更高，
        // 而守方只剩残兵，比值会冲破 2.0 的上限被正当拒绝（实测 2.35）。
        // 补到两边大致持平即可：这两条用例断言的是「暴虐值不再累积」与「护盾不被单人推起」，
        // 都只要求第二仗**打得起来**，不要求攻方赢
        giveTroops(f.attacker, Map.of("unit_infantry_t1", 1_800L));
        giveTroops(f.defender, Map.of("unit_infantry_t1", 3_000L));
        // 补兵之后必须重算双方战力，否则存档里还是上一仗后的旧值，
        // 圈层校验读的就是这个值（与防刷用例同一条理由）
        powerRefreshService.refresh(f.defender);
        powerRefreshService.refresh(f.attacker);
        String second = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_800L));
        arriveAndProcess(second);

        long now = System.currentTimeMillis();
        assertThat(players.findByPlayerId(f.defender).orElseThrow().pvp().shieldActive(now))
                .as("同一个攻击者连打两次不算「被多人围殴」，不该触发护盾").isFalse();
    }

    // ---------- 拒绝路径 ----------

    @Test
    @DisplayName("不能攻击自己的城：那会让自己既当攻方又当守方，掠夺等于把资源从左口袋搬到右口袋")
    void cannotAttackOwnCity() {
        Fixture f = readyPair(1_000L, 1_000L);
        Coord own = ownCityOf(f.attacker);
        assertThatThrownBy(() -> sendAttack(f.attacker, own, Map.of("unit_infantry_t1", 100L)))
                .isInstanceOf(BizException.class)
                .extracting(e -> ((BizException) e).errorCode())
                .isEqualTo(ErrorCode.WORLD_TARGET_INVALID);
    }

    // ---------- 夹具 ----------

    private record Fixture(String attacker, String defender, Coord attackerCoord, Coord defenderCoord) {
    }

    /**
     * 一对相邻的玩家：攻方在城市中心，守方在旁边 3 格。
     *
     * @param attackerTroops 攻方兵力
     * @param defenderTroops 守方兵力
     */
    private Fixture readyPair(long attackerTroops, long defenderTroops) {
        String attacker = newPlayerAt(256, 256);
        Coord attackerCoord = ownCityOf(attacker);
        Coord defenderCoord = Coord.of(attackerCoord.x() + 3, attackerCoord.y() + 1);
        String defender = newPlayerAt(defenderCoord.x(), defenderCoord.y());
        liftProtection(attacker);
        liftProtection(defender);

        giveTroops(attacker, Map.of("unit_infantry_t1", attackerTroops));
        giveTroops(defender, Map.of("unit_infantry_t1", defenderTroops));
        // 守方仓库：每种资源填到它自己 1 级容量的一半。**不能写死一个绝对值** ——
        // 各资源的容量不同，写死 20000 会在容量只有 10000 的资源上把存档写成非法状态
        // （current > cap），而 ResourceSettlement.settle 遇到这种状态会抛异常，
        // 炸点却在几十个调用之外的战力重算里，看起来完全不像夹具的问题。
        // 保护额度按容量比例自动算出，所以「可掠夺量 = 当前量 - 保护额度」这条口径会被真的走到
        for (String resourceType : List.of("WOOD", "STONE", "IRON", "GRAIN", "GOLD")) {
            setResource(defender, resourceType, configs.getResource(resourceType).initCap() / 2L);
        }

        // 两边都重算成真实战力后落库：出征时的圈层校验读的是存档值，
        // 而给兵之前存档里的 matchPower 是旧的。
        // **不伪造守方战力** —— PlayerPower 有「峰值不得低于当前匹配战力」的不变量，
        // 伪造高 matchPower 就必须同时伪造高 peakPower，而 B08 的峰值记忆让
        // matchPower = max(当前值, 峰值衰减后的地板)，于是结算时重算出来的守方战力
        // 仍然是攻方那个量级，战力比恒等于 1、暴虐值永远不累积 ——
        // 看起来像「暴虐值坏了」，实际是夹具把峰值也伪造了。
        // 兵力比由用例自己给：1.8 倍落在圈层的 [0.5, 2.0] 内所以能出发，
        // 又高于暴虐阈值 1.5 所以会累积
        powerRefreshService.refresh(attacker);
        powerRefreshService.refresh(defender);
        return new Fixture(attacker, defender, attackerCoord, defenderCoord);
    }

    private String sendAttack(String attackerId, Coord target, Map<String, Long> units) {
        List<MarchUnit> marched = new ArrayList<>();
        units.forEach((unitId, count) -> marched.add(new MarchUnit(unitId, count)));
        return marchAppService.send(attackerId, new MarchReq(newRequestId(),
                target.x(), target.y(), marched, List.of(), MarchAction.ATTACK)).march().marchId();
    }

    /**
     * 把行军推进到「已到点」并触发到期扫描。服务端不跑定时器，测试也不 sleep。
     *
     * <p>arriveAt 改成本段的<b>起点</b>而不是某个传进来的时刻：传进来的往往是未来，
     * 那样到期扫描会认为「还没到点」，测试就会看到状态没推进却找不到原因。
     */
    private void arriveAndProcess(String marchId) {
        March march = marches.findById(marchId).orElseThrow();
        long version = marches.versionOf(marchId);
        march.restore(march.startAt(), march.returnArriveAt(), march.returnStartAt(),
                march.returnFrom(), march.load(), march.status(), march.gatherStartAt(),
                march.units());
        marches.save(march, version);
        dueQueue.reschedule(marchId, march.startAt());
        marchAppService.processDue(march.playerId(), System.currentTimeMillis());
    }

    private Coord ownCityOf(String playerId) {
        return worldAppService.homeOf(playerId);
    }

    private long totalTroops(String playerId) {
        return armies.findByPlayerId(playerId).map(ArmyState::totalTroops).orElse(0L);
    }

    /** 这个号当前的伤兵总数（疲劳按伤兵算，而伤兵住在这份存档里）。 */
    private long totalWounded(String playerId) {
        return armies.findByPlayerId(playerId).map(army -> {
            long sum = 0L;
            for (long count : army.wounded().values()) {
                sum += count;
            }
            return sum;
        }).orElse(0L);
    }

    /**
     * 把攻方塞进「一个联盟里的一国」，并把这一国登记成一场仗的参战方（疲劳只对参战方生效）。
     *
     * <p>刻意不去走宣战那条路：这一格验的是**疲劳接在战斗漏斗与行军漏斗上**，而不是宣战
     * （那条路在 WarEndpointTest 里另有判据）。用存储直写把前置摆好，红的时候才能确定红在疲劳这一句上。
     */
    private void enrollAttackerIntoWar(String attackerId, long now) {
        String allianceId = "AL-fatigue-" + attackerId;
        com.ironoath.core.social.Alliance alliance = com.ironoath.core.social.Alliance.create(
                allianceId, "疲劳盟" + attackerId, "FAT", attackerId, 1_000L, socialRules.allianceRules());
        social.saveAlliance(alliance, 0L);
        com.ironoath.core.nation.Nation nation = com.ironoath.core.nation.Nation.found(
                "N-fatigue-" + attackerId, "疲劳国", attackerId, allianceId, 10L, 20L, now,
                nationRules.rules());
        nations.insertIfAbsent(nation);
        com.ironoath.core.nation.WarScoreBoard board =
                new com.ironoath.core.nation.WarScoreBoard(warRules.rules(), now);
        board.registerNation(nation.id());
        board.registerNation("N-bystander");
        assertThat(wars.insertIfNoneActive(board)).as("夹具前提：这一场仗摆起来了").isTrue();
    }

    private long tyrannyOf(String playerId) {
        return players.findByPlayerId(playerId).orElseThrow().pvp().tyranny();
    }

    /**
     * 发一支队伍到点，然后<b>直接调结算边界</b>打一仗，返回它实际喂进内核的攻方乘区 F。
     *
     * <p>本类的其它用例都刻意走完整行军链路（出征 → 到期扫描 → 战斗 → 返程），因为链上有几处容易断的接缝。
     * 这一处是有意例外：要断言的恰恰是「结算自己带出来的那个加成」，而加成没有协议字段、
     * 也不在战报视图里 —— 走完整链路的话它会被 {@code MarchAppService} 丢掉，测试就只能去猜。
     * 所以让 {@code resolve} 把它用的那个值原样返回，装配与喂入是同一个局部变量，无从漂移。
     */
    private BattleModifier settleOneMarch(String attackerId, Coord target, long units) {
        String marchId = sendAttack(attackerId, target, Map.of("unit_infantry_t1", units));
        March march = marches.findById(marchId).orElseThrow();
        return playerCityBattleService.resolve(march, System.currentTimeMillis(),
                Map.of(attackerId, 1L)).attackerModifier();
    }

    /** 受害账本：谁在窗口内打过这个人。复仇判定读的就是它。 */
    private Map<String, Long> attackerHitsOf(String playerId) {
        return players.findByPlayerId(playerId).orElseThrow().pvp().attackerHits();
    }

    /** 直接写暴虐值与它的推进时刻（{@code PlayerPvp} 要求两者同时给，见其构造器校验）。 */
    private void raiseTyranny(String playerId, long value, long touchedAt) {
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        save.setPvp(save.pvp().withTyranny(value, touchedAt));
        players.save(save);
    }

    private long resourceOf(String playerId, String resourceType) {
        return players.findByPlayerId(playerId).orElseThrow().resource(resourceType).current();
    }

    private void giveTroops(String playerId, Map<String, Long> byUnitId) {
        if (armies.findByPlayerId(playerId).isEmpty()) {
            armies.insertIfAbsent(playerId, new ArmyState());
        }
        ArmyState army = armies.findByPlayerId(playerId).orElseThrow();
        long version = armies.versionOf(playerId);
        byUnitId.forEach(army::add);
        armies.save(playerId, army, version);
    }

    private void setResource(String playerId, String resourceType, long amount) {
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        PlayerResourceState state = save.resource(resourceType);
        save.putResource(resourceType, new PlayerResourceState(
                amount, Math.max(state.cap(), amount), state.protectedAmount(),
                state.perHour(), state.lastSettle()));
        players.save(save);
    }

    private void liftProtection(String playerId) {
        PlayerSave save = players.findByPlayerId(playerId).orElseThrow();
        save.setProtectUntil(null);
        players.save(save);
    }

    private String newPlayerAt(int x, int y) {
        String playerId = playerInitService.init(new PlayerInitReq(
                "req-" + UUID.randomUUID(), "dev-" + UUID.randomUUID(), "PVP 测试", 1_700_000_000_000L, ""))
                .playerId();
        assertThat(world.placeCity(playerId, Coord.of(x, y)))
                .as("夹具必须能把城放到 (%d,%d)", x, y).isTrue();
        return playerId;
    }

    private static String newRequestId() {
        return "req-" + UUID.randomUUID();
    }

    @Test
    @DisplayName("验收8 之二：出征战败真的会记 BATTLE_LOST，而赢的一方不记（平局也不算）")
    void losingAnAttackMarksBattleLost() {
        // 必须落在同一个战力圈层内（10 打 5000 会被"无法发起进攻"挡在门外），
        // 所以「输」用同圈层内的少打多来造：1300 vs 1800（上界是攻方战力的 4 倍，1800 守军贴着线内）
        Fixture pair = readyPair(1_300L, 1_800L);

        String marchId = sendAttack(pair.attacker(), pair.defenderCoord(),
                Map.of("unit_infantry_t1", 1_300L));
        arriveAndProcess(marchId);

        assertThat(players.findByPlayerId(pair.attacker()).orElseThrow().giftPopup().triggeredAtOf("BATTLE_LOST"))
                .as("输的一方要记下时刻").isPositive();
        assertThat(players.findByPlayerId(pair.defender()).orElseThrow().giftPopup().triggeredAtOf("BATTLE_LOST"))
                .as("赢的一方不该被记成战败").isZero();
    }

    @Test
    @DisplayName("攻城到达先结算到期治疗，守军归队参战，行军外的攻方兵力保留")
    void dueTreatmentAtCityArrival() {
        Fixture f = readyPair(1_800L, 1_000L);
        String march = sendAttack(f.attacker, f.defenderCoord, Map.of("unit_infantry_t1", 1_700L));
        var attack = BattleHospitalFixture.prepare(f.attacker, 0L, cities, armies, armyAppService);
        var defense = BattleHospitalFixture.prepare(f.defender, 0L, cities, armies, armyAppService);
        String attackHelp = attack.dueTreatmentWithHelp(players, armies, armyAppService, social);
        String defenseHelp = defense.dueTreatmentWithHelp(players, armies, armyAppService, social);
        arriveAndProcess(march);

        var brief = battleReportService.list(f.attacker).reports().get(0);
        var result = battleReportService.open(f.attacker, brief.reportId()).result();
        assertThat(result.attackerWounded()).isPositive();
        assertThat(result.defenderWounded()).isEqualTo(defense.occupied());
        assertThat(totalTroops(f.attacker)).isEqualTo(100L + attack.occupied());
        assertThat(totalTroops(f.defender) + brief.defenderLoss()).isEqualTo(1_000L + defense.occupied());
        assertThat(armies.findByPlayerId(f.attacker).orElseThrow().totalWounded())
                .isEqualTo(result.attackerWounded());
        assertThat(armies.findByPlayerId(f.defender).orElseThrow().totalWounded())
                .isEqualTo(result.defenderWounded());
        assertThat(social.helpRequest(attackHelp)).as("归队后应撤回本批求助").isEmpty();
        assertThat(social.helpRequest(defenseHelp)).as("归队后应撤回本批求助").isEmpty();
    }

    @Test
    @DisplayName("预检按到期时刻识别仅有治疗归队的守军，预检本身不写档")
    void dueDefenseIsVisibleAtPrecheck() {
        Fixture f = readyPair(1_000L, 1_000L);
        ArmyState defense = armies.findByPlayerId(f.defender).orElseThrow();
        defense.deduct("unit_infantry_t1", 1_000L);
        defense.admitWounded(Map.of("unit_infantry_t1", 1_000L), 1_000L);
        long finish = defense.startTreatment(6_000L, Map.of(), 1L);
        long version = armies.save(f.defender, defense, armies.versionOf(f.defender));
        assertThatThrownBy(() -> playerCityBattleService.precheck(f.attacker, f.defender, finish - 1L))
                .isInstanceOf(com.ironoath.common.BizException.class);
        playerCityBattleService.precheck(f.attacker, f.defender, finish);
        assertThat(armies.versionOf(f.defender)).isEqualTo(version);
        assertThat(armies.findByPlayerId(f.defender).orElseThrow().totalWounded()).isEqualTo(1_000L);
    }
}
