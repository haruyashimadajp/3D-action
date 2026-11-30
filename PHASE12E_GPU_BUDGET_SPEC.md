# PHASE 12E — GPU Budget (pre-Phase 14)

Runs after 12D-2 and addresses CLAUDE.md priority 2 (60 fps).

Adversarial review is done: a research subagent returned 9 MUST and 16 SHOULD/NIT findings, all folded in. Its key correction concerns how to read the data (see Evidence).

**Batch rule ("golden ratio").** One theme, 3–5 items, ≤ ~8 files, ≤ ~1,500 changed lines, at most one risky render-path change.

12E therefore has three prompts:

| Prompt | Content | Status |
|---|---|---|
| **12E-1a** | Profiling tooling + bench refinements (tooling only) | **Specified here; implement now** |
| **12E-1b** | Render scale + AUTO | Outline here; finalised after the 12E-1a data |
| **12E-2** | Targeted cuts ranked by measured savings | Specced from the 12E-1a data |

## Evidence and how to read it

User's machine: Apple M2 Pro, Chrome 157 (ANGLE Metal), 60 Hz display, `b25085e`.

**HIGH** (2133×1031, DPR 1.11, MSAA 2):

| Sector | Frame p99 | Frame max | low1Fps | Hitches | GPU p50 | GPU p95 |
|---|---|---|---|---|---|---|
| S1 | 17.7 | 34.5 | 49 | 1 | 16.7 | 21.2 |
| S3 | 17.7 | 17.8 | 56 | 0 | 16.3 | 21.9 |
| S4 | 17.8 | 17.8 | 56 | 0 | 14.6 | 21.9 |
| **S5** | **33.4** | **50.4** | **26.5** | **13** | 17.3 | **36.6** |

**MEDIUM** (1920×928, DPR 1, MSAA 0):
- S3–S5 clean.
- S1: frame p99 27.9 / max 54.6.
- GPU p95: 19–20.6.

**Interpretation (corrected after review).**

- **GPU ms under vsync is not headroom.** S3 and S4 report a GPU p95 of about 22 ms while frame p99 is 17.7 ms with 0 hitches. Both cannot be execution time at a fixed clock. Apple DVFS clocks down until the work fills the vsync interval. ANGLE-Metal timer queries also span command-buffer intervals.
  - GPU ms therefore measures headroom **only when the GPU is saturated**, i.e. uncapped or missing frames.
- **The only proven problem is S5, the boss fight:** 13 hitches and a 26 fps 1 %-low on HIGH.
  - HIGH → MEDIUM is **−19 % pixels** (2.20 M → 1.78 M) and MSAA 2 → 0. In S5 that halves GPU p95 (36.6 → 19.0).
  - Pixels alone cannot explain that. This points to **MSAA × translucent blending**: blending runs per sample, and the boss FX overdraw is heavy.
- **The S1 single spikes** (34–55 ms) are probably not GPU-bound. Candidates: first-use texture uploads, which `compile()` does not cover, or GC. The new `texturesDelta` field will tell.
- **Weaker GPUs are expected to have less headroom,** but this data cannot quantify it. Uncapped profiling (12E-1a) will.

**12E success criteria** (measured in 12E-2 with the uncapped tooling):
- M2 Pro, HIGH, 60 Hz:
  - S5 hitches = 0;
  - frame p99 ≤ refresh + 1.5 ms in every sector.
- **Uncapped GPU ms** with `?uncapped`: M2 Pro HIGH p95 ≤ 12 ms in every view. This leaves room for Phase 13 assets and weaker GPUs.

---

# 12E-1a — Uncapped GPU profiler + bench refinements (one prompt)

Tooling only. **No change to normal gameplay rendering.**

Items:
- 12E-1a.1 profile mode;
- 12E-1a.2 uncapped capture support;
- 12E-1a.3 bench schema v2 refinements.

Files (~6–7):
- `src/engine/Bench.ts`;
- `src/engine/Profile.ts` (new);
- `src/main.ts`;
- `src/engine/Renderer.ts`: keep pass references, plus one debug hook;
- `src/world/CityBuilder.ts`: debug hooks only;
- `BENCH.md`;
- `tests/phase12e1a.test.ts`.

