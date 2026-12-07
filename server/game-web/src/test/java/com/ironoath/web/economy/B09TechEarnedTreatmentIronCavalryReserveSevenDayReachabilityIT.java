package com.ironoath.web.economy;

/**
 * A separate seven-day strategy reserves actual unpaid hospital treatment iron and gives the
 * current cavalry-only frontier the existing troop allocation. Ordinary battles retain cavalry,
 * and a stage is attempted at most once per session. Real debits, original session/write budgets,
 * terminal offline training, the single treatment supplement and the strict goal stay in force.
 */
final class B09TechEarnedTreatmentIronCavalryReserveSevenDayReachabilityIT extends G01ProductionReachabilityTest {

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
    int observationDays() {
        return 7;
    }
}
