package com.ironoath.web.service;

import com.ironoath.common.BizException;
import com.ironoath.common.ErrorCode;
import com.ironoath.common.log.TraceContext;
import com.ironoath.common.time.TimeService;
import com.ironoath.config.ConfigRegistry;
import com.ironoath.config.cfg.ResourceCfg;
import com.ironoath.core.idempotency.IdempotencyStore;
import com.ironoath.core.player.PlayerPower;
import com.ironoath.core.player.PlayerResourceState;
import com.ironoath.core.player.PlayerRepository;
import com.ironoath.core.player.PlayerSave;
import com.ironoath.web.config.NewPlayerBoost;
import com.ironoath.web.dto.generated.PlayerInitReq;
import com.ironoath.web.dto.generated.PlayerInitResp;
import com.ironoath.web.dto.generated.ToastTuning;
import com.ironoath.web.security.AuthSessionService;
import com.ironoath.web.security.WeChatCodeExchanger;
import com.ironoath.web.security.WeChatSessionKeyStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * 职责：玩家初始化/登录的应用服务 —— B01 全链路的服务端终点。
 * 依赖：game-config（读初始数值）、game-core（领域模型与仓储端口）、game-common（时间/错误码）。
 *
 * <p>本类是<b>应用层</b>而非玩法层：它负责「取配置 → 组装领域对象 → 落库 → 转 DTO」，
 * 不含任何数值规则。真正的玩法规则（产出结算、建造门槛）在 B03/B04 落进 game-core，
 * 那里只接受已解析好的参数，不读配置 —— 这是 game-core 能脱离容器单测的前提。
 *
 * <p>幂等与并发（B01 验收 11）：
 * <ol>
 *   <li>先用 {@code requestId} 占位，拦住客户端断网重放造成的重复提交</li>
 *   <li>再按 {@code deviceId} 查存档，同设备永远返回同一份存档（重复 init 等于登录）</li>
 *   <li>新建时用存储层的唯一索引做原子插入，插入失败说明有并发请求已建号，改读现有存档</li>
 * </ol>
 * 三道防线缺一不可：只有 requestId 挡不住换 requestId 的重复建号，
 * 只有 deviceId 挡不住并发窗口内的双写。
 */
@Service
public class PlayerInitService {

    private static final Logger LOG = LoggerFactory.getLogger(PlayerInitService.class);

    private final ConfigRegistry configs;
    private final PlayerRepository players;
    private final IdempotencyStore idempotency;
    private final TimeService timeService;
    private final ResourceRateService resourceRates;
    /** 登录响应要把资源结算到当前时刻，产率与容量都取决于城建状态。 */
    private final com.ironoath.core.city.CityRepository cities;
    /** 微信登录：把 wx.login 的 code 换成 openid（B15 §三）。 */
    private final WeChatCodeExchanger weChat;
    /** session_key 只保存在服务端，给 GameItem 用户态签名使用；客户端票据不携带它。 */
    private final WeChatSessionKeyStore weChatSessionKeys;
    /** 登录成功后签发会话票据；客户端之后每个请求都要带它。 */
    private final AuthSessionService sessions;
    /** 内容安全：昵称是玩家可自由填写的内容，建档前就要送检（上线检查清单 §二 7）。 */
    private final com.ironoath.web.security.ContentSecurityGuard contentSecurity;
    /** 领域事件发布入口（B17 连续签到用 LOGIN_DAY）。名字沿用既有类 —— 它是业务侧发布领域事件的统一入口。 */
    private final com.ironoath.web.quest.QuestEvents domainEvents;
    private final com.ironoath.web.compliance.MinorPlayGate minorPlay;
    /**
     * dev profile 的新号提速档（{@code @Profile("dev")} 的实现，prod 上下文里不存在 ⇒ null）。
     *
     * <p>刻意用 {@link ObjectProvider} 而不是构造器直接依赖：那样写会让 prod 启动失败
     * （找不到 bean），而这里要的是"没有就照原样"。
     */
    private final com.ironoath.web.config.NewPlayerBoost boost;