Single lead implementation.

Hard rules:
- **+0 draw calls** and **no new passes**.
- **Zero per-frame allocations.**
- **Late `consumeLook` untouched.**
- All new hooks are inert unless `?bench=1` / `?profile=1`.

## 12E-1a.1 Profile mode `?bench=1&profile=1`

**Purpose.** Measure, on the user's GPU, the marginal GPU-ms saving of each feature. The director then ranks the 12E-2 cuts from that.

**Preconditions:**
- Requires `EXT_disjoint_timer_query_webgl2`. The user's Chrome has it.
- Without it, show `PROFILE NEEDS GPU TIMER QUERIES` and fall back to the normal bench.
- Same player and input setup as the bench: invulnerable player, gameplay input off.
- `renderScale` is forced to 1 (12E-1b AUTO must not interfere). The same applies to `?bench=1` unless `?scale=` is given.

### Views (fixed camera; clocks run)

The camera pose is applied in `tick` right after the existing camera update (`main.ts:~2422`). **Do not edit that line**: `phase12d1a.test.ts` regex-matches it. Add a new line after it.

| View | Camera |
|---|---|
| **P1** | S1 spawn, eye height, `playerSpawnYaw` |
| **P2** | S4 `layout.cinematicPath[⌊n/3⌋]`, looking at the next path point |
| **P3** | S5 boss fight (setup below) |

**P3 setup:**
- Call `benchPlaceBoss()` (`main.ts:~1738`), then `fxBossPhase2()` (`main.ts:~1646`; this damages the boss to 45 %, so phase 2 starts on the next think and summons spawn). **Do not** use `fxBreakParts`, which sends her to FALLING/DOWNED.
- Every frame inside `tick`, after `fixedUpdate` and before `enemies.frameUpdate` (`main.ts:~2434`), re-pin her with `enemies.debugPlace(bossIndex, fixedPos…)` at 25 m in front of the camera.
- Teleport the player to the camera pose so she has line of sight and fires toward the view.
- Every 1 s, call `effects.spawnRing(bossPos, UP, VB.WING_COLOR_P2, 4, 0.5, 14, 0.6)` and `effects.burst(bossPos, UP, BURST.SPARK)`.
- Her own cycle provides the missiles and smoke.

### Measurement protocol (per toggle)

1. Apply the toggle. If it changes defines, `await warmUp()`.
2. Settle for **30 frames**. This exceeds the `GpuTimer` ring of 6. Never call `resetSamples()` before the settle ends.
3. `resetSamples()`, then record until the **harvested sample count** reaches N:
   - N = 90 for P1 and P2;
   - N = 180 for P3.

   If N is not reached within 400 frames, mark the toggle `incomplete: true`.
4. Compute `mean`, `p50` and `p95` (nearest-rank).
5. Revert the toggle. If it changed defines, `await warmUp()` again; releasing a program on revert also recompiles.
6. Re-measure **base** every 6 toggles. Each toggle reports against the most recent base. Also report `noiseMs` = max − min of all base means in the view.

**Saving fields:**
- `saveMean`, `saveP95`, `savePct = saveMean / baseMean`.
- Sort P1 and P2 by `saveMean`, P3 by `saveP95`.

**Caveat.** On tile-based GPUs, savings are **marginal, not additive** (load/store, bandwidth). Document this in the panel footer.

### How to hide things (critical)

**Leaf renderables:** save `obj.layers.mask`, set it to `0`, and restore it exactly afterwards.
- `WebGLRenderer.projectObject` tests layers per object, and no game code touches layers.
- **Do not use `visible`** on these: `TelegraphLines`, `Tracers`, `Particles`, `DestructDebris`, `EnemyScannerCones` and `GrappleHook` rewrite `visible` every frame.

**Groups:** use `visible = false` only for groups whose visibility nothing else writes (e.g. `city.root`).

**Skip** objects that are already hidden or have `count === 0`. Report them under `skipped` (e.g. `GatePillar`, empty kits). Exclude non-renderables such as `moonLight.target`.

