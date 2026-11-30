#!/usr/bin/env bash
# 批跑官方**双后端**入口 —— 2026-10-05 新增。
#
# 为什么需要它（台账 17:8x / 17:9x）：
#   `verify-nation-live` 与 `verify-nation-policy-ui` 要的是**开着 dev 提速档**的后端
#   （`IRONOATH_DEV_CITY_LEVEL=16` + `IRONOATH_DEV_START_AMOUNT=2000000`，只在 dev profile 生效）。
#   ⚠️ **这两个变量是后端进程读的，设在探针侧完全没用** —— 必须给这两份**另一台后端**。
#   `run-runtime-probes.sh` 因此新增 `BOOST_BACKEND` / `BOOST_PROBES` 来分流。
#
# 用法：
#   bash scripts/run-batch-dual-backend.sh [文件清单]
#   可覆盖：BOOST_PORT（默认 8198）· BACKEND_PORT（默认 8199）· WAR_PORT（默认 8197，真仗档）
#           WAR_TIME_SPEED（默认 100，写进真仗档后端的 IRONOATH_DEV_TIME_SPEED）
#           RUNTIME_OPS_TOKEN（默认 art-verify-local —— **本批自 mint 的临时令牌，不是凭据**，
#                            同时传给三台后端的 --ironoath.ops.token 与探针的 *_OPS_TOKEN）
#           RUNTIME_PROBES_TIMEOUT（默认 900）· RUNTIME_PROBES_LOGDIR（默认 /d/tmp）
#           LOG（默认 /d/tmp/probe753/batch-dual.log）
#
# 现在起的是**三台**后端（2026-10-07 加第三台）：
#   8199 普通 · 8198 提速档（城 16 级 + 起始资源，给 nation 两份） · 8197 真仗档（再带 TIME_SPEED=100，
#   给 verify-war-real-battle —— 它要快速推进练兵/行军/3 小时国战窗口，而这个倍速会改掉 nation 两份的
#   时间前提，所以不能与 8198 共用一台）。
#
# ⚠️ **默认不传 `BOOST_BACKEND` 时 `run-runtime-probes.sh` 行为与改动前完全一致**
#   ⇒ 本脚本是**新增入口**，不是改现有入口；只想要单后端时照旧跑 `run-runtime-probes.sh`。
#
# ★ 起后端 + 跑批跑 + 收后端必须在**同一个脱离进程树**里：
#   后端随启动它的 shell 一起死（踩过）。
# ★ 判服务就绪一律**探活**（`curl`），不要 `grep` 日志里的启动横幅：
#   日志是追加缓冲，那行可能在刷出前就被判超时 ⇒ 脚本会卡住不写汇总（踩过）。
set -u
cd "$(dirname "$0")/.."
export PATH="/d/Java/nodejs/node20.13.0:$PATH"

BACKEND_PORT="${BACKEND_PORT:-8199}"
BOOST_PORT="${BOOST_PORT:-8198}"
# 真仗档（第三台）：见下面 "起真仗档后端" 那段 —— 它带的 IRONOATH_DEV_TIME_SPEED 是**后端进程**的变量，
# 与提速档那两枚同族，但会改掉 nation 两份的时间前提，所以**不复用 8198**，单独一台。
WAR_PORT="${WAR_PORT:-8197}"
TIMEOUT="${RUNTIME_PROBES_TIMEOUT:-900}"
LOG="${LOG:-/d/tmp/probe753/batch-dual.log}"
LOGDIR="${RUNTIME_PROBES_LOGDIR:-/d/tmp}"
# 后端 JVM 的临时目录（**必须可写**，理由见下面启动后端那一行的注释）。
# 放在 /d/tmp 下而不是仓库里：后端进程会在里面建 tomcat.<port>.<随机> 目录。
BACKEND_TMP_DIR="${BACKEND_TMP_DIR:-/d/tmp/ironoath-backend-tmp}"
JDK="/d/Java/jdk/microsoft-jdk-17/bin/java.exe"
# jar 可指向 worktree 沙箱里刚重打的那一份（`GAME_WEB_JAR=../ironoath-sbx-*/server/game-web/target/game-web.jar`）。
# 为什么要有这个旋钮：主树那份 `target/game-web.jar` 经常是**旧的**（跑依赖新契约列的探针会得到
# "那一列静默不存在"的假红，实测见 收口清单 #773），而它同时是另一条会话活 JVM 的文件句柄 ——
# 不能为了换新就把它覆盖掉。
JAR="${GAME_WEB_JAR:-server/game-web/target/game-web.jar}"
JAR_NAME="$(basename "$JAR")"
# A unique marker distinguishes this batch's JVMs from another local server. Do not use Bash `$!` as a Win32 PID.
RUN_OWNER="ironoath-batch-$(date +%Y%m%d%H%M%S)-$$-$RANDOM"
# 本地批跑自 mint 的运维令牌：不是凭据，是**这一批自己发的临时值**，与 `scripts/verify-runtime.sh:18`
# 用的是同一个变量名与同一个默认串（取证与三段判据见 run-runtime-probes.sh 的 token 注释、收口清单 #776）。
# ⚠️ 只在"后端是本脚本起的"时成立 —— 打到别人的后端时我们无从知道它的令牌，那时探针会记 NO-RUN 而不是红。
OPS_TOK="${RUNTIME_OPS_TOKEN:-art-verify-local}"

