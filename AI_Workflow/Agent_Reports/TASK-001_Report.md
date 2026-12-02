# TASK-001 Implementation Report — Phase 0 (Project Init, Automation Harness & 60 FPS Benchmark Gate)

- **Task:** `AI_Workflow/Tasks/TASK-001_Phase0_ProjectInit_and_Benchmark.md` (v1.1) + Director follow-up pass (audit fixes, 2026-12-02)
- **Executor:** Claude Code (Opus 5.5) on Apple M2 Pro Mac mini (`arm64`, 32 GB), Dell S2722QC (4K panel, "looks like" 1920x1080)
- **Dates:** 2026-12-01 – 2026-12-02
- **Status:** Automated scope complete & re-verified after the audit pass. Director-assisted items open (§0). **Nothing committed.**

---

## 0. Executive Summary & Exit-Gate Readiness

| # | Acceptance Criterion (TASK-001 §5) | Status | Evidence (`AI_Workflow/Agent_Reports/TestLogs/`) |
|---|---|---|---|
| 1 | Toolchain & disk verified | **PASS** | §1, `step01_preflight.txt`, §3.6 |
| 2 | Clean `arm64` C++ build, 0 errors / 0 new warnings in `Game/Source/` | **PASS** (clean full rebuild, 14 TUs) | `build_mac_ProjectGameEditor_Development.log` |
| 3a | `run_tests.sh --unit` → `Test.Phase0.SanityAndGAS` | **PASS** (0 warnings) | `unit_summary.json`, `unit_report/index.json` |
| 3b | `run_tests.sh --net` → `Test.Phase0.ReplicationSmoke` | **PASS** | `net_summary.json`, `net_replication_evidence.txt` |
| 4 | `validate_assets.py` clean + negative test caught (incl. PENDING ledger row) | **PASS** | `validate_assets_final.json`, `validate_assets_negative.json` |
| 5 | Packaged A/B/C benchmark, 1:1 `ViewportResXY`, winner ≤ 14.5 ms avg GPU & ≤ 16.67 ms P99 | **PASS @ 1080p** — locked **Config C 70% TSR100 (`Flickering=1`)**: worst 13.42 / 13.66 ms GPU, P99 14.83 / 15.22 ms (2 runs, INI only) | §4, `bench/bench_summary.md`, `bench/Bench_*.json` |
| 6 | Animation baseline logged in ledger | **PARTIAL** — Lyra + GASP logged as PENDING download; FPS weapon pack pending Director selection | §5 |
| 7 | Git hygiene | **PASS** — no binaries, tokens, `Game/Build/Mac/*` artifacts or `.csv.gz` in `git status` | §6 |

**Locked M2 Pro 1080p configuration:** Config C (SSGI + DFAO + CSM + SSR/reflection captures, Nanite-fallback LOD meshes) at **TSR 70%**, TSR history at High-tier values (`r.TSR.History.ScreenPercentage=100`, `R11G11B10=1`, `UpdateQuality=1`, **`ShadingRejection.Flickering=1`**, `ReprojectionField=1`, `Resurrection=1`). Layered as the engine intends: methods in `Game/Config/Mac/MacEngine.ini [/Script/Engine.RendererSettings]`, tier quality in `Game/Config/Mac/MacScalability.ini` (High `@2`); **no `[SystemSettings]` locks**.

**Headroom is ~0.8–1.1 ms to the 14.5 ms nominal ceiling (≈3.0 ms to 16.67 ms)** — not the 3.5 ms the audit anticipated (§4.4: the expected "TSR200 → TSR100" saving does not exist in 5.8.4 at High).

**Open items before Director sign-off:**
1. Visual review of screenshots (§4.6) and acceptance of the lock (C 70%) — Config C at 75% fails with `Flickering=1` in every TSR variant tested.
2. **SSGI is deprecated as of UE 5.8** (engine warning); true Lumen SW RT Low (Config B) is only **~0.4 ms** slower than locked C on this scene. Recommend re-deciding B vs C at the Phase 3 gate with real content.
3. A fresh install boots at **Epic** (`sg.*=3`), not High — default-tier selection needs `DefaultGameUserSettings.ini` (outside the TASK-001 allowlist) or Phase 1 first-boot settings code (§4.5).
4. Config C baked Stationary-SkyLight variant unmeasured — Lightmass blocked by the macOS Application Firewall (Director action, §7).
5. Unreal Insights / Xcode Metal System Trace captures (PLN-001 Exit Gate) — GUI, Director-assisted.
6. FPS weapon animation pack selection (AC 6).

---