    public PlayerInitService(ConfigRegistry configs, PlayerRepository players,
                             IdempotencyStore idempotency, TimeService timeService,
                             ResourceRateService resourceRates,
                             com.ironoath.core.city.CityRepository cities,
                             WeChatCodeExchanger weChat,
                             WeChatSessionKeyStore weChatSessionKeys,
                             AuthSessionService sessions,
                             com.ironoath.web.security.ContentSecurityGuard contentSecurity,
                             com.ironoath.web.quest.QuestEvents domainEvents,
                             com.ironoath.web.compliance.MinorPlayGate minorPlay,
                             ObjectProvider<com.ironoath.web.config.NewPlayerBoost> boost) {
        this.configs = configs;
        this.players = players;
        this.idempotency = idempotency;
        this.timeService = timeService;
        this.resourceRates = resourceRates;
        this.cities = cities;
        this.weChat = weChat;
        this.weChatSessionKeys = weChatSessionKeys;
        this.sessions = sessions;
        this.contentSecurity = contentSecurity;
        this.domainEvents = domainEvents;
        this.minorPlay = minorPlay;
        this.boost = boost.getIfAvailable(() -> com.ironoath.web.config.NewPlayerBoost.NONE);
    }

    /**
     * 初始化或登录玩家。
     *
     * @param req 请求体，字段约束见 contract/proto/player.schema.json
     * @return 完整初始存档快照
     * @throws BizException 参数非法或重复请求
     */
    public PlayerInitResp init(PlayerInitReq req) {
        InitResult result = doInit(req);
        PlayerInitResp resp = result.response();
        // 未成年时段闸（B15 §合规）：拦在"登录成功"之后 —— 新号此刻才拿到 playerId，而年龄源的键是它。
        // 放在这里而不是 doInit 之前：拦截一个还没有身份的请求，只能按设备判，而那会与"按账号判"两套口径
        minorPlay.requirePlayable(resp.playerId(), timeService.serverNow());
        // 登录事件（B17 连续签到）：这里发一次"我登录了"，"同一自然日只算一天"由活动域负责 ——
        // 幂等重投也会再发一次，而那正是那条规则要处理的形状（把它在这里判掉等于把口径搬出活动域）。
        // 建档走同一个出口（doInit 建号成功也返回），所以新号第一天就算上了。
        domainEvents.progress(resp.playerId(),
                com.ironoath.core.quest.GoalType.LOGIN_DAY, null, 1L, timeService.serverNow());
        if (result.sessionKey() != null && !result.sessionKey().isBlank()) {
            try {
                long expiresAt = Math.addExact(timeService.serverNow(), AuthSessionService.DEFAULT_TTL_MS);
                weChatSessionKeys.put(resp.playerId(), result.sessionKey(), expiresAt);
            } catch (RuntimeException e) {
                // Login and gameplay remain available if the payment-only session-key cache is down.
                // Payment signing will fail closed until the player logs in again successfully.
                LOG.warn("微信 session_key 暂存失败 playerId={} reason={}",
                        resp.playerId(), e.getClass().getSimpleName());
            }
        }
        return resp;
    }

    private record AccountIdentity(String accountKey, String sessionKey) {}
    private record InitResult(PlayerInitResp response, String sessionKey) {}

    private InitResult doInit(PlayerInitReq req) {
        validate(req);
        long now = timeService.serverNow();
        // 正式微信登录由 code2session 返回的 openid 建档；本地兑换器没有真实身份，
        // 使用持久设备号维持同机存档，不能把每次变化的临时 code 当账号键。
        AccountIdentity identity = weChatIdentity(req);
        String accountKey = identity.accountKey();
        // 昵称在建档之前送检：那一刻存档还不存在，账号键是唯一带着 openid 的东西。
        // 走非微信账号（本地设备号）时没有 openid，进不了送检 —— 由守卫按既定取舍处理。
        contentSecurity.requireCleanForAccount(accountKey,
                com.ironoath.web.security.ContentSecurityClient.Scene.PROFILE,
                req.nickName(), ErrorCode.PLAYER_NICKNAME_INVALID, "昵称");
        long ttlMs = configs.longParam("REQUEST_ID_TTL_SECONDS") * 1000L;

        var claim = idempotency.tryClaim(req.requestId(), now, ttlMs);
        // 已有存档的重复 init 仍是登录。无档且未占到号时，其他调用可能正在建号或写入别的业务。
        Optional<PlayerSave> existing;
        try {
            existing = players.findAndTouchLoginByDeviceId(accountKey, now);
        } catch (RuntimeException failure) {
            claim.ifPresent(owned -> releaseIfNoPlayer(accountKey, owned, failure));
            throw failure;
        }
        if (existing.isPresent()) {
            PlayerSave save = existing.get();
            LOG.info("玩家登录成功 playerId={} cityLevel={} 重复requestId={}",
                    save.playerId(), save.cityLevel(), claim.isEmpty());
            return new InitResult(existingLogin(save, now), identity.sessionKey());
        }

        var reservation = claim.orElseThrow(() -> new BizException(ErrorCode.REQUEST_DUPLICATED,
                "requestId=" + req.requestId() + " 已占用且无对应存档"));
        PlayerSave save;
        boolean inserted;
        try {
            save = createNewPlayer(req, accountKey, now);
            inserted = players.insertIfAbsent(save);
        } catch (RuntimeException failure) {
            releaseIfNoPlayer(accountKey, reservation, failure);
            throw failure;
        }
        // 第三道防线：原子插入。返回 false 说明并发请求已用同一 deviceId 建号
        if (!inserted) {
            PlayerSave winner = players.findAndTouchLoginByDeviceId(accountKey, now)
                    .orElseThrow(() -> new BizException(ErrorCode.SYSTEM_ERROR,
                            "deviceId 唯一索引冲突但读不到存档，deviceId=" + accountKey));
            LOG.info("并发建号竞态，改用已存在的存档 playerId={} deviceId={}",
                    winner.playerId(), accountKey);
            return new InitResult(existingLogin(winner, now), identity.sessionKey());
        }
        TraceContext.bindPlayer(save.playerId());
        LOG.info("新玩家创建成功 playerId={} nickName={} 资源种类={} 保护到期={}",
                save.playerId(), save.nickName(), save.resources().size(), save.protectUntil());
        // 新号没有「上一次登录」可言：previousLoginAt 传 null，客户端据此不弹汇总。
        // 资源用存档里那一份（刚建档算出来的，与 now 同源），不走结算
        return new InitResult(PlayerDtoMapper.toInitResp(save, now, null, save.resources(),
                sessions.issue(save.playerId(), now), offlineMinIdleMinutes(),
                configs.longParam("OFFLINE_REPORT_MIN_ITEMS"), toastTuning(), resourceNames(),
                        autoTrainDefaultBatches()), identity.sessionKey());
    }

