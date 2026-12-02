# Technical Architecture Specification (Unreal Engine 5.8.4)

- **Document ID:** `TDD-001`
- **Status:** Approved v1.1 (Director Approved: 2026-12-01)
- **Last Updated:** 2026-12-01
- **Unreal Project Path:** `Game/ProjectGame.uproject`
- **C++ Modules & Targets:** `ProjectGame` (Runtime), `ProjectGameEditor` (Editor); `ProjectGame.Target.cs`, `ProjectGameEditor.Target.cs`
- **Engine Version:** Unreal Engine **5.8.4**
- **Target Platforms:** macOS (Apple Silicon `arm64` / Metal 3) & Windows PC (DX12)
- **Networking Model:** 1–4 Player Co-op PvE (Listen Server baseline, Dedicated Server-compatible C++ architecture)

---

## 1. Architectural Principles

1. **Server-Authoritative Gameplay First:** Even in solo play (local standalone instance) and 2–4 player Listen Server Co-op, all authoritative state changes—health, armor plate breaks, ammo consumption, Recon Pulse marks, Anomaly Fog state, AI StateTree decisions, and objective progress—execute strictly on the **Server**.
2. **C++ Core, Blueprint Presentation:** Performance-critical systems, replication, GAS abilities/attributes, AI StateTree tasks, runtime benchmarking, and data models live in **C++**. Blueprints are strictly limited to asset wiring, DataAsset tuning, AnimBPs, VFX/SFX binding, and rapid visual iteration.
3. **Dedicated-Server Readiness:** Never assume `GetFirstPlayerController()` or local HUD exists inside authoritative gameplay/AI code. Guard cosmetic/audio calls with `GetNetMode() != NM_DedicatedServer` and route presentation through Gameplay Cues or `OnRep` hooks.
4. **Future-Proof Extension Seams:** Preserve clean interfaces for TPS camera switching, additional enemy factions (`HostileHuman`, `AnomalyEntity`), multi-weapon loadouts, and narrative/quest triggers without overbuilding unused systems in the Vertical Slice.
5. **Platform-Neutral C++:** No macOS-only headers or APIs inside `ProjectGame` runtime code (isolate any platform-specific build/editor hooks under `#if PLATFORM_MAC` in `ProjectGameEditor`), keeping Windows PC compilation clean when introduced post-VS.
6. **Strict Binary Ownership:** Minimize monolithic Blueprints and monolithic maps. Use C++ base classes, `UPrimaryDataAsset` definitions, and World Partition **One File Per Actor (OFPA)** so agents never collide on binary assets.

---

## 2. Engine Module & Plugin Baseline (UE 5.8.4)

### 2.1 Enabled Plugins (All Built-in / Free — Locked for Phases 0–3)
- `GameplayAbilities` (GAS — abilities, attributes, effects, gameplay cues, tags)
- `EnhancedInput` (rebindable keyboard/mouse + gamepad input mapping contexts)
- `StateTree` & `GameplayStateTree` (modular hierarchical AI & encounter state logic)
- `OnlineSubsystem` + `OnlineSubsystemNull` (Phases 0–3 LAN / local loopback / PIE Co-op testing)
- `PCG` (Procedural Content Generation for foliage, debris, ground dressing)
- `Niagara` (rain, fog particulates, weapon/impact/electric VFX)
- `PythonScriptPlugin` & `EditorScriptingUtilities` (Editor-only asset validation & setup automation)

*Explicitly Deferred / Excluded in Phases 0–3:*
- **`CommonUI`:** **Excluded** for Vertical Slice. Use lightweight C++ `UUserWidget` + `EnhancedInput` to avoid UI plugin complexity and overhead.
- **Epic Online Services (EOS):** Deferred to **Phase 3b (Post-VS Online Gate)**. When enabled in Phase 3b, verify UE 5.8.4 macOS support and lock **exactly one** stack (`OnlineSubsystemEOS` v1 OR `OnlineServicesEOS` v2—never both simultaneously). All EOS credentials (`ClientSecret`, `DeploymentId`, `SandboxId`) MUST live in an untracked `.gitignore`d local config (`Game/Config/LocalSecrets.ini`) or environment variables—never in committed `DefaultEngine.ini`.

