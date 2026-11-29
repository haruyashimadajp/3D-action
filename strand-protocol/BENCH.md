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
- **`hitches`.** Frames slower than 33.4 ms (two 60 Hz intervals).
- **Draw calls.** `callsAvg` and `callsMax` come from `renderer.info.render.calls` per frame.
- **Programs.** `programsStart`, `programsEnd` and `programsDelta` count WebGL programs before and after the 20 s. `programsDelta` should be **0**: every shader was compiled by the warm-up behind the loading screen or fader, so nothing compiles mid-play.
- **`warmUpMs`.** That sector's program warm-up time.
- **GPU time.** `gpuMsP50` and `gpuMsP95` are GPU time of the full composer frame from `EXT_disjoint_timer_query_webgl2`. They are `null` when the browser does not expose it; Chrome often hides it.
- **Record size.** `frames` is the number of recorded frames; `truncated` is true only beyond 12,000 frames.

The `env` block records:
- browser user agent;
- GPU renderer and vendor (or `masked`);
- canvas size;
- device pixel ratio;
- quality preset;
- low-latency mode;
- MSAA samples;
- build commit.

The numbers are a baseline for comparing builds on the same machine. They are not a pass / fail gate.
