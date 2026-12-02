# Master Game Design Document & Vertical Slice Specification

- **Document ID:** `GDD-001`
- **Status:** Approved v1.1 (Director Approved: 2026-12-01)
- **Last Updated:** 2026-12-01
- **Working Display Name:** `3D-action` (Official title TBD)
- **Unreal Project / C++ Module:** `Game/ProjectGame.uproject` (`ProjectGame` / `ProjectGameEditor`)
- **Target Engine:** Unreal Engine 5.8.4
- **Target Platforms (Initial Scope):** macOS (Apple Silicon) & Windows PC
- **Target Frame Rate:** **60 FPS mandatory** (16.67 ms frame budget)

---

## 1. Executive Vision & Design Pillars

### 1.1 High-Level Concept
A cinematic, near-photorealistic **1–4 player Co-op PvE tactical FPS** (fully playable solo; architecture preserves future TPS toggle option) set in a **modern-to-near-future quarantined zone reclaimed by nature**. Players infiltrate sealed sectors to uncover the truth behind the quarantine, confronting multiple narratively grounded factions—autonomous legacy defense units, rival armed human factions, and quarantine-linked anomalies/entities—using grounded gunplay, synchronized tactical gadgets, and environmental survival tactics.

### 1.2 Confirmed Decisions vs. Open/Deferred Elements
| Category | Confirmed Baseline | Open / Deferred (Do Not Lock Prematurely) |
| :--- | :--- | :--- |
| **Genre & Mode** | 1–4 player Co-op PvE (solo-playable) | Final public matchmaking UX, long-term progression/meta-economy |
| **Camera** | FPS primary; preserve TPS-compatible mesh/camera separation | Final TPS gameplay balance and shoulder-swap rules |
| **Setting & Tone** | Modern-to-near-future quarantined zone reclaimed by nature; grounded, atmospheric, cinematic | Official title, exact geographic region, full narrative script |
| **World Structure** | World Partition-based open-world capable architecture; build one dense sector first | Final total world size (seamless open world vs. linked large open sectors) |
| **Combat Triad (Full Vision)** | (1) Grounded tactical gunplay + (2) Co-op tactical gadgets + (3) Extreme environmental hazards/anomalies | Full arsenal, gadget tree, anomaly taxonomy |
| **Enemy Ecosystem (Full Vision)** | Narratively motivated multi-faction ecosystem (Autonomous Units, Armed Humans, Anomalous Entities) | Full faction lore, boss encounters |
| **Vertical Slice Scope** | Sector 01 (250m × 250m) + 1 Rifle + Tactical Recon Pulse + Anomaly Fog Surge + Autonomous Security Unit | All additional sectors, weapons, gadgets, and enemy classes |
| **Platforms & Performance** | macOS & Windows PC; **60 FPS mandatory** | Console porting (PS5/Xbox) deferred until post-PC validation and Windows build infrastructure |

### 1.3 Core Design Pillars
1. **Grounded, Lethal Tactical Gunplay:** Every shot, reload, lean, and sightline matters. Recoil, muzzle flash, lighting discipline, and audio cues carry realistic weight.
2. **Synchronized Co-op Advantage:** Gadgets and tactical callouts create tangible squad synergy (e.g., one player scans through dense fog so teammates can flank and target exposed weakpoints), while solo play remains fair and tense.
3. **Hostile, Living Environment:** Weather, rain, volumetric fog, and quarantine anomalies are not decorative backdrops—they dynamically alter visibility, acoustics, and combat decisions.
4. **Environmental & Systemic Storytelling:** Even in the Vertical Slice, architecture, neglected checkpoints, malfunctioning security units, and environmental cues imply *why* the zone was sealed and *what* the defenses are still protecting.

---

## 2. Long-Term Vision & Narrative Hooks (Design Intent Only)

*Note: Per Director guidance, full narrative authoring is deferred. The architecture preserves clean extension points for these elements.*

- **Narrative Premise Hook:** A high-security research and transit perimeter was abruptly evacuated and sealed. Years of rain and vegetation have overtaken the concrete infrastructure, yet legacy automated security grids remain active—enforcing lethal containment protocols around a restricted facility whose internal hazard (manifesting externally as periodic Anomaly Fog Surges) has never been resolved.
- **Faction Taxonomy (Extensible via Gameplay Tags):**
  - `Faction.Player` — Infiltration / Recon Squad (1–4 players).
  - `Faction.AutonomousDefense` — Legacy perimeter security units (active in Vertical Slice).
  - `Faction.HostileHuman` — Rival armed scavengers / PMC operators seeking assets inside the zone (Phase 2+).
  - `Faction.AnomalyEntity` — Quarantine-origin biological or anomalous threats (Phase 3+).