# 探活到返回就 0，最多 70 秒
wait_up() {
  for _ in $(seq 1 70); do
    if curl -s -o /dev/null -m 2 "http://127.0.0.1:$1/" 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}

# 端口是否还有人听 —— 用 /dev/tcp 秒级探一下（`wait_up` 那条要 70 秒，不能拿来复验清理）
port_open() { (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Resolve Windows PIDs by the unique owner marker, jar, and port. This is deliberately independent of netstat's
# localized state column and does not rely on MSYS `$!`, which is not the Win32 PID accepted by taskkill.
game_web_pids_for_port() {
  local p="$1"
  powershell.exe -NoProfile -NonInteractive -File scripts/runtime-batch-owner.ps1 \
    -Action find -Port "$p" -Owner "$RUN_OWNER" -JarName "$JAR_NAME" 2>/dev/null | tr -d '\r'
}

stop_owned_backends() {
  local failed=0 p pids pid remaining
  for p in "$BACKEND_PORT" "$BOOST_PORT" "$WAR_PORT"; do
    pids="$(game_web_pids_for_port "$p")"
    for pid in $pids; do
      if ! powershell.exe -NoProfile -NonInteractive -File scripts/runtime-batch-owner.ps1 \
          -Action stop -Port "$p" -Owner "$RUN_OWNER" -JarName "$JAR_NAME" -ProcessId "$pid" \
          >/dev/null 2>&1; then
        echo "[dual] ⚠️ 无法确认/停止本批后端 PID=$pid port=$p；拒绝终止其他进程" >> "$LOG"
        failed=1
      fi
    done
  done
  sleep 2
  for p in "$BACKEND_PORT" "$BOOST_PORT" "$WAR_PORT"; do
    remaining="$(game_web_pids_for_port "$p")"
    if [ -n "$remaining" ]; then
      echo "[dual] ⚠️ 本批后端仍持有 game-web.jar：port=$p pid=$(echo "$remaining" | tr '\n' ' ')" >> "$LOG"
      failed=1
    elif port_open "$p"; then
      echo "[dual] ⚠️ port=$p 仍被占用；进程不属于本批，未终止" >> "$LOG"
      failed=1
    fi
  done
  return "$failed"
}

# 2026-10-05 17:20x 补：**报告**那些「在跑 game-web 但不占本脚本两个端口」的后端 JVM。
# ⚠️ **只报告、不杀** —— 那些进程是**别人（或脚本之外的会话）起的**，
#    本脚本没有理由替别人杀（那会波及别的会话正在跑的批跑）。
# ⚠️ **为什么必须报告**：这类残留会让后面的 `scripts/build.sh` 失败
#    —— `spring-boot-maven-plugin:repackage` 要 rename `game-web.jar`，
#    而**只要有 JVM 占着那个 jar 就 rename 不动**（实测 `Unable to rename …`）。
#    ⚠️ 而且它们**按端口查不出来**（不占 8199/8198）⇒ 只能按命令行扫。
report_stray_backends() {
  local stray
  stray="$(powershell.exe -NoProfile -Command \
    "Get-CimInstance Win32_Process -Filter \"Name='java.exe'\" | Where-Object { \$_.CommandLine -like '*game-web.jar*' } | ForEach-Object { \$_.ProcessId }" 2>/dev/null | tr -d '\r')"
  if [ -n "$stray" ]; then
    echo "[dual] ⚠️ 另有 game-web 后端在跑（pid: $(echo "$stray" | tr '\n' ' ')）——不是本脚本起的，不代杀" >> "$LOG"
    echo "[dual] ⚠️ 它们会占着 server/game-web/target/game-web.jar ⇒ 之后跑 scripts/build.sh 会报" >> "$LOG"
    echo "[dual]    'Unable to rename …' ⇒ 需要先自己停掉它们" >> "$LOG"
    return 1
  fi
  return 0
}

run_probe_batch() {
  BACKEND="http://127.0.0.1:$BACKEND_PORT" \
  BOOST_BACKEND="http://127.0.0.1:$BOOST_PORT" \
  WAR_BACKEND="http://127.0.0.1:$WAR_PORT" \
  OPS_TOKEN_VALUE="$OPS_TOK" \
  RUNTIME_PROBES_TIMEOUT="$TIMEOUT" \
  RUNTIME_PROBES_LOGDIR="$LOGDIR" \
    bash scripts/run-runtime-probes.sh "$@" >> "$LOG" 2>&1
}

finish_probe_batch() {
  local batch_exit left=''
  if run_probe_batch "$@"; then batch_exit=0; else batch_exit=$?; fi
  echo "BATCH_EXIT=$batch_exit" >> "$LOG"
  stop_owned_backends || left=' owned JVM cleanup'
  trap - EXIT
  # "后端已收"这句话**必须由复验说了算**：原先它是无条件打印的，而清理函数其实一直在空转
  if [ -z "$left" ]; then
    echo "[dual] 后端已收（三台端口复验过：$BACKEND_PORT / $BOOST_PORT / $WAR_PORT 都不再监听）" >> "$LOG"
  else
    echo "[dual] 后端**没有全部收掉**，仍被占着的端口：$left ⇒ 它们会持着 $JAR，之后跑 build.sh 会报 Unable to rename" >> "$LOG"
  fi
  echo "[dual] DONE" >> "$LOG"
  [ -z "$left" ] || return 1
  return "$batch_exit"
}

# 只验证真实收尾控制流；覆盖启动/清理函数前不发任何网络/进程动作。
if [ "${1:-}" = "--self-test-exit-propagation" ]; then
  case "${2:-}" in 0|1|2) ;; *) exit 2 ;; esac
  case "${3:-}" in 0|1|2) ;; *) exit 2 ;; esac
  [ -n "${4:-}" ] || exit 2
  selftest_batch="$2"; selftest_cleanup="$3"; LOG="$4"
  mkdir -p "$(dirname "$LOG")"; : > "$LOG"
  run_probe_batch() { return "$selftest_batch"; }
  stop_owned_backends() { return "$selftest_cleanup"; }
  port_open() { return 1; }
  finish_probe_batch
  exit $?
