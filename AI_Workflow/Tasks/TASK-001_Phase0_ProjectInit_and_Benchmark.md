# TASK-001: Phase 0 — Environment Verification, Project Init, Automation Harness & 60 FPS Benchmark Gate

- **Task ID:** `TASK-001`
- **Phase:** Phase 0 (Foundation & 60 FPS Rendering Gate)
- **Status:** Ready v1.1 (Subagent Audit Fixes Applied)
- **Last Updated:** 2026-12-01
- **Parent Specifications:**
  - `Documentation/Game_Design/01_Master_GDD_and_Vertical_Slice.md` (`GDD-001` v1.1)
  - `Documentation/Technical_Design/01_Technical_Architecture_UE5.8.md` (`TDD-001` v1.1)
  - `Documentation/Rendering/01_Rendering_Performance_and_Asset_Budget.md` (`RND-001` v1.1)
  - `Documentation/Pipeline/01_AI_Workflow_and_Production_Plan.md` (`PLN-001` v1.1)
- **Assigned Executor:** Gemini 4 Neon (or Claude Code) running locally on Apple M2 Pro Mac

---

## 1. Purpose & Scope

Establish a verified, cleanly compiling Unreal Engine **5.8.4** C++ foundation (`Game/ProjectGame.uproject`) on the reference **Apple M2 Pro Mac (`arm64`, 32 GB RAM, ~200 GB free disk)**, stand up the deterministic CLI/Python/C++ automation harness, verify both headless unit tests and networked Co-op smoke tests, log the initial free animation baseline, and lock the **60 FPS (`<= 14.5 ms` nominal GPU ceiling)** Metal 3 rendering configuration via a packaged macOS `Development` (`arm64`) benchmark before Phase 1 gameplay production begins.

### Out of Scope for TASK-001
- No full Sector 01 level art, player movement, weapon mechanics, Recon Pulse, Anomaly Fog gameplay, or Autonomous Security AI (Phases 1–3).
- No Epic Online Services (EOS) integration (Phase 3b).
- No committing `.uasset` or `.umap` binary files to GitHub (blocked locally by `.gitignore`).

---

## 2. File Ownership & Explicit Allowlist

The implementing agent may **ONLY** create or modify files within the following paths:

- `Game/ProjectGame.uproject`
- `Game/Config/DefaultEngine.ini`
- `Game/Config/DefaultGame.ini`
- `Game/Config/DefaultInput.ini`
- `Game/Config/DefaultScalability.ini`
- `Game/Config/DefaultGameplayTags.ini` (only if INI tags are added; prefer native `UE_DEFINE_GAMEPLAY_TAG` in C++)
- `Game/Config/Mac/MacEngine.ini`
- `Game/Source/ProjectGame.Target.cs`
- `Game/Source/ProjectGameEditor.Target.cs`
- `Game/Source/ProjectGame/**` (Phase 0 minimal module bootstrap, `UBenchmarkSubsystem`, `UProjectCheatManager`, dummy unit & replication tests)
- `Game/Source/ProjectGameEditor/**` (Phase 0 minimal editor module bootstrap)
- `AI_Workflow/Automation/cli/build_mac.sh`
- `AI_Workflow/Automation/cli/run_tests.sh`
- `AI_Workflow/Automation/cli/check_disk_budget.sh`
- `AI_Workflow/Automation/cli/package_mac_bench.sh`
- `AI_Workflow/Automation/ue_scripts/validate_assets.py`
- `AI_Workflow/Automation/ue_scripts/setup_phase0_benchmark.py`
- `AI_Workflow/Agent_Reports/TASK-001_Report.md`
- `AI_Workflow/Agent_Reports/TestLogs/**` (text/JSON test & benchmark summary artifacts; keep PNG screenshots local under `Game/Saved/Benchmarks/` unless explicitly archived)
- `Documentation/Pipeline/Asset_License_Ledger.md`

*Local-only untracked outputs (never committed):* `Game/Content/**`, `Game/Binaries/**`, `Game/Intermediate/**`, `Game/Saved/**`.