## 1. Step 0.1 — Toolchain, UE 5.8.4 Defaults & Disk Preflight (AC 1)

Raw evidence: `TestLogs/step01_preflight.txt` (its Zen line predates the Zen path correction in §3.6).

| Item | Verified value |
|---|---|
| `UE_ROOT` | `/Users/shimada/Documents/UE_5.8` (from `~/Library/Application Support/Epic/UnrealEngineLauncher/LauncherInstalled.dat`; not the default `/Users/Shared/Epic Games`) |
| `Build.version` | `5.8.4`, CL `58902052`, `++UE5+Release-5.8`, promoted |
| Host | `arm64`, Apple M2 Pro, 32 GB, macOS 27.2.1 |
| Xcode | 27.2 (27B52), macOS SDK 27.2, Metal compiler present; UBT window `Apple_SDK.json` Min 15.2.0 / Max 27.9.0 → compatible |
| Free disk (pre-init) | 138.4 GB (≥ 80 GB stop threshold → PASS; below the ~200 GB assumed in RND-001) |

### 1.1 Verified UE 5.8.4 keys / flags / symbols

| Spec item | Verified against local 5.8.4 | Used as |
|---|---|---|
| Metal 3 RHI | `MacTargetSettings.h` `TargetedRHIs`; SM6 = "Mac Metal Desktop Renderer Beta (SM6, Metal 3.0+, macOS 15+, M2+)"; `MacMetalSLStandard_3_0 = 8` | `Mac/MacEngine.ini`: `-SF_METAL_SM5 +SF_METAL_SM6`, `MetalLanguageVersion=8` |
| arm64-only | `EMacTargetArchitecture::MacTargetArchitectureAppleSilicon` | `TargetArchitecture` / `EditorTargetArchitecture` / `DefaultArchitecture` / `EditorDefaultArchitecture` = AppleSilicon, `bBuildAllSupportedOnBuildMachine=False` |
| UBT / UAT arch flags | UBT `-Architecture=` (`TargetDescriptor.cs:536`); UAT **`-specifiedarchitecture=`** (`ProjectParams.cs:1062`; `-architecture=` is not a UAT param) | `build_mac.sh -Architecture=arm64`; `package_mac_bench.sh -specifiedarchitecture=arm64` |
| HighDPI | `[/Script/Engine.UserInterfaceSettings] bAllowHighDPIInGameMode` + `-nohighdpi` (`SlateApplication.cpp:1023/1026`) | both |
| GPU time | `GGPUFrameTime` is private to `RHI/Private/GPUProfiler.cpp`; public accessor `RHIGetGPUFrameCycles()` (`DynamicRHI.h:1250`) | `RHIGetGPUFrameCycles(0)` |
| Draw calls | `GNumDrawCallsRHI` (`RHIStats.h:70`) — **always 0 under the 5.8.4 Metal RHI** (also CSV `DrawCall/*`) | reported as `null` + `DrawCallsAvailable:false` |
| GPU stat CVars | `r.GPUCsvStatsEnabled` exists; **`r.GPUStatsEnabled` does not** | only the former |
| Snapshot CVar names | `r.SSGI.Enable` and `r.TSR.ShadingRejection.ReprojectionField` **do not exist**; correct names are `r.SSGI.Quality` and `r.TSR.ReprojectionField` | snapshot list |
| Niagara | No rain template ships; Systems: `AttributeReaderTrails, DirectionalBurst(Lightweight), FountainLightweight, MinimalLightweight, RadialBurst, SimpleExplosion` | rain proxy = `duplicate_asset(FountainLightweight)` |
| Per-config CVars | `-ForceDPCVars=` → `ECVF_SetByCommandline` (`DeviceProfileManager.cpp:739`) | bench script |
| Python | Editor subsystems are `None` under `-run=pythonscript`; scripts run via `-ExecutePythonScript` | all editor scripts |

---

## 2. Step 0.2 — Project Initialisation (final state)

