#!/usr/bin/env bash
# TASK-001 Step 0.4/0.5 — package the Phase 0 benchmark (Mac Development, arm64-only) and run Config A/B/C.
#
# Usage:
#   package_mac_bench.sh --package                 # disk preflight + RunUAT BuildCookRun (arm64-only)
#   package_mac_bench.sh --run [1080|1440] [CFG..]  # run packaged benchmarks (default: 1080, all configs)
#   package_mac_bench.sh --summarize               # rebuild the A/B/C comparison table from JSON
#   package_mac_bench.sh --purge-staged            # delete Game/Saved/StagedBuilds (disk hygiene)
#
# Resolution policy (true 1:1 physical pixels, RND-001 §2.2): the app is launched with -nohighdpi, -ResX/-ResY and
# true fullscreen (-fullscreen + r.FullScreenMode=0); every JSON must report ViewportResXY == requested resolution
# (printed as OK / RES-MISMATCH). -windowed is not used by default: on macOS a titled window cannot exceed the desktop
# work area (1920x1080-point desktop minus menu/title bar), so it would silently shrink the viewport.
#
# Env: UE_ROOT, BENCH_WINDOW_MODE=fullscreen|windowed, BENCH_SKIP_DISK_CHECK=1,
#      BENCH_EXTRA_CVARS=k=v,... (appended to every config), BENCH_LABEL_SUFFIX=_tag (diagnostic runs)
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
UE_ROOT="${UE_ROOT:-/Users/shimada/Documents/UE_5.8}"
PROJECT_FILE="$REPO_ROOT/Game/ProjectGame.uproject"
STAGED_APP="$REPO_ROOT/Game/Saved/StagedBuilds/Mac/ProjectGame.app"
BENCH_DIR="$REPO_ROOT/Game/Saved/Benchmarks"
LOG_DIR="$REPO_ROOT/AI_Workflow/Agent_Reports/TestLogs"
EVID_DIR="$LOG_DIR/bench"
RAW_DIR="$REPO_ROOT/Game/Saved/Logs/Bench"   # verbose UAT/game logs (local, git-ignored)
MAPS="L_Bench_Phase0+L_Bench_Phase0_C"
WINDOW_MODE="${BENCH_WINDOW_MODE:-fullscreen}"
mkdir -p "$BENCH_DIR" "$EVID_DIR" "$RAW_DIR"

# ---- Benchmark configurations (RND-001 §3). CVars applied with -ForceDPCVars (SetByCommandline priority). ----
# r.FullScreenMode=0: true fullscreen. With the default (1 = WindowedFullscreen) MetalViewport.cpp:1125 forces
# CAMetalLayer.displaySyncEnabled, i.e. a 60 Hz vsync cap regardless of r.VSync, which quantises P99.
# Every config is FULLY explicit: DefaultEngine.ini [SystemSettings] (locked winner) outranks Scalability, so any CVar a
# config leaves unset silently inherits the locked Config C values (e.g. Lumen allow flags, lean TSR).
# TSR history flags default to the High-tier values (BaseScalability AntiAliasingQuality@2); the "lean" variant is
# passed via BENCH_EXTRA_CVARS, which is appended last and therefore wins.
TSR_HIGH="r.TSR.ReprojectionField=1,r.TSR.ShadingRejection.Flickering=1,r.TSR.Resurrection=1"
# "TSR100": explicit 1x history (r.TSR.History.ScreenPercentage default is 100 and BaseScalability High @2 also sets 100;
# only Epic @3 uses 200) + R11G11B10 history, ShadingRejection.Flickering ON (rain/foliage stability, Director rule).
TSR100="r.TSR.History.ScreenPercentage=100,r.TSR.History.R11G11B10=1,r.TSR.History.UpdateQuality=1,r.TSR.ShadingRejection.Flickering=1"
COMMON="r.AntiAliasingMethod=4,r.MotionBlurQuality=0,r.FullScreenMode=0,$TSR_HIGH,$TSR100"
# Config A: Selective Nanite (hero arch) + VSM + Lumen SW RT (Low = sg.GI 1, lowest Lumen tier) + Lumen reflections
CFG_A="r.Nanite=1,r.Shadow.Virtual.Enable=1,r.DynamicGlobalIlluminationMethod=1,r.ReflectionMethod=1,r.Lumen.DiffuseIndirect.Allow=1,r.Lumen.Reflections.Allow=1,sg.GlobalIlluminationQuality=1,sg.ReflectionQuality=2"
# Config B: Traditional LOD (Nanite off -> fallback meshes) + HISM + Lumen SW RT (Low) + CSM/DF shadows + DFAO + SSR/captures
CFG_B="r.Nanite=0,r.Shadow.Virtual.Enable=0,r.DynamicGlobalIlluminationMethod=1,r.ReflectionMethod=2,r.Lumen.DiffuseIndirect.Allow=1,r.Lumen.Reflections.Allow=0,sg.GlobalIlluminationQuality=1,sg.ReflectionQuality=1,r.DistanceFieldShadowing=1,r.DistanceFieldAO=1"
# Config B-tuned: B + Metal 3 Lumen SW RT "Low" tuning (global-SDF-only tracing, coarser screen probes / AO / translucency)
CFG_BT="$CFG_B,r.Lumen.TraceMeshSDFs.Allow=0,r.Lumen.ScreenProbeGather.DownsampleFactor=32,r.Lumen.ScreenProbeGather.TracingOctahedronResolution=4,r.Lumen.ScreenProbeGather.ShortRangeAO.DownsampleFactor=2,r.Lumen.TranslucencyVolume.GridPixelSize=64"
# Config C: Traditional LOD + HISM + SSGI/DFAO + (Stationary) SkyLight + CSM + SSR/captures
CFG_C="r.Nanite=0,r.Shadow.Virtual.Enable=0,r.DynamicGlobalIlluminationMethod=2,r.ReflectionMethod=2,r.Lumen.DiffuseIndirect.Allow=0,r.Lumen.Reflections.Allow=0,r.DistanceFieldAO=1,r.SSGI.Quality=2"
# Map for Config C: baked Stationary-sky variant if its lighting build succeeded, otherwise the movable-sky proxy.
MAP_C="${BENCH_MAP_C:-/Game/Maps/L_Bench_Phase0}"
# UE 5.8 signs Mac Development builds with com.apple.security.app-sandbox: the app can only write inside its container.
BUNDLE_ID="${BENCH_BUNDLE_ID:-com.YourCompany.ProjectGame}"
SANDBOX_DATA="$HOME/Library/Containers/$BUNDLE_ID/Data"
SANDBOX_BENCH="$SANDBOX_DATA/Library/Application Support/Epic/ProjectGame/Saved/Benchmarks"
SANDBOX_LOG="$SANDBOX_DATA/Library/Logs/ProjectGame/ProjectGame.log"

