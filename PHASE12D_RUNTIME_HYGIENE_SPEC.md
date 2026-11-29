# PHASE 12D — Runtime & Rendering Hygiene (pre-Phase 14)

Source: `AAA_GAP_ANALYSIS.md` §1.5 and §5 (director review after `65aebc3`). Builds on Phase 12C (`65aebc3`, three `0.187.0`).

Adversarial review: done. A research subagent returned 11 MUST and 8 SHOULD/NIT findings, all folded in below.

## Batch-size rule ("golden ratio")

Each Claude prompt carries:
- **one theme**;
- **3–5 work items**;
- **≤ ~8 files touched**;
- **≤ ~1,500 changed lines**;
- **at most one risky render-path change**.

12D is therefore **three prompts**, run in order. Each one gets its own build/test, screenshot gate, `strand-auditor` pass and commit:
- **12D-1a**: program warm-up + benchmark mode.
- **12D-1b**: geometric specular AA + the x = 0 seam.
- **12D-2**: the readability and polish backlog.

## Hard rules for all three

- Sector 4 HIGH draw calls stay **unchanged**, with **no new full-screen passes**.
- **Zero per-frame allocations**.
- Late `consumeLook()` is untouched.
- `npm run build` and `npm test` pass 100 %.

## Deliberately NOT in 12D (director testing)

- **Moon shadows by default.** In an S1 ON/OFF comparison the night frame was visually unchanged, at +3 draw calls.
- **SMAA.** It is spatial only and does not cure the specular shimmer. The 12D-1b spec-AA attempt failed Gate S and is reverted in §2.0. The residual shimmer (interior parallax, room lights, mullions, rain) stays open.

## Facts for the implementer (verified)

**Debug access:** `window.__STRAND_DEBUG__` (`main.ts:764`) and the EnemyManager helpers `debugSpawn` / `debugPlace` / `debugDamage` / `debugEnemy` (`EnemyManager.ts:~5105-5166`).

**No lazily created materials.** Every material and pooled mesh is created in a constructor:
- EffectsPool, including DestructDebris;
- DestructibleManager;
- EnemyManager;
- ViewModelRenderer;
- CityAtmosphere;
- CityBuilder (which disposes only geometry per sector).

**What can change programs at runtime:** only settings (quality LITE / `STRAND_LITE` defines, shadows). The Photo filter and sharpen are uniform-only. The 4 point lights are pooled at intensity 0 and their count never changes.

**Death retry** (`spawnPlayer`, `main.ts:1237-1265`) never rebuilds the sector.

---

# 12D-1a — Program warm-up + `?bench=1` (prompt 1)

## 1a.1 Program warm-up (no first-use hitches)

**Problem.** Nothing pre-compiles: `src/` has no `compile` / `compileAsync`. S4 HIGH ends at 69 programs, and each material first drawn mid-play compiles synchronously on that frame (a 30–300 ms hitch on real GPUs). Examples:
- debris;
- armour strip;
- shield break;
- boss.

**Key facts (three r187):**
- `WebGLRenderer.compile()` collects materials with `scene.traverse` (not `traverseVisible`), so **hidden objects and count-0 instanced/batched meshes are already compiled**, with the correct per-object defines.
- Lights *are* gathered with `traverseVisible`.
- `getParameters()` picks `toneMapping` and `outputColorSpace` from the **currently bound render target**: `null` → ACES + sRGB, a render target → NoToneMapping + Linear.
- In play, the scene and the view model render into the composer's HalfFloat target.

**Implement `warmUpScenes()` as an exported pure function** in `src/engine/WarmUp.ts`, so it is testable in Node without WebGL:

```ts
export interface WarmUpRenderer {
  compileAsync(scene: THREE.Object3D, camera: THREE.Camera, target?: THREE.Scene | null): Promise<unknown>;
  getRenderTarget(): THREE.WebGLRenderTarget | null;
  setRenderTarget(t: THREE.WebGLRenderTarget | null): void;
  readonly info: { readonly programs: readonly unknown[] | null };
}
export async function warmUpScenes(
  r: WarmUpRenderer,
  target: THREE.WebGLRenderTarget,                       // composer.readBuffer
  pairs: ReadonlyArray<readonly [THREE.Object3D, THREE.Camera]>,
): Promise<{ programsBefore: number; programsAfter: number; ms: number }>;
```

