#!/usr/bin/env bash
# 门禁「能不能失败」的回归自测（2026-10-05 建）。
#
# 为什么有这道门：`scripts/check.sh` 跑绿**只说明这些门"没触发"**，
# **不说明"该触发时会触发"**。本仓库的门禁从来没有被系统验证过这一条。
# 本会话逐门造过违规，发现「跑绿」与「门在工作」是两件事，于是固化成这道门。
#
# 判据（每条三组读数）：
#   基线绿 → 造违规必须红 → 还原必须绿。**三组缺一不可**：
#   少了第三组就只证明了"它会红"，证明不了"它不是永远红"。
#
# ⚠️ 三条纪律（本会话踩出来的）：
#  ① 破坏**只动本会话新建的临时文件**，绝不改仓库既有文件（多会话并行时不动对方的）。
#  ② 每个违规用完立刻删，脚本结尾 `trap` 兜底 + **打印残留数**。
#  ③ 造违规**必须先读判据**（含正则在字符层面认什么），否则是同义反复 ——
#     本会话为此误判过两道门"坏了"。
#
# ⚠️ 已知**不可造**的门（不在本脚本里，如实记在这里）：
#   check-eol-policy —— `.gitattributes` 的 `eol=lf` 在 `git add` 时就把 CRLF 规范化成 LF，
#   违规在 `git add` 那一刻就被消掉 ⇒ **造不出新违规**；它的第二维只能抓"属性存在之前就入库"的历史遗留。
set -uo pipefail
cd "$(dirname "$0")/.."

JAVA=server/game-web/src/main/java
# ⚠️ layering 门扫的是 **PURE_MODULES=(game-common game-core game-battle)**，**不含 game-web**
#    ⇒ 造它的违规必须另放一个临时 java 文件到 game-core，放到 $JAVA 会静默不红。
JAVA_LAYER=server/game-core/src/main/java/ZzGateLayerSelfTest.java
# web.ws 那条规则的违规夹具落在 /d/tmp（见 mk_ws_blocking）：仓库内的 ws 包路径不许写成
# 半成品，check-package-path-predicates.sh 要求脚本里的源码路径字面量必须真实存在。
WS_D=/d/tmp/probe753/gates-wsbin
TS=client/assets/scripts
MJS=tools
TMP_JAVA="$JAVA/ZzGateSelfTest.java"
TMP_TS="$TS/zz-gate-selftest.ts"
TMP_MJS="$MJS/zz-gate-selftest.mjs"
# ⚠️ 各 mk_* 的临时目录：必须在 cleanup 定义**之前**声明（脚本是 set -u）。
TC_D=/d/tmp/probe753/gates-tcov
PS_D=/d/tmp/probe753/gates-pkgsz
DC_D=/d/tmp/probe753/gates-doccnt
PP_D=/d/tmp/probe753/gates-pkgpath
SP_D=/d/tmp/probe753/gates-sendpaths
CW_D=/d/tmp/probe753/gates-corewire
CO_D=/d/tmp/probe753/gates-clientorphan

cleanup() {
  rm -f "$TMP_JAVA" "$TMP_TS" "$TMP_TS.meta" "$TMP_MJS" "$JAVA_LAYER"
  rm -rf /d/tmp/probe753/gates-defs /d/tmp/probe753/gates-ep /d/tmp/probe753/gates-wsbin "$PEC_D" "$TC_D" "$PS_D" "$DC_D" "$PP_D" "$SP_D" "$CW_D" "$CO_D" "$CC_D" "$TL_D" "$NC_D" "$DN_D" "$SC_D" "$PC_D" "$LR_D" "$PEC2_D" "$CEC_D" "$TS_D"
}
trap cleanup EXIT

pass=0; fail=0
note() { if [ "$1" = "ok" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); fi; }

# 每道门的默认执行方式 = `bash scripts/<门>`；three_arg 用 GATE_RUN/GATE_MAKE 覆盖。
# ⚠️ 必须先给空值：脚本是 `set -u`，`${GATE_RUN:-}` 在**未定义**时虽然安全，
#    但 `local run="${GATE_RUN:-}"` 之后再 `$run` 为空时走 fallback 才是对的 —— 这里显式声明避免歧义。
GATE_RUN=""
GATE_MAKE=""

# three: $1=门 $2=造违规的函数名 $3=该门的说明
#   可先用 GATE_RUN 覆盖执行方式（默认 `bash scripts/<门>`）；GATE_MAKE 覆盖造违规函数。
three() {
  local gate="$1" make="${GATE_MAKE:-$2}" desc="$3"
  local run="${GATE_RUN:-}"
  printf '\n--- %s（%s）---\n' "$gate" "$desc"
  # ⚠️⚠️ **不能用 `[ -n "$run" ] && "$run" … || bash …`**：
  #    违规时 `$run` 退 1 ⇒ `||` 分支会**接着跑默认命令**（它退 0）⇒ **退出码被覆盖成 0**
  #    ⇒ 读数永远是"违规时=0"。这与本会话早先记的「`node --check` 挂在 `&&` 链后面被短路掩盖」同源。
  #    ⇒ 必须用 if/else，**让退出码原样传出**。
  if [ -n "$run" ]; then
    "$make" 0; "$run" >/dev/null 2>&1; local base=$?
    "$make" 1; "$run" >/dev/null 2>&1; local broken=$?
    "$make" 0; "$run" >/dev/null 2>&1; local restored=$?
  else
    "$make" 0; bash "scripts/$gate" >/dev/null 2>&1; local base=$?
    "$make" 1; bash "scripts/$gate" >/dev/null 2>&1; local broken=$?
    "$make" 0; bash "scripts/$gate" >/dev/null 2>&1; local restored=$?
  fi
  printf '  基线=%s 还原后=%s 违规时=%s\n' "$base" "$restored" "$broken"
  if [ "$base" = "0" ] && [ "$restored" = "0" ] && [ "$broken" != "0" ]; then
    note ok; printf '  ✔ 三读数齐全（绿/绿/红）\n'
  else
    note bad; printf '  ✘ 三读数不齐 —— 判据未确证（基线或还原不绿，或造了违规也不红）\n'
  fi
}

mk_sched() { # check-no-scheduled：生产源码里不出现 @Scheduled
  if [ "$1" = "1" ]; then
    printf 'import org.springframework.scheduling.annotation.Scheduled;\npublic class ZzGateSelfTest { @Scheduled void f() {} }\n' > "$TMP_JAVA"
  else rm -f "$TMP_JAVA"; fi
}
mk_handout() { # check-no-handout：FORBIDDEN_REGEX = Weak/Underdog/… × Bonus/Buff/…
  if [ "$1" = "1" ]; then
    printf 'public class ZzGateSelfTest { static final String N = "weakBonus"; }\n' > "$TMP_JAVA"
  else rm -f "$TMP_JAVA"; fi
}
mk_payment() { # check-no-payment-bypass：源码里出现米大师之外的支付入口
  if [ "$1" = "1" ]; then
    printf "export const zzGateSelfTest = 'alipay'\n" > "$TMP_TS"
  else rm -f "$TMP_TS" "$TMP_TS.meta"; fi
}
mk_reddot() { # check-no-scattered-reddot：散落的红点开关
  if [ "$1" = "1" ]; then
    printf "export const zzGateSelfTest = 'showRedDot'\n" > "$TMP_TS"
  else rm -f "$TMP_TS" "$TMP_TS.meta"; fi
}
mk_perm() { # check-permission-bits：requirePermission 的实参必须在 role_permission 表里
  # ⚠️ 门里的正则是 /"([A-Z_]+)"/g ⇒ **只认全大写**，写小写它匹配不到（会误判成"门坏了"）。
  if [ "$1" = "1" ]; then
    printf 'public class ZzGateSelfTest { void f() { requirePermission("scope", "ZZ_GATE_SELFTEST_NOT_IN_TABLE"); } }\n' > "$TMP_JAVA"
  else rm -f "$TMP_JAVA"; fi
}
mk_ts_meta() { # check-ts-meta：.ts 必须配 .ts.meta
  if [ "$1" = "1" ]; then
    printf 'export const zzGateSelfTest = 1\n' > "$TMP_TS"
  else rm -f "$TMP_TS" "$TMP_TS.meta"; fi
}
mk_dangling() { # check-dangling-test-refs：**只扫 git 已跟踪的文件** ⇒ 必须 git add 才看得见
  # ⚠️⚠️ 必须用 `git add`，**不能用 `git add -N`**（intent-to-add 只是登记路径、不放内容进索引）
  #    —— 本脚本第一版写成 `-N`，被它自己的三读数当场抓红（基线/还原 0、违规也 0）。
  if [ "$1" = "1" ]; then
    cp "$MJS/report-client-send-paths.mjs" "$TMP_MJS"
    # ⚠️ 被指向的类名**必须以 `Test` 结尾** —— 门的正则只认"测试类"形状。
    #    第一版写成 `…NoSuchClass` ⇒ 门不认 ⇒ 违规没被识别（第二版被三读数抓红）。
    printf '\n// 判据见 ZzGateSelfTestNoSuchTest\n' >> "$TMP_MJS"
    git add "$TMP_MJS" >/dev/null 2>&1
  else
    git rm -q --cached "$TMP_MJS" >/dev/null 2>&1
    rm -f "$TMP_MJS"
    git reset -q -- "$TMP_MJS" >/dev/null 2>&1
  fi
}

