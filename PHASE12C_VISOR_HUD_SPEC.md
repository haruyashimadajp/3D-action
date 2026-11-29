# PHASE 12C — Helmet-Visor HUD ("VISOR//OS")

Inserted before Phase 13A. **DOM / CSS / SVG only: +0 WebGL draw calls, +0 render passes, zero new per-frame heap allocations, input path untouched.**

Goal: the whole HUD should read as a **light-cyan digital projection on the inside of a curved helmet visor**. Peripheral panels sit on tilted "glass" planes that wrap around the player's head.

Situational read-outs (HP, speed, ammo, flow) are **not always on**. Each one **slides in from its screen side when its value changes** and **slides back out after a quiet period**.

Out of scope:
- the sniper scope overlay (Phase 13);
- any WebGL / post-FX change;
- any gameplay rule change.

Reference prototype (director): CSS injected on `25a5e59`, S1 HIGH, at 1600×900 and 1280×720.
- Corner pods use `rotateY(+24deg)` on the left and `rotateY(−24deg)` on the right.
- They use `rotateX(−8deg)` on the top and `rotateX(+8deg)` on the bottom.
- `#hud` has `perspective: 1000px`, and each pod's transform origin is on its outer screen corner.
- This produced the intended wrap, with outer edges taller than inner edges. It is the baseline for §12C-2.

