package com.ironoath.web.service;

import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.time.DayKey;

import java.util.Locale;

/** 限额提示会进入公开 msg，只接受固定用途、次数与服务端时间，不接收诊断字符串。 */
public final class DailyLimitReachedException extends BizException {
    private static final long serialVersionUID = 1L;

    public enum Action {
        MONSTER_HUNT, STAMINA_BUY, CITY_AD_SPEEDUP
    }

    public DailyLimitReachedException(Action action, long limit, long now) {
        super(ErrorCode.RATE_LIMITED, message(action, limit, now));
    }

    private static String message(Action action, long limit, long now) {
        String used = switch (action) {
            case MONSTER_HUNT -> "今日讨伐次数已用完（" + limit + " 次）";
            case STAMINA_BUY -> "今日体力购买次数已用完（" + limit + " 次）";
            case CITY_AD_SPEEDUP -> "广告加速今日已达上限 " + limit + " 次";
        };
        // 凌晨四点前仍在昨天的业务日内，下一次重置就在今天。
        long nextReset = DayKey.startOfBusinessDayPlusDays(now, 1);
        String day = DayKey.daysBetween(now, nextReset) == 0 ? "今日" : "明日";
        return String.format(Locale.ROOT, "%s，%s北京时间 %02d:00 重置", used, day, DayKey.RESET_HOUR);
    }
}
