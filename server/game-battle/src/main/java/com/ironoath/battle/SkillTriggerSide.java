package com.ironoath.battle;

/** 记录技能触发方，避免战报层用重复 heroId 反推归属。 */
public enum SkillTriggerSide {
    ATTACKER,
    DEFENDER
}