### 2.2 Repository & C++ Module Structure
```text
3D-action/
├── Documentation/                   # Design, Technical, Rendering, Pipeline specs
├── AI_Workflow/                     # Tasks, Agent_Reports, Reviews, Automation scripts
└── Game/
    ├── ProjectGame.uproject         # Canonical UE 5.8.4 project file
    ├── Config/                      # DefaultEngine.ini, Scalability.ini (no secrets!)
    ├── Content/                     # Binary assets (local-only until explicit LFS/Perforce switch)
    └── Source/
        ├── ProjectGame.Target.cs
        ├── ProjectGameEditor.Target.cs
        ├── ProjectGame/             # Runtime module
        │   ├── Core/                # GameMode, GameState, PlayerState, PlayerController, BenchmarkSubsystem
        │   ├── Character/           # BaseCharacter, PlayerCharacter, CameraRigComponent, TacticalMovementComponent
        │   ├── GAS/                 # AbilitySystemComponent, AttributeSets, GameplayAbilities, GameplayCues
        │   ├── Weapons/             # WeaponBase (replicated ammo), WeaponDataAsset, Ballistics/HitValidation
        │   ├── Gadgets/             # ReconPulseAbility, ReconTargetComponent, VisorMarkerSubsystem
        │   ├── Environment/         # AnomalyFogComponent (on GameState), ContaminationVolume
        │   ├── AI/                  # AutoSecCharacter, AutoSecAIController, StateTree Tasks/Evaluators, DamageZoneComponent
        │   ├── Interaction/         # IInteractableInterface, InteractionComponent, GateOverrideTerminal, AmmoResupplyCrate
        │   ├── Faction/             # GenericTeamAgent & GameplayTag Faction utilities
        │   ├── Narrative/           # Lightweight NarrativeTriggerVolume & LogEntryDataAsset stubs
        │   └── UI/                  # Lightweight C++ UUserWidget HUD & ViewModel bindings
        └── ProjectGameEditor/       # Editor-only module (custom asset validators, NavMesh checks, tag audits)
```

---

## 3. Networking & Co-op Architecture (1–4 Players)

### 3.1 Session & Topology Strategy
- **Solo Mode:** Runs locally as Standalone using identical GAS/AI/Environment code paths (DBNO bypassed when alive squad count reaches 0).
- **Co-op Mode (2–4 Players):**
  - **Phases 0–3 Baseline:** Listen Server over `OnlineSubsystemNull` (LAN / local loopback / 2-player PIE).
  - **Phase 3b Online Gate:** Listen Server P2P Lobbies over EOS (NAT traversal, zero dedicated server hosting cost).
  - **Disconnect Handling:** Clients bind `GEngine->OnNetworkFailure()` to return cleanly to the Main Menu with an explicit `"Host Disconnected"` message.