Semantics, in this order:
1. record `programsBefore` and `t0`;
2. `prev = r.getRenderTarget()`, then `r.setRenderTarget(target)`;
3. for each pair, call `compileAsync(scene, camera)` and collect the promises (`compileAsync` runs `compile()` synchronously first, so the variants are fixed while `target` is bound);
4. `r.setRenderTarget(prev)` **synchronously, before any `await`**;
5. `await Promise.all(promises)`;
6. return the counts and `ms`.

Rules:
- **Never** toggle `visible`, `count` or `drawRange`.
- **Never** touch lights.

**`Renderer.warmUp()`** then:
- calls `warmUpScenes(this.renderer, this.composer.readBuffer, [[scene, camera], [viewModelScene, viewModelCamera]])`;
- then does one `composer.render()` while the fader or loading screen is opaque. This settles the post / bloom / HDR-sanitize programs, plus shadow-depth programs inside the shadow frustum when shadows are on; `compile()` does not build shadow-depth programs.

It logs `[12D] warm-up: programs A → B in X ms` under `?debug=1`. A **single-flight guard** makes concurrent calls return the same in-flight promise.

**Call sites (`main.ts`):**
- **Boot.** The initial `buildSector` runs in the `App` constructor and cannot be awaited. Make `boot()` async and `await app.warmUp()` before `app.start()` and before `#loading` gets `.hidden` (`main.ts:~2216-2220`). The `index.html` watchdog checks only `__STRAND_BOOTED__`, so this is safe.
- **Sector transition.** `updateTransition` currently builds and removes `#fader.on` in the same tick (`main.ts:~1386-1396`). Add a **warming hold**:
  - after `buildSector`, keep the fader on and freeze `transitionT`;
  - start `warmUp()`;
  - remove `#fader.on` only when the promise resolves.
  - `#fader` has a 0.25 s opacity transition, so the existing fade-in already covers the hidden build.
- **Endless loop** (`startNextLoop`, `main.ts:~1444`) and **deploy with a rebuild** (`main.ts:~1228`): wrap the rebuild in fader-on → `buildSector` → `await warmUp()` → fader-off. Gameplay must not start until the promise resolves; the player stays in the pre-PLAYING state.
- **`returnToTitle`** (`main.ts:~1472`) rebuilds for the attract: run `warmUp()` un-awaited. TITLE tolerates one compile frame.
- **Never warm up on death retry**: the 500 ms rule, and no rebuild happens there.
- **Settings change that alters defines** (quality, shadows):
  - call `warmUp()` while the settings UI is open;
  - if pointer lock tries to resume PLAYING while it is in flight, resume only after it resolves (show `CALIBRATING…` in the pause hint).

**Gate W (stable after warm-up).** Add `app.debugFireAllEffects(): void` (only under `?debug=1`). Within 2 s of game time it triggers each visual one-shot once:
- **Impacts:** every surface kind and every `BURST.*`.
- **Prop breaks:** every chunk profile, plus glass.
- **Enemies:**
  - a death of each humanoid kind;
  - an armour strip and an endo hit;
  - a shield break;
  - a drone death;
  - boss wing break and phase 2 (S5 only).
- **Environment:** a lightning override.
- **Player actions:**
  - grapple fire / attach / whip;
  - breach kick and a door breach;
  - both muzzle flashes plus the empty-mag state.
- **Player states:**
  - Bullet Time on and off;
  - the critical-HP post;
  - the death glitch;
  - hit-stop.

For S1–S5 at HIGH, and once for S4 at LOW, `programs.length` after `debugFireAllEffects()` must **equal** `programsAfter`. Report the numbers. Warm-up time under SwiftShader at 1280×720 must be ≤ 2.5 s per sector; report the actual value.

## 1a.2 Benchmark mode `?bench=1` (the user runs it on their own PC)

**Mode:** PLAYING with an **invulnerable player** and a scripted camera. TITLE does not run enemies, projectiles or the view model.

When `bench` is absent, nothing changes. The code lives in a new `src/engine/Bench.ts`, plus minimal hooks in `main.ts`.

