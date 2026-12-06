# 项目约定 · ironoath（代号 PROJECT_IRON_OATH，对外名《列王纪·铁誓》/ Chronicles of Kings: Iron Oath）

> 每次会话自动注入。**地图而非手册**：只放判据、红线与索引，细节在各台账与 `docs/`。
> 与 `~/.dsh/AGENTS.md`（全局纪律）冲突时以全局为准；本文件只**加严**或细化，不放宽任何一条。

## 一、这是什么

微信小游戏 SLG（中世纪城堡内城 + 大地图策略）。
服务端 `server/`（Java 17 / Spring Boot / 多模块 Maven：common / config / core / battle / web）；
客户端 `client/`（Cocos Creator 3.8.7 + TypeScript）；
双端契约的唯一真源是 `contract/proto/*.schema.json` 与 `contract/config/*.json`。
> **标识口径的唯一真源在 `README.md` 顶部**：中文《列王纪·铁誓》 / 英文 Chronicles of Kings: Iron Oath / 代号 PROJECT_IRON_OATH / 仓库与包标识 ironoath（GitHub 仓库同名）。
> Java 包名 `com.ironoath` **已裁决为不改**（2026-10-06：项目名统一轮选的就是"保留 ironoath 词根"，包名没有第二目标值；
> 现跑 `git grep -lE "com.tieshi"` = 0 命中）。**若将来真要改包**：`scripts/tools` 里有 **19 个文件**写死了 `com/ironoath` 字面量
> （18 条路径 + 1 条 exec.mainClass），只改 Java 不改它们 ⇒ 门去扫空目录然后退 0（假绿）—— 这一族由
> `scripts/check-package-path-predicates.sh` 守着（2026-10-06 开），改完必须同批动那 19 个文件再复跑 harness。

## 二、验证入口（改完必须现跑，不许引用旧读数）

| 目的 | 命令 |
|---|---|
| 静态门（58 道）+ 客户端单测 | `bash scripts/check.sh` |
| 服务端 JUnit + 客户端单测 | `bash scripts/test.sh`（等价 `mvn -f server/pom.xml test`） |
| B09 七日生产专项（显式执行） | `source scripts/env.sh && mvn -f server/pom.xml -pl game-web -am -Dtest=B09SevenDayReachabilityIT -Dsurefire.failIfNoSpecifiedTests=false test`，证据和G01入口见 `DEVELOPMENT.md` |
| 全量构建（含契约生成） | `bash scripts/build.sh` |
| 契约/配置表重生成（改 `contract/` 后必跑） | `npm run gen` |
| 前台产物 | `bash scripts/build-webmobile.sh` |
| 运行时探针（要产物 + 活后端） | **首选** `bash scripts/run-batch-dual-backend.sh`（自动起**两台**后端：普通 + dev 提速档）；单份 `node tools/verify-*.mjs` |
| 同上（只想要单后端 / 手工分批） | `bash scripts/run-runtime-probes.sh`（⚠️ 不传 `BOOST_BACKEND` 时 nation 那三份（`verify-nation-live`、`verify-nation-policy-ui`、`verify-nation-rally-runtime`）会报前提不足退 2） |
| 客户端发送口缺口现数 | `node tools/report-client-send-paths.mjs`（永远退 0） |

**「全绿」的判据**：同一轮跑完 `check.sh` + `test.sh`（或 `mvn test`）+ headless 构建 + 真启动/探针，
并记录各条退出码与读数。**只跑单测不能说玩家闭环完成。**

G01观测回归通过与B09七日达标分别验收。默认Surefire不自动发现`*IT`，B09目标及相关成长实验变更须显式跑上表专项并读本次目标XML，未执行或失败照实记录，不能以普通门禁替代。

运行时探针的**后端变量名不统一**（`BACKEND_ORIGIN` / `MARCH_BACKEND` / `SOCIAL_CREATE_BACKEND` /
`ART_VERIFY_BACKEND` / `EQUIP_BACKEND` …）：传错会**静默回退到 8080**，跑出一片假红 —— 先读每份探针首行的
「后端 http://…」再读结果。