### 3.2 Authority & Replication Matrix
| System | Authority | Replication Mechanism | Notes / Edge Cases |
| :--- | :--- | :--- | :--- |
| **Movement, Sprint, Crouch, Lean** | Server + Client Prediction | `UTacticalMovementComponent` (`UCharacterMovementComponent` subclass) with custom `FSavedMove_Character` flags (`bWantsToSprint`, `LeanDirection`) | **CMC is the sole source of truth for Lean.** Replicated `TargetLeanAlpha` drives smooth remote visuals and mirrors cosmetic query tags (`State.Combat.Leaning*`) without dual-authority desync. |
| **Aim Pitch & Flashlight Toggle** | Server | Compressed replicated `AimPitch` + `bFlashlightEnabled` (`RepNotify`) | Remote clients spawn non-shadow-casting flashlight beam (`RND-001` light policy). |
| **Player Attributes (HP, Filter)** | Server | GAS `UAttributeSet` on `AProjectPlayerState` (`Mixed` replication mode) | Persists across DBNO/Spectate transitions. |
| **Weapon Ammo & Fire State** | Server | Replicated properties on `AWeaponBase` (`AmmoInMag`, `AmmoReserve`, `FireMode`) | Stored on `AWeaponBase` (not flat on PlayerState) to preserve clean multi-weapon extensibility; validated by `GA_WeaponFire` / `GA_WeaponReload`. |
| **Weapon Fire & Hit Validation** | Client Predict + Server Validate | GAS `GA_WeaponFire` + `CallServerSetReplicatedTargetData` (`FPredictionKey`) | Client plays immediate recoil/muzzle FX and sends hit `TargetData`. Server validates refire interval, ammo `> 0`, unobstructed eye-to-impact LOS, and target bounds proximity (`<= 150 cm` latency tolerance) before applying `GameplayEffect` damage. |
| **Tactical Recon Pulse** | Server | GAS `GA_ReconPulse` + `GameplayCue` wave + **`UReconTargetComponent`** replicated `MarkedUntilServerTime` & `EReconTargetCategory` | Works on **all** target actors (Crates, Terminals, Contamination Volumes, Enemies) without requiring an ASC. If owner implements `IAbilitySystemInterface`, Server also applies `GE_ReconMarked` (`State.ReconMarked`, +10% weakpoint dmg). |
| **Anomaly Fog Surge (`ENV_AnomalyFogSurge`)** | Server (`AProjectGameState`) | **`UAnomalyFogComponent`** attached to `AProjectGameState` replicating `FAnomalyFogState` (`Phase`, `TargetIntensity`, `PhaseEndServerTime`) | **Never placed on a `UWorldSubsystem`** (subsystems cannot replicate). Clients interpolate fog/particles smoothly against `GetServerWorldTimeSeconds()`. |
| **Autonomous Security Unit AI** | Server Only | `StateTreeAIComponent` on Server; replicates `EAISecurityAlertState`, `AimTarget`, `BrokenArmorMask`, `Health` | Clients drive searchlight color, 0.45s telegraph optic, sparks, plate detachment, and death VFX via `OnRep` & Gameplay Cues. |
| **Revive & Gate Terminal** | Server | Single-interactor lock (`InteractingPlayer` + replicated `HoldProgress` `0..1`) | Client allows start at `<= 2.0m`; Server enforces `<= 2.2m` cancel buffer, unobstructed reach, and alive state. |

---

## 4. Gameplay Ability System (GAS) Architecture

### 4.1 Ownership, Initialization & Instancing Rules
- **Player ASC:** Hosted on `AProjectPlayerState` (`EGameplayEffectReplicationMode::Mixed`).
  - **Mandatory Initialization Sites (Listen Server Safety):** Call `InitAbilityActorInfo(PlayerState, Character)` in:
    1. `AProjectPlayerCharacter::PossessedBy()` (Server — handles Listen Server host & server-side clients)
    2. `AProjectPlayerCharacter::OnRep_PlayerState()` (Clients — handles both **Autonomous Proxy** AND **Simulated Proxies** so remote GameplayCues and tag delegates fire reliably).
- **AI ASC:** Hosted directly on `AAutoSecCharacter` (`EGameplayEffectReplicationMode::Minimal`).
- **Instancing Policy:** Every Gameplay Ability MUST use `EGameplayAbilityInstancingPolicy::InstancedPerActor`.

### 4.2 Core Attribute Sets
1. **`UCombatAttributeSet` (Shared by Players & AI):**
   - `Health`, `MaxHealth`
   - `IncomingDamage` (Meta-attribute, Server-only calculation in `PostGameplayEffectExecute`)
   - *(Per-plate Sentinel armor HP is tracked inside `UDamageZoneComponent` rather than a conflicting scalar attribute; a player-only `Armor` attribute may be added in Phase 2+ if player armor vests are introduced.)*
2. **`USurvivalAttributeSet` (Players only):**
   - `RespiratorFilter` (`0–100`), `MaxRespiratorFilter` (`100`)

