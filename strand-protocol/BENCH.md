# STRAND // PROTOCOL — Benchmark (`?bench=1`)

A scripted, repeatable performance run on **your own GPU**. It plays Sectors 1, 3, 4 and 5 for 20 s each with:
- the real enemy AI;
- the HUD and the view model;
- rain, neon and post-processing;
- a scripted cinematic camera.

Every 0.5 s it fires a combat effect (impacts, real pistol and sniper rounds, debris, prop / glass / door breaks, enemy deaths, armour strips, shield breaks, muzzle flashes, lightning). The player is invulnerable and takes no input.

## Run it

1. Build the production bundle:
   ```
   npm run build
   ```
2. Serve it:
   ```
   npm run preview
   ```
3. Open `http://localhost:4173/?bench=1&quality=HIGH`
   - Use `quality=MEDIUM` or `quality=LOW` to measure the other presets. HIGH is the default.
   - Use a normal browser window at your usual resolution. Do not resize it during the run.
4. **Keep the tab focused and visible for about 95 s.** A hidden or background tab throttles `requestAnimationFrame` and ruins the numbers.
5. When the results panel appears, press **COPY JSON** and paste the result to the director.

The same JSON is also printed to the console (`[STRAND-BENCH] {...}`) and stored in `window.__STRAND_BENCH__`.

## What is measured (per sector)

- **Frame times.** `p50Ms`, `p95Ms`, `p99Ms` and `maxMs` are raw `requestAnimationFrame` deltas, not the game's 50 ms-clamped frame time.
  - Percentiles are nearest-rank: `sorted[ceil(p/100 · n) − 1]`.
  - `meanMs` is the mean frame time.
- **`low1Fps`.** `1000 / mean(slowest 1 % of frame times)`.
- **Refresh (run level, `env`).** Detected once over every recorded frame of the run:
  - `refreshMsRaw` is the median of the fastest 10 % of frame deltas;
  - `refreshMs` snaps it to the nearest of 4.17, 6.06, 6.94, 8.33, 10.0, 11.11, 13.33, 16.67, 20.0 or 33.33 ms, but only within ±5 % (otherwise it stays raw);
  - `refreshHz = 1000 / refreshMs`;
  - `vrrSuspect` is true when the fastest 10 % spread by more than 15 % (variable refresh, or an unstable run).
- **`budgetMs` (`env`).** The frame budget the next two counts use:
  - `refreshMs` when the run was vsync-capped;
  - **16.67 ms** (the 60 fps target) when it was uncapped. In an uncapped run `refreshMs` is only the fastest-frame time, so counting against it would inflate both numbers.
- **`hitches`.** Frames slower than 1.5 × `budgetMs` (a missed refresh at any display rate when capped).
- **`hitches33`.** Frames slower than 33.4 ms (two 60 Hz intervals; this was `hitches` in schema 1).
- **`framesOverBudget`.** Frames slower than `budgetMs + 1.5 ms`.
- **Draw calls.** `callsAvg` and `callsMax` come from `renderer.info.render.calls` per frame.
- **Programs.** `programsStart`, `programsEnd` and `programsDelta` count WebGL programs before and after the 20 s. `programsDelta` should be **0**: every shader was compiled by the warm-up behind the loading screen or fader, so nothing compiles mid-play.
- **`warmUpMs`.** That sector's program warm-up time.
- **GPU time.** `gpuMsP50`, `gpuMsP95` and `gpuMsP99` are GPU time of the full composer frame from `EXT_disjoint_timer_query_webgl2`. They are `null` (never 0) when the browser does not expose it; Chrome often hides it.
  - Under vsync, GPU ms is **not** headroom: GPUs that scale their clock (Apple, most laptops) slow down until the work fills the refresh interval. Read GPU ms as headroom only from an uncapped run (see "Profile / uncapped").
- **CPU submission time.** `cpuMsP50` and `cpuMsP95` are `performance.now()` around `composer.render()`, so a CPU-submission-bound frame is visible next to the GPU time.
- **Memory deltas.** `texturesDelta` and `geometriesDelta` are `renderer.info.memory` at the end of the sector minus the start of recording. A first-use texture upload mid-play shows up here.
- **`renderScale`.** Always 1 in this build (`?bench=1&scale=0.85|0.75|0.67` overrides it for experiments).
- **Record size.** `frames` is the number of recorded frames; `truncated` is true only beyond 12,000 frames.

The `env` block records:
- browser user agent;
- GPU renderer and vendor (or `masked`);
- canvas size;
- device pixel ratio (`dpr`, the effective ratio including any render scale);
- quality preset;
- low-latency mode;
- MSAA samples;
- build commit;
- the run-level refresh fields above;
- `idleRafMs`: the median `requestAnimationFrame` interval measured before the run while nothing renders;
- `uncapped`: true when `idleRafMs` is below 0.8 × `refreshMs` and below 0.8 × 4.17 ms, i.e. vsync and the frame-rate limit are off.
  - The second condition stops a run in which every frame misses vsync (a slow GPU, SwiftShader) from being called uncapped.
  - A display faster than 300 Hz would read as uncapped.

**In an uncapped run** there is no display interval to detect, so `refreshMs` / `refreshMsRaw` are the fastest-decile frame time and `vrrSuspect` means little. `budgetMs` is then 16.67 ms, so `hitches` and `framesOverBudget` count frames that miss the 60 fps target. `hitches33` is unchanged.

