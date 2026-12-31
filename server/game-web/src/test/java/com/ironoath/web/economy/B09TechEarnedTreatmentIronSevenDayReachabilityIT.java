package com.ironoath.web.economy;

/**
 * One seven-day candidate may buy one additional production iron box for the first sole-iron
 * treatment deficit that fits the original growth budget. The thirty-stage goal stays strict.
 */
final class B09TechEarnedTreatmentIronSevenDayReachabilityIT extends G01ProductionReachabilityTest {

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
    boolean usesBoundedTreatmentIron() {
        return true;
    }

    @Override
    int observationDays() {
        return 7;
    }
}