---

## 3. Step-by-Step Implementation Specification

### Step 0.1 — Local Toolchain, UE 5.8.4 Defaults & Disk Preflight Verification
1. Locate and verify the local Unreal Engine **5.8.4** installation path (`UE_ROOT`, e.g., `/Users/Shared/Epic Games/UE_5.8` or custom path; inspect `$UE_ROOT/Engine/Build/Build.version` to confirm `5.8.4`).
2. Verify active Xcode version (`xcodebuild -version`) and Apple Silicon host architecture (`uname -m` == `arm64`). Record any UE 5.8.4 Xcode compatibility notes immediately.
3. **Inspect local UE 5.8.4 Mac config & UAT flags before writing INIs/scripts:**
   - Read `$UE_ROOT/Engine/Config/Mac/BaseMacEngine.ini` and `MacTargetSettings.h` to verify exact key names for Metal 3 (`TargetedRHIs`) and `arm64`-only architecture (`TargetArchitecture` / `DefaultArchitecture`).
   - Verify exact `RunUAT.sh BuildCookRun` Mac architecture CLI flag (`-architecture=arm64` vs `-specifiedarchitecture=arm64`) against local `MacPlatform.Automation.cs`.
   - Verify local UE 5.8.4 Niagara template asset path under `/Niagara/DefaultAssets/Templates/` and C++ stat symbol names (`GGPUFrameTime`, `GNumDrawCallsRHI`, texture streaming pool stat).
4. Measure available disk space on the workspace volume and current global UE DerivedDataCache size (`~/Library/Application Support/Epic/UnrealEngine/Common/DerivedDataCache`).
5. **Pre-Init Stop Condition:** If UE 5.8.4 is missing, Xcode is incompatible with UBT, or pre-init free disk space is `< 80 GB` (initial safety buffer above the ongoing `60 GB` packaging floor in `RND-001` §2.3), stop and report exact diagnostics to the Director before proceeding.

### Step 0.2 — Initialize `Game/ProjectGame.uproject` & C++ Modules
1. Create `Game/ProjectGame.uproject` targeting `EngineAssociation = "5.8"` with modules:
   - `ProjectGame` (`Type: Runtime`, `LoadingPhase: Default`)
   - `ProjectGameEditor` (`Type: Editor`, `LoadingPhase: PostEngineInit`)
2. Enable **exact locked Phase 0–3 plugins** (`TDD-001` §2.1):
   - `GameplayAbilities`, `EnhancedInput`, `StateTree`, `GameplayStateTree`, `OnlineSubsystem`, `OnlineSubsystemNull`, `PCG`, `Niagara`, `PythonScriptPlugin`, `EditorScriptingUtilities`.
   - *(Verify `CommonUI` and all EOS plugins remain disabled.)*
3. Create `Game/Source/ProjectGame.Target.cs`, `Game/Source/ProjectGameEditor.Target.cs`, `ProjectGame.Build.cs`, and `ProjectGameEditor.Build.cs` using UE 5.8 settings (`DefaultBuildSettings = BuildSettingsVersion.Latest`, `IncludeOrderVersion = EngineIncludeOrderVersion.Latest`).
4. Configure INI files using verified Step 0.1 keys:
   - **`Game/Config/Mac/MacEngine.ini`:** Metal 3 RHI enabled, **`arm64`-only** Mac Development architecture.
   - **`Game/Config/DefaultEngine.ini`:**
     - `OnlineSubsystem` default platform service = `Null`.
     - `[/Script/EngineSettings.GameMapsSettings]`: `GameDefaultMap=/Game/Maps/L_Bench_Phase0` (and `EditorStartupMap`).
     - Superset shader features enabled during Phase 0 benchmarking (`r.GenerateMeshDistanceFields=True`, Lumen/VSM/Nanite cook support) so Config A/B/C runtime CVar switching never hits missing shader permutations.
     - `bAllowHighDPIInGameMode=False`, `r.MotionBlurQuality=0`, `r.AntiAliasingMethod=4` (TSR), `r.TSR.History.UpdateQuality=1`.
   - **`Game/Config/DefaultGame.ini`:** Add `/Game/Maps/L_Bench_Phase0` to `[/Script/UnrealEd.ProjectPackagingSettings]` `MapsToCook`.
   - **`Game/Config/DefaultScalability.ini`:** Explicit numeric UE scalability buckets:
     - `[TextureQuality@1]` (Medium / 2P PIE): `r.Streaming.PoolSize=4096`
     - `[TextureQuality@2]` (High / Reference 60 FPS): `r.Streaming.PoolSize=6144`
     - `[TextureQuality@3]` (Epic / High-End Windows PC): higher pool/GI tiers.