mk_bot_priv() { # check-no-bot-privilege：源码里不出现 isBot
  if [ "$1" = "1" ]; then
    printf 'public class ZzGateSelfTest { boolean f() { return isBot; } }\n' > "$TMP_JAVA"
  else rm -f "$TMP_JAVA"; fi
}
mk_layering() { # check-layering：领域层禁 import 框架 / 禁 Math.random|System.currentTimeMillis
  # ⚠️ 两段正则分开验：FORBIDDEN_IMPORT_REGEX 只认 **行首 import**（'^[[:space:]]*import …'），
  #    所以 import 行必须顶格、前面不能有别的代码。
  # ⚠️ 文件必须落在 PURE_MODULES 里的 game-core（见上方 JAVA_LAYER 的注释）。
  if [ "$1" = "1" ]; then
    printf 'import org.springframework.stereotype.Component;\npublic class ZzGateLayerSelfTest {}\n' > "$JAVA_LAYER"
  else rm -f "$JAVA_LAYER"; fi
}
mk_mathrandom() { # check-layering 的 FORBIDDEN_CALL_REGEX 分支（只查 FLOAT_MODULES，含 game-core）
  if [ "$1" = "1" ]; then
    printf 'public class ZzGateLayerSelfTest { double f() { return Math.random(); } }\n' > "$JAVA_LAYER"
  else rm -f "$JAVA_LAYER"; fi
}
mk_ws_blocking() { # check-layering 第 9 条：web.ws 不许直接依赖 store（推送线程上做阻塞 IO）
  # ⚠️ 夹具放 /d/tmp 而不是仓库里的 ws 包：check-package-path-predicates.sh 要求脚本里写的
  #    `…/src/main/java/com/…` 字面量**必须真实存在**，而违规文件只在违规那一相才存在。
  #    所以用 LAYERING_WS_DIR 环境变量口把门指到夹具目录（其余各门也是这个范式）。
  # ⚠️ 目录里必须有 ≥3 个 .java：门在少于 3 个时判"谓词失效"而红，那是另一条分支。
  if [ "$1" = "1" ]; then
    mkdir -p "$WS_D"
    printf 'package com.ironoath.web.ws;\npublic class A { }\n' > "$WS_D/A.java"
    printf 'package com.ironoath.web.ws;\npublic class B { }\n' > "$WS_D/B.java"
    printf 'package com.ironoath.web.ws;\nimport com.ironoath.web.store.mongo.MongoSocialStore;\npublic class ZzGateWsBlockingSelfTest { }\n' > "$WS_D/ZzGateWsBlockingSelfTest.java"
    export LAYERING_WS_DIR="$WS_D"
  else
    rm -rf "$WS_D"
    unset LAYERING_WS_DIR
  fi
}

mk_contract_defs() { # check-contract-defs：同名 def 的结构（去掉 description）必须一致
  # ⚠️ 走**可选目录口**（`node scripts/check-contract-defs.js <dir>`，17:40x 新加，
  #    照 check-config-refs.js 的样式；不传参时行为与改动前完全一致）
  #    ⇒ **零污染**：不碰 contract/proto 里任何入库契约。
  # ⚠️ def 必须写在 **`$defs`** 键下（脚本 L44 是 `doc.$defs || {}`）——
  #    写成 `defs` 会被读成「0 个 def 名」，门绿着但什么都没量到（本格实测踩过）。
  # ⚠️ 它有 `files.length < 15` 的下限 ⇒ 合法样本也要造够 15 份。
  local d=/d/tmp/probe753/gates-defs
  if [ "$1" = "1" ]; then
    rm -rf "$d"; mkdir -p "$d"
    local i
    for i in $(seq 1 15); do
      printf '{"type":"object","$defs":{"ZzCommon":{"type":"integer","description":"%s"}}\n}\n' "$i" > "$d/proto$i.schema.json"
    done
    # 让两份同名 def 结构不同（description 允许不同，其余不能不同）
    printf '{"type":"object","$defs":{"ZzCommon":{"type":"integer","description":"a"}}\n}\n' > "$d/proto16.schema.json"
    printf '{"type":"object","$defs":{"ZzCommon":{"type":"string","description":"b"}}\n}\n' > "$d/proto17.schema.json"
  fi
  GATE_ARGS_DEF=()
  if [ "$1" = "1" ]; then GATE_ARGS_DEF=("$d"); else rm -rf "$d"; GATE_ARGS_DEF=(); fi
}

three_arg() { # 带自定义执行方式的门：$1=门 $2=造违规函数 $3=执行函数 $4=说明
  GATE_MAKE="$2"; GATE_RUN="$3"
  three "$1" "$2" "$4"
  GATE_MAKE=""; GATE_RUN=""
}
GATE_ARGS_DEF=()
run_contract_defs() { node scripts/check-contract-defs.js "${GATE_ARGS_DEF[@]}"; }
three_arg check-contract-defs.sh \
          mk_contract_defs run_contract_defs '同名 def 结构必须一致（走可选目录口，零污染）'

mk_endpoint_paths() { # check-endpoint-paths：客户端绑的每个路径服务端必须真的有
  # ⚠️ 走**可选参数口**（`node scripts/check-endpoint-paths.js <java根> <GameApi文件>`，17:41x 新加）
  #    ⇒ **零污染**：不碰仓库里的控制器与客户端 API。
  local d=/d/tmp/probe753/gates-ep
  if [ "$1" = "1" ]; then
    rm -rf "$d"; mkdir -p "$d/java" "$d/ts"
    cat > "$d/java/ZzGateProbeController.java" <<'EOF'
package com.ironoath.probe;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.GetMapping;
@RestController
@RequestMapping("/zz/gateprobe")
public class ZzGateProbeController {
    @GetMapping("/ok") public String ok() { return "ok"; }
}
EOF
    printf "const A = '/zz/gateprobe/ok'\nconst B = '/zz/gateprobe/ghost'\n" > "$d/ts/api.ts"
  else rm -rf "$d"; fi
  EP_ARGS=()
  if [ "$1" = "1" ]; then EP_ARGS=("$d/java" "$d/ts/api.ts"); else EP_ARGS=(); fi
}
run_endpoint_paths() { node scripts/check-endpoint-paths.js "${EP_ARGS[@]}"; }
three_arg check-endpoint-paths.sh \
          mk_endpoint_paths run_endpoint_paths '客户端绑的路径服务端必须存在（走可选参数口，零污染）'

TC_D=/d/tmp/probe753/gates-tcov
mk_track_coverage() { # check-track-coverage：AppRoot 的每个面板动作都必须打点
  # ⚠️ 走**可选参数口**（`bash scripts/check-track-coverage.sh <AppRoot.ts> <TrackEvents.ts>`，23:2x 新加）
  #    ⇒ **零污染**：不碰仓库里的客户端源码。
  # ⚠️ `three` 的约定是 **`$1=1` 表示"植入违规"** ⇒ 这里直接造**不打点**的版本。
  # 同时覆盖显式 public、跨行签名和注释/字符串假调用。保留一个真调用作为对照。
  TC_ARGS=()
  if [ "$1" = "1" ]; then
    rm -rf "$TC_D"; mkdir -p "$TC_D"
    cat > "$TC_D/AppRoot.ts" <<'TS'
export class AppRoot {
  public async zzGateProbeClick(
    id: string,
  ): Promise<void> {
    // this.track(TRACK_EVENTS.zzGateProbeClick)
    this.send(id, 'this.track(TRACK_EVENTS.zzGateProbeClick)')
  }
  zzTracked() {
    this.track(this.ready ? TRACK_EVENTS.zzTracked : TRACK_EVENTS.zzPending)
  }
}
TS
    cat > "$TC_D/TrackEvents.ts" <<'TS'
export const TRACK_EVENTS = {
  zzGateProbeClick: 'zz_gate_probe_click',
  zzTracked: 'zz_tracked',
  zzPending: 'zz_pending',
} as const
TS
    TC_ARGS=("$TC_D/AppRoot.ts" "$TC_D/TrackEvents.ts")
  else
    rm -rf "$TC_D"
  fi
}
run_track_coverage() {
  if [ "${#TC_ARGS[@]}" = 0 ]; then
    bash scripts/check-track-coverage.sh
    return $?
  fi
  # three_arg 只看非零退出。输入解析错误、漏识别动作或误伤对照均须让该反例失败。
  local output rc
  output=$(bash scripts/check-track-coverage.sh "${TC_ARGS[@]}" 2>&1)
  rc=$?
  if [ "$rc" = 1 ] && [[ "$output" == *'（AppRoot 公开动作）：2 个'* ]] &&
     [[ "$output" == *'1 个面板动作没有埋点：zzGateProbeClick' ]] &&
     [[ "$output" == *'   - zz_gate_probe_click'* && "$output" != *'   - zz_tracked'* && "$output" != *'   - zz_pending'* ]]; then
    return 1
  fi
  return 0
}
three_arg check-track-coverage.sh \
          mk_track_coverage run_track_coverage 'AppRoot 每个面板动作都必须打点（走可选参数口，零污染）'

mk_package_size() { # check-package-size：首包 ≤ PERF_FIRST_PACKAGE_MAX_BYTES
  # ⚠️ 覆盖口用**环境变量**（PKGSIZE_GLOBAL_JSON / PKGSIZE_BUILD_DIR / PKGSIZE_SOURCE_DIR，23:4x 新加）
  #    ⇒ 不设这三个时逐字节等同改动前；设了就换成临时表与临时产物 ⇒ **零污染**。
  if [ "$1" = "1" ]; then
    rm -rf "$PS_D"; mkdir -p "$PS_D/build" "$PS_D/src"
    # 只含门会查的两个 id；预算压到 1000 字节，产物造 5KB ⇒ 必然超
    printf '{"rows":[{"id":"PERF_FIRST_PACKAGE_MAX_BYTES","value":1000},{"id":"PERF_TOTAL_PACKAGE_MAX_BYTES","value":100000}]}\n' > "$PS_D/global.json"
    head -c 5000 /dev/zero | tr '\0' 'x' > "$PS_D/build/blob.bin"
    printf 'aaaa' > "$PS_D/src/tiny.ts"
    export PKGSIZE_GLOBAL_JSON="$PS_D/global.json" PKGSIZE_BUILD_DIR="$PS_D/build" PKGSIZE_SOURCE_DIR="$PS_D/src"
  else
    unset PKGSIZE_GLOBAL_JSON PKGSIZE_BUILD_DIR PKGSIZE_SOURCE_DIR
    rm -rf "$PS_D"
  fi
}
run_package_size() { bash scripts/check-package-size.sh; }
three_arg check-package-size.sh \
          mk_package_size run_package_size '首包不得超过 PERF_FIRST_PACKAGE_MAX_BYTES（走环境变量口，零污染）'