disk_check() {
  [[ "${BENCH_SKIP_DISK_CHECK:-0}" == "1" ]] && return 0
  "$REPO_ROOT/AI_Workflow/Automation/cli/check_disk_budget.sh" || { echo "ERROR: disk budget preflight failed"; exit 3; }
}

do_package() {
  disk_check
  echo "== BuildCookRun Mac Development arm64-only  maps=$MAPS"
  local log="$RAW_DIR/package_mac_bench.log" start=$(date +%s)
  "$UE_ROOT/Engine/Build/BatchFiles/RunUAT.sh" BuildCookRun \
    -project="$PROJECT_FILE" -noP4 -utf8output -unattended -nocompileeditor \
    -platform=Mac -clientconfig=Development -specifiedarchitecture=arm64 \
    -map="$MAPS" -build -cook -stage -pak -iostore -package -prereqs \
    2>&1 | tee "$log" | grep -E "BUILD SUCCESSFUL|BUILD FAILED|Error:|error:|AutomationTool exiting|Took .*s to run"
  local rc=${PIPESTATUS[0]}
  echo "RunUAT exit code: $rc  (elapsed $(( $(date +%s) - start ))s)  log: $log"
  [[ -d "$STAGED_APP" ]] && { echo "App: $STAGED_APP"; file "$STAGED_APP/Contents/MacOS/ProjectGame"; du -sh "$STAGED_APP"; }
  disk_check || true
  return $rc
}

desktop_points() { # prints "WxH" of the main display in points ("UI Looks like")
  osascript -e 'tell application "Finder" to get bounds of window of desktop' 2>/dev/null | awk -F', ' '{print $3"x"$4}'
}