### Toggle list

**Resolution / AA:**
- `scale75`: DPR × 0.75 through `resize()` (profile-only path).
- `msaa0`: samples = 0 via the `syncComposerSamples` route (`Renderer.ts:~887`, samples + dispose). **Not** via `setQuality`, which also flips bloom/LITE.

**Passes** (keep pass references in `Renderer`; toggle `.enabled`):
- `bloomOff`.
- `postFxOff`, the whole KineticPostFX.
- `hdrSanitizeOff`.
- `viewModelOff`: disable the **pass**, not the scene. Its `clearDepth()` splits the render pass on tilers; hiding the scene would miss that cost.

**KineticPostFX sub-features** (uniforms):
- `rcasOff`: `uSharpen` 0.
- `anamorphicOff`.
- `lensDropsOff`: `fx.rainDrops` is rewritten every frame (`main.ts:~2428`), so override it **after** that write.

**Scene groups:**
- every top-level `scene` child (layers / visible rules above);
- in P1 and P2, **all named `City` meshes and `InstancedMesh`es** (51 today; same set in S1/S4/S5).

**Shader features** (reuse existing gates; add debug hooks in `CityBuilder.ts`):
- `cityLightsOff`: a TS debug cap after nearest-N selection so that `uCityLightCount.value = 0` (`CityBuilder.ts:~9530`). The loop exits at the first iteration (`~1088`). No recompile.
- `roadReflOff`: `city.uMegaReflEnabled.value = 0` (public, `~1401`). Its uniform branch (`~2218`) skips the loop.
- `parallaxOff`: `STRAND_LITE` define on `buildingMat` **only**, via a new `city.debugBuildingLite(on)`. The field is private (`~1434`). The `#ifndef` at `~2078` gates only interior parallax. Run `warmUp()` on apply and on revert.
- `wetStreakOff`:
  - change the streak gate at `~1101` to also require `uStreakGain > 0.0`. This is a uniform branch whose output is identical when the gain is 1.
  - The toggle sets `fxDebug.streak` (`~1480`) to 0.
  - The streak gate tests `rough` again: the 6-argument `strandCityLights(P, N, V, albedo, rough, metal)` is restored by 12D-2 §2.0. The new gate is `N.y > 0.75 && rough < STREAK_MAX_ROUGHNESS && uStreakGain > 0.0`.
  - All `~line` references here use `b25085e` numbering. Re-derive them after the 12D-2 edits.
- **No fog toggle.** Height fog is about 10 ALU, and the cone/halo meshes are already in the mesh list: `LampCones`, `CarLightPools`, `Searchlights`, `SteamMist`, `LampHalos`, `AnchorHalos`.

**Scope per view.** To keep the run time near **8–10 min** at 60 Hz:
- **P1 and P2:** everything above.
- **P3:** resolution/AA, passes, KineticPostFX sub-features, top-level groups (enemy, armour, effects, rings, particles, tracers, smoke) and the city-light/reflection gates. **No** City-mesh sweep.

### Output

- Schema `strand-profile/1`.
- **Env block:** the same as the bench, plus `uncapped`.
- **Per view:**
  - `base` (mean / p50 / p95);
  - `noiseMs`;
  - the list `{ id, mean, p50, p95, saveMean, saveP95, savePct, incomplete }`;
  - `skipped`.
- **Delivery:**
  - a panel with the top 25 per view and a footer caveat;
  - **COPY JSON**;
  - `window.__STRAND_PROFILE__`;
  - `console.log('[STRAND-PROFILE]', json)`.

### Gate P

Under SwiftShader at 640×360 with `&profileFake=1` (CPU `performance.now()` around `composer.render()` plus `gl.finish()`, used because there is no timer query):
- the run completes;
- every toggle is restored (assert `layers.mask` / `visible` / `enabled` / uniforms / defines / samples all equal their pre-profile snapshot);
- the final base is within 15 % of the first;
- the JSON validates;
- normal-game S4 HIGH draw calls are unchanged;
- 12D-1a Gate W is still 0 in S1 and S4.

### Director decisions during 12E-1a implementation

