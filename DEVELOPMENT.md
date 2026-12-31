# 开发指南 · PROJECT_IRON_OATH

> 本文档回答一个问题：**拿到这个仓库，怎么把它跑起来、怎么验证它是对的。**
> 设计原则见 `B00_共享上下文.md` 与 `C00_核心设计原则总纲.md`，本文件只讲操作。

---

## 一、环境要求

| 组件 | 版本 | 必需性 |
|---|---|---|
| JDK | **17**（不是 8，不是 21） | 必需 |
| Maven | 3.8+ | 必需 |
| Node.js | 20+ | 必需（客户端类型检查与逻辑单测） |
| MongoDB | 4.2+ | 仅 `storage=mongo` 时需要；默认 `memory` 不需要 |
| Redis | 6+ | B07 起需要（行军延迟队列）；B01~B06 不需要 |
| Cocos Creator | **3.8.7**，装在 `D:/Cocos/Creator/3.8.7/CocosCreator.exe` | 要跑 `build-webmobile.sh`／真机探针时需要；逻辑层单测不需要 |
| Playwright（模块 + Chromium） | 任意近期版本 | 要跑 `tools/verify-*.mjs` 里的浏览器类探针时需要 |
| Python + Pillow | Python 3.x | 必需（`scripts/check-icon-legibility.sh` 读图要 `PIL`；缺它 `check.sh` 会红在 `[legibility][FAIL-前置] 缺 Pillow`） |
| make | 任意 | 可选。Windows 上通常没有，改用 `npm run <target>` |

**Windows 注意**：仓库脚本假设 Git Bash。若 `JAVA_HOME` 指向 JDK 8，
`scripts/env.sh` 会自动在常见安装路径里找 JDK 17 并覆盖它，无需手工切换。

**新机器上第一次跑探针，容易漏的三样**（2026-10-04 在一台全新机器上实测逐层踩到）：

1. **Playwright 是仓库根的 devDependency，根目录 `npm install` 会带上它。**
   `tools/verify-*.mjs` 里的 import 是裸 `from 'playwright'`，由 node 的常规解析找到它。
   ⚠️ **历史坑（2026-10-04 修掉）**：此前 59 份探针把 import 写成了绝对 `file://` 路径，指向一个 npx 缓存目录
   （形如 `file:///D:/Java/nodejs/node_cache/_npx/<hash>/node_modules/playwright/index.mjs`）。
   那条缓存一没（新机器 / 清缓存 / 换用户），**整批浏览器类探针同时失效**；
   更糟的是当时 `run-runtime-probes.sh` 的旧判据会把"模块找不到"记成**一次普通的红**、冒充产品缺陷。
   现在两处都已修：import 改回裸 specifier + 依赖声明进 `package.json`；批跑对"模块找不到 / 产物缺失"一律记 `NO-RUN`。
2. **`client/build/web-mobile` 是构建产物，探针直接读它。** 没构建过就会以
   `ENOENT ... client/build/web-mobile/index.html` 失败 —— 那不是产品缺陷，是产物没建。
   构建：`env -u ELECTRON_RUN_AS_NODE bash scripts/build-webmobile.sh`
   （**必须先 unset `ELECTRON_RUN_AS_NODE`**，否则 CocosCreator 会以 node 模式启动并报 `bad option: --project`）。
3. **`/d/tmp` 是批跑账本与日志的默认目录**（`RUNTIME_PROBES_OUT` / `RUNTIME_PROBES_LOGDIR` 的默认值都在它下面）。
   新机器上它不存在时，账本写不下去。

---

## 二、四条命令

```bash
npm install                 # 首次：安装客户端 typescript 与 @types/node
cd client && npm install    # 客户端依赖（与根目录分开）

npm run gen      # 契约/配置表代码生成（改完 contract/ 后必须跑）
npm run check    # 分层纯净性 + 双端契约一致性（CI 门禁）
npm test         # 服务端 JUnit + 客户端 node:test
npm run build    # 上面三条 + 编译打包 + 客户端 strict 类型检查
npm run dev      # 启动服务端（dev profile，内存存储，零外部依赖）
```

等价的 `make dev / build / test / check / gen` 也提供了，二者都委托 `scripts/*.sh`。

---

### 运行批次退出码（#2367，2026-10-23）

`run-runtime-probes.sh` 只在账中每份探针退出0时返回0；断言或执行失败返回1；TIMEOUT、PREREQ、NO-RUN、SKIP、无效状态或空批返回2。失败与未验证同时存在时返回1，完整退出码账仍逐项保留。首跑与复跑使用相同归类；清单最后一行即使没有换行也必须执行。各量具内部范围仍按其结构化证据审查，退出0不能推成全项目验收。

已有账本可只读重算，无需再发业务请求：`bash scripts/run-runtime-probes.sh --summarize-status <退出码账路径>`。双后端包装器保存子退出码并在清理后传回；清理未确认则返回1。其真实模式的旧“按端口杀进程”策略尚未收紧，本格只验证无后端/无端口动作的收尾自检；并行会话仍使用已核验自有PID/库/端口的隔离启动与清理。

真实国战量具只有读到SIEGE或非作废SETTLED才验证围城结算/季榜；PREPARATION不能用宣战时刻起等90分钟。未验证项保留NO-RUN并返回2。疲劳相复用已确认活跃战事，仅明确SETTLED才创建第三国；读取失败/缺失/未知状态停止该相的新业务写入。

## 三、验收项怎么跑

| 命令 | 覆盖的验收项 |
|---|---|
| `npm test` | PRNG 可复现性、fork 隔离、定点数精度、时间校准、配置校验、`/player/init` 全链路 |
| `npm run check` | 分层纯净性（core 层无框架依赖）、双端契约一致性 |
| `bash scripts/verify-b01.sh` | 对**已启动**的服务端跑 HTTP 层验收（需先 `npm run dev`） |

`scripts/verify-b01.sh` 的注意点在脚本头部：Windows Git Bash 会把命令行内联的中文按 GBK
发出去，所以请求体一律走 UTF-8 临时文件。直接 `-d '{"nickName":"中文"}'` 会收到
`Invalid UTF-8 middle byte` —— 那是终端编码问题，不是服务端 bug。

---

## 四、存储实现切换

```bash
# 内存存储（默认）：零外部依赖，重启丢档，用于开发与单测
npm run dev

# 真实 MongoDB（全部 18 个存储端口已有 Mongo 实现，2026-09-12 起可直接启动）
# 启动日志里会有一条「mongo 存储自检通过：18 个存储端口全部是 MongoDB 实现」——
# 那是 MongoStorageGuard 在逐端口核对实现类：任何一类退回内存实现都会拒绝启动并点名。
# 两步是必须的：命令行调用 spring-boot:run 会在 reactor 的每个模块上各执行一次，
# 父聚合工程没有主类 ⇒ 直接 "Unable to find a suitable main class"；而只给 -pl game-web
# 又会用本地仓库里的旧上游 jar，所以先 install。
mvn -f server/pom.xml -pl game-web -am -DskipTests install
mvn -f server/pom.xml -pl game-web spring-boot:run \
  -Dspring-boot.run.profiles=dev,mongo
```

`ironoath.storage` 只有 `memory` 与 `mongo` 两个值。两套实现被刻意做成**语义等价**：
读写都返回副本、`insertIfAbsent` 靠唯一约束保证原子性、`save` 做乐观锁版本比对。
否则单测在内存实现上过了、上线在 Mongo 上炸，而这种 bug 只在并发时出现。

启动时会自动确保全部索引存在并打日志（`MongoIndexes.ensure`，契约测试跑的是同一份定义）：

- `player.deviceId` 唯一索引 —— 这是「同设备只建一个号」的**唯一**保证。
  索引缺失时 `insertIfAbsent` 会静默退化成「永远插入成功」，等于给刷资源开了门。
- `request_id.expireAt` TTL 索引 —— 回收幂等键，否则该集合无限膨胀。
- `social_squad.name`、`social_alliance.name` / `.tag` 唯一索引 —— 组织名与标签的全局唯一
  在并发下只能靠索引成立（内存版靠一把粗锁）。`members.playerId` 服务「我在哪个组织」。
- `march_due.dueAt` —— 行军到期扫描走它；队列进 Mongo 是 B07 验收 1（重启后队伍按真实剩余时间继续）
  的前提，内存队列一旦随进程消失，在途队伍会停在半路。

---

## 四之二、dev 提速档（跑真机探针 / 截图前必读）

B13 的国策一轮要 **48 小时**（24h 投票窗 + 24h 生效段），赛季与周税同理。
不提速就只能靠拨钟的单元测试 —— 而「文本断言全绿而画面是坏的」在本仓已发生过不止一次。
三个环境变量把 48 小时压成几分钟，**没有后门端点、没有第二个时间源**（`DevClockSpeed` 是
`ClockSource` 的实现，结算/开窗/到期全走同一套代码）。

| 环境变量 | 作用 | 不设的后果 |
|---|---|---|
| `IRONOATH_DEV_CITY_LEVEL` | 新号主城等级（探针要 16，建盟门槛是 10） | 建盟报 `10013 联盟尚未解锁：需要主城 10 级，当前 1 级` |
| `IRONOATH_DEV_START_AMOUNT` | 每种资源初始量（建盟还要金币 500，新号只有 200） | 建盟报 `10014 金币不足` |
| `IRONOATH_DEV_TIME_SPEED` | 时间倍速（上限 100000；投票段要 48 小时真实流逝） | 探针打印「跳过投票段…这一段是未验」，**但仍然退 0** |

**两条必须知道的坑**：

1. **必须用 `--spring-boot.run.profiles=dev`。** `DevNewPlayerBoost` 与 `DevClockSpeed` 都是
   `@Profile("dev")` —— **起 `local` profile 时这两个 bean 整个不存在**，城市档与时间档**静默失效**
   （只有 `DevNewPlayerBoost` 开档时会打一行 INFO，日志里能看出来；`DevClockSpeed` 同理）。
2. **`IRONOATH_DEV_TIME_SPEED` 要给「后端」和「探针进程」两边都设。** 探针
   `tools/verify-nation-policy-ui.mjs:393`（行号 2026-10-07 现跑）读的是**自己进程的环境变量**，不是后端的 ——
   只给后端设会被判成「未设」并跳过投票段。

一次跑通（B13 国策收官，2026-10-01 实测 41 通过 / 0 失败）：

```bash
# 1) 后端（三个档 + dev profile）
source scripts/env.sh
IRONOATH_DEV_CITY_LEVEL=16 IRONOATH_DEV_START_AMOUNT=100000 IRONOATH_DEV_TIME_SPEED=3600 \
  mvn -f server/pom.xml -pl game-web spring-boot:run -Dspring-boot.run.profiles=dev

# 2) 产物（先构建再量测，两者不能并行）
env -u ELECTRON_RUN_AS_NODE bash scripts/build-webmobile.sh

# 3) 探针（后端与探针两边都要有 TIME_SPEED）
export BACKEND_ORIGIN=http://localhost:8080 IRONOATH_DEV_TIME_SPEED=3600
node tools/verify-nation-policy-ui.mjs
```

**验收纪律**：**探针退 0 不等于全部验过。** 凡「条件不满足就跳过」的分支，必须核那段到底跑没跑
（看输出里有没有「跳过」二字）。截图另存到 `tmp/` 下，**要打开看一眼** ——
自动断言只读 DOM，读不出「画出来是黑的」。


## 五、改配置表的正确流程

```
1. 改 contract/config/*.json（或 B02 之后的 xlsx 源表）
2. npm run gen            # 重新生成双端类型；顺带跑一次全量校验
3. npm run check          # 确认生成物已同步入库
4. npm test               # 确认没有把数值改崩
5. 提交（生成物必须一起提交，CI 靠 diff 校验同步性）
```

配置表的三条硬规则：

1. **小数一律写成十进制字符串**（`"1.18"`，不是 `1.18`）。JSON number 是 double，
   写 `1.18` 实际存的是 `1.1799999999999999378…`，直接违反「禁止 float/double 参与结算」。
   校验器会拒绝小数字段写成 number。
2. **每个数值都要有 `why`**，说明为什么是这个数。没有出处的数字不许进表。
3. **没定稿的加 `todo`**，启动时会一次性打 WARN 列出来，不会静默混进生产。

改坏配置的后果是**服务端拒绝启动**，并一次性列出全部错误字段：

```
配置表校验失败，服务端拒绝启动。请一次性修正下列全部问题后重启（共 8 处错误）
  1) [resource#WOOD.initAmount] 必须是整数（JSON number），实际="很多"
  2) [resource#STONE.initCap] 缺失：该字段为必填（规则 LONG_NONNEG）
  ...
```

这是刻意的：带着错误配置启动，比启动失败危险得多。

---

## 六、改协议的正确流程

```
1. 改 contract/proto/*.schema.json
2. npm run gen      # 同时产出 Java record 与 TS interface
3. npm run check    # diff 校验双端同步
```

**禁止手改生成物**：

- `server/game-web/src/main/java/com/ironoath/web/dto/generated/`
- `client/assets/scripts/net/generated/`

`scripts/check-contract-sync.sh` 会重新生成一遍并与仓库内副本逐字节 diff，
不一致即构建失败。生成物里不含时间戳，所以 diff 是稳定的。

枚举可以声明 `x-enum-source`，生成器会强制它的取值与某张配置表的 id 集合完全一致。
例如 `ResourceType` 绑定 `resource` 表：配置表加了新资源但忘了改协议，构建直接失败，
而不是等到线上抛 `IllegalArgumentException`。

---

## 七、分层规则（CI 强制）

```
game-web    → 可依赖所有层
game-config → 只能依赖 game-common
game-core   → 只能依赖 game-common    ★ 零框架依赖
game-battle → 只能依赖 game-common    ★ 零框架依赖
game-common → 不依赖任何本项目模块
```

`scripts/check-layering.sh` 检查四件事，任何一件失败即构建失败：

1. `game-common` / `game-core` / `game-battle` 源码中无框架 import
   （Spring、jakarta、mongodb、redisson）
2. 这三个模块的 pom 中无框架依赖
3. 这三个模块不依赖 `game-common` 之外的本项目模块
4. 不使用 `Math.random()` / `new Random()` / `ThreadLocalRandom` / `System.currentTimeMillis()`

第 4 条是为了守住两条铁律：随机必须可复现（走 `Rng`），时间必须由调用方传入
（走注入的 `TimeService`）。否则核心逻辑就无法脱离容器批量跑单测，
而**平衡调不动，数值就永远调不好**。

### game-core 怎么读配置而不依赖 game-config

用依赖倒置，端口定义在 `game-common`：

```
game-common  定义 CurveSource / GlobalParamSource（抽象）
game-config  ConfigRegistry 实现它们（读 contract/config/*.json）
game-core    Formula 只依赖抽象
```

于是 game-core 既拿到了配置驱动能力，又没有依赖 game-config；
单测时直接传一个内存实现，不加载任何配置文件。

**另一条约定**：game-core 的服务方法接受「已从配置解析好的参数」，不在内部查配置。
例如曲线求值接收 `baseFixed`，而不是自己去读建筑表。这样 game-core 永远是纯函数集合。

---

## 八、客户端目录与验证边界

```
client/assets/scripts/
  core/      引擎无关：EventBus、Prng、FixedPoint、TimeSync
  net/       NetModule、传输适配、generated/Protocol.ts（生成物）
  game/      store（单一 Store）、session（登录编排）
  scene/     表现层，唯一允许 import 'cc' 的地方
tests/      逻辑单测（node:test；在 assets 外，Cocos 不会编译它）
```

**能被验证的**：`core` / `net` / `game` / `test` —— `tsc` strict 类型检查 + `node --test`，
在 CI 里真实执行。

**不能被验证的**：`scene/`。它依赖真实 Cocos 运行时，本仓库只提供
`client/types/cc.d.ts` 这个 headless 类型桩让 `tsc` 能过。桩与真实 API 若有偏差，
`tsc` 会通过但编辑器会报错 —— **场景层改动必须在 Cocos Creator 里过一遍**。

---

## 九、双端一致性的可执行保证

不靠自觉，靠三样东西：

1. **契约同源**：Java DTO 与 TS interface 由同一份 JSON Schema 经同一次解析生成
   （`ProtoSchema` 先解析成中立模型，再分语言输出），CI diff 校验同步性。
2. **PRNG 黄金样本**：服务端 `RngTest` 与客户端 `Prng.test.ts` 共享同一组常量
   （`seed=12345` 的前 5 个 uint32 输出）。任何一端改了算法，两边测试同时红。
3. **数值语义对齐**：定点数 `SCALE=10000`、HALF_UP 舍入、时间偏移的
   `rtt/2 补偿 + 加权移动平均 + 抖动剔除`，两端各有单测锁定同一组断言。

注意客户端定点数的能力边界：JS 没有 64 位整数，所以客户端 `range` 只支持 32 位区间，
`geometric` 是逐步舍入的近似值（服务端用 BigDecimal 一次舍入）。
这是可接受的，因为**客户端从不结算** —— 需要与服务端逐位一致的数值必须由服务端算好下发。


## 十、活动持久发奖计划的升级与回退边界

新增pendingClaims、free_item和pointClaims之后，必须先停止连接目标数据库的旧写入者，再备份数据库及当前完整JAR/配置，最后启动已经验证的新版本。不得让旧版与新版混写同库：9dabc7e5及之前的材料codec拒读free_item，旧活动文档整份保存会删除其不认识的pendingClaims。代码可读旧数据的回归不能作为旧程序可读新数据的证据。

出现新格式后，程序回退应使用理解并保留新字段及来源的兼容修复版本。直接回到旧JAR、删除新收据、清除待发计划都不是安全回退。若只能整体恢复备份，应停写并恢复应用、配置和数据库的一致切点，事先明确如何恢复升级后的玩家进度；不能声称没有数据影响。新版仍需完成待发活动与原季积分/档位邮件恢复，不能因计划数暂时为零就断言旧codec可以读新背包回执。

本轮仅本地实现及随机Mongo验收，不执行上述生产切换，也不更新原9490/验收账号/微信IDE。

### Bot画像与延迟动作的存储选择

生产配置使用`ironoath.storage=mongo`、`ironoath.lock=redisson`与`ironoath.bot.task-queue=redis`，Redis地址由`IRONOATH_REDIS_ADDRESS`提供（例如`redis://127.0.0.1:6379`），Mongo连接仍由`IRONOATH_MONGO_URI`提供。dev/test缺省保留内存队列；显式要求Redis而依赖或连接缺失时应启动失败，不降级。此处是源码配置与使用说明，本任务不部署或更新原9490实例。

Bot完整画像存于`bot_profiles`，身份查询直接读同一存储。Redis队列以实际Mongo库名的SHA256作为hash tag，ZSET和载荷HASH同槽；每Bot一游标，包含原pendingDecision和最早到期，首次登记只补不存在的游标。到期项先校验，再按原载荷原子领取；多个客户端不会领取同一项。没有Bot消费轮询或常驻定时器，逾期动作仍由请求/ops tick惰性推进。拉取后进程崩溃不保证该动作重放，不能将这项实现称为全业务状态恢复。

活进程内的存储异常恢复按执行阶段保全：未执行时保原动作和最早到期，已选拟人延迟不重新随机，动作已尝试后只接下一次决策。恢复仓跨规则热更共享，以独立Entry原子领取防并发旧快照重新入队；落队失败仅在没有新游标时归还，重试计入原整轮预算。该恢复仓不持久，进程硬崩溃边界不变。自动测试须有真实Mongo27017及Redis6379，托管CI配置两项健康服务；本地Python无PyYAML时可用现有JAR的SnakeYAML核验工作流，不为此新增依赖。