**探针批跑不是可选项**（2026-09-30 一笔实证）：改了**共用件**（`PermissionGates`、`PanelNav`、`Store`、
社交页的行池 / 行序、聊天页签的绘制路径）之后，**只跑自己碰的那两份不够** ——
那一轮单跑全绿、批跑红 3 份，其中 1 份是本会话真引入的（给联盟页加了一行入口，
把「踢出/设职」挤到第 2 页，而探针只读**画出来的行**、它不翻页），另 2 份是环境造成的假红。
做法：`BACKEND=http://localhost:8080 RUNTIME_PROBES_TIMEOUT=240 bash scripts/run-runtime-probes.sh <清单文件>`
挑与改动相关的十份左右跑；**加新入口 / 改行序 / 改门禁依据**这三类改动，必须带上
「已有内容可见性」那一族（`verify-social-permission-runtime` · `verify-social-create-runtime` · `verify-rank-runtime`）。

**dev 提速档会改变量具前提**（同上那笔）：`IRONOATH_DEV_CITY_LEVEL=16` 让新号落 16 级，
于是「新号 1 级、两道门都关着」那类探针（`verify-social-create-runtime` 的 A 相）会假红 5 条。
那类探针已加**显式守卫**（读到等级 > 1 就退 2 并说明"这一份要跑在不带提速档的后端上"）——
**看到退 2 不是功能坏了，是量具没架对**；国家正链路要的正好是**开着**档的后端（`verify-nation-live.mjs`）。

## 三、本机环境（踩过的坑，别再重新探索）

- **工作副本在 `D:\Java\GitHub\ironoath`（2026-10-06 起为唯一真源，与 GitHub 仓库同名）**：由旧副本
  `D:\Java\GitHub\tieshi` 整树拷贝（`robocopy /E /XJ`，1.1GB）后提升，旧目录当时仍被另一条会话占着而未删。
  ⚠️ 实测过：**目录被别的进程当 cwd 也能改名**（探针 `mv victim victim2` 退 0）⇒ "解除占用"不是硬阻塞，
  退役旧副本只要一条 `rm -rf`，前提是那条会话不再写它。
  ⚠️ **两份树都提交会在 origin 上撞成分叉**：开工前先比 `git rev-parse HEAD` 与 `origin/master`。
  Qoder 按路径键控的目录已复制成新名字（`D--Java-GitHub-ironoath`，`D:\UserData\.qoder\projects` 与
  `C:\Users\Admin\.qoder\projects` **两侧都做了**；会话记录属"永不删"档，两份都留）。
- **bash 必须走 Git Bash**：`C:\Program Files\Git\bin\bash.exe`。PATH 里的 `bash` 是 WSL 的
  `C:\WINDOWS\system32\bash.exe`，本机 WSL 无 `/bin/bash`，直接跑报 `execvpe(/bin/bash) failed`。
- **客户端单测要 Node 20**：`export PATH="/d/Java/nodejs/node20.13.0:$PATH"` 后再跑门；
  默认 `node` 是 v24，`node --test <目录>` 语义变了（症状像"用例坏了"，实际一条都没跑）。
- **Cocos 命令行构建要先清 `ELECTRON_RUN_AS_NODE`**：本机会话若注入了它，`CocosCreator.exe` 会以 node 模式启动
  并报 `bad option: --project`（`--help` 打出 node 的 help 就是这条的症状）。
  跑法：`env -u ELECTRON_RUN_AS_NODE bash scripts/build-webmobile.sh`。
- **Java 测试硬连本机 mongod** `127.0.0.1:27017`（**本机没有原生 mongod 服务** ——
  2026-10-05 实测：无 `mongod` 进程、无 `MongoDB` 服务项、无 `C:/D: Program Files/MongoDB` 安装目录。
  ⇒ **用容器起**，镜像本机已有（`docker.m.daocloud.io/library/mongo:7`），数据落 **D 盘**：
  ```bash
  docker run -d --name mongo27 -p 27017:27017 \
    -v "D:\mongodb-data:/data/db" --restart unless-stopped \
    docker.m.daocloud.io/library/mongo:7
  ```
  无需认证（`TestMongo.java` 的连接串就是 `mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=3000`）；
  `--restart unless-stopped` ⇒ 重启后自动起来。
  ⚠️ **没起它就跑 `scripts/test.sh` 会红**，且不是功能红：
  `InventoryEquipEquivalenceTest` 会抛
  「本机 MongoDB 没接通……起一个 27017 或按 TestMongo 的说明连库再跑」，
  并**连带跳过 199 条**（实测 `1200 跑 / 1 红 / 199 跳` ⇒ 起容器后 `1200 跑 / 0 红 / 0 跳`）；
  `mvn` 默认指向 JDK 8，`scripts/env.sh` 会自动覆盖成 JDK 17。
