# AI Workflow, Multi-Agent Operating Model & Vertical Slice Production Plan

- **Document ID:** `PLN-001`
- **Status:** Approved v1.1 (Director Approved: 2026-12-01)
- **Last Updated:** 2026-12-01
- **Unreal Project Path:** `Game/ProjectGame.uproject` (`ProjectGame` / `ProjectGameEditor`)
- **Human Role:** Project Director (Vision, Approvals, Visual Judgment, Manual Polish, Screenshot Review)
- **AI Ecosystem:** **Gemini (Gemini 4 Neon)** (Design, Research, Specification, Subagent Spec/Code Review, and Local Implementation on M2 Pro Mac) — with full compatibility for **Claude Code** parallel or handoff implementation at any stage

---

## 1. Human-AI Operating Model & Division of Labor

### 1.1 Confirmed Workflow Loop
1. **Direction & Discussion (Director + Gemini, Japanese):** Align on design decisions, trade-offs, and scope.
2. **Specification Authoring & Specialist Delegation (Gemini, English):** Gemini acts as coordinator, delegating independent research, domain-specific specification drafting, verification, and non-overlapping implementation/tooling subtasks to specialist subagents in parallel while enforcing strict file allowlists.
3. **Independent Spec & Output Review (Gemini Subagent):** A separate auditor subagent (distinct from authoring subagents) reviews specifications, code diffs, and implementation reports for contradictions, UE 5.8.4 / macOS / 60 FPS flaws, and missing edge cases before Director sign-off.
4. **Director Approval:** Director reviews and approves specifications prior to implementation. Whenever handing off an implementation prompt to Claude Code, Gemini explicitly includes a **recommended effort level** (`low` / `medium` / `high` / `xhigh` / `max`) and brief rationale alongside the prompt.
5. **Implementation & Local Verification (Claude Code on M2 Pro Mac):** Implements C++, Python editor tools, config, and CLI scripts strictly against approved specs; compiles (`arm64`) via UBT/Xcode; runs automated tests and produces evidence reports.
6. **Visual & Gameplay Review Gate (Director + AI):** Director plays PIE/packaged builds on M2 Pro Mac, reviews/captures fixed-camera screenshots and telemetry, and approves or issues revision tickets.

### 1.2 Honest Boundaries (Where Human Judgment Is Mandatory)
AI agents accelerate code, architecture, validation scripts, and specification rigor—they do **not** replace:
- Final art direction, composition, lighting mood, and weapon "game feel" tuning.
- Curating, importing, and visually inspecting free Fab/Megascans/Lyra assets for visual cohesion.
- Hands-on UE5 Level Editor layout refinement, sequencer cameras, and manual animation polish when procedural/retargeted results fall short.

---

## 2. Multi-Agent Structure & Binary Asset Safety Rules

Start small and expand only once interfaces stabilize. Operate with **2–3 bounded roles** in Phases 0–1; expand up to **5 roles** only in Phases 2–3 when tasks are genuinely independent.

### 2.1 Specialist Agent Roles (Under Claude Code Coordinator)
1. **Coordinator / Tech Lead (Always Active):** Reads approved Gemini specs, decomposes into single-owner tasks (`AI_Workflow/Tasks/TASK-XXX.md`), enforces file allowlists, reviews diffs, integrates branches, and compiles milestone reports.
2. **Core Gameplay & Networking Agent:** Owns `Game/Source/ProjectGame/{Core,Character,GAS,Weapons,Gadgets,Interaction,UI}/`.
3. **AI & Environment Systems Agent:** Owns `Game/Source/ProjectGame/{AI,Environment,Faction,Narrative}/`.
4. **Rendering & Performance Agent:** Owns `Game/Config/DefaultEngine.ini` (rendering CVars), `Scalability.ini`, `UBenchmarkSubsystem`, and Master Material specifications.
5. **Tools, Pipeline & QA Agent:** Owns `Game/Source/ProjectGameEditor/`, `AI_Workflow/Automation/` (Editor Python scripts, CLI build/test/disk scripts, automated test harnesses).

### 2.2 Strict Anti-Conflict & Repository Safety Rules
- **Repository Separation (Current Baseline):**
  - **GitHub (`haruyashimadajp/3D-action`, `main`):** Stores `Documentation/`, `AI_Workflow/`, `Game/ProjectGame.uproject`, `Game/Source/`, `Game/Config/` (non-secret configs only), and tooling scripts.
  - **Local Mac Storage Only (Protected by `.gitignore`):** `*.uasset`, `*.umap`, `Game/Config/*LocalSecrets*.ini`, `Binaries/`, `Intermediate/`, `Saved/`, `DerivedDataCache/`. `.gitignore` explicitly blocks accidental binary commits until a deliberate LFS/Perforce migration.
