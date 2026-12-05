package com.ironoath.web.service;

import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.GachaCfg;
import com.ironoath.config.cfg.HeroCfg;
import com.ironoath.common.num.FixedPoint;
import com.ironoath.core.gacha.GachaEngine;
import com.ironoath.core.gacha.Tier;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.math.BigInteger;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 职责：把 gacha 表 + hero 表组装成 {@link GachaEngine.Pool}，并暴露「公示概率」的读法。
 * 依赖：game-config（读表）、game-core（引擎数据结构）。
 *
 * <p><b>抽卡与概率公示必须共用这一份组装逻辑</b>，这是 B06 验收 3 的实现方式：
 * 「客户端概率面板数值与配置完全一致」不能靠两处各读一遍配置来保证 ——
 * 两处各读一遍，就存在「面板按 A 口径算、实际按 B 口径抽」的可能，
 * 而这个偏差不会报错，只会在玩家投诉「公示 2% 实际 1%」时才被发现。
 * 只有一个组装入口，面板与抽取就必然是同一份数字。
 *
 * <p><b>两组概率的分工必须记住</b>：
 * <ul>
 *   <li>{@code ssrChance/srChance/rChance/nChance} = <b>公示概率</b>（综合概率，含保底）。
 *       面板与合规核查用这一组。</li>
 *   <li>{@code ssrBaseChance/…} = <b>每抽基础概率</b>。引擎只用这一组。</li>
 * </ul>
 * 搞反的后果是综合概率偏离公示值约 0.5%（标准池实测 2.496% vs 公示 2%），
 * 既超出验收 1 的 0.3% 容差，也构成公示不实。校准见 tools/gacha-calibrate。
 */
@Component
public class GachaPoolFactory {

    private final ConfigRegistry configs;

    public GachaPoolFactory(ConfigRegistry configs) {
        this.configs = configs;
    }

    /** 组装引擎用的池子。四档用<b>基础概率</b>。 */
    public GachaEngine.Pool pool(GachaCfg cfg) {
        Map<Tier, List<String>> ids = new LinkedHashMap<>();
        Map<Tier, List<HeroCfg>> byTier = heroesByTier();
        for (Tier tier : Tier.values()) {
            List<String> list = new ArrayList<>();
            for (HeroCfg hero : byTier.get(tier)) {
                list.add(hero.id());
            }
            ids.put(tier, list);
        }
        // 原样传递配置，包括明确的 0。Pool 继续校验跨列关系，不能替无 UP 的误配归零。
        return new GachaEngine.Pool(cfg.id(),
                GachaEngine.chances(cfg.ssrBaseChance(), cfg.srBaseChance(),
                        cfg.rBaseChance(), cfg.nBaseChance()),
                cfg.ssrPity(), cfg.srPity(), ids,
                cfg.upHeroId(),
                cfg.upShare(), cfg.upGuaranteeAfter());
    }

    /** 按稀有度分组的武将名单。顺序即 hero 表声明顺序 —— 同档内等概率抽取，顺序必须稳定才可复现。 */
    public Map<Tier, List<HeroCfg>> heroesByTier() {
        Map<Tier, List<HeroCfg>> out = new LinkedHashMap<>();
        for (Tier tier : Tier.values()) {
            out.put(tier, new ArrayList<>());
        }
        for (HeroCfg hero : configs.all(HeroCfg.class)) {
            out.get(Tier.valueOf(hero.rarity().name())).add(hero);
        }
        return out;
    }

    /**
     * UP 武将自己所在的稀有度档位；无 UP 时返回 null。
     *
     * <p><b>不能写死 SSR</b>：新手池 UP 的是一名 SR（gacha 表该行的 why 写了理由）。
     * 写死 SSR 的后果是概率面板在 SSR 档里减掉一个不存在的 UP 名额、
     * 又在 SR 档里漏掉真实的 UP 加成，逐武将概率加总与档位公示值对不上 ——
     * 而 B06 验收 3 要求的正是「面板数值与配置完全一致」。
     */
    public Tier upTierOf(GachaCfg cfg) {
        if (cfg.upHeroId() == null) {
            return null;
        }
        for (Map.Entry<Tier, List<HeroCfg>> entry : heroesByTier().entrySet()) {
            for (HeroCfg hero : entry.getValue()) {
                if (hero.id().equals(cfg.upHeroId())) {
                    return entry.getKey();
                }
            }
        }
        throw new com.ironoath.config.ConfigException("卡池 " + cfg.id() + " 的 UP 武将 "
                + cfg.upHeroId() + " 不在 hero 表里，UP 永远不会兑现");
    }