- **Storytelling Extension Points (Zero Blocking Scope in VS):**
  - Interactable environmental logs (audio/text terminal stubs) via `IInteractableInterface`.
  - Objective/event trigger volumes supporting future Sequencer cutscenes and squad radio dialogue.

---

## 3. Vertical Slice Specification — Sector 01

The Vertical Slice must prove visual quality, 60 FPS performance on M2 Pro Mac, Co-op networking reliability, AI readability, and the asset/automation pipeline within **one tightly crafted, replayable combat encounter**.

### 3.1 Level Design: Sector 01 — Overgrown Quarantine Checkpoint & Research Gate
- **Dimensions:** ~250m × 250m playable footprint inside a World Partition map (`L_Sector01_QuarantineCheckpoint`), surrounded by lightweight distant horizon vista dressing.
- **Atmosphere & Time of Day:** Overcast dusk / late afternoon with light rain, wet asphalt specular reflections, drifting low-lying ground mist, and stark artificial light pools (flickering checkpoint floodlights, red security strobes, interior emergency lamps).
- **Spatial Flow (3 Interconnected Zones):**
  1. **Zone A — Approach & Overgrown Highway (Insertion):** Cracked wet road, abandoned military/civilian vehicles, moss-covered Jersey barriers, dense foliage edge. Provides elevated overlook for reconnaissance and at least **two distinct infiltration routes** (flank left through drainage culvert/foliage, or push right through derelict toll booths).
  2. **Zone B — Quarantine Checkpoint Courtyard (Mid-Range Engagement):** Open kill-zone broken up by shipping containers, sandbag emplacements, concrete guard towers, and rain puddles. Patrolled by Autonomous Security Units. Designed for squad crossfire, cover-to-cover movement, and tactical pulse scanning during fog surges.
  3. **Zone C — Research Gate Administration Building (CQB & Objective):** Two-story weathered concrete building with accessible interior rooms, broken glass skylights, exterior stairwell, and rooftop vantage. Houses the **Sector Gate Override Terminal** (Vertical Slice objective).
- **Encounter Loop (5–10 Minute Complete Loop):**
  1. Squad (1–4 players) spawns at Insertion Point (Zone A).
  2. Squad scouts the Checkpoint (Zone B) and engages or bypasses **3 patrolling Autonomous Security Units** (2 Courtyard Patrol, 1 Gate Overwatch).
  3. An **Anomaly Fog Surge (`ENV_AnomalyFogSurge`)** triggers deterministically upon crossing the Zone A/B threshold (and cycles periodically thereafter), sharply dropping visibility and elevating the value of Tactical Recon Pulse and weapon flashlights.
  4. Squad breaches Zone C, neutralizes remaining security, and activates the **Sector Gate Override Terminal** (single-interactor 5.0-second hold channel while teammates cover).
  5. Objective completion displays mission summary & performance telemetry overlay, with a one-button replay/reset for QA loops.

---

## 4. Vertical Slice Combat & Gameplay Tuning Baseline

All baseline numeric constants below serve as the initial deterministic contract for C++ implementation and automated tests (stored in DataAssets for rapid post-Phase-2 playtest tuning):

| Parameter | Baseline Value | Notes |
| :--- | :--- | :--- |
| **Player `MaxHealth`** | `100` | Downed (DBNO) at `0` in Co-op; instant fail in Solo |
| **Player `MaxRespiratorFilter`** | `100` | Drains `10 / sec` in Contamination Pockets during Active Surge; recharges `15 / sec` in clear air |
| **Contamination Suffocation Damage** | `5 HP / sec` | Applies only when `RespiratorFilter == 0` inside active Contamination Pocket |
| **Rifle (`WPN_AR_Carbine`) Base Damage** | `20` per round | `650 RPM` (~0.092s refire), Mag `30`, Reserve `180` |
| **Rifle Reload Durations** | Tactical `2.1s` / Empty `2.6s` | Cancelled if sprinting or activating Recon Pulse before completion |
| **Sentinel (`AI_AutoSec_Sentinel`) Base HP** | `300` (Solo) | Spawn-time Co-op scaling: `1.0x` (1P), `1.25x` (2P), `1.5x` (3P), `1.75x` (4P) |
| **Damage Zone Multipliers** | Armor `0.5x`, Body `1.0x`, Weakpoint `2.0x` | Solo TTK: 15 body hits or 8 weakpoint hits (or 6–7 with Recon mark bonus) |
| **Armor Plate Break Threshold** | `60` post-mitigation (`120` raw) per plate | Independent HP per chest/shoulder plate; exposes weakpoint/body on break |
| **Weakpoint Stagger Threshold & Immunity** | `40` cumulative weakpoint damage -> `1.2s` stagger | **`6.0s` stagger immunity cooldown** after recovery (prevents 4P full-auto stunlock) |
| **Sentinel Attack (Telegraphed Burst)** | `0.45s` telegraph -> 4-round fast tracer projectile (`12` dmg/round) | `1.6s` inter-burst cooldown; readable visual tracer & spread |
| **Recon Pulse (`GAD_ReconPulse`)** | Radius `45m`, Wave `1.5s`, Mark `6.0s`, Cooldown `25.0s` | `+10%` weakpoint damage bonus while marked; tune cooldown/immunity in Phase 2 for 4P balance |
| **Ammo Resupply Crate** | Full reserve refill (`180`) | Infinite uses with `15.0s` per-player cooldown |