1. **Boot.** Boot normally, then call `deploy()` without pointer lock.
   - Set `input.gameplayEnabled = false`.
   - Set a `bench` flag that makes `PlayerController.takeDamage` (`PlayerController.ts:~489`) a no-op.
   - Use quality from `?quality=` (default HIGH).
2. **Per sector**, for each of `[1, 3, 4, 5]`:
   - Build via the normal sector path, including the warming hold, then wait 1.0 s.
   - Run **20 s** through the normal frame loop.
   - **Camera.** After `player.updateCamera`, override the camera with `AttractCamera.apply` on `layout.cinematicPath`. Reuse the existing attract camera (`main.ts:~277-317`); do not hand-roll a look-at.
   - **HUD and view model.** Keep both **visible**, as in gameplay.
   - **Enemies.** They run their real AI, but cannot damage the player.
   - **Every 0.5 s:** fire the next item of the `debugFireAllEffects` catalogue 6–20 m ahead of the camera. **Exclude** anything that changes sim speed or blacks the frame: Bullet Time, hit-stop, death glitch/fade, critical-HP.
   - **Every 4 s:** a lightning override.
   - **S5:** spawn/position the boss in view at t = 5 s via the debug helpers.
3. **Recording.**
   - **Frame time:** record the **raw rAF timestamp delta** (not `realDt`, which is clamped to 50 ms) into a preallocated `Float32Array(12000)` per sector.
   - **Overflow:** report `frames` and `truncated: boolean`.
   - **Per frame:** also record `renderer.info.render.calls`.
   - Zero per-frame allocation.
4. **Statistics per sector**:
   - nearest-rank percentiles `pX = sorted[ceil(X/100·n) − 1]` for p50, p95, p99, plus `max`;
   - `low1Fps = 1000 / mean(slowest ceil(0.01·n) dt)`;
   - `hitches` = frames > 33.4 ms;
   - `callsAvg` and `callsMax`;
   - `programsDelta` (end − start, expected 0).
5. **GPU timing** (only when `EXT_disjoint_timer_query_webgl2` is available, else `null`):
   - Use a preallocated ring of ≥ 4 `WebGLQuery` around `composer.render()` inside `Renderer.render`, never nested.
   - Read a query only when `QUERY_RESULT_AVAILABLE`, and discard it on `GPU_DISJOINT_EXT`.
   - Report `gpuMsP50` and `gpuMsP95`.
6. **Environment:**
   - `navigator.userAgent`;
   - the unmasked renderer and vendor (`WEBGL_debug_renderer_info`, else `"masked"`);
   - canvas size, DPR, quality, lowLatency and MSAA samples;
   - the commit.
7. **Commit hash.** In `vite.config.ts`, add `define: { __STRAND_COMMIT__: JSON.stringify(sha) }`, with `sha` from `execSync('git rev-parse --short HEAD')` in a try/catch that falls back to `'dev'`.
   - Add `src/env.d.ts` with `declare const __STRAND_COMMIT__: string;`.
   - Read it **only** as `typeof __STRAND_COMMIT__ !== 'undefined' ? __STRAND_COMMIT__ : 'dev'`. The test bundler applies no `define`.
8. **Output:**
   - a full-screen ASCII results panel with a `COPY JSON` button;
   - `console.log('[STRAND-BENCH]', json)`;
   - `window.__STRAND_BENCH__ = result`.
9. **Docs.** Write `strand-protocol/BENCH.md`:
   - `npm run build`;
   - `npm run preview`;
   - open `http://localhost:4173/?bench=1&quality=HIGH`;
   - keep the tab focused for about 95 s;
   - press COPY JSON and paste the result to the director.

**Gate B:** under SwiftShader at 640×360 the bench completes and the JSON validates against the schema. Every `programsDelta` is 0, and the player HP is untouched at the end. The numbers themselves are the baseline and are not gated.

## 1a tests (`tests/phase12d1a.test.ts`)

**`warmUpScenes`** (using a mock renderer):
- `setRenderTarget(target)` is called before every `compileAsync`;
- `prev` is restored before the first `await` resolves;
- the program counts are reported;
- concurrent `Renderer`-level single-flight: test the helper that wraps it.

**Bench statistics:**
- percentiles and `low1Fps` on an array where nearest-rank and interpolated variants differ, and where `mean(1000/dt) ≠ 1000/mean(dt)`;
- the JSON schema keys;
- `truncated` set at > 12000 frames.