- **Zero Concurrent Binary Edits:** Two agents may **never** edit the same `.uasset`, `.umap`, or `Config/*.ini` file concurrently.
- **World Partition Data Layer Ownership:** Map work is strictly partitioned across `DL_Sector01_BaseArchitecture`, `DL_Sector01_FoliageAndPCG`, `DL_Sector01_GameplayAndAI`, and `DL_Sector01_LightingAndAtmosphere`. Only one operator (human or script) modifies a Data Layer at a time.
- **Explicit File Allowlist per Task:** Every task ticket in `AI_Workflow/Tasks/` must list the exact files/directories permitted for creation or modification.
- **Mandatory Implementation Report:** Every completed task writes a report in `AI_Workflow/Agent_Reports/` listing: changed files, assumptions made, exact build/test commands run, pass/fail output, and known limitations.

### 2.3 Source Control Escalation Trigger (Local Binaries -> Git LFS / Perforce)
Re-evaluate moving Unreal binary assets into shared version control if:
- Binary asset count exceeds ~500 `.uasset` files or risk of local loss/overwrite grows, OR
- A second machine (e.g., Windows build runner/PC) joins the workflow.
- Action: Either run `git lfs install` + remove the `*.uasset`/`*.umap` ignore lines (`.gitattributes` is already pre-configured for LFS locking) or deploy local/NAS Perforce Helix Core (free up to 5 users).

---

## 3. Controlled AI-to-Unreal Automation Layer

Agents interact with Unreal Engine 5.8.4 exclusively through **deterministic, version-controlled scripts & runtime C++ hooks**:

1. **Editor-Only Unreal Python API (`AI_Workflow/Automation/ue_scripts/`):**
   - `validate_assets.py`: Audits naming conventions, ORM texture packing, max resolution caps (no 8K), LOD counts, collision presence, and `Asset_License_Ledger.md` entries.
   - `setup_data_layers.py`: Creates/verifies the 4 standard `DL_Sector01_*` World Partition Data Layers and places benchmark markers (`CAM_Bench_01_ApproachVista` through `CAM_Bench_06_EnemyCloseUp`).
   - *(Note: Python scripts run in Editor only—never in packaged builds.)*
2. **Runtime C++ Benchmark & Editor C++ Module:**
   - `UBenchmarkSubsystem` (in `ProjectGame`, Development builds): Executed in **packaged macOS `.app`** via `-ExecCmds="Bench.RunAllCameras"` to cycle `CAM_Bench_01_ApproachVista`–`CAM_Bench_06_EnemyCloseUp`, trigger `CsvProfile`, capture screenshots, and emit JSON telemetry.
   - `ProjectGameEditor`: Exposes operations unavailable in Python (Gameplay Tag audit, `UDamageZoneComponent` validation, NavMesh connectivity assertions).
3. **CLI Build, Test & Resource Harness (`AI_Workflow/Automation/cli/`):**
   - `build_mac.sh`: Parameterized with `UE_ROOT` (verified UE 5.8.4 path) and compatible Xcode check; builds `ProjectGameEditor Mac Development` (`arm64`-only) and reports clean exit code + warning summary.
   - `run_tests.sh`: Two-tier runner:
     - **Tier 1 (`--unit`):** Headless `UnrealEditor-Cmd -nullrhi` unit/simulation tests (`Test.GAS.WeaponFireAndReload`, `Test.Environment.AnomalyFogCycle`, `Test.AI.AutoSecDamageZones`).
     - **Tier 2 (`--net`):** Networked Co-op replication tests (`Test.GAS.ReconPulseSync`, `Test.Multiplayer.DBNOAndRevive`) via validated CQTest net-driver harness or 2-process `RunUAT` Listen Server + Client smoke runner.
   - `check_disk_budget.sh`: Audits (a) project folder (`<= 45 GB`), (b) global/local UE DDC (`<= 20 GB`), and (c) macOS volume free space (`>= 60 GB` headroom warning before packaging).

---

## 4. Phased Vertical Slice Production Plan

Quality takes precedence over speed (no arbitrary deadlines). Do **not** advance to the next phase until every Exit Gate criterion of the current phase passes with verified evidence.

