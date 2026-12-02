# Rendering, Performance & Free Asset Pipeline Specification

- **Document ID:** `RND-001`
- **Status:** Approved v1.1 (Director Approved: 2026-12-01)
- **Last Updated:** 2026-12-01
- **Reference Development Hardware:** Apple M2 Pro Mac (`arm64`), 32 GB Unified Memory, ~200 GB available storage, Dell 27-inch 60 Hz display
- **Target Platforms:** macOS (Metal 3) & Windows PC (DirectX 12)
- **Hard Performance Mandate:** **>= 60 FPS (<= 16.67 ms total frame time)** in packaged macOS `Development` builds at `High` (Reference) preset

---

## 1. Visual Quality vs. 60 FPS Strategy

Achieving **near-photorealistic, film-quality visuals at a locked 60 FPS on Apple M2 Pro (macOS / Metal 3)** requires disciplined lighting, material, and shadow engineering—never blindly enabling every expensive UE5 feature.

### 1.1 Verified UE 5.8.4 Feature Status on Apple Silicon (M2 Pro)
| UE5 Rendering Feature | macOS (M2 Pro) Support Status | Vertical Slice Policy |
| :--- | :--- | :--- |
| **Metal 3 RHI** | Supported (Default) | **Enabled** (Mandatory target for macOS) |
| **Temporal Super Resolution (TSR)** | Supported | **Enabled** (Primary upscaling & anti-aliasing) |
| **Lumen (Software Ray Tracing)** | Supported | **Phase 0 Benchmark Gate** (Test tuned Low/Medium Lumen GI & Reflections vs. SSR + Reflection Captures + SSGI/DFAO hybrid) |
| **Nanite & Virtual Shadow Maps (VSM)** | **Beta** (M2+ only) | **Phase 0 Benchmark Gate** (Hero architecture only vs. traditional LOD + CSM/Distance Field Shadows; must pass 60 FPS under moving lights) |
| **Hardware Ray Tracing & MegaLights** | **Experimental** (M2+) | **Disabled by Default** on macOS / baseline PC; exposed only as optional Windows `Epic` scalability tier |

### 1.2 Cinematic Look Without Wasting Frame Budget
1. **Material Roughness & Wetness Contrast:** Wet asphalt puddles, damp concrete, oxidized metal, and rain-slicked foliage create immediate photorealistic specular highlights under low-cost directional/local lights.
2. **Controlled Atmospheric Depth:** Exponential Height Fog + bounded Volumetric Fog + subtle ACES Filmic color grading, restrained bloom, and lightweight visor raindrop/dirt overlay.
3. **Disable Motion Blur:** Set `r.MotionBlurQuality 0` for crisp tactical FPS readability and zero wasted post-process cycles alongside TSR.

### 1.3 Strict 4-Player Co-op Dynamic Light & Shadow Policy
*Critical M2 Pro Guardrail:* In 4-player Co-op inside Zone B, unbudgeted flashlights + Sentinel searchlights + floodlights + muzzle flashes would spawn 10+ dynamic shadow casters and destroy 60 FPS (especially causing per-frame VSM page invalidation). Enforce these hard limits in code and Blueprints:

| Light Source | Shadow Casting (`CastShadows`) | Volumetric Scattering | Notes |
| :--- | :--- | :--- | :--- |
| **Overcast Dusk Key / Directional Light** | `true` (CSM / VSM) | Enabled (bounded) | Single primary outdoor shadow caster |
| **Local Player Flashlight (1)** | `true` (1 light max) | Low-Medium | Owning client only (`OnlyOwnerSee` shadow light) |
| **Remote Teammates' Flashlights (up to 3)** | **`false`** | Minimal (`<= 0.25`) | Visible beam cone mesh + non-shadow spotlight |
| **Sentinel Searchlights (up to 3)** | **`false`** (or max 1 nearest via distance priority) | **Fake Fresnel Volumetric Cone Mesh** | High visual drama in fog at near-zero shadow cost |
| **Static Checkpoint Floodlights** | Max **2** visible shadow casters simultaneously | Low | Strict attenuation radius + cull distance |
| **Weapon Muzzle Flashes / Sparks** | **`false`** | **`0.0`** | Short-lived point light (`0.06s`), zero shadow cost |