---

## 5. Player Character, Movement & Co-op Rules

### 5.1 Camera & Perspective Architecture
- **Primary Mode:** Dual-mesh FPS setup:
  - Locally controlled player sees high-detail **First-Person Arms + Weapon Mesh** (`OnlyOwnerSee`) aligned to camera, while full-body mesh casts grounded shadows.
  - Remote Co-op teammates (and future TPS camera) see full-body **Third-Person Character Mesh** (`OwnerNoSee` in FPS mode) driven by replicated movement, aim pitch/yaw, crouch, lean, and weapon state.
- **TPS Future-Proofing Constraint:** All camera attachment logic routes through `UCameraRigComponent`. Authoritative aim/fire traces resolve from eye viewpoint / muzzle convergence cleanly in both FPS and future TPS modes.

### 5.2 Core Movement & Tactical Actions
| Action | Expected Behavior | Constraints / Edge Cases |
| :--- | :--- | :--- |
| **Walk / Tactical Jog** | Smooth acceleration/deceleration; surface-specific footsteps (wet asphalt, concrete, mud, metal). | Replicated via `UCharacterMovementComponent`. |
| **Sprint** | ~1.6x walk speed; lowers weapon to tactical low-ready; `0.18s` sprint-to-fire recovery. | Blocked while ADS, leaning, or Downed. |
| **Crouch / Stand** | Smooth capsule & eye-height transition; reduces footstep hearing radius and weapon spread. | Overhead clearance check prevents clipping. |
| **Tactical Lean (Left / Right)** | Camera roll/offset + upper-body procedural lean (~25–35 cm eye shift). | Single authority in `UCharacterMovementComponent`; cancels on sprint; replicated smoothly to teammates. |
| **Jump / Low Clearance** | Clean jump clearance over standard waist-high obstacles without snagging (contextual vault optional if animation quality permits). | Must never trap players in container/barrier collision. |

### 5.3 Co-op Interaction, Downed (DBNO) & Session Rules
- **Friendly Fire:** **OFF** in Vertical Slice (bullets pass through/ignore friendly players; prevents accidental griefing during tight CQB).
- **Downed (DBNO) & Revive:**
  - When Health reaches `0` with >= 1 other alive teammate, player enters **Downed** (`30.0s` bleed-out timer, slow crawl, cannot shoot/use gadgets).
  - Single alive teammate may hold Interact (`[E]`) within **`2.0m` client start radius** (**`2.2m` server cancel buffer**) for **`4.0s`** to revive to `40%` HP (`40 HP`).
  - **Single-Interactor Lock:** Only one teammate may revive a downed player or channel the Gate Override Terminal at a time; concurrent attempts show `"In Progress"`.
  - **Interruption:** Cancelled if reviver releases Interact, exceeds `2.2m`, loses basic unobstructed reach, or enters Downed/Dead state.
- **Bleed-Out / Spectate & Squad Wipe:**
  - If a Downed player's bleed-out timer hits `0` while teammates are still alive, they enter **Spectator Mode** (orbit/follow camera on alive teammates, retaining HUD & Recon Pulse visibility) until mission clear or squad wipe.
  - In **Solo** (or when all squad members are Downed/Dead), Mission Failed screen triggers with instant restart.
- **Join-in-Progress (JIP):** Late-joining players spawn at Zone A Insertion Point with full loadout. Already-spawned Sentinels retain their spawn-time HP (no jarring mid-fight HP rescale).
- **Host Disconnect (Listen Server):** Clients detect session termination cleanly and return to the main menu with a clear `"Host Disconnected"` notice (no crash or hang).

---

