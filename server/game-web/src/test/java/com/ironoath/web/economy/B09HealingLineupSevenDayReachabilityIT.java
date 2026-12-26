package com.ironoath.web.economy;

/**
 * Runs the ordinary seven schedules with a healing preference at quest choice and deployment.
 * The same account must earn its heroes and all thirty cumulative three-star records by day seven.
 */
final class B09HealingLineupSevenDayReachabilityIT extends G01ProductionReachabilityTest {

    @Override
    boolean requiresSevenDayStageGoal() {
        return true;
    }

    @Override
    boolean usesHealingLineup() {
        return true;
    }

    @Override
    int observationDays() {
        return 7;
    }
}
