#!/usr/bin/env bash
# TASK-001 Step 0.4 — two-tier automated test runner (TDD-001 §8.2).
#   --unit : Tier 1  headless UnrealEditor-Cmd -nullrhi automation tests   (default filter: Test.Phase0.SanityAndGAS)
#   --net  : Tier 2  two-process Listen Server (+nullrhi) + Client (real Metal RHI, small window)
#                    replication smoke (Test.Phase0.ReplicationSmoke). NET_CLIENT_NULLRHI=1 runs the client headless.
#   --all  : both tiers
# Evidence: AI_Workflow/Agent_Reports/TestLogs/ (summaries); verbose logs: Game/Saved/TestLogs/. Exit 0 = all passed.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
UE_ROOT="${UE_ROOT:-/Users/shimada/Documents/UE_5.8}"
PROJECT_FILE="$REPO_ROOT/Game/ProjectGame.uproject"
EDITOR_CMD="$UE_ROOT/Engine/Binaries/Mac/UnrealEditor-Cmd"
EDITOR_APP_BIN="$UE_ROOT/Engine/Binaries/Mac/UnrealEditor.app/Contents/MacOS/UnrealEditor"
LOG_DIR="$REPO_ROOT/AI_Workflow/Agent_Reports/TestLogs"      # concise evidence only (summaries, report JSON)
RAW_DIR="$REPO_ROOT/Game/Saved/TestLogs"                       # verbose engine logs (local, git-ignored)
UNIT_FILTER="${UNIT_FILTER:-Test.Phase0.SanityAndGAS}"
NET_MAP="${NET_MAP:-/Engine/Maps/Entry}"
NET_PORT="${NET_PORT:-17777}"
NET_TARGET="${NET_TARGET:-5}"
NET_TIMEOUT="${NET_TIMEOUT:-150}"
COMMON_ARGS=(-unattended -nopause -nosplash -nosound -NoP4 -NoLoadingScreen -stdout -FullStdOutLogOutput)
mkdir -p "$LOG_DIR" "$RAW_DIR"

usage() { echo "Usage: $0 --unit | --net | --all"; exit 64; }
[[ $# -ge 1 ]] || usage
RUN_UNIT=0; RUN_NET=0
case "$1" in
  --unit) RUN_UNIT=1 ;;
  --net)  RUN_NET=1 ;;
  --all)  RUN_UNIT=1; RUN_NET=1 ;;
  *) usage ;;
esac
[[ -x "$EDITOR_CMD" ]] || { echo "ERROR: $EDITOR_CMD not found (UE_ROOT=$UE_ROOT)"; exit 2; }

OVERALL=0

run_unit() {
  local report_dir="$LOG_DIR/unit_report" log="$RAW_DIR/unit_${UNIT_FILTER}.log"
  rm -rf "$report_dir"; mkdir -p "$report_dir"
  echo "== Tier 1 (--unit): $UNIT_FILTER  [UnrealEditor-Cmd -nullrhi]"
  local start=$(date +%s)
  "$EDITOR_CMD" "$PROJECT_FILE" -ExecCmds="Automation RunTests $UNIT_FILTER;Quit" -nullrhi "${COMMON_ARGS[@]}" \
    -ReportExportPath="$report_dir" -abslog="$log" > "$RAW_DIR/unit_stdout.txt" 2>&1
  local rc=$?
  rm -f "$report_dir/index.html"   # keep the machine-readable index.json only
  echo "  editor exit code: $rc  (elapsed $(( $(date +%s) - start ))s)  log: $log"
  python3 - "$report_dir/index.json" "$UNIT_FILTER" "$LOG_DIR/unit_summary.json" <<'PY'
import json, sys, io
path, flt, out = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    raw = io.open(path, encoding="utf-8-sig").read()
    d = json.loads(raw)
except Exception as e:
    print(f"  ERROR: cannot read automation report {path}: {e}"); sys.exit(1)
tests = [t for t in d.get("tests", []) if t.get("fullTestPath", "").startswith(flt)]
summary = {"filter": flt, "succeeded": d.get("succeeded"), "succeededWithWarnings": d.get("succeededWithWarnings"),
           "failed": d.get("failed"), "notRun": d.get("notRun"), "tests": []}
for t in tests:
    errs = [e["event"]["message"] for e in t.get("entries", []) if e.get("event", {}).get("type") == "Error"]
    summary["tests"].append({"name": t.get("fullTestPath"), "state": t.get("state"), "errors": errs})
    print(f"  {t.get('fullTestPath')}: {t.get('state')}" + (f"  errors={errs}" if errs else ""))
json.dump(summary, open(out, "w"), indent=2)
ok = len(tests) > 0 and all(t.get("state") == "Success" for t in tests)
print("  RESULT: " + ("PASS" if ok else "FAIL"))
sys.exit(0 if ok else 1)
PY
  return $?
}