### 4.3 Core Gameplay Tags Taxonomy
- `Ability.Weapon.Fire`, `Ability.Weapon.Reload`, `Ability.Weapon.ADS`, `Ability.Weapon.Flashlight`
- `Ability.Gadget.ReconPulse`
- `Ability.Interaction.Use`, `Ability.Interaction.Revive`
- `State.Combat.Downed`, `State.Combat.Dead`, `State.Combat.Spectating`, `State.Combat.ADS`, `State.Combat.Sprinting`, `State.Combat.LeaningLeft`, `State.Combat.LeaningRight`
- `State.ReconMarked`
- `State.Environment.InContamination`, `State.Environment.AnomalySurgeActive`
- `State.AI.Staggered`, `State.AI.StaggerImmune`, `State.AI.ArmorBroken`
- `Faction.Player`, `Faction.AutonomousDefense`, `Faction.HostileHuman`, `Faction.AnomalyEntity`
- `Damage.Type.Ballistic`, `Damage.Type.Weakpoint`, `Damage.Type.Contamination`, `Damage.Type.Explosion`

---

## 5. Character, Camera & Future TPS Compatibility

- **`UCameraRigComponent`:** Manages camera socket/offset, FOV transitions (Hip -> ADS), procedural recoil/sway, lean roll/offset, and `ECameraPerspective` (`FirstPerson`, reserved `ThirdPerson`).
- **Dual-Mesh Setup:**
  - `GetMesh()` = Full-body Third-Person Skeletal Mesh (`OwnerNoSee = true` in FPS, `bCastHiddenShadow = true` for grounded world shadow).
  - `FirstPersonMesh` = Dedicated Arms Skeletal Mesh attached to camera rig (`OnlyOwnerSee = true`, `CastShadow = false`).
- **TPS Readiness Rule:** Muzzle FX spawn on `FirstPersonWeaponMesh` for owning client in FPS and on `ThirdPersonWeaponMesh` for remote players (and owning client if TPS is activated). Aim traces use authoritative eye/camera convergence, never raw FP bone sockets.

---

## 6. AI, Damage Zones & Modular Enemy Anatomy

### 6.1 `AAutoSecCharacter` & `UDamageZoneComponent`
- **Socket-Attached Modular Meshes:** Breakable chest/shoulder armor plates and the glowing optical/core weakpoint are **separate socket-attached Static Mesh components** on `AAutoSecCharacter`. This enables:
  1. Exact per-component hit identification (`ArmorPlate_Chest`, `ArmorPlate_LeftShoulder`, `ArmorPlate_RightShoulder`, `Weakpoint_Core`).
  2. Independent visual highlight/overlay rendering for the Amber Weakpoint vs Red Unit body during Recon Pulse (`GDD-001` §7).
  3. Clean physical plate detachment (hide/detach plate + spawn debris VFX) when per-plate HP drops to `0` (`60` post-mitigation / `120` raw).
- **Stagger & Immunity Loop:** Accumulating `40` weakpoint damage applies `GE_AI_Stagger` (`1.2s`, grants `State.AI.Staggered`), interrupting active combat tasks. On stagger end, Server automatically applies `GE_AI_StaggerImmunity` (`6.0s`, grants `State.AI.StaggerImmune`) to prevent stunlock in 4-player Co-op.
- **Perception (`UAIPerceptionComponent`):**
  - Sight Radius dynamically driven by `UAnomalyFogComponent` (`4000 cm` Ambient -> `2200 cm` Active Surge).
  - Hearing detects gunfire (`4500 cm`), sprinting (`900 cm`), and nearby bullet impacts (`1200 cm`).
- **StateTree (`ST_AutoSec_Sentinel`):**
  - Strictly Server-only (`StateTreeAIComponent`).
  - States: `Patrol` -> `Suspicious` -> `Combat` (`AcquirePosition` via EQS -> `TelegraphAttack` 0.45s -> `BurstFire` 4 fast visible tracer projectiles @ `12` dmg -> `Cooldown` 1.6s) -> `Disrupted` (Stagger) -> `Destroyed`.
  - **Dynamic Light Compliance:** Sentinel red searchlight uses a lightweight fresnel volumetric cone mesh + non-shadow-casting spotlight (or max 1 nearest shadow caster per `RND-001` §1.3).

---

## 7. World Partition & Open-World Readiness