### Step 0.3 — Implement Runtime C++ Benchmark & Two-Tier Dummy Tests
1. **`UBenchmarkSubsystem` (`UGameInstanceSubsystem` in `ProjectGame/Core/`) + `UProjectCheatManager`:**
   - Guarded under `#if !UE_BUILD_SHIPPING`.
   - Registers global console command **`Bench.RunAllCameras`** via `IConsoleManager::Get().RegisterConsoleCommand(...)` (with `UProjectCheatManager` forwarding to it interactively).
   - Also parses CLI flag **`-BenchRunAll`** (and optional `-BenchAutoExit`) via `FParse::Param(FCommandLine::Get(), ...)`, automatically triggering **only after `UWorld::OnWorldBeginPlay` + `FTSTicker` verification** that the local `APlayerController` and `APawn` are initialized (eliminating early `-ExecCmds` startup race conditions).
   - Forces `r.GPUStatsEnabled=1`, `r.GPUCsvStatsEnabled=1`, and `High` scalability (`sg.* 2`) before sampling.
   - Iterates dynamically over all `BenchCam`-tagged actors sorted by name (`>= 1` actor; Phase 0 uses `CAM_Bench_01`–`CAM_Bench_03`, Phase 3 uses `CAM_Bench_01_ApproachVista`–`CAM_Bench_06_EnemyCloseUp` including the scripted `PlayerPawn` marker for `CAM_Bench_05_WeaponHero`). Validates `UWorldPartitionStreamingSourceComponent` readiness when World Partition is active.
   - Per camera: settles `3.0s` for TSR/streaming warmup -> samples for `5.0s` directly in C++ while running `FCsvProfiler::Get()->BeginCapture()/EndCapture()` in parallel -> captures screenshot via `FScreenshotRequest::RequestScreenshot`.
   - Writes deterministic summary JSON to `Game/Saved/Benchmarks/` containing:
     `CameraName`, `ViewportResXY`, `ScreenPercentage`, `AvgFPS`, `P99FrameTimeMs`, `AvgGameThreadMs`, `AvgRenderThreadMs`, `AvgGPUMs`, `AvgDrawCalls`, `StreamingPoolMB`.
   - Exits cleanly (`FPlatformMisc::RequestExit(false)`) when `-BenchAutoExit` is set.
2. **Tier 1 Dummy Unit Test (`Test.Phase0.SanityAndGAS`):**
   - Uses native C++ `UE_DEFINE_GAMEPLAY_TAG` (no external INI dependency), verifies `UAbilitySystemComponent` creation, tag matching, and `arm64` runtime sanity under `UnrealEditor-Cmd -nullrhi`.
3. **Tier 2 Dummy Network Replication Smoke Test (`Test.Phase0.ReplicationSmoke`):**
   - Minimal replicated test actor (`APhase0RepTestActor` with `UPROPERTY(Replicated) int32 ReplicatedCounter`) verified via a non-`-nullrhi` CQTest in-process `FNetDriver` harness OR a 2-process Listen Server + Client smoke runner.
   - *macOS Note:* Non-`-nullrhi` Tier 2 tests on macOS require an active desktop/Metal session (avoid multi-window PIE stalls). Document the exact verified runner in `TASK-001_Report.md`.