## 6. Weapon Specification (`WPN_AR_Carbine`)

- **Role:** Modern 5.56mm-class tactical carbine suited for mid-range courtyard engagements and interior CQB.
- **Fire Modes:** Full-Auto and Semi-Auto toggle.
- **ADS:** Smooth FOV narrow + red-dot / holographic optic alignment readable in rain and fog.
- **Ballistics & Hit Confirmation:** Instant hitscan with visible Niagara tracer beam for crisp 60 FPS responsiveness; client reports hit via GAS `TargetData` and Server validates fire rate, ammo, unobstructed sightline, and target bounds proximity (`<= 150 cm` latency tolerance) before applying `GameplayEffect` damage.
- **Recoil & Spread:** Deterministic vertical climb + bounded horizontal sway + camera kick; reduced while ADS or crouched.
- **Tactical Flashlight (`F`):** Real-time spotlight synced to teammates. Only the owning player's flashlight casts dynamic shadows (per `RND-001` 60 FPS light policy); teammates see a non-shadow-casting beam + visible lens flare.
- **Feedback:** Muzzle flash (non-shadow dynamic pulse) + Niagara smoke/sparks, shell ejection, surface-specific impact VFX/decals/SFX, distinct hit-marker feedback (white = armor, gray = body, amber/red = weakpoint).

---

## 7. Tactical Gadget Specification (`GAD_ReconPulse`)

- **Activation & Behavior:**
  1. Player activates `GAD_ReconPulse` (`Q` / Bumper). Server validates `25.0s` cooldown via GAS (`GA_ReconPulse`).
  2. An expanding spherical electromagnetic wave propagates up to **`45m` over `1.5s`** (volumetric ring VFX + directional sonar SFX).
  3. All valid actors carrying `UReconTargetComponent` within `45m`—`AI_AutoSec_Sentinel` (and its exposed Weakpoint Core), `Ammo Resupply Crates`, `Gate Override Terminal`, and active `Contamination Pocket` emitters—receive replicated mark state for **`6.0s`**.
  4. **Squad Synchronization:** All 1–4 players (including spectators) see marked targets through fog and walls via crisp diegetic visor diamond markers (color-coded: Red = Hostile Unit, Amber = Weakpoint Core, Cyan = Objective/Resupply, Violet = Contamination Zone) plus lightweight overlay highlight on marked enemies/weakpoints.
  5. **Tactical Bonus:** Marked Autonomous Units take `+10%` weakpoint damage via mirrored GAS tag `State.ReconMarked` (`GE_ReconMarked`).
- **Edge Cases & 4P Balance:**
  - Simultaneous pulses refresh the `6.0s` timer cleanly without duplicating VFX/audio.
  - Baseline `6.0s` mark / `25.0s` cooldown limits 4-player continuous uptime; if Phase 2 playtests still allow trivializing the fog surge, add a `4.0s` per-target re-mark immunity cooldown via DataAsset.

---

## 8. Environmental Hazard Specification (`ENV_AnomalyFogSurge`)

- **State Machine (Server-Authoritative via `UAnomalyFogComponent` on `AProjectGameState`):**
  1. **Ambient Mist (Baseline):** Light rain, clear mid-range sightlines (~120m), cinematic ground mist.
  2. **Surge Warning (`10.0s`):** Barometric wind shift, distant low-frequency rumble, intensifying airborne particles, visor HUD banner `ANOMALY SURGE INCOMING`.
  3. **Active Surge (`35.0s`):**
     - Volumetric/Exponential Fog ramps smoothly; effective visual clarity drops to **18–25m**.
     - Bounded Niagara GPU airborne particulates drift across Sector 01.
     - **Gameplay Effects:**
       - Sentinel visual perception range shrinks (`40m -> 22m`), creating flanking windows, while Sentinels engage high-contrast red volumetric searchlight cones.
       - Players standing inside designated **Contamination Pockets** (`AContaminationVolume`, e.g., Zone B drainage trench & Zone C breach zone) during Active Surge deplete `RespiratorFilter` at `10 / sec` (with audible respirator breathing). At `0`, players take `5 HP / sec` until leaving the pocket or surge end. Filter recharges at `15 / sec` in clear air.
  4. **Dissipation (`15.0s`):** Fog clears smoothly back to Ambient Mist; `60–90s` interval before next surge (first surge triggers deterministically on Zone A -> B entry).
- **Sync:** Clients smoothly interpolate fog visuals locally from replicated `FAnomalyFogState` using `GetServerWorldTimeSeconds()`.

---

## 9. Enemy Specification (`AI_AutoSec_Sentinel`)

