package com.ironoath.web.economy;

/**
 * A separate seven-day candidate reserves cavalry for an unfinished cavalry-only stage within
 * the current frontier and three following configured stages of the same chapter. A different
 * unfinished restriction stops the lookahead. Locked future stages supply planning information,
 * while actual unlocks still control challenges. The original troop quotas, real debits, hospital
 * reserve, session/write deadlines and thirty cumulative three-star assertions remain enforced.
 */
final class B09TechEarnedTreatmentIronCavalryLookaheadSevenDayReachabilityIT extends G01ProductionReachabilityTest {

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
    boolean usesTreatmentAndCavalryReserve() {
        return true;
    }

    @Override
    boolean usesCavalryLookahead() {
        return true;
    }

    @Override
    int observationDays() {
        return 7;
    }
}
