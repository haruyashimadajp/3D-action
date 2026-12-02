#!/usr/bin/env bash
# TASK-001 Step 0.4 — build ProjectGameEditor (Mac Development, arm64-only) via UBT.
# Usage: build_mac.sh [ExtraUBTArgs...]      Env: UE_ROOT (default: verified local install)
# Exit codes: UBT exit code; 4 if new warnings found in Game/Source/.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
UE_ROOT="${UE_ROOT:-/Users/shimada/Documents/UE_5.8}"   # Verified UE 5.8.4 (CL 58902052) in TASK-001 Step 0.1
PROJECT_FILE="$REPO_ROOT/Game/ProjectGame.uproject"
TARGET="${BUILD_TARGET:-ProjectGameEditor}"
CONFIG="${BUILD_CONFIG:-Development}"
LOG_DIR="$REPO_ROOT/AI_Workflow/Agent_Reports/TestLogs"
LOG_FILE="$LOG_DIR/build_mac_${TARGET}_${CONFIG}.log"
mkdir -p "$LOG_DIR"

ver=$(python3 -c "import json,sys;d=json.load(open(sys.argv[1]));print(f\"{d['MajorVersion']}.{d['MinorVersion']}.{d['PatchVersion']} (CL {d['Changelist']})\")" "$UE_ROOT/Engine/Build/Build.version" 2>/dev/null) \
  || { echo "ERROR: UE_ROOT invalid: $UE_ROOT"; exit 2; }
echo "== build_mac.sh"
echo "UE_ROOT : $UE_ROOT  -> UE $ver"
echo "Xcode   : $(xcodebuild -version | tr '\n' ' ')"
echo "Host    : $(uname -m)"
echo "Target  : $TARGET Mac $CONFIG -Architecture=arm64"
[[ "$ver" == 5.8.4* ]] || echo "WARNING: expected UE 5.8.4, found $ver"
[[ "$(uname -m)" == "arm64" ]] || { echo "ERROR: host is not arm64"; exit 2; }

START=$(date +%s)
"$UE_ROOT/Engine/Build/BatchFiles/Mac/Build.sh" "$TARGET" Mac "$CONFIG" \
  -Project="$PROJECT_FILE" -Architecture=arm64 -WaitMutex -NoHotReloadFromIDE "$@" 2>&1 | tee "$LOG_FILE"
RC=${PIPESTATUS[0]}
echo "UBT exit code: $RC  (elapsed $(( $(date +%s) - START ))s)  log: $LOG_FILE"

# Warning / error summary restricted to project sources.
SRC_PATTERN="$REPO_ROOT/Game/Source/"
WARN=$(grep -E "warning:|warning [A-Z]+[0-9]+:" "$LOG_FILE" | grep -F "$SRC_PATTERN" | sort -u || true)
ERRS=$(grep -E "error:|error [A-Z]+[0-9]+:" "$LOG_FILE" | grep -F "$SRC_PATTERN" | sort -u || true)
NW=$( [[ -n "$WARN" ]] && echo "$WARN" | wc -l | tr -d ' ' || echo 0)
NE=$( [[ -n "$ERRS" ]] && echo "$ERRS" | wc -l | tr -d ' ' || echo 0)
echo "Game/Source/ errors  : $NE"; [[ -n "$ERRS" ]] && echo "$ERRS"
echo "Game/Source/ warnings: $NW"; [[ -n "$WARN" ]] && echo "$WARN"

if [[ $RC -ne 0 ]]; then echo "RESULT: FAIL (UBT exit $RC)"; exit $RC; fi
if [[ $NW -gt 0 ]]; then echo "RESULT: FAIL (new warnings in Game/Source/)"; exit 4; fi
echo "RESULT: PASS"