- `Game/ProjectGame.uproject` — `EngineAssociation "5.8"`; `ProjectGame` (Runtime/Default), `ProjectGameEditor` (Editor/PostEngineInit); locked plugins per TDD-001 §2.1; `CommonUI`, EOS plugins and **`AndroidFileServer`** explicitly disabled (AndroidFileServer otherwise writes a `SecurityToken` into `DefaultEngine.ini` on every editor launch — verified it no longer reappears after a full editor session).
- Targets: `BuildSettingsVersion.Latest` (V7), `EngineIncludeOrderVersion.Latest` (Unreal5_8).
- `Game/Config/DefaultEngine.ini` — maps / game mode, `OnlineSubsystem=Null`, `bAllowHighDPIInGameMode=False`, `RendererSettings` = cross-platform **feature superset** (Lumen GI/reflections, VSM, Nanite project support, static lighting, mesh distance fields) + `r.AntiAliasingMethod=4`, `r.TSR.History.UpdateQuality=1`, `r.MotionBlurQuality=0`. **No secrets, no `[SystemSettings]`.**
- `Game/Config/Mac/MacEngine.ini` — Metal 3 / arm64 (§1.1) + **macOS rendering method lock** (`r.DynamicGlobalIlluminationMethod=2`, `r.ReflectionMethod=2`, `r.Shadow.Virtual.Enable=0`).
- `Game/Config/Mac/MacScalability.ini` — macOS tier quality (§4.5).
- `Game/Config/DefaultScalability.ini` — `TextureQuality@1/2/3` pools 4096 / 6144 / 8192 MB.
- `Game/Config/DefaultGame.ini` — `MapsToCook`, `GameplayCueNotifyPaths=/Game/GAS/GameplayCues`, `bUseZenStore=False` (§7).
- `Game/Config/DefaultInput.ini` — Enhanced Input classes.

---

## 3. Steps 0.3 / 0.4 — Runtime C++, Tests & Automation Harness

### 3.1 Build (AC 2)
```
"$UE_ROOT/Engine/Build/BatchFiles/Mac/Build.sh" ProjectGameEditor Mac Development -Project=… -Architecture=arm64 -Clean
AI_Workflow/Automation/cli/build_mac.sh
Result: Succeeded   (14 × "Compile [Apple]" — full recompile of all project translation units)
UBT exit code: 0
Game/Source/ errors  : 0
Game/Source/ warnings: 0
RESULT: PASS
```
All project dylibs and the packaged executable are single-arch `arm64` Mach-O.

### 3.2 Runtime C++ (`ProjectGame`, platform-neutral)

| File | Purpose |
|---|---|
| `Core/BenchmarkSubsystem.{h,cpp}` | `UBenchmarkSubsystem` — all logic (incl. the `ProjectGameBench` helper namespace) under `#if !UE_BUILD_SHIPPING`; inert in Shipping/commandlets/dedicated server. `Bench.RunAllCameras` console command; `-BenchRunAll`, `-BenchAutoExit`, `-BenchConfig=`, `-BenchOutDir=`. Starts after `UWorld::OnWorldBeginPlay` + `FTSTicker` check of local PC/Pawn (+WP streaming). **Scalability:** applies High (`2`) **only to `sg.*` groups not already pinned at DeviceProfile/Commandline priority** — the previous `SetQualityLevels(…, bForce=true)` call used `SetWithCurrentPriority` (`Scalability.cpp:890`) and silently overwrote `-ForceDPCVars=sg.*=1` (the earlier A/B "Lumen Low" runs actually ran at `sg.GI=2`; those results were discarded). `r.GPUCsvStatsEnabled=1`, `r.VSync=0`, `t.MaxFPS=0`. Per BenchCam: 3 s settle → 5 s sampling + `FCsvProfiler` capture → screenshot. JSON: `CameraName, ViewportResXY, ScreenPercentage, AvgFPS, P99FrameTimeMs, AvgGameThreadMs, AvgRenderThreadMs, AvgGPUMs, P99GPUMs, AvgDrawCalls (null on Metal), DrawCallsAvailable, StreamingPoolMB`, plus a 40-CVar snapshot (`CVars`) **and each CVar's set-by source (`CVarSetBy`)**. |
| `Core/ProjectCheatManager`, `ProjectPlayerController`, `ProjectGameModeBase` | `BenchRunAllCameras` exec; `CheatClass` set in the controller ctor (not config-driven in 5.8.4). |
| `Tests/Phase0SanityAndGASTest.cpp` | Tier 1 test. |
| `Tests/Phase0RepTestActor`, `Tests/Phase0RepSmokeSubsystem` | Tier 2 replicated actor + 2-process driver (`-Phase0RepSmoke`). |
| `Bench/BenchHISMScatterActor` | Deterministic HISM foliage scatter; `bAffectDistanceFieldLighting=false` (dense masked foliage in the global DF scene cost 11.6 ms `DistanceFieldShadows`). |

### 3.3 Tier 1 — `run_tests.sh --unit` (AC 3a)
`UnrealEditor-Cmd -ExecCmds="Automation RunTests Test.Phase0.SanityAndGAS;Quit" -nullrhi …` — native tags (no INI), tag hierarchy, `UAbilitySystemComponent` on a spawned actor in a transient world, `InitAbilityActorInfo`, Mixed replication, loose tags, `PLATFORM_CPU_ARM_FAMILY` on Mac.
```
Test.Phase0.SanityAndGAS: Success     unit_summary.json: {"succeeded": 1, "succeededWithWarnings": 0, "failed": 0}
```