Adversarial review: done (director's research subagent; 6 MUST and 12 SHOULD findings folded into this text).

---

## 12C-0 Non-negotiable constraints

### 1. No change to the input / render path

- `src/main.ts` keeps the late `input.consumeLook()` sync exactly as it is.
- `renderer.render()` ordering and `KineticPostFX` are untouched.
- No WebGL objects are added.

### 2. Compositor-only animation

Inside `#hud`, only `transform` and `opacity` may be transitioned or animated.

Forbidden anywhere inside `#hud`:
- transitions or keyframes on `width`, `height`, `left`, `top`, `right`, `bottom`, `margin`, `padding`, `font-size`, `box-shadow`, `filter`, `clip-path`, `background`, or `all`;
- `backdrop-filter`;
- `mix-blend-mode`;
- `filter: blur(...)`.

The existing `filter: drop-shadow(...)` on the reticle SVG strokes may stay. Do not add any new `filter`.

Existing violations that would now sit inside `will-change` slides must be converted (worker A):

- **`#hp.regen .bar` `regenpulse`** (animates `box-shadow`).
  - Add a static `#hp .bar::after { position: absolute; inset: -3px; pointer-events: none; box-shadow: 0 0 10px rgba(0, 240, 255, 0.75); opacity: 0; }`.
  - Add `#hp.regen .bar::after { animation: regenpulse 0.6s ease-in-out infinite; }`.
  - Change the `regenpulse` keyframes to **opacity only** (1 → 0.3 → 1).
  - Remove the old `box-shadow` / `animation` from `#hp.regen .bar`.
- **`#dock .slot { transition: all 0.1s }`** (animates `font-size`, which triggers layout).
  - Change it to `transition: color 0.1s, opacity 0.1s; display: inline-block; transform-origin: 50% 100%;`.
  - `.slot.active` keeps `font-size: 10px` and uses `transform: scale(1.2)` instead of `font-size: 12px`.
- **`#alert-tag`**: `transition: color 0.2s, background 0.2s` → `transition: color 0.2s`.
- **`#flow-rank.pop`**: becomes `.pop-a` / `.pop-b` (see 3).

### 3. No forced synchronous layout in per-frame code

Banned in `HudManager.update`, `updateFlow`, `drawRadar` and everything they call:
- `offsetWidth`, `offsetHeight`;
- `getBoundingClientRect`, `getComputedStyle`;
- `scrollWidth`, and anything similar.

**Remove** the existing `void this.flowRankEl.offsetWidth` in `updateFlow`.

Restart one-shot keyframes with the a/b rule:
- define **two distinct `@keyframes` names with identical frames**, e.g. `rankpopA` / `rankpopB`;
- `.pop-a` uses `rankpopA` and `.pop-b` uses `rankpopB`;
- JS removes one class and adds the other.

Swapping classes that share one keyframes name does **not** restart the animation.

### 4. Zero per-frame allocations in the new code

Every new per-frame `style.transform` / `className` / `classList` write is guarded by `changed()`. Its string comes from a module-scope table built once (§12C-4, §12C-5) or is a constant literal.

The new code may not use, in the per-frame path:
- template strings;
- `toFixed`;
- closures;
- arrays.

Pre-existing per-frame allocations in `HudManager.update` (speed/alt `toFixed`, dasharray templates) are out of scope. The new-code-only grep does not clear them.

### 5. Bounded compositor layers

At most **11** new elements carry a 3D transform or `will-change`:
- 4 pods;
- 5 slides;
- `#vz-heading` (rotateX);
- `#vz-tape`.

`svg#vz-frame` is static and has no transform. `will-change: transform, opacity` goes **only** on `.vz-slide` and `#vz-tape`.

### 6. Readability is gameplay

The visor recolour is cyan-monochrome, **except for the following rules. Worker A must not change these colours:**

- **Threat and combat arcs:**
  - damage arcs `.dmg`;
  - lock telegraphs `.warn`;
  - awareness arcs `.aware`, `.aware.det`, `.aware.cbt`.
- **Critical and low states:**
  - `#hp.critical *`;
  - `#hp-regen.reset *`;
  - `#ammo-num.low`.
- **Hit feedback:**
  - every `#hitmarker.head`, `.kill`, `.headkill`, `.shield`, `.part`, `.armor`, `.wing` variant;
  - tracking diamonds `.trk*`;
  - grapple anchor `#xh-anchor*`.
- **Reticle arcs:**
  - `.arc.switch`, `.arc.low`, `.arc.active`;
  - `.arc.denied` / `.track.denied`.
- **Prompts and alerts:**
  - `#hud-event`;
  - `#interact-prompt` (plus `.breach`);
  - `#hud-alert`;
  - `#alert-tag.st-ALERT`, `.st-DETECTED`, `.st-COMBAT`;
  - `#sector-hud.open`;
  - `#dock .slot.pending`.
- **Boss:** all of `#boss-hud` (`#boss-name`, `.p2`, `#boss-fill`, wings, `#boss-down`).
- **Flow and overlays:**
  - `#flow-rank.r3`–`.r6`;
  - `#flow-log div.skill` / `.evade`;
  - `#banner .loop`;
  - `#buff-*`;
  - `#evade`;
  - `#eliminated`.

### 7. 100 % English, ASCII-only new labels

No new non-ASCII glyphs (e.g. U+25BC). Carets are CSS triangles or SVG paths.

---

## 12C-1 Visor palette & typography (`index.html` CSS, worker A)

Tokens on `#hud`:

```
--vz-core:  #7ff4ff;                   /* primary line / label colour   */
--vz-hi:    #e6feff;                   /* numerals, active slot         */
--vz-dim:   rgba(127, 244, 255, 0.55); /* secondary labels              */
--vz-faint: rgba(127, 244, 255, 0.16); /* tracks, minor ticks, rim      */
--vz-line:  rgba(127, 244, 255, 0.50); /* panel frame stroke            */
--vz-glass: linear-gradient(180deg, rgba(10, 40, 60, 0.38), rgba(4, 16, 28, 0.22));
--vz-scan:  repeating-linear-gradient(0deg, rgba(127, 244, 255, 0.06) 0 1px, transparent 1px 3px);
--vz-glow:  0 0 8px rgba(0, 240, 255, 0.70);
```

Recolour targets:

- **Labels:**
  - `#hp .label`, `#spd`, `#ammo-name`, `#flow-pts`, `#dock .slot` (inactive) and `#dock .sep` → `--vz-dim`.
  - `#sector-hud` (non-open) and `#alert-tag.st-UNAWARE` → `--vz-core`.
- **Numerals:**
  - `#hp-num`, `#spd-num`, `#ammo-num` (non-low) and `#dock .slot.active` → `--vz-hi` with `text-shadow: var(--vz-glow)`.
  - The big numerals `#hp-num`, `#ammo-num` and `#spd-num` use `font-family: var(--hud-font); font-weight: 700; font-style: italic; font-variant-numeric: tabular-nums;`.
- **Bars:**
  - `#hp-fill` (non-critical) → `linear-gradient(90deg, #39e6ff, #b8fbff)`.
  - `#hp .bar` → border `--vz-line`, background `rgba(4, 20, 32, 0.6)`.
  - `#flow-fill` → `--vz-hi`.
- **Flow rank:** `#flow-rank` default, `.r1` and `.r2` → cyan (`--vz-core` / `--vz-hi` with glow). `.r3`–`.r6` are unchanged.
- **Reticle:**
  - `#xh .ret` stroke → `#c9fbff`; keep the 1 px dark drop-shadow.
  - `#xh-dot` → `#e6feff`; keep the black border.
  - `#hitmarker.body line` → `#e6feff`.
- **Radar** (lead, `HudManager.drawRadar`):
  - backdrop `rgba(5, 7, 14, 0.72)` → `rgba(4, 18, 30, 0.62)`;
  - rings are already cyan;
  - blips are unchanged.

---

## 12C-2 Curved visor geometry — four corner pods

### DOM (index.html, worker A)

All existing element IDs are kept; they only move.

```
#hud                                   (perspective: 1000px; perspective-origin: 50% 50%)
  svg#vz-frame                         (static visor rim, §12C-6)
  div#vz-heading                       (heading tape, §12C-5)
  div.vz-pod.tl#vz-pod-tl
    div.vz-slide.vz-fixed#vz-radar     > canvas#radar-canvas
  div.vz-pod.tr#vz-pod-tr
    div.vz-slide.vz-r#vz-flow          > div#flow (unchanged inner markup)
  div.vz-pod.bl#vz-pod-bl
    div.vz-slide.vz-l#vz-motion        > div#spd
    div.vz-slide.vz-l#vz-vitals        > div#hp
  div.vz-pod.br#vz-pod-br
    div.vz-slide.vz-r#vz-arms          > div#dock
  (everything else stays where it is: #xh, #xh-dot, #xh-range, #aim-hp, #evade, #interact-prompt,
   #hud-event, #hud-alert, #buffs, #trk-layer, #sector-hud, #banner, #boss-hud, #xh-anchor)
```

Remove the 5B-5 `.visor` strips (`#visor-l`, `#visor-r` and their CSS); §12C-6 replaces them.

Pod children changes:
- `#hp`, `#spd`, `#dock`, `#flow` and `#radar-canvas` become `position: relative` with no `left/right/top/bottom`.
- `#hp` and `#flow` become `width: auto`, so they fill the slide's content box.
- `#radar-canvas { display: block; }`.
- Remove the `perspective(900px) rotateY(±5deg)` transforms on `#hp`, `#spd` and `#dock`.
- Remove the 1500 px media-query `scale` on `#hp`, `#spd`, `#dock` and `#flow`.

### Pod transforms (CSS, worker A)

```
#hud { perspective: 1000px; perspective-origin: 50% 50%; --vz-yaw: 24deg; --vz-pitch: 8deg; --vz-s: 1; }
.vz-pod     { position: absolute; display: flex; flex-direction: column; gap: 8px; scale: var(--vz-s); }
.vz-pod.tl  { left: 28px;  top: 24px;    transform-origin: 0 0;       align-items: flex-start;
              transform: rotateY(var(--vz-yaw)) rotateX(calc(-1 * var(--vz-pitch))); }
.vz-pod.tr  { right: 28px; top: 24px;    transform-origin: 100% 0;    align-items: flex-end;
              transform: rotateY(calc(-1 * var(--vz-yaw))) rotateX(calc(-1 * var(--vz-pitch))); }
.vz-pod.bl  { left: 28px;  bottom: 24px; transform-origin: 0 100%;    align-items: flex-start;
              transform: rotateY(var(--vz-yaw)) rotateX(var(--vz-pitch)); }
.vz-pod.br  { right: 28px; bottom: 24px; transform-origin: 100% 100%; align-items: flex-end;
              transform: rotateY(calc(-1 * var(--vz-yaw))) rotateX(var(--vz-pitch)); }
@media (max-width: 1500px) { #hud { --vz-s: 0.84; } }
@media (max-width: 1100px) { #hud { --vz-s: 0.72; --vz-yaw: 20deg; } }
```

Sign convention (verified in the prototype and by the reviewer): with the origin on the outer corner, these rotations push the **inner** edge away from the viewer. The **outer edges render taller**. Do not invert any sign.

The pods are static: their `transform` never changes at runtime. All motion happens on the `.vz-slide` children, so slides travel **along the tilted glass plane**.

### Slide panels ("glass", worker A)

```
.vz-slide { position: relative; padding: 10px 14px; border: 1px solid var(--vz-line);
            background: var(--vz-glass), var(--vz-scan);
            clip-path: polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px);
            box-shadow: inset 0 0 18px rgba(0, 240, 255, 0.16);
            will-change: transform, opacity; }
.vz-slide.vz-r { clip-path: polygon(0 0, calc(100% - 12px) 0, 100% 12px, 100% 100%, 12px 100%, 0 calc(100% - 12px)); }
```

`clip-path` and `box-shadow` are static and never transitioned.

**Widths** at `--vz-s: 1`:
- `#vz-vitals`: 270 px.
- `#vz-motion`: auto (single line).
- `#vz-arms`: min 300 px.
- `#vz-flow`: 250 px, with `padding-top: 14px; padding-right: 20px`. This keeps the 64 px rank glyph, its glow and its pop scale inside the chamfer.
- `#vz-radar`: the 136 px canvas plus padding; keep `border-radius: 50%` on the canvas.

**Chamfer edges and corner bracket.** The clip-path cuts the 1 px border along both chamfer diagonals, so each slide gets a static `::before` (`position: absolute; inset: 0; pointer-events: none; background-repeat: no-repeat;`) made of background layers only:

- **Chamfer diagonals** (`.vz-l` / `.vz-fixed`):
  - `linear-gradient(135deg, transparent 8px, var(--vz-line) 8px 9px, transparent 9px)` at `0 0`;
  - `linear-gradient(315deg, transparent 8px, var(--vz-line) 8px 9px, transparent 9px)` at `100% 100%`;
  - both with size `14px 14px`.
- **Mirrored diagonals** (`.vz-r`): use `225deg` at `100% 0` and `45deg` at `0 100%`.
- **10 px L bracket**, in `--vz-core`, 2 px thick. It sits on the **non-chamfered outer bottom corner**: bottom-left for `.vz-l` / `.vz-fixed`, bottom-right for `.vz-r`.
  - It is drawn as two solid layers, `linear-gradient(var(--vz-core), var(--vz-core))`, sized `10px 2px` and `2px 10px`.
  - Both are positioned at that corner.

Nothing in `::before` animates.

### Screen-share budget

Measure with the auditor's script: the sum of the **slides'** axis-aligned screen bounding boxes over the viewport. The heading tape is not counted.

- All pods shown: ≤ 9 % at 1600×900 and ≤ 10 % at 1280×720.
- Idle (contextual pods hidden): ≤ 3.5 %.
- No pod may be clipped by the viewport at 1280×720 or at 1920×1080.

---

## 12C-3 Contextual slide-in / slide-out

### `src/ui/VisorPresence.ts` (new, pure logic, worker B) — exact API

```ts
export const VISOR_POD_VITALS = 0; // #vz-vitals — HP / regen
export const VISOR_POD_MOTION = 1; // #vz-motion — speed / altitude
export const VISOR_POD_ARMS   = 2; // #vz-arms   — weapon dock / ammo
export const VISOR_POD_FLOW   = 3; // #vz-flow   — flow rank / log
export const VISOR_POD_COUNT  = 4;
/** Quiet hold before a pod slides out (s), indexed by pod id. */
export const VISOR_HOLD_S: readonly number[] = [2.5, 1.6, 3.0, 4.0];
/** Hold applied to every pod by wakeAll() (spawn / respawn / sector start). */
export const VISOR_BOOT_S = 3.0;
/** Boot flicker duration incl. the largest stagger (0.36 s + 0.18 s); the lead removes boot-a/b after it. */
export const VISOR_BOOT_ANIM_S = 0.56;

export class VisorPresence {
  readonly holdT: Float32Array;     // length VISOR_POD_COUNT, starts at 0
  shownMask: number;                // bit i ⇔ pod i shown; starts at 0
  wake(pod: number): void;          // holdT[pod] = max(holdT[pod], VISOR_HOLD_S[pod])
  wakeAll(holdS?: number): void;    // every holdT = max(holdT, holdS ?? VISOR_BOOT_S)
  step(dt: number, pinMask: number, playing: boolean, alive: boolean, autoHide: boolean): void;
  isShown(pod: number): boolean;
  reset(): void;                    // holdT = 0, shownMask = 0
}
```

`step` does the following for each pod `i`, in this order:
1. `if (pinned_i) holdT_i = VISOR_HOLD_S[i]`. This refills even when `!playing`.
2. `else if (playing) holdT_i = max(0, holdT_i − dt)`.
3. Visibility:
   - with `autoHide`: `shown_i = alive && (pinned_i || holdT_i > 0)`;
   - without `autoHide`: `shown_i = true`. This is the legacy always-on HUD, shown alive or dead.

`step` allocates nothing and is O(4).

### Triggers & pins (lead, in `HudManager.update` / `updateFlow` / `flowLog`)

Compare **quantized** values with the previous frame, so float noise never wakes a pod.

**VITALS**
- Wake when:
  - `Math.ceil(hp)` changes;
  - `critical` toggles;
  - `regenerating` toggles.
- Pin while `hp < maxHp`. This covers the 3.0 s regen wait, the regen itself and critical HP.
- On every HP **decrease**, the lead toggles `hit-a` ⇄ `hit-b` on **`#vz-vitals`**.
- Worker A CSS for that flash:
  - `#vz-vitals::after { content: ''; position: absolute; inset: 0; pointer-events: none; border: 1px solid #ff1e42; box-shadow: inset 0 0 14px rgba(255, 30, 66, 0.55); opacity: 0; }`;
  - `#vz-vitals.hit-a::after { animation: vzhitA 0.18s linear; }`;
  - `#vz-vitals.hit-b::after { animation: vzhitB 0.18s linear; }`;
  - `vzhitA` and `vzhitB` have identical opacity frames, 1 → 0.

**MOTION**
- Wake when `ropeAttached` toggles.
- Pin while `speed ≥ 12 m/s` or `ropeAttached`.

**ARMS**
- Wake when any of these change:
  - `ammo`;
  - `magazine`;
  - `slot`;
  - `pendingSlot`;
  - `grappleCooldown > 0` (as a boolean).
- Also wake when `reloadProgress` or `switchProgress` crosses from `< 0` to `≥ 0`.
- Pin while any of these hold:
  - `switchProgress ≥ 0` or `reloadProgress ≥ 0`;
  - `zoom > 0.05`;
  - a gun is held and ammo is low (the existing `low` rule);
  - `slot === 'GRAPPLE'` and `grappleCooldown > 0`.

**FLOW**
- Wake when:
  - `flowLog()` is called;
  - `rankIndex` changes;
  - `Math.floor(points)` **increases**. Decay never wakes it.
- No pin.

**Always on (not contextual):**
- `#vz-radar` (TL);
- `#vz-heading`;
- `#sector-hud`;
- `#boss-hud` (while the boss is visible);
- the whole centre cluster.

**Calm (7B-8), worker A.** In **both** calm rules (the `transition` rule and the `#hud.calm …` rule):
- replace `#radar-canvas` with `#vz-pod-tl`;
- add `#vz-heading`;
- remove `#hp`, `#spd`, `#dock` and `#flow`, because contextual pods hide instead of dimming.

`#radar-canvas` must not also be dimmed, or it gets 0.55 × 0.55.

Keep `#hud.radar-frozen #radar-canvas { opacity: 0.22; filter: grayscale(0.85); … }` **verbatim**: `tests/phase10b2.test.ts` regex-matches it.

**Boot**
- `HudManager.visorBoot()` runs `presence.wakeAll()` and adds `boot-a` (or `boot-b`, by the a/b rule, if a boot class is still on) to all 5 slides.
- Worker A staggers the flicker with **`animation-delay`**:
  - `#vz-radar` 0 ms;
  - `#vz-vitals` 0 ms;
  - `#vz-motion` 60 ms;
  - `#vz-arms` 120 ms;
  - `#vz-flow` 180 ms.
- The lead removes the boot class once an accumulated `realDt` number field reaches `VISOR_BOOT_ANIM_S`. No `setTimeout` and no listeners.
- `main.ts` calls `this.hud.visorBoot()` in `spawnPlayer()`, **right next to `this.hud.resetRadar()` and before `if (!restartSector) return;`**. That covers deploy, death retry, sector transition and endless loop.

**Setting**
- New `SaveSettings.hudAutoHide: boolean`, default `true`.
- `sanitizeSave`: `typeof st.hudAutoHide === 'boolean' ? st.hudAutoHide : d.settings.hudAutoHide`.
- Worker A adds a settings row `#set-hudhide`, labelled `HUD AUTO-HIDE`, with `ON` / `OFF` buttons (`data-v="1"` / `"0"`), right after the `CENTER ANCHOR DOT` row.
- The lead binds it in `bindSettings` the same way as `set-hitstop`.

### HudFrame additions (lead; `main.ts` fills them every `updateHud`)

```ts
/** 12C: true only in state PLAYING (presence timers advance). */
playing: boolean;
/** 12C: player.isAlive. */
alive: boolean;
/** 12C: settings.hudAutoHide. */
autoHide: boolean;
```

### Slide CSS (worker A)

```
.vz-slide          { transform: translate3d(0, 0, 0); opacity: 1;
                     transition: transform 0.22s cubic-bezier(0.2, 0.9, 0.25, 1), opacity 0.14s linear; }
.vz-slide.vz-l.out { transform: translate3d(calc(-100% - 64px), 0, 0); opacity: 0;
                     transition: transform 0.38s cubic-bezier(0.55, 0, 0.85, 0.35), opacity 0.30s linear 0.08s; }
.vz-slide.vz-r.out { transform: translate3d(calc(100% + 64px), 0, 0); opacity: 0;
                     transition: transform 0.38s cubic-bezier(0.55, 0, 0.85, 0.35), opacity 0.30s linear 0.08s; }
.vz-slide.boot-a   { animation: vzbootA 0.36s steps(1, end) both; }
.vz-slide.boot-b   { animation: vzbootB 0.36s steps(1, end) both; }
@keyframes vzbootA { 0% {opacity:0} 20% {opacity:.8} 35% {opacity:.2} 55% {opacity:1} 70% {opacity:.5} 100% {opacity:1} }
@keyframes vzbootB { 0% {opacity:0} 20% {opacity:.8} 35% {opacity:.2} 55% {opacity:1} 70% {opacity:.5} 100% {opacity:1} }
```

- `HudManager` toggles `.out` through `changed()` when `isShown` flips.
- While a boot class runs, its animated opacity overrides the transition opacity, and the slide-in `transform` transition still runs.
- `#hud` is already `pointer-events: none`.

---

## 12C-4 Layout-free bars

These fills currently write `style.width` (string allocation plus layout). They become `transform: scaleX(k)`:

- `#hp-fill`
- `#hp-regen-fill`
- `#flow-fill`
- `#flow-delay`
- `#boss-fill`

**Worker A (CSS):**
- Set `width: 100%` on **all five** fills. Today `#hp-regen-fill`, `#flow-fill` and `#flow-delay` are `width: 0`, and `scaleX` on a zero-width box draws nothing.
- Give `#hp-regen-fill`, `#flow-fill` and `#flow-delay` an initial `transform: scaleX(0)`.
- Set the origins:
  - `#hp-fill`, `#hp-regen-fill`, `#boss-fill` → `transform-origin: 0 50%`;
  - `#flow-fill`, `#flow-delay` → `transform-origin: 100% 50%`.
- On `#hp-fill`, replace `transition: width 0.08s linear` with `transition: transform 0.08s linear`.

**Lead (`HudManager.ts`):**

```ts
/** 'scaleX(0.000)' … 'scaleX(1.000)' in 0.005 steps, built once at module load. */
const SCALE_X_STR: readonly string[] = Array.from({ length: 201 }, (_, i) => `scaleX(${(i / 200).toFixed(3)})`);
// per bar, per frame:
const i = Math.round(clamp(frac, 0, 1) * 200);   // the clamp is mandatory: out of range would write undefined
if (this.changed(key, i)) el.style.transform = SCALE_X_STR[i];
```

Re-key the existing quantizers to this index. Today flow progress/delay and HP/boss use %, 0.5 % and 0.1 % keys.

---

## 12C-5 Heading tape (top centre)

### Markup / CSS (worker A)

```
div#vz-heading                (position: absolute; left: 50%; top: 12px; width: 440px; height: 30px;
                               transform: translateX(-50%) rotateX(-10deg); transform-origin: 50% 0;)
  div.vz-tape-window          (position: relative; overflow: hidden; width: 440px; height: 22px;
                               mask-image: linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent);
                               -webkit-mask-image: (same))
    div#vz-tape               (position: absolute; left: 0; top: 0; width: 2160px; height: 22px;
                               will-change: transform; transform: translate3d(-140px, 0, 0))
  div.vz-caret                (static centre caret: 6 px CSS border triangle in --vz-hi pointing down, under the window — no glyph)
  svg.vz-tape-frame           (static frame; bottom edge a shallow arc, sagitta 4 px; stroke --vz-line, non-scaling)
```

Tick styles:
- `.vz-tick` is a 1 px × 6 px line in `--vz-dim`, absolutely positioned at the bottom of the strip.
- `.vz-tick.maj` is 10 px tall in `--vz-core`.
- `.vz-tick b` is the label above the tick: 9 px, `--vz-core`, centred with `translateX(-50%)`.
- `.vz-tick b.n` is 8 px, `--vz-dim`.

Layout moves:
- `#sector-hud`: `top: 20px` → `top: 50px`.
- `#boss-hud`: `top: 46px` → `top: 76px`.

### Ticks (lead, built once in the `HudManager` constructor)

- The strip covers degrees **−90 … 450** at **4 px/deg**. Degree `d` sits at `x = (d + 90) * 4`.
- For every `d ≡ 0 (mod 15)` in `[−90, 450]`, append `<i class="vz-tick" style="left:Xpx">`.
- Labels use the normalised degree `((d % 360) + 360) % 360`:
  - for `d ≡ 0 (mod 45)`: class `maj` plus a `<b>` label — 0 `N`, 45 `NE`, 90 `E`, 135 `SE`, 180 `S`, 225 `SW`, 270 `W`, 315 `NW`;
  - other ticks: `<b class="n">` with the 3-digit degree, e.g. `015`.

### Heading math (worker B, in `VisorPresence.ts`)

```ts
/** Compass heading (deg, clockwise, 0 = world −Z = N) from PlayerController.yaw (rad; 0 looks −Z; fwd = (−sin yaw, 0, −cos yaw)). */
export function headingFromYaw(yaw: number): number;      // ((−yaw·180/π) % 360 + 360) % 360, result in [0, 360)
export const HEADING_STEPS = 720;                         // 0.5° quantisation
/** translate3d strings for heading index k (h = k·0.5°): x = 220 − (h + 90)·4 = −140 − 2k. */
export const HEADING_TX: readonly string[];               // length 720, `translate3d(${x}px, 0, 0)`
export function headingIndex(headingDeg: number): number; // Math.round(h·2) % 720
```

`HudManager.update` writes `tape.style.transform = HEADING_TX[k]` only inside `if (this.changed('hdg', k))`. The visible range `[h − 55°, h + 55°]` always lies inside the strip's `[−90°, 450°]`.

---

## 12C-6 Static visor rim (`svg#vz-frame`, worker A)

**Element:**
- `position: absolute; inset: 0; width: 100%; height: 100%;`
- `viewBox="0 0 1600 900"`, `preserveAspectRatio="none"`.
- Every stroke: `vector-effect: non-scaling-stroke`, `fill: none`, 1 px, `var(--vz-faint)`.

**Left rim:** `M 18 150 Q 4 450 18 750`.
- 31 minor ticks every 20 units along y, 6 units long.
- 7 major ticks every 100 units, 12 units long, in `--vz-dim`.
- These replace the old `.visor` scales.

**Right rim:** the mirror image (`x → 1600 − x`).

**Corner sweeps:** four short arcs in the extreme corners, **outside the pods**.
- Top-left is `M 0 120 Q 4 4 120 0`, plus its three mirrors.
- Opacity 0.5.

**Behaviour:** fully static. No class toggles, and no JS touches it.

---

## 12C-7 Tests (`tests/phase12c.test.ts`, worker B) — all must pass with `npm test`

Use ε = 0.02 s and single large steps for timing checks, because `holdT` is a `Float32Array`. Tests 9–10 depend on the lead's and worker A's files, so they pass only after integration. That is expected.

1. **Basics:**
   - a new instance has `shownMask === 0`;
   - `wake(ARMS)` + `step(0.016, 0, true, true, true)` → ARMS is shown;
   - after a further `step(VISOR_HOLD_S[ARMS], 0, true, true, true)` → ARMS is hidden.
2. **Pin refill:**
   - pin VITALS for one `step(10, 1, …)`, then unpin;
   - after `step(VISOR_HOLD_S[VITALS] − ε, 0, …)` it is shown;
   - after a further `step(2ε, 0, …)` it is hidden.
3. **Freeze:** `wake(FLOW)`, then `step(100, 0, false, true, true)` → FLOW is still shown and `holdT[FLOW]` is unchanged.
4. **Death:** `wakeAll()`, then `step(0.016, 0b1111, true, false, true)` → `shownMask === 0`.
5. **AutoHide off:** `step(0.016, 0, true, false, false)` → `shownMask === 0b1111`.
6. **wakeAll:**
   - after `step(VISOR_BOOT_S − ε, 0, true, true, true)` all pods are shown;
   - after a further `step(2ε, …)` none are shown.
7. **Heading:**
   - `headingFromYaw(0) === 0`;
   - `headingFromYaw(−π/2) ≈ 90`, i.e. turning right is east;
   - `headingFromYaw(π/2) ≈ 270`;
   - `headingFromYaw(4π)` is in `[0, 360)` and ≈ 0;
   - `headingIndex(359.9) === 0`;
   - `HEADING_TX.length === 720`;
   - `HEADING_TX[0] === 'translate3d(-140px, 0, 0)'`;
   - `HEADING_TX[180] === 'translate3d(-500px, 0, 0)'`.
8. **Stability:**
   - two lookups of `HEADING_TX[headingIndex(h)]` are `===`;
   - 10 000 `step` calls with random inputs keep every `holdT` in `[0, max(VISOR_HOLD_S, VISOR_BOOT_S)]`.
9. **Settings:**
   - `defaultSave().settings.hudAutoHide === true`;
   - `sanitizeSave({ settings: { hudAutoHide: 'x' } })` gives `true`;
   - an explicit `false` is preserved.
10. **index.html contract** (read the file as text):
    - **IDs present:** `vz-frame`, `vz-heading`, `vz-tape`, `vz-pod-tl`, `vz-pod-tr`, `vz-pod-bl`, `vz-pod-br`, `vz-radar`, `vz-flow`, `vz-motion`, `vz-vitals`, `vz-arms`, `set-hudhide`.
    - **IDs absent:** `visor-l`, `visor-r`.
    - **Nesting**, for each pair (`vz-radar`→`radar-canvas`, `vz-flow`→`flow`, `vz-motion`→`spd`, `vz-vitals`→`hp`, `vz-arms`→`dock`):
      - let `a = html.indexOf('>', html.indexOf('id="<slide>"'))`;
      - let `b` be the smallest index > `a` of `class="vz-slide`, `class="vz-pod` or `id="eliminated"`;
      - assert `id="<child>"` occurs in `(a, b)`.
    - **CSS:**
      - take the `<style>` text, strip `/* … */` comments, and remove the `@media … {` wrapper and its matching `}` so nested rules are flattened;
      - match rules with `/([^{}]+)\{([^{}]*)\}/g`;
      - for every rule whose selector contains `#hud`, `.vz-` or `#vz-`, the body contains none of `backdrop-filter`, `mix-blend-mode`, `blur(`;
      - for rules whose selector contains `.vz-` or `#vz-`, every `transition:` / `transition-property:` value contains none of these whole words: `width`, `height`, `left`, `top`, `right`, `bottom`, `margin`, `padding`, `font-size`, `box-shadow`, `filter`, `clip-path`, `background`, `all`. `transition-delay` is allowed.
    - **Text:** the substring from `<div id="hud">` to `<div id="eliminated">` contains no character matching `/[\u3040-\u30ff\u3400-\u9fff]/`, and none of the four arrow glyphs U+25BC, U+25B2, U+25C0, U+25B6.

---

## 12C-8 Verification gate (Claude before commit; the auditor repeats it)

1. `npm run build` and `npm test` pass at 100 %.
2. **Draw calls:** the Sector 4 HIGH spawn-preview and active-combat counts are **identical** to `25a5e59`.
3. **Greps:**
   - zero `offsetWidth`, `getBoundingClientRect` and `getComputedStyle` in `HudManager.ts`;
   - `git diff` shows no hunk touching the `input.consumeLook` call sites in `main.ts`;
   - no template literal or `toFixed` in the new per-frame paths (presence, heading, bars, boot, hit, pop).
4. **Real SwiftShader screenshots**, at 1600×900 **and** 1280×720, with `?sector=1&quality=HIGH&debug=1`.
   - **Capture method.** The HUD is DOM, so `renderer.domElement.toDataURL()` does **not** contain it.
     - Capture with `page.screenshot()` (full viewport) and do **not** hide `#hud`.
     - Hide `#title`, `#loading` and `#debug-stats`; the last one overlaps the TL pod.
   - **Driving the frame.**
     - Freeze rAF and set `app.state = 'PLAYING'`, so `f.playing` is true.
     - Then call `app.hud.setVisible(true)`, `app.updateHud(dt)` and `app.renderer.render()`.
     - Use `page.waitForTimeout` to let CSS transitions finish.
   - **G1 boot:** all pods are shown.
     - In every corner the outer edges are visibly taller than the inner edges.
     - Nothing is clipped, all text is legible, and the palette is cyan.
   - **G2 idle:** full HP, no input, 6 s of `updateHud` steps.
     - Only the radar pod, the heading tape, the sector line and the reticle are visible.
     - Contextual pods are fully out, with no ghost.
   - **G3 mid-slide:** 100 ms after `hud.visor.wake(VITALS)`, the panel is part-way along the tilted plane.
   - **G4 damage:**
     - HP 100 → 62: VITALS slides in, the red edge flash shows, and the pod stays while HP < 100;
     - HP 40: red critical.
   - **G5 bright background:** an S3 view with the lime billboard behind the BR pod. The ammo numerals stay readable.
   - **G6 ADS:** sniper at `zoom = 1`. ARMS is pinned, and the reticle cluster geometry/positions are unchanged from `25a5e59` (colour per §12C-1).
   - **G7 OFF setting:** `hudAutoHide = false` shows all pods permanently.
   - **G8 heading:** yaw 0 shows `N` under the caret, yaw −π/2 shows `E`, yaw π/2 shows `W`.
5. The §12C-2 screen-share budget is met on G1 and G2.

---

## 12C-9 Parallel execution plan (`/implement-spec`: 2 `strand-worker`s + lead)

**Worker A** owns `strand-protocol/index.html` only.
- §12C-0.2 conversions: regen pulse, dock slot, alert-tag, and the rank `pop-a` / `pop-b` CSS.
- §12C-1 recolour.
- §12C-2 pod DOM restructure and CSS, including the glass, chamfer and bracket.
- §12C-3 CSS:
  - slide, `.out`, `boot-a` / `boot-b` with delays, and `hit-a` / `hit-b`;
  - the calm selector edits;
  - the settings row.
- §12C-4 fill widths, origins and transition swap.
- §12C-5 tape markup and CSS, plus the `#sector-hud` / `#boss-hud` moves.
- §12C-6 rim SVG.

**Worker B** owns two new files.
- `src/ui/VisorPresence.ts`: the §12C-3 API and the §12C-5 heading helpers, exactly as specified.
- `tests/phase12c.test.ts`: §12C-7.

**Lead** (integrator) owns `src/ui/HudManager.ts`, `src/main.ts` and `src/config/skills.ts`.
- `VisorPresence` wiring, exposed as `hud.visor`, with the triggers and pins.
- `visorBoot()` and its boot timing.
- The `hit-a` / `hit-b` and rank `pop-a` / `pop-b` toggling; remove the `offsetWidth` read.
- Tape tick generation and the per-frame heading.
- The `SCALE_X_STR` bars.
- The `HudFrame` fields and the settings field, sanitize and bind.
- The radar backdrop colour.
- The `visorBoot()` call in `spawnPlayer()`.

The DOM IDs and classes in §12C-2, §12C-3 and §12C-5 and the TS API in §12C-3 and §12C-5 are a frozen contract. Neither worker edits the other's files. The lead integrates, runs the §12C-8 gate, and hands the diff to `strand-auditor`.

Commit title: `Phase 12C: helmet-visor HUD — curved cyan glass pods, contextual slide-in/out, heading tape, layout-free bars (+0 calls)`
