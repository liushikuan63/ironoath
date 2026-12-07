package com.ironoath.web.economy;

/**
 * A labelled seven-day candidate uses a legal terminal training batch before the next already
 * scheduled session. It retains the existing eight training writes, real production costs and
 * finishAt, one treatment iron supplement, and the strict thirty-stage cumulative three-star goal.
 * Day seven cannot borrow time from day eight. The original 180-day control stays separate.
 */
final class B09TechEarnedTreatmentIronOfflineTrainingSevenDayReachabilityIT extends G01ProductionReachabilityTest {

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
    boolean usesOfflineTraining() {
        return true;
    }

    @Override
    int observationDays() {
        return 7;
    }
}