### Step 0.4 — Build CLI & Editor Python Automation Harness
1. **`AI_Workflow/Automation/cli/build_mac.sh`:**
   - Parameterized via `UE_ROOT` env var (with verified local default), prints UE 5.8.4 & Xcode version, invokes:
     `"$UE_ROOT/Engine/Build/BatchFiles/Mac/Build.sh" ProjectGameEditor Mac Development -Project="$PROJECT_FILE" -Architecture=arm64`
   - Returns non-zero on error and summarizes compiler warnings in `Game/Source/`.
2. **`AI_Workflow/Automation/cli/run_tests.sh`:**
   - Supports `--unit` (Tier 1 `-nullrhi`), `--net` (Tier 2 verified replication runner), and `--all`.
   - Saves JSON/log reports into `AI_Workflow/Agent_Reports/TestLogs/`.
3. **`AI_Workflow/Automation/cli/check_disk_budget.sh`:**
   - Audits: (a) `Game/` working folder vs **`45 GB` cap**, (b) global UE DDC (`~/Library/Application Support/Epic/UnrealEngine/Common/DerivedDataCache`) vs **`20 GB` cap**, and (c) volume free space vs **`60 GB` ongoing packaging floor** (`RND-001` §2.3).
   - Exits `0` on PASS, non-zero on budget breach.
4. **`AI_Workflow/Automation/cli/package_mac_bench.sh`:**
   - Runs `check_disk_budget.sh` pre-flight, invokes `RunUAT.sh BuildCookRun` with verified **`arm64`-only** Mac architecture flag + `-map=L_Bench_Phase0` + `-configuration=Development`, and optionally launches the packaged `.app` with **`-nohighdpi -ResX=1920 -ResY=1080 -windowed -BenchRunAll -BenchAutoExit`** (and separate `2560x1440` pass).
5. **`AI_Workflow/Automation/ue_scripts/validate_assets.py`:**
   - Editor-only Python validator checking naming prefixes (`SM_`, `SK_`, `M_`, `MI_`, `T_`, `BP_`, `NS_`, `SFX_`, `MS_`), forbidden 8K textures (`> 4096`), per-category texture caps (`RND-001` §5.2), missing LODs on non-Nanite static meshes `> 2000` tris, missing collision, and license ledger cross-check against `Documentation/Pipeline/Asset_License_Ledger.md`.
6. **`AI_Workflow/Automation/ue_scripts/setup_phase0_benchmark.py`:**
   - Editor-only Python script assembling `Game/Content/Maps/L_Bench_Phase0` with:
     - Wet concrete surfaces & reflective puddles, masked two-sided multi-card HISM foliage with LOD0–LOD3 (genuinely testing masked PrePass/BasePass overdraw; either curated free Fab/Megascans pack logged in ledger or synthetic masked foliage stress mesh/material),
     - Rain Niagara system created by **duplicating a verified local UE 5.8 engine Niagara template** via `unreal.EditorAssetLibrary.duplicate_asset()` (never assembling raw emitter stacks via Python),
     - Exponential + Volumetric Fog,
     - **4P Co-op lighting load (`RND-001` §1.3):** 1 directional key (shadow) + 1 local player flashlight (shadow) + 3 remote flashlights (non-shadow) + 3 Sentinel fresnel cone spotlights (non-shadow) + 2 checkpoint floodlights (shadow),
     - 3 tagged benchmark cameras (`CAM_Bench_01`, `CAM_Bench_02`, `CAM_Bench_03`) with tag `BenchCam`.