mk_doc_counts() { # check-doc-counts：AGENTS.md 声明的门禁道数必须等于 check.sh 实际调用数
  # ⚠️ 走**环境变量口**（DOCCOUNT_CHECK_SH / DOCCOUNT_AGENTS_MD，2026-10-06 新加）⇒ **零污染**：
  #    不碰仓库里的 AGENTS.md 与 scripts/check.sh（后者正被别的会话改，动它就是搅在一起）。
  if [ "$1" = "1" ]; then
    rm -rf "$DC_D"; mkdir -p "$DC_D"
    # 违规态：脚本里 4 道，文档写 3 道
    printf 'bash scripts/check-a.sh\nbash scripts/check-b.sh\nbash scripts/check-c.sh\nbash scripts/check-d.sh\n' > "$DC_D/check.sh"
    printf '| 静态门（3 道）+ 客户端单测 | x |\n' > "$DC_D/AGENTS.md"
    export DOCCOUNT_CHECK_SH="$DC_D/check.sh" DOCCOUNT_AGENTS_MD="$DC_D/AGENTS.md"
  else
    unset DOCCOUNT_CHECK_SH DOCCOUNT_AGENTS_MD
    rm -rf "$DC_D"
  fi
}
run_doc_counts() { bash scripts/check-doc-counts.sh; }
three_arg check-doc-counts.sh \
          mk_doc_counts run_doc_counts '文档声明的门禁道数必须等于实际调用数（走环境变量口，零污染）'

SC_D=/d/tmp/probe753/gates-statuscounts
mk_doc_status_counts() { # check-doc-status-counts：台账声明的状态计数必须等于现跑数出来的
  # ⚠️ 走**环境变量口**（STATUSCOUNT_MATRIX / STATUSCOUNT_CHECKLIST）⇒ **零污染**：
  #    不碰仓库里的 验收矩阵.md / 上线检查清单.md（那两份正被别的会话翻状态）。
  # ⚠️ 违规态必须是**自洽但错位**的声明（3 = ✅3/🟡0/⬜0/其他0，实际 2 ✅ + 1 ⬜）：
  #    只把总数改错会先被「声明自身不自洽」那条挡住，测不到真正的比对分支。
  if [ "$1" = "1" ]; then
    rm -rf "$SC_D"; mkdir -p "$SC_D"
    {
      echo "> **现分布（夹具）**：编号行 3 = ✅ 3 / 🟡 0 / ⬜ 0 / 其他 0"
      echo "| 编号 | 项 | 状态 | 证据 |"
      echo "|---|---|---|---|"
      echo "| 1 | a | ✅ 自动验证 | x |"
      echo "| 2 | b | ✅ 自动验证 | x |"
      echo "| 3 | c | ⬜ 未验证 | x |"
    } > "$SC_D/matrix.md"
  else
    rm -rf "$SC_D"; mkdir -p "$SC_D"
    {
      echo "> **现分布（夹具）**：编号行 3 = ✅ 2 / 🟡 0 / ⬜ 1 / 其他 0"
      echo "| 编号 | 项 | 状态 | 证据 |"
      echo "|---|---|---|---|"
      echo "| 1 | a | ✅ 自动验证 | x |"
      echo "| 2 | b | ✅ 自动验证 | x |"
      echo "| 3 | c | ⬜ 未验证 | x |"
    } > "$SC_D/matrix.md"
  fi
  {
    echo "> **现计数（夹具）**：\`- [x]\` 1 / \`- [ ]\` 1"
    echo "- [x] done"
    echo "- [ ] todo"
  } > "$SC_D/checklist.md"
  export STATUSCOUNT_MATRIX="$SC_D/matrix.md" STATUSCOUNT_CHECKLIST="$SC_D/checklist.md"
}
run_doc_status_counts() { bash scripts/check-doc-status-counts.sh; }
three_arg check-doc-status-counts.sh \
          mk_doc_status_counts run_doc_status_counts '台账声明的状态计数必须等于现跑数出来的（走环境变量口，零污染）'
PC_D=/d/tmp/probe753/gates-prodcfg
mk_prod_config_secrets() { # check-prod-config-secrets：生产配置里不许出现明文凭据
  # ⚠️ 走**环境变量口**（PRODCFG_FILE）⇒ **零污染**：不碰仓库里的 application-prod.yml。
  # ⚠️ 正常态必须**够 6 处占位**：本门有「占位数量下限」，文件太瘦会先被那条挡住，
  #    测不到真正的明文判定分支；违规态因此保留全部 6 处占位，另加一行明文 secret。
  if [ "$1" = "1" ]; then
    rm -rf "$PC_D"; mkdir -p "$PC_D"
    cat > "$PC_D/prod.yml" <<'EOF'
ironoath:
  redis:
    address: ${IRONOATH_REDIS_ADDRESS}
  pay:
    app-key-prod: ${IRONOATH_PAY_APP_KEY_PROD:}
    offer-id: ${IRONOATH_PAY_OFFER_ID:}
    superapp-signature-secret: abcd1234efgh5678
  wechat:
    session-key-encryption-key: ${IRONOATH_WECHAT_SESSION_KEY_ENCRYPTION_KEY:}
spring:
  data:
    mongodb:
      uri: ${IRONOATH_MONGO_URI}
EOF
  else
    rm -rf "$PC_D"; mkdir -p "$PC_D"
    cat > "$PC_D/prod.yml" <<'EOF'
ironoath:
  redis:
    address: ${IRONOATH_REDIS_ADDRESS}
  pay:
    app-key-prod: ${IRONOATH_PAY_APP_KEY_PROD:}
    offer-id: ${IRONOATH_PAY_OFFER_ID:}
    env: ${IRONOATH_PAY_ENV:0}
  wechat:
    session-key-encryption-key: ${IRONOATH_WECHAT_SESSION_KEY_ENCRYPTION_KEY:}
spring:
  data:
    mongodb:
      uri: ${IRONOATH_MONGO_URI}
EOF
  fi
  export PRODCFG_FILE="$PC_D/prod.yml"
}
run_prod_config_secrets() { bash scripts/check-prod-config-secrets.sh; }
three_arg check-prod-config-secrets.sh \
          mk_prod_config_secrets run_prod_config_secrets '生产配置的敏感项必须是环境变量占位（走环境变量口，零污染）'
LR_D=/d/tmp/probe753/gates-ledgerrefs
mk_ledger_refs() { # check-ledger-refs：文档里「收口清单 #N」必须真落在台账里
  # ⚠️ 走**环境变量口**（LEDGER_REF_LEDGER / LEDGER_REF_DOCS）⇒ **零污染**：不碰仓库里那四份文档。
  # ⚠️ 两个规模下限都压到 1：夹具只有一两条引用，不压就会先被"反空转"那条挡住，
  #    测不到真正的"引用命中台账"分支（这也是 2026-11-13 手工四臂第一版踩的坑）。
  rm -rf "$LR_D"; mkdir -p "$LR_D"
  cp 收口清单.md "$LR_D/ledger.md"
  if [ "$1" = "1" ]; then
    printf '修收口清单 #9999 已落地。\n' > "$LR_D/doc.md"
  else
    printf '修收口清单 #759 已落地；另见 收口清单 #2304。\n' > "$LR_D/doc.md"
  fi
  export LEDGER_REF_LEDGER="$LR_D/ledger.md" LEDGER_REF_DOCS="$LR_D/doc.md" \
         LEDGER_REF_MIN_REFS=1 LEDGER_REF_MIN_LEDGER_IDS=1
}
run_ledger_refs() { bash scripts/check-ledger-refs.sh; }
three_arg check-ledger-refs.sh \
          mk_ledger_refs run_ledger_refs '文档里「收口清单 #N」引用必须落在台账里（走环境变量口，零污染）'
# check-probe-endpoint-coverage：客户端绑定路径里不许出现「没有任何探针驱动」的（#2519）
PEC_D=/d/tmp/probe753/gates-probecov
mk_probe_endpoint_coverage() {
  # ⚠️ 走**环境变量口**（PROBE_COVERAGE_PATHS_JSON / PROBE_COVERAGE_TOOLS_DIR / PROBE_COVERAGE_MAX_UNDRIVEN）
  #    ⇒ **零污染**：不碰真清单、不碰 tools/。
  # ⚠️ 违规态只比上限多 1 条（2 条路径里 1 条没人驱动、上限 0）：夹具一多，报错正文会把真正的红点淹掉。
  rm -rf "$PEC_D"; mkdir -p "$PEC_D/tools"
  # ⚠️ 这里的「驱动」必须是**代码**里的字面量：`#2522` 之后注释不再算驱动
  #    （夹具原来只写一行注释 `// 只驱动 /stage/list`，剥注释后它自己就变成"没人驱动"，
  #     基线当场退 1 —— 这条夹具也顺带证明了剥注释真的生效）。
  printf 'const r = await call("/stage/list")\n' > "$PEC_D/tools/zzz-driver.mjs"
  printf '["/stage/list","/army/list"]\n' > "$PEC_D/paths-two.json"
  printf '["/stage/list"]\n' > "$PEC_D/paths-one.json"
  if [ "$1" = "1" ]; then PEC_JSON="$PEC_D/paths-two.json"; else PEC_JSON="$PEC_D/paths-one.json"; fi
  export PROBE_COVERAGE_PATHS_JSON="$PEC_JSON" PROBE_COVERAGE_TOOLS_DIR="$PEC_D/tools" \
         PROBE_COVERAGE_MAX_UNDRIVEN=0 PROBE_COVERAGE_MIN_PATHS=1 PROBE_COVERAGE_MIN_PROBES=1
}
run_probe_endpoint_coverage() { bash scripts/check-probe-endpoint-coverage.sh; }
three_arg check-probe-endpoint-coverage.sh \
          mk_probe_endpoint_coverage run_probe_endpoint_coverage '客户端绑定的路径不许出现没人驱动的（走环境变量口，零污染）'