### 3.4 Tier 2 — `run_tests.sh --net` (AC 3b) — verified runner: 2-process Listen Server + Client
Server `UnrealEditor-Cmd … /Engine/Maps/Entry?listen -game -nullrhi -port=17777 -Phase0RepSmoke`; client `UnrealEditor … 127.0.0.1:17777 -game -nohighdpi -windowed -ResX=640 -ResY=360 -Phase0RepSmoke` (**real Metal RHI**; needs an active desktop session; `NET_CLIENT_NULLRHI=1` for headless). Server timeout starts at the first client connection (a cold Metal client can spend minutes compiling SM6 global shaders).
```
[Test.Phase0.ReplicationSmoke] SERVER ReplicatedCounter=1 … 5
[Test.Phase0.ReplicationSmoke] CLIENT OnRep ReplicatedCounter=1 … 5
[Test.Phase0.ReplicationSmoke] RESULT=PASS (client observed server-replicated ReplicatedCounter=5 >= 5)
```

### 3.5 `validate_assets.py` (AC 4)
Rules: naming prefixes, > 4096 textures forbidden, per-category caps, non-Nanite > 2000 tris needs LOD0–3, simple collision (Foliage/FX exempt), **license ledger: only APPROVED rows count — any row containing `TBD`/`PENDING` or the example placeholder is never accepted** (`load_ledger_prefixes()` returns approved + rejected prefixes; the report JSON lists both). Current ledger → approved `Bench/`; rejected `Characters/Animations/{LyraBase,GameAnimSample,FPSWeapon}/`.

| Run | Result |
|---|---|
| Negative (planted: `BadNameCube`, `SM_Test_HighPolyNoLOD` 58,540 tris / 1 LOD / no collision, `T_Test_Forbidden8K_BC` 8192², and `/Game/Characters/Animations/FPSWeapon/SM_Test_PendingPackAsset`) | `RESULT=FAIL violations=8`: naming, texture-8k-forbidden, lod-missing, collision-missing, license-ledger ×3, and **`ledger row for 'Characters/Animations/FPSWeapon/' is TBD/PENDING (not approved)`** |
| Final (fixtures deleted) on `/Game` | `RESULT=PASS violations=0 assets=19` |

### 3.6 `check_disk_budget.sh`
Audits `Game/` ≤ 45 GB, global DDC **+ the UE 5.8 Zen data dir `~/Library/Application Support/Epic/UnrealEngine/Common/Zen/Data`** ≤ 20 GB, free ≥ 60 GB.
```
(a) Game/ working folder                          5.80 GB  (<= 45 GB)  PASS
(b) Global UE DDC (Common/DDC + Zen)              2.02 GB  (<= 20 GB)  PASS
(c) Volume free space                           130.51 GB  (>= 60 GB)  PASS
RESULT: PASS
```

### 3.7 Harness changes in the audit pass
- Verbose engine/UAT/game logs now go to `Game/Saved/TestLogs/` and `Game/Saved/Logs/Bench/` (git-ignored); `TestLogs/` holds only summaries. Raw `CsvProfiler` CSVs stay in `Game/Saved/Benchmarks/`; `bench_summary.md` derives the GPU pass breakdown from them.
- `package_mac_bench.sh`: configs are fully explicit (no leakage from INI tiers), `LOCKED` runs force only `r.FullScreenMode=0`, JSON glob is run-id exact, outputs collected from the App Sandbox container.

---

## 4. Step 0.5 — Packaged Benchmark Gate (AC 5)

### 4.1 Scene — `L_Bench_Phase0` (`setup_phase0_benchmark.py`, 130 actors, engine-derived content)
Wet concrete courtyard / wet asphalt (procedural MIs, roughness 0.03–0.45), 28 puddles, 2 reflection captures; Nanite hero architecture + traditional containers / barriers / poles; HISM foliage = **72,000 masked two-sided grass cards** + 2,500 LOD0–3 shrubs; 9 × `NS_Env_RainProxy` (duplicated `FountainLightweight`; load proxy — reads as sparks, not rain); Exponential + Volumetric Fog, SkyAtmosphere, SkyLight; RND-001 §1.3 light rig (key + local flashlight with shadows, 3 remote flashlights + 3 Sentinel spots without shadows + additive fresnel cones, 2 shadowed floodlights). Cameras `CAM_Bench_01` (foliage vista), **`CAM_Bench_02` (moved: now between the container rows with an unobstructed view of courtyard / puddles / floodlight 2 / Sentinel cones 1–2; previously it faced the side of `Container_07`)**, `CAM_Bench_03` (light rig / puddles). An earlier rotation bug (yaw applied as pitch) is fixed.