**Files expected (~8):**
- `src/engine/WarmUp.ts` (new);
- `src/engine/Bench.ts` (new);
- `src/env.d.ts` (new);
- `src/engine/Renderer.ts`;
- `src/main.ts`;
- `vite.config.ts`;
- `BENCH.md` (new);
- `tests/phase12d1a.test.ts` (new).

No worker fan-out: the files are shared and the integration is sequential.

**Commit title:** `Phase 12D-1a: render-target-correct program warm-up (0 first-use compiles), ?bench=1 real-GPU baseline (+0 calls)`

---

# 12D-1b — Geometric specular AA + the x = 0 seam (prompt 2, after 1a passes audit)

## 1b.1 Geometric specular anti-aliasing (0 passes)

**Problem.** These surfaces shimmer under sub-pixel motion:
- metal facades (metalness 1 plus a normal map);
- steel;
- car paint;
- props;
- wet asphalt.

r187 already widens roughness by `geometryRoughness` (from the non-perturbed normal) and clamps it at 0.0525. That ignores **normal-map** variance, which is the dominant source here.

**Helper** (Kaplanyan–Hoffman / Tokuyoshi; Filament form):

```glsl
#ifndef STRAND_SPECAA_KAPPA
#define STRAND_SPECAA_KAPPA 0.18
#endif
float strandSpecAA(vec3 n, float r) {                 // n: final view-space normal, r: perceptual roughness
  vec3 du = dFdx(n), dv = dFdy(n);
  float variance = 0.25 * (dot(du, du) + dot(dv, dv)); // SIGMA2 = 0.25
  float kernel = min(2.0 * variance, STRAND_SPECAA_KAPPA);
  float a = r * r;
  return sqrt(sqrt(clamp(a * a + kernel, 0.0, 1.0)));
}
```

**Do NOT overwrite `roughnessFactor`.** It is reused after the injection point as a *mask* for the signature wet look:
- the road oil-slick at `lights_fragment_end` (`CityBuilder.ts:~2337`);
- the anisotropic streak gate and `wet` inside `strandCityLights` (`~1101-1126`);
- the glb wet clearcoat (`~1261`).

Instead:
1. Right after `#include <normal_fragment_maps>` and any custom normal perturbation: `float strandSpecR = strandSpecAA(normal, roughnessFactor);`.
2. Right after `#include <lights_physical_fragment>`: `material.roughness = min(max(material.roughness, strandSpecR), 1.0);`. This widens only the BRDF lobe.
3. `strandCityLights`:
   - use `strandSpecR` as the **BRDF** roughness;
   - keep the streak/wet **gates** on the unfiltered `roughnessFactor`;
   - add a parameter for this.

**Per-material kappa** (a define injected per material):

| Material | `STRAND_SPECAA_KAPPA` |
|---|---|
| facades, steel, cars, props | **0.18** |
| road (asphalt + puddles), highway concrete | **0.03** |
| canal water (if it goes through `injectCityLights`) | **0.03** |

The low kappa for road, concrete and water preserves the mirror-like wet reflections, which are a priority-1 visual.

**Injection-order requirement.** Every user must call `injectCityLights` **before** its own `normal_fragment_maps` replacement, as all current users do. Cover these through the shared injector:
- road, building, highway concrete, steel, car;
- `CityPropMeshes`, `InteriorBuilder`, `CityAtmosphere` (traffic / envkit);
- EffectsPool debris;
- DestructibleManager glass/doors.

`RoofMechKit` replaces `onBeforeCompile` without the injector, so add the helper there explicitly.

Exclusions and notes:
- **Not on** view-model materials or enemies.
- **Do not bump `customProgramCacheKey` strings.** Keys only need to be unique per session, and three tests assert current keys (`phase10d.test.ts:360`, `phase12a.test.ts:256`, `phase12b.test.ts:402`). The define change alters the compiled source anyway.
- Curved props get a little double widening (geometryRoughness plus kernel). That is acceptable.
- 12D-1a warm-up covers the new programs automatically.

**Gate S (shimmer).** Use a deterministic capture: both frames are rendered **in one JS task with every clock frozen**:
- `renderer` time;
- `city.uTime`;
- `setRealTime`;
- the game clock.