run_one() { # label resX resY screenPct cvars map
  local label="$1" rx="$2" ry="$3" sp="$4" cvars="$5" map="$6"
  local log="$RAW_DIR/bench_${label}.log" wm=(-fullscreen) common="$COMMON"
  # LOCKED runs must test DefaultEngine.ini [SystemSettings] as shipped: only the presentation CVar is forced.
  [[ "$label" == LOCKED_* ]] && common="r.FullScreenMode=0"
  [[ "$WINDOW_MODE" == "windowed" ]] && wm=(-windowed)
  echo "-- $label  ${rx}x${ry}  SP=$sp  map=$map  mode=$WINDOW_MODE"
  "$STAGED_APP/Contents/MacOS/ProjectGame" "$map" -nohighdpi "${wm[@]}" -ResX="$rx" -ResY="$ry" \
    -BenchRunAll -BenchAutoExit -BenchConfig="$label" \
    -ForceDPCVars="$common${cvars:+,$cvars}${sp:+,r.ScreenPercentage=$sp}${BENCH_EXTRA_CVARS:+,$BENCH_EXTRA_CVARS}" -unattended -nosound -log > /dev/null 2>&1
  local rc=$?
  # Collect outputs from the sandbox container into Game/Saved/Benchmarks (local) + text evidence into TestLogs.
  grep -E "\[Bench\]|Error:|Fatal|ForceDPCVars|Setting CommandLine Device Profile CVar" "$SANDBOX_LOG" > "$log" 2>/dev/null
  local json; json=$(ls -t "$SANDBOX_BENCH"/Bench_"$label"_2[0-9][0-9][0-9][0-9][0-9][0-9][0-9]-*.json 2>/dev/null | head -1)
  if [[ $rc -ne 0 || -z "$json" ]]; then echo "   FAIL (exit $rc, json=${json:-none}); see $log"; return 1; fi
  local run_id; run_id=$(basename "$json" .json)
  cp "$SANDBOX_BENCH/$run_id"* "$BENCH_DIR/"
  cp "$json" "$EVID_DIR/"
  json="$BENCH_DIR/$(basename "$json")"
  python3 - "$json" "$rx" "$ry" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); want = f"{sys.argv[2]}x{sys.argv[3]}"
for c in d["Cameras"]:
    ok = "OK " if c["ViewportResXY"] == want else "RES-MISMATCH"
    print(f"   {ok} {c['CameraName']}: {c['ViewportResXY']} SP={c['ScreenPercentage']:.0f} GPU={c['AvgGPUMs']:.2f}ms "
          f"P99={c['P99FrameTimeMs']:.2f}ms FPS={c['AvgFPS']:.1f} DC={c['AvgDrawCalls'] if c['AvgDrawCalls'] is not None else 'n/a'} Pool={c['StreamingPoolMB']:.0f}MB")
PY
}

do_run() {
  local res="${1:-1080}"; shift || true
  local cfgs=("$@"); [[ ${#cfgs[@]} -eq 0 ]] && cfgs=(A B C)
  [[ -x "$STAGED_APP/Contents/MacOS/ProjectGame" ]] || { echo "ERROR: packaged app missing: $STAGED_APP (run --package)"; exit 2; }
  local rx ry spAB spC
  if [[ "$res" == "1440" ]]; then rx=2560; ry=1440; spAB=60; spC=60; else rx=1920; ry=1080; spAB=70; spC=75; fi
  # No desktop-scaling precondition: COMMON forces r.FullScreenMode=0 (true fullscreen), which renders the requested
  # -ResX/-ResY backbuffer regardless of the desktop's "looks like" size. Every JSON is still checked for 1:1 ViewportResXY.
  local fails=0 sfx="${BENCH_LABEL_SUFFIX:-}"
  for c in "${cfgs[@]}"; do
    case "$c" in
      A) run_one "A_${res}p_SP${spAB}${sfx}" $rx $ry $spAB "$CFG_A" /Game/Maps/L_Bench_Phase0 || fails=$((fails+1)) ;;
      BT) run_one "BT_${res}p_SP${spAB}${sfx}" $rx $ry $spAB "$CFG_BT" /Game/Maps/L_Bench_Phase0 || fails=$((fails+1)) ;;
      B) run_one "B_${res}p_SP${spAB}${sfx}" $rx $ry $spAB "$CFG_B" /Game/Maps/L_Bench_Phase0 || fails=$((fails+1)) ;;
      # LOCKED: no config CVars at all — verifies the shipped DefaultEngine.ini [SystemSettings] (1440p passes SP 58).
      LOCKED) if [[ "$res" == "1440" ]]; then run_one "LOCKED_${res}p_SP58${sfx}" $rx $ry 58 "" /Game/Maps/L_Bench_Phase0 || fails=$((fails+1));
              else run_one "LOCKED_${res}p_INI${sfx}" $rx $ry "" "" /Game/Maps/L_Bench_Phase0 || fails=$((fails+1)); fi ;;
      C) run_one "C_${res}p_SP${spC}${sfx}" $rx $ry $spC "$CFG_C" "$MAP_C" || fails=$((fails+1))
         if [[ "$res" == "1080" ]]; then run_one "C_${res}p_SP70${sfx}" $rx $ry 70 "$CFG_C" "$MAP_C" || fails=$((fails+1)); fi ;;
    esac
  done
  do_summarize
  return $fails
}