### Phase 0 — Environment Verification, Automation Harness & 60 FPS Rendering Gate
- **Goal:** Verify local UE 5.8.4 + Xcode toolchain, establish `Game/ProjectGame.uproject`, prove build/test/benchmark automation, and lock the 60 FPS rendering configuration before full content creation.
- **Key Deliverables:**
  - Verify installed UE 5.8.4 path (`UE_ROOT`) and compatible Xcode version on M2 Pro Mac; configure Mac Development builds as **`arm64`-only**.
  - Initialize `Game/ProjectGame.uproject` (`ProjectGame` + `ProjectGameEditor`) with locked plugins: `GameplayAbilities`, `EnhancedInput`, `StateTree`, `GameplayStateTree`, `OnlineSubsystem`, `OnlineSubsystemNull`, `PCG`, `Niagara`, `PythonScriptPlugin`, `EditorScriptingUtilities`.
  - Implement `UBenchmarkSubsystem`, `build_mac.sh`, `run_tests.sh` (both Tier 1 and Tier 2 dummy replication smoke test), `validate_assets.py`, `check_disk_budget.sh`, and `Documentation/Pipeline/Asset_License_Ledger.md`.
  - Curate & log initial free animation baseline (Epic Lyra Starter Game / UE5 Game Animation Sample + vetted free Fab FPS weapon animation pack).
  - Build compact 4P-load stress benchmark scene (wet concrete, puddles, HISM foliage, rain, fog, 4 flashlights [1 shadow + 3 non-shadow], 3 Sentinel cones, 2 floodlights) and test **Config A / B / C** (`RND-001` §3) in a **packaged macOS `Development` (`arm64`) build**.
- **Exit Gate (Definition of Done):**
  - Clean `arm64` macOS C++ build + passing Tier 1 & Tier 2 dummy tests via CLI.
  - Packaged macOS benchmark profiling report (`UBenchmarkSubsystem` CSV + Unreal Insights + Xcode Metal System Trace) confirming **`<= 14.5 ms` GPU time (`>= 60 FPS`)** on M2 Pro Mac.
  - Locked `DefaultEngine.ini` & `Scalability.ini` approved by Director.

### Phase 1 — Co-op Core Movement, CameraRig, GAS & Primary Weapon
- **Goal:** Implement and verify grounded tactical FPS feel and server-authoritative multiplayer foundation in a greybox test arena (`L_Gym_Combat`).
- **Key Deliverables:**
  - `AProjectPlayerCharacter`, `UCameraRigComponent` (dual-mesh FPS + TPS seam), `UTacticalMovementComponent` (sprint, crouch, CMC-authoritative replicated lean).
  - GAS foundation (`AProjectPlayerState` ASC with Listen Server/Autonomous/Simulated init, `UCombatAttributeSet`, `USurvivalAttributeSet`).
  - `WPN_AR_Carbine` (`AWeaponBase` with replicated ammo, GAS `TargetData` server-validated hitscan + tracer, ADS with Control Rig sight alignment, recoil, fire modes, tactical/empty reload, shadow-policy-compliant flashlight, impact FX stubs).
  - Co-op Downed (DBNO), single-interactor 4s Revive, Spectate mode, Friendly Fire OFF, Host Disconnect handling, and Solo fail/restart.
  - Lightweight C++ `UUserWidget` HUD (crosshair, ammo, health, squad bars).
- **Exit Gate (Definition of Done):**
  - Automated tests `Test.GAS.WeaponFireAndReload` (Tier 1) and `Test.Multiplayer.DBNOAndRevive` (Tier 2) pass.
  - 2-player PIE (`Listen Server + Client`, Single Process, `Medium` scalability) verified on M2 Pro Mac with zero replication errors/warnings and smooth remote lean/ADS/flashlight sync.
  - Director approves gunplay feel and responsiveness in greybox.