    // 登录时间或新档可能已经写入，只是回执丢失。查回失败也保留占用，并向上抛出最初的异常。
    private void releaseIfNoPlayer(String accountKey, IdempotencyStore.Claim claim, RuntimeException failure) {
        try {
            if (players.findByDeviceId(accountKey).isEmpty()) {
                idempotency.releaseClaim(claim);
            }
        } catch (RuntimeException cleanupFailure) {
            if (cleanupFailure != failure) {
                failure.addSuppressed(cleanupFailure);
            }
        }
    }

    private PlayerInitResp existingLogin(PlayerSave save, long now) {
        // 仓储已原子推进。汇总用推进前的时间，响应里的个人档案用推进后的时间。
        long previousLoginAt = save.lastLoginAt();
        if (now < previousLoginAt) {
            LOG.warn("登录时间戳回退 playerId={} now={} 存档中={}", save.playerId(), now, previousLoginAt);
        }
        save.touchLogin(now);
        return initResp(save, now, previousLoginAt);
    }

    /**
     * 组装登录 / 兜底响应：资源必须结算到本次响应的 {@code now}。
     *
     * <p><b>为什么必须结算</b>：{@code serverNow} 每次都是新的，而存档里的存量停在上次结算的
     * 时刻。客户端按 B00 铁律从不自己结算，所以它拿到「旧存量 + 新时刻」就只能显示旧值，
     * 症状是「重登一次，资源数字倒退回去」。新号建档那条分支不需要走这里：
     * 存档里的值就是同一时刻刚算出来的。
     *
     * <p><b>读路径不写存档</b>（理由见 {@code ResourceRateService.settledView}：结算是纯函数，
     * 而登录做读-改-写会让并发重登互撞乐观锁）。城还没建起来的玩家同样结算 ——
     * 沿用存档里的产率与容量，只推进时间轴。
     */
    private PlayerInitResp initResp(PlayerSave save, long now, Long previousLoginAt) {
        // 读不到城时传 null：settledView 会沿用存档里的产率与容量、只结算时间轴，
        // 而不是干脆不结算（那等于让新号登录返回一份停在建档时刻的存量）
        return PlayerDtoMapper.toInitResp(save, now, previousLoginAt, resourceRates.settledView(
                save, cities.findByPlayerId(save.playerId()).orElse(null), now),
                sessions.issue(save.playerId(), now), offlineMinIdleMinutes(),
                configs.longParam("OFFLINE_REPORT_MIN_ITEMS"), toastTuning(), resourceNames(),
                        autoTrainDefaultBatches());
    }

    /**
     * 距上次登录不足这么多分钟就不弹汇总。**值来自表**（裁决：服务端下发阈值、客户端判定）——
     * 客户端读不到 global 表，所以这两个数只能由这里下发，别处不得写死。
     */
    private long offlineMinIdleMinutes() {
        return configs.longParam("OFFLINE_REPORT_MIN_IDLE_MINUTES");
    }