Film grain = 0 and `rainDrops` = 0 (KineticPostFX uniforms), bloom unchanged, 1280×720, read back from `renderer.domElement` via `toDataURL`.

Frame B moves the camera laterally by **0.35 px-equivalent at 10 m**: `dx = 0.35 · 2 · 10 · tan(fov/2) / 720`.

Metric: the mean |ΔL| (L = Rec.709 luma of the sRGB bytes) over a **surface-interior mask**. The mask excludes any pixel whose 3×3 neighbourhood luma range in frame A exceeds 40, which removes geometric edges and parallax.

Views:

| View | Location | Measured region |
|---|---|---|
| V1 | S1 spawn avenue, eye height | road crop between the curbs, lower 40 % |
| V2 | S4 metal facade at 25 m | facade crop |
| V3 | S3 interchange deck from a rooftop | whole masked frame |

Pass when, against `65aebc3` under the identical capture:
- shimmer falls **≥ 25 %** on V2 and V3 (metal / facades);
- shimmer falls **≥ 10 %** on V1;
- mean luma changes **≤ 4 %**;
- in V1, the wet streak and puddle mirror reflections are visually unchanged (include an A/B screenshot pair).

## 1b.2 The x = 0 centre seam and the under-deck smear (pre-existing)

**Repro:**
- S1, HIGH, 1280×720;
- camera `(0, 1.72, 0)`, rotation `(0, 0, 0)`, i.e. under the expressway at the crosswalk centre;
- reachable on foot (the only collider there is the ground slab).

What it looks like:
- a hard vertical line at the screen centre;
- the lower band is bright and streaky on the left and dark on the right;
- the sky band shows a hard edge.

**Metric:** `seam = Σ_rows|L(W/2) − L(W/2−1)| / mean(Σ_rows|L(W/2−1) − L(W/2−2)|, Σ_rows|L(W/2+1) − L(W/2)|)`.
- At x = 0: **2.49**.
- At x = 0.6: **0.96**.
- The lower band's left/right mean luma stays asymmetric even at x = 0.6 (35.8 vs 6.2).

**Director bisection:**
- No single post pass is responsible.
- Hiding `City` → 1.05.
- Hiding only **`ExpresswayBridgeConcrete`** (`mk(G.hw, this.hwConcreteMat, …)`, `CityBuilder.ts:~8951`) → 1.04.
- Its material is a plain `MeshStandardMaterial` with a normal map, `injectCityLights` and `injectVertexAo`.

Suspects, in order:
1. Near-coplanar hw faces at road level whose z-fight winner flips along a projected triangle edge. Candidates are the ramp foot `slopedPrism(… 0 → 0.02, {ground: true})` (`~4836`) and the pier footings (`~4814`). This would also match the 1–2 m smears.
2. Handedness flips of three's derivative TBN (no tangents) caused by `worldUvBox` UV orientation that mirrors across x = 0.
3. A world-x-relative `sign()` or division inside `injectCityLights`.

**Fix the root cause.** Moving the player or camera, hiding the mesh, and clamping post-FX are not acceptable fixes.

**Gate X:**
- `seam ≤ 1.3` at camera x ∈ {−0.001, 0, +0.001} in S1.
- The **projected world x = 0 line** shows no discontinuity at x = ±0.6. Probe along that line, not only the screen centre column.
- The lower-band left/right mean luma ratio is ≤ 1.5× at x = 0 and at x = ±0.6. If a real light source legitimately explains the asymmetry, name it in the report with a screenshot and keep the ratio ≤ 2.5×.
- The same probes on every expressway centre line in S2–S5, both along and across the line, also pass.

## 1b tests (`tests/phase12d1b.test.ts`)

- The TS port `specAARoughness(r, sumSqDeriv, kappa)`:
  - equals `r` at 0;
  - is monotonic;
  - is capped by kappa;
  - with kappa 0.03, `r = 0.13` stays below 0.45.
- If the seam root cause is geometric, add a geometry test, e.g. no pair of hw triangles that are coplanar within 0.005 m and overlapping.

**Files expected (~6):**
- `CityBuilder.ts`;
- `CityPropMeshes.ts`;
- `InteriorBuilder.ts`;
- `CityAtmosphere.ts`;
- `EffectsPool.ts`;
- `DestructibleManager.ts`;
- the test file.

