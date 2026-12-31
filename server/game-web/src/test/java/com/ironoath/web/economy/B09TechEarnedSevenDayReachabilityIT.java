package com.ironoath.web.economy;

/**
 * Isolated seven-day strategy experiment over the same ordinary seven-account world.
 * Only the priority-research account additionally uses the existing earned-growth policy.
 * The original G01 and B09 controls retain their declared policies and 180-day horizon.
 * This entry always requires the original thirty-stage cumulative three-star goal.
 */
final class B09TechEarnedSevenDayReachabilityIT extends G01ProductionReachabilityTest {

    @Override
    boolean requiresSevenDayStageGoal() {
        return true;
    }

    @Override
    boolean usesTechEarnedPolicy() {
        return true;
    }

    @Override
    int observationDays() {
        return 7;
    }
}