    /**
     * 客户端「自动续训」默认填几批（global 表的 AUTO_TRAIN_DEFAULT_BATCHES）。
     *
     * <p><b>与服务端上限 AUTO_TRAIN_MAX_BATCHES 是两个数</b>：上限是「最多允许几批」，
     * 默认是「替他填几批」—— 取小是有意的（一次自动开 3 批 ≈ 睡一觉回来还有一批在训，
     * 而花掉的是他自己看得到的资源）。
     *
     * <p><b>为什么必须下发</b>：客户端没有配置表加载器 ⇒ 自己写一份就是第二个真相。
     */
    private Integer autoTrainDefaultBatches() {
        return (int) configs.longParam("AUTO_TRAIN_DEFAULT_BATCHES");
    }

    /**
     * 飘字队列的三个参数。**值来自表**（与上面那两个阈值同一条纪律）：客户端读不到 global 表，
     * 所以队列的间隔 / 上限 / 卡住超时只能由这里下发 —— 客户端写死一份就是第二个真相
     * （B04 验收 8 那条「多个奖励按序播放、不堆叠遮挡」此前收不了，正是因为队列有了、参数没人递）。
     */
    /**
     * 全部资源的中文名（resource 表的 name 列）。
     *
     * <p><b>为什么必须下发</b>：客户端没有配置表加载器（resource 表不进包）⇒ 拿不到表。
     * 抄一份的后果是**改表只改一半**（服务端认了新名，客户端还显示旧名），
     * 而两边各自自洽 ⇒ 单测 / 类型检查 / 构建全绿，没有一条断言会红。
     *
     * <p><b>为什么一次给全部</b>：面板上显示资源名的地方有十几处，其中好几处手里
     * <b>只有类型没有金额对象</b>（抽卡消耗、社交政策消耗、地图实体、战报指标）——
     * 逐个对象带 name 就要改五份契约；一次下发则让客户端自己建映射，十八处调用点一行不用改。
     */
    private List<com.ironoath.web.dto.generated.ResourceNameView> resourceNames() {
        List<com.ironoath.web.dto.generated.ResourceNameView> out = new ArrayList<>();
        for (var row : configs.all(com.ironoath.config.cfg.ResourceCfg.class)) {
            out.add(new com.ironoath.web.dto.generated.ResourceNameView(
                    com.ironoath.web.dto.generated.ResourceType.valueOf(row.id()), row.name()));
        }
        // 按资源类型排序：表里的行序是配置作者的顺序，而客户端的映射与面板的行序无关 ——
        // 但下发的顺序会影响「第一次收到的名字」在日志里的样子，稳定的顺序便于对照。
        out.sort(java.util.Comparator.comparing(v -> v.type().name()));
        return out;
    }

    private ToastTuning toastTuning() {
        // 契约里这三列是 integer ⇒ 生成物取 int，而表读出来是 long：显式窄化而不是悄悄丢精度。
        // 这三个数的量级（毫秒与队列条数）远小于 int 上限，窄化在此处是有意的、不是遗漏。
        return new ToastTuning(
                (int) configs.longParam("TOAST_GAP_MS"),
                (int) configs.longParam("TOAST_MAX_QUEUE"),
                (int) configs.longParam("TOAST_STUCK_TIMEOUT_MS"));
    }

    /**
     * 计算账号键：有微信 code 用 openid，没有就用 deviceId。
     *
     * <p><b>为什么不做成"有 code 就覆盖 deviceId"的第二种存储</b>：账号键本来就是
     * {@code PlayerSave.deviceId} 这一列（唯一索引也在它上面）。把微信登录映射进同一列，
     * "同一微信 = 同一存档"这条与"同设备 = 同一存档"就自动共用同一套幂等与并发保护，
     * 不需要第二张账号表，也不会出现"两套键指向同一个玩家"的裂脑状态。
     */
    private AccountIdentity weChatIdentity(PlayerInitReq req) {
        String code = req.wxCode();
        if (code == null || code.isBlank()) {
            return new AccountIdentity(req.deviceId(), null);
        }
        var identity = weChat.exchange(code, req.deviceId());
        return new AccountIdentity(WeChatCodeExchanger.WECHAT_ACCOUNT_PREFIX + identity.openId(),
                identity.sessionKey());
    }