# check-probe-endpoint-coverage 的第二条夹具（#2522）：**只在注释里提到路径**的探针不算驱动。
# 一个夹具不够用：上面那条测的是「无驱动超上限」，测不到「注释被当成驱动」这条误判 ——
# 而 #2522 现跑抓到的正是后者（`/nation/relations` 只因一句注释就被算成有驱动）。
# 判据设计：夹具里一条路径只在注释中出现、另有一条在代码里真出现。
#   正常态（$1=0）上限 1 ⇒ 无驱动恰好 1 条 ⇒ 绿；
#   违规态（$1=1）上限 0 ⇒ 正确实现下无驱动 1 > 0 ⇒ 红；
#   若「注释也算驱动」这个 bug 回来了，无驱动会变 0 ⇒ 门绿 ⇒ 这条夹具当场报「造了违规也不红」。
PEC2_D=/d/tmp/probe753/gates-probecov-comments
mk_probe_coverage_comment_only() {
  rm -rf "$PEC2_D"; mkdir -p "$PEC2_D/tools"
  printf '// 只解释背景：`GET /zzz/comment-only` 将来要验，本文件从不调用它\nconsole.log(1)\n' > "$PEC2_D/tools/zzz-comment-only.mjs"
  printf 'const r = await call("/zzz/real-code")\n' > "$PEC2_D/tools/zzz-real-code.mjs"
  printf '["/zzz/comment-only","/zzz/real-code"]\n' > "$PEC2_D/paths.json"
  export PROBE_COVERAGE_PATHS_JSON="$PEC2_D/paths.json" PROBE_COVERAGE_TOOLS_DIR="$PEC2_D/tools" \
         PROBE_COVERAGE_MIN_PATHS=1 PROBE_COVERAGE_MIN_PROBES=1
  if [ "$1" = "1" ]; then
    export PROBE_COVERAGE_MAX_UNDRIVEN=0
  else
    export PROBE_COVERAGE_MAX_UNDRIVEN=1
  fi
}
run_probe_coverage_comment_only() { bash scripts/check-probe-endpoint-coverage.sh; }
three_arg check-probe-endpoint-coverage.sh \
          mk_probe_coverage_comment_only run_probe_coverage_comment_only '只在注释里提到的路径不算有探针驱动（#2522）'

# check-comment-endpoint-claims（#2523）：注释里断言「服务端没有 X」时，X 不许真的存在。
# 判据设计：夹具里写着「服务端没有只读的 `<真路径>`」。
#   正常态（$1=0）其实**还是要红** —— 这条门的"绿"只可能来自"没有这种注释"，
#   所以夹具用两条臂分别喂不同事实：把「真路径」换成一条假路径就绿。
#   为保持 three_arg 的「基线绿 / 还原绿 / 违规红」形状，这里改喂**两份目录**：
#   正常态扫 clean 目录（断言一条不存在的路径）⇒ 绿；违规态扫 dirty 目录（断言真路径）⇒ 红。
CEC_D=/d/tmp/probe753/gates-commentclaims
mk_comment_endpoint_claims() {
  rm -rf "$CEC_D"; mkdir -p "$CEC_D/clean" "$CEC_D/dirty"
  printf '/**\n * 服务端没有 `/zzz/not-a-real-endpoint` 这条路径，所以这里用本地回退。\n */\nexport const FALLBACK = 1\n' > "$CEC_D/clean/Fine.ts"
  # ⚠️ 真路径要**分两段拼**：本文件被自己扫到，写整条会让基线当场红。
  printf '/**\n * 服务端没有只读的 `%s%s`。\n */\nexport function build(rows: string[] | null): string[] { return rows ?? [] }\n' \
    "/nation" "/relations" > "$CEC_D/dirty/Stale.ts"
  if [ "$1" = "1" ]; then
    export COMMENT_CLAIMS_DIRS="$CEC_D/dirty"
  else
    export COMMENT_CLAIMS_DIRS="$CEC_D/clean"
  fi
  export COMMENT_CLAIMS_MIN_FILES=1 COMMENT_CLAIMS_MIN_BOUND=100
}
run_comment_endpoint_claims() { bash scripts/check-comment-endpoint-claims.sh; }
three_arg check-comment-endpoint-claims.sh \
          mk_comment_endpoint_claims run_comment_endpoint_claims '注释断言不存在的端点不许真的存在（#2523）'

# check-tool-syntax（#2524）：tools/ 下每个脚本都得能被 node 解析。
# 判据设计：正常态放两份能解析的脚本（.mjs + .js）⇒ 绿；
#          违规态放一份少右括号的 ⇒ 红（真实后果：这一份探针等于不存在，且没人会立刻发现）。
# ⚠️ 下限压到 1：夹具只有一两个文件，真实仓库下限是 120。
TS_D=/d/tmp/probe753/gates-toolsyntax
mk_tool_syntax() {
  rm -rf "$TS_D"; mkdir -p "$TS_D"
  printf 'const ok = 1\nconsole.log(ok)\n' > "$TS_D/ok.mjs"
  if [ "$1" = "1" ]; then
    printf 'function broken(a {\n  return a\n}\n' > "$TS_D/broken.mjs"
  else
    printf 'const alsoOk = 2\nconsole.log(alsoOk)\n' > "$TS_D/ok2.js"
  fi
  export TOOLSYNTAX_DIRS="$TS_D" TOOLSYNTAX_MIN_FILES=1
}
run_tool_syntax() { bash scripts/check-tool-syntax.sh; }
three_arg check-tool-syntax.sh \
          mk_tool_syntax run_tool_syntax 'tools 下的脚本必须能被 node 解析（#2524）'

# check-social-event-literals（#2531）：服务端推的社交事件取值必须在契约枚举里。
# 判据设计：正常态源码推 SQUAD_JOINED（枚举里有）⇒ 绿；
#          违规态源码推 SQUAD_LEADER_CHANGED（枚举里没有）⇒ 红。
# 真实后果：字符串存得进库、测试只断言字符串，所以一路绿；爆炸推迟到序列化那一刻，
#          表现是新队长读 /social/summary 整包 1001、data 为 null（看不到小队也看不到红点）。
# ⚠️ 下限全部压到 1：夹具只有一份 schema、一个 java 文件，真实仓库是 19 个取值、12 处字面量。
SEL_D=/d/tmp/probe753/gates-socialevent
mk_social_event_literals() {
  rm -rf "$SEL_D"; mkdir -p "$SEL_D/service"
  cat > "$SEL_D/schema.json" <<'JSON'
{"$defs":{"SocialEventType":{"enum":["SQUAD_JOINED","PRIVATE_MESSAGE"]}}}
JSON
  if [ "$1" = "1" ]; then
    printf 'class S { void f() { event("SQUAD_LEADER_CHANGED", 1); } }\n' > "$SEL_D/service/S.java"
  else
    printf 'class S { void f() { event("SQUAD_JOINED", 1); } }\n' > "$SEL_D/service/S.java"
  fi
  export SOCIAL_EVENT_SCHEMA="$SEL_D/schema.json" SOCIAL_EVENT_SRC="$SEL_D/service"
  export SOCIAL_EVENT_MIN_LITERALS=1 SOCIAL_EVENT_MIN_ENUM=1
}
run_social_event_literals() { bash scripts/check-social-event-literals.sh; }
three_arg check-social-event-literals.sh \
          mk_social_event_literals run_social_event_literals '服务端推的社交事件取值必须在契约枚举里（#2531）'

mk_pkg_path_predicates() { # check-package-path-predicates：量具里写死的包路径谓词必须命中真实文件/目录
  # ⚠️ 走**环境变量口**（PKGPATH_SCAN_DIRS / PKGPATH_SERVER_DIR，2026-10-06 新加）⇒ **零污染**：
  #    不碰仓库里的 17 条门禁字面量路径，也不动 Java 源码树。
  # ⚠️ 违规夹具里**必须同时放一条合法的 exec.mainClass**：本门有「每族谓词命中数 > 0」的下限，
  #    少了它会让判红变成"两条都不成立"，红点归因不到①（本仓做法：植入要逐条干净 FAIL）。
  if [ "$1" = "1" ]; then
    rm -rf "$PP_D"; mkdir -p "$PP_D"
    # ⚠️ 幽灵路径必须**分两段拼出来**：本仓库自身的 `scripts/` 就在被扫范围内，
    #    一条完整的假路径写进本文件 ⇒ 基线自己就红（本轮被三读数的第一读数当场抓到）。
    printf 'const ghost = "%s/%s"\n' \
      'server/game-web/src/main/java/com/ironoath' 'zzgateprobe/NoSuch.java' > "$PP_D/a.js"
    printf 'mvn -Dexec.mainClass=com.ironoath.codegen.ContractGenMain\n' >> "$PP_D/a.js"
    export PKGPATH_SCAN_DIRS="$PP_D"
  else
    unset PKGPATH_SCAN_DIRS
    rm -rf "$PP_D"
  fi
}
run_pkg_path_predicates() { bash scripts/check-package-path-predicates.sh; }
three_arg check-package-path-predicates.sh \
          mk_pkg_path_predicates run_pkg_path_predicates '量具写死的包路径谓词必须命中真实路径（走环境变量口，零污染）'