### Phase 2 — Tactical Recon Pulse, Anomaly Fog Surge & Autonomous Security Unit
- **Goal:** Complete the Vertical Slice combat triad (Gadget + Hazard + Enemy AI) and prove the complete Co-op combat encounter in greybox (`L_Gym_Combat`).
- **Key Deliverables:**
  - `GAD_ReconPulse` (`GA_ReconPulse`, 45m expanding wave VFX/SFX, `UReconTargetComponent` replicated mark state for both AI and non-GAS props, squad-synchronized visor diamonds + lightweight overlay highlight, +10% weakpoint damage GE).
  - `ENV_AnomalyFogSurge` (`UAnomalyFogComponent` on `AProjectGameState`, synchronized fog/particulate ramp, `AContaminationVolume` respirator filter drain `10/s` / recovery `15/s` / tick damage `5/s`).
  - `AI_AutoSec_Sentinel` (modular socket-attached armor plates & weakpoint core, `UDamageZoneComponent` with `60` post-mitigation plate break, `2.0x` weakpoint, `40` stagger + `6.0s` immunity cooldown, fog-scaled `UAIPerceptionComponent`, 4-state Server-only `StateTree`, 0.45s telegraphed 4-round tracer burst, fresnel searchlight cone, destruction VFX).
  - `IInteractableInterface` + Sector Gate Override Terminal (single-interactor 5.0s channel) + Ammo Resupply Crate (`15s` personal cooldown) + lightweight Narrative Log stub.
- **Exit Gate (Definition of Done):**
  - Automated tests `Test.Environment.AnomalyFogCycle`, `Test.AI.AutoSecDamageZones` (Tier 1), and `Test.GAS.ReconPulseSync` (Tier 2) pass.
  - Complete Solo and 2-player Co-op encounter playable start-to-finish in greybox with zero navmesh stalls or soft-locks.
  - Director approves enemy readability, telegraphing, stagger feel, and Co-op Recon Pulse balance.

### Phase 3 — Sector 01 World Partition Assembly, Free Asset Lookdev & 60 FPS Visual Lock
- **Goal:** Build Sector 01 (`L_Sector01_QuarantineCheckpoint`, 250m × 250m) to near-photorealistic film quality using curated free assets, unified Master Materials, PCG, lighting, rain/fog atmosphere, and full audio polish while strictly holding **60 FPS**.
- **Key Deliverables:**
  - Blockout -> Art Pass across Zone A (Approach), Zone B (Checkpoint Courtyard), Zone C (Research Gate Admin Building) cleanly organized across the 4 `DL_Sector01_*` Data Layers + distant vista / HLOD setup.
  - 4 Project Master Materials applied across all curated Fab/Megascans/Blender assets; 100% pass rate on `validate_assets.py` and full `Asset_License_Ledger.md` compliance.
  - Complete audio pass (rain ambience, surface footsteps, weapon mechanics, servo hum, telegraphed alarm, fog rumble, pulse sonar, respirator breathing).
  - All 6 runtime benchmark presets (`CAM_Bench_01_ApproachVista` through `CAM_Bench_06_EnemyCloseUp`) executed in packaged macOS `Development` (`arm64`) build via `Bench.RunAllCameras`.
- **Exit Gate (Vertical Slice Sign-Off):**
  - **60 FPS Gate:** All 6 benchmark views—including `CAM_Bench_03_SurgeWorstCase` and live FP `CAM_Bench_05_WeaponHero`—measure **`>= 60 FPS` (`<= 16.67 ms`)** in packaged macOS build on M2 Pro Mac.
  - **Resource Gate:** Combined UE disk footprint within budget (`check_disk_budget.sh` PASS), packaged RAM `<= 8.0 GB`, zero texture pool thrashing.
  - **Quality Gate:** Director approves fixed-camera screenshots and live Co-op playthrough as meeting the cinematic photorealistic bar.

### Phase 3b (Post-VS Online Gate) — Internet Co-op via Epic Online Services (EOS)
- **Goal:** Upgrade LAN/loopback Co-op to internet P2P lobbies after Vertical Slice gameplay and 60 FPS sign-off.
- **Key Deliverables:**
  - Verify UE 5.8.4 macOS EOS compatibility; lock **either** `OnlineSubsystemEOS` (v1) **or** `OnlineServicesEOS` (v2)—never both.
  - Store EOS credentials strictly in `.gitignore`d `Game/Config/LocalSecrets.ini` (or env vars); verify macOS Gatekeeper / `EOS_DevAuthTool` / Standalone lobby join flow between two machines.

---

## 5. Immediate Next Step (Post-Approval)

Once the Director approves `GDD-001`, `TDD-001`, `RND-001`, and `PLN-001`:
1. Generate the first implementation-ready task packet: **`AI_Workflow/Tasks/TASK-001_Phase0_ProjectInit_and_Benchmark.md`** for Claude Code to execute locally on the M2 Pro Mac.
2. Create **`Documentation/Pipeline/Asset_License_Ledger.md`** template for tracking free asset provenance from Day 1.
