package com.ironoath.core.city;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ResourceSettlementIdempotenceTest {

    private static final long START = 1_700_000_000_000L;
    private static final long HOUR = 3_600_000L;

    @Test
    @DisplayName("每小时 978 产量在 7361 毫秒结算后，同钟重读不再入账")
    void repeatedReadsAtTheSameClockDoNotCreditThe978PerHourRemainderAgain() {
        long now = START + 7_361L;
        ResourceSettlement.Result first = ResourceSettlement.settle(0L, 100L, 978L, START, now);
        assertThat(first.produced()).isEqualTo(1L);
        assertThat(first.current()).isEqualTo(1L);

        ResourceSettlement.Result latest = first;
        for (int read = 0; read < 8; read++) {
            latest = ResourceSettlement.settle(latest.current(), 100L, 978L, latest.lastSettle(), now);
            assertThat(latest.produced()).as("同钟读取 %d", read + 1).isZero();
            assertThat(latest.current()).isEqualTo(1L);
            assertThat(latest.lastSettle()).isEqualTo(first.lastSettle());
        }
    }

    @Test
    @DisplayName("已入账产量消耗到首个足够的整毫秒，剩余整毫秒继续结转")
    void nonDivisibleProductionConsumesTheFirstSufficientMillisecond() {
        ResourceSettlement.Result first = ResourceSettlement.settle(
                0L, 100L, 978L, START, START + 7_361L);
        assertThat(first.produced()).isEqualTo(1L);
        assertThat(first.lastSettle()).isEqualTo(START + 3_681L);

        ResourceSettlement.Result next = ResourceSettlement.settle(
                first.current(), 100L, 978L, first.lastSettle(), START + 7_362L);
        assertThat(next.produced()).isEqualTo(1L);
        assertThat(next.current()).isEqualTo(2L);
        assertThat(next.lastSettle()).isEqualTo(START + 7_362L);
    }

    @Test
    @DisplayName("产量对应整毫秒时保留未用的 111 毫秒，同钟重读不增产")
    void exactDivisionKeepsTheUnusedWholeMillisecondRemainder() {
        long now = START + 6_111L;
        ResourceSettlement.Result first = ResourceSettlement.settle(0L, 100L, 1_200L, START, now);
        assertThat(first.produced()).isEqualTo(2L);
        assertThat(first.lastSettle()).isEqualTo(START + 6_000L);

        ResourceSettlement.Result repeated = ResourceSettlement.settle(
                first.current(), 100L, 1_200L, first.lastSettle(), now);
        assertThat(repeated.produced()).isZero();
        assertThat(repeated.current()).isEqualTo(2L);
        assertThat(repeated.lastSettle()).isEqualTo(first.lastSettle());
    }

    @Test
    @DisplayName("未满一个单位时保留结算起点，同钟重读仍不产出")
    void noWholeUnitLeavesTheSettlementClockAvailableForFutureAccrual() {
        long now = START + 3_680L;
        ResourceSettlement.Result first = ResourceSettlement.settle(7L, 100L, 978L, START, now);
        assertThat(first.produced()).isZero();
        assertThat(first.current()).isEqualTo(7L);
        assertThat(first.lastSettle()).isEqualTo(START);

        ResourceSettlement.Result repeated = ResourceSettlement.settle(
                first.current(), 100L, 978L, first.lastSettle(), now);
        assertThat(repeated.produced()).isZero();
        assertThat(repeated.lastSettle()).isEqualTo(START);
    }

    @Test
    @DisplayName("零速率与零时差均不产生资源")
    void zeroRateAndZeroElapsedTimeDoNotProduceResources() {
        ResourceSettlement.Result zeroRate = ResourceSettlement.settle(
                7L, 100L, 0L, START, START + HOUR);
        assertThat(zeroRate.produced()).isZero();
        assertThat(zeroRate.current()).isEqualTo(7L);
        assertThat(zeroRate.lastSettle()).isEqualTo(START + HOUR);

        ResourceSettlement.Result sameTime = ResourceSettlement.settle(7L, 100L, 978L, START, START);
        assertThat(sameTime.produced()).isZero();
        assertThat(sameTime.current()).isEqualTo(7L);
        assertThat(sameTime.lastSettle()).isEqualTo(START);
    }

    @Test
    @DisplayName("已入账产量乘一小时溢出 long 时，BigInteger 向上取整仍阻止同钟重复入账")
    void overflowingConsumedTimeNumeratorStillRoundsUpAndPreventsReplayCredit() {
        long perHour = 3_600_000_000_000_001L;
        long expectedOutput = 10_001_000_000_000L;
        long now = START + 10_001L;
        assertThatThrownBy(() -> Math.multiplyExact(expectedOutput, HOUR))
                .isInstanceOf(ArithmeticException.class);

        ResourceSettlement.Result first = ResourceSettlement.settle(
                0L, Long.MAX_VALUE, perHour, START, now);
        assertThat(first.produced()).isEqualTo(expectedOutput);
        ResourceSettlement.Result repeated = ResourceSettlement.settle(
                first.current(), Long.MAX_VALUE, perHour, first.lastSettle(), now);
        assertThat(repeated.produced()).isZero();
        assertThat(repeated.current()).isEqualTo(expectedOutput);
        assertThat(first.lastSettle()).isEqualTo(now);
    }

    @Test
    @DisplayName("最大 long 速率的一毫秒产出按整毫秒消费，ceil 运算不发生加法溢出")
    void maximumRateDoesNotOverflowCeilingAdditionOrRepeatOneMillisecondOfOutput() {
        long now = START + 1L;
        ResourceSettlement.Result first = ResourceSettlement.settle(
                0L, Long.MAX_VALUE, Long.MAX_VALUE, START, now);
        assertThat(first.produced()).isEqualTo(2_562_047_788_015L);
        assertThat(first.lastSettle()).isEqualTo(now);

        ResourceSettlement.Result repeated = ResourceSettlement.settle(
                first.current(), Long.MAX_VALUE, Long.MAX_VALUE, first.lastSettle(), now);
        assertThat(repeated.produced()).isZero();
        assertThat(repeated.current()).isEqualTo(first.current());
    }

    @Test
    @DisplayName("BigInteger 中间积恰好整除时，最大 long 一小时产量精确入账")
    void overflowingNumeratorPreservesAnExactlyDivisibleHour() {
        long now = START + HOUR;
        assertThatThrownBy(() -> Math.multiplyExact(Long.MAX_VALUE, HOUR))
                .isInstanceOf(ArithmeticException.class);

        ResourceSettlement.Result first = ResourceSettlement.settle(
                0L, Long.MAX_VALUE, Long.MAX_VALUE, START, now);
        assertThat(first.produced()).isEqualTo(Long.MAX_VALUE);
        assertThat(first.current()).isEqualTo(Long.MAX_VALUE);
        assertThat(first.lastSettle()).isEqualTo(now);

        ResourceSettlement.Result repeated = ResourceSettlement.settle(
                first.current(), Long.MAX_VALUE, Long.MAX_VALUE, first.lastSettle(), now);
        assertThat(repeated.produced()).isZero();
        assertThat(repeated.current()).isEqualTo(Long.MAX_VALUE);
    }

    @Test
    @DisplayName("负持有量、负容量与负速率仍被拒绝")
    void negativeInputsRemainRejected() {
        assertThatThrownBy(() -> ResourceSettlement.settle(-1L, 100L, 978L, START, START + 1L))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> ResourceSettlement.settle(0L, -1L, 978L, START, START + 1L))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> ResourceSettlement.settle(0L, 100L, -1L, START, START + 1L))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