fi

mkdir -p "$(dirname "$LOG")"
# 后端日志落在 $LOGDIR 下，而 `java ... >> "$LOGDIR/dual-backend.log"` 发生在任何 mkdir 之前：
# LOGDIR 指到一个新目录时重定向直接失败 ⇒ **JVM 根本没起来**，脚本却只报"普通后端没起来（探活失败）"，
# 看起来像产品/端口问题（2026-10-07 全量批跑就是这么在 2 秒内退 2 的）。
mkdir -p "$LOGDIR" "$BACKEND_TMP_DIR"
: > "$LOG"

echo "[dual] 检查端口与JAR持有者（$BACKEND_PORT / $BOOST_PORT / $WAR_PORT）" >> "$LOG"
for p in "$BACKEND_PORT" "$BOOST_PORT" "$WAR_PORT"; do
  if port_open "$p"; then
    echo "[dual] 端口 $p 已被占用；保护现有进程，本批停止且不尝试清理" >> "$LOG"
    echo "[dual] DONE" >> "$LOG"
    exit 2
  fi
done
if ! report_stray_backends; then
  echo "[dual] 已有game-web JVM持有构建产物；先由其owner结束后再启动本批" >> "$LOG"
  echo "[dual] DONE" >> "$LOG"
  exit 2
fi
sleep 3
trap 'stop_owned_backends >/dev/null 2>&1 || true' EXIT