### 4.2 Method
Packaged Mac `Development` `arm64`, `-nohighdpi -fullscreen -ResX=1920 -ResY=1080` + `r.FullScreenMode=0` (true fullscreen: with the default WindowedFullscreen, `MetalViewport.cpp:1125` forces `displaySyncEnabled` → 60 Hz cap regardless of `r.VSync`). Every JSON reports `ViewportResXY = 1920x1080` (0 mismatches). Config CVars via `-ForceDPCVars`; each JSON's `CVars` / `CVarSetBy` snapshot was checked, e.g. B/BT `sg.GlobalIlluminationQuality=1 [Commandline]`, `sg.ReflectionQuality=1 [Commandline]`, tuned Lumen CVars `[Commandline]`, `r.TSR.History.ScreenPercentage=100`.

Configs (all with `Flickering=1`, `r.TSR.History.ScreenPercentage=100`, `R11G11B10=1`, `UpdateQuality=1`, `Resurrection=1` unless noted):
- **A** Nanite + VSM + Lumen GI/reflections (`sg.GI 1`, `sg.Refl 2`)
- **B** Nanite off + CSM + DF shadows + Lumen SW RT **Low** (`sg.GI 1`, `sg.Refl 1`) + SSR/captures
- **BT** = B + `r.Lumen.TraceMeshSDFs.Allow=0`, `ScreenProbeGather.DownsampleFactor=32`, `TracingOctahedronResolution=4`, `ShortRangeAO.DownsampleFactor=2`, `TranslucencyVolume.GridPixelSize=64`
- **C** Nanite off + CSM + SSGI (`r.SSGI.Quality=2`) + DFAO + SSR/captures, no Lumen
- `RF0/RF1` = `r.TSR.ReprojectionField`; `Res0` = `r.TSR.Resurrection=0` (informational)

### 4.3 Results — 1080p (1920x1080), worst camera per run

| Run | TSR % | Avg FPS | P99 ms | GT ms | RT ms | **GPU ms** | Pool MB | ≤14.5 / ≤16.67 | B rule ≤12.0 / ≤14.5 |
|---|---|---|---|---|---|---|---|---|---|
| A RF1 | 70 | 50.7 | 21.33 | 0.64 | 19.71 | **19.42** | 6144 | FAIL | — |
| B RF1 (true Lumen Low) | 70 | 67.9 | 15.74 | 0.59 | 14.73 | **13.97** | 6144 | PASS | FAIL |
| BT RF1 (tuned) | 70 | 67.9 | 15.90 | 0.60 | 14.71 | **13.92** | 6144 | PASS | **FAIL** |
| BT RF0 (tuned) | 70 | 68.9 | 16.53 | 0.61 | 14.50 | **13.68** | 6144 | PASS | **FAIL** |
| C RF1 | 75 | 63.5 | 16.65 | 0.64 | 15.73 | **14.98** | 6144 | FAIL | — |
| C RF0 | 75 | 64.5 | 16.20 | 0.63 | 15.50 | **14.74** | 6144 | FAIL | — |
| C RF0 Res0 (info) | 75 | 65.5 | 15.91 | 0.61 | 15.27 | **14.54** | 6144 | FAIL | — |
| **C RF1** | **70** | 70.3 | 15.01 | 0.60 | 14.21 | **13.55** | 6144 | **PASS** | — |
| C RF0 | 70 | 71.3 | 14.76 | 0.60 | 14.02 | **13.33** | 6144 | PASS | — |
| C RF0 Res0 (info) | 70 | 72.5 | 14.40 | 0.62 | 13.79 | **13.11** | 6144 | PASS | — |
| **LOCKED run 1 (INI only)** | 70 | 71.0 | 14.83 | 0.60 | 14.07 | **13.42** | 6144 | **PASS** | — |
| **LOCKED run 2 (INI only)** | 70 | 69.7 | 15.22 | 0.62 | 14.35 | **13.66** | 6144 | **PASS** | — |

Per-camera rows and the top-6 GPU passes per camera are in `TestLogs/bench/bench_summary.md` (its generic Gate column applies ≤14.5 / ≤16.67; the stricter B rule is evaluated here). Draw calls `n/a` (Metal, §1.1). GT ≈ 0.6 ms; RT tracks GPU (the render thread waits on the GPU).