run_net() {
  local slog="$RAW_DIR/net_server.log" clog="$RAW_DIR/net_client.log"
  echo "== Tier 2 (--net): Test.Phase0.ReplicationSmoke  [2-process Listen Server + Client, map $NET_MAP, port $NET_PORT]"
  local client_bin="$EDITOR_APP_BIN" client_rhi=(-nohighdpi -windowed -ResX=640 -ResY=360)
  if [[ "${NET_CLIENT_NULLRHI:-0}" == "1" ]]; then client_bin="$EDITOR_CMD"; client_rhi=(-nullrhi); fi

  "$EDITOR_CMD" "$PROJECT_FILE" "${NET_MAP}?listen" -game -nullrhi -port="$NET_PORT" -Phase0RepSmoke \
    -Phase0RepTarget="$NET_TARGET" -Phase0RepTimeout="$NET_TIMEOUT" "${COMMON_ARGS[@]}" -abslog="$slog" \
    > "$RAW_DIR/net_server_stdout.txt" 2>&1 &
  local spid=$!
  # Wait for the listen socket.
  local i=0
  until grep -q "IpNetDriver listening on port" "$slog" 2>/dev/null || (( i >= 120 )); do sleep 1; i=$((i+1)); done
  sleep 3
  echo "  server pid $spid up after ~${i}s; launching client ($( [[ ${NET_CLIENT_NULLRHI:-0} == 1 ]] && echo nullrhi || echo 'Metal RHI 640x360 window'))"

  "$client_bin" "$PROJECT_FILE" "127.0.0.1:${NET_PORT}" -game "${client_rhi[@]}" -Phase0RepSmoke \
    -Phase0RepTarget="$NET_TARGET" -Phase0RepTimeout="$NET_TIMEOUT" "${COMMON_ARGS[@]}" -abslog="$clog" \
    > "$RAW_DIR/net_client_stdout.txt" 2>&1
  local crc=$?
  kill "$spid" 2>/dev/null; wait "$spid" 2>/dev/null

  local server_incs client_reps result
  server_incs=$(grep -c "SERVER ReplicatedCounter=" "$slog" 2>/dev/null || true)
  client_reps=$(grep -c "CLIENT OnRep ReplicatedCounter=" "$clog" 2>/dev/null || true)
  result=$(grep -o "RESULT=[A-Z]*.*" "$clog" 2>/dev/null | tail -1)
  echo "  client exit code: $crc   server increments logged: $server_incs   client OnRep events: $client_reps"
  echo "  client: ${result:-<no RESULT line>}"
  grep -h "Test.Phase0.ReplicationSmoke" "$slog" "$clog" 2>/dev/null | sed -E 's/^\[[^]]*\]\[[^]]*\]//' > "$LOG_DIR/net_replication_evidence.txt"
  python3 - "$LOG_DIR/net_summary.json" "$crc" "$server_incs" "$client_reps" "${result:-}" <<'PY'
import json, sys
out, crc, si, cr, res = sys.argv[1], int(sys.argv[2]), int(sys.argv[3] or 0), int(sys.argv[4] or 0), sys.argv[5]
json.dump({"test": "Test.Phase0.ReplicationSmoke", "runner": "2-process listen server + client",
           "clientExitCode": crc, "serverIncrements": si, "clientOnRepEvents": cr, "result": res}, open(out, "w"), indent=2)
PY
  if [[ $crc -eq 0 && "$result" == RESULT=PASS* && $client_reps -ge 1 ]]; then echo "  RESULT: PASS"; return 0; fi
  echo "  RESULT: FAIL"; return 1
}

if [[ $RUN_UNIT -eq 1 ]]; then run_unit || OVERALL=1; fi
if [[ $RUN_NET -eq 1 ]]; then run_net || OVERALL=1; fi
echo "== run_tests.sh overall: $([[ $OVERALL -eq 0 ]] && echo PASS || echo FAIL)"
exit $OVERALL