mk_client_send_paths() { # check-client-send-paths：GameApi 的每个发送口都必须有生产调用点
  # ⚠️ 走**四个环境变量口**（SENDPATHS_CLIENT / TESTS / TOOLS / API，2026-10-06 加在报告器上）
  #    ⇒ **零污染**：不往客户端源码里植死方法，也不读真 GameApi。
  # ⚠️ 违规态 = 夹具里 `beta()` **没有任何生产调用点**；`alpha()` 必须被 prod.ts 调到，
  #    否则两条方法都成缺口，红点归因不到"新增没人调的发送口"这一形状。
  if [ "$1" = "1" ]; then
    rm -rf "$SP_D"; mkdir -p "$SP_D/client" "$SP_D/tests" "$SP_D/tools"
    printf 'export class GameApi {\n  alpha(): void {}\n  beta(): void {}\n}\n' > "$SP_D/client/GameApi.ts"
    printf 'export function go(api: any) { return api.alpha() }\n' > "$SP_D/client/prod.ts"
    export SENDPATHS_CLIENT="$SP_D/client" SENDPATHS_TESTS="$SP_D/tests" \
           SENDPATHS_TOOLS="$SP_D/tools" SENDPATHS_API="$SP_D/client/GameApi.ts"
  else
    unset SENDPATHS_CLIENT SENDPATHS_TESTS SENDPATHS_TOOLS SENDPATHS_API
    rm -rf "$SP_D"
  fi
}
run_client_send_paths() { bash scripts/check-client-send-paths.sh; }
three_arg check-client-send-paths.sh \
          mk_client_send_paths run_client_send_paths 'GameApi 每个发送口都必须有人调（走环境变量口，零污染）'

# check-client-dead-callbacks：视图声明的 on* 回调必须真的有人**调用**（#770 那一族）。
# ⚠️ 这道门原先**不在 harness 里** ⇒ 它的「能红」只靠门自己的 --self-test（手动跑），
#    CI 侧没有任何机制证明它会红 ⇒ 谓词烂掉也只会安静地一直绿。
# ⚠️ 走 DEADCALL_SCAN_DIRS 口（2026-10-19 加在门上，并支持绝对路径）⇒ 零污染：不碰真客户端源码。
# 违规态 = 假树里 onDead 没有任何调用点；onLive 必须被调到，
# 否则两条都成缺口，红点归因不到「新增没人调的回调」这一形状。
DC_D=/d/tmp/probe753/gates-deadcall
mk_dead_callbacks() {
  if [ "$1" = "1" ]; then
    rm -rf "$DC_D"; mkdir -p "$DC_D"
    printf 'export class V {\n  onDead: (() => void) | null = null\n  onLive: (() => void) | null = null\n}\n' > "$DC_D/V.ts"
    printf 'export function use(v: V) { v.onLive?.() }\n' > "$DC_D/use.ts"
    export DEADCALL_SCAN_DIRS="$DC_D"
  else
    unset DEADCALL_SCAN_DIRS
    rm -rf "$DC_D"
  fi
}
run_dead_callbacks() { bash scripts/check-client-dead-callbacks.sh; }
three_arg check-client-dead-callbacks.sh \
          mk_dead_callbacks run_dead_callbacks '视图声明的 on* 回调必须有人调用（走 DEADCALL_SCAN_DIRS 口，零污染）'

# check-client-iter-spread：客户端不得对**迭代器**做 spread（Cocos 的 SWC loose 假设不展开迭代器 ⇒ 面板画不出来）。
# ⚠️ 走 ITERSPREAD_SCAN_DIR 口（2026-10-19 加在门上）⇒ 零污染：不往真客户端源码里植死代码。
# 违规态 = 假树里一条 `[...m.values()]`；再放一条合规的（数组 spread 不算违规），
# 这样红点能归因到「迭代器 spread」这一形状，而不是「扫到文件就红」。
IS_D=/d/tmp/probe753/gates-iterspread
mk_iter_spread() {
  if [ "$1" = "1" ]; then
    rm -rf "$IS_D"; mkdir -p "$IS_D"
    printf 'export const bad = [...m.values()]\n' > "$IS_D/bad.ts"
    printf 'export const fine = [...plainArray]\n' > "$IS_D/fine.ts"
    export ITERSPREAD_SCAN_DIR="$IS_D"
  else
    unset ITERSPREAD_SCAN_DIR
    rm -rf "$IS_D"
  fi
}
run_iter_spread() { bash scripts/check-client-iter-spread.sh; }
three_arg check-client-iter-spread.sh \
          mk_iter_spread run_iter_spread '客户端不得对迭代器做 spread（走 ITERSPREAD_SCAN_DIR 口，零污染）'

# check-player-copy-jargon：玩家看得见的文案里不得出现工程黑话。
# ⚠️ 走 JARGON_SCAN_DIRS 口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假树里一条含 'ScrollView' 的**字符串字面量**（黑话表里就有这个词）；
# 另一条放合规文案，红点才能归因到「黑话」而不是「扫到文件就红」。
PJ_D=/d/tmp/probe753/gates-jargon
mk_player_jargon() {
  if [ "$1" = "1" ]; then
    rm -rf "$PJ_D"; mkdir -p "$PJ_D"
    printf 'export const t = %s\n' "'另有 2 项未显示（长列表需要 ScrollView）'" > "$PJ_D/bad.ts"
    printf 'export const ok = %s\n' "'木材 +100'" > "$PJ_D/fine.ts"
    export JARGON_SCAN_DIRS="$PJ_D"
  else
    unset JARGON_SCAN_DIRS
    rm -rf "$PJ_D"
  fi
}
run_player_jargon() { bash scripts/check-player-copy-jargon.sh; }
three_arg check-player-copy-jargon.sh \
          mk_player_jargon run_player_jargon '玩家可见文案禁工程黑话（走 JARGON_SCAN_DIRS 口，零污染）'

# check-error-codes：错误码必须唯一且落在声明的段位里。
# ⚠️ 走 ERRORCODES_SERVER_DIR 口（2026-10-19 加在门上）⇒ 零污染：不往真 server 源码里植死枚举。
# ⚠️ 夹具必须**造出完整形状**：这道门有两道下限守卫（类注释里至少 15 个段位、至少 100 个码声明），
# 少一个就变成「下限守卫先红」⇒ 红点归因不到「码值重复」这一形状。
# 违规态 = 100 个互不重复、都在首段位内的码 + **一对重复**（1050 落在 1000~1099 内 ⇒ 段位判据不抢红点）。
EC_D=/d/tmp/probe753/gates-errcodes
mk_error_codes() {
  if [ "$1" = "1" ]; then
    rm -rf "$EC_D"; mkdir -p "$EC_D/common"
    {
      echo 'public enum ErrorCode {'
      i=0
      while [ "$i" -lt 15 ]; do
        echo "  // 段位 $((1000 + i * 100))~$((1099 + i * 100))"
        i=$((i + 1))
      done
      i=0
      while [ "$i" -lt 100 ]; do
        echo "  CODE_$i($((1000 + i)), \"码 $i\");"
        i=$((i + 1))
      done
      echo '  DUP_A(1050, "重复的码值");'
      echo '  DUP_B(1050, "重复的码值");'
      echo '}'
    } > "$EC_D/common/ErrorCode.java"
    export ERRORCODES_SERVER_DIR="$EC_D"
  else
    unset ERRORCODES_SERVER_DIR
    rm -rf "$EC_D"
  fi
}
run_error_codes() { bash scripts/check-error-codes.sh; }
three_arg check-error-codes.sh \
          mk_error_codes run_error_codes '错误码唯一且落在段位内（走 ERRORCODES_SERVER_DIR 口，零污染）'

# check-view-child-index：视图里取子节点不许用**位置索引**（孩子顺序一变就取错那个）。
# ⚠️ 走 VIEW_DIR 口（门上本来就有）⇒ 零污染：夹具放 /d/tmp。
# 违规态 = 假树里一个**不在基线表里**的新文件用 children[0] 取子节点
# （基线注释写明「新增文件必须从 0 开始」⇒ 一处即超；文件名不用基线里那几个，才不会撞单文件基线）。
VI_D=/d/tmp/probe753/gates-viewidx
mk_view_child_index() {
  if [ "$1" = "1" ]; then
    rm -rf "$VI_D"; mkdir -p "$VI_D"
    printf 'export class ZzProbeView {\n  a() { return this.node.children[0] }\n  b() { return this.node.children[0] }\n  c() { return this.node.children[0] }\n}\n' > "$VI_D/ZzProbeView.ts"
    export VIEW_DIR="$VI_D"
  else
    unset VIEW_DIR
    rm -rf "$VI_D"
  fi
}
run_view_child_index() { bash scripts/check-view-child-index.sh; }
three_arg check-view-child-index.sh \
          mk_view_child_index run_view_child_index '视图取子节点不许用位置索引（走 VIEW_DIR 口，零污染）'

# check-checklist-table：收口清单的表格每行单元格不得多于表头（多出来的会被**整格丢掉且不报错**）。
# ⚠️ 门脚本把文件名写死成「收口清单.md」，但它的 .js 本来就吃 argv[2] ⇒ 这里直接调 .js，
#    用 CL_TABLE_FILE 区分基线态（真清单）与违规态（假清单）⇒ 零污染，不动真清单。
CT_F=/d/tmp/probe753/gates-checklist-table.md
mk_checklist_table() {
  if [ "$1" = "1" ]; then
    rm -f "$CT_F"
    printf '| 格 | 提交 |\n|---|---|\n| 多了一格 | B | C |\n' > "$CT_F"
    export CL_TABLE_FILE="$CT_F"
  else
    unset CL_TABLE_FILE
    rm -f "$CT_F"
  fi
}
run_checklist_table() {
  if [ -n "${CL_TABLE_FILE:-}" ]; then
    node scripts/check-checklist-table.js "$CL_TABLE_FILE"
  else
    node scripts/check-checklist-table.js 收口清单.md
  fi
}
three_arg check-checklist-table.sh \
          mk_checklist_table run_checklist_table '收口清单表格每行单元格不得多于表头（走 CL_TABLE_FILE 口，零污染）'