- **构建与量具不能并行**：`build-webmobile.sh` 中途会清空产物目录，正在加载页面的探针会报 `ENOENT index.html`。

## 四、三条防腐纪律（本仓最贵的教训）

1. **文档里的计数与状态，引用前必须现跑**（表行数、端点是否存在、调用点数）。
   「文档说 A、代码是 B」时**先信现跑结果**，再把文档改对 —— 本仓多次出现"文档写着缺口、代码早已实现"。
2. **「判定写了没接上」是头号缺陷形状**：实现完用**生产调用点计数**复核
   （`grep -rn "\.方法名(" server --include=*.java | grep -v test`、`report-client-send-paths.mjs`），
   而不是"类里有这个方法"。
3. **待裁决不发明**：找不到出处的数字与规则，写进台账（`收口清单.md` §五/§七、批次文件 §五），不替产品决定。

## 五、红线（比全局纪律更严的部分）

- **客户端不抄配置表**：数值与中文名一律来自服务端下发；客户端只有生成的类型，没有表数据。
- **不许把内部 id / 枚举原文印给玩家**（`pool_std`、`hero_guanyu`、`OFFICER`、`main_city Lv1` 这一族
  已出过多次事故，横扫有「屏上不出现裸 id」一维）。查不到名字就给「未知武将」这类回退语。
- **生成物不许手改**：`client/assets/scripts/net/generated/**`、`server/**/dto/generated/**`、
  `**/config/cfg/**` 由 `npm run gen` 产出，改了契约就重跑生成器。
- **服务端禁常驻定时器**（`check-no-scheduled.sh` 是门禁）：时间推进一律惰性驱动。
- **新增 `.ts` 要连 `.ts.meta` 一起提交**（仓库里 187 个 `.ts.meta` 都是入库资产），
  新增测试类先 `git add`：⚠️ **不是为了让 `check-dangling-test-refs.sh` 去判红，
  而是因为它扫不到未跟踪的文件**。实测（2026-10-05 自测）：`scripts/check-dangling-test-refs.js`
  的 `L69 !SELF.has(p)` + `L80 scan(tracked())` ⇒ **只扫 `git` 已跟踪的文件**。
  对照读数：同一个悬空引用，**未跟踪时 `EXIT=0`（正确放过）／`git add` 进索引后 `EXIT=1`
  （被抓）／还原后 `EXIT=0`**。⇒ 该门**自带 `--self-test`** 且通过 ⇒ **门本身是好的，只是前提没写清**。
- **交付前不夹带无关文件**：多会话并行时先分辨改动归属，只提交明确的路径。

## 六、地图（要什么去哪读）

| 要什么 | 去哪 |
|---|---|
| 设计公理 / 数值 / 合规红线 | `B00_共享上下文.md`、`C00`~`C08`、`B01`~`B25` |
| 待修清单（唯一活得过会话的载体） | `收口清单.md`（**只增不删**、一行一条） |
| 上线前必做 | `上线检查清单.md` |
| 逐条验收证据 | `验收矩阵.md` |
| 下一步做什么 | `CC开发全流程.md` §8；`待完善收口_VibeCoding开发包.md`（V10~V16 任务卡） |
| 跨会话接续 | `.qoder-work-queue.md`（**未跟踪**；第一条未完成项就是下一件事） |
| 客户端够不着的发送口 | `客户端发送口缺口清单.md` + `report-client-send-paths.mjs` |
| 工程操作（怎么跑起来） | `DEVELOPMENT.md`、`Cocos调试落地清单.md` |
| 多任务协调与文件归属 | `docs/parallel/README.md`、`docs/parallel/ownership.json`（A/B/C分卡、Q独立验收；共享文件由协调者串行，实际owner仍在原队列核验） |