### Step 0.5 — Execute Phase 0 Rendering Benchmark Gate (Config A / B / C)
1. Package `L_Bench_Phase0` as a macOS `Development` (`arm64`) `.app` build (with superset shader features cooked; perform targeted recook if Config C's Stationary Skylight / non-Nanite path requires static light baking).
2. Run packaged benchmark with **`-nohighdpi`** at **1080p (`1920×1080`)** and **1440p (`2560×1440`)**, verifying `ViewportResXY` in JSON confirms true 1:1 physical pixels:
   - **Config A:** Selective Nanite + VSM + Lumen Software RT (Low) + TSR (`70%` @ 1080p / `60%` @ 1440p)
   - **Config B:** Traditional LOD + HISM + Lumen Software RT (Low) + CSM/DFAO + SSR/Reflection Captures + TSR (`70%` @ 1080p / `60%` @ 1440p)
   - **Config C:** Traditional LOD + HISM + SSGI/DFAO + Stationary Skylight + CSM + SSR/Reflection Captures + TSR (`75%` @ 1080p per `RND-001` §3, plus `70%` apples-to-apples comparison)
3. Collect `UBenchmarkSubsystem` JSON/CSV telemetry, screenshots, and (with Director assistance for GUI captures if needed) Unreal Insights / Xcode Metal System Trace snapshots.
4. Select the highest-visual-fidelity configuration sustaining **`<= 14.5 ms` average GPU and `<= 16.67 ms` P99 (`>= 60 FPS`)**. Write the winning CVars into `Game/Config/DefaultEngine.ini` and present results + screenshots to the Director for Phase 0 approval.

### Step 0.6 — Initial Free Animation Baseline Curation (Director-Assisted Checkpoint)
- Aligning with `PLN-001` §4 Phase 0 deliverables: identify and log the exact free animation baseline packs (Epic **Lyra Starter Game** / **UE5 Game Animation Sample** + 1 vetted free Fab FPS weapon animation pack) in `Documentation/Pipeline/Asset_License_Ledger.md` before Phase 0 sign-off (actual asset download/import into `Game/Content/` may be triggered by the Director via Epic Games Launcher / Fab).

---

## 4. Edge Cases & Constraints

- **No Raw Binaries in Git:** `git status` must show zero `.uasset` or `.umap` files tracked before task completion.
- **No Unverified APIs:** Verify every UE 5.8.4 header symbol, INI key, UAT flag, and Python API call against the local UE 5.8.4 installation before using it.
- **True Physical Resolution Verification:** Every benchmark JSON must prove `ViewportResXY == 1920x1080` (or `2560x1440`) via `-nohighdpi` so Retina `2.0x` scaling cannot skew measurements.
- **Packaging Disk Cleanup:** Purge temporary `Game/Saved/StagedBuilds` after benchmark captures if free disk approaches `60 GB`.

---

## 5. Acceptance Criteria & Required Evidence (`AI_Workflow/Agent_Reports/TASK-001_Report.md`)

`TASK-001` is **COMPLETE** only when `TASK-001_Report.md` contains verifiable evidence for every item below:

1. **Toolchain & Disk Verified:** Exact `UE_ROOT` (confirming `5.8.4`), Xcode version, `arm64` host confirmation, verified `BaseMacEngine.ini` / UAT flags, and passing `check_disk_budget.sh` output.
2. **Clean C++ Build:** Exit code `0` from `build_mac.sh` (`arm64`) with zero errors and zero new warnings in `Game/Source/`.
3. **Two-Tier Tests Passed:**
   - `run_tests.sh --unit` passes `Test.Phase0.SanityAndGAS`.
   - `run_tests.sh --net` passes `Test.Phase0.ReplicationSmoke` with server-to-client replication confirmed in logs.
4. **Asset Validator Verified:** `validate_assets.py` runs cleanly in Editor Python and catches at least one intentional negative test case during verification.
5. **60 FPS Benchmark Gate Passed:** Packaged macOS `Development` (`arm64`) telemetry table comparing Config A / B / C with verified 1:1 `ViewportResXY`, `StreamingPoolMB`, and **`<= 14.5 ms` avg GPU (`>= 60 FPS`)** for the winning configuration, plus screenshots for Director review.
6. **Animation Baseline Logged:** `Asset_License_Ledger.md` contains the curated Phase 0 free animation baseline entries (Lyra / Game Animation Sample + Fab FPS weapon pack).
7. **Git Hygiene Verified:** `git status` confirms zero `.uasset`, `.umap`, `Binaries/`, `Intermediate/`, `Saved/`, or secret files staged.
