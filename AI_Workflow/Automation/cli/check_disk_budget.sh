#!/usr/bin/env bash
# TASK-001 / RND-001 §2.3 disk budget audit.
#   (a) Game/ working folder        <= 45 GB
#   (b) Global UE DDC (+ Zen local)  <= 20 GB
#   (c) Volume free space            >= 60 GB packaging floor
# Exit 0 = PASS, 1 = budget breach. Sizes are decimal GB (1 GB = 1e9 bytes).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
GAME_DIR="$REPO_ROOT/Game"
DDC_DIR="${UE_DDC_DIR:-$HOME/Library/Application Support/Epic/UnrealEngine/Common/DerivedDataCache}"
# UE 5.8 defaults to a ZenLocal DDC backend ([DerivedDataBackendGraph] Default=...ZenLocal...). Audit its data dir too.
ZEN_DIR="${UE_ZEN_DATA_DIR:-$HOME/Library/Application Support/Epic/UnrealEngine/Common/Zen/Data}"

GAME_CAP_GB="${GAME_CAP_GB:-45}"
DDC_CAP_GB="${DDC_CAP_GB:-20}"
FREE_FLOOR_GB="${FREE_FLOOR_GB:-60}"

size_kb() { if [[ -e "$1" ]]; then du -sk "$1" 2>/dev/null | awk '{print $1}'; else echo 0; fi; }
kb_to_gb() { awk -v k="$1" 'BEGIN{printf "%.2f", k*1024/1e9}'; }
le() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a<=b)}'; }
ge() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a>=b)}'; }

GAME_GB=$(kb_to_gb "$(size_kb "$GAME_DIR")")
DDC_KB=$(( $(size_kb "$DDC_DIR") + $(size_kb "$ZEN_DIR") ))
DDC_GB=$(kb_to_gb "$DDC_KB")
FREE_GB=$(df -k "$REPO_ROOT" | awk 'NR==2{printf "%.2f", $4*1024/1e9}')

STATUS=0
report() { # label value cap cmp
  local label="$1" val="$2" cap="$3" cmp="$4" res="PASS"
  if [[ "$cmp" == "le" ]]; then le "$val" "$cap" || res="FAIL"; else ge "$val" "$cap" || res="FAIL"; fi
  [[ "$res" == "FAIL" ]] && STATUS=1
  printf "  %-44s %9s GB  (%s %s GB)  %s\n" "$label" "$val" "$([[ $cmp == le ]] && echo '<=' || echo '>=')" "$cap" "$res"
}

echo "== check_disk_budget.sh  $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "  Game dir : $GAME_DIR"
echo "  DDC dirs : $DDC_DIR | $ZEN_DIR"
report "(a) Game/ working folder" "$GAME_GB" "$GAME_CAP_GB" le
report "(b) Global UE DDC (Common/DDC + Zen)" "$DDC_GB" "$DDC_CAP_GB" le
report "(c) Volume free space" "$FREE_GB" "$FREE_FLOOR_GB" ge
COMBINED=$(awk -v a="$GAME_GB" -v b="$DDC_GB" 'BEGIN{printf "%.2f", a+b}')
echo "  Combined UE footprint (a+b): $COMBINED GB (hard cap 65 GB)"
if [[ $STATUS -eq 0 ]]; then echo "RESULT: PASS"; else echo "RESULT: FAIL (budget breach)"; fi
exit $STATUS