**Locked config per camera (run 1 / run 2):** CAM_Bench_01 13.01 / 13.25 ms (P99 14.20 / 14.36); CAM_Bench_02 13.42 / 13.66 (14.59 / 14.89); CAM_Bench_03 12.78 / 13.00 (14.83 / 15.22). GPU passes: **TSR 6.44–6.51 ms**, RenderDeferredLighting 1.42–1.57, Lights 0.39–1.13, ShadowDepths/Projection ~0.55.

### 4.4 Findings that drive the decision
1. **"TSR100" reclaims nothing in 5.8.4 at High.** `r.TSR.History.ScreenPercentage` defaults to 100 (`TemporalSuperResolution.cpp:54`), and BaseScalability `AntiAliasingQuality@2` (High, which the benchmark forces) also sets 100; only Epic `@3` uses 200. The JSON snapshots confirm 100, so no 4K history buffer was allocated at 1080p. TSR itself costs **6.4–7.3 ms** on M2 Pro (≈ half the frame), far above RND-001's 2.2 ms "TSR + post + UI" line. With `Flickering=1` mandated, the remaining levers are `ReprojectionField` (−0.2 ms) and `Resurrection` (−0.2 ms).
2. **Tuned B ≈ B:** at `sg.GlobalIlluminationQuality=1` Lumen uses **`LumenIrradianceFieldGather`** (1.0–1.3 ms), not ScreenProbeGather, so the tuned `r.Lumen.ScreenProbeGather.*` CVars are inert; `TraceMeshSDFs.Allow` is already 0 at Low. True Lumen SW RT Low is only **~0.4 ms** slower than locked C.
3. **B selection rule not met:** BT worst 13.68–13.92 ms GPU / P99 15.90–16.53 ms vs required ≤ 12.0 / ≤ 14.5 → **lock Config C**.
4. **C 75% fails** in every `Flickering=1` variant (14.98 / 14.74 / 14.54 ms) → **C 70% with the full High-tier TSR flags (RF1, Res1)** is the highest-fidelity passing variant (13.55 ms; LOCKED 13.42 / 13.66 ms). RF0 (13.33 ms) and RF0+Res0 (13.11 ms) are available if more margin is wanted.

### 4.5 Scalability layering (no `[SystemSettings]` locks)
Verified engine priorities (5.8.4): `r.DynamicGlobalIlluminationMethod`, `r.ReflectionMethod` and `r.Shadow.Virtual.Enable` are **Project-Settings CVars** (`RendererSettings.h` `ConsoleVariable` meta, applied at `ECVF_SetByProjectSetting`), which outrank `ECVF_SetByScalability`, so a `*Scalability.ini` cannot switch them per tier. SSGI only runs when the method is `2` (`SupportScreenSpaceDiffuseIndirect`); reflections fall back Lumen→SSR automatically when Lumen reflections are disallowed. Therefore:

| Layer | File | Content | Verified set-by in the LOCKED JSON |
|---|---|---|---|
| Cross-platform superset | `DefaultEngine.ini [RendererSettings]` | Lumen / VSM / Nanite project support, TSR, motion blur off | `r.TSR.History.UpdateQuality=1 [ProjectSetting]` |
| macOS method | `Mac/MacEngine.ini [RendererSettings]` | `DynamicGlobalIlluminationMethod=2`, `ReflectionMethod=2`, `Shadow.Virtual.Enable=0` | `2 / 2 / 0 [ProjectSetting]` |
| macOS tier quality | `Mac/MacScalability.ini` | `[ScalabilitySettings] PerfIndexValues_ResolutionQuality="50 63 70 100 100"` (High = 70%); `[ViewDistanceQuality@0..3] r.Nanite=0`; `[GlobalIlluminationQuality@2] r.SSGI.Quality=2, r.DistanceFieldAO=1, r.Lumen.DiffuseIndirect.Allow=0`; `[ReflectionQuality@2] r.SSR.Quality=2, r.Lumen.Reflections.Allow=0`; `[AntiAliasingQuality@2]` TSR history flags (explicit High values, `Flickering=1`) | `r.ScreenPercentage=70`, `sg.ResolutionQuality=70`, `r.Nanite=0`, `r.SSGI.Quality=2`, TSR flags — all `[Scalability]` |

Both `Mac/MacEngine.ini` and `Mac/MacScalability.ini` are staged in the package (`Manifest_UFSFiles_Mac.txt`). The LOCKED runs pass only `-ForceDPCVars=r.FullScreenMode=0`.