# check-config-refs：配置表之间的引用外键必须成立（悬空外键的后果是「发了个不存在的东西」，
# 玩家只当 bug 报上来，不会报错）。
# ⚠️ 门脚本把配置目录写死成 contract/config，但它的 .js 本来就吃 argv[2]（作者原话：
# 「换一份配置目录跑，用来验证这份检查真的会红，而不必先弄脏仓库里的表」）⇒ 这里直接调 .js。
# ⚠️ 夹具是**真配置目录的副本 + 只改一行**（activity.json 的 rewardItemId 指到不存在的道具），
# 而不是造假表：假表会先红在「item 表读不到或为空」这个下限守卫上，红点归因不到悬空外键。
CR_D=/d/tmp/probe753/gates-configrefs
mk_config_refs() {
  if [ "$1" = "1" ]; then
    rm -rf "$CR_D"; cp -r contract/config "$CR_D"
    node -e 'const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));if(j.rows&&j.rows[0])j.rows[0].rewardItemId="no_such_item_zz";fs.writeFileSync(p,JSON.stringify(j,null,2));' "$CR_D/activity.json"
    export CONFIG_REFS_DIR="$CR_D"
  else
    unset CONFIG_REFS_DIR
    rm -rf "$CR_D"
  fi
}
run_config_refs() {
  if [ -n "${CONFIG_REFS_DIR:-}" ]; then
    node scripts/check-config-refs.js "$CONFIG_REFS_DIR"
  else
    node scripts/check-config-refs.js
  fi
}
three_arg check-config-refs.sh \
          mk_config_refs run_config_refs '配置表引用外键必须成立（走 CONFIG_REFS_DIR 口，零污染）'

# check-mongo-set-coverage：Mongo 存档的 save 必须覆盖 Document 的**每一个字段**
# （漏字段 = 静默丢档：写进去的东西读出来是空的，而没有任何报错）。
# ⚠️ 走 MONGOSET_DIR 口（2026-10-19 加在门上）⇒ 零污染：不往真 mongo 存储源码里植死文档类。
# 违规态 = 假树里一对文件：Document 有两个字段，而那个唯一写它的 Store 只 set 了一个 ⇒ 漏字段。
MS_D=/d/tmp/probe753/gates-mongoset
mk_mongo_set_coverage() {
  if [ "$1" = "1" ]; then
    rm -rf "$MS_D"; mkdir -p "$MS_D"
    printf 'package com.ironoath.web.store.mongo;\n\npublic record ZzProbeDocument(String id, String nickname) {}\n' > "$MS_D/ZzProbeDocument.java"
    printf 'package com.ironoath.web.store.mongo;\n\npublic class MongoZzProbeStore {\n  Class<?> documentType() { return ZzProbeDocument.class; }\n  void save(ZzProbeDocument d) {\n    org.springframework.data.mongodb.core.query.Update.set("id", d.id());\n  }\n}\n' > "$MS_D/MongoZzProbeStore.java"
    export MONGOSET_DIR="$MS_D"
  else
    unset MONGOSET_DIR
    rm -rf "$MS_D"
  fi
}
run_mongo_set_coverage() { node scripts/check-mongo-set-coverage.js; }
three_arg check-mongo-set-coverage.sh \
          mk_mongo_set_coverage run_mongo_set_coverage 'Mongo save 必须覆盖 Document 每个字段（走 MONGOSET_DIR 口，零污染）'

# check-rank-payload：榜分页的单响应**在最坏情况下**也不超过 PERF_PAYLOAD_MAX_BYTES
# （量的是上界：每页条数 × 一条最坏行 + 信封；跟着表走，不是写死的数字）。
# ⚠️ 走 RANK_PAYLOAD_ROOT 口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = **真 global.json 的副本**里把 RANK_PAGE_SIZE_MAX 从 20 改成 200
# （脚本注释原话：「把 RANK_PAGE_SIZE_MAX 从 20 改成 40（或把 PERF_PAYLOAD_MAX_BYTES 调小）这个脚本就退 1」）⇒ 红点明确。
RP_D=/d/tmp/probe753/gates-rankpayload
mk_rank_payload() {
  if [ "$1" = "1" ]; then
    mkdir -p "$RP_D/contract/config"
    cp contract/config/global.json "$RP_D/contract/config/global.json"
    node -e 'const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));for(const r of (j.rows||[]))if(r.id==="RANK_PAGE_SIZE_MAX")r.value=200;fs.writeFileSync(p,JSON.stringify(j,null,2));' "$RP_D/contract/config/global.json"
    export RANK_PAYLOAD_ROOT="$RP_D"
  else
    unset RANK_PAYLOAD_ROOT
    rm -f "$RP_D/contract/config/global.json"
  fi
}
run_rank_payload() { bash scripts/check-rank-payload.sh; }
three_arg check-rank-payload.sh \
          mk_rank_payload run_rank_payload '榜分页最坏响应不得超过预算（走 RANK_PAYLOAD_ROOT 口，零污染）'

# check-search-radius：目标搜索的半径这条通道必须**两端都还在**
# （客户端有注入调用 + 契约带齐 radiusMin/radiusDefault/radiusMax），少一端半径就退回恒 0，
# 面板永远空着而界面一切正常（台账 #353 那一族）。
# ⚠️ 走 SEARCH_RADIUS_CLIENT_DIR / SEARCH_RADIUS_SCHEMA 两个口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假客户端目录里**没有** `.setRadiusBounds(`，而假契约**带齐**三个 radius 字段
# ⇒ 红点精确落在「客户端没有任何一处调用 setRadiusBounds」，不会被契约那一半抢走。
SR_D=/d/tmp/probe753/gates-searchradius
mk_search_radius() {
  if [ "$1" = "1" ]; then
    mkdir -p "$SR_D/client"
    printf 'export const probe = 1\n' > "$SR_D/client/ZzProbe.ts"
    printf '{\n  "radiusMin": 1,\n  "radiusDefault": 3,\n  "radiusMax": 9\n}\n' > "$SR_D/world.schema.json"
    export SEARCH_RADIUS_CLIENT_DIR="$SR_D/client"
    export SEARCH_RADIUS_SCHEMA="$SR_D/world.schema.json"
  else
    unset SEARCH_RADIUS_CLIENT_DIR SEARCH_RADIUS_SCHEMA
    rm -f "$SR_D/client/ZzProbe.ts" "$SR_D/world.schema.json"
  fi
}
run_search_radius() { bash scripts/check-search-radius.sh; }
three_arg check-search-radius.sh \
          mk_search_radius run_search_radius '目标搜索半径的上下界两端都必须在（走 SEARCH_RADIUS_* 口，零污染）'

# check-track-dictionary：代码里打的每个事件名都必须在看板文档 §七 的事件字典里有定义
# （缺一条 ⇒ 运营侧看不到这条数据；而「为了让门变绿就删字典行」等于丢掉还在收的历史定义）。
# ⚠️ 走 TRACK_DICT_EVENTS / TRACK_DICT_DOC 两个口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假事件表里有一个事件名，而假看板文档的字典表里**只有别的**事件
# ⇒ 红点精确落在「N 个事件里有 1 个没进字典」，而不是「一条都没解析出来」。
TD_D=/d/tmp/probe753/gates-trackdict
mk_track_dictionary() {
  if [ "$1" = "1" ]; then
    mkdir -p "$TD_D"
    printf 'export const TRACK_EVENTS = {\n  zzProbe: %s,\n} as const\n' "'zz_probe_event'" > "$TD_D/TrackEvents.ts"
    printf '## 七、事件字典\n\n| 事件名 | 触发时机 | 关键参数 |\n|---|---|---|\n| `other_event` | 别的 | 无 |\n' > "$TD_D/dashboard.md"
    export TRACK_DICT_EVENTS="$TD_D/TrackEvents.ts"
    export TRACK_DICT_DOC="$TD_D/dashboard.md"
  else
    unset TRACK_DICT_EVENTS TRACK_DICT_DOC
    rm -f "$TD_D/TrackEvents.ts" "$TD_D/dashboard.md"
  fi
}
run_track_dictionary() { bash scripts/check-track-dictionary.sh; }
three_arg check-track-dictionary.sh \
          mk_track_dictionary run_track_dictionary '事件名必须在看板文档的事件字典里有定义（走 TRACK_DICT_* 口，零污染）'

# check-track-params：`this.track(...)` 传的每个参数键都必须在看板文档 §七 该事件的参数列里有定义
# （参数没写进文档 ⇒ 运营侧看不懂这一列到底传了什么；反过来「把参数从文档里删掉」= 把口径丢掉）。
# ⚠️ 走 TRACK_PARAMS_EVENTS / TRACK_PARAMS_DOC / TRACK_PARAMS_SCRIPTS 三个口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假客户端源码里 `this.track(TRACK_EVENTS.zzProbe, { zzSecret: 1 })` 传了一个键，
# 而假看板文档该事件的参数列里**没有**这个键 ⇒ 红点精确落在「参数没文档化」。
TP_D=/d/tmp/probe753/gates-trackparams
mk_track_params() {
  if [ "$1" = "1" ]; then
    mkdir -p "$TP_D/scripts"
    printf 'export const TRACK_EVENTS = {\n  zzProbe: %s,\n} as const\n' "'zz_probe_event'" > "$TP_D/TrackEvents.ts"
    printf '## 七、事件字典\n\n| 事件名 | 触发时机 | 关键参数 |\n|---|---|---|\n| `zz_probe_event` | 别的 | `documentedParam` |\n' > "$TP_D/dashboard.md"
    printf 'export function probe() {\n  this.track(TRACK_EVENTS.zzProbe, { zzSecret: 1 })\n}\n' > "$TP_D/scripts/probe.ts"
    export TRACK_PARAMS_EVENTS="$TP_D/TrackEvents.ts"
    export TRACK_PARAMS_DOC="$TP_D/dashboard.md"
    export TRACK_PARAMS_SCRIPTS="$TP_D/scripts"
  else
    unset TRACK_PARAMS_EVENTS TRACK_PARAMS_DOC TRACK_PARAMS_SCRIPTS
    rm -f "$TP_D/TrackEvents.ts" "$TP_D/dashboard.md" "$TP_D/scripts/probe.ts"
  fi
}
run_track_params() { node scripts/check-track-params.js; }
three_arg check-track-params.sh \
          mk_track_params run_track_params 'track 传的参数必须在看板文档该事件的参数列里有定义（走 TRACK_PARAMS_* 口，零污染）'