## 七、台账纪律（`收口清单.md` 单列，因为它最容易改坏）

- 一行一条、**不带裸竖线**（`||` 与 `a | b` 会被形状门判红）；改之前先备份；
- **每行必须带行尾竖线**：旧形状门拦「多于表头」；#2287 方案③落地后，
  新增或改写的行还必须与表头等宽，收口清单新行必须带行尾竖线。历史短行不回填，
  比较基线由 Git 提供，不维护逐行豁免；少一格的内容仍会在 Markdown 渲染时静默丢掉
  （2026-10-06 实测：三单元格的行连过两道门，靠自己脚本数单元格数才拦住）；
- 只增不删由 `scripts/check-checklist-append-only.sh` 按**内容**判（HEAD 每个非空行的前 60 字符仍在）。
  **不要看 numstat 的删除数** —— 它在「就地补注」这种合法动作上假报红（#731 第一次发现，
  2026-10-06 又撞一次：给某行末尾追加一句 → numstat 1/1 而两道门全绿）；
- 插完跑 `bash scripts/check-checklist-table.sh`；编号先让后取；
- 更正旧结论用**就地补注**（划掉 + 写真值 + 保留原始理由），不删条目。
  补注加在**行尾**：动到该行前 60 字符就会被 append-only 那道门判红。
  ⚠️ **短行（不足 60 字符）例外**：行内容 < 60 字时"行尾"也落在前 60 窗口内，行尾补注同样判红 ⇒
  这类行改用**另起新行**承载补注（2026-10-07 #767 追注实测撞过一次）。

## 八、留档纪律（2026-10-04 用户定，每轮都适用）

**任务要持续推进；且无论"完成一格"还是"发现新问题 / 新想法"，都必须落盘成
vibiecoding 文档记录 + 一次 git 提交（**推送攒批**：小改动只提交不推，阶段收口统一推 —— 2026-10-07 用户改规，防 GitHub 免费额度烧穿）。**

- **落档位置**：`待完善收口_VibeCoding开发包.md` **§四「实施记录」**（那张「格 | 提交 | 验证读数 |
  截图/证据 | 未做」的表）——**完成或发现都往这里追加，不攒到收尾**。
  跨会话接续另写 `.qoder-work-queue.md`（未跟踪，只放指针与判据，不放长文）。
- **每行的「未做」列必须照实写**：遗留的真隐患、真根因还待下一轮读数、某条路为何走不通——
  这三样正是下一格不用重走的依据。
- **提交要原子**（一格一次），message 写「判据 + 反证 + 坑」，不写"做了调整"。
- **推送攒批、不逐笔推（2026-10-07 用户改规）**：小改动**只提交不推送**；**一个阶段 / 批次收口时统一推一次**。
  动机：**每次 push 都触发一轮跑满 verify+probes 的 CI**，逐笔推是免费额度烧穿的主因（账户目前正被额度/计费挡着，见 `收口清单.md #757`）。
  推送仍按常设授权（不必逐次拍板），但推的门槛是：①改动归属分辨清楚②**推送前完整检验**（比提交的配比更高：全量测试 + 真启动/关键路径走通）③先 `git fetch` 看落后数（快进推送，落后不为 0 先同步上游再推）。
  另：**没推 ≠ 没落档** —— 每格的证据仍进开发包 §四与台账；队列里注明"已提交未推、攒在第 N 批"。
- 落档纪律的**反面**：只在对话里说"我发现了 X"而不进 vibiecoding 文档 —— 下一轮会话看不到，
  等于没记录；只改代码不写「未做」列 —— 下一格会以为那半已经验过了。

## 九、聊天负载与接续保护（2026-10-11 用户要求）

- 持续任务尚未完成时，新增设计、问题诊断和其他阶段交付只是子任务；完成后继续原队列下一项，不以最终回复提前结束执行。保存队列或交接文件不等于已经启动接续；只有真实下一步工具执行才算继续。用户明确要求留在当前聊天继续时，按该最新要求执行，不以轮转准备为停止理由（2026-10-12 用户纠正）。