**Boot behaviour:** the benchmark protocol (TASK-001: "forces High") selects `@2`, which reproduces the locked config exactly. A **fresh install** (GameUserSettings removed) boots at **Epic `sg.*=3`** with `r.ScreenPercentage=0` (display-based): the macOS *method* layer still applies, but Epic quality (100% resolution) would miss 60 FPS. Making High the default needs `DefaultGameUserSettings.ini` (not in the TASK-001 allowlist) or first-boot logic in Phase 1. Minor: `r.TSR.History.UpdateQuality` / `r.MotionBlurQuality` in `DefaultEngine.ini` (TASK-001 Step 0.2) produce harmless "SetByScalability ignored" log warnings on every tier apply.

### 4.6 Screenshots (local, not committed — `Game/Saved/Benchmarks/`)
- Locked: `Bench_LOCKED_1080p_INI_r1_20261202-093708_CAM_Bench_0{1,2,3}.png`
- Config B tuned (Lumen Low): `Bench_BT_1080p_SP70_TSR100_RF1_20261202-093045_CAM_Bench_0{1,2,3}.png`
- Config C 75%: `Bench_C_1080p_SP75_TSR100_RF1_20261202-093113_CAM_Bench_0{1,2,3}.png`
- Config A: `Bench_A_1080p_SP70_TSR100_RF1_20261202-092948_CAM_Bench_0{1,2,3}.png`

Observations: the scene renders correctly, and the new CAM_Bench_02 shows the courtyard, puddles, floodlight and Sentinel cones. Engine primitives give Lumen little to work with, so the visual gap between B and C is under-represented; the courtyard floor reads over-bright/over-wet (art tuning).

### 4.7 Packaging
`RunUAT BuildCookRun -platform=Mac -clientconfig=Development -specifiedarchitecture=arm64 -map=L_Bench_Phase0+L_Bench_Phase0_C -build -cook -stage -pak -iostore -package` → `BUILD SUCCESSFUL`; `ProjectGame: Mach-O 64-bit executable arm64`. The staged app is kept for Director play-testing (`Game/Saved/StagedBuilds/Mac/ProjectGame.app`; `--purge-staged` available).

---

## 5. Step 0.6 — Animation Baseline (AC 6)
`Documentation/Pipeline/Asset_License_Ledger.md` (example placeholder row removed):
- `Bench/` — Phase 0 synthetic content (UE engine content, UE EULA) — **approved**.
- `Characters/Animations/LyraBase/` — Lyra Starter Game, Epic, https://www.fab.com/listings/93faede1-4434-47c0-85f1-bf27c0820ad0 — **PENDING** Director download.
- `Characters/Animations/GameAnimSample/` — UE5 Game Animation Sample, Epic, https://dev.epicgames.com/documentation/en-us/unreal-engine/game-animation-sample-project-in-unreal-engine — **PENDING**.
- `Characters/Animations/FPSWeapon/` — **PENDING DIRECTOR SELECTION** (no free listing could be verified automatically).

PENDING rows are rejected by `validate_assets.py` until the Director completes them (date imported, license verified).

---

## 6. Git Hygiene (AC 7)
- `git status --porcelain --untracked-files=all`: **0** `.uasset` / `.umap` / `Binaries/` / `Intermediate/` / `Saved/` / `Content/` / `.csv.gz` / `*-backup-*.log` / secret paths; `DefaultEngine.ini` contains no `SecurityToken`; `Game/Build/Mac/{FileOpenOrder/, Game.PackageVersionCounter}` are ignored, and the engine-default `Game/Build/Mac/Resources/*` templates were deleted (UAT regenerates them).
- `.gitignore` additions: `Game/Build/*/FileOpenOrder/`, `Game/Build/*/Game.PackageVersionCounter`, `AI_Workflow/Agent_Reports/TestLogs/**/*.csv.gz`, `AI_Workflow/Agent_Reports/TestLogs/**/*-backup-*.log`, and `Game/Build/*/Resources/Info.Template.plist` + `Game/Build/*/Resources/Sandbox.*.entitlements` (UAT re-creates these engine-default templates on every package run, so deleting them alone does not keep `git status` clean; commit customised copies later only if a real bundle ID / entitlements are introduced).
- `TestLogs/` contains only: `step01_preflight.txt`, `build_mac_ProjectGameEditor_Development.log`, `unit_summary.json`, `unit_report/index.json`, `net_summary.json`, `net_replication_evidence.txt`, `validate_assets_{final,negative}.json`, `bench/bench_summary.md`, `bench/Bench_*.json` (12 final runs).
- Pre-existing user modifications to `.gitignore` and `Documentation/AAA_FPS_TPS_Project_Handoff.md` were left untouched (only the lines above were appended to `.gitignore`). Nothing committed or pushed.