    /**
     * 从配置表组装新号存档。所有初始数值都来自配置，本方法内没有任何字面量数字（铁律 1）。
     *
     * <p>容量、产率、保护额度一律走 {@link ResourceRateService}，不直接读 resource 表：
     * 这三个值的唯一计算入口必须只有一个，否则新号建档时算一套、第一次打开城内界面又算一套，
     * 玩家会看到资源条数字凭空跳变（例如保护量从 0 跳到 4000）。
     * 传入空城建状态是准确的 —— 新号还没有任何产出建筑，算出来就是配置表的初始值。
     */
    private PlayerSave createNewPlayer(PlayerInitReq req, String accountKey, long now) {
        // playerId 传 null 是准确的：这一刻存档还没有 id，而新号必然没有联盟、没有国家，
        // 国家科技那一份就是 0。塞一个占位 id 反而会让"读不到国家"与"没有国家"两种情况混成一谈
        ResourceRateService.Rates rates = resourceRates.compute(new com.ironoath.core.city.CityState(),
                com.ironoath.core.player.PlayerTech.empty(), null);
        Map<String, PlayerResourceState> resources = new LinkedHashMap<>();
        for (ResourceCfg cfg : configs.allResources()) {
            long cap = rates.cap(cfg.id());
            // dev 提速档：初始数量整体抬到同一档。**不是只抬某一种** ——
            // 只抬金币的话会出现"钱够建盟但建不起任何建筑"的提速档，那比不快更误导
            long amount = NewPlayerBoost.startAmount(cfg.initAmount(), boost.startAmount());
            amount = Math.min(amount, cap);
            resources.put(cfg.id(), new PlayerResourceState(
                    amount, cap, resourceRates.protectedAmountOf(cfg.id(), rates),
                    rates.perHour(cfg.id()), now));
        }

        long initMatchPower = configs.longParam("INIT_MATCH_POWER");
        PlayerPower power = new PlayerPower(initMatchPower, initMatchPower, initMatchPower);

        long protectSeconds = configs.longParam("NEWCOMER_PROTECT_SECONDS");
        Long protectUntil = protectSeconds > 0L ? now + protectSeconds * 1000L : null;

        return PlayerSave.createNew(
                newPlayerId(),
                // 账号键而不是原始 deviceId：走微信登录时唯一索引列必须存 openid 派生的键，
                // 否则同一个微信第二次登录会在库里找不到自己刚才建的那份存档（每次都是新号）
                accountKey,
                req.nickName(),
                (int) configs.longParam("INIT_AVATAR_ID"),
                now,
                NewPlayerBoost.cityLevel(configs.longParam("INIT_CITY_LEVEL"), boost.cityLevel()),
                resources,
                power,
                protectUntil);
    }

    /**
     * 服务端独立校验（铁律 2：客户端校验只是提示，删掉客户端校验后服务端行为不变）。
     *
     * <p>长度上下界全部来自 contract/config/global.json，与 Schema 的 minLength/maxLength 保持一致。
     */
    private void validate(PlayerInitReq req) {
        if (req == null) {
            throw new BizException(ErrorCode.PARAM_INVALID, "请求体不得为空");
        }
        checkLength(req.requestId(), "requestId",
                configs.longParam("REQUEST_ID_MIN_LENGTH"),
                configs.longParam("REQUEST_ID_MAX_LENGTH"),
                ErrorCode.REQUEST_ID_MISSING);
        checkLength(req.deviceId(), "deviceId",
                configs.longParam("DEVICE_ID_MIN_LENGTH"),
                configs.longParam("DEVICE_ID_MAX_LENGTH"),
                ErrorCode.PLAYER_DEVICE_INVALID);
        checkLength(req.nickName(), "nickName",
                1L, configs.longParam("NICKNAME_MAX_LENGTH"),
                ErrorCode.PLAYER_NICKNAME_INVALID);

        if (req.clientTime() <= 0L) {
            throw new BizException(ErrorCode.PARAM_INVALID,
                    "clientTime 必须为正的服务端时间戳基准，实际=" + req.clientTime());
        }
    }

    private static void checkLength(String value, String field, long min, long max, ErrorCode errorCode) {
        if (value == null || value.isBlank()) {
            throw new BizException(errorCode, field + " 不得为空");
        }
        if (containsControlChar(value)) {
            // 控制字符会破坏日志行结构（换行可伪造日志），必须拒绝而不是转义后放行
            throw new BizException(errorCode, field + " 含非法控制字符");
        }
        if (value.length() < min || value.length() > max) {
            throw new BizException(errorCode,
                    field + " 长度必须在 [" + min + ", " + max + "] 之间，实际=" + value.length());
        }
    }

    private static boolean containsControlChar(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7F) {
                return true;
            }
        }
        return false;
    }

    /** 玩家 id：UUID 去掉连字符后加前缀，便于日志里一眼区分玩家 id 与其他 id。 */
    private static String newPlayerId() {
        return "P" + UUID.randomUUID().toString().replace("-", "");
    }
}