**Commit title:** `Phase 12D-1b: geometric specular AA (per-material kappa, BRDF-only), x=0 expressway seam root-cause fix (+0 calls)`

---

# 12D-2 — Readability & polish backlog (prompt 3, after 1b passes audit)

Four small items plus the §2.0 revert. One lead implementation, about 7 files.

## 2.0 Revert the 12D-1b specular AA (director decision after the 12D-1b audit)

12D-1b Gate S failed, so §1b.1 is removed. §1b.2 (the seam / texture-tiling fix) **stays**.

**Evidence** from the 12D-1b report, two seeded runs:

| View | Before | After | Result |
|---|---|---|---|
| V1 road | 0.165–0.167 | 0.168 | ≈ 0 % (+1–2 %, noise) |
| V2 facade | 0.463–0.467 | 0.494–0.510 | +7–9 %, **worse**; mean luma −4.5…−5 % (gate ≤ 4 %) |
| V3 deck | 0.519 / 0.682 | 0.504 | noise |

Even with a larger kappa, uncapped, the reduction was only −8 % / −15 %. The residual shimmer comes from interior parallax, room lights, mullions and rain. The helper costs ALU on every city fragment for no measured benefit.

**Do §2.0 FIRST**, before the 2.1–2.4 edits.

§2.0 restores the `b25085e` shader state, so it does not count as a risky render-path change against the batch rule.

### Method

1. **`CityBuilder.ts`.** Reverse-apply every hunk of `git show 4964c73 -- strand-protocol/src/world/CityBuilder.ts` **except** the `ROAD_ATLAS_INSET_PX` import (line ~45) and the `atlasAttr` inset hunk. This removes:
   - the exports `SPEC_AA`, `specAARoughness`, `setSpecAAKappa`, `GLSL_SPEC_AA`, `GLSL_SPEC_AA_APPLY`, plus their docblock;
   - the `GLSL_SPEC_AA` inclusion and the `lights_physical_fragment` replacement in the injector;
   - the 4 `setSpecAAKappa(...)` calls and their comments;
   - in RoofMechKit: the `#include <common>` replacement goes back to exactly `'#include <common>\nvarying float vMechDuct;'`, the `lights_physical_fragment` replacement goes, and so does its comment;
   - in `strandCityLights`: the original signature `(P, N, V, albedo, rough, metal)`, the two gate expressions back on `rough`, and the `// 12D-1b: rough = …` comment removed.
2. **The other two files.** `git checkout b25085e -- src/world/CityPropMeshes.ts src/entities/DestructibleManager.ts`. This is exact, because the call site is their only 12D-1b change.
3. **Call sites.** All **4** become exactly `strandCityLights(vCityWorld, strandNw, strandV, diffuseColor.rgb, roughnessFactor, metalnessFactor)`:
   - `CityBuilder.ts` ×2: the injector apply ~1174 and the building wall-lights ~1856;
   - `CityPropMeshes.ts` ×1;
   - `DestructibleManager.ts` ×1.

   Change them **in the same edit** that removes `GLSL_SPEC_AA_APPLY`. `strandSpecR` is declared only there, and tsc / vite cannot catch a dangling reference.
4. **Do NOT:**
   - `git revert 4964c73`;
   - check out `CityBuilder.ts` or `ProceduralTextures.ts` from `b25085e`.
5. **No `customProgramCacheKey` bumps.**

### Must stay untouched

- **All of `ProceduralTextures.ts`** (zero §2.0 changes).
- **In `CityBuilder.ts`:** the `ROAD_ATLAS_INSET_PX` import and the `atlasAttr` inset line.

### Tests (`tests/phase12d1b.test.ts`)

Delete:
- tests 1–4 (lines ~35–109);
- the line-9 import (`GLSL_SPEC_AA, GLSL_SPEC_AA_APPLY, SPEC_AA, specAARoughness`);
- the spec-AA half of the header comment.

Keep tests 5–6 and the `rng` / `section` / `CITY_SRC` / `TEX_SRC` helpers byte-identical.

Add one guard test:
- `CityBuilder.ts`, `CityPropMeshes.ts` and `DestructibleManager.ts` contain none of `strandSpecAA|strandSpecR|STRAND_SPECAA_KAPPA|setSpecAAKappa|GLSL_SPEC_AA|SPEC_AA|specAARoughness|gateRough`;
- the 6-argument call above appears 2 / 1 / 1 times in those files.