---

## 7. Deviations, Assumptions & Known Limitations

| # | Item | Detail | Action |
|---|---|---|---|
| 1 | **Lightmass blocked** (Config C baked variant) | The macOS Application Firewall lists `UnrealLightmass`, `UnrealEditor`, `UnrealEditor-Cmd` as "Block incoming connections"; Swarm/UDP messaging times out. Measured C uses a movable SkyLight (conservative). | Director: allow incoming for the three binaries, then re-run `setup_phase0_benchmark.py` and bench with `BENCH_MAP_C=/Game/Maps/L_Bench_Phase0_C`. |
| 2 | Zen-store cook hang | Same firewall cause (cooker → `zenserver` via `192.168.10.2:8558`). `bUseZenStore=False`. | Revisit if the firewall rule changes. |
| 3 | App Sandbox | 5.8 Development Mac builds are sandboxed; outputs are collected from `~/Library/Containers/com.YourCompany.ProjectGame/…`. The bundle ID is the engine default. | Set a real bundle ID later. |
| 4 | `-fullscreen` (true fullscreen) instead of `-windowed` | A 1920x1080 titled window cannot fit the 1920x1080-point desktop; true fullscreen gives exact backbuffers and no forced vsync. | Director to accept. |
| 5 | **SSGI deprecated (UE 5.8)** | The engine logs "SSGI is deprecated (from 5.8) and will be removed in a future release". | Re-evaluate Lumen Low (B, ~+0.4 ms) at Phase 3. |
| 6 | **Thin margin** | Locked C 70%: ~0.8–1.1 ms to 14.5 ms; TSR ≈ 6.5 ms dominates. | Phase 1: revisit the RND-001 TSR budget; consider RF0/Res0 (−0.2/−0.4 ms) after visual review. |
| 7 | Fresh install boots at Epic | §4.5. | Phase 1 settings / `DefaultGameUserSettings.ini`. |
| 8 | Draw calls unavailable on Metal | `null` in the JSON. | Xcode GPU capture / Insights. |
| 9 | Insights / Metal System Trace not captured | Needs GUI interaction. | Director-assisted. |
| 10 | Intermittent startup SIGSEGV | 2 of ~80 packaged launches crashed at startup (exit 139). The one crash report captured (`~/Library/Logs/DiagnosticReports/ProjectGame-2026-12-02-061527.ips`) is inside AppKit/LaunchServices → allocator → `FLLMTracker::PopTag`, before project code; the second crash produced no new report. Retries passed. | Monitor; likely engine/OS. |
| 11 | Synthetic content | Under-represents Lumen/Nanite benefits and texture streaming. | Re-bench at Phase 3 with real assets. |
| 12 | 1440p | Not re-run in this pass (Director: 1080p is the locked reference); earlier 1440p data was superseded. | — |

---

## 8. Exact Commands (final pass)
```bash
AI_Workflow/Automation/cli/build_mac.sh                     # after Build.sh … -Clean
UE_SCRIPT_QUIT=1 UnrealEditor.app/Contents/MacOS/UnrealEditor Game/ProjectGame.uproject -ExecutePythonScript=AI_Workflow/Automation/ue_scripts/setup_phase0_benchmark.py -unattended
AI_Workflow/Automation/cli/package_mac_bench.sh --package
BENCH_LABEL_SUFFIX=_TSR100_RF1 BENCH_EXTRA_CVARS="r.TSR.ReprojectionField=1" AI_Workflow/Automation/cli/package_mac_bench.sh --run 1080 A B BT C
BENCH_LABEL_SUFFIX=_TSR100_RF0 BENCH_EXTRA_CVARS="r.TSR.ReprojectionField=0" AI_Workflow/Automation/cli/package_mac_bench.sh --run 1080 BT C
BENCH_LABEL_SUFFIX=_TSR100_RF0_Res0 BENCH_EXTRA_CVARS="r.TSR.ReprojectionField=0,r.TSR.Resurrection=0" AI_Workflow/Automation/cli/package_mac_bench.sh --run 1080 C
BENCH_LABEL_SUFFIX=_r1 AI_Workflow/Automation/cli/package_mac_bench.sh --run 1080 LOCKED   # and _r2
UE_SCRIPT_QUIT=1 [VALIDATE_ROOT=…] UnrealEditor-Cmd Game/ProjectGame.uproject -ExecutePythonScript=AI_Workflow/Automation/ue_scripts/validate_assets.py -nullrhi -unattended
AI_Workflow/Automation/cli/run_tests.sh --all
AI_Workflow/Automation/cli/check_disk_budget.sh
```