`bot_behavior`保存回应水位、已问候联盟与申请节流，按字段原子更新；回应水位只前进，同一受击只有一个领取者。`bot_attack_budget`以受害者单文档CAS原子分配待确定战斗占位与确认事实，`bot_attack_ledger`仅保存稳定来源的受害者归属/最近使用元数据；当前版本未部署，不将上一轮未部署中间结构当历史数据迁移。出征只预检，攻城和采集拦截实际开战前取得占位，只有战斗服务明确NotStarted阶段拒绝才释放；攻城及拦截在任何身份下都先以行军CAS保存既有FIGHTING，advance和recall均版本先读再重读快照防旧对象配新版本，召回CAS冲突拒绝；并发扫描不撤FIGHTING事件。战损之后的业务/系统异常保不确定占位并持久隔离行军，退出自动扫描、禁止玩家召回，须核对原结算，不据BizException类型猜未开战；真实战斗后记账故障保占位并在活进程tick惰性补账，真实剩余兵力仍保存返程。占位计入可用额度，但不计已发生攻击事实。规则热更不清事实，窗口严格大于24h起点；已确认过期事实由tick懒清理，不确定占位不自动过期。明确战前异常按当前行军CAS归属安全返程；reserve/释放回执故障只释放本来源pending且惰性补释放，已确认事实不删。拦截守方同样CAS持久FIGHTING，核心输入使用归属前采集快照；明确未开战按已持有版本恢复GATHERING，partial仍持久隔离。已知完整返程、无损返程及采集恢复快照都在第一次保存/改期IO前登记，完整战斗守方附属IO失败不再阻断攻方状态；全灭清理用deleteIfVersion保当前归属，故障惰补清理。已知状态快照保存失败保活进程快照和归属版本，下次请求CAS补写；不同归属/版本不覆写。初次FIGHTING CAS归属未确认时不能猜释放或复原。进程硬崩溃可能丢失补账/补释放/已知返程内存指针，须按稳定来源核对战报/行军后人工确认或释放，禁止猜测重打；不承诺整场战斗跨崩溃恰好一次。来源元数据更新时间也使用传入服务器业务时刻，不混用墙钟；旧来源在已确认事实过期且无不确定占位后可懒清理，去重不承诺永久。Bot动作全局请求号使用UUID，不依赖新实例归零的进程序号。三参数/直接记账仅诊断和测试，生产两结算均走begin/finish。联盟问候发送成功即如实计数，标记写入失败先留活进程补写再发送下一句；标记落库前硬崩溃的问候去重仍未保证。旧内存状态不能猜迁移，原验收实例与数据未切换。

这两集合是扩展新增，不改写普通玩家存档。旧内存回应标记和攻击时间不能从attackerHits、昵称或现时Bot身份猜补；实际切版须先停止旧写入者、核实导出/导入及完整备份，恢复源码也要保留新状态与查询逻辑。本轮只有自有随机库验证，未迁移原账号；没有生产数据规模或锁等待读数，不能称零停机迁移。Mongo沿现有索引入口创建受害者/发生时刻复合索引及时间清理索引，不新增后台计时器。

旧版本的内存画像/待办无法从普通玩家存档可靠推导；实际切版前须导出并登记经核实的完整画像与未完成游标，不按昵称、deviceId或UID猜身份，也不重新孵化替代旧账号。受击响应水位、24小时攻击频控及其他内存节流仍须独立验收与持久化。自有验收使用随机Mongo库和独立Redis容器，只清带当前owner标记的测试数据；共享Redis配置、原账号与IDE保持原状。

稳定原季补发邮件的送达证据随mail记录保留：BATTLE_PASS且mail.sourceRef以前缀battlePassRecovery:开头的记录，到期后隐藏/禁领但不由purgeExpired删除。tierMailWindows只在真实送达后保存。不得让旧邮件清理程序混跑删除此证据；普通邮件按既有过期清理。备份及一致切点需覆盖mail与battle_pass、activity_progress、inventory及player聚合。

普通金币及非装备道具邮件新增按邮件ID的持久附件收据后，同样不得与旧MailAppService写入者混跑。旧程序即使能读取部分收据格式，普通邮件旧领取仍不查询mail_gold/mail_item业务收据，无法据此恢复已接受组件；恢复源码版本必须保留新领取逻辑。仅金币/材料组件在新版中具备本轮断点保障，装备与其他资源旧通道仍待设计，历史claimed无收据不猜补。本轮原生/生产版本未切，旧普通邮件写者的真实混跑负控未执行。

## B24 赛季币获得与真实兑换验收

在当前 Codex 任务中运行，使用实际 `CODEX_THREAD_ID`。输入为通过验证的冻结目录：`city-runtime.jar`、完整 `config/` 及含 JAR/config SHA 的 `inputs.json`。源输入不得已有赛季部署锚点，输出必须是新目录；端口已占用会拒绝，不借已有实例。

```powershell
python -X utf8 scripts/tools/run-season-coin-purchase.py --candidate tmp/bot-match-power-projection-20261014/candidate1 --out tmp/season-coin-ui-20261014/replay-new --java-bin D:/Java/jdk/microsoft-jdk-17/bin --node D:/Java/nodejs/node20.13.0/node.exe
```

运行器复制完整输入，只在新实例配置中增加 `SEASON_START_AT`，按第一赛季配置的 SETTLE 起点派生 UTC+8 日界锚点。保持 memory、普通1×，不改变奖励/商品价格、不直接发币、不触原账号。新号先做真实主城升级，由写拦截器触发战力重算并读回赛季名次；随后三个不同 requestId 的真实结算验证只发一次。浏览器登录同 UID，通过现有 Cocos 自命中工具和真实画布点击切页/兑换，核余额、固定请求数量1/回执数量1/背包增量1，并再次点击已耗尽限购的行，核无第二单及不重复扣发。

`SEASON_SHOP_OWNER` 回执、当前线程、live PID、loopback origin/端口、memory1×/新号范围在全服结算前必须匹配。令牌由运行器临时生成，只用于本次子进程与请求，不写入回执或提交文件。回执包含冻结源码及五个依赖 SHA，运行结束核漂移与浏览器/预览/JVM/端口清理；元数据缺失或损坏不会记通过。缺必要输入或其他任务归属在任何接口前退出2，这是前提拒绝，不是兑换通过。

此验收使用明确的部署锚点夹具，未等待现实45天、未验证生产调度部署或微信原生端，不涉及真实付款。源码数量反例测试已接入 `scripts/check.sh`；它们是离线合成 count0/count2/缺发/多发等判据回归，实际链路仍以独立进程与浏览器结果为准。
<!-- B25 repeat-march acceptance -->

B25 再次出征的有限实流量具：先构建当前 Web，再使用完整冻结候选和新的证据目录运行。

```powershell
python -X utf8 scripts/tools/run-repeat-march.py --candidate tmp/bot-match-power-projection-20261014/candidate1 --out tmp/repeat-march-ui-20261014/replay-new --java-bin D:/Java/jdk/microsoft-jdk-17/bin --node D:/Java/nodejs/node20.13.0/node.exe
```

要求当前 `CODEX_THREAD_ID`，默认仅新建自有 memory 后端 9855 和预览 9856；端口已有监听或输出目录已存在即拒绝。配置与 JAR 必须匹配候选 `inputs.json`，不修改冻结文件。显式输入夹具为 dev 主城16、资源200万、时间100倍及配置武将经本实例运维邮件实际领取上阵；军队建造、训练、派遣、采集返城都走实际接口，没有军队或响应 mock。浏览器通过实际画布按钮首次派出10兵并再次派同业务参数，要求新请求号、新行军 ID，按独立训练兵种核请求/回执与完整库存扣兵返兵；同号新浏览器轮次自然无历史时，实际点击须显示理由、零派遣并且库存不变。量具核对输入 SHA 漂移及浏览器、预览、后端和端口清理。真实兵力不足战损、普通1倍时间、微信原生端和真实支付另验；本命令的通过不代表这些边界已通过。

B25 真实自动续训与手工关闭的有限实流量具，同样要求已构建 Web、当前 `CODEX_THREAD_ID` 和完整冻结候选：

```powershell
python -X utf8 scripts/tools/run-autotrain-batches.py --candidate tmp/bot-match-power-projection-20261014/candidate1 --out tmp/autotrain-ui-20261014/replay-new --java-bin D:/Java/jdk/microsoft-jdk-17/bin --node D:/Java/nodejs/node20.13.0/node.exe
```

默认仅新建自有 memory 后端9871、预览9872；明确采用主城16、时间100倍、资源200万、邮件武将输入夹具，真实兵营与训练20作前置。浏览器真实训练1建立本地输入后开既有三批预算，核全部训练成本资源和完整兵种库存；预算耗尽会停止。再次开启后在预算仍剩余时真实关闭，只完成已排批次，跨训练时长后读回不再排。费用按两个权威资源快照的 `serverNow` 独立推产出并精确核 `lastSettle`，拒绝非整量产率、变化产率或可能封顶的窗口，避免把自然产出当免费训练。响应等待提前注册拒绝处理，点击失败后仍保原始错误及清理回执。普通1倍时间、微信原生和真实战损触发补兵模式另验；不向原账号写入，也不使用事件 emit 或训练状态 mock。

B25 真实NPC损耗、缺兵再次拒绝及既有后端目标补兵模式的有限验收：

```powershell
python -X utf8 scripts/tools/run-loss-refill.py --candidate tmp/bot-match-power-projection-20261014/candidate1 --out tmp/loss-repeat-ui-20261015/replay-new --java-bin D:/Java/jdk/microsoft-jdk-17/bin --node D:/Java/nodejs/node20.13.0/node.exe
```

新证据目录、当前线程身份及完整冻结输入要求同前两份量具。默认端口9877/9878，仅新自有memory实例；显式主城16、时间100倍、初始资源5000和标准邮件武将输入夹具。20兵实际训练、实际点击现有NPC攻击、真实结算战损返城；同客户端再次出征必须明确缺兵且零派遣。独立战报摘要、详情死亡/伤兵、逐轮损耗及幸存兵力核库存。目标策略经既有HTTP指定补回原20，只补真实差额，核完整兵种、全部费用、真实队列槽/剩余时间/无科技计划时长及排队拒绝不扣费。补满后保余预算等待，不多排；既有军队页显示真实目标状态并可由玩家停止。可见Label的合成文案负控与正常实流分列，最后恢复原文。HTTP开启目标不代表玩家正目标入口已接，普通1倍时间及微信原生另验；不造对手、伤亡或业务响应。

B13 战略驻军撤防恢复（#2368）：`world_target_operation` 是按目标 ID 唯一的当前计划槽，启动与 `world_target` 热更同时校验归属及操作槽的配置锚点；不能只备份归属档而漏掉计划。需保持原 March、原集结、归属、操作槽和 dueQueue 的一致恢复输入。请求驱动全局恢复仅查询配置目录候选 ID，坏计划逐目标隔离并保留；禁止直接删 pending、换代次或把 EMPTY 当作完成证明。到家退款/删除有生产硬屏障；队列已提交但完成档失败时仍不放行。已完成召回回执不重建队列或行军，原成员当前兵权经既有 `rally-return:<marchId>` 同档回执精确返还。

本格验收使用新自有 Mongo 库和固定 JAR 的已初始化驻军夹具，真实 `/world/recall`、同请求回放、不同认证 UID 拒绝、独立 JVM 重启及 `/world/marches` 到家推进分别留证。该输入不代表真实胜战留驻，不能据此宣称 B13 完整攻占已验；正式原玩家库、原端口与账号不参与写入。

PVP 战损的兵力来源（#2369）：出征时 Army 已预扣，攻城攻方、拦截攻方和被拦截采集队的现役兵都在 March，损失仅从各自 March 扣一次；城内 Army 只接伤兵，不扣未参战余兵。真正攻城守方的兵仍在城内，按 CITY 来源先扣损再收伤兵。不能按“攻方/守方”推断兵力所在位置。四个生产战损调用点显式选择来源，既有医院容量、版本保护和 effectsStarted 后的 Uncertain 隔离继续沿用。完整发送/战斗/返程回归同时保留城内余兵、医院与幸存者守恒；这不是战略集结按成员分摊伤兵的实现，也不自动追补未知历史损失。

排行榜运行量具（#2370）：`verify-rank-runtime.mjs` 在点击前等待指定后端的同榜 GET 响应，区分预览地址与真实 HTTP 目标。根据本次响应验证空态或可见排名行，逐行核名次、名称、千分位榜值和实际纵向顺序；隐藏节点、错榜回执、失败响应、错值与旧行残留不能通过。不以新号推断全服空榜，也不删真实击杀数据来配合量具。`RANK_VERIFY_OUT` 留每榜脱敏响应/可见行证据及截图；工具单测进入 check.sh。当前该量具的横向边界仍未覆盖，非空榜图片已发现行标签锚点越界，#2371继续修并验，不将数据核对通过当作整页布局验收。

战力/榜单行布局（#2371，接上段未做）：名称与数值分别锚定行的左右边缘，固定分列并复用 capWidth，不改变通用标签或标题/提示的居中。横向门量的是实际绘制 background 自身四角，不能用被布局器撑满全屏的宿主，也不能用包含子内容的联合包围盒；逐个可见文字槽检查边界和两列间隔。自动槽盒检查与正常/长文本截图观察配合，前者不能独自证明实际字号可读。RANK_LAYOUT_STRESS_FIXTURE=1 仅在当前浏览器替换 KILL 列表响应以验长名/大数，输出显式标 fixture，后端分数不变；真实对照另跑，正常批次显式为0。#2370记录的横向越界在本格以旧产物45过3失败反证后修正，新产物真实非空/空榜与展示压力场景分别留证。

B13 多方争夺锁（#2372）：内部需要同时保护两支集结时，从 `SocialAppService.runRalliesDepartureLocked` 外层一次申报完整 ID 集合，不要在旧单集结/目标锁内追加另一方。锁顺序是国家 ID 排序去重、集结 ID 排序去重、最后目标；scope/group 改变只在释放全部旧锁后有限重试。原单方接口委托此边界并保留旧结清恢复。同 PlayerLock 身份的国家门面共享线程持有集，允许同集/子集重入而拒绝扩张；集合不能缺失或靠不存在的集结推定国家。此 API 未替代真实战斗计划、归属 CAS 或伤兵/退款幂等。

B13成员战损（#2373）：`GarrisonLossAllocation.plan(currentMembers, actualLosses)` 接受当前兵权与已按unitId展开的真实损失；`withWounded` 接受同阶总损失中的伤兵，返回逐成员伤兵/阵亡，不负责医院。`March.applyLosses` 驻军路径复用计划的survivorsByPlayer；后续冻结战果须使用同一lossesByPlayer，不得按原出兵比例另算。输入过量/无效/溢出失败不改输入，空成员身份保留；全灭后的March移除、Army收容回执与战报仍须在目标操作链集成。测试：`mvn -f server/pom.xml -pl game-core -am -Dtest=GarrisonLossAllocationTest,StrategicGarrisonTest,TierSplitTest -Dsurefire.failIfNoSpecifiedTests=false test`（先按本仓env.sh使用JDK17）。

B13单方冻结战果（#2374）：`BattleArmyFactory.freezeStrategicCasualties(march, marchVersion, rally, result, side, hospitalCapacities)`只构造不可变账务载荷，不写Army/归属。调用方须绑定原战斗输入和配置/英雄、真实医院容量与目标操作权；该方raw结果必须未预扣组医院溢出。载荷存成员原结果，构造/JSON解码验守恒而不重分；伤兵优先级用`woundUnitOrder`显式列表保存并参与相等判断，Map顺序单独不足。当前数据模型尚未接入Mongo目标操作槽，不可当旧撤防迁移或真实攻占已验。相关测试`StrategicRallyCasualtiesTest`区分真实simulate与显式账务夹具；零兵幸存结果只是计划数据，不会创建零兵March。

B13配置隔离（#2375）：`ConfigRegistry.readOnlySnapshot()`从一次volatile原始表整图读取生成独立视图，深拷贝JSON行/索引、独立global与类型缓存；不取父monitor，拒绝视图reload，rawTable诊断防御拷贝。支持正式reload的发布一致性，不支持任意并发修改原诊断JSON。战略`freezeStrategicCasualties`内部用同一视图查类型/展开损失；未来producer仍须pre-sim用同一视图构造所有战斗输入，不能把已有BattleResult自动当原配置已绑定。`ConfigRegistrySnapshotTest`含私有注册表热更、缓存/JSON隔离、守卫持锁时非阻塞读取、整图并发捕获；所有文件写入只在JUnit拥有的临时目录。

B13战略医院（#2376）：`ArmyState.admitStrategicWoundedOnce`新批次等比例收容，`StrategicWoundReceipt.policy`为PROPORTIONAL_V1；普通admitWounded原顺序不变。嵌套回执旧缺列/null及旧七参Java构造按LEGACY_ORDERED匹配原顺序并重放实际事实，不回算，不做批量回填；未知枚举拒绝读取且不改档。ArmyDocument仍同档保存整个嵌套回执，Spring Data映射新列；TestMongo兼容例必须实际unset/null并重建store验证。治疗会返兵，验证重放守恒应计入已治疗返兵，不把40+7+7误判为重复返兵。目标操作/真实战斗仍须另接，禁止用医院组件测试代替攻占验收。

B13中立余兵（#2377）：`NeutralTargetGarrisonStore`内存/Mongo双实现，同目标单文档CAS保存原始caps与实际余兵，NEUTRAL空明细和RETIRED终态均不得恢复配置兵。`StrategicTargetDefender`读取/冻结独立状态，启动与world_target重载核锚点，混合归属/有效NPC状态拒绝，Mongo模式存储守卫新增此端口。真实失败战斗写入方与目标统一恢复仍未接，不允许用fixture仓储写入当玩家争夺验收。测试只在TestMongo自有随机库写入；直接读配置原文件的夹具须向上查实际repo根，不能假设Surefire当前目录就是仓库根。旧“无owner就满兵”反证应使三兵余兵用例失败，finally逐字节恢复后必须重跑相关suite覆盖变异编译产物。

审查修复（#2377）：同一world_target同时受WorldAppService归属/操作槽与StrategicTargetDefender中立余兵约束。ConfigRegistry.addReloadGuard使用稳定具名身份：不同身份按注册顺序执行，同名实例替换，两参旧接口继续替换默认槽，任一拒绝阻止发布。两个真实服务/三类持久锚点/两注册顺序/单表与目录热更12例，旧put实现6fail。初次直接累积所有旧回调令活动历史1例在全量测试失败，已保留证据并修成具名接口兼容；补3配置层用例确认同候选/发布前顺序、后到拒绝保旧表与原异常、同名及旧接口替换不移除其他具名守卫，连活动历史共100相关全过。首次独立审查确有1个P2，按有效反证与完整回归修复，未伪称原审无问题或另行重审。

B13原输入兵数（#2378）：ArmySide.units在EnumMap防御复制后使用Collections.unmodifiableMap，保枚举迭代顺序/四兵种补零；record访问器及entry视图均不得改写已模拟原输入。BattleSimulatorTest新增真实模拟后访问器改兵/同seed复算与外部Map隔离/枚举顺序两例，旧2跑1fail，修复内核54+common62全过。此处没有修改模拟公式或零守军门槛，pre-sim战略完整输入与持久恢复仍待下一格。

B13捕获准备（#2379）：CapturedBattlePreparation.capture(happenedAt)固定单配置图，Scope.playerSide在模拟前固定原March/版本/Rally，Scope.readTarget与defenderSide把原目标定义/初始NPC及实际守军绑定该视图；simulateTarget/真实战略行军强制SIEGE，Simulation只由实际kernel私有构造。Scope.prepareHospitals固定每成员最大容量并绑定Scope，Raw组医院不截断，freezePlayerCasualties消费原输入/原版本/原名单，npcSurvivors只展开实际余兵不决定退役/击杀。调用者仍须负责真实存档版本与权责、统一闸门/地形、目标锁内占位；没有生产争夺调用或持久目标链，不可当B13闭环。HeroMapper内层HeroStats和装备账本也须用捕获view，不能只换外层；普通国策降级、医院惰性取档行为保留，新国策At口固定时点并拒绝读取失败降级。BattleRules内层Set只读。反证各把HeroStats/GearLedger改回parent均1跑1fail并精确还原；首GlobalCfg漏import及global LONG夹具写字符串错误已修，原日志保留。