# check-balance-sim-config-sync：模拟器里凡与配置表重复的数值都必须从表读，不得硬编
# （硬编的模拟器照常输出一整套读数，却全是按旧值算的，而没有任何测试会红 —— #592/#593 的结论就建立在错的输入上）。
# ⚠️ 走 BALANCE_SIM_CLI / BALANCE_SIM_BUILDING / BALANCE_SIM_RESOURCE 三个口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假模拟器源码把仓容写成**硬编码字面量**（getOrDefault("cap-base", "1000")）+ 真表副本
# ⇒ 红点落在「capBase 又变回硬编码字面量了」（表里的真值与源码里的字面量并排打出）。
BS_D=/d/tmp/probe753/gates-balancesim
mk_balance_sim_config_sync() {
  if [ "$1" = "1" ]; then
    mkdir -p "$BS_D"
    cp contract/config/building.json "$BS_D/building.json"
    cp contract/config/resource.json "$BS_D/resource.json"
    cat > "$BS_D/BalanceCli.java" <<'EOF'
package com.ironoath.battle.sim;

public final class BalanceCli {
    public static void main(String[] args) {
        // 违规样本：仓容基数写成了字面量，而不是从 BuildingCfg 的 warehouse 行读。
        String capBase = getOrDefault("cap-base", "1000");
    }

    private static String getOrDefault(String key, String fallback) {
        return fallback;
    }
}
EOF
    export BALANCE_SIM_CLI="$BS_D/BalanceCli.java"
    export BALANCE_SIM_BUILDING="$BS_D/building.json"
    export BALANCE_SIM_RESOURCE="$BS_D/resource.json"
  else
    unset BALANCE_SIM_CLI BALANCE_SIM_BUILDING BALANCE_SIM_RESOURCE
    rm -f "$BS_D/BalanceCli.java" "$BS_D/building.json" "$BS_D/resource.json"
  fi
}
run_balance_sim_config_sync() { node scripts/check-balance-sim-config-sync.js; }
three_arg check-balance-sim-config-sync.sh \
          mk_balance_sim_config_sync run_balance_sim_config_sync '模拟器不得硬编与配置表重复的数值（走 BALANCE_SIM_* 口，零污染）'

# check-balance-sim-tech-sync：模拟器的科技加成必须从 tech 表读（写成常量就会「照常报数、却全是错的」，
# 与 #594 initCap / #596 完全同族）。⚠️ 走 BALANCE_SIM_TECH_CLI 口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假模拟器源码里**没有** --tech-level 的解析 ⇒ 红点落在「reads --tech-level from options」。
BT_D=/d/tmp/probe753/gates-balancesimtech
mk_balance_sim_tech_sync() {
  if [ "$1" = "1" ]; then
    mkdir -p "$BT_D"
    cat > "$BT_D/BalanceCli.java" <<'EOF'
package com.ironoath.battle.sim;

public final class BalanceCli {
    public static void main(String[] args) {
        // 违规样本：--tech-level 的解析不见了（科技乘数因此退化成写死的值）。
        String level = "0";
    }
}
EOF
    export BALANCE_SIM_TECH_CLI="$BT_D/BalanceCli.java"
  else
    unset BALANCE_SIM_TECH_CLI
    rm -f "$BT_D/BalanceCli.java"
  fi
}
run_balance_sim_tech_sync() { node scripts/check-balance-sim-tech-sync.js; }
three_arg check-balance-sim-tech-sync.sh \
          mk_balance_sim_tech_sync run_balance_sim_tech_sync '模拟器科技加成必须从 tech 表读（走 BALANCE_SIM_TECH_CLI 口，零污染）'

# check-balance-sim-usage：模拟器的 usage 块必须把每个开关（带默认值与口径说明）都列出来
# （口径见收口清单 #653）。⚠️ 走 BALANCE_SIM_USAGE_CLI 口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假模拟器源码**没有 usage 块** ⇒ 红点落在「找不到 usage 块」。
BU_D=/d/tmp/probe753/gates-balancesimusage
mk_balance_sim_usage() {
  if [ "$1" = "1" ]; then
    mkdir -p "$BU_D"
    cat > "$BU_D/BalanceCli.java" <<'EOF'
package com.ironoath.battle.sim;

public final class BalanceCli {
    public static void main(String[] args) {
        // 违规样本：usage 块不见了 —— 玩家看不到有哪些开关、默认值与口径。
    }
}
EOF
    export BALANCE_SIM_USAGE_CLI="$BU_D/BalanceCli.java"
  else
    unset BALANCE_SIM_USAGE_CLI
    rm -f "$BU_D/BalanceCli.java"
  fi
}
run_balance_sim_usage() { node scripts/check-balance-sim-usage.js; }
three_arg check-balance-sim-usage.sh \
          mk_balance_sim_usage run_balance_sim_usage '模拟器 usage 块必须列全开关（走 BALANCE_SIM_USAGE_CLI 口，零污染）'

# check-guide-no-copy：客户端源码里**不得**出现文案表里的步骤文案（抄表 ⇒ 改文案时两处要一起改）。
# ⚠️ 走 GUIDE_COPY_TEXTS / GUIDE_COPY_SCAN_DIR / GUIDE_COPY_TESTS_DIR 三个口（2026-10-19 加在门上）⇒ 零污染。
# 违规态 = 假客户端源码里**含**一句表里的文案 ⇒ 红点「客户端源码里出现了表中的步骤文案」。
GN_D=/d/tmp/probe753/gates-guidecopy
mk_guide_no_copy() {
  if [ "$1" = "1" ]; then
    mkdir -p "$GN_D/scripts" "$GN_D/tests"
    printf '{\n  "rows": [\n    {"text": "点击开始战斗"},\n    {"text": "领取奖励"},\n    {"text": "建造队列"},\n    {"text": "训练士兵"},\n    {"text": "前往下一城"}\n  ]\n}\n' > "$GN_D/guide.json"
    printf 'const label = %s;\n' "'点击开始战斗'" > "$GN_D/scripts/ZzProbe.ts"
    export GUIDE_COPY_TEXTS="$GN_D/guide.json"
    export GUIDE_COPY_SCAN_DIR="$GN_D/scripts"
    export GUIDE_COPY_TESTS_DIR="$GN_D/tests"
  else
    unset GUIDE_COPY_TEXTS GUIDE_COPY_SCAN_DIR GUIDE_COPY_TESTS_DIR
    rm -f "$GN_D/guide.json" "$GN_D/scripts/ZzProbe.ts"
  fi
}
run_guide_no_copy() { bash scripts/check-guide-no-copy.sh; }
three_arg check-guide-no-copy.sh \
          mk_guide_no_copy run_guide_no_copy '客户端源码不得抄文案表里的步骤文案（走 GUIDE_COPY_* 口，零污染）'

mk_core_wiring() { # check-core-wiring：core 的类必须被外层主源码真的引用
  # ⚠️ 走**两个环境变量口**（COREWIRING_CORE_DIR / COREWIRING_CONSUMER_DIR，2026-10-06 新加）⇒ **零污染**：
  #    不碰 server/ 那 111 个类与 797 个外层文件，只造一棵假树。
  # ⚠️ 违规态 = 假树里 `ZzOrphan.java` 没有任何外层引用，而 `ZzWired.java` **有**（Bar.java 引用它）：
  #    两条一起放才证明门不是"恒红"也不是"恒绿"——只放孤儿会让"门永远判红"这个反例排除不掉。
  if [ "$1" = "1" ]; then
    # ⚠️ 目录里的 `java` 那一段必须**用变量拼**：本文件在 scripts/ 里，而 check-package-path-predicates.sh
    #    会抽走任何形如 `…/src/main/java/com/…` 的字面量去查存在性 —— 临时树的路径归一不到仓库相对路径，
    #    于是基线自己就红（本轮第二次踩同族，第一次是假路径字面量）。
    local J=java
    rm -rf "$CW_D"; mkdir -p "$CW_D/core/com/zz" "$CW_D/web/src/main/$J/com/zz"
    printf 'package com.zz;\npublic class ZzOrphan { public int unused() { return 1; } }\n' > "$CW_D/core/com/zz/ZzOrphan.java"
    printf 'package com.zz;\npublic class ZzWired { public int used() { return 2; } }\n' > "$CW_D/core/com/zz/ZzWired.java"
    printf 'package com.zz;\npublic class Bar { public int b() { return new ZzWired().used(); } }\n' > "$CW_D/web/src/main/$J/com/zz/Bar.java"
    export COREWIRING_CORE_DIR="$CW_D/core" COREWIRING_CONSUMER_DIR="$CW_D"
  else
    unset COREWIRING_CORE_DIR COREWIRING_CONSUMER_DIR
    rm -rf "$CW_D"
  fi
}
run_core_wiring() { bash scripts/check-core-wiring.sh; }
three_arg check-core-wiring.sh \
          mk_core_wiring run_core_wiring 'core 的类必须被外层主源码引用（走环境变量口，零污染）'