    /** 公示概率（综合概率，含保底）。面板与合规核查都用这个。 */
    public static long disclosedRate(GachaCfg pool, Tier tier) {
        return switch (tier) {
            case SSR -> pool.ssrChance();
            case SR -> pool.srChance();
            case R -> pool.rChance();
            case N -> pool.nChance();
        };
    }

    /**
     * 单个 UP 的综合公示，包含每 n 次命中该档的强保。
     * 一个 UP 周期的期望长度为 1+q+...+q^(n-1)，q=1-p，所以综合份额为 p/(1-q^n)。
     * 直接对最终档位概率取整，提前把综合份额舍入会使 7×4/7 错成 3。
     */
    public static long disclosedUpRate(GachaEngine.Pool pool, long tierRate) {
        if (pool.upTier() == null || tierRate == 0L) return 0L;
        long share = pool.upShareFixed();
        long guarantee = pool.upGuaranteeAfter();
        if (share == FixedPoint.SCALE || guarantee == 1L
                || pool.heroesOf(pool.upTier()).size() == 1) return tierRate;
        if (guarantee == 0L || guarantee >= 270_000L) {
            // q^270000 < 2^-27，综合率修正量 < 1/10000，小于基础乘积到下一整数的最小距离。
            return FixedPoint.mul(tierRate, share);
        }
        BigInteger denominator = BigInteger.valueOf(FixedPoint.SCALE);
        BigInteger numerator = BigInteger.valueOf(share);
        if (guarantee <= 13L) {
            BigInteger gcd = numerator.gcd(denominator);
            BigInteger a = numerator.divide(gcd);
            BigInteger d = denominator.divide(gcd);
            int n = (int) guarantee;
            return BigInteger.valueOf(tierRate).multiply(a).multiply(d.pow(n - 1))
                    .divide(d.pow(n).subtract(d.subtract(a).pow(n))).longValueExact();
        }
        // n>=14 时，约分后的几何和 H>=2^n-1>10000，且与 D 互素。
        // 因此 T*D^(n-1)/H 不可能恰为整数，逐步收紧有向区间必能确定向下取整结果。
        for (int precision = 40; ; precision *= 2) {
            BigInteger scale = BigInteger.TEN.pow(precision);
            BigInteger q = denominator.subtract(numerator).multiply(scale).divide(denominator);
            BigInteger[] powers = powerBounds(q, (int) guarantee, scale);
            BigInteger scaledRate = BigInteger.valueOf(tierRate).multiply(numerator).multiply(scale);
            BigInteger lower = scaledRate.divide(denominator.multiply(scale.subtract(powers[0])));
            BigInteger upper = scaledRate.divide(denominator.multiply(scale.subtract(powers[1])));
            if (lower.equals(upper)) return lower.longValueExact();
        }
    }

    /** 固定精度的二分幂上下界，每次整数乘法分别向下与向上舍入。 */
    private static BigInteger[] powerBounds(BigInteger base, int exponent, BigInteger scale) {
        BigInteger lower = scale;
        BigInteger upper = scale;
        BigInteger factorLower = base;
        BigInteger factorUpper = base;
        BigInteger roundUp = scale.subtract(BigInteger.ONE);
        while (exponent > 0) {
            if ((exponent & 1) != 0) {
                lower = lower.multiply(factorLower).divide(scale);
                upper = upper.multiply(factorUpper).add(roundUp).divide(scale);
            }
            exponent >>= 1;
            if (exponent > 0) {
                factorLower = factorLower.multiply(factorLower).divide(scale);
                factorUpper = factorUpper.multiply(factorUpper).add(roundUp).divide(scale);
            }
        }
        return new BigInteger[]{lower, upper};
    }

    /** 每抽基础概率。只有引擎用。 */
    public static long baseRate(GachaCfg pool, Tier tier) {
        return switch (tier) {
            case SSR -> pool.ssrBaseChance();
            case SR -> pool.srBaseChance();
            case R -> pool.rBaseChance();
            case N -> pool.nBaseChance();
        };
    }
}