- **Master Map:** `L_Sector01_QuarantineCheckpoint` (World Partition enabled, One File Per Actor).
- **Runtime Grid Settings:**
  - Cell Size: `12800 cm` (128m).
  - Loading Range: `38400 cm` (384m) — keeps the entire `250m × 250m` playable Sector 01 active without mid-combat streaming hitches while preserving seamless open-world expansion beyond 250m.
- **Horizon & HLOD Policy:** Because `384m` encompasses the playable sector, distant non-playable horizon vistas (>384m perimeter terrain/ruins) use lightweight non-spatially-loaded vista meshes or explicit `Instanced` HLODs verified in Phase 3.
- **Data Layers:**
  - `DL_Sector01_BaseArchitecture` (Always loaded / non-spatially-loaded in VS)
  - `DL_Sector01_FoliageAndPCG`
  - `DL_Sector01_GameplayAndAI`
  - `DL_Sector01_LightingAndAtmosphere`
- **Benchmark Streaming Sources:** Every runtime benchmark camera actor includes a `UWorldPartitionStreamingSourceComponent` so future loading-range reductions never capture unloaded cells.

---

## 8. Runtime Benchmarking, Testing & Build Verification

### 8.1 Runtime C++ Benchmark Subsystem (`UBenchmarkSubsystem`)
*Critical Rule: `PythonScriptPlugin` is Editor-only and cannot run inside packaged builds.*
- Implement `UBenchmarkSubsystem` (and `UProjectCheatManager` console command `Bench.RunAllCameras`) in runtime C++ (`ProjectGame` compiled in `Development` builds, stripped in `Shipping`).
- Invocable via packaged macOS `.app` CLI: `-ExecCmds="Bench.RunAllCameras"`
- Cycles `CAM_Bench_01_ApproachVista` through `CAM_Bench_06_EnemyCloseUp` (with `CAM_Bench_05_WeaponHero` positioning the local Player Pawn in live ADS/Hip + Flashlight + HUD state), runs `CsvProfile Start/Stop`, captures screenshots, and writes a structured summary JSON (`FPS`, `GameThread ms`, `RenderThread ms`, `GPU ms`, `DrawCalls`, `StreamingPool MB`) to `Saved/Benchmarks/`.

### 8.2 Two-Tier Automated Testing Architecture (`run_tests.sh`)
Because headless `-nullrhi` `UnrealEditor-Cmd` cannot reliably run multi-window networked PIE worlds on macOS, automated testing is split into **two explicit tiers**:

1. **Tier 1 — Headless CLI Unit & Simulation Tests (`UnrealEditor-Cmd -nullrhi`):**
   - `Test.GAS.WeaponFireAndReload` (ammo decrement on `AWeaponBase`, reload interrupt, server authority rejection)
   - `Test.Environment.AnomalyFogCycle` (`UAnomalyFogComponent` phase state machine & contamination filter drain/recharge math)
   - `Test.AI.AutoSecDamageZones` (`0.5x` armor, `60` post-mitigation plate break, `2.0x` weakpoint, `40` stagger + `6.0s` immunity cooldown, death transition)
2. **Tier 2 — Networked Multiplayer Replication Tests (Non-`-nullrhi` CQTest / Two-Process `RunUAT` Smoke Runner):**
   - `Test.GAS.ReconPulseSync` (validates `UReconTargetComponent` replication to connected Client on both AI and non-GAS Crate/Terminal actors, plus `State.ReconMarked` +10% weakpoint bonus on Sentinel)
   - `Test.Multiplayer.DBNOAndRevive` (validates 2-player DBNO bleed-out, single-interactor 4s revive lock, `2.2m` cancel buffer, spectate transition, and solo immediate fail)
   - *Phase 0 Gate:* Validate the exact Tier 2 runner (`CQTest` in-process net driver OR 2-process Listen Server + Client `RunUAT` script) on M2 Pro Mac with a dummy replication test before Phase 1 begins.

### 8.3 macOS Build & Compile Discipline
- Development builds on M2 Pro Mac MUST target **`arm64`-only** (disable Universal `x86_64 + arm64` binaries in Mac platform settings during development to halve compile times and binary footprint).
- Clean build gate: zero compiler errors and zero new warnings in `Game/Source/`.