echo "[dual] 起普通后端 $BACKEND_PORT" >> "$LOG"
# ⚠️ **必须给后端进程也指一个可写的 java.io.tmpdir**：
# Spring Boot（Tomcat）启动时会在 java.io.tmpdir 下建自己的临时目录，
# 而本机（Git Bash）上 JVM 的默认值落在 **C:\windows**（Windows 侧读不懂 Git Bash 的
# POSIX 风格 TEMP 路径 ⇒ JVM 退回内置默认）⇒ AccessDeniedException:
# C:\windows\tomcat.<port>.<随机> ⇒ **后端根本起不来**（症状：探活失败，
# 而日志里那一行藏在栈底，不看日志会以为是端口或 jar 的问题）。
# 与 pom 里 surefire 那条同根同解（一个给测试 JVM，一个给后端 JVM）。
env -u IRONOATH_DEV_CITY_LEVEL -u IRONOATH_DEV_START_AMOUNT -u IRONOATH_DEV_TIME_SPEED \
  SPRING_PROFILES_ACTIVE=dev \
  "$JDK" -Djava.io.tmpdir="$BACKEND_TMP_DIR" -Dcodex.runtime.owner="$RUN_OWNER" \
  -jar "$JAR" --server.address=127.0.0.1 --server.port="$BACKEND_PORT" \
  --ironoath.storage=memory --ironoath.lock=jvm --ironoath.pay.offer-id=dev-test-offer \
  --ironoath.ops.token="$OPS_TOK" >> "$LOGDIR/dual-backend.log" 2>&1 &
if ! wait_up "$BACKEND_PORT"; then
  echo "[dual] 普通后端没起来（探活失败）" >> "$LOG"
  echo "[dual] DONE" >> "$LOG"
  exit 2
fi
echo "[dual] 普通后端就绪" >> "$LOG"

echo "[dual] 起提速档后端 $BOOST_PORT" >> "$LOG"
IRONOATH_DEV_CITY_LEVEL=16 \
IRONOATH_DEV_START_AMOUNT=2000000 \
SPRING_PROFILES_ACTIVE=dev \
  env -u IRONOATH_DEV_TIME_SPEED \
  "$JDK" -Djava.io.tmpdir="$BACKEND_TMP_DIR" -Dcodex.runtime.owner="$RUN_OWNER" \
    -jar "$JAR" --server.address=127.0.0.1 --server.port="$BOOST_PORT" \
    --ironoath.storage=memory --ironoath.lock=jvm --ironoath.pay.offer-id=dev-test-offer \
    --ironoath.ops.token="$OPS_TOK" >> "$LOGDIR/dual-boost.log" 2>&1 &
if wait_up "$BOOST_PORT"; then
  echo "[dual] 提速档后端就绪" >> "$LOG"
else
  # ⚠️ 提速档后端没起来**不直接失败**：继续跑，让那几份照旧报前提不足退 2
  # （那是环境造成的，不是功能红），但要在日志里写明。
  echo "[dual] 提速档后端没起来（探活失败）—— nation 两份会报前提不足退 2" >> "$LOG"
fi

# ---------- 第三台：真仗档（2026-10-07，裁决「加第三台后端」）----------
# 为什么必须单独一台，而不是给上面的提速档加一个开关：`IRONOATH_DEV_TIME_SPEED` 改的是
# **整个 serverNow 的推进速度**（练兵 60s×数量、行军、3 小时国战窗口全走同一套时钟），
# 一打开就会改掉 `verify-nation-live` / `verify-nation-policy-ui` 那两份的时间前提 ⇒
# 同一批里"要慢时钟的"与"要快时钟的"不能共用一台。真仗探针自己会量实测倍速，
# **低于 50× 就退 2 并说"量具没架对"**，所以这里的默认值必须是 100（不是可选装饰）。
echo "[dual] 起真仗档后端 $WAR_PORT（TIME_SPEED=${WAR_TIME_SPEED:-100}）" >> "$LOG"
IRONOATH_DEV_CITY_LEVEL=16 \
IRONOATH_DEV_START_AMOUNT=2000000 \
IRONOATH_DEV_TIME_SPEED="${WAR_TIME_SPEED:-100}" \
SPRING_PROFILES_ACTIVE=dev \
  "$JDK" -Djava.io.tmpdir="$BACKEND_TMP_DIR" -Dcodex.runtime.owner="$RUN_OWNER" \
    -jar "$JAR" --server.address=127.0.0.1 --server.port="$WAR_PORT" \
    --ironoath.storage=memory --ironoath.lock=jvm --ironoath.pay.offer-id=dev-test-offer \
    --ironoath.ops.token="$OPS_TOK" >> "$LOGDIR/dual-war.log" 2>&1 &
if wait_up "$WAR_PORT"; then
  echo "[dual] 真仗档后端就绪" >> "$LOG"
else
  # 同上：起不来就让真仗那份自己退 2（PREREQ），不拖整批
  echo "[dual] 真仗档后端没起来（探活失败）—— verify-war-real-battle 会报前提不足退 2" >> "$LOG"
fi

echo "[dual] 开始批跑" >> "$LOG"
finish_probe_batch "$@"
exit $?