Add one shader-string test, using the existing phase10d pattern (`new CityBuilder(mockTextures())`, `onBeforeCompile` on a `THREE.ShaderLib.standard` copy):
- run `cityLightInjector`, plus `onBeforeCompile` of `roadMat`, `buildingMat` and `roofMech.material` (private fields via cast);
- each fragment string has no `strandSpecAA|strandSpecR|STRAND_SPECAA_KAPPA`;
- each still contains `#include <lights_physical_fragment>`;
- none of the road, water, highway-concrete or concrete materials has `defines.STRAND_SPECAA_KAPPA`.

### Gate (2.0)

1. **Diff check, right after §2.0 and before 2.1–2.4:**
   - `git diff b25085e -- src/world/CityPropMeshes.ts src/entities/DestructibleManager.ts` is empty;
   - `git diff b25085e -- src/world/CityBuilder.ts` shows only the import and `atlasAttr` hunks.
2. **Render check.** Take a frozen-clock, same-pose S1 spawn frame of that tree. It must match a scratch build of `b25085e` + 4964c73's `ProceduralTextures.ts` + its `atlasAttr` hunk, with mean |Δ| < 0.5. Show the A/B pair.
3. **Build, tests, Gate W.** Build and tests pass, and 12D-1a Gate W is still 0 (S1, S4 HIGH).

This brings 12D-2 to **five** items (2.0–2.4), still within the batch rule.


## 2.1 Heading tape legibility (12C follow-up, `index.html`)

**Window height.** Grow `.vz-tape-window` and `#vz-tape` from 22 px to **26 px**. Shift `.vz-caret` to `top: 27px` and the tape frame SVG to match, so taller ticks and glow are not clipped.

**Cardinals** (`.vz-tick.maj b`):
- `font-size: 12px; font-weight: 700; color: var(--vz-hi); text-shadow: var(--vz-glow);`
- The label stays centred on its tick (`left: 1px`).

**Numerals** (`.vz-tick b.n`): `font-size: 9px; color: var(--vz-core); opacity: 0.85;`.

**Major ticks** (`.vz-tick.maj`): 12 px tall, 2 px wide, with `margin-left: -0.5px`.

**Glass:** `.vz-tape-window` gets a static `background: var(--vz-glass), var(--vz-scan);`. The phase12c CSS tests ban only *transitions* of `background`, so this passes.

**Gate:** in G8-style crops at 1280×720 and 1600×900, `N` / `E` / `SW` are readable over the brightest sky in S3 and S4.

## 2.2 Mega-billboard luminance soft-knee (S3 lime blowout)

In `createMegaBillboards`, after `vec3 c = t * vMega.x * uBoost * scan * rain + t * shimmer;`, add the following. `c` is linear and pre-tonemap here; ACES runs in OutputPass.

```glsl
float L = dot(c, vec3(0.2126, 0.7152, 0.0722));
if (L > MEGA_KNEE_K) { float Lc = MEGA_KNEE_K + (L - MEGA_KNEE_K) / (1.0 + (L - MEGA_KNEE_K) / (MEGA_KNEE_M - MEGA_KNEE_K)); c *= Lc / L; }
```

**Constants.** Export `MEGA_KNEE_K` and `MEGA_KNEE_M` from TS and interpolate them into the shader. Tune within these ranges:
- `K ∈ [0.60, 0.85]`, starting at 0.70;
- `M ∈ [1.00, 1.40]`, starting at 1.15;
- `M` should sit near `RENDER.BLOOM_THRESHOLD` (0.92). With `vMega.x` at 1.15–1.55, lime/yellow L ≈ 0.9–1.7 is what feeds the bloom.

Red/magenta/blue ads (L ≤ 0.55) are untouched. This is a ShaderMaterial, so do not add a cache key; the source change already recompiles it.

**Gate L:**
- Frame the S3 and S4 mega billboard showing the lime/yellow ad from 30 m.
- The fraction of clipped pixels (sRGB luma ≥ 250, **post-bloom final frame**) inside the billboard's screen rectangle falls **≥ 50 %** against `65aebc3`.
- A red/magenta ad changes its mean luma by **≤ 6 %**.
- Wet-road billboard ribbons are visually unaffected.