mk_client_orphans() { # check-client-orphans：客户端 game/scene 的 .ts 必须被生产文件导入
  # ⚠️ 走**环境变量口**（ORPHAN_SCAN_DIRS / ORPHAN_ASSET_DIR，2026-10-06 新加）⇒ **零污染**：
  #    不碰 client/assets 那 124 个文件，也不往真树里植孤儿。
  # ⚠️ 违规态里 `ZzUsed.ts` 必须**被引用一次**（ZzParent 导入它）：两条都孤儿会让红点归因不清，
  #    而"已接线数 = 0"会撞上门自己的第三条下限（那是另一条判据，不能混进来）。
  if [ "$1" = "1" ]; then
    rm -rf "$CO_D"; mkdir -p "$CO_D/game"
    printf 'export class ZzOrphan { go(): void {} }\n' > "$CO_D/game/ZzOrphan.ts"
    printf 'export class ZzUsed { go(): void {} }\n' > "$CO_D/game/ZzUsed.ts"
    printf 'import { ZzUsed } from "./ZzUsed"\nexport class ZzParent { x = new ZzUsed() }\n' > "$CO_D/game/ZzParent.ts"
    export ORPHAN_SCAN_DIRS="$CO_D/game" ORPHAN_ASSET_DIR="$CO_D"
  else
    unset ORPHAN_SCAN_DIRS ORPHAN_ASSET_DIR
    rm -rf "$CO_D"
  fi
}
run_client_orphans() { bash scripts/check-client-orphans.sh; }
three_arg check-client-orphans.sh \
          mk_client_orphans run_client_orphans '客户端 game/scene 的 .ts 必须被生产导入（走环境变量口，零污染）'

CC_D=/d/tmp/probe753/gates-cfgcopy
mk_client_config_copy() { # check-client-config-copy：客户端不得抄 global 表里「值本身就是表内容」的字符串
  # ⚠️ 走**环境变量口**（CONFIGCOPY_SCAN_DIR / CONFIGCOPY_GLOBAL_JSON）⇒ **零污染**：
  #    违规态只往临时目录里放一个 .ts，不碰 client/assets 那 145 个文件。
  # ⚠️ 临时表也要有一行「配置型字符串值」，否则门读不到值会先判红（那是另一条判据，不是本条）。
  if [ "$1" = "1" ]; then
    rm -rf "$CC_D"; mkdir -p "$CC_D"
    printf '{"table":"global","version":1,"fieldTypes":{},"rows":[{"id":"ZZ_GATE_PROBE","valueType":"STRING","value":"0.42"}]}\n' > "$CC_D/global.json"
    printf 'export const copied = "0.42"\n' > "$CC_D/ZzCopied.ts"
    export CONFIGCOPY_SCAN_DIR="$CC_D" CONFIGCOPY_GLOBAL_JSON="$CC_D/global.json"
  else
    unset CONFIGCOPY_SCAN_DIR CONFIGCOPY_GLOBAL_JSON
    rm -rf "$CC_D"
  fi
}
run_client_config_copy() { bash scripts/check-client-config-copy.sh; }
three_arg check-client-config-copy.sh \
          mk_client_config_copy run_client_config_copy '客户端不得抄 global 表的字符串值（走环境变量口，零污染）'

NC_D=/d/tmp/probe753/gates-numcopy
mk_client_numeric_copy() { # check-client-numeric-copy：客户端不得写死配置表里的数值
  # ⚠️ 走**环境变量口**（NUMCOPY_SCAN_DIR / NUMCOPY_CONFIG_DIR）⇒ **零污染**：
  #    违规态只往临时目录里放一个 .ts 与一个**配置表目录**，不碰 client/assets 那 145 个文件。
  # ⚠️ 门读的是**一个目录下的全部表**（NUMCOPY_CONFIG_DIR）⇒ 临时表要放在临时子目录里。
  # ⚠️ 临时表要有带**数字**的行，否则门读不到值会先判红（那是另一条判据，不是本条）。
  if [ "$1" = "1" ]; then
    rm -rf "$NC_D"; mkdir -p "$NC_D/cfg"
    printf '{"table":"global","version":1,"fieldTypes":{},"rows":[{"id":"ZZ_GATE_PROBE","valueType":"LONG","value":"7"}]}\n' > "$NC_D/cfg/global.json"
    # 违规形状：**注释里点名表 id**，同一块声明里写死那个数。
    printf '/** 来源 global.ZZ_GATE_PROBE */\nconst ZzCopied = 7\n' > "$NC_D/ZzNumericCopy.ts"
    export NUMCOPY_SCAN_DIR="$NC_D" NUMCOPY_CONFIG_DIR="$NC_D/cfg"
  else
    unset NUMCOPY_SCAN_DIR NUMCOPY_CONFIG_DIR
    rm -rf "$NC_D"
  fi
}
run_client_numeric_copy() { bash scripts/check-client-numeric-copy.sh; }
three_arg check-client-numeric-copy.sh \
          mk_client_numeric_copy run_client_numeric_copy '客户端不得写死配置表里的数值（走环境变量口，零污染）'

DN_D=/d/tmp/probe753/gates-displayname
mk_client_display_name() { # check-client-display-name-copy：客户端不得写死配置表的显示名
  # ⚠️ 走**环境变量口**（DISPLAYNAME_SCAN_DIR / DISPLAYNAME_CONFIG_DIR）⇒ **零污染**：
  #    违规态只往临时目录里放一个 .ts 与一张临时表，不碰 client/assets 那 145 个文件。
  # ⚠️ 临时表要有一行带**显示名列**（name）的行，否则门读不到值会先判红（那是另一条判据）。
  if [ "$1" = "1" ]; then
    rm -rf "$DN_D"; mkdir -p "$DN_D/cfg"
    printf '{"table":"zz_probe","version":1,"fieldTypes":{},"rows":[{"id":"zz_probe_row","name":"探针名"}]}\n' > "$DN_D/cfg/zz_probe.json"
    printf 'export const copied = "探针名"\n' > "$DN_D/ZzDisplayName.ts"
    export DISPLAYNAME_SCAN_DIR="$DN_D" DISPLAYNAME_CONFIG_DIR="$DN_D/cfg"
  else
    unset DISPLAYNAME_SCAN_DIR DISPLAYNAME_CONFIG_DIR
    rm -rf "$DN_D"
  fi
}
run_client_display_name() { bash scripts/check-client-display-name-copy.sh; }
three_arg check-client-display-name-copy.sh \
          mk_client_display_name run_client_display_name '客户端不得写死配置表的显示名（走环境变量口，零污染）'

TL_D=/d/tmp/probe753/gates-textlogic
mk_client_text_logic() { # check-client-text-logic：客户端不得拿中文表值做逻辑判断
  # ⚠️ 走**环境变量口**（TEXTLOGIC_SCAN_DIR）⇒ **零污染**：
  #    违规态只往临时目录里放一个 .ts，不碰 client/assets 那 145 个文件。
  if [ "$1" = "1" ]; then
    rm -rf "$TL_D"; mkdir -p "$TL_D"
    printf "export const bad = '体力'.startsWith('体力')\n" > "$TL_D/ZzTextLogic.ts"
    export TEXTLOGIC_SCAN_DIR="$TL_D"
  else
    unset TEXTLOGIC_SCAN_DIR
    rm -rf "$TL_D"
  fi
}
run_client_text_logic() { bash scripts/check-client-text-logic.sh; }
three_arg check-client-text-logic.sh \
          mk_client_text_logic run_client_text_logic '客户端不得拿中文串做逻辑判据（走环境变量口，零污染）'


three check-no-scheduled.sh   mk_sched    '禁 @Scheduled'
three check-no-handout.sh     mk_handout  '禁弱势补偿类命名'
three check-no-payment-bypass.sh mk_payment '禁米大师之外的支付入口'
three check-no-scattered-reddot.sh mk_reddot '禁散落红点开关'
three check-permission-bits.sh  mk_perm    '权限位必须在 role_permission 表里（全大写字面量）'
three check-ts-meta.sh         mk_ts_meta  '.ts 必须配 .ts.meta'
three check-dangling-test-refs.sh mk_dangling '悬空测试引用（必须先 git add 才被扫到）'
three check-no-bot-privilege.sh  mk_bot_priv '禁 isBot 特判'
three check-layering.sh          mk_layering '领域层禁 import 框架（FORBIDDEN_IMPORT_REGEX 只认行首 import）'
three check-layering.sh          mk_mathrandom '领域层禁 Math.random（FORBIDDEN_CALL_REGEX 分支）'
three check-layering.sh          mk_ws_blocking 'web.ws 不许直接依赖 store（推送线程上做阻塞 IO）'

cleanup
printf '\n=== 结果：合格 %d 条 / 不合格 %d 条 ===\n' "$pass" "$fail"
printf '残留：java=%s layer=%s ts=%s ts.meta=%s mjs=%s\n' \
  "$(ls "$TMP_JAVA" 2>/dev/null | wc -l)" "$(ls "$JAVA_LAYER" 2>/dev/null | wc -l)" \
  "$(ls "$TMP_TS" 2>/dev/null | wc -l)" \
  "$(ls "$TMP_TS.meta" 2>/dev/null | wc -l)" "$(ls "$TMP_MJS" 2>/dev/null | wc -l)"
if [ "$fail" -gt 0 ]; then
  echo "[check-gates-can-fail] 失败：有门禁的『三读数』不齐 —— 它们可能只是在『没触发』。" >&2
  exit 1
fi
echo "[check-gates-can-fail] 通过：以上门禁都验过基线绿 / 还原绿 / 违规红。"