### 1.4 Recon Pulse Visor Highlight Budget (Metal 3 Safe)
- **Default Implementation:** Projected 2D visor HUD diamond markers through walls/fog (near-zero GPU cost) + lightweight **`SetOverlayMaterial`** on marked Sentinel body/weakpoint mesh components when visible.
- **Optional Outline Post-Process (Only If Within Budget):** If a full-screen CustomDepth outline shader is tested, its Post-Process Blend Weight MUST dynamically drop to **`0.0`** whenever zero targets are marked, and its active cost MUST stay **`<= 0.6 ms`** on M2 Pro.

---

## 2. Strict Frame Time, Memory & Storage Budgets (M2 Pro Reference)

### 2.1 Complete 60 FPS Frame Budget (`<= 16.67 ms` Packaged Standalone)
Target a **nominal ceiling of `<= 14.5 ms` GPU** during normal patrol and **`<= 16.67 ms` (99th percentile)** during worst-case 4P combat + Active Anomaly Fog Surge:

| Pass / Subsystem | Target Budget (ms) | Optimization Levers |
| :--- | :--- | :--- |
| **Game Thread (CPU)** | `<= 6.0 ms` | Server-only StateTree, event-driven GAS (no heavy Tick loops), HISM foliage |
| **Render Thread (CPU)** | `<= 6.5 ms` | Strict draw-call cap (`<= 1,500–2,000`), HLODs, ISM/HISM batching |
| **GPU Total (Metal 3)** | **`<= 14.5 ms`** (hard cap `16.6 ms`) | Sum of all passes below |
| ├─ PrePass / Depth & CustomDepth | `<= 1.2 ms` | Early-Z discipline, avoid unnecessary masked materials in PrePass |
| ├─ Base Pass & Geometry | `<= 3.8 ms` | Authored LOD0–LOD3, low-instruction Master Materials, HISM foliage |
| ├─ Lighting & Shadows (Key + Local + GI) | `<= 4.2 ms` | Enforced §1.3 light/shadow cap, tuned GI |
| ├─ Reflections (Wet Asphalt / Puddles) | `<= 1.2 ms` | Phase 0 benchmark: SSR + Box/Sphere Reflection Captures vs. Lumen Reflections |
| ├─ Volumetric Fog, Rain, Translucency & Niagara | `<= 1.9 ms` | Bounded GPU particle counts, zero stacked translucent smoke sheets |
| └─ TSR, Post-Process, Recon Overlay & UI | `<= 2.2 ms` | `r.TSR.History.UpdateQuality=1`, `r.MotionBlurQuality 0`, lightweight `UUserWidget` |

### 2.2 Resolution & TSR Configuration (Dell 27" / 60 Hz)
- **Disable Native Retina / 4K Rendering:** Rely on TSR upscaling to preserve fillrate on M2 Pro:
  - **1080p Output Target:** TSR screen percentage **67%–77%** (default `70%`).
  - **1440p Output Target:** TSR screen percentage **58%–67%** (default `60%`).
- **Scalability Tiers (`Scalability.ini`):**
  - `Medium (Dev / 2-Player PIE)`: Used during local multi-client PIE testing on M2 Pro Mac.
  - `High (Reference 60 FPS Target)`: Primary M2 Pro Mac Standalone & mid-range Windows PC target (**60 FPS locked**).
  - `Epic (High-End Windows PC)`: Unlocks higher Lumen quality, denser volumetric fog, and optional Hardware RT / MegaLights on RTX 4070+ class hardware.

### 2.3 Unified Memory & Storage Budgets (32 GB RAM / ~200 GB Free Disk)
- **Unified Memory Budget (32 GB Mac):**
  - Packaged Standalone Game Target: **`<= 8.0 GB`** total process footprint (also safe for 16 GB Windows PCs).
  - **PIE Memory Hygiene:** Run 2-player PIE under **Single Process** (`Run Under One Process = true`), `Medium` scalability, and `r.Streaming.PoolSize = 4096` to stay comfortably within 32 GB alongside macOS, Xcode, and Claude Code.
  - Standalone `High` preset: `r.Streaming.PoolSize = 6144` (verify zero texture thrashing via `stat Streaming`).
