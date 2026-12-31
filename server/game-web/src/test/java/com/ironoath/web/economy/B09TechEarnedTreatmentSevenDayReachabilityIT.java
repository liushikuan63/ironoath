package com.ironoath.web.economy;

/**
 * Separate seven-day experiment with bounded whole-hospital recovery for the priority account.
 * All recovery uses production treatment costs, queues and the original session deadline.
 */
final class B09TechEarnedTreatmentSevenDayReachabilityIT extends G01ProductionReachabilityTest {

    @Override
    boolean requiresSevenDayStageGoal() {
        return true;
    }

    @Override
    boolean usesTechEarnedPolicy() {
        return true;
    }

    @Override
    boolean usesStageTreatmentRecovery() {
        return true;
    }

    @Override
    int observationDays() {
        return 7;
    }
}