- **Visual Concept:** Weathered industrial-military bipedal security automaton coated in chipped olive/gunmetal armor plating, leaking hydraulic mist/sparks, carrying an integrated burst weapon and sweeping red optical searchlight.
- **Modular Anatomy (Socket-Attached Mesh Components):**
  - **Outer Armor Plates (Chest & Shoulders):** Separate socket-attached Static Mesh components. Take `0.5x` damage; spark on hit. Taking `60` post-mitigation (`120` raw) damage detaches/shatters that plate permanently (sparks + physics debris), exposing the core underneath.
  - **Optical Sensor / Power Core (Weakpoint):** Separate socket-attached emissive mesh component (allows independent weakpoint highlight & color coding). Takes `2.0x` damage; accumulating `40` weakpoint damage triggers a **`1.2s` Stagger** (followed by **`6.0s` stagger immunity**).
- **4-State Server-Authoritative AI (`ST_AutoSec_Sentinel`):**
  1. **`Patrol`:** Walks checkpoint splines; sweeps red searchlight cone; audible mechanical servo hum.
  2. **`Suspicious`:** Triggered by partial sight, sprinting footsteps (`9m`), gunfire (`45m`), or nearby bullet impacts (`12m`). Searchlight turns **Amber**; unit pauses, chirps, and investigates last stimulus position.
  3. **`Combat`:** Triggered by confirmed LOS or direct damage. Searchlight turns **Bright Red** and alerts units within `20m`.
     - **Telegraphed Burst Fire:** Emits a **`0.45s` audio charge-up + optic laser telegraph**, then fires a 4-round fast visible tracer burst (`12` damage/round) with readable spread.
     - **Positioning:** Maintains `15–30m` optimal range via EQS, adjusts around cover, targets nearest exposed threat or active shooter.
  4. **`Disrupted / Destroyed`:**
     - Stagger (`1.2s`): Spark burst + slumped posture, interrupts active telegraph/burst.
     - Destroyed (`0 HP`): `0.6s` overload fizzle -> localized electrical detonation VFX + smoke column + physics collapse (non-blocking collision after settle).

---

## 10. UI, HUD & Player Feedback (Vertical Slice)

Minimalist, diegetic tactical helmet-visor HUD implemented with lightweight C++ `UUserWidget` (supports keyboard/mouse and gamepad):
- **Dynamic Crosshair:** Subtle expanding center reticle; hides in ADS; color-coded hit-marker (White = Armor, Gray = Body, Amber/Red = Weakpoint).
- **Bottom-Right Tactical Readout:** Ammo (`30 / 180`), fire mode (`AUTO / SEMI`), flashlight status, Recon Pulse cooldown arc.
- **Bottom-Left Squad Status:** Player HP bar, contextual Respirator Filter bar (shown when `< 100%`), compact Co-op teammate bars (HP / Downed / Spectating / Distance).
- **Top-Center Compass & Objective:** Minimal heading tape with Recon-marked diamonds, teammate directions, and Sector Gate Override waypoint.
- **Contextual Prompts:** Single clean interaction prompt (`[E] Override Gate`, `[E] Revive Teammate`, `[E] Resupply Ammo`) and Anomaly Surge warning banner.

---

## 11. Acceptance Criteria (Vertical Slice Definition of Done)

The Vertical Slice is complete **only** when all criteria pass with recorded evidence:

1. **Core Loop Completeness:** Both Solo and 2-player Co-op (Listen Server + Client on M2 Pro Mac) complete Zone A insertion -> Zone B 3-Sentinel engagement + Anomaly Fog Surge + synchronized Recon Pulse -> DBNO/Revive verification -> Zone C 5s Gate Override without crashes, soft-locks, or replication errors.
2. **Gunplay & Combat Tuning:** All baseline values in §4 match automated test assertions; ADS, lean, crouch, sprint-to-fire, reload, flashlight, armor shatter, weakpoint stagger (with 6s immunity), and impact VFX/SFX replicate cleanly.
3. **AI Readability:** All 4 StateTree states transition deterministically, adapt to Anomaly Fog sight reduction, telegraph burst attacks clearly, and navigate Sector 01 without navmesh stalls.
4. **60 FPS Performance Gate:** Packaged macOS `Development` build sustains **>= 60 FPS (<= 16.67 ms)** on Apple M2 Pro Mac across all 6 runtime benchmark presets (including active Anomaly Fog Surge + combat + 4P light load).
5. **Visual Quality Gate:** Director approves fixed-camera captures confirming cohesive, grounded, near-photorealistic visuals built with curated free assets and unified Master Materials.
