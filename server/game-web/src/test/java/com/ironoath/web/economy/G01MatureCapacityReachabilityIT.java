package com.ironoath.web.economy;

/**
 * A separate 180-day experiment lets the two existing mature strategies consume the current
 * production ArmyListResp troop capacity. Every other strategy and all original resource,
 * training, deployment and session budgets retain their existing controls. At least one mature
 * strategy must actually win its original Lv40 target. A failed goal retains the full final
 * profiles with completed=false. The independent B09 seven-day gate stays disabled.
 * Run the inherited experiment explicitly with Surefire -Dtest=G01MatureCapacityReachabilityIT#recordsReachabilityThroughProductionServicesWithoutGrantingFixtureAssets.
 */
final class G01MatureCapacityReachabilityIT extends G01ProductionReachabilityTest {

    @Override
    boolean usesMatureCapacity() {
        return true;
    }

    @Override
    boolean requiresMatureMonsterGoal() {
        return true;
    }
}