These were recorded after Gate P was run and override the text above where they differ.

- **Gate P drift (fake timer).**
  - Under `&profileFake=1` the base-drift check is **informational only**.
  - The structural gate is `restored: true` with zero `restoreMismatches` in every view.
- **Drift (real timer).**
  - Each view reports `driftOk = |baseDriftPct| <= 0.15`.
  - When it is false, the panel shows `BASE DRIFT xx % in Pn — RERUN (thermal / background load)`. The JSON keeps the full data.
- **P2 pose.** S4 player spawn at eye height, spawn yaw, pitch −5°: a level look down the street with road, cars, lamps and façades in frame.
  - This replaces `cinematicPath[⌊n/3⌋]`, whose 65° up-look read street-level costs as about 0.
- **Frame budget.**
  - `env.budgetMs` is `refreshMs` when capped and 16.67 ms (the 60 fps target) when uncapped.
  - `hitches` (> 1.5 × budgetMs) and `framesOverBudget` (> budgetMs + 1.5 ms) are counted against it.
  - `refreshMs`, `refreshMsRaw` and `hitches33` are unchanged.
- **Approved deviations.**
  - `uncapped` comes from an idle rAF median measured at boot, below 0.8 × refreshMs and below 0.8 × 4.17 ms.
  - `vrrSuspect` is the lowest-decile spread after dropping the fastest 1 %.
  - The env block gains refresh fields.
  - Renderer gains the `renderScale` / `debugMsaa` accessors and keeps references to the two passes the profiler toggles.
  - The 12D-1a test env literal is extended.
  - Every top-level scene object is always toggled. The hidden/empty skip applies to City meshes only.
  - `&profileQuick=1` (honoured only with `profileFake`) shortens measurements for the SwiftShader gate only.

## 12E-1a.2 Uncapped capture

**Detection.** The env gains `uncapped: boolean` = median rAF delta < 0.8 × detected `refreshMs`.

**Why.** GPU ms under vsync on DVFS GPUs stretches toward the refresh interval. It is valid headroom only when uncapped.

**`BENCH.md` gets a "Profile / uncapped" section.** On macOS:

```
open -na "Google Chrome" --args --user-data-dir=/tmp/strand-bench --disable-gpu-vsync --disable-frame-rate-limit
```

A separate `user-data-dir` forces a new instance, because flags are ignored if Chrome is already running. Then open `http://localhost:4173/?bench=1&profile=1`. Also give the Windows equivalent.

**Warning.** If `uncapped` is false, the panel shows: `CAPPED BY VSYNC — GPU ms UNDER-REPORT HEADROOM`.

**CPU submission time.** Profile and bench also record `cpuMsP50` / `cpuMsP95` (`performance.now()` around `composer.render()`), so CPU-submission-bound cases are visible.

## 12E-1a.3 Bench schema v2

- **Keep `frameStats()` unchanged.**
  - Its 33.4 ms count is exported as `hitches33`.
  - Keep the 12D-1a tests (`phase12d1a.test.ts:~191-204`) passing; update only the key name, if the test checks keys.
- **Refresh detection.** Add a new pure `refreshStats(dts)`, computed **once per run over all recorded frames**:
  - `refreshMsRaw` = the median of the lowest-decile deltas;
  - snap to the nearest of {4.17, 6.06, 6.94, 8.33, 10.0, 11.11, 13.33, 16.67, 20.0, 33.33} **only within ±5 %**; otherwise keep the raw value;
  - report `refreshHz`;
  - `vrrSuspect` = the lowest-decile spread > 15 %.
- **Per sector, using the run refresh:**
  - `hitches` = frames > 1.5 × refreshMs;
  - `framesOverBudget` = frames > refreshMs + 1.5 ms.
- **New fields:**
  - `gpuMsP99`;
  - `cpuMsP50` and `cpuMsP95`;
  - `renderScale` (always 1 in 12E-1a);
  - `texturesDelta` and `geometriesDelta` (`renderer.info.memory`, start vs end of the sector).