**Test:** C¹ continuity at L = K, and the asymptote < M.

**Director decision during 12D-2 (supersedes the §2.2 knee and Gate L above):**
- The plain luma knee could not meet Gate L: the white title glyphs on every ad sit above K, so red/magenta ads dropped −6…−34 %. Also, at 30 m the lime ad barely clips at all.
- **Knee.** Weight the knee by the saturation of the un-kneed colour, so white glyphs are left alone:
  `c *= mix(1.0, Lc / L, smoothstep(MEGA_KNEE_SAT_LO, MEGA_KNEE_SAT_HI, sat))`.
  - Tuning: K ∈ [0.60, 0.85], M ∈ [1.00, 1.40], SAT_LO/HI within ±0.1 of 0.25 / 0.6.
  - Shipped: K 0.80, M 1.30, SAT 0.15 / 0.50.
- **Revised Gate L** (all against 4964c73):
  - **Lime/yellow:** 15 m with the rank-A neon boost. Clipped pixels must fall ≥ 50 %, counting only pixels whose un-kneed colour has sat ≥ 0.25. Report the all-pixel reduction too.
  - **Red/magenta/pink:** at 15 m and 30 m, mean luma changes ≤ 6 %.
  - **Lime at 30 m:** no regression.
- **Fallback:** if the experiment failed, ship the plain K0.85/M1.40 knee. Never K0.85/M1.20.

## 2.3 Debris scales with the prop (11B follow-up, `DestructibleManager.spawnPropDebris`)

Destructible half-extents come from `PROP_DEFS` (`CityProps.ts:~132-144`). Vending machines and dumpsters are **not** destructible.

**Scaling.** Compute `s = clamp(cbrt(8·hx·hy·hz) / 0.55, 1.0, 1.8)` and multiply the regular chunks' `_chunk.sx/sy/sz` by `s`.

**Slabs.** If `max(hx, hy, hz) > 0.30`, the **first two** chunks become slabs. This qualifies DRUMS, PALLETS and BOXES.
- Size them on **the two largest of (2hx, 2hy, 2hz)** at 0.45–0.7× each, **clamped so every slab half-extent is ≤ 0.30 m**. Use the profile thickness on the third axis. `s` does **not** multiply slabs.
- They keep the profile colour and surface.

**Speed before landing.** Scale `_lv` by ×0.6 **before** calling `landShard`, because `landShard` plans the flight from `_lv`.

**Wall and floor margins.**
- For slabs, the wall-cap margin becomes `0.25 + slabHalfMax`.
- Probe the rest floor at the slab's 4 footprint corners. If any two corners differ by more than 0.02 m (curb overhang), shrink the slab to the profile's regular size.

**Unchanged:**
- the total `pDebris[i]`;
- `DEBRIS.CAP` (200);
- the dissolve timing.

**Gate D:**
- Use the 11B harness: DRUMS and BOXES in S4, PALLETS in S1, at t = 0.12 s and t = 1.75 s.
- Slabs must be visible, resting flat, and not penetrating walls or floors by more than 0.02 m. Check numerically against the debris pool's resting positions and the colliders.

## 2.4 Pistol empty-magazine stub (12B follow-up)

`ViewModelRenderer.ts`: `PISTOL_EMPTY_BAR_STUB` changes from 0.22 to **0.28**. At 0.30 it would be identical to `PISTOL_BAR_AMBER_FRAC`. Add a test asserting `0 < STUB < PISTOL_BAR_AMBER_FRAC`.

## 12D-2 gate

- Build, test and draw calls (S4 HIGH identical to 12D-1b).
- The screenshots for gates L and D, plus the tape crops.
- An auditor pass.

**Files (~7):**
- `index.html`;
- `CityBuilder.ts`;
- `DestructibleManager.ts`;
- `CityPropMeshes.ts`;
- `ViewModelRenderer.ts`;
- `tests/phase12d1b.test.ts`;
- `tests/phase12d2.test.ts`.

**Commit title:** `Phase 12D-2: revert 12D-1b spec AA, legible heading tape, billboard luminance soft-knee, prop-scaled debris slabs, pistol empty stub 0.28 (+0 calls)`