- 真实截图仍须按验收需要查看；同一文件且 SHA 未变时复用已有截图路径与观察记录，避免将相同截图反复作为内联图回灌。新状态、改动或原观察不足时照常重新查看，不能用文件存在替代视觉验收。
- 日志和检索输出只保留相关错误、退出码、计数与证据路径；大结果先存本地，再定向读取。队列只读取当前指针和所需小节，避免整份台账、队列、工具目录或网络响应头进入聊天。
- 压缩失败先核对真实 turn 状态、错误、请求大小及最近有效摘要，不对仍在压缩的聊天反复发送“继续”。恢复前备份并释放写入者，核对调用配对和持久记录偏移；正常接续以新工具实际执行为准。此纪律不降低工程门禁、真实流程和负控要求，也不保证消除官方服务或网络故障。

- 长任务主动轮转（2026-10-11 用户明确要求）：同一开发聊天成功压缩到第 4 次时准备交接，到第 5 次时开启本项目的新聊天接续；连续两次压缩失败则提前切换，不继续对失败聊天反复发送“继续”。这是本项目的预防性工作阈值，不是官方限制，也不代表已证明压缩次数是故障根因。通过实际 compact 完成事件核对成功次数，失败不计成功；次数无法可靠取得时标注未知，不猜数，按失败判据处理。
- 轮转前将当前目标、源码/产物输入 SHA、同账号与后端归属、已验证/未验证、首红证据和下一条具体命令写入现有队列与精简交接文件；保留旧聊天并归档释放执行者，避免新旧两边同时写同一任务。新聊天重新核对 Git 与真实运行状态，保留原产物和同号进度；实际执行下一步工具才算接续成功，创建或显示 active 本身不算。新聊天成功压缩计数从 0 开始，在队列维护当前聊天 ID、可核实次数和检查时间；轮转不降低测试、真实原生流程与最终批推门槛。应用内置聊天工具不可用时先保存交接并明确限制，不假报已创建或已自动接续。

- 计数执行检查（2026-10-12）：阶段开始、阶段提交后和长批次前使用全局只读 inspect-thread-compaction.py 核对当前聊天真实次数；不得写死旧 ID 或“未知（此前6）”。当前原生量具在 tap/swipe 前使用 continuation-guard.mjs，达到5次拒绝后续动作并要求交接；记录器使用当前 CODEX_THREAD_ID 和真实计数。先保当前业务状态/首红并提交，再实际创建新聊天及执行下一工具；守卫停止不是玩家闭环完成。用户最新明确留当前聊天的要求优先，例外必须显式记录，不自行取消门禁。

## 十、同类验收输入切换常设授权（2026-10-11 用户明确要求）

- 用户明确要求：“本项目上述这种切范围的问题，可以直接默认我同意，不用每次询问”。本项目后续同类的冻结客户端升级、已验证新 JAR 与完整配置替换、自有后端更新，以及原项目的一次后台刷新，按此常设授权直接连续实施，不重复申请同类确认。
- 适用边界沿用本次已批准的范围：先完成候选验证和完整备份，保留原验收数据库、同 UID 与账号进度、原端口、普通 1× 参数、旧日志与 owner；仅更新本次自有运行实例和原客户端项目，不重开开发者工具、不清账号。切换前后核真实 UI 与生产状态，失败保留原回执并定位。
- 旧交接中的“冻结输入”“勿重启后端”在上述同类切换范围内由此较新授权解除；继续维护新的冻结 SHA 和独立归属记录。该授权针对验收输入与运行版本切换，产品数值/任务规则仍按已有裁决实施。

- 连续压缩失败的实际检查（2026-10-14）：inspect-thread-compaction.py 同时读取持久 task_complete 的压缩失败序列；成功压缩或成功/其他失败轮次打断连续序列，单轮网络重试不重复计数。两轮连续失败即 rotation_due，即使成功压缩不足5次也须原生新聊天接续；不能只检查成功次数。它只读历史、不判断底层网络根因；桌面、写入归属、控制器退出和真实下一工具仍按 local-chat-continuation 验收。