- Bump `BENCH_SCHEMA` to `'strand-bench/2'` and extend `BENCH_SECTOR_KEYS`.
- Document that `env.dpr` includes any scale.
- Update the hitch rows in `BENCH.md`.

## 12E-1a tests (`tests/phase12e1a.test.ts`)

- `refreshStats` on synthetic arrays:
  - 30 / 60 / 75 / 120 / 144 / 165 Hz;
  - an S5-like 60 Hz run with 30 % missed frames must still detect 16.67;
  - a VRR-like spread.
- Hitch / over-budget counts.
- The profile toggle bookkeeping (pure snapshot/restore helper) round-trips exactly.
- Profile result sorting and `noiseMs`.
- The schema keys for `strand-bench/2` and `strand-profile/1`.
- `?bench` and `?profile` force scale 1.

**Gate:**
- Build and tests 100 %.
- Gate P.
- A normal (non-bench) S4 HIGH frame is pixel-identical to the 12D-2 commit with every debug gate inactive. Prove it with a same-pose `toDataURL` diff at frozen clocks: mean |Δ| < 0.5.
- `strand-auditor` pass.

**Commit title:** `Phase 12E-1a: uncapped GPU profiler (views × toggles, layer-safe hiding, P3 boss pin), bench schema v2 (run-level refresh, cpu ms, texture deltas) (+0 calls)`

**After 12E-1a**, the user runs on the Mac, in the uncapped Chrome instance:
- `?bench=1&profile=1`;
- `?bench=1` (HIGH);
- `?bench=1&quality=MEDIUM`.

Then they paste all three JSONs.

---

# 12E-1b — Render scale + AUTO (outline; finalised after 12E-1a data)

Constraints from the review that the final spec will keep:

**Setting:**
- `renderScale: 'AUTO' | 1 | 0.85 | 0.75 | 0.67`.
- Sanitize with a numeric whitelist (`pick` in `skills.ts` is string-only).
- Seg `data-v`: `AUTO|1|0.85|0.75|0.67`, parsed with `Number`.
- AUTO starts at 1.0 and is not persisted.
- After a scale change, render one frame while paused.
- Check that the settings panel does not clip at 1280×720 (15 rows).

**DPR math:**
- `computeEffectiveDpr(..., scale = 1)` takes an **optional** argument (existing tests call it with 5 args).
- `base = (lowLatency || preset !== 'HIGH') ? 1 : min(…)`, then `max(0.5, base * scale)`.

**Sharpening and line widths:**
- One `sharpenValue(on, scale)` used by both `setQuality` and `setSharpen`.
- `effects.update` must receive the **drawing-buffer** height (`h·dpr`), so tracer and telegraph line widths do not fall below 1 px.

**Photo Mode** renders at scale 1 (resize on enter, restore on exit).

**When the scale may change:** only behind the fader or loading screen, or while paused. Never mid-play, and never on death retry.

**AUTO decision signal** (vsync-safe):
- **Primary signal:** the missed-frame rate `m` (share of PLAYING frames with rAF delta > 1.5 × refreshMs), from whole-sector histograms (`Uint16Array` bins, PLAYING frames only).
- **Step down 1 level** when `m > 2 %` or frame p99 > refreshMs + 4 ms.
- **Step down 2 levels** when `m > 10 %`.
- **Step up 1 level** only when `m < 0.3 %` over ≥ 1,200 PLAYING frames **and** (if timers exist) the uncapped-model GPU p95 predicted at the higher level is ≤ 0.75 × refreshMs.
- GPU ms never forces a step-down on its own.
- Without timers, step up after 2 consecutive clean sectors.

**Timer:** normal play installs a GPU timer only when AUTO is active and the extension exists.

**Prediction model:**
- `T1 = t_m / (f + (1 − f)·s²)` and `t(s′) = T1·(f + (1 − f)·s′²)`.
- `f = AUTO_FIXED_FRAC`, calibrated from the profile's `scale75` result.

**Boot sample:**
- Start the loop with `#loading` still up.
- Discard 15 frames.
- Wait for ≥ 40 harvested samples, with a timeout.
- The warming hold has no combat (`simDt` 0), so prefer same-sector history from previous loops.