#2379审查两P2修复：NationStore物化的国家副本仍携带父注册表规则，捕获口须从该副本snapshot用同一捕获view的NationRulesAssembler重建，再绑定盟主查询，最后按原事件时点惰性结算过期投票；不能用旧国策表配新通过率/槽位/最低票数，也不写回只读结算副本。普通入口继续现取规则及宽容降级，捕获At口继续传播存储异常。simulate和simulateStrategic即使两方都由playerSide直接准备、没有TargetInput，也必须核对双方原March的targetId与to坐标；同目标正例与纯NPC历史比较保留。真实Nation+内存仓储的三类热更与两入口目标ID/坐标不匹配自然RED为9跑7fail/0error/0skip，另以内存/Mongo相同快照回归确认读取不改持久事实。

B13目标操作载荷（#2380）：TargetOperationStore.Snapshot保留旧plan字段与四参构造器，另存明确kind/具体combatPlan，缺类型只对完整旧撤防档作读取归一化；读取不迁移真实数据。COMBAT保存Scope.freezeTargetBattle生成的CapturedStrategicBattle原Input/Result/目标事实/兵权版本/成员份额/NPC余兵；解码不simulate或读当前配置。单槽CAS/连续代次/同操作完整回执跨两类型一致，findByOperationId拒null/空值，未知类型或混合载荷失败关闭。WorldAppService两类都验证公共anchor，StrategicGarrisonWithdrawal遇未完成COMBAT在写March/owner/队列或推进前明确拒绝，完成COMBAT允许下一真实撤防；原全局发现/锁序/重入/逐目标隔离保留。原BSON兼容不等于旧二进制认识新战斗档，回退不能删档。COMBAT执行器、实际producer与跨文档断点恢复仍未接，不称实际攻占已验。

B13最终医院结果（#2381）：StrategicBattleHospitalSettlement.fromReceipts绑定原COMBAT与每原成员的实际Army回执，严格校验目标/操作/代次/原伤兵/医院最大容量；零伤兵成员也须回执，NPC不得伪带玩家医院，同一玩家不能消费攻守两份同目标回执。结果只汇总实际admitted/overflow，保原rounds/seed/幸存兵/loot；既有LEGACY_ORDERED顺序和实际收容保留，治疗后仍消费旧回执，不按当前空床重算。无医院NPC沿既有0容量规则将原伤兵转溢出死亡，不变实际余兵。JSON仅接原计划与回执，不接任意外部final Result；调用方仍须独立读回Army与持原权责。组件无生产调用者，稳定战报/击杀事件幂等与真实跨文档恢复/攻占仍须后接。

B13战后行军投影（#2382）：March.applyStrategicSurvivors原子消费原currentMembers/冻结survivors，正余兵HOLD或RETURN，返程保实际份额让现returnRallyTroops按当前兵权退款；先核成员/兵种/总兵/时点和加时溢出，保全局unitId排序。StrategicBattleMarchOutcome存原COMBAT/侧/具体after，绑定beforeVersion，NPC无玩家投影，全灭为ANNIHILATED+after=null版本删除意图。真实March仅五态，拒0兵出发/fromSnapshot保持不变，无FINISHED；此前0兵终态草案已纠正。私有配置max1/drawgap1的实际kernel夹具覆盖DRAW，不改产品配置或当默认平衡。投影仍无生产执行器，不写owner/NPC/队列/战报，不替代原权责/准入/所有国家→所有集结→目标锁。

B13战报疲劳归属（#2383）：record按主人视角取本人伤兵，击杀仍取对方阵亡，不能共用一个反侧选择。BattleReportFatigueTest使用声明的伤亡服务夹具、真实BattleReportService与内存/Mongo WarStore，验证不对称及零本人伤兵、对称对照、仓储重建后归属和击杀不变；不是新内核平衡验收。此修复不提供record重放幂等性，恢复不能直接重调该累加入口。

B13原目标赛季增量（#2384）：recordScopedIncrement在原season/board/player榜行原子保存分数与每source最近sequence的完整ScopedIncrement，重试只有原载荷完全一致才不加分，旧代次/换载荷/新代复用当前回执op拒绝，0增量也有凭据。调用者须持原季/成员/锁序与目标操作全员完成屏障，允许玩家未参与的序号间隔，不允许清季后恢复旧操作。普通report改为字段upsert保凭据，accumulate原累加语义保留；Mongo原score/receipt CAS有界重读，未知写确认独立完整读回、读回错保原异常，安全编码source字段并核原身份，写前防long溢出。旧无凭据BSON不读时回写，旧整行save二进制降级会丢凭据须迁移，按季清理随行删。无真实producer接线，不作稳定战报/War事件或攻占已验。

B13原战事全成员事件（#2385）：WarScoreBoard.BattleEvent冻原source序号op/战事startedAt/时点/完整成员BattleImpact、原参战资格和本次3项记账系数，freeze口须使用同一捕获配置物化板；不从当前成员或规则重算旧效果，不替产品分配成员击杀。apply先全量校验/算术/复制再变更，晚成员溢出也不改早成员；原伤兵上限只限本次新增，不压低后续已提交高疲劳。recordBattleEvent/findByStartedAt显式原war、不走latest，全成员效果+每目标最近回执同快照CAS；原回执闭战仍可确认，缺war/闭战缺回执拒绝。保旧Snapshot14/12/11构造与BSON缺列不回写、March等所有普通写口/直接旧版本save冲突；未知确认独立精确读回、读回错保原异常。新二进制保字段，旧版降级须迁移。原目标全效果屏障与关战/赛季快照前排空待COMBAT尚待实际producer接线，本格不宣称真实攻占。

B05稳定战报ID及完整读回（#2386）：`BattleReport.idForOperation(operationId,ownerId)`使用长度分帧UTF-8 SHA-256，拒绝无效Unicode，无时钟/随机数/配置；ID区分原操作和owner。新`BattleReportStore.saveExact`严格确认完整`BattleReport`，不覆盖分享字段/原报告，未知Mongo写必须独立读回完整同载荷；错载荷或无读回失败，读回也失败则原异常附加读错。内存路径使用完整equals的putIfAbsent。原`save`与其忽略不同载荷重复的旧契约不变，createdAt/expiresAt不续期；新口目前零生产调用，`BattleReportService.record`仍生成随机UUID并立即调累加side effect，不可声称可重放或接入COMBAT恢复。


### 城建前置等级的生产公开提示（B03验收6）

`POST /city/upgrade` 的主城等级不足仍返回既有错误码3000。该城市请求只使用同一次领域校验的所需/当前等级整数构造 `CityMainLevelRequirementException`，由异常处理器输出固定中文 `msg`；客户端沿现有失败分支显示此消息，失败不刷新成功状态。

生产 `expose-detail=false` 继续剥离所有诊断 `detail`。普通 `BizException` 即使使用相同3000码也不公开其 `detail`，不按错误码将其他业务或内部配置ID加入白名单。没有公开核心记录/协议结构/奖励规则变化，原扣费、队列与请求占用释放顺序保持。

回归入口：`CityUpgradePublicMessageTest` 用真实内存CityAppService/Controller和生产脱敏的MVC Advice检查公开等级、普通同码脱敏、无扣费/占队列及同requestId重试；`AppRoot.test.ts` 的“生产脱敏仍显示主城所需和当前等级”只验证消费方，不冒充真实微信/手机显示。整体目标矩阵/命令日志留本任务独立artifact，未写共享队列。


### B20 行级研究时长（2026-10-26）

`contract/config/tech.json` 的可空 `timeBaseSec`：缺失/null/0 回退 TECH_TIME，正值为本行一级秒数；所有生产行目前仍为 0。修改契约后运行 `npm run gen`，禁止手改生成类型。真实服务计算在扣款前拒绝定点溢出；热更不回改已开始的队列。