The schema is `strand-bench/2`.

The numbers are a baseline for comparing builds on the same machine. They are not a pass / fail gate.

## Profile / uncapped (`?bench=1&profile=1`)

The profiler measures how many GPU milliseconds each feature costs on **your** GPU. It switches one thing off at a time in three fixed views and reports the saving:
- **P1:** Sector 1 spawn;
- **P2:** Sector 4 player spawn at eye height, looking 5° down the street;
- **P3:** the Sector 5 boss fight, with VALKYRIE pinned 25 m ahead in phase 2.

Each view takes about 3 min at 60 Hz, so the whole run takes about **8–10 min**.

### Start Chrome uncapped

GPU ms measure headroom **only when the GPU is not waiting for vsync**. Start a separate, uncapped Chrome instance. The separate `--user-data-dir` forces a new instance; flags are ignored if Chrome is already running with your normal profile.

**macOS:**
```
open -na "Google Chrome" --args --user-data-dir=/tmp/strand-bench --disable-gpu-vsync --disable-frame-rate-limit
```

**Windows** (PowerShell or Run dialog):
```
"C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir=%TEMP%\strand-bench --disable-gpu-vsync --disable-frame-rate-limit
```

Then:
1. Run `npm run build` and `npm run preview`.
2. In that instance, open `http://localhost:4173/?bench=1&profile=1`.
3. Keep the tab focused and visible until the results panel appears.
4. Press **COPY JSON** and paste the result to the director. It is also printed as `[STRAND-PROFILE] {...}` and stored in `window.__STRAND_PROFILE__`.

After the profile, run `?bench=1` (HIGH) and `?bench=1&quality=MEDIUM` in the same uncapped instance and paste those JSONs as well.

**Requirements and warnings:**
- **GPU timer queries.** The profiler needs `EXT_disjoint_timer_query_webgl2`. Without it, the page shows `PROFILE NEEDS GPU TIMER QUERIES` and runs the normal bench instead.
- **Vsync.** If the run was not uncapped (`env.uncapped` is false), the panel shows `CAPPED BY VSYNC — GPU ms UNDER-REPORT HEADROOM`. Restart Chrome with the flags above.
- **Render scale.** The profile always renders at scale 1.

### What it does

Each toggle goes through these steps:
1. **Apply it.** If it changes shader defines, the programs are warmed up first.
2. **Settle** for 30 frames.
3. **Record** until 90 GPU samples have been collected (180 in P3). After 400 frames without enough samples it is marked `incomplete`.
4. **Revert it,** warming up again if defines changed.

The base, with nothing switched off, is measured at the start, after every 6 toggles, and at the end. Every toggle is compared with the most recent base.

Things are hidden with `layers.mask = 0`. The profiler never sets `visible` and never removes anything from the scene. Every toggled value is snapshotted and restored. After each view, the profiler checks that everything matches its pre-profile state and reports the result as `restored`.

**Toggles:**
- **Resolution / AA:**
  - `scale75`: device pixel ratio × 0.75;
  - `msaa0`: no MSAA.
- **Passes:** `bloomOff`, `postFxOff`, `hdrSanitizeOff`, `viewModelOff`.
- **Post-FX sub-features:** `rcasOff`, `anamorphicOff`, `lensDropsOff`.
- **Shader gates:**
  - `cityLightsOff`;
  - `roadReflOff`;
  - `parallaxOff` (building interior parallax), P1 / P2 only;
  - `wetStreakOff`, P1 / P2 only.
- **Scene:**
  - every top-level scene object (`scene:<name>`);
  - in P1 / P2, every City mesh (`city:<name>`).

**Skipped toggles:**
- City meshes that are hidden or empty when the view starts (e.g. `GatePillar`) are listed under `skipped`.
- Features that are already off are listed as well, e.g. `msaa0` on MEDIUM.
- Pooled top-level effects such as particles, rings and tracers are always toggled, because they are empty only until the action starts.

### Reading the result (`strand-profile/1`)

**Per view:**
- `base`: mean / p50 / p95 GPU ms of the first base;
- `baseMeans`: every base measurement;
- `baseDriftPct`: final base relative to the first;
- `driftOk`: `|baseDriftPct| <= 0.15`. When it is false, the panel shows `BASE DRIFT xx % in Pn — RERUN (thermal / background load)`. Rerun the profile with nothing else running and the machine cool. Under `&profileFake=1` the flag is informational only;
- `noiseMs`: the spread of all base means;
- `restored`;
- `toggles`.

**Per toggle:**
- `mean`, `p50` and `p95`;
- `saveMean` (base mean − toggle mean) and `saveP95`;
- `savePct` (`saveMean / base mean`);
- `incomplete`;
- `cpuMsP50` / `cpuMsP95`.

P1 and P2 are sorted by `saveMean`, P3 by `saveP95`, because boss spikes matter there. The panel shows the top 25 per view.

**Caveat:** savings are **marginal, not additive**. On tile-based GPUs, load/store and bandwidth costs overlap, so two savings of 2 ms each rarely add up to 4 ms. A saving smaller than `noiseMs` is noise.

`&profileFake=1` replaces the GPU timer with CPU time around `composer.render()` plus `gl.finish()`. `&profileQuick=1`, honoured only together with `profileFake`, shortens every measurement. Both exist only for the automated SwiftShader gate, which runs at about 1 fps and has no timer query. Their numbers are not measurements.