- **Disk Storage Budget (~200 GB Free Constraint):**
  - **Target `arm64`-only** for Mac Development builds (disables Universal `x86_64 + arm64`, halving binary size and compile time).
  - **Hard Combined Cap (`<= 65 GB` total UE footprint):**
    - Project Working Folder (`Game/Content` + `Intermediate` + `Binaries` + `Saved`): **`<= 45 GB`**
    - Global / Local UE DerivedDataCache (`~/Library/Application Support/Epic/UnrealEngine/Common/DerivedDataCache` or project-local DDC): **`<= 20 GB`**
    - *Packaging Headroom:* Keep **`>= 60 GB` free disk** before running Mac packaging (`Saved/Cooked` + `Saved/StagedBuilds` + `.app` briefly peaks up to 3× cooked size; purge `Saved/StagedBuilds` after testing).
  - **Raw DCC / Source Downloads:** Keep outside the cooked project (`<= 15 GB`); delete raw 8K archives immediately after importing curated 2K/4K textures.

---

## 3. Phase 0 Rendering Benchmark Gate (Mandatory Before Art Production)

Execute a controlled **Phase 0 Rendering Benchmark Gate** in a compact stress map simulating **realistic 4-player Co-op worst-case load**: wet concrete structures + asphalt puddles + dense HISM foliage + rain particles + volumetric fog + **4 player flashlights (1 shadow + 3 non-shadow) + 3 Sentinel fresnel cones + 2 checkpoint floodlights**.

Compare three candidate configurations in a **packaged macOS `Development` (`arm64`) build**:
1. **Config A (Modern UE5):** Selective Nanite (hero architecture only) + VSM + Lumen Software RT (Low) + SSR/Lumen Reflections test + TSR 70%.
2. **Config B (Hybrid Recommended Baseline):** Traditional LOD meshes + HISM foliage + Lumen Software RT (Low) + CSM/Distance Field Shadows + SSR + Reflection Captures + TSR 70%.
3. **Config C (Max Headroom Fallback):** Traditional LOD meshes + HISM foliage + SSGI / DFAO + Stationary Skylight + CSM + SSR + Reflection Captures + TSR 75%.

**Decision Rule:** Profile all three using `UBenchmarkSubsystem` (`CsvProfile`), `stat GPU`, `stat SceneRendering`, **Unreal Insights**, and **Xcode Metal System Trace**. Lock the highest-visual-fidelity configuration that sustains **`<= 14.5 ms` GPU time** with margin for combat VFX. Commit winning CVars to `Game/Config/DefaultEngine.ini` before Phase 1 begins.

---

## 4. Free Asset & Tooling Pipeline

### 4.1 Approved Free Toolset
| Role | Primary Free Tool | Usage Rules |
| :--- | :--- | :--- |
| **3D Modeling, Retopo, UV, LOD, Rigging** | **Blender** (latest LTS) | Custom adjustments, modular Sentinel armor/weakpoint parts, collision meshes, Python batch export (FBX / glTF) |
| **Photoscanned Environments & Materials** | **Fab (Free Quixel Megascans & Free Packs)** | Concrete, asphalt, foliage, rocks, debris, weathered urban/checkpoint props |
| **Procedural Dressing** | **UE5 PCG Framework** | Scatter debris, grass, moss, rubble, puddles inside Sector 01 |
| **Material Variation & Unity** | **UE5 Master Materials + Material Instances** (Vertex Paint, World-Aligned Wetness, Dirt Masks) | Replaces paid Substance 3D Painter for VS; guarantees visual cohesion across mixed free packs |
| **FPS & Character Animation Baseline** | **Epic Free Lyra Starter Game + UE5 Game Animation Sample + Vetted Free Fab FPS Weapon Anim Pack + Control Rig** | **Do NOT rely on Mixamo for FPS weapon/reload animations** (Mixamo lacks FPS weapon/reload sets). Use Control Rig procedural layering for exact ADS sight alignment and lean. |
| **Audio (SFX / Ambience)** | **Free CC0 / Royalty-Free Libraries (Freesound CC0, Sonniss GDC Free Bundles, UE MetaSounds)** | Every external asset MUST be logged in `Documentation/Pipeline/Asset_License_Ledger.md` |

### 4.2 Visual Cohesion Rule (Preventing the "Asset Flip" Look)
Every imported environment asset MUST be reparented to one of **4 Project Master Materials**:
1. `M_Master_OpaqueSurface` (world-space rain wetness, puddle mask, moss/dirt vertex blend, calibrated albedo/roughness)
2. `M_Master_Foliage` (two-sided foliage subsurface, wind sway, wetness specular, masked LOD cutoff)
3. `M_Master_GlassAndTranslucent` (low-instruction count, raindrop streaks)
4. `M_Master_WeaponAndHardSurface` (metallic/roughness wear, emissive sensor mask for Sentinel & weapon optics)