do_summarize() {
  python3 - "$EVID_DIR" "$BENCH_DIR" <<'PY'
import json, glob, os, sys
rows = []
for p in sorted(glob.glob(os.path.join(sys.argv[1], "Bench_*.json"))):
    d = json.load(open(p))
    cams = d["Cameras"]
    if not cams: continue
    worst_gpu = max(c["AvgGPUMs"] for c in cams); worst_p99 = max(c["P99FrameTimeMs"] for c in cams)
    for c in cams:
        rows.append((d["Config"], c, d.get("RunId", "")))
    rows.append((d["Config"], {"CameraName": "**WORST**", "ViewportResXY": "", "ScreenPercentage": float("nan"),
                 "AvgFPS": min(c["AvgFPS"] for c in cams), "P99FrameTimeMs": worst_p99, "AvgGameThreadMs": max(c["AvgGameThreadMs"] for c in cams),
                 "AvgRenderThreadMs": max(c["AvgRenderThreadMs"] for c in cams), "AvgGPUMs": worst_gpu,
                 "AvgDrawCalls": max((c["AvgDrawCalls"] or 0) for c in cams), "DrawCallsAvailable": any(c.get("DrawCallsAvailable", (c["AvgDrawCalls"] or 0) > 0) for c in cams), "StreamingPoolMB": cams[0]["StreamingPoolMB"],
                 "gate": "PASS" if worst_gpu <= 14.5 and worst_p99 <= 16.67 else "FAIL"}, d.get("RunId", "")))
out = ["| Config | Camera | ViewportResXY | SP% | Avg FPS | P99 ms | GT ms | RT ms | GPU ms | Draw calls | Pool MB | Gate (<=14.5 GPU, <=16.67 P99) |",
       "|---|---|---|---|---|---|---|---|---|---|---|---|"]
for cfg, c, run in rows:
    sp = "" if c["ScreenPercentage"] != c["ScreenPercentage"] else f"{c['ScreenPercentage']:.0f}"
    out.append(f"| {cfg} | {c['CameraName']} | {c['ViewportResXY']} | {sp} | {c['AvgFPS']:.1f} | {c['P99FrameTimeMs']:.2f} | "
               f"{c['AvgGameThreadMs']:.2f} | {c['AvgRenderThreadMs']:.2f} | {c['AvgGPUMs']:.2f} | {('n/a' if not c.get('DrawCallsAvailable', (c['AvgDrawCalls'] or 0) > 0) else format(c['AvgDrawCalls'], '.0f'))} | "
               f"{c['StreamingPoolMB']:.0f} | {c.get('gate', '')} |")
import csv, gzip
passes = ["| Run | Camera | Top GPU passes (avg ms, CsvProfiler r.GPUCsvStatsEnabled=1; raw CSV kept locally in Game/Saved/Benchmarks) |", "|---|---|---|"]
for gz in sorted(c for j in glob.glob(os.path.join(sys.argv[1], "Bench_*.json"))
                for c in glob.glob(os.path.join(sys.argv[2], os.path.basename(j)[:-5] + "_CAM_*.csv"))):
    rows_ = list(csv.reader(open(gz)))
    if len(rows_) < 4: continue
    h = rows_[0]; agg = []
    for i, c in enumerate(h):
        if c.startswith("GPU/"):
            vals = []
            for x in rows_[1:-2]:
                try: vals.append(float(x[i]))
                except (ValueError, IndexError): pass
            if vals: agg.append((sum(vals) / len(vals), c[4:]))
    agg.sort(reverse=True)
    name = os.path.basename(gz)[len("Bench_"):-len(".csv")]
    cfg, cam = name.split("_CAM_")[0], "CAM_" + name.split("_CAM_")[1]
    passes.append(f"| {cfg} | {cam} | " + ", ".join(f"{n} {v:.2f}" for v, n in agg[:6]) + " |")
out += ["", "### GPU pass breakdown (top 6 per camera)", ""] + passes
path = os.path.join(sys.argv[1], "bench_summary.md")
open(path, "w").write("\n".join(out) + "\n")
print("\n".join(out)); print(f"\nSummary: {path}")
PY
}

case "${1:-}" in
  --package) do_package ;;
  --run) shift; do_run "$@" ;;
  --summarize) do_summarize ;;
  --purge-staged) rm -rf "$REPO_ROOT/Game/Saved/StagedBuilds" && echo "Purged Game/Saved/StagedBuilds" ;;
  *) echo "Usage: $0 --package | --run [1080|1440] [A B BT C LOCKED] | --summarize | --purge-staged"; exit 64 ;;
esac