验证入口：`TechTimeBaseTest`（私有 registry、内存存储与固定时钟）、既有 `TechEndpointTest`、`TechTimeCalibrationTest`；`node --test tools/lib/calibrate-tech-time.test.mjs` 已接入 `scripts/check.sh`。统一基数校准命令遇正值覆盖明确拒绝，不能用它证明混合基数整树达标。详见 [B20 行级兼容说明](B20_科技与装备强化.md#行级研究时长兼容能力2026-10-26本地实施)。


### 普通任务领奖恢复（2026-10-26）

`QuestClaimRecovery` 使用任务同文档冻结计划；资源/英雄收据与各自资产同次持久化，Inventory 复用 `quest_item` 稳定收据。投影写必须保留 pending，实际恢复只放在 owner→quest 的公开列表/计数/领取入口，不能放进 Guide 的 `entryOf` 或事件回调。异常保留原计划重试，不另开可能重复发放的普通补偿。

验证类：`QuestOrdinaryRecoveryTest`、`QuestOrdinaryMongoRecoveryTest`，连同 `QuestEndpointTest`、`QuestPermanentRewardTest`、`QuestProgressLockReadTest` 回归。Mongo 测试复用 `TestMongo` 的随机 `ironoath_contract_` 库及本机 URI；不是玩家库。通用 `recoverItemClaims` 必须跳过任务计划所有的 `quest_item`，否则部分溢出会被两个恢复入口重复投递。详见 [B12 恢复记录](B12_外围系统.md#普通任务领奖的持久恢复2026-10-26本地交付记录)。旧档缺字段可读不等于任意旧二进制回退写入安全。

本轮补充边界：无奖励且零积分的任务只保存领取投影。稳定原季档位邮件遇已移除的旧道具显示行，保留冻结ID/数量及原共享邮件键，名称回退“未知道具”；不把这种邮件送达称为该旧道具附件已验证可领取。


### 普通资源邮件接受计划（2026-10-26）

MailResourceRecovery 仅接入纯非金币资源/体力邮件，保持既有 GOLD、普通 ITEM 和 paid 来源分支；装备/混合附件尚未迁入。MailRecord.acceptedPlan 与 claimedAt 原子接受，Mailbox 期限取已冻结事实，资源收据与 PlayerSave 同次保存。恢复入口为 owner 锁内 list/claimAll，不能让全局过期清理删除 pending，也不能 release 已接受承诺。

验证：MailResourceRecoveryTest、MailResourceRecoveryMongoTest、MailAcceptedPlanStoreTest，并回归 MailGrantRecoveryTest/Mongo、MailEndpointTest、MailStoreEquivalenceTest。随机测试库为 ironoath_mail_resource_<UUID> 或 TestMongo 自有 ironoath_contract_<随机>，不使用玩家库。旧 BSON 缺字段可以读；旧服务会丢失新计划的写入/清理行为不可混部或直接回退。详情见 [B12 普通资源邮件恢复记录](B12_外围系统.md#普通非金币资源邮件的恢复切片2026-10-26)。


### 装备/混合邮件恢复（2026-10-26）

MailClaimPlan.frozenAttachments 保存接受时的附件分类/普通道具堆叠限制；null 继续走旧纯资源计划。Inventory.claimMailBagOnce 在同次版本CAS内按附件原序分配背包格子并写材料/实际装备UID收据。重放不能为已消耗的旧UID再铸造，也不能重置强化/穿戴。新增BSON装备收据使用列表，业务键不是Mongo字段名；Mongo旧装备迁移须避开 mail-plan-owned 收据已冻结的普通道具，其他真正旧装备计数仍按原规则迁移；旧字段缺失可读不等于旧二进制安全回退写入。 首次恢复通过 InventoryRepository.findByPlayerIdForFrozenMail 传入原计划分类；已有实例/收据冲突则保留计划明确失败，不能将新增普通 counts 隐藏在同 ID 实例后。

MailResourceRecovery 的新候选必须先被旧Gold/Item收据固定恢复路径；RewardGrantor 的通用Gold/Item恢复跳过 mail-plan-owned，整封计划负责组合溢出。取得 Inventory 版本必须早于对应快照；不能先读旧库存再拿新版本号写回。验证 MailEquipmentRecoveryTest/Mongo，并回归 MailGrantRecoveryTest/Mongo、原资源恢复测试与 PlayerCityAttackEndpointTest 的 mail: 来源合同。所有故障注入仅使用合成账号/随机自有Mongo库；不调用真实支付或玩家库。


## 旧战令直接领取与赛季补邮件恢复

`BattlePassService` 的非支付奖励路径使用 `BattlePassDeliveryPlan`：Progress 同次 CAS 保存资格与 pendingPlans（BSON 为可空 list，旧缺字段读为空）；回调只做纯进度转换，资产/邮箱调用在回调外。所有现有积分、解锁位和领取位更新保留 pending；确认投递后只删除 pending，不撤销资格。按 player 查询原季待投递使用 battle_pass 普通索引 idx_battle_pass_player。

直接发奖来源为独立的 battlepass_claim，不能伪装为 mail；复用冻结附件原子收据算法，原 mail_gold/mail_item 身份保持不变。battlepass-plan-owned 的金币/道具收据由完整计划恢复，通用单类恢复不能拆分溢出包。季末按轨合并与迟到旧稳定邮件身份不变；保留时长及附件随计划固定，预约不写送达窗口；首次实际邮件保存后，回读胜出邮件，在同次 Progress CAS 确认其窗口并移除 pending。首写前失败隔日恢复仍享原保留时长，真保存丢响应/已领/已过期重试不得续期。旧 claimed 无计划不猜发。

验证入口：BattlePassLegacyRecoveryTest 及其随机 Mongo 派生类、BattlePassDeliveryStoreTest，连同 BattlePassEndpointTest、BattlePassSweepTest、BattlePassStoreEquivalenceTest、原任务/活动恢复测试。故障由保存真实成功后抛 Error 注入，须区分业务首红和 Spring 测试夹具错误；Mongo 不可达/跳过不能计入已验收。

部署仍需停目标旧写入者并取得应用/配置/数据库一致备份；旧 JAR 的 Progress 写入不保留新 pending，旧通用金币/道具恢复也不认识战令计划所有权，不能混跑或直接回退。应用回退须保留新字段/来源的兼容修复版本；否则停写恢复一致备份并评估之后进度。本次未操作真实库/后端、未执行新索引生产迁移，也未验证旧写入者混跑或整机重启。



<a id="g01-observation-and-b09-seven-day"></a>
## G01 观测与 B09 七日专项

在 Git Bash 中先启用仓库 Java17 环境。每次运行使用全新 `evidenceDir`，并在运行前保存HEAD、`G01ProductionReachabilityTest.java` 与 `B09SevenDayReachabilityIT.java` 两份源码字节及SHA256。可按本机配置追加独立 `maven.repo.local`。

```bash
source scripts/env.sh
REVISION=$(git rev-parse HEAD)
mvn -f server/pom.xml -pl game-web -am -Dtest=G01ProductionReachabilityTest -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-g01-observation/timeline test
```

G01第7日记录30关逐关状态及目标结果，再继续30/90/180日画像、守恒和消费回归。`completed=true` 只表示该观测回归完成。B09必须独立运行以下入口。

```bash
source scripts/env.sh
REVISION=$(git rev-parse HEAD)
mvn -f server/pom.xml -pl game-web -am -Dtest=B09SevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-b09-seven-day/timeline test
```

B09子类以覆盖方法固定严格开关。第7日逐关状态和目标结果写入后立即要求至少一档声明普通免费策略全部30关累计三星，失败保持Maven非零、JUnit失败与`completed=false`。只有第7日达标才能继续共享180日实验。两个入口的`experiment`和`summary`写明`testEntry`与`b09Strict`，摘要另列`sevenDayStageGoal`。

科技优先实验新增第七档 `squad-tech-priority`，保留原六档相对实验日起点的 0、4、8、12、16、20 小时偏移。第七档在 22 小时开始，持续 90 分钟，普通总三抽，每会话最多八次研究请求，每次预留完整十五秒操作。研究优先集合先补低等级，同级按训练速度、单位攻击、单位防御、医院容量排序，受阻时继续读取普通可研项。余额、学院、配置费用和真实队列均经生产 `TechAppService`，队列超过会话截止时保留到下一会话。

该策略的十五条 fixture 使用显式 mock 资源与科技服务，只验证有界调度。正式实验以普通新号的生产初始化和同钟结算、扣费回执为据，记录研究候选、费用、开始与完成时刻及回读等级。增加共享有限世界中的一个账号会影响后续可用目标，单次输出不用于归因改善幅度。当前共享父类包含 125 项 fixture 与一项生产服务观测测试，其中十九项覆盖有界补铁，十二项覆盖末批离线训练。每次执行均须读取本轮 XML 的实际数量及失败、错误、跳过数，原七日目标继续适用。

`B09TechEarnedSevenDayReachabilityIT` 为独立七日组合实验。它仅对第七档接入成熟成长档已有的免费战令、邮件、资源箱、建造令、章节装备和有限余额抽取能力，沿用各项真实费用、动作次数及会话截止。原 G01 与原 B09 的七档策略和 180 日窗口继续作为原始对照。组合实验固定观察 7 日，要求同一项 30 关累计三星目标，不能通过参数关闭。`experiment`、`summary` 和账号画像另写 `policyVariant=tech-earned-seven-day-v1` 与 `observationDays=7`。运行前一并保存新 IT 源码字节及 SHA256。

```bash
source scripts/env.sh
REVISION="$(git rev-parse HEAD)"
mvn -f server/pom.xml -pl game-web -am -Dtest=B09TechEarnedSevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-b09-tech-earned-seven-day/timeline test
```

组合实验的通过或失败只适用于声明的有限策略与输入，分别读取七档账号画像、实际费用、逐关目标及本次 JUnit。免费能力接线 fixture 单独标记为 fixture，不代替生产服务七日目标。不同策略版本的既有读数需保留各自标识。

`B09TechEarnedTreatmentSevenDayReachabilityIT` 在同一生产服务实验与测试时钟上，单独启用 `tech-earned-treatment-seven-day-v1`。第七档没有合法可部署兵且有合法伤兵时，可按真实全院费用和队列治疗。新治疗占用现有十六次成长写预算中的一次和十五秒交互，治疗完成后还须保留十五秒关卡挑战。已有队列仅在 finishAt 不晚于原截止减十五秒时等待，实际回执过晚时保留扣费及队列并停止等待。原 G01、B09 与组合实验的新增关卡治疗恢复开关默认关闭，既有日常治疗流程继续适用。

费用按生产逐兵种舍入后合并，保留舍入为零的资源键，并在时间推进前核验精确钱包差额。资源拒绝按伤兵与费用相关余额去重。已受理治疗结束后既无归兵也无队列时，同窗口禁止再次对同一伤兵付费。十八项显式 fixture 覆盖预算等号、已有队列、实际余额、零费用键、迟到回执与停滞保护，生产服务七日目标继续单独验收。

```bash
source scripts/env.sh
REVISION="$(git rev-parse HEAD)"
mvn -f server/pom.xml -pl game-web -am -Dtest=B09TechEarnedTreatmentSevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-b09-tech-earned-treatment-seven-day/timeline test
```

`B09TechEarnedTreatmentIronSevenDayReachabilityIT` 单独启用 `tech-earned-treatment-one-iron-seven-day-v1`。科技优先档首次遇到全院治疗仅缺铁时，可在原成长动作与时间预算内尝试购买并使用一个生产铁箱。整个七日实验每账号最多额外尝试一次货架、购买一箱，买箱和开箱各占一次原有成长写与十五秒交互。箱量须覆盖实际缺口并适合当前容量，治疗时长须落在原会话截止内。买、用、治疗均核真实钱包与道具差额，额外补箱状态在跨日后保留。十九项显式 fixture 覆盖预算边界、货架失败、跨日次数和虚假回执，夹具钱包在创建时声明 GOLD、IRON、GRAIN 与 WOOD。

```bash
source scripts/env.sh
REVISION="$(git rev-parse HEAD)"
mvn -f server/pom.xml -pl game-web -am -Dtest=B09TechEarnedTreatmentIronSevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-b09-tech-earned-treatment-iron-seven-day/timeline test
```

本入口固定观察七日并要求同一三十关累计三星目标。普通 G01 及其他实验的补铁开关默认关闭。正式实验的实际成交、用箱、治疗、归队和目标结论均读当轮时间线与 XML，有限策略失败的结论保留对应输入与预算。

`B09TechEarnedTreatmentIronOfflineTrainingSevenDayReachabilityIT` 另启用 `tech-earned-treatment-one-iron-offline-training-seven-day-v1`。科技优先档在当次会话已无一兵基础训练时间时，允许把既有八次训练写中的最后一批延续到下一次既定会话。数量取生产容量、真实资源、配置批上限和基础训练时窗的最小值，并核实际扣费及 `finishAt`。第七日仍以当日截止为界。十二项 fixture 覆盖容量、伤兵和在途兵、在训占用、精确截止、写次数、资源与虚假回执。

```bash
source scripts/env.sh
REVISION="$(git rev-parse HEAD)"
mvn -f server/pom.xml -pl game-web -am -Dtest=B09TechEarnedTreatmentIronOfflineTrainingSevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-b09-tech-earned-treatment-iron-offline-training-seven-day/timeline test
```

2026-12-07 本轮该入口实际执行 93 项，通过 92 项，严格七日目标失败 1 项，错误及跳过均为 0，Maven 退出 1。实际末批离线训练发生三次，数量为 158、40、52。第七日科技优先档主城 10 级、累计训练 504、可用兵 0、伤兵 247。该结果保留七日目标待完成，后续策略须沿本轮时间线核对战损、治疗和养成来源，再声明独立的有界候选。原始回执位于 `D:/tmp/ironoath-b09-offline-run-prep-20261207-02/run-offline-01`。

`B09TechEarnedTreatmentIronCavalryReserveSevenDayReachabilityIT` 单独启用 `tech-earned-treatment-iron-reserve-frontier-cavalry-seven-day-v1`。科技优先档按生产全院逐兵种费用预留未付治疗铁，在当前骑兵限定前沿内重分既有训练配额，并将每关每会话尝试限为一次。部署与治疗前后检查共用合法兵筛选，普通关的可用兵不计入已预留骑兵。原七日、九十分钟、十六次成长、八次训练、八次科研与一次额外补铁预算继续生效。

2026-12-07 本轮新增十项及全部一百零二项 fixture 均通过，错误及跳过为零。显式严格实验实际执行一项并在三十关累计三星目标处失败。第七日科技优先档通关二十六关，其中十三关累计三星，累计训练四百一十二兵、可用一百六十一、伤兵一百四十四、死亡一百零七、在训零，铁二百六十。当前预留仅看已解锁前沿，三个普通间隔关消耗了后续骑兵。后续策略须独立声明并重验原目标，原始证据与独审位于两台账 #2692。

`B09TechEarnedTreatmentIronCavalryLookaheadSevenDayReachabilityIT` 独立启用 `tech-earned-treatment-iron-reserve-cavalry-lookahead4-seven-day-v1`。预留窗口覆盖同章当前前沿和后三关，遇其他未满三星的兵种限制即停止。未来锁定关只提供预留依据，挑战仍受生产解锁条件约束。原训练配额、真实资源扣费、治疗铁、七日会话预算及三十关累计三星判据继续生效。

```bash
source scripts/env.sh
REVISION="$(git rev-parse HEAD)"
mvn -f server/pom.xml -pl game-web -am -Dtest=B09TechEarnedTreatmentIronCavalryLookaheadSevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-b09-cavalry-lookahead-seven-day/timeline test
```

2026-12-07 四相实验的资格一项、新增十项及全部一百一十二项 fixture 均通过，错误和跳过为零。严格七日专项实际执行一项，在三十关累计三星目标处失败。科技优先档主城十级，累计训练四百一十六兵、可用七十六、伤兵一百九十七、死亡一百四十三、在训零，铁一百三十七。本次保留失败目标和原始时间线，后续策略须据实际兵力与挑战回执继续诊断。证据位于 `D:/tmp/ironoath-b09-lookahead-root-runprep-20261207-05/runs/root01` 及两台账 #2702。

`B09TechEarnedTreatmentIronCavalryLookaheadNoSiegeSevenDayReachabilityIT` 独立启用 `tech-earned-treatment-iron-reserve-cavalry-lookahead4-no-siege-seven-day-v1`。仅第七档在两路建筑候选合流去重后排除首三十关编成未使用的攻城工坊，保留四关前瞻、原训练配额、治疗铁、全部生产费用和七日预算。原入口默认关闭该开关，前六档建筑顺序与早期主城分支由回归覆盖。

```bash
source scripts/env.sh
REVISION="$(git rev-parse HEAD)"
mvn -f server/pom.xml -pl game-web -am -Dtest=B09TechEarnedTreatmentIronCavalryLookaheadNoSiegeSevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-b09-no-siege-seven-day/timeline test
```

2026-12-07 有效 RED 六项恰好三项过滤断言失败，错误和跳过均为零。修正后的资格一项、新增六项和全部一百一十八项 fixture 均通过。严格七日实际一项在三十关累计三星目标处失败，完整摘要 `completed=false`，连续事件 16362 条。科技优先档主城十一级，累计训练五百零二兵、可用零、伤兵二百零八、死亡二百九十四、在训零，铁四千三百二十三。四次 Maven 退出为零、零、零、一，四次 sweeper 均真实等待退出零。证据位于 `D:/tmp/ironoath-b09-no-siege-root-runprep-20261207-08/runs/green01`，RED 独立保留在同目录 `red01`，两台账 #2709 同步记录。跨轮随机账号、抽取与世界输入存在差异，不能将余额差直接归因为该开关。

当前只配置Surefire，默认 `mvn test` 发现G01，`*IT`须显式指定，`mvn verify`也不会自动补跑。`surefire.failIfNoSpecifiedTests=false`服务于reactor前置模块，也可能掩盖拼错目标名，所以必须读取本次game-web中对应类的JUnit XML，确认tests大于0、skipped为0及`recordsReachabilityThroughProductionServicesWithoutGrantingFixtureAssets`实际存在，并核对本次revision、evidenceDir、父类与所选入口的源码SHA256清单及timeline的runId、配置指纹和连续事件数。读取旧报告或其他suite不算执行。普通门禁、G01观测、B09专项分别记录实际结果，专项未执行或失败都不能宣称七日目标通过。

## B09 离线量具的玩家准入边界

`StageUnitRule.allows(UnitKind)` 是真实 StageAppService 与 `--f2p-stages` 的共用纯判据；配置/协议限制枚举及 UnitCfg.Type 的名称由 StageContractParityTest 校验，未知名称不得默认放行。准入只作用于玩家，不能筛掉守方单位。CLI 仍为显式纯步兵/历史参考诊断，非法编队不模拟、不计胜率，诊断完成不代表B09-4通过。

验证入口：StageUnitRuleTest（16组合+缺类型拒绝）、F2pStagesAdmissionTest（真实打印/内核与私有临时配置）、原 F2pStagesProvenanceTest 和 StageEndpointTest/StageContractParityTest。完整合法七天画像、BOSS/阶级/累计三星和真实平台证据单列；不把旧45天keys或6833标签当作新画像。


## Redis 周期额度的保留与升级

`DailyCounter` 的周期标签允许任意字符串，存储按调用方显式提供的 `Retention` 处理。日周沿用 `EIGHT_DAYS`，商店 `NONE/SEASON`、野怪赛季总额度与暴虐永久配对使用 `PERSISTENT`。所有键仍为原 `ironoath:daily:<scope>:<ownerId>:<period>`，同一业务键的查询、消费和退款必须声明相同策略。

新版 Redis 实现在单个 Lua 脚本中完成限额比较、整数增减和 TTL 处理。仍存活的永久或赛季旧键在访问时取消原八天 TTL，日周旧键的有效 TTL 保留，缺 TTL 的日周键补八天回收。读取和退款缺键不创建记录，退款下限为零。额度比较与返回计数保留 long 精度，达到 `Long.MAX_VALUE` 后直接拒绝消费。

升级需覆盖所有写这些长期键的实例。旧实例在计数归零后再次首建仍可能加回八天 TTL，新旧版本混跑未验。历史已自然过期的配对与额度无法仅凭缺键重建，现有存活键采用访问时迁移，本次没有全库扫描或修改玩家数据。赛季长期键继续保留，归档规则另行确定。回退前保留现有键和计数，并使用理解长期保留语义的兼容版本，避免旧实现再次设置短 TTL。

`RedissonDailyCounterRetentionTest` 使用显式 `ironoath.test.redis.address` 和逐例 UUID 键，覆盖真实 Redis 的永久/任意赛季、新旧 TTL、并发限额与退款、日周回收及 long 边界。与 `ShopEndpointTest`、`MonsterHuntEndpointTest`、`PlayerCityAttackEndpointTest` 一起验证调用链。当前隔离 RED 为11项中7失败1错误，溢出错误来自旧实现真实 INCR；修后连同三业务类及两商店契约/读取类共76项全过且零错误跳过，证据在 `D:/tmp/ironoath-counter-retention-candidate-20261206/retention-red-01` 与 `retention-green-01`。这组结果未操作生产 Redis、玩家实例或真实战争。

## B09 BOSS 参数和输入冻结

线上 BattleRulesAssembler 与离线 BattleParamsResolver 都调用 `BossMechanic.from(Type, GlobalParamSource)`；原有 GlobalParamSource 足够，无须扩展 BattleParams 构造器或复制一份CLI参数映射。REINFORCEMENT 读间隔/援军比例，SHIELD_PHASE 读阈值/防御增益，COUNTER_STRIKE 读反射比例；NONE 无参数读取。缺参/非法值保持现有失败方向，不降级为 NONE。参数值与机制规则均未调整。

验证入口：BossMechanicAssemblyTest（字段映射/按类型读取/原记录冻结）、BattleRulesAssemblerBossTest（真实生产适配及私有registry热更）、F2pStagesBossTest（实际回合触发、非法编队不执行、工具真实热更），连同既有 BossMechanicTest 对照战和原Stage/CLI回归。global热更测试使用 ConfigRegistry.reload 与 com.ironoath.config.model.GlobalCfg；不写真实配置文件。完整七天画像与累计三星由生产专项验收。

关卡诊断 `--f2p-stages --tier=1 --troops=100 --runs=1 --seed=20261001` 用攻方 T1。通过兵种准入后，按该行 `enemyTier` 单独解析守方四兵种，和 BOSS 一起传入 BattleInput。缺阶时报错，禁止回退到攻方属性。F2pStagesAdmissionTest 覆盖准入先后顺序，F2pStagesProvenanceTest 对照 T1、T2、T3 在普通关和 BOSS 关的胜负边界。

## 攻击套装输入与旧战斗快照

普通关卡、野怪和玩家攻守通过 `HeroBattleMapper.teamSnapshot` 取得同一装备账本下的武将属性与攻击套装增量。新增 `ArmySide.equipSetAtkBonusFixed` 在攻击乘区 C 中使用，`equipBonusFixed` 的既有攻防语义继续保留。旧 JSON/BSON 缺失或 null 值按零恢复，已有冻结战斗仍使用原输入。回退到尚未消费新增攻击字段的版本会丢失这部分战斗效果，升级验收须关联实际源码和 JAR。

定向回归入口为 `StageEquipSetProductionTest`、`StageEndpointTest`、`MonsterEquipSetAttackReachabilityTest`、`PlayerCityEquipSetAttackReachabilityTest`、`EquipSetBattleKernelZoneTest`、`EquipSetBattleInputCompatibilityTest*`，以及 `StrategicCombatSlotTest#legacyFrozenCombatBsonWithoutAttackSetBonusReadsWithoutRewriting`。这组选择器执行 66 次调用，其中 6 次连接本机 Mongo 并使用 3 个随机测试库。每次运行均核对本次 XML、实际库名及清理后的精确名称读回。`StageEndpointTest` 补验重复武将被 HTTP 入口以参数错误拒绝，兵力、体力和关卡进度保持一致。关卡名单校验沿用配置编队上限，允许原空位语义。集结共享、独立套装防御和技能规则的边界见 [B06 当前接入说明](B06_武将系统.md#七普通队伍的攻击套装接入2026-12-06)。

## 增益道具拒绝响应

`BagAppService.useBuffItem` 对多余目标和暂未开放的增益效果返回中文原因。`BagHttpTest` 通过 MockMvc 验证同一 requestId 重试仍返回原错误码，库存和完整保护状态均保持原值。该覆盖使用 test profile，包含完整 MVC 响应包装。生产配置仍按 `game.expose-detail` 控制 detail 是否下发。

`RALLY_ATTACK_BONUS_FIXED` 已用于天然集结攻击加成。旧两小时集结道具的额外效果、叠加和生效对象尚无批准规则，因此继续拒绝使用。天然集结参数不构成开放该道具的依据。

背包的统一失败出口由 `GameBootstrap` 投递至 `BagPanelView.showBlocked`。失败状态替换旧开箱回执，在列表刷新和翻页后继续显示。切换主页签或道具类别、开始下一次使用或开箱时清除，成功开箱恢复绿色回执。`BagPanelViewLayout.test` 执行生产渲染、节点池和从源码取得的回调，Cocos 节点为显式桩。`verify-speedup-picker-runtime.mjs` 的新增失败相使用传输夹具与引擎核验的真实 pointer，回读两帧后的提示并保存截图。该相须关联本次重建产物，历史 emit 相保留其原验证边界。

`BagAppService` 可下发的业务异常详情使用玩家可读中文，拒绝提示不回显道具标识、操作标识、枚举、配置字段或端点。无效资源枚举仍返回原参数错误码 1001，原异常原因保留在服务端。失败前的校验、判重、加锁与扣物顺序沿用既有逻辑，失败重试不产生额外库存或状态变化。生产环境继续按 `ResultBodyAdvice` 剥离诊断详情并使用既有固定消息，`REQUEST_ID_MISSING` 的通用固定消息沿用原定义。新增 MockMvc 回归覆盖同请求两次拒绝、成功后重放及完整状态比较，坏配置使用独立注册表替身。

## 背包研究令的单队列使用

`BagPanel.buildItemRow` 按服务端下发的 `effectKind` 区分研究加速。`REDUCE_RESEARCH_SECONDS` 直接使用当前唯一研究队列，`AppRoot.useItem` 将请求的 `targetId` 归一为空，也兼容旧调用者传来的 `needsTarget` 和残留目标。建造与训练加速继续经已有目标选择器发送玩家选中的建筑或兵种。缺少效果字段的旧响应沿用原目标选择行为。

道具使用成功后回读背包、城建、军队、资源明细和红点。研究令额外回读科技，及时显示研究完成及对应产率。科技回读携带显示意图，只有学院入口 `openTech()` 会打开隐藏研究页，背包的后台刷新保存新数据，已打开研究页会即时重绘。服务端拒绝空研究队列时显示原业务原因，成功刷新只在写入成功后执行。`BagPanel.test` 与 `AppRoot.test` 覆盖两种旧标记、空与残留目标、空队列失败、资源到账，以及建造和训练目标选择。`TechPanelViewLayout.test` 执行真实渲染方法，覆盖隐藏回读、显式打开、可见重绘与关闭后刷新，节点采用明确的引擎桩，跨面板遮挡另由新网页截图及真实指针验收。

研究页复用 `DialogStyle` 的铁框底板、动作按钮及视口尺寸观察，正文按铁框净区排布，关闭和翻页按钮置于底边框内侧。队列文字按同一行的加速按钮边界限宽，加速回执单列，失败说明另留正文下方空间。矮屏自动缩减底部导航留白，320 和 360 逻辑高度下，队列、回执和失败说明同时存在时仍能逐页访问全部科技。遮罩的绘制与触摸框使用同一全屏中心，科技名缺失时回执显示“未知科技”。这些几何及分页边界已有引擎桩回归，长名称的实际落地字号、按钮可读性和遮罩触摸仍需随新网页验图核对。

科技读取同时绑定账号、登录会话、请求序号和场景代际。显式打开还绑定该次页面意图，关闭或重新打开后，旧读取和旧操作回执失效。登录开始时立即清空科技缓存、说明、实际面板与加速选择器，列表失败只显示当前账号的数据。场景销毁会停止研究写入成功后的后续回读，并丢弃已在途的科技、背包及资源结果。通用 `refresh('tech')` 也捕获场景代际，串行刷新在销毁后才轮到科技时直接停止，后续调用同样受终态保护。`GameBootstrap.onDestroy()` 负责通知编排层，实际视图的销毁保护阻止迟到回调创建节点。`AppRoot.test` 和 `TechPanelViewLayout.test` 覆盖关闭、逆序、切号、重开、销毁及选择器清理边界。加速动作仍在公开入口记录一次既有事件，关闭和销毁按无关闭事件的生命周期通知处理。

2026-12-08 的普通一倍同号补验在 Chromium web-mobile 中完成背包研究令的真实 pointer 使用。旧研究自然完成至二级后，新研究实际扣木八百九十三、石二百九十八，未完成时消耗最后一张研究令，数量一到零、回执缩短二十一秒，最终三级且研究队列空闲。关闭、切换登录会话和场景销毁后的真实 GET 晚到结果均被生产生命周期拒绝。原运行八十四项通过、一项埋点分类失败及退出一保留。独立后验二十六项通过，完整八笔 POST 中研究与道具使用各一笔，三笔为埋点。记录的 Guide 干预、方法生命周期夹具和微信原生未验范围见两台账 #2713，原自然长测预算及失败保持，后验未再次消费道具。

城市标题、队列、资源收展和回主堡入口共用顶部首行，六个资源槽按三列两行放在其下，资源数字仍取服务端。铭牌使用固定 5/6 基础比例，名称与等级随默认 1.5 镜头投影为 13.75 与 12.5，玩家拖动和缩放继续作用于整个舞台。默认镜头的局部避让同时计算框、文字、暂停点和进度条，保持原可见面积并给实际 HUD 与其他铭牌留净隙。该几何回归通过只覆盖盒边界，建筑与铭牌关联及原生文字可读性须随新 Web 实图复核。

顶栏队列从 `resp.queues` 显示占用摘要，点击“详情”可查看完整占用、下一条扩展说明、总上限及坐标异常。详情沿用铁框和可滚动正文，挂在城市 Game 宿主的导航之后，遮罩覆盖背景导航。后台刷新更新当前内容并保留滚动位置。资源教学与队列详情按可见并集抑制 Guide，关闭先停用再销毁节点，避免延迟销毁期间同帧重开出现两个活动模态。城景停用、resize 重建和销毁释放自有队列详情。数值为零时继续使用服务端的零值，满额时保留总上限。场景接线回归覆盖四档高度、数据刷新及两类详情的关闭顺序，真实 Cocos 的滚动、触摸与绘制随新 Web 验收。

`PanelNav` 在视口或安全区变化时，以旧 `NavBar` 与 `NavMoreLayer` 为插入锚点重建导航，再销毁旧节点，使导航保持与科研弹窗和 Guide 的既有层序。回归同时覆盖立即及延迟销毁、索引零、抽屉开态、其他 Canvas 子节点身份与顺序，以及 900→480→320→900 的连续尺寸变化。真实绘制遮挡与触摸需在同批新 Web 中验证。

城市选择栏的动作簇按固定缩放键的完整左缘排布，最右取消键与缩放键保留8px净隙。左侧标题和状态的宽度由第一个动作的完整左缘限定，避免移动动作后文字挤进按钮。`CityPanelViewBuildEntry.test` 在三种逻辑高度下核验全部动作及文字的边界，新Web绘制和真实点击另随城市运行探针验证。

`verify-city-zoom-runtime.mjs` 按真实相机投影、画布交集和绘制次序核对全部屏内建筑的名字、等级与资源实底，包含移动真实非主堡铭牌后的同门负控。默认取景、回主堡、缩放拖动中的资源收起出口及尺寸变化须随新网页运行并验图，几何桩与历史截图各按原覆盖范围记录。

缩放探针先调用一次 `/player/init`，按返回的 `offlineReport.minIdleMinutes` 等满离线窗口，再核对同号、服务端时间差、汇总弹窗的真实命中和关闭。当前配置等待 10 分钟，批跑需计入后续拖缩与队列交互，建议为包含该项的清单设置 `RUNTIME_PROBES_TIMEOUT=1200`。批跑优先取本轮自有 dev 的非空 `ART_VERIFY_OPS_TOKEN` 或 `IRONOATH_OPS_TOKEN`，再使用本轮启动器提供的值，缺失时记 `NO-RUN`。城市状态图拒绝覆盖。未指定 `STATE_PROBE_OUT` 时，批跑在日志目录下按进程与首跑、复跑端口分开存放。

`verify-city-multi-types.mjs` 在首次选楼前保存五栋同屏图，避免选中后的详情栏遮住铁矿场。可用 `CITY_TYPES_OUT` 指向本轮证据目录。探针按 `/city/list` 下发的格位核对正稿、名称、等级和基座点击后的建筑 ID，并以最远空地检查串格。铭牌与楼体的距离另按实绘位置复核。

城市缩放探针的追加动作相使用自有 dev 账号，按实际子节点、描边和根触摸盒的联合边界检查取消与缩放键的 8px 净隙。四档视口各点击暂停态缩小键的左内缘，再真实恢复并从取消键右内缘取消升级。第二轮重新升级并暂停，从同一取消键右内缘直接取消暂停态建筑。两轮分别核验唯一请求、不同幂等键、正确建筑、业务成功、真实 target/currentTarget 与原等级建筑集合恢复，截图随回执保存。资源准备通过已有 dev 运维邮件，仅补足实时仓容缺口。铭牌两两相交记录为观察数据，仍须目视验图。

满城缩放相按真实布局验证资源板与铭牌。存在天然遮挡目标时执行原同点拦截、收起及选择出口。没有该类目标时，核对建筑生产集合、数量、铭牌绘制与投影、展开资源状态及全量文字无遮挡，记录 `UNOBSTRUCTED` 快照与明确判据。移动真实非主堡铭牌到资源板的负控仍须抓红并还原。

## 资源分段边界的不足一单位产出

`ResourceRateService` 在建筑完成、要塞归属或联盟成员历史边界先结算旧时段，再将零头折成新产率下的残余毫秒。直接沿用旧毫秒会让后段追溯使用新产率，可能在同一时刻多发一单位，降率时也可能少发。`settle` 与 `settledView` 共用换算，首段仍按现有存档语义读取，避免把旧零产率缓存解释为全段停产。

当前五字段模型只存整数毫秒，换算向下取整，每次正产率切换损失小于一个新产率毫秒对应的产出。零产率切换沿用核心结算的丢弃零头语义，满仓不累计潜在产出。`ResourceSettlementRateReadCountTest` 覆盖完成时同钟不增产、后续兑现、满仓与整数乘法溢出，`StrategicFortressOutputRemainderTest` 对照要塞增减和成员加入离开的历史分段，并验证只读视图不改源存档。城建开始和取消的主动状态边界另由调用方明确封存后切换。

核心 `ResourceSettlement` 将已入账产量的耗时向上取整到首个足够的整毫秒，其余整毫秒继续结转。若向下取整，每小时产量 978、经过 7361 毫秒的首次结算入账 1 单位后，同一时刻重读还会再入账 1 单位。`ResourceSettlementIdempotenceTest` 与 `CityStateTest` 覆盖该反例、后续 1 毫秒兑现、整除与未产出、满仓、时钟倒退及溢出分支。整数毫秒精度使每次正产出结算最多舍弃不足 1 毫秒的余量，产率切换的零头换算仍向下取整。

个人科技自然完成也在 `finishAt` 切段，并与同刻城建、要塞及成员历史变化一起应用。`settledView` 用独立城建与科技投影完成相同分段，保持源玩家和城建不变。旧存档中某资源的游标若已越过待完成科技的 `finishAt`，本次先沿旧个人科技结清该资源尚未入账的窗口，到当前时刻仅换算残余并更新科技产率，避免回放过去余额。

研究令即时完成发生在 `withSettledCity` 已结清旧侧之后，完成后复用本次 `Settlement.rates`，只重算个人科技变化及合并百分比金额，再换算零头。这样可保持同次组织加成快照和精确扣物，避免扣物后新增外部读取失败点。`TechResourceRateBoundaryTest` 与 `TechActionResourceRateBoundaryTest` 覆盖 1982 毫秒实际反例、延迟读取、混合资源游标、同刻城建完成、只读投影、两种道具入口和合并百分比仅舍入一次。

`CityAppService` 开始升级或取消时先由 `load` 结算旧侧，改变城建状态后调用 `refreshAfterSettledCityChange` 换算零头并缓存新率，再保存玩家与城建。该入口要求持有玩家锁并已结算到同一动作时刻。`CityActionRateBoundaryTest` 使用真实服务与副本仓储，覆盖已建资源建筑开工降率、运行或暂停升级取消后的升率，以及取消 Lv0 首建时基准产率不变。取消后同钟读取不增产，旧零头在后续足够时间才兑现。

暂停和恢复均继续占用升级队列，也均停止该建筑产出，因此这两个动作无需另换产率。它们仍须保存 `load` 修改的玩家资源、待确认手动产出和其他建筑完成时的礼包标记，再保存城建。`CityPauseResumeSettlementPersistenceTest` 在任何后续 `list` 前直接读取副本仓储，验证版本精确增加一次及上述字段已持久化，再同钟重读防止重复入账。

客户端 `AppRoot.cancelBuild` 与服务端升级判定一致，`UPGRADING` 和 `PAUSED` 均允许取消。成功后沿服务端退款回执更新提示，并刷新城市、资源与红点。`AppRoot.test` 覆盖暂停态幂等请求和刷新，未加载状态及空闲建筑继续按原校验提示。

## 装备运行时入口与登录弹层

`verify-equip-runtime.mjs` 在导航前监听本次成功的 `GET /gift/popup`。生产登录先投递离线汇总，再发出礼包读取，因此探针先等待该回执并核对 `popup` 布尔字段。服务端要求弹出时，还须等真实 `giftPopup` 激活，才检查登录弹层。等待成功 HTTP 回执会接纳生产网络层在 5xx 后重试成功的读取，超时或无效业务回执仍保留为失败。

探针先检查真实 `OfflineReport`。弹层激活时先保存截图，经引擎命中核验的真实 pointer 点击“知道了”，等待弹层关闭并保存 `offline-report-exit.actual.json`。随后通过礼包自己的 `close` 玩家出口关闭已出现的礼包，核对命中及隐藏状态，保存 `gift-popup-read.actual.json` 与 `gift-popup-exit.actual.json`。礼包关闭会恢复此前抑制的有效引导帧，因此全部弹层退出后再调用已有引导隐藏工具。最后保存 `armory-pointer.actual.json`，点击武将行入口并等待装备页实际激活，才记录入口通过。

空装备账号的入口与空态可以单独验收。逐行对账、实际强化和灰键对照需要相应装备及资源状态，探针中的这些 SKIP 仍须列为未验证。同号自然取得装备、首次强化及精确扣费继续按各自真实回执验收。

真实强化后，装备探针重新读取同号 `/equip/instances`，再等待唯一活动装备面板的同 UID 灰键移除生产强化回调，随后检查真实 pointer 与零新增强化请求。强化前的实例列表不能证明强化后的资格。单次补验允许客户端正常连接自有同号 `/ws`，需结合实际运行 JAR 的入站分派、绑定日志、前后装备及资源和持久账本核对业务变化。原失败回执及其规则更正依据分别保留。

城市队列详情验收（#2704）随 `verify-city-zoom-runtime.mjs` 的真实城市阶段执行，新增 `queueDetailsEvidence`。四档视口核对生产数据的四行正文、真实顶栏入口与返回城内触摸、遮罩捕获、生产 city/list 刷新及弹窗和滚动位置保留。实际内容可滚动时验上下边界，内容完整适配时回执记 `NO_OVERFLOW`。Guide 结论以真实抑制标记和气泡本地状态为范围，完整可见层及截图排版另行验收。

城市教学入口的铭牌净区（#2705、#2706）由 `layoutNameplates` 在稳定舞台坐标中预留1至2.4倍的连续投影。默认主堡焦点的水平及垂直夹取各有至多一个切换阈值。阈值之间投影为仿射函数，求四条严格相交不等式的共同区间，避免只检查固定倍率漏掉双指缩放中间值。选位后拖缩和刷新继续复用本地锚点。四种实际比例的逻辑高度分别以R8安全区和零安全区复验。任意手动平移不作为默认焦点避让的保证范围。真实Cocos画面与触摸仍由本批新Web五相回执和截图判断。

城市横屏在安全区内容高度小于298时使用124高Guide，正文保持62高及既有字号，步数与44高动作键同行。完整未达成提示复用正文盒。资源教学、建造和研究入口采用96×34触摸盒，双缩放键横排，资源板只调整间距与内边距。教学入口依据实际HUD矩形选择位置，消息与第七项资源提示按同行控件的净宽排布。相关四套测试从`client`目录运行，保留项目的资源名称预加载入口。节点桩与几何回归覆盖320至600高、零及R8安全区，真实Cocos字形、低高度触摸及导航遮罩随新Web验收。

城市36个稳定格的显示位置与基座尺寸在表现层重新布景，主堡保持p33，前庭兵营与仓库分置。`buildingIconSize` 与投影和前庭回归共用尺寸真源。四种比例下完整Sprite分离与旧落位负控只证明主体盒边界，地形接地、高台长阶和城郭关系须随真实画面继续验收。

铭牌保留的可见面积由视口扣除实际HUD并集后计算，重叠HUD只扣一次。原本完全遮挡的铭牌不强保留遮挡面积。原始净面积大于零时，候选先避开HUD，再以视口裁剪面积核对保留下界，保留连续缩放教学避让与本地锚点。320高王庭旧算法在1.065倍回落压教学的负控已复现，修复后完整客户端1756项通过，真实绘制与触摸仍随本批新Web验证。

## G01 成熟容量严格实验

`G01MatureCapacityReachabilityIT` 固定 `mature-production-capacity-180-day-v1`。两种既有成熟策略在训练、狩猎和关卡派兵中，按当次生产 `ArmyListResp.troopCap` 取得有效兵力目标。声明的八百兵与 Lv40 目标、真实费用、伤兵和在途占用、八次训练写及每批上限、会话截止和其他策略对照均保留。原 G01 与 B09 各入口默认关闭此策略。

该独立入口要求完整一百八十日内至少一种成熟策略真实赢得其原 Lv40 目标。目标断言前记录 `matureMonsterGoal`，失败仍通过 `finally` 保存全部账号画像和 `completed=false`。七项显式 fixture 覆盖容量上升与回落、零容量、真实训练扣费与完成时刻、伤兵及在途、派兵口径、原对照和失败画像。

```bash
source scripts/env.sh
REVISION="$(git rev-parse HEAD)"
mvn -f server/pom.xml -pl game-web -am -Dtest=G01MatureCapacityReachabilityIT#recordsReachabilityThroughProductionServicesWithoutGrantingFixtureAssets -Dsurefire.failIfNoSpecifiedTests=false "-Dironoath.g01.revision=$REVISION" -Dironoath.g01.evidenceDir=D:/tmp/ironoath-g01-mature-capacity/timeline test
```

2026-12-08 的有效 RED 为七项断言失败，错误和跳过均零。GREEN 新增七项与全部一百二十五项 fixture 全过。严格入口实际运行一项并在原 Lv40 目标处失败。完整时间线二十三万四千三百五十三事件经独立逐行核验，两成熟策略最高均实际战胜 Lv9，胜数一百八十六与三百零九，末日生产容量和有效目标六百三十五与九百九十，可用兵均满容量。三次 Maven 退出为零、零、一，三次 sweeper 均真实等待退出零。证据位于 `D:/tmp/ironoath-g01-capacity-root-runprep-20261208-15/runs`，两台账 #2712 记录源码身份与独审。此结果保留有限策略的失败，后续实验须按真实战斗目标和养成来源继续定位。


G01 输入快照和 `finally` 摘要保存同一份 `worldMonsterTargetPreconditions`，分别列出地图公式上界、怪物目录封顶、密度和各策略目标。`actualTargetPresenceVerified=false` 保留实际种子目标及战斗观察的验证范围。512 世界合法坐标为0至511，中心256，切比雪夫最大距离256及环宽32给出自然等级上界9。WorldCore使用完整50级目录遍历全部262144格，固定种子实际生成5377怪及29个9级。原Lv40与180日严格目标和失败仍保留。

### 2026-12-08 门09与城市终验边界（#2717）

冻结源码 `7dee374f55aea72104af4280a8de0fb0c3067d24` 的完整门09实际退出0，4344服务端和1756客户端均零失败、错误及跳过，426份鲜XML；六次Maven及异步sweeper均收真实wait0，source MATCH、cleanupComplete=true。独审513 PASS、0 FAIL。结果位于 `D:/tmp/ironoath-final-gate-prep-20261208-09`，summary SHA256为 `d5bf22856abf1174c9a1a5a649e086a7a5ad585a04de449f77deff399b9bd3ad`。后续check实际0，新Web脚本0、Cocos原始36分列，340份文件绑定同一输入。

十runtime09实际exit2，753 PASS、0 FAIL、1 SKIP，十个子进程wait均0；装备内部入口跳过与关卡A8未执行仍为两项PARTIAL，只有八项完整scope。城市五相在自有city16/start2M/time100内存号实际全0，六次不同requestId取消恢复原建筑集合；全部自有Job退出、9853及9854释放、输入无漂移。证据在 `D:/tmp/ironoath-city-fivephase-final-20261208-09`。root七张新SHA截图目视只支持对应画面：缩小满城15类建筑可辨，聚焦视图外围裁切需缩放拖动；外围接地、林岩岸线、道路及高台长阶城郭仍未整体视觉通过。

HUD12首轮在320高导航背景点未得到Queue scrim回执，原exit1保留。只读派发诊断确认实际touch-start目标为GuideMask。城市生产接线当前只调用 `setBubbleSuppressed`，其契约会保留洞外遮罩，不能把未穿透当作Queue scrim已验。第七资源本地fixture另遇正常刷新替换，需保护新响应而非覆盖。36pointer21首轮实际16 PASS、1 FAIL、19未执行，Grid15选择窗及取消成功但节点观察器未收到事件；生产renderGrid会清理冒泡监听，须继续核验观察层。两首红均已清理自有进程及端口，未改变真实库或自然科研账号。完整门09及513独审不重复；修复新增前端缺陷后刷新相关前端验证，原微信原生、G01和B09严格失败及科研零预算边界保持。


### 2026-12-08 城市模态与引导的可见性边界（#2718）

城市Queue及资源教学有自有遮罩，GameBootstrap除面板气泡标记外以独立`cityModal`键调用`setOverlaySuppressed`，让出GuideMask真实触摸。发布值包含城市`activeInHierarchy`，`onDisable`总是重新发布，`onEnable`恢复保留教学的状态；隐藏城市不能把全局抑制带往其他页，关闭城市模态也不能解除礼包等其他overlay。销毁宿主的迟到回调不重画。新增headless只读声明与Cocos 3.8.7真实Node一致。

有效RED分别保留GuideMask首红及教学离城首红，GREEN的Guide与城市115项、完整客户端1758项均零失败跳过，三类型编译退出0。记录位于正式树`tmp/hud12-batch2717`。HUD第七行量具仅锁定本地panel读取，暂存期间到达的新panel，恢复原descriptor并回放最新生产响应；36格观察器使用capture，避免生产renderGrid清理冒泡监听时丢失观测。两修订均只在独立tmp副本，原失败目录不覆盖。浏览器阶段仍须绑定本格新源码与新Web，完成六档活动Guide真实scrim输入和离城回城生命周期、36格真实点击，并实看新SHA截图。36格主动隐藏Guide，不覆盖引导开启输入；旧完整门09、513独审、城市五相和十runtime不重复。科研零预算、strict失败、runtime两PARTIAL及地形整体视觉余项保留。

### 2026-12-08 新Web、活动Guide与36格真实输入终验（#2719）

前端冻结源码`188b1f8b0abd3adcac2673cce6ca1171fb9a9301`，Web构建脚本真实退出0，Cocos原始退出36另列，340文件。新冻结`tmp/frontend2718-candidate/inputs.json` SHA256为`dadc2088f7fe216e0a2182178b6d9c80ac2c48cbcdcae2f4fc1f38a7418b3b34`。服务端和契约相对7dee无差异，沿用旧门09的JAR与完整48配置，不把旧门结果冒称新前端全量门。

HUD在320、360、600高各零边距和R8 fixture六档实际159 PASS、0 FAIL、0 SKIP，活动Guide下Queue背景zoom与导航坐标均由真实scrim接收；HELD以真实Guide推进pointer和HTTP验证。教学离城、回城、关闭切换、教学与Queue并存及另一overlay保持，使用明确的生产方法生命周期fixture，不能冒称玩家导航pointer。消息及第七资源为局部view-model fixture且恢复最新响应；R8为Web安全区API fixture。运行与30组PNG/JSON在`tmp/hud12-final2718-run1`。

36格旧新Web首轮exit1为21 PASS、1 FAIL、14未执行，Grid20尚未发目标pointer。reach硬八轮在最后zoom2.4动作后立即退出；最后读取仍为2.2及y630.72，大于未改的安全上界612。量具副本改为从生产zoom min/max/step推导有限动作预算，并读回最终动作后的投影。第二轮真实exit0、36 PASS、FAIL和PREREQ及未执行均0；Grid20在zoom2.4及y606.24实际pointer选中并取消恢复。遮挡判据与真实pointer均保留，不能仅据verified或hitTest判断可点。玩法及未知POST0、埋点1。证据`tmp/city36-final2718-run2`；两首红目录保持。36格入口主动隐藏Guide，此结果不覆盖引导开启的输入。

两运行source/input无漂移，自有Job全部退出、9855至9858释放。30张HUD与18张格位图中12个唯一SHA均已实际查看，SHA及观察在各自`coordinator-visual-review.actual.json`。360高R8的资源不足消息与主城铭牌重叠；矮屏教学是滚动区裁切且页脚保留，不能声称全文同时可见。格位可点击也不能证明外围接地、林岩岸线、道路及高台长阶城郭整体视觉通过。这些视觉余项在本批普通推送后从新基线继续，candidate04只审纯投影，不覆盖新铭牌算法。旧门09、513独审、城市五相和十runtime不重跑，原八完整两PARTIAL、G01和B09 strict失败、科研零预算及原exit1保持，微信原生未验。

监督只读独审`C:/Users/Admin/Documents/Codex/2026-12-08/duo/work/iron-overlay-acceptance-audit.md`第6节复核159项、12次真实Queue scrim receiver、72个生产生命周期状态、340Web及48config绑定与清理，确认旧教学离页P1在已验范围修复。该审计已收口，复用且不重复派发或运行。

### 2026-12-08 reference登记裁口及真实缩放焦点（#2720）

reference原图按固定1000×625工作视图登记，`referenceSceneSize`将登记裁口按`projectSceneLayout(..., 'cover')`的同一比例投影。默认contain调用与贴图失败后的备用场景保持原契约。舞台和平移焦点均按真实原图尺寸夹取，因此矮屏在1倍仍可拖入被初始裁口遮住的地形，不以视口尺寸提前截断。

新增回归直接调用生产`referenceSceneSize`，包含320、360、443.6高横屏、900高和两档竖屏，核对36格在原图中的登记位置与缩放平移四边。真实`zoomTo`在放大拖边后缩到1倍时，原先仅夹舞台、未夹focus；RED05编译0且第一像素小拖断言实红。现在缩放同时经`setFocus`回收焦点，真实方法的缩小、小拖、再放大与双向边界均通过。该回归是生产方法headless fixture，尚不是浏览器pointer证据。

本格三编译0、74项focused和完整客户端1763项全部通过且0跳过，四源码输入前后SHA一致，原始首红、量具浮点与元组声明错误及所有实际退出保存在`tmp/candidate04-root2720`。新Web、受影响真实交互和新SHA画面待下一步验证，旧HUD159及36pointer36不代表此候选通过。只采用candidate04纯投影，结构总包仍REJECTED_VISUAL，不覆盖新铭牌算法或36格存档身份；接地、林岩岸线、道路长阶及360R8消息重叠仍在队列。

上一批11笔提交已普通推送master并双路读回`73f82e73241b26855c75b83e2548797d2cc4537c`。原push CI `47899906707`为GitHub unexpected error的startup_failure，0job且拒绝rerun；唯一恢复执行`47900154091`和`47900189799`当前仍queued、jobs为空，不能判为通过、代码失败或额度问题。证据在`tmp/batch2719-delivery`。旧完整门09、513独审及原城市五相和十runtime不重复；科研零预算、G01和B09严格目标失败及八完整两PARTIAL边界不变。

### 2026-12-08 04新Web验收与画面首红（#2721）

本次Web绑定`48726a60bd0b5cb0324add714ca25952162243b6`，真实脚本退出0、Cocos原始36单列、340文件，构建sourceMatch及owned清理真。新冻结`tmp/frontend2720-candidate/inputs.json` SHA256 `b4d065a929af3d1452797499870f0ece84cb0710b65d303f498f2310e7d8a6a1`，服务端契约相对上批无差异，复用门09已验JAR及48完整配置。

候选自身六档HUD159项和36格真实pointer全部通过，退出0，输入无漂移、自有进程及9855至9858释放。证据分别在`tmp/hud12-candidate2720-run1`和`tmp/city36-candidate2720-run1`。新SHA实际只看选定4张HUD和2张格位图，观察与SHA已存各目录`coordinator-visual-review.actual.json`，其余图未称实看。600高Guide遮住主堡右上楼体，360高R8的资源不足消息与主城铭牌叠字，视觉结论仍FAIL。新cover路径下默认framing和铭牌的HUD预测需实际setup到render回归与最窄修复；旧contain桩的技术通过不覆盖此画面。整体接地林岩岸线道路长阶仍待，旧完整门和已结束的旧HUD36不重复，微信原生未验。

### 2026-12-08 内城矮屏操作反馈与资源溢出提示（#2722）

紧凑布局从主城铭牌两侧选择消息槽。槽位按安全区、Guide、资源板、标题、状态及各类详情操作的实际盒计算。下排备用位置留在导航上方。资源溢出提示仅在与消息纵向相交时扣除消息宽度，必要时改到资源板和 Guide 之间。默认楼体取景按消息实际位于左侧还是右侧留间隔。

生产 render 和 showBlocked 的回归检查非空「资源不足」「另有 1 项资源未显示」，并核对有活动详情按钮时的可读宽度与遮挡。tmp/cover-hud2722 保留 360 高 R8 的原首红和 320 高补测首红，分别暴露铭牌交叠与 1px 溢出槽。隔离候选曾因 CRLF 使五处跨行负控锚点无法命中。恢复仓库规定的 LF 后 49 项全部通过。正式树三项 TypeScript 编译退出 0，76 项定向和 1765 项完整客户端单测全部通过，0 失败和 0 跳过，输入前后哈希一致。

同提交 Web 产物、冻结清单和实图验收随批次记录。600 高默认取景与缩放后调整镜头的真实 resize 分开验收。地形接地、林岩岸线、道路长阶和微信原生仍留在队列。

### 2026-12-08 内城短视口缩放和拖动后的反馈避让（#2723）

主城铭牌保护区使用当前舞台缩放、平移和铭牌锚点投影，覆盖暂停点与进度条。缩放、拖动以及生产反馈写入时复核消息槽。短横屏需要两个备用槽时，收紧选择栏的文字盒留白，并按原字号行高安排两条反馈。默认主堡取景用初始反馈槽，资源教学按钮更新图样时沿用当前尺寸。

369b515d 的冻结 Web 在 360→320 同页缩放重排后保留 1.8 倍及焦点，消息盒与铭牌保护区相交 6×22.25 px。另一个回归在 320 高 R8 拖动时使铭牌掠过原资源溢出槽，并核对空闲和升级中的实际动作。两条回归要求完整反馈文案、各至少 120 px 可读宽度、导航预留和当前操作栏净区。原浏览器失败与两条定向首红在 tmp/cover-hud2722 归档。三项编译退出 0，78 定向与 1767 完整客户端通过，失败和跳过均为 0。

本次提交绑定新 Web、冻结清单和浏览器画面。600 高连续镜头、外围地形及微信原生的验收仍在各自条目追踪。

### 2026-12-08 矮屏升级状态的实际字号（#2724）

8c340759 的浏览器验收在四档测量中记录 32 项通过、1 项失败。360→320 同页重排和 R8 实选后纵拖均通过，实际铭牌净区、两条非空反馈及动作位置满足判据。在同一视图注入生产未完成升级行后，140 px 的状态盒把「升级中 · 40% · 01分00秒」由 14 缩至 12。原帧、控件坐标和所有运行回执保存在 tmp/cover-hud2722/runtime-message8c34-01。

短横屏仅去掉状态段之间的空格，「升级中·40%·01分00秒」保留同一组状态、进度和倒计时。以 Chromium 和相同系统字栈在 14 px 测量，本项宽度从 155.03 降至 138.46 px。短横屏回归核对完整字符串、两条反馈、原镜头和四个升级中动作。新 SHA 的实际字号、截图与批次交付读回在验收后归档。

### 2026-12-09 Guide按城市当前可见几何避让（#2725）

CityPanelView.guideObstacleNodes()提供当前有效、可见且自身盒有面积的主城图标与铭牌、非空Message和ResourceOverflow、SelectedTitle和SelectedStatus以及活动详情按钮。GameBootstrap在buildGuideLayer中连接真实城市面板。Guide通过UITransform四角从世界坐标转入Guide-local，再把障碍几何纳入布局签名，使同视口镜头变化也会重排。默认槽没有实际相交时精确保留旧坐标；相交时从障碍边缘选净槽，优先12px间距，短屏空间不足时保护真实自身盒。direct600图标12px仍是独立严格断言。玩家相机、步骤判据、反馈恢复及layoutNameplates算法保持原样。

旧冻结Chromium连续320→360→600为16通过1失败，失败是Guide盖主城图标，作为原首红保留且不重跑。新增场景回归实际执行CityPanel到Bootstrap到Guide的生产路径：在HEAD场景源码叠加上三条均指定断言失败，当前源码三项TypeScript门exit0、81定向及1770完整client全过，0失败0跳过，五输入前后SHA一致。证据在tmp/cover-hud2722/guide2725-red01及guide2725-integrated01。替身验证覆盖同尺寸镜头变化、四角转换、R8非空反馈与活动动作，真实绘制和交互须由新提交Web、冻结输入及Chromium实图补验；微信原生和整体地形视觉仍未通过。

本格新提交a42dec8a83e302725c9dbd4d9bb49e9da0fe3e3f已构建340文件Web，wrapper与脚本退出0，Cocos原始36单列。冻结tmp/frontend2725-candidate/inputs.json的SHA256为7484f2cec4ec7308bea96724c3cd8dddebfab5768036c28c4320488dd69977ea，复用门09未变JAR及48配置。tmp/cover-hud2722/runtime-guide2725-a42d-01的Chromium验收26通过0失败0跳过、三阶段全部完成；连续镜头、同尺寸真实缩放与拖动刷新签名、direct600原位和12px、R8双反馈与选中说明及四活动升级动作、GuideNext仍未达成与反馈恢复均通过。输入前后相同，自有进程退出、9855/9856释放。本根实际查看15张新图中的7张并记录SHA和观察，余8图未称实看；R8安全区、七资源/资源不足和升级行是明确恢复的view-model/API夹具，微信原生不在此次证明范围。交付详见tmp/cover-hud2722/guide2725-delivery.actual.json。整体地形接地、林岩岸线、道路长阶视觉仍FAIL；G01/B09严格目标和科研零预算原边界不改。

### 2026-12-09 p55净草地落点与建造格位（#2726）

`CitySceneAnchors`把p55的显示落点从`(885,530)`移到`(780,500)`。服务端格位`(5,5)`、脚印54×28、所属区和道路身份保持。底图SHA256为`2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`，原图净草地范围为x1150到1250及y775到825。回归实际执行生产buildGrid、renderGrid、建造选择和已有实例绘制，在600与360高及1、1.5、2.4倍验证脚印留在净区，不能据此推断其余35格已通过。

`tmp/terrain2726/strict-red01`保留未修生产源码的87通过1失败0跳过及exit1；`green02`三项TypeScript检查退出0，focused88与完整客户端1771全部通过，0失败0跳过。四份输入哈希匹配源码提交`6bc41993dd28fcf57025c553b05aafeaf05625c7`。同SHA新Web脚本退出0、Cocos原始36分列、340文件，冻结`tmp/terrain2726/frozen-6bc41993/inputs.json`的SHA256为`761ba8a036a24fdbc1493e57f41f3f289b4552b1448178193f4d63c2f235e048`。

`tmp/terrain2726/web-6bc41993/browser04`为真实headless Chromium、隔离HTTP与WebSocket夹具，命令退出0。玩家鼠标拖动把p55带入视口，再经生产Cocos命中背书点击建造、地块、兵营选项与建后选中；请求仍为`configId=barracks,gridX=5,gridY=5`，建造和选中不改玩家调整后的镜头。同页1440×900到960×600及960×360继续真实拖动和选中，UITransform坐标转换得到实际绘制脚印原图边界x1156.608到1239.552及y778.496到821.504，均在净区。最小42px输入热区比地面椭圆高，不能用热区替代脚印。源码与Web输入无漂移，无页面、console、静态资源或意外外部请求错误。

首轮画布外点击、第二轮错误空Message断言、第三轮误把输入热区当脚印的量具失败均保留各自回执和截图。实际6张新图查看4张，证据和观察见`tmp/terrain2726/visual-review.actual.json`。只有p55脚面净区通过；360高调整镜头中的铭牌被选择栏遮挡、建后保留金色选地提示，以及其它地块接地、林岩岸线与道路长阶仍未通过。隔离夹具不证明真实服务端或微信原生；旧门09、513独审、check、城市五相、十runtime不重跑，科研剩余0、G01与B09严格目标失败及runtime八完整两PARTIAL一SKIP的原边界继续保留。详情、输入哈希和命令退出码在`tmp/terrain2726/delivery.actual.json`。

### #2727 东营p45避开斜路岩树，存档格位不变

冻结原图`city-base-v2.png`的SHA256仍为`2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`。p45旧显示落点`(910,460)`的生产UITransform脚印映射到原图x1354.752至1440.768、y717.056至760.064，压住东侧道路及岩树。只将CitySceneAnchors中的p45重标为`(760,350)`，落到p14与p25之间净草地；服务器`gridX=5,gridY=4`、military区、56乘28脚印和道路标识不变。画面换位不改账号或存档，也不改玩家相机与铭牌算法。

`tmp/terrain2727/red.actual.json`保留未修生产源码的88过1败0跳及exit1。回归执行真实buildGrid和节点坐标转换，在600和360高、zoom1、1.5和2.4核完整脚印在原图x1110至1225、y522至598草地内；补建造回调仍5,4、已有实例显示选择仍5,4。修后三项TypeScript均exit0、focused89和完整client1772全部通过，0失败0跳过，四输入无漂移，详见`tmp/terrain2727/integrated01/result.actual.json`。

本格实现提交后继续新SHA Web、冻结、真实Chromium新图与指针建造和选中，未验不能由headless通过替代。#2726的e530beff已推，既有CI48309545595与48309545273含verify/probes在本次只读回执中均completed/success，回执`tmp/terrain2726/ci-terminal.actual.json`；不dispatch/rerun。整体接地林岩岸线道路长阶、微信原生、strict G01/B09及runtime partial/skip和科研剩0边界不变。

本格源码提交`4b08d667629e31025f6c840f90e8e5b05e5567a7`的340文件新Web脚本exit0、Cocos原始36与missing0分列，冻结`tmp/terrain2727/frozen-4b08d667/inputs.json`的SHA256为`e63ab02a75ff9e69edfd17decb27bbbeb1ee243fcf242cbafc498543d8f423d1`。`tmp/terrain2727/web-4b08d667/browser02`真实Chromium exit0，真实鼠标拖动后建造和选中仍发送`barracks,gridX=5,gridY=4`，同页1440×900到960×600及960×360保留玩家相机。实际UITransform脚印映射原图x1124.352至1210.368、y548.096至591.104，位于既定草地区；页面、console、静态请求和意外外发错误均0，源码及Web无漂移。12张图实看7张，另看原图生产脚印4倍局部。browser01的360高遮挡图保留，不当视觉通过；browser02经真实拖动后的局部脚面与完整铭牌可见。仅p45局部接地通过，金色选地提示生命周期、其它地形与微信原生仍未验。HTTP/WS为隔离fixture；预览端口60317、49924已释放可重绑，browser在finally请求close但未独立核所有子PID。详细命令、输入和截图在`tmp/terrain2727/delivery.actual.json`，普通批推与本次自动CI终态继续读回。

### #2728 东北p05从岩树带退到净草地

p05的旧显示落点`(860,235)`完整脚印在冻结原图x1277.952至1363.968、y371.456至414.464，压东北树根和岩石。只将CitySceneAnchors显示坐标改为`(700,490)`，服务端`gridX=5,gridY=0`、suburb区、56乘28脚印及道路身份不变。数个候选含道路或林岩已被原图局部检查否决，最终草地范围固定为x1020至1125、y755至812，底图SHA256仍为`2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`。

回归实际调用生产buildGrid和节点坐标换算，在未修锚点90项89通过1失败0跳过、exit1；修后三项TypeScript门exit0、focused90及完整client1773全过0失败0跳过，四输入无漂移。在600和360高及zoom1、1.5、2.4核整个脚印留在净区、不与其它35格脚印重叠；建造请求和已有实例选中仍5,0，图标落脚和格位原点一致。证据为`tmp/terrain2728/red.actual.json`和`integrated01/result.actual.json`。新提交Web、冻结及真实Chromium截图和指针交互仍待，不以替身验证代表微信原生或整体地形。strict G01/B09、runtime partial/skip和科研零预算边界保留。

本格源码`215a0f398bb07497459e9dd59dd8d1c8c9b55ac6`已新构建340文件Web，脚本exit0、Cocos原始36和missing0分列，冻结`tmp/terrain2728/frozen-215a0f39/inputs.json`的SHA256为`ace0d0eb91dd08a10ca8b77e36346c94dfc44f10b5fd1a2b0b1fef70d95b3466`。真实Chromium `web-215a0f39/browser01` exit0，真实指针拖动建造选中请求仍`barracks,gridX=5,gridY=0`且建造和选中不改相机；同页1440×900到960×600和960×360的生产UITransform脚印原图x1032.192至1118.208、y763.136至806.144位于锁定草地区。6图实看4图，360高脚面和完整铭牌在HUD上方可见；金色选地提示残留保留未修。源码及Web无漂移，console、页面及静态和意外外部请求错误均0。隔离HTTP/WS不证明真实后端或微信，browser finally close但未独立核所有子PID，预览端口已可重绑。只有p05局部接地通过，整体地形及其它严格/runtime边界仍未通过；命令、输入与图证详见`tmp/terrain2728/delivery.actual.json`，继续普通批推和本SHA自动CI终态读取。

### #2729 选地提示的生命周期与公共错误反馈

真实215a0f39的600高图在建造兵营后仍残留金色“请选择一块空地”。原因是退出buildMode只复原选择栏，没有清理Message。CityPanel现在只给本次选地指令标记归属，在选中地块打开选择器、取消、点回建筑、回主堡及attach退出阶段时清除该指令；showMessage接收任何新反馈时撤销归属，因此showBlocked的资源不足或即使相同文本的外部警告都不会被清空。不改玩家相机、错误公共通路、Guide判据或layoutNameplates。

`tmp/terrain2729/red.actual.json`保留未修事件92项91过1败0跳exit1，唯一失败为地块选择后仍显示过时指令。修后三项TypeScript检查退出0、focused92及完整client1775全过0失败0跳，四输入无漂移。回归覆盖确认、取消、关闭选择器、回建筑和attach，保留真实反馈文案与警告颜色。新SHA Web、冻结与真实Chromium点击确认取消和非空资源不足回执仍待，不以空Message替代错误反馈验收；局部地形及原生微信、严格/runtime目标与科研零预算边界保持。 状态追注：提交时的待验项现已由browser01完成，浏览器报告绑定6024e419、exit0、输入无漂移，五张截图实看；“资源不足”非空错误反馈保留。证据与限制见tmp/terrain2729/delivery.actual.json。


### #2729 选地提示与资源错误反馈的Web验收

新SHA `6024e4190fd0003a35ad22798a48d93027175877` 的340文件Web已冻结；浏览器复用回执 `tmp/terrain2729/web-6024e419/browser01/browser-report.actual.json`，Playwright Chromium真实鼠标交互exit0。建造选择后提示清除；取消选地/关闭选择器后不留金色指令；实际走客户端错误反馈通路的非空“资源不足”保持橙红色。1440×900、960×600和960×360均执行场景，实看5张新截图。HTTP/WS响应来自隔离内存fixture，无真实服务端、玩家数据或微信依据；完整命令、输入及图像哈希见 `tmp/terrain2729/delivery.actual.json`。

### #2730 东坡p25完整脚印避开灌木

生产锚点p25对应服务器格位`(5,2)`。当前底图中旧显示落点`(840,385)`的完整脚印为原图x1245.696至1334.784、y601.856至644.864，下缘压东坡灌木。仅将显示Y上移到350，保留格位、suburb区、58乘28脚印、道路身份、玩家镜头和layoutNameplates算法。净草地合同固定为原图x1238至1345及y540至598，底图SHA256仍为`2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`。p53与candidate04离线固定城门的关系没有当前生产合同，故该候选已拒绝；早期未登记裁图与p52简写不作验收依据。

新增回归实际执行buildGrid及UITransform四角转换，旧源码编译0、focused93项92过1败0跳exit1；最小修复后三TypeScript门0、focused93及完整client1776全部通过，失败和跳过均0、四输入无漂移。600与360高及zoom1、1.5、2.4核脚印留在净草地、不重叠其余35格，建造实际回调与已有实例选择仍5,2，过程不改变玩家镜头。首红与原日志见`tmp/terrain2730/red.actual.json`和`red01/result.actual.json`，GREEN见`green01/result.actual.json`。新SHA Web冻结、Chromium真实指针和新截图仍待；仅此局部脚印，不推广到整体地形或原生微信，strict/runtime/PARTIAL和科研零预算边界保持。

新SHA Web与真实Chromium交付：交付补注：源码9bf463b91bf68b5f15068eb29502ff71316cc116新Web340文件，构建exit0、CocosRaw36和missing0分列，冻结inputs SHA256 896edb156da30a435cecf04a2f38c05395e864aac2bcc89957e8e0ba32fda428。browser01真实Chromium首轮exit0，真实拖动建造选中请求仍barracks及5,2，相机在建造选中间保持；1440乘900、960乘600、960乘360的UITransform四角原图x1245.696至1334.784及y548.096至591.104在锁定净草地区。6张图实看4张，360高经真实拖动脚面及完整铭牌可见，选地金色提示未残留。源码及冻结340文件SHA读回一致无漂移，页面console及静态与意外外发错误0。仅p25局部通过，整体视觉FAIL、微信NO_RUN与strict/runtime及科研零预算保持；HTTP和WS是隔离内存fixture，非真实后端。预览51724已可重绑，未见匹配runner，未独立核全Chromium子PID。交付tmp/terrain2730/delivery.actual.json及visual-review.actual.json；普通批推与本次自动CI随后读回。

### #2731 东北p03完整脚印离开斜路

p03对应服务器格位`(3,0)`，旧显示`(815,465)`的完整脚印在原图x1208.832至1294.848、y724.736至767.744，上缘压东北斜路。初候选`(815,500)`与p55脚印相交，生产修改前已拒绝。最终仅将显示落点改为`(840,500)`，保留suburb区、56乘28脚印、道路身份、服务器格位、玩家镜头和layoutNameplates算法。冻结原图SHA256为`2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`，净区原图x1240至1340、y773至825。

真实生产buildGrid与UITransform四角回归先编译0、focused94项93过1败0跳exit1，首红red01及最终净区red02均保留。修后三项TypeScript门0、focused94及完整client1777全过0失败0跳，四输入无漂移；600与360高和三zoom核完整脚印净区、其它35脚印无重叠，真实建造回调及已有实例选择仍3,0且镜头保持。证据`tmp/terrain2731/red.actual.json`及`green01/result.actual.json`。新SHA Web冻结与Chromium实图和真实指针仍待；仅此脚印局部，不推广邻接满城楼体或整体地形与微信原生，strict/runtime/PARTIAL及科研零预算边界保持。

本格交付补注：补注：源码188fbbe4的新Web脚本0、CocosRaw36及missing0，340文件冻结清单SHA256 fa74f3489258eff316729728aaadcf7dcb3e7c6d83aa6e32b19b9425800fc52f。复用browser01 exit0，真实鼠标拖动后建造和选中请求仍barracks/3,0、镜头保持；1440乘900、960乘600、960乘360的真实四角脚印原图x1247.232至1333.248/y778.496至821.504在既定草地。6张新图实看4张并看2精确局部；600高脚面与完整铭牌可见，360高文字可读但铭牌下边框被SelectionBar遮住，完整铭牌净距不判通过。HTTP与WS隔离内存fixture非真后端或微信，源码和340文件逐SHA无漂移，页面/console/静态及意外外发错误0；预览62535实际重绑成功，未独立核所有Chromium子PID。证据tmp/terrain2731/delivery.actual.json和visual-review.actual.json；整体视觉FAIL、微信NO_RUN、strict/runtime与科研零预算边界保持。

### 2026-12-10 CityStage全地形拖动命中范围（#2732）

城市 reference 背景加载成功时，CityStage 的 `UITransform` 触摸范围必须与完整地形贴图的 `terrainWidth × terrainHeight` 一致。视口小于地形是有意允许滚动的场景；只按Canvas/可见尺寸设框会令屏外区域虽可见、却无法从该点继续拖动。此处只更新命中框，玩家镜头、初始取景与铭牌排布算法不受影响；参考资源缺失的回退路径保持原契约。

#2732回归实际运行生产 `buildBackground` 和触摸事件：未修源码95项94过1败0跳exit1；修复后三项TypeScript门0，focused95及完整client1778全过0失败0跳。新提交Web冻结340文件，真实Chromium在960×360从旧框外可见草地开始拖动，再建造`barracks`且请求格位仍3,0；1440×900及960×600图也实看。拖动前1.75px左右的铭牌/活动详情框相交和拖动后24.25px间距分别记录，不据此宣称整体城市布局通过。证据与截图哈希见 `tmp/terrain2732/delivery.actual.json` 和 `tmp/terrain2732/visual-review.actual.json`。六项适用文档门在最后补注后复跑6/6 exit0，回执 `tmp/terrain2732/docs-gates-final/result.actual.json`。HTTP/WS为内存fixture，因此真实后端和微信原生仍未验。

### #2733 p02北坡基座避开石径

生产`buildGrid`中p02对应服务器格位`(2,0)`。旧显示`(340,240)`的四角映射到底图原像素x479.232至565.248、y379.136至422.144，确与已实看的北坡石径x498至510、y398至410相交。最终只把显示落点改为`(380,298)`，稳定id、suburb区、56乘28脚印和道路身份保持。冻结底图SHA256为`2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`，最终草地合同为原图x536至632、y465至516。初候选380,320导致十五建筑默认可见铭牌数量下降，按未改判据拒绝；现有layoutNameplates与相机不变。

回归真实执行生产层级与UITransform四角转换，600和360高各三种zoom核新脚印x540.672至626.688、y468.224至511.232及其它35格零重叠，建造与已有建筑选择仍2,0、玩家镜头保持。最终未修RED为96项95过1败0跳、exit1；修后三项TypeScript门exit0、focused96及完整client1779全过0失败0跳，源码输入无漂移。十五建筑四档铭牌与移除避让的反例保持原规则并通过。详情`tmp/terrain2733/p02-red-green.actual.json`；独立p03的1.75 UI铭牌遮挡首红仍在red01，不作为地形证据。

新SHA Web冻结、真实Chromium指针及截图实看继续验收；本格局部门绿不代表整体视觉。本格仅p02局部；整体地形FAIL及candidate04 REJECTED_VISUAL、微信原生NO_RUN、strict G01与B09 FAIL、runtime八完整两PARTIAL一SKIP且exit2、科研预算0保持。p03铭牌1.75 UI遮挡首红仍保留，未随本格修复；不改玩家镜头或layoutNameplates，不重跑旧门。

交付补注：源码3358a8e463fc16a91e580225c1c48bdf0e140120的新Web脚本exit0、CocosRaw36及missing0分列，冻结340文件清单SHA256 bd3ab3d9f92abcbed6579b3095dce7db4903186df963efcbf54988208c3d2d41。真实Chromium browser01 exit0，1440乘900到960乘600及960乘360真实鼠标拖动建造选中请求仍barracks及2,0，建造与选择不改玩家镜头；实际UITransform完整脚印原图x540.672至626.688及y468.224至511.232在锁定草地。6张新图实看4张，p02脚面与铭牌可读；360高玩家拖动后主堡塔顶裁切保留，不称整城通过。源码、冻结340文件及截图逐SHA一致无漂移，页面console静态与意外外发错误0。HTTP和WS仅隔离内存fixture，无真后端/微信依据；预览56636实际重绑成功，finally close但未独立核全Chromium子PID。p03的1.75 UI遮挡首红、整体视觉FAIL、微信NO_RUN、strict G01/B09与runtime partial及科研0边界不变；证据tmp/terrain2733/p02-delivery.actual.json与p02-visual-review.actual.json；普通批推及自动CI终态随后读回。

### 2026-12-11 p03矮屏铭牌与活动详情栏（#2734）

960×360的玩家调整镜头中，p03建筑被选中时铭牌与活动`SelectionBar`实际四角相交约1.75 UI，首红保留在`tmp/terrain2733/red01`和`p03-red04`。`CityPanelView`只在已选建筑与当前活动HUD有真实相交时临时移动铭牌；每次网格布局前先恢复保存的`layoutNameplates`锚点，再按当前镜头重算。无相交时锚点保持不变，切换选中后旧项恢复；不改玩家相机或既有`layoutNameplates`算法。

当前headless、testcheck、compile三项TypeScript门退出0；名称过滤的64项focused运行是3通过、61按pattern跳过，不能按全量64通过解释；完整客户端为1780/1780通过、0失败、0跳过。回执`tmp/terrain2733/p03-verify07.actual.json`。本段写入时新SHA Web、冻结输入和Chromium图像/真实点击仍待验；局部回归不代表整体地形、真实后端或微信原生验收。candidate04整体视觉REJECTED_VISUAL，微信NO_RUN、strict G01/B09失败、runtime八完整两PARTIAL一SKIP且exit2及科研预算0均保留。

交付补注（2026-12-11）：#2734源码提交`684e5d4962ca1278506c596526c90e83877e1047`的Web脚本exit0，Cocos原始exit36、缺失/无效资源0；冻结340文件，输入清单SHA256 `1b856889d73a3c4090df8452d398db2d55e052adec0f8cbbb30479de4ededba6`，Web manifest SHA256 `e8e97b180ac04d01c1f2cc7e2387b444b0a63ca410e35d5a13ee4114e513fbb4`。Chromium browser02 exit0，源码输入前后无漂移；真实鼠标选择Grid-3后铭牌与活动SelectionBar净距47.5 UI，暂停成功并显示“已暂停”和恢复按钮，960×600对照净距286 UI。选择与暂停期间保留zoom 1.5、focus(160,-182.667)、stage(-240,274)；视口改为960×600后相机按窗口重新适配。四张新图已实看并逐SHA256核对，页面、console、请求异常均0，完整交付回执`tmp/terrain2733/p03-delivery.actual.json`，视觉记录`tmp/terrain2733/p03-visual-review.actual.json`。HTTP/WS仅隔离Playwright内存fixture，未触达真实后端、玩家数据或微信原生；浏览器/预览关闭均resolved且端口重绑通过，但未独立清点全部Chromium子PID。p02的48613972481与48613972521仅绑定SHA `5336082301c5132384ef4951293e55fc228997bf`并均成功，不能作为p03 SHA的CI；本次按当前指示不推送。

### 2026-12-11 p15东岩采石带脚印接地（#2735）

生产锚点p15对应服务端格位`(5,1)`，稳定id为`p15`，保持`suburb`区、58×28脚印和“东岩采石”道路身份。未修源码的生产`buildGrid`/UITransform四角首红为x1291.776至1380.864、y486.656至529.664，与底图东侧岩树带相交；底图SHA256为`2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`。仅把显示落点从`(870,310)`移到`(700,420)`，不改服务端格位、玩家相机或`layoutNameplates`。

首红compile exit0、focused 98项97过1败0跳，证据`tmp/terrain2734/red.actual.json`；修后三项TypeScript门exit0、focused 98/98、完整client 1781/1781，0失败0跳，证据`tmp/terrain2734/integrated01.result.actual.json`。源码提交为`b40097b56f008a8fe88213bd21a44fc59e774404`。

新SHA Web脚本exit0、Cocos原始exit36、missing/invalid=0；冻结340文件，manifest SHA256 `711234222429dc4cc3dda9a305f288da770a766a3ff8da7082535bef73826128`，输入清单SHA256 `b5c955a82e274f3fc469d80dd88e4b7dde62002c1323851a04625ee53a900ddf`。Chromium browser07 exit0，真实鼠标拖动后建造/选中请求`barracks/(5,1)`，1440×900、960×600、960×360均完成；生产脚印实测x1030.656至1119.744、y655.616至698.624，在锁定岩树带内侧草地区。输入无漂移，页面、console、静态和意外API错误均0；实看`p15-after-build.png`、`p15-after-build-detail.png`、`p15-after-build-960x600.png`、`p15-after-build-960x360.png`。完整回执`tmp/terrain2734/web-b40097b5/browser07/browser-report.actual.json`。

本格只证明p15局部地形和隔离HTTP/WS fixture交互；fixture未连接真实后端、玩家数据或微信原生。整体地形视觉/candidate04仍FAIL/REJECTED_VISUAL，微信NO_RUN，strict G01/B09 FAIL，runtime八完整两PARTIAL一SKIP且exit2，科研预算0；这些边界不因本格局部通过改变。


订正#2735（2026-12-11）：原落点(700,420)只避开东侧岩树带，生产脚印y655.616至698.624并未落入此前声明的草地槽y550至615，因此撤销“脚印接地通过”；精确四角与底图关系见#2736输入。

### 2026-12-11 #2736 p15草地与选中铭牌反馈净空

生产`buildGrid`/`UITransform`回归确认(700,420)越出草地判据；仅将p15显示锚点改为(700,360)，保留服务器格位(5,1)、suburb、58×28脚印及东岩采石道路。六种视口/缩放组合脚印原图均为x1030.656至1119.744、y563.456至606.464，重看像素放大图位于草地内。未改玩家相机和`layoutNameplates`。

选中铭牌新增垂直重叠判定，并只把有实际文字的Message、展开的非空ResourceOverflow当作活动障碍。原生产首红red01含两处失败；green02曾100/100但关闭Message节点，不能覆盖真实空消息条件；保持Message活动的red02为99/100、1失败，证明空字符串占用的UI框仍造成误移。修复后headless、testcheck、compile三项TypeScript门均exit0，focused 100/100、完整client 1783/1783，0失败0跳过，四输入无漂移，详见`tmp/terrain2736/green03/result.actual.json`。

p02 CI再次只读回读于`tmp/terrain2736/p02-ci-readback/result.actual.json`：48613972481与48613972521仍绑定5336082301c5132384ef4951293e55fc228997bf且completed/success；verify日志55038587字节、SHA256 `01e35e4b66877894312194d6e91165aa03d0744ae81395130b0817e1ac4ebd65`，与上次归档读数相同。Full build and tests已于2026-12-10T19:31:22Z完成，最后日志事件19:33:55Z，gh run watch退出0且无活跃gh进程；终态归档文件不再增长是预期结果，非停滞。未cancel/rerun/dispatch/push。新SHA Web、Chromium截图与交互仍待；整体地形/candidate04 FAIL、微信NO_RUN、strict G01/B09 FAIL、runtime八完整两PARTIAL一SKIP且exit2、科研预算0边界不变。

交付补注（2026-12-11，源码/验收输入 SHA `2009362896c6fe20129becb848b5ce19e4d07273`）：Web 脚本 exit 0，Cocos raw exit 36、missing/invalid 0；冻结 340 文件、7,579,233 bytes，manifest SHA256 `6bc8fd3a53f6264695651218f3ee5f99271ca5dea1ba18e50717536e0d26339e`，输入清单 SHA256 `2232cedb112890ddcbcd9dc6cee4bc32a9dff4f1be46d468fbcf2c7f84a84481`。browser03 真实 Chromium exit 0，1440×900、960×600、960×360 均完成真实指针拖动、建造与选中；请求仍为 `barracks/(5,1)`，生产 `buildGrid` 四角一致为原图 x1030.656–1119.744、y563.456–606.464，相机建造前后保持。页面、console、静态请求和意外 API 错误均为 0；源码/Web 无漂移。五张图已实看，视觉记录 `tmp/terrain2736/visual-review.actual.json`。

保留 browser01 等待量具失败（屏上已经显示“木材不足”）和 browser02 将 Node 当 UITransform 的 harness 失败；均无产品源码改动。失败反馈来自隔离 HTTP/WS fixture 的 code 19001；fixture 木材余额仍为 50000，故只验真实非空 UI 文本渲染，不证明服务端资源判定。ResourceOverflow 压力行是合成输入，非真实服务端响应；浏览器 finally 等待关闭，但 Chromium 子 PID 未独立盘点。p02 两条既有 CI 最新只读回读为 run 48613972481、48613972521 success，均绑定旧 SHA `5336082301c5132384ef4951293e55fc228997bf`，不适用于本地 #2736 SHA。run 48613972521 于 2026-12-10T19:34:51Z 自然终态；最终归档日志 SHA、增长读数与 watcher 状态见 `tmp/terrain2736/p02-ci-readback/result.actual.json`。因此此前“新 SHA Web、Chromium仍待”只代表当时状态，现已完成本地验收，本回合不推送或操作 CI。

### 2026-12-11 #2737 p20西营外场脚印避开树冠和小径

源码提交 `273d2a448086aa15b2cd9c1ca813a6719a0d0ce2` 仅把服务器格位 `(0,2)` 的显示锚点从 `(110,390)` 移至 `(300,420)`，保留 p20、military、60×30 脚印、西营外场道路身份、玩家相机和 `layoutNameplates`。未修生产 `buildGrid` 的完整 UITransform 四角落在原图 x122.88–215.04、y608–654.08，覆盖树冠/小径；有效首红为 focused 101 项中 100 PASS / 1 FAIL / 0 SKIP、exit1，编译 exit0。回归绑定底图 SHA256 `2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`，六个高度/缩放组合锁定净草框 x410–512、y650–702，检查与其余 35 格无重叠、建造和选中保持 `(0,2)`。

实际命令 `python -B -X utf8 tmp/terrain2737/verify-client.py --name green04 --all` exit0：headless、testcheck、compile 三 TypeScript 门均 exit0；focused 101/101、完整 client 1784/1784，均 0 FAIL / 0 SKIP、inputDrift=false。首红与最终输入证据分别在 `tmp/terrain2737/red01/result.actual.json`、`green04/result.actual.json`、`final-input-check.actual.json`。

新 SHA 使用 Git Bash 和 Node20 执行 `env -u ELECTRON_RUN_AS_NODE bash scripts/build-webmobile.sh`：脚本 exit0、Cocos raw36、missing/invalid0。冻结 `tmp/terrain2737/frozen-273d2a44/web` 共 340 文件，manifest SHA256 `8504d3715dfd8349ccc516da72999c5025cf625d1c285c4adfcf18adc7f4e2d4`；最终 `inputs.json` 文件实际 SHA256 为 `a43c76b9321b3ea2532c6876024d38109c020ab96a588f6bc4bde3bf379bee5e`，区别于冻结回执写文件前的结构摘要字段。所有冻结文件、四项源码输入与七张截图均重新核对哈希且无漂移。

`tmp/terrain2737/verify-web2737.mjs` 的 browser02 exit0；真实无头 Chromium 在 1440×900 → 960×600 → 960×360 执行鼠标拖动、资源不足反馈、重试建造和选中。请求保持 `barracks/(0,2)`，标题“兵营 Lv1”，建造后 Message 清空；拖动后相机 zoom1.5、focus(-160,-83.55555555555554)、stage(240,125.33333333333331)、viewAdjusted=true，建造前后完全一致。生产完整脚印原图为 x414.72–506.88、y654.08–700.16，iconFoot=tileFoot；页面/console/失败请求/意外外发为0。五张图实看，局部脚面和铭牌清晰；主堡在保留的玩家镜头下顶部裁切或离屏，不能称整城视觉通过。回执 `tmp/terrain2737/web-273d2a44/browser02/browser-report.actual.json`、`visual-review.actual.json`、`delivery.actual.json`。

保留 browser01 量具把节点误写 Grid-13 的失败；正确生产节点 Grid-12，未因该失败改产品。资源不足来自隔离 HTTP/WS fixture 的 code19001，木材余额仍50000，只证明非空“木材不足”反馈渲染；ResourceOverflow 为合成压力输入，不证明真实服务端经济。runner finally 等待 browser.close；预览61448端口已实际重新bind，未独立盘点全部Chromium子PID。p02 CI两run 48613972481/48613972521已自然completed/success，最后job事件2026-12-10T19:33:55.3851964Z，run终态19:34:51Z；只绑定旧SHA `5336082301c5132384ef4951293e55fc228997bf`，不覆盖本地#2734至#2737。历史增长与归档证据复用 `tmp/terrain2736/p02-ci-readback/result.actual.json`，不再watch、不cancel/rerun/dispatch/push。

p03的1.75 UI首红保留为历史证据，#2734局部避让已完成本地Web/Chromium验收，不能继续标成当前未修复。项目级整体地形/candidate04仍FAIL/REJECTED_VISUAL；微信原生NO_RUN、G01严格Lv40/180日与B09七日30关三星FAIL、runtime八完整两PARTIAL一SKIP/exit2、科研预算0保持。当前本地交付不推送，不重复旧封存门或已终态CI，Goal保持active且未完成。

### 2026-12-11 #2738 p52完整基座离开前景树冠

生产 `buildGrid` / CityGrid→stage / UITransform 四角确认服务器 `(2,5)`、稳定 id p52 的旧显示 `(695,530)` 落在底图原图 x1026.048–1108.992、y824.576–867.584，完整脚印覆盖前景树冠。只将显示落点改为 `(365,422)`，保留 military、54×28 脚印、门东营道道路身份、服务器格位、玩家相机和 `layoutNameplates`。底图 SHA256 `2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf` 不变；本格净草框固定原图 x515–607、y655–706，候选已看 `tmp/terrain2738/p52-365-422-proposal-scale5.png`。不采用缺乏生产合同的 candidate04 离线固定城门 p53，也不改底图。

实际首红 `python -B -X utf8 tmp/terrain2738/verify-client.py --name red01`：编译0、focused102项101 PASS / 1 FAIL / 0 SKIP、exit1，唯一失败是上述树冠脚印。最小修复后同用例 `--name green01 --all` exit0：TypeScript headless/testcheck/compile各0、focused102/102、完整client1785/1785，0 FAIL / 0 SKIP、inputDrift=false。回归覆盖600/360高与zoom1/1.5/2.4完整四角、与另外35脚印无相交、建造回调/实例选择仍 `(2,5)`、玩家相机保持；原有铭牌断言未改。证据 `tmp/terrain2738/scene-contract.actual.json`、`red01/result.actual.json`、`green01/result.actual.json`。

诊断枚举只执行生产几何，1测量通过/68按pattern跳过不能当验收；临时测试已按快照原字节撤掉，随后才增加正式回归。错误标注图 `p52-production-current-footprint-scale5.png` 的图框转换有误，改看明确命名的 `p52-production-current-footprint-scale5-corrected.png`，两文件均保留，未覆盖首错。当前记录时新SHA Web、冻结、Chromium真图与真实指针仍待；单测与源图不替代该层。

保留整体地形/candidate04 FAIL/REJECTED_VISUAL、微信原生NO_RUN、严格G01 Lv40/180日及B09七日30关三星FAIL、runtime八完整两PARTIAL一SKIP/exit2、科研预算0；p03历史首红保留但#2734局部已验。p02既有CI两run成功只适用于旧SHA53360823，本批不push、不cancel/rerun/dispatch或重跑旧封存门，Goal active且未完成。

本格交付补注：源码 SHA `57c9b717033d69c4d38c5d6e3a3552227ba396d9` 的新 Web 脚本 exit0、Cocos raw36、missing/invalid0；冻结 `tmp/terrain2738/frozen-57c9b717/web` 共340文件，manifest SHA256 `10a7de6e4e7f906bdea84a751b6195599a1686681724047e381adb0ba825e595`，最终 `inputs.json` 文件 SHA256 `8a4674a1f8f739219f99da5be551dd23c3d1fb853f36edcbab065a7b9677b919`。四项源码输入、完整冻结文件和七图SHA均重核一致。`tmp/terrain2738/verify-web2738.mjs` browser02 exit0：1440×900 → 960×600 → 960×360 真实指针拖动、非空“木材不足”反馈、重试、建造和选中，真实请求 `barracks/(2,5)`；生产完整四角一致 x519.168–602.112、y658.688–701.696，iconFoot=tileFoot。建造前后 zoom1.5、focus(-160,-85.33333333333334)、stage(240,128)、viewAdjusted=true完全一致；页面/console/请求异常全0，建后Message清空。五张图已实看，兵营脚面在草地、600和360高铭牌可读；主堡顶部裁切或离屏，不作为整体视觉通过。

browser01 的实际请求/存档已为 `(2,5)`，失败原因是量具末尾残留 p20 的 `(0,2)` 预期；只纠正两条外置量具断言后重验同一冻结输入，未改产品，失败回执保留。资源不足来自内存fixture code19001且木材余额仍50000，ResourceOverflow是合成压力输入，均不证明真实服务端经济；无真实后端/玩家库/微信。runner finally等待browser/preview关闭，49492和58012两预览端口均实际重新bind成功，未独立盘点全部Chromium子PID。完整回执 `tmp/terrain2738/delivery.actual.json`、`visual-review.actual.json`、`final-input-check.actual.json`。上述新Web/Chromium待验是历史状态，现已本地验收；本批不push、不操作已封存CI，其余项目级FAIL/NO_RUN/PARTIAL/预算边界不变。

### 2026-12-11 #2739 有界候选拒绝与 p02 CI 等待关闭

既有 p02 run 48613972521 已自然 completed/success，绑定旧 SHA `5336082301c5132384ef4951293e55fc228997bf`；verify 于2026-12-10T19:34:03Z、probes 于19:34:50Z成功结束，run updatedAt 为19:34:51Z。Full build/tests 1779/1779、Static gates 摘要603 pass/0 fail、国家链路75/0只属于该旧输入。既有日志读取从8426052增长到50734258字节，最后增长观察19:37:47.899807Z晚于run终态，属于归档读取；最终55038587字节及SHA256 `01e35e4b66877894312194d6e91165aa03d0744ae81395130b0817e1ac4ebd65` 与本次本地读回一致，末条事件19:33:55.3851964Z。等待已关闭，无停滞需处理；未启动watch/collector，未cancel/rerun/dispatch/push。复用 `tmp/terrain2736/p02-ci-readback/result.actual.json`，不再轮询。

本格 p54 首红为103项102 PASS/1 FAIL/0 SKIP、编译0，草地候选因与服务器格位(4,3)及p34脚印相交而拒绝；临时生产与测试实验已按快照撤回，证据保留于 `tmp/terrain2739/red01`、`green01` 和 `candidate-682-486`。p03历史1.75 UI首红保留，#2734局部Web/Chromium已验；本轮当前HEAD定向复核只有1 PASS/68名称筛选SKIP、0 FAIL且编译0，不代表完整client。

p13仅形成新的生产几何RED，未做生产修复。`D:/Java/nodejs/node20.13.0/node.exe tmp/terrain2739/measure-p13-production.cjs` 使用当前源码内存转译、既有场景harness和真实生产buildGrid层级，UITransform为既有测试stub，不执行已封存测试套件。960×600及960×360各zoom1/1.5/2.4共6个几何断言，0 PASS/6 FAIL/0 SKIP、exit1；服务器(3,1)显示(650,390)的四角原图范围均为x952.32至1044.48、y608至654.08，与实看岩树框x980至1020/y613至646相交40×33像素，另外35格脚印无交叠，四输入无漂移。证据 `tmp/terrain2739/p13-red01/result.actual.json` 及原图坐标裁图 `p13-production-current-source-952-608-1045-655-scale5.png`。这6项是外置几何断言，不能称focused或完整client测试数。

三个有界静态候选(590,380)、(640,350)、(700,400)的完整候选框仍含灌木或岩树，均拒绝，未写生产坐标、未建立GREEN。停止继续裁图/扫点；沿已保存p13首红处理，下一实现须先有可复核的净地完整脚印及35格无交集，再迁入正式focused回归和最小修复。不存在新源码SHA/Web/Chromium PASS，旧p02交付不重跑。一次误派terrain_candidate_select立即completed，未执行命令或写入；之后只由根执行，不再派审计。

此条只收有限证据和状态，不作为功能交付：整体地形/candidate04仍FAIL/REJECTED_VISUAL，微信原生NO_RUN，G01严格Lv40/180日及B09七日30关三星FAIL，runtime八完整/两PARTIAL/一SKIP且整体exit2，科研7200秒预算剩0。隔离fixture不代表真实后端、玩家库或微信；本回合保持no-push和无CI操作，Goal active且未完成。

### 2026-12-11 #2740 p13完整基座离开岩树并保留前庭楼体分离

本格承接 #2739 的 p13 生产几何首红。服务器 `(3,1)` 的显示落点 `(650,390)` 在冻结底图原图 x952.32至1044.48、y608至654.08，与实看岩树框相交40乘33像素。最终只改 `CitySceneAnchors` 中 p13 显示坐标为 `(820,470)`，保留 crown、60乘30脚印、王庭内阶道路身份、稳定id、服务器格位、玩家相机和 `layoutNameplates`；底图SHA256仍为 `2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf`。

新正式回归执行生产buildGrid、CityGrid到stage层级及UITransform四角转换，在960乘600与960乘360下各zoom1、1.5、2.4核对完整脚印落在已实看草地合同 x1212至1307、y730至779，实际脚印x1213.44至1305.60、y730.88至776.96；与其他35格无相交，建造请求及已有建筑选择仍 `(3,1)`，建造/选中不改玩家镜头。原有主堡/前庭兵营/仓库四视口完整Sprite分离与负控断言不变。

先前两个生产候选均拒绝而不放宽判据：(680,500)与既有p05地皮相交，green01为100 PASS/3 FAIL；(460,335)虽地面通过但撞主堡完整Sprite，green02为98 PASS/5 FAIL。失败回执保留。最终合同在未修源码上的 `python -B -X utf8 tmp/terrain2740/verify-client.py --name red03` 为编译exit0、focused103项102 PASS/1 FAIL/0 SKIP、exit1，唯一失败是旧p13岩树脚印；修后 `--name green03 --all` 的三TypeScript门均0、focused103/103、完整client1786/1786，0 FAIL/0 SKIP、四输入无漂移。几何预检见 `tmp/terrain2740/p13-820-470-production-preflight.actual.json`，原图图证 `p13-820-470-contract-1212-730-1307-779-scale5.png`；red01/red02及green01/green02保留，不当最终GREEN。

当前记录时新SHA Web、冻结、Chromium图面与真实指针仍待，单测不替代该层；整体地形/candidate04仍FAIL/REJECTED_VISUAL，微信原生NO_RUN，严格G01 Lv40/180日和B09七日30关三星FAIL，runtime八完整/两PARTIAL/一SKIP且exit2，科研预算0。p03历史首红保留但#2734局部已验，p54首红与候选交叠拒绝仍未修；旧p02两CI成功只绑定53360823，等待已关闭，不重跑。当前本地批次不push、不操作CI，不触真实玩家库或27017/6379，Goal active且未完成。

交付补注：源码7d115bce92eeb441fcba442157a3172ca0f43a7a新Web脚本0、Cocos raw36、missing0，冻结340文件manifest 86b285094f447ed9cca10900d264565301b3673c3470e802b02f800ed9cb95f8；browser02 exit0，三视口真实鼠标不足反馈/重试/建造/选中仍barracks/(3,1)，完整生产脚印x1213.44至1305.60/y730.88至776.96，相机建造前后不变，页面/console/请求异常0，5图实看与全部7图/340文件/四源码哈希无漂移。证据tmp/terrain2740/delivery.actual.json；此前待验为历史状态。browser01外层日志触发防覆盖守卫，未加载页面，失败保留；仅隔离HTTP/WS fixture、木材余额50000和合成Overflow，不证明真实经济/微信。观察到的6个本任务进程均退出、63485端口rebind成功，采样不能覆盖间隔内短命进程。主堡仍裁切/离屏且铭牌被资源板遮挡，整体视觉FAIL及其它未验边界保留，本批不push。

冻结inputs.json文件SHA256为 `7c82bb56f0130d2ce556dc8a96b248845cfc39364117f9d3492fa3d8b0ac1116`，browser02报告SHA256为 `46a72005870d8a23259e62cb7e551da80e94a20ff474671806bd7e47c6784431`。资源不足反馈进入生产可见Message/Guide障碍，截图实看为非空“木材不足”；fixture code19001且余额未扣，ResourceOverflow为合成压力，分别记录。全部本地实现/测试/新Web/实图只关闭p13局部，未对项目整体视觉、真实后端经济或微信作通过结论。

### 2026-12-12 #2742 玩家拖镜后主堡铭牌不再藏在资源板下

#2740 的真实 Chromium 图显示：在 zoom 1.5、玩家拖动后的 focus `(160,-108)` 下，当前选中兵营 `(3,1)`，主城 `(3,3)` 的完整铭牌仍被展开的 ResourcePlate 遮挡。未修源码回归用生产 CityPanelView 节点/UITransform 四角，在冻结 Web 实际页面复现：铭牌联合框 `x=-307.2..-187.2,y=186.325..220.075`，资源板 `x=-466..-124,y=202..266`，实际相交 `18.075 UI`。首红证据在 `tmp/terrain2742/red01.actual.json`、`tmp/terrain2742/red01/browser/result.actual.json` 与 `main-nameplate-resource-1440x900.png`；测试和浏览器调用均在隔离 fixture，无真实后端。

生产修复仅对非选中的主城名牌联合框（牌框、名称、等级）做当前相机临时避让：通过生产 UITransform 四角换算到 Card-local，遇 HUD/其他名牌时选择上下距离较近的净位；切换镜头、消息、资源板展开状态或重新布局时先恢复默认锚点。无交叠继续使用 `layoutNameplates` 结果；玩家相机、服务器格位和选中楼动作不变。修改文件 `client/assets/scripts/scene/CityPanelView.ts` 与 `client/tests/CityPanelViewBuildEntry.test.ts`。

GREEN：Node 20 `tsc -p tsconfig.headless.json`、`tsc -p tsconfig.testcheck.json`、`tsc -p tsconfig.test.json` 均 exit 0；focused 三文件 104/104，完整 client 1787/1787，均 0 fail、0 skip，`inputDrift=false`。完整回执 `tmp/terrain2742/green02/result.actual.json`。当前提交前，修复 SHA 专属 Web 冻结、真实 Chromium 指针/截图及适用文档门仍待；不把此测试回执当视觉最终验收。整体地形和 candidate04 视觉仍 FAIL/REJECTED_VISUAL，微信 NO_RUN，严格 G01/B09 FAIL，runtime 8 完整/2 PARTIAL/1 SKIP 且 exit 2，科研预算为 0；goal 保持 active。

交付补注：源码实现提交 `e534957f30e0d4ccb494b5b7ed6e02ff530c76ca` 的 Web 构建 wrapper exit 0、Cocos 原始码 36、missing/invalid 0，输入无漂移；冻结 340 文件，manifest SHA256 `70f3185f688267d1a18cf4ea2b9034db537f5df48ccac001ff6be8ed36bc3b9d`，输入清单 SHA256 `2326e196c3e7432c03defe628d9f3e9bbc10f448b36f18fb34fd7edc952b9ba4`。browser01真实Chromium exit 0：1440×900与960×600实际指针拖动/兵营建造选中后，主城铭牌与资源板UITransform净距9.925 UI；960×360为看见兵营继续拖镜后主城移出视口，不算该视口文字可读性通过。browser02在相同冻结代码SHA下真实点击`ReturnMainCityButton`，Cocos命中校验verified=true；960×600恢复zoom1.5、viewAdjusted=false，整栋主堡四角`x=-112.913..112.913,y=-99.827..126`均在逻辑视口内，铭牌与资源板不相交，新截图`tmp/terrain2742/web-e534957f/browser02/main-city-home-960x600.png`已实看。两run共15图SHA均复核，4图实看；源码输入无漂移、页面/console/请求错误0，观察到两runner各6个子进程均退出且端口54077与50181可重绑。报告`tmp/terrain2742/web-e534957f/browser01`、`browser02`及`visual-review.actual.json`。仅隔离HTTP/WS内存fixture，无真实后端、玩家库或微信验收。browser02 checkoutHead为后续纯文档提交`c2295624`，其冻结Web与生产输入明确绑定代码提交`e534957f`。browser03在同一冻结包上继续实点960×360的“回主堡”：主堡整栋四角x=-63.869至63.869、y=16.263至144，铭牌框位于视口内且与资源板不相交；主页图已实看。三run共24张图复核SHA、5张实看；浏览器 fixture、真实微信和后端边界不变。

### 2026-12-12 #2743 CITY-ART-07 灰度状态与资源不足反馈可读

本格沿 `art-src/内城场景美术_VibeCoding规格.md` 的 A19/CITY-ART-07 明确合同验收空地建造、升级中、可收取、暂停、资源不足五种状态。首轮交互量具把“建造按钮无响应”报成失败；追加事件前后状态读回后证实 `DetailBuildButton` 的真实 Cocos 点击将 `buildMode` 置为 true、提示文字变更。随后 `Grid-9` 首次点击被守卫判为 outside-canvas；按既有镜头拖动方式将格位移入视口后，run03 五态真实点击/fixture流程 exit 0。无修源码原图 `tmp/city-art07-20261212-run03/05-resource-insufficient-gray.png` 中“木材不足”文字在草地上灰度后难辨，局部图 `05-resource-insufficient-gray-detail4-resized.png` 保留原像素放大。

RED 在 `tmp/city-art07-20261212/red2743/focused.log`：新增检查前 compile exit 0，72项中的原71项通过、新增灰度描边判据在320高失败1项、0跳、exit1。生产调用位置只为 `Message` Label 加入既有 `outlineFor` 的暗边，不改消息布局、文案、资源判定或相机；测试验证320/360/600三档的暗色描边、最小宽度、重绘稳定和清除。修后 headless、testcheck、test compile均exit0；focused 72/72，全量客户端1788/1788，失败/跳过均0。产品首红和最终绿日志均保留。修后首个focused尝试另有一项过严的“showBlocked前后槽位四边完全相等”断言失败；其同路径原始日志被后续绿跑覆盖，`green2743/first-slot-assertion-transcribed.actual.json`明确标为工具回执转录而非原始日志，保留了断言与边界值。最终回归改为验证活动文字槽宽度不低于既有120单位下限且重绘后稳定，没有删减灰度可读要求或产品代码。

源码处于本地 dirty 快照：HEAD `c1bd09022d8ac24b38a82ad98769bad65c7ea640`；`CityPanelView.ts` SHA256 `e7131e95d86cfb9113d60caa957fe7e8c8c2f25908a61fee2f7c9d2fbd702bfe`，`CityPanelViewBuildEntry.test.ts` SHA256 `8aeac738a9c63e48fdf1947062df6e265e845db19364f691f09d71ef87875d31`。改后 Cocos Web 脚本 exit0、原始 Cocos 码36、missing/invalid=0；新冻结目录340文件，manifest SHA256 `9de79e3da8f72712fe793d48114512992b01158658bb2fbd2eb78e99e79b9c61`。Chromium run04 exit0，五态状态值和截图齐全，页面异常、console errors、失败请求、未知 API、外部请求均0，关闭页面/browser/preview并实读清理；四项输入无漂移。修前与修后十张灰度/彩色PNG和报告保留在`tmp/city-art07-20261212-run03/`、`run04/`；修后资源不足局部清晰可读，空地有椭圆/十字提示，升级中显示文字/进度/倒计时，可收取显示文字/完整进度与动作，暂停显示“已暂停（倒计时不走）”与恢复动作。仅1440×900隔离HTTP/WS fixture；真实后端、玩家库、微信原生未验。

另行按最新监督约束核对现有 candidate04 整体拒绝材料：规格1.2与CITY-ART-03/06给的是整体构图、实体轮廓和视口职责，candidate04 状态只给出整体 `REJECTED_VISUAL`；没有一个剩余、可从该拒绝回执中提取且尚未关闭的精确节点判据。本格不虚构候选点，也不重测p54/p33/road-axis。保留整体 candidate04 视觉 FAIL 与 p54 `102 PASS/1 FAIL` 首红，A19作为有明确合同的独立工作继续推进。科研预算0、微信NO_RUN、strict G01/B09 FAIL、runtime八完整/两PARTIAL/一SKIP/exit2均原样保持；Goal active，不push、不接触真实玩家数据库、不宣布完成。

### 2026-12-12 #2744 CITY-ART-07 矮屏灰度状态矩阵补验

沿 `art-src/内城场景美术_VibeCoding规格.md` A19/CITY-ART-07，在 #2743 提交 `5b24df9bc95c9be8156e90b7768d1a9781d59458` 的生产源码/冻结 Web 上补跑 960×360 与 960×600 两组真实 Cocos 浏览器流程；每档均通过实际点击覆盖空地建造、升级中、可收取、暂停及资源不足，并保存彩色/灰度共20图。两组报告均 exit 0，按钮Cocos hitTest verified=true，状态与响应文字准确，页面/console/失败请求/未知API/外部源均0、源码输入无漂移；全部灰度图已逐张实看。资源不足描边在矮屏仍清晰，升级进度/倒计时、完成待收割文字/收割动作、暂停文字/恢复动作及建造提示在灰度下均可区分。

证据索引 `tmp/city-art07-20261212/viewport-matrix.actual.json`，包含各张截图SHA、状态读数、报告SHA和cleanup读回；原始报告在 `viewport-960x360/` 与 `viewport-960x600/`。960×360状态帧由真实拖镜到Grid-9后截取，只证明该局部状态及动作可读，不证明主城在该玩家视角完整可见，也不代表整体构图验收。两套HTTP/WS均为隔离fixture，不接真实服务、玩家库或微信原生。

本格无源码修改，复用#2743已验客户端1788全过及匹配本次输入SHA的冻结Web，不重跑构建/测试。保留candidate04整体`REJECTED_VISUAL`、p54原始`102 PASS/1 FAIL`、strict G01/B09 FAIL、runtime 8完整/2 PARTIAL/1 SKIP且exit2、科研预算0及微信NO_RUN；不推送，Goal保持active。

文档门：append-only exit0（5917基线行保留），台账表格门 exit0（自测10/10），新增表格列数 exit0，ledger-refs exit0（98引用命中、1893编号），dangling-test-refs exit0（待修0），`git diff --check` exit0。记录回执 `tmp/city-art07-20261212/viewport-matrix.actual.json`。
