package com.ironoath.battle;

import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * 职责：一方军队的战前快照（不可变）。
 * 依赖：无（纯数据）。
 *
 * <p><b>units 用 EnumMap 而不是 HashMap</b>（B05 §1.7 确定性保障）：
 * HashMap 的迭代顺序依赖 hash 与桶容量，同一份数据在不同 JVM 上可能给出不同顺序。
 * 求和本身满足交换律所以看不出问题，但损失分摊要决定「先扣哪个兵种」，
 * 顺序不同结果就不同 —— 同 seed 的战报将无法复现，而这正是本项目最不能接受的事。
 * EnumMap 严格按枚举声明顺序迭代，构造时就把顺序钉死。
 *
 * @param sideId           这一方的标识（玩家 id 或野怪 id），仅用于战报与日志
 * @param heroes           上阵武将。顺序影响技能触发（B05 §1.4），用 {@link #heroesBySlot()} 取有序视图
 * @param units            各兵种数量。允许某兵种为 0，不允许负数
 * @param techBonus        科技加成（乘区 B）
 * @param equipBonusFixed  既有装备加成。保留其同时参与攻击乘区 C 与防御旧池的语义
 * @param equipSetAtkBonusFixed 套装的攻击增量。只参与攻击乘区 C，旧快照缺字段时按 0 处理
 * @param formation        阵型，决定兵种落在哪一排（V1 只有 STANDARD）
 * @param hospitalCapacity 医院容量。伤兵超出容量的部分直接死亡（B00 伤兵规则）
 * @param orgBonus         组织侧加成（乘区 G 国策 / 乘区 H 城墙）。无国家、无城墙时传 {@link OrgBonus#none()}
 * @param members          合并军队内的原成员兵权；为空表示旧式非成员战斗
 */
public record ArmySide(
        String sideId,
        List<HeroSnapshot> heroes,
        Map<UnitType, Long> units,
        TechBonus techBonus,
        long equipBonusFixed,
        FormationType formation,
        long hospitalCapacity,
        OrgBonus orgBonus,
        List<BattleMember> members,
        Long equipSetAtkBonusFixed) {

    /**
     * 七参构造器（组织侧加成恒为 0）。
     *
     * <p>打野、PVE、平衡 CLI 与全部「无国策」的内核测试都走它 ——
     * 这些场景本来就不该有国策加成，让它们数第八个参数只会增加笔误面。
     * <b>玩家城 PVP 那条路径必须走八参版本</b>，否则国策与城墙永远不生效；
     * {@code BattleArmyFactory} 是它唯一的生产方。
     */
    public ArmySide(String sideId, List<HeroSnapshot> heroes, Map<UnitType, Long> units,
                    TechBonus techBonus, long equipBonusFixed, FormationType formation,
                    long hospitalCapacity) {
        this(sideId, heroes, units, techBonus, equipBonusFixed, formation, hospitalCapacity,
                OrgBonus.none(), List.of());
    }

    /** Existing eight-argument callers have no member-attribution snapshot. */
    public ArmySide(String sideId, List<HeroSnapshot> heroes, Map<UnitType, Long> units,
                    TechBonus techBonus, long equipBonusFixed, FormationType formation,
                    long hospitalCapacity, OrgBonus orgBonus) {
        this(sideId, heroes, units, techBonus, equipBonusFixed, formation, hospitalCapacity,
                orgBonus, List.of());
    }

    /** Existing nine-argument callers retain their original equipment semantics. */
    public ArmySide(String sideId, List<HeroSnapshot> heroes, Map<UnitType, Long> units,
                    TechBonus techBonus, long equipBonusFixed, FormationType formation,
                    long hospitalCapacity, OrgBonus orgBonus, List<BattleMember> members) {
        this(sideId, heroes, units, techBonus, equipBonusFixed, formation, hospitalCapacity,
                orgBonus, members, 0L);
    }

    public ArmySide {
        if (sideId == null || sideId.isBlank()) {
            throw new IllegalArgumentException("sideId 不得为空");
        }
        if (techBonus == null) {
            throw new IllegalArgumentException("techBonus 不得为 null，sideId=" + sideId);
        }
        if (formation == null) {
            throw new IllegalArgumentException("formation 不得为 null，sideId=" + sideId);
        }
        if (equipBonusFixed < 0L) {
            throw new IllegalArgumentException("equipBonusFixed 不得为负，sideId=" + sideId);
        }
        // Mongo 旧 BSON 缺字段会传 null，使用盒装入口并在不可变快照内归零。
        equipSetAtkBonusFixed = equipSetAtkBonusFixed == null ? 0L : equipSetAtkBonusFixed;
        if (equipSetAtkBonusFixed < 0L) {
            throw new IllegalArgumentException("equipSetAtkBonusFixed 不得为负，sideId=" + sideId);
        }
        if (hospitalCapacity < 0L) {
            throw new IllegalArgumentException("hospitalCapacity 不得为负，sideId=" + sideId);
        }
        if (orgBonus == null) {
            throw new IllegalArgumentException("orgBonus 不得为 null，无加成请用 OrgBonus.none()，sideId=" + sideId);
        }
        heroes = List.copyOf(heroes);
        units = toEnumMap(units, sideId);
        members = List.copyOf(members == null ? List.of() : members);
        validateMembers(members, units, heroes, sideId);
        validateSlots(heroes, sideId);
    }

    /** 攻击乘区 C 的装备来源在区内相加，套装增量不进入防御旧池。 */
    public long attackEquipBonusFixed() {
        return Math.addExact(equipBonusFixed, equipSetAtkBonusFixed);
    }

    private static void validateMembers(List<BattleMember> members, Map<UnitType, Long> units,
                                        List<HeroSnapshot> heroes, String sideId) {
        if (members.isEmpty()) return;
        Map<String, Boolean> seen = new java.util.HashMap<>();
        Map<UnitType, Long> merged = new EnumMap<>(UnitType.class);
        for (UnitType type : UnitType.values()) merged.put(type, 0L);
        for (BattleMember member : members) {
            if (member == null || seen.put(member.playerId(), Boolean.TRUE) != null)
                throw new IllegalArgumentException("战斗成员重复或缺失，sideId=" + sideId);
            member.units().forEach((type, count) -> merged.merge(type, count, Math::addExact));
        }
        if (!merged.equals(units)) throw new IllegalArgumentException("战斗成员兵权与合并输入不守恒，sideId=" + sideId);
        for (HeroSnapshot hero : heroes) {
            if (hero.playerId() != null && !seen.containsKey(hero.playerId()))
                throw new IllegalArgumentException("武将原成员不在本次战斗兵权内，heroId=" + hero.heroId());
        }
    }

    /** 复制成 EnumMap，顺带把四个兵种补全（缺省的按 0 处理）并校验非负。 */
    private static Map<UnitType, Long> toEnumMap(Map<UnitType, Long> source, String sideId) {
        if (source == null) {
            throw new IllegalArgumentException("units 不得为 null，sideId=" + sideId);
        }
        Map<UnitType, Long> copy = new EnumMap<>(UnitType.class);
        for (UnitType type : UnitType.values()) {
            long count = source.getOrDefault(type, 0L);
            if (count < 0L) {
                throw new IllegalArgumentException(
                        "兵种数量不得为负，sideId=" + sideId + ", " + type + "=" + count);
            }
            copy.put(type, count);
        }
        // 战前快照会随原输入保存；访问器也不能改兵数，否则同seed无法重放原战果。
        return java.util.Collections.unmodifiableMap(copy);
    }

    /** 站位不得重复：两个武将同 slot 会让技能触发顺序不确定。 */
    private static void validateSlots(List<HeroSnapshot> heroes, String sideId) {
        for (int i = 0; i < heroes.size(); i++) {
            for (int j = i + 1; j < heroes.size(); j++) {
                if (heroes.get(i).slot() == heroes.get(j).slot()) {
                    throw new IllegalArgumentException("武将站位重复，sideId=" + sideId
                            + ", slot=" + heroes.get(i).slot()
                            + "（" + heroes.get(i).heroId() + " 与 " + heroes.get(j).heroId() + "）");
                }
            }
        }
    }

    /** 按 slot 升序返回武将（技能触发顺序）。 */
    public List<HeroSnapshot> heroesBySlot() {
        return heroes.stream()
                .sorted((a, b) -> Integer.compare(a.slot(), b.slot()))
                .toList();
    }

    /** 总兵数。按枚举声明顺序累加，结果可复现。 */
    public long totalUnits() {
        return totalOf(units);
    }

    /** 对一份兵力表求总兵数，供内核在逐回合结算中复用。 */
    public static long totalOf(Map<UnitType, Long> counts) {
        long total = 0L;
        for (UnitType type : UnitType.values()) {
            total += counts.getOrDefault(type, 0L);
        }
        return total;
    }
}
