package com.ironoath.web.economy;

/**
 * B09's explicit seven-day gate over the same production experiment and ordinary free-account strategies.
 * The inherited experiment records the complete day-seven state before requiring all thirty stages
 * cumulatively three-starred. Only a passing day-seven goal can continue to the shared 180-day checks.
 * Run explicitly with Surefire -Dtest=B09SevenDayReachabilityIT because its default scan omits *IT.
 */
final class B09SevenDayReachabilityIT extends G01ProductionReachabilityTest {

    @Override
    boolean requiresSevenDayStageGoal() {
        return true;
    }
}