- **PBR Albedo Calibration:** Enforce physically plausible linear albedo (`0.03` to `0.85`) so lighting and fog scatter naturally.

---

## 5. Asset Standards & Automated Validation Rules

Every asset imported into `Game/Content/` must pass `AI_Workflow/Automation/ue_scripts/validate_assets.py` (Editor-only Python validator) prior to milestone integration:

### 5.1 Naming Conventions
- Static Mesh: `SM_<Category>_<Name>` | Skeletal Mesh: `SK_<Category>_<Name>`
- Material / Instance: `M_<Name>` / `MI_<Category>_<Name>`
- Texture: `T_<Category>_<Name>_<Suffix>` (`_BC` BaseColor, `_N` Normal, `_ORM` Occlusion/Roughness/Metallic packed)
- Blueprint: `BP_<Category>_<Name>` | Niagara: `NS_<Category>_<Name>` | Audio: `SFX_<Name>` / `MS_<Name>`

### 5.2 Technical Limits
- **Texture Packing:** Mandatory ORM channel packing (R = AO, G = Roughness, B = Metallic).
- **Texture Resolution Caps:**
  - Hero FPS Weapon & Arms: **Max 4096×4096** (1–2 sets max)
  - Autonomous Security Unit: **Max 2048×2048** (or 1× 4096 trim sheet)
  - Environment Architecture & Large Props: **Max 2048×2048** (pair with tiling detail normals)
  - Foliage & Small Props: **Max 1024×1024**
  - **Forbidden:** Importing raw 8K textures into `Game/Content/`.
- **Geometry & Collision:**
  - Metric scale (`1 UU = 1 cm`), logical base pivot, +X forward.
  - Non-Nanite Static Meshes `> 2,000` tris MUST have `LOD0–LOD3`.
  - Dense foliage MUST use HISM/PCG Instancing (zero individual grass/shrub Static Mesh Actors).
  - Walkable/cover meshes MUST have simplified convex/box collision (never per-poly complex collision).
  - License provenance MUST be logged in `Documentation/Pipeline/Asset_License_Ledger.md`.

---

## 6. Fixed-Camera Visual Regression & Runtime Profiling Protocol

Sector 01 MUST contain **6 locked benchmark points** inside `DL_Sector01_LightingAndAtmosphere`, executed inside packaged macOS `Development` builds via C++ **`UBenchmarkSubsystem`** (`-ExecCmds="Bench.RunAllCameras"`). Every camera actor attaches a `UWorldPartitionStreamingSourceComponent`:

1. **`CAM_Bench_01_ApproachVista`** (`ACineCameraActor`): Zone A highway overlook looking across rain-soaked road toward Checkpoint Gate (tests draw distance, foliage, sky/fog depth).
2. **`CAM_Bench_02_CourtyardCombat`** (`ACineCameraActor`): Zone B mid-range combat angle with puddles, containers, floodlights, and Sentinel patrol path (tests wet reflections, lighting contrast, shadows).
3. **`CAM_Bench_03_SurgeWorstCase`** (`ACineCameraActor`): Zone B during **Active Anomaly Fog Surge** with 4P light rig + Sentinel cones + Recon Pulse wave + combat sparks (worst-case GPU stress test).
4. **`CAM_Bench_04_InteriorCQB`** (`ACineCameraActor`): Zone C research building interior looking toward broken skylight and exterior courtyard (tests indoor/outdoor GI exposure transition).
5. **`CAM_Bench_05_WeaponHero`** (**Scripted Player Pawn Benchmark Marker** — NOT passive `ACineCameraActor`): Teleports and possesses the local Player Pawn in fixed Hip-fire & ADS poses with `WPN_AR_Carbine` flashlight ON in low light so `OnlyOwnerSee` FP arms/weapon, real flashlight shadows, and live visor HUD render authentically.
6. **`CAM_Bench_06_EnemyCloseUp`** (`ACineCameraActor`): Medium close-up of `AI_AutoSec_Sentinel` displaying armor plating, detached plate state, glowing weakpoint core, and spark VFX.

**Capture Requirement:** At Phase 0 and Phase 3 gates, execute `Bench.RunAllCameras` in the packaged macOS `Development` build (with Director screenshot inspection), archiving both images and CSV telemetry (`FPS`, `GameThread ms`, `RenderThread ms`, `GPU ms`, `DrawCalls`, `StreamingPool MB`) in `AI_Workflow/Agent_Reports/`.
