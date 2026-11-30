/**
 * PHASE 12E-1a — `?bench=1&profile=1` uncapped GPU profiler (the player runs it on their own GPU, see BENCH.md).
 *
 * Measures the marginal GPU-ms saving of each feature in three fixed views (P1 S1 spawn, P2 S4 cinematic path,
 * P3 S5 boss fight) by switching one thing off at a time:
 *  - apply → (warm-up if defines changed) → settle 30 frames → resetSamples → record until N harvested GPU samples
 *    (90 static views / 180 boss; `incomplete` after 400 frames) → revert (→ warm-up again if defines changed);
 *  - base is re-measured every 6 toggles; every toggle reports against the most recent base; noiseMs = spread of the
 *    base means in the view.
 * Hiding never touches `visible` or the scene graph: leaf renderables get `layers.mask = 0` (WebGLRenderer tests
 * layers per object, no game code writes layers). Every toggle's state is captured and restored through the pure
 * slot helper (captureSlots / restoreSlots / diffSlots), and each view asserts that everything equals its pre-profile
 * snapshot afterwards (`restored`).
 *
 * The per-frame path (`ProfileRunner.frame`) is allocation-free; allocations happen only on toggle boundaries.
 * Nothing here runs without `?bench=1&profile=1`.
 */
import type * as THREE from 'three';
import {
  BENCH_FRAME_CAP,
  CAPPED_WARNING,
  f1,
  nearestRank,
  pad,
  refreshStats,
  showResultPanel,
  validateBenchEnv,
  type BenchEnv,
  type FrameProbe,
  type RefreshStats,
  type SampleSource,
} from './Bench';

export const PROFILE_SCHEMA = 'strand-profile/1';
/** Frames after applying a toggle before samples count (> the GPU timer ring of 6). */
export const PROFILE_SETTLE_FRAMES = 30;
/** Harvested GPU samples per measurement: static views / boss view. */
export const PROFILE_N_STATIC = 90;
export const PROFILE_N_BOSS = 180;
/** A measurement that has not reached N within this many frames is `incomplete`. */
export const PROFILE_MAX_FRAMES = 400;
/** Base is re-measured after this many toggles. */
export const PROFILE_BASE_EVERY = 6;
/** Rows per view in the results panel. */
export const PROFILE_TOP = 25;
/** Settle frames after entering a view (sector rebuilt + warmed) before the first base. */
export const PROFILE_VIEW_SETTLE_FRAMES = 60;
/** P3: boss pinned this far ahead of the camera (m); ring + spark burst at her every PROFILE_BOSS_FX_EVERY_S. */
export const PROFILE_BOSS_DIST_M = 25;
export const PROFILE_BOSS_FX_EVERY_S = 1;
/** P2 (S4 spawn) camera pitch: a level look 5° down the street (director decision 12E-1a). */
export const PROFILE_P2_PITCH = (-5 * Math.PI) / 180;
/** Recorded frame capacity across the whole profile run (run-level refreshStats). */
export const PROFILE_FRAME_CAP = 60000;
export const PROFILE_NO_TIMER = 'PROFILE NEEDS GPU TIMER QUERIES';
/** 12E-1a director decision: |final base − first base| / first base above this → `driftOk` false (real timer only). */
export const PROFILE_DRIFT_MAX = 0.15;
export const PROFILE_CAVEAT =
  'Savings are MARGINAL, not additive: on tile-based GPUs load/store and bandwidth overlap. Each toggle is measured against the most recent base.';

export const PROFILE_VIEWS = ['P1', 'P2', 'P3'] as const;
export type ProfileViewId = (typeof PROFILE_VIEWS)[number];
export const PROFILE_VIEW_SECTOR: Readonly<Record<ProfileViewId, number>> = { P1: 1, P2: 4, P3: 5 };

/** Measurement protocol constants (reported in the JSON so a run is self-describing). */
export interface ProfileProtocol {
  settleFrames: number;
  viewSettleFrames: number;
  nStatic: number;
  nBoss: number;
  maxFrames: number;
  baseEvery: number;
  /** `&profileFake=1&profileQuick=1` only: shortened protocol for the SwiftShader Gate P run (~1 fps there). */
  quick: boolean;
}

export const PROFILE_PROTOCOL: Readonly<ProfileProtocol> = {
  settleFrames: PROFILE_SETTLE_FRAMES,
  viewSettleFrames: PROFILE_VIEW_SETTLE_FRAMES,
  nStatic: PROFILE_N_STATIC,
  nBoss: PROFILE_N_BOSS,
  maxFrames: PROFILE_MAX_FRAMES,
  baseEvery: PROFILE_BASE_EVERY,
  quick: false,
};

/** Gate P under SwiftShader only (honoured together with `&profileFake=1`): same toggles, fewer frames. */
export const PROFILE_PROTOCOL_QUICK: Readonly<ProfileProtocol> = {
  settleFrames: 8,
  // The view settle stays at the full value: the first base after a sector rebuild must not catch first-use costs.
  viewSettleFrames: PROFILE_VIEW_SETTLE_FRAMES,
  nStatic: 12,
  nBoss: 24,
  maxFrames: 60,
  baseEvery: PROFILE_BASE_EVERY,
  quick: true,
};

export function profileSamplesFor(view: ProfileViewId, proto: Readonly<ProfileProtocol> = PROFILE_PROTOCOL): number {
  return view === 'P3' ? proto.nBoss : proto.nStatic;
}

// =============================================================================================
// Pure snapshot / restore bookkeeping
// =============================================================================================
/** One restorable property: `obj[key]` (a field, an accessor or a `defines` entry that may be absent). */
export interface Slot {
  readonly obj: object;
  readonly key: string;
  readonly label: string;
}

export interface SlotSnapshot {
  readonly slots: readonly Slot[];
  /** `key in obj` at capture time (false → restore deletes it, e.g. a define that was absent). */
  readonly had: readonly boolean[];
  readonly values: readonly unknown[];
}

export function slot(obj: object, key: string, label: string): Slot {
  return { obj, key, label };
}

/** Captures every slot's presence + value. */
export function captureSlots(slots: readonly Slot[]): SlotSnapshot {
  const had: boolean[] = [];
  const values: unknown[] = [];
  for (const s of slots) {
    const o = s.obj as Record<string, unknown>;
    had.push(s.key in o);
    values.push(o[s.key]);
  }
  return { slots, had, values };
}

/**
 * Restores a snapshot in reverse order, writing only slots that differ (accessors with side effects — resize, MSAA
 * target dispose, define needsUpdate — run once and only when needed). Returns the number of slots written.
 */
export function restoreSlots(snap: SlotSnapshot): number {
  let written = 0;
  for (let i = snap.slots.length - 1; i >= 0; i--) {
    const s = snap.slots[i];
    const o = s.obj as Record<string, unknown>;
    if (!snap.had[i]) {
      if (s.key in o) {
        delete o[s.key];
        written++;
      }
      continue;
    }
    if (!(s.key in o) || !Object.is(o[s.key], snap.values[i])) {
      o[s.key] = snap.values[i];
      written++;
    }
  }
  return written;
}

/** Labels of slots whose presence or value differs between two snapshots of the same slot list. */
export function diffSlots(before: SlotSnapshot, after: SlotSnapshot): string[] {
  const out: string[] = [];
  for (let i = 0; i < before.slots.length; i++) {
    if (before.had[i] !== after.had[i] || !Object.is(before.values[i], after.values[i])) out.push(before.slots[i].label);
  }
  return out;
}

// =============================================================================================
// Toggles
// =============================================================================================
export interface ProfileToggle {
  readonly id: string;
  /** Applying / reverting changes shader defines → warm up after each. */
  readonly defines: boolean;
  readonly slots: readonly Slot[];
  apply(): void;
}

/** Objects the profile toggles (assembled by main.ts from Renderer / CityBuilder; profile mode only). */
export interface ProfileTargets {
  scene: THREE.Object3D;
  cityRoot: THREE.Object3D;
  renderer: {
    renderScale: number;
    debugMsaa: number | null;
    readonly composer: { readonly renderTarget1: { samples: number }; readonly renderTarget2: { samples: number } };
    readonly bloomPass: { enabled: boolean };
    readonly postFxPass: { enabled: boolean; readonly material: THREE.Material };
    readonly hdrSanitizePass: { enabled: boolean };
    readonly viewModelPass: { enabled: boolean };
  };
  city: {
    readonly uMegaReflEnabled: { value: number };
    readonly fxDebug: { readonly streak: { value: number } };
    debugCityLightsOff: boolean;
    readonly debugBuildingLiteOn: boolean;
    debugBuildingLite(on: boolean): void;
  };
  /** Runner-owned per-frame overrides applied by main.ts after its own writes (e.g. `fx.rainDrops`). */
  overrides: ProfileOverrides;
}

export interface ProfileOverrides {
  lensDropsOff: boolean;
}

interface Renderable extends THREE.Object3D {
  count?: number;
}

function isRenderable(o: THREE.Object3D): boolean {
  const r = o as unknown as { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
  return !!(r.isMesh || r.isPoints || r.isLine || r.isSprite);
}

function renderablesOf(root: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (isRenderable(o)) out.push(o);
  });
  return out;
}

/** Hidden by layers: one toggle hiding `objs` (each leaf's layers.mask saved and set to 0). */
function layerToggle(id: string, objs: readonly THREE.Object3D[]): ProfileToggle {
  return {
    id,
    defines: false,
    slots: objs.map((o, i) => slot(o.layers, 'mask', `${id}#${i}.layers.mask`)),
    apply(): void {
      for (const o of objs) o.layers.mask = 0;
    },
  };
}

function uniformsOf(m: THREE.Material): Record<string, { value: unknown }> {
  return (m as THREE.ShaderMaterial).uniforms as Record<string, { value: unknown }>;
}

/**
 * Toggle list for one view. P1 / P2: everything; P3: resolution / AA, passes, KineticPostFX sub-features, top-level
 * scene groups and the city-light / reflection gates (no City-mesh sweep, no parallax / streak).
 * Already-off features, hidden objects and empty instanced meshes are reported in `skipped`.
 */
export function buildProfileToggles(view: ProfileViewId, t: ProfileTargets): { toggles: ProfileToggle[]; skipped: string[] } {
  const toggles: ProfileToggle[] = [];
  const skipped: string[] = [];
  const R = t.renderer;
  const C = t.city;
  const fxU = uniformsOf(R.postFxPass.material);
  const add = (on: boolean, tg: ProfileToggle): void => {
    if (on) toggles.push(tg);
    else skipped.push(tg.id);
  };
  const set = (id: string, obj: object, key: string, value: unknown, defines = false): ProfileToggle => ({
    id,
    defines,
    slots: [slot(obj, key, `${id}.${key}`)],
    apply(): void {
      (obj as Record<string, unknown>)[key] = value;
    },
  });
  // Resolution / AA.
  add(R.renderScale === 1, set('scale75', R, 'renderScale', 0.75));
  add(R.composer.renderTarget1.samples > 0, set('msaa0', R, 'debugMsaa', 0));
  // Passes.
  add(R.bloomPass.enabled, set('bloomOff', R.bloomPass, 'enabled', false));
  add(R.postFxPass.enabled, set('postFxOff', R.postFxPass, 'enabled', false));
  add(R.hdrSanitizePass.enabled, set('hdrSanitizeOff', R.hdrSanitizePass, 'enabled', false));
  add(R.viewModelPass.enabled, set('viewModelOff', R.viewModelPass, 'enabled', false));
  // KineticPostFX sub-features.
  add((fxU.uSharpen.value as number) > 0, set('rcasOff', fxU.uSharpen, 'value', 0));
  add((fxU.uAnamorphic.value as number) > 0, set('anamorphicOff', fxU.uAnamorphic, 'value', 0));
  add(true, set('lensDropsOff', t.overrides, 'lensDropsOff', true));
  // Shader feature gates.
  add(true, set('cityLightsOff', C, 'debugCityLightsOff', true));
  add(C.uMegaReflEnabled.value > 0, set('roadReflOff', C.uMegaReflEnabled, 'value', 0));
  if (view !== 'P3') {
    const lite = { get value(): boolean { return C.debugBuildingLiteOn; }, set value(on: boolean) { C.debugBuildingLite(on); } };
    add(!C.debugBuildingLiteOn, set('parallaxOff', lite, 'value', true, true));
    add(C.fxDebug.streak.value > 0, set('wetStreakOff', C.fxDebug.streak, 'value', 0));
  }
  // Top-level scene children (non-renderables such as lights / moonLight.target are excluded). Pooled effects
  // (Particles, ShockRings, Tracers, markers…) rewrite `visible` / `count` every frame and are empty right after the
  // sector rebuild, so their state at build time says nothing: every leaf is layer-hidden (harmless on an empty pool,
  // restored exactly). Only a child that is itself hidden structurally (`visible` false on a Group) is skipped.
  const kids = t.scene.children;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i] as Renderable;
    const objs = renderablesOf(k);
    if (objs.length === 0) continue;
    const id = `scene:${k.name || k.type + i}`;
    add(k.visible || isRenderable(k), layerToggle(id, objs));
  }
  // Every named City mesh / InstancedMesh (P1 / P2 only).
  if (view !== 'P3') {
    for (const o of renderablesOf(t.cityRoot)) {
      const id = `city:${o.name || o.type}`;
      add(o.visible && (o as Renderable).count !== 0, layerToggle(id, [o]));
    }
  }
  return { toggles, skipped };
}

/** Every slot any toggle of a view can touch, plus read-only render state (samples, pass flags, LITE define). */
export function profileGuardSlots(toggles: readonly ProfileToggle[], t: ProfileTargets): Slot[] {
  const out: Slot[] = [];
  for (const tg of toggles) for (const s of tg.slots) out.push(s);
  const R = t.renderer;
  out.push(slot(R, 'renderScale', 'renderer.renderScale'), slot(R, 'debugMsaa', 'renderer.debugMsaa'));
  out.push(slot(R.composer.renderTarget1, 'samples', 'composer.renderTarget1.samples'), slot(R.composer.renderTarget2, 'samples', 'composer.renderTarget2.samples'));
  out.push(slot(R.bloomPass, 'enabled', 'bloomPass.enabled'), slot(R.postFxPass, 'enabled', 'postFxPass.enabled'));
  out.push(slot(R.hdrSanitizePass, 'enabled', 'hdrSanitizePass.enabled'), slot(R.viewModelPass, 'enabled', 'viewModelPass.enabled'));
  out.push(slot((R.postFxPass.material as THREE.ShaderMaterial).defines, 'LITE', 'postFx.defines.LITE'));
  const fxU = uniformsOf(R.postFxPass.material);
  out.push(slot(fxU.uSharpen, 'value', 'uSharpen'), slot(fxU.uAnamorphic, 'value', 'uAnamorphic'));
  out.push(slot(t.city.uMegaReflEnabled, 'value', 'uMegaReflEnabled'), slot(t.city.fxDebug.streak, 'value', 'fxDebug.streak'));
  out.push(slot(t.city, 'debugCityLightsOff', 'city.debugCityLightsOff'), slot(t.city, 'debugBuildingLiteOn', 'city.debugBuildingLiteOn'));
  out.push(slot(t.overrides, 'lensDropsOff', 'overrides.lensDropsOff'));
  out.push(slot(t.cityRoot, 'visible', 'city.root.visible'));
  // Visibility of every renderable is snapshotted too (the profile never writes it; game code may, e.g. Tracers,
  // so only objects nothing else writes are compared: the City meshes).
  for (const o of renderablesOf(t.cityRoot)) out.push(slot(o, 'visible', `city:${o.name}.visible`), slot(o.layers, 'mask', `city:${o.name}.layers.mask`));
  for (const k of t.scene.children) for (const o of renderablesOf(k)) out.push(slot(o.layers, 'mask', `scene:${o.name}.layers.mask`));
  return out;
}

// =============================================================================================
// Statistics, result shaping, schema
// =============================================================================================
export interface ProfileStats {
  mean: number;
  p50: number;
  p95: number;
}

/** Mean / nearest-rank p50 / p95 of `src[0..n)` (`scratch` ≥ n receives the sorted copy). */
export function sampleStats(src: ArrayLike<number>, n: number, scratch: Float32Array): ProfileStats {
  if (n <= 0) return { mean: 0, p50: 0, p95: 0 };
  let sum = 0;
  for (let i = 0; i < n; i++) {
    scratch[i] = src[i];
    sum += src[i];
  }
  const s = scratch.subarray(0, n);
  s.sort();
  return { mean: sum / n, p50: nearestRank(s, n, 50), p95: nearestRank(s, n, 95) };
}

export interface ProfileMeasure extends ProfileStats {
  /** Harvested GPU samples. */
  samples: number;
  incomplete: boolean;
  cpuMsP50: number | null;
  cpuMsP95: number | null;
}

export interface ProfileEntry extends ProfileMeasure {
  id: string;
  /** base.mean − mean (ms; positive = the feature costs this much). */
  saveMean: number;
  saveP95: number;
  /** saveMean / base.mean. */
  savePct: number;
}

export interface ProfileViewResult {
  view: ProfileViewId;
  sector: number;
  /** Target harvested samples per measurement. */
  n: number;
  /** First base of the view. */
  base: ProfileMeasure;
  /** Every base mean in order (first … final). */
  baseMeans: number[];
  /** (final base mean − first) / first. */
  baseDriftPct: number;
  /** max − min of all base means. */
  noiseMs: number;
  /** |baseDriftPct| <= 0.15. Gates only with a real timer query; informational under `&profileFake=1`. */
  driftOk: boolean;
  toggles: ProfileEntry[];
  skipped: string[];
  /** Every toggled state equals its pre-profile snapshot after the view. */
  restored: boolean;
  restoreMismatches: string[];
}

export interface ProfileEnv extends BenchEnv {
  /** 'EXT_disjoint_timer_query_webgl2' or 'fake' (`&profileFake=1`: CPU time incl. gl.finish(), no timer query). */
  timer: string;
}

export interface ProfileResult {
  schema: string;
  commit: string;
  env: ProfileEnv;
  protocol: ProfileProtocol;
  views: ProfileViewResult[];
  totalS: number;
}

export function profileEntry(id: string, m: ProfileMeasure, base: ProfileStats): ProfileEntry {
  const saveMean = base.mean - m.mean;
  return { id, ...m, saveMean, saveP95: base.p95 - m.p95, savePct: base.mean > 0 ? saveMean / base.mean : 0 };
}

/** P1 / P2 sort by saveMean, P3 (boss spikes) by saveP95; descending. */
export function sortProfileEntries(view: ProfileViewId, entries: ProfileEntry[]): ProfileEntry[] {
  const k: 'saveMean' | 'saveP95' = view === 'P3' ? 'saveP95' : 'saveMean';
  return entries.sort((a, b) => b[k] - a[k] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function noiseMs(baseMeans: readonly number[]): number {
  if (baseMeans.length === 0) return 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of baseMeans) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return hi - lo;
}

export const PROFILE_ENTRY_KEYS: readonly (keyof ProfileEntry)[] = [
  'id', 'mean', 'p50', 'p95', 'saveMean', 'saveP95', 'savePct', 'incomplete', 'samples', 'cpuMsP50', 'cpuMsP95',
];
export const PROFILE_VIEW_KEYS: readonly (keyof ProfileViewResult)[] = [
  'view', 'sector', 'n', 'base', 'baseMeans', 'baseDriftPct', 'noiseMs', 'driftOk', 'toggles', 'skipped', 'restored', 'restoreMismatches',
];

/** Schema check for a parsed profile JSON; returns the list of problems (empty = valid). */
export function validateProfileResult(o: unknown): string[] {
  const errs: string[] = [];
  const r = o as Partial<ProfileResult> | null;
  if (!r || typeof r !== 'object') return ['not an object'];
  if (r.schema !== PROFILE_SCHEMA) errs.push('schema');
  if (typeof r.commit !== 'string') errs.push('commit');
  if (typeof r.totalS !== 'number') errs.push('totalS');
  const env = r.env as unknown as Record<string, unknown> | undefined;
  validateBenchEnv(env, errs);
  if (env && typeof env.timer !== 'string') errs.push('env.timer');
  const pr = r.protocol as unknown as Record<string, unknown> | undefined;
  if (!pr || typeof pr !== 'object') errs.push('protocol');
  else {
    for (const k of ['settleFrames', 'viewSettleFrames', 'nStatic', 'nBoss', 'maxFrames', 'baseEvery']) if (typeof pr[k] !== 'number') errs.push(`protocol.${k}`);
    if (typeof pr.quick !== 'boolean') errs.push('protocol.quick');
  }
  const num = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
  const numOrNull = (v: unknown): boolean => v === null || num(v);
  if (!Array.isArray(r.views) || r.views.length !== PROFILE_VIEWS.length) {
    errs.push('views');
    return errs;
  }
  r.views.forEach((v, i) => {
    const rec = v as unknown as Record<string, unknown>;
    for (const k of PROFILE_VIEW_KEYS) if (!(k in rec)) errs.push(`views[${i}].${k}`);
    if (rec.view !== PROFILE_VIEWS[i]) errs.push(`views[${i}].view`);
    for (const k of ['sector', 'n', 'baseDriftPct', 'noiseMs']) if (!num(rec[k])) errs.push(`views[${i}].${k} type`);
    if (typeof rec.restored !== 'boolean') errs.push(`views[${i}].restored type`);
    if (typeof rec.driftOk !== 'boolean') errs.push(`views[${i}].driftOk type`);
    const b = rec.base as Record<string, unknown> | undefined;
    if (!b || !num(b.mean) || !num(b.p50) || !num(b.p95)) errs.push(`views[${i}].base`);
    if (!Array.isArray(rec.baseMeans) || !rec.baseMeans.every(num)) errs.push(`views[${i}].baseMeans`);
    if (!Array.isArray(rec.skipped) || !rec.skipped.every((s) => typeof s === 'string')) errs.push(`views[${i}].skipped`);
    if (!Array.isArray(rec.restoreMismatches)) errs.push(`views[${i}].restoreMismatches`);
    if (!Array.isArray(rec.toggles)) errs.push(`views[${i}].toggles`);
    else {
      (rec.toggles as Record<string, unknown>[]).forEach((e, j) => {
        for (const k of PROFILE_ENTRY_KEYS) if (!(k in e)) errs.push(`views[${i}].toggles[${j}].${k}`);
        if (typeof e.id !== 'string') errs.push(`views[${i}].toggles[${j}].id type`);
        if (typeof e.incomplete !== 'boolean') errs.push(`views[${i}].toggles[${j}].incomplete type`);
        for (const k of ['mean', 'p50', 'p95', 'saveMean', 'saveP95', 'savePct', 'samples']) if (!num(e[k])) errs.push(`views[${i}].toggles[${j}].${k} type`);
        for (const k of ['cpuMsP50', 'cpuMsP95']) if (!numOrNull(e[k])) errs.push(`views[${i}].toggles[${j}].${k} type`);
      });
    }
  });
  return errs;
}

/** ASCII summary: top PROFILE_TOP toggles per view + caveat footer (and the vsync warning when capped). */
export function profileTable(r: ProfileResult): string {
  const rows = [
    'STRAND // PROTOCOL GPU PROFILE  ' + r.commit,
    'GPU   ' + r.env.gpuRenderer + '   timer ' + r.env.timer,
    'VIEW  ' + r.env.canvasW + 'x' + r.env.canvasH + ' @' + r.env.dpr.toFixed(2) + '  ' + r.env.quality + '  MSAA ' + r.env.msaaSamples,
    'SYNC  refresh ' + r.env.refreshMs.toFixed(2) + ' ms' + (r.env.uncapped ? '  UNCAPPED' : '  ' + CAPPED_WARNING),
  ];
  if (r.protocol.quick) rows.push('QUICK PROTOCOL (SwiftShader gate run) — not a measurement');
  const fake = r.env.timer === 'fake';
  for (const v of r.views) if (!v.driftOk) rows.push(driftWarning(v) + (fake ? '  (informational: fake timer)' : ''));
  for (const v of r.views) {
    rows.push(
      '',
      `${v.view}  S${v.sector}  base mean ${f1(v.base.mean)} p50 ${f1(v.base.p50)} p95 ${f1(v.base.p95)} ms   noise ${v.noiseMs.toFixed(2)} ms   drift ${(v.baseDriftPct * 100).toFixed(1)} %` +
        (v.restored ? '   restored' : '   NOT RESTORED: ' + v.restoreMismatches.slice(0, 4).join(', ')),
      pad('  TOGGLE', 34) + pad('MEAN', 8) + pad('P95', 8) + pad('SAVE', 8) + pad('SAVE95', 8) + 'SAVE%',
    );
    for (const e of v.toggles.slice(0, PROFILE_TOP)) {
      rows.push(
        pad('  ' + e.id, 34) + pad(f1(e.mean), 8) + pad(f1(e.p95), 8) + pad(e.saveMean.toFixed(2), 8) + pad(e.saveP95.toFixed(2), 8) +
          (e.savePct * 100).toFixed(1) + (e.incomplete ? ' (INCOMPLETE)' : ''),
      );
    }
    if (v.skipped.length) rows.push('  skipped: ' + v.skipped.join(', '));
  }
  rows.push('', PROFILE_CAVEAT, 'GPU ms per frame; P1 / P2 sorted by mean saving, P3 by p95 saving. Total ' + r.totalS.toFixed(1) + ' s.');
  return rows.join('\n');
}

/** Panel line for a view whose final base drifted more than PROFILE_DRIFT_MAX from its first base. */
export function driftWarning(v: Pick<ProfileViewResult, 'view' | 'baseDriftPct'>): string {
  return `BASE DRIFT ${(Math.abs(v.baseDriftPct) * 100).toFixed(1)} % in ${v.view} — RERUN (thermal / background load)`;
}

export function showProfilePanel(r: ProfileResult, json: string): void {
  showResultPanel(profileTable(r), json);
}

// =============================================================================================
// Runner (state machine driven once per rAF frame by main.ts)
// =============================================================================================
export interface ProfileHost {
  /** Rebuild the view's sector (warm-up behind the fader), PLAYING, camera pose, P3 boss setup. */
  enterView(view: ProfileViewId): Promise<void>;
  /** Program warm-up after a define change (single-flight). */
  warmUp(): Promise<unknown>;
  /** Toggle targets of the current scene (called after enterView). */
  targets(): ProfileTargets;
  readonly probe: FrameProbe;
  /** Final env block (built once, from the run-level refresh). */
  env(refresh: RefreshStats): ProfileEnv;
  finish(result: ProfileResult): void;
}

type Phase = 'IDLE' | 'WAIT' | 'SETTLE' | 'RECORD' | 'DONE';
/** A task is a toggle index, or -1 for a base measurement. */
const BASE = -1;

export class ProfileRunner {
  readonly overrides: ProfileOverrides = { lensDropsOff: false };
  /** Current view (main.ts reads it for the camera pose / P3 boss pin). */
  view: ProfileViewId = 'P1';
  private phase: Phase = 'IDLE';
  private viewIdx = 0;
  private toggles: ProfileToggle[] = [];
  private skipped: string[] = [];
  private tasks: number[] = [];
  private task = 0;
  private frames = 0;
  private settleTarget = PROFILE_SETTLE_FRAMES;
  private n = PROFILE_N_STATIC;
  private readonly proto: Readonly<ProfileProtocol>;
  private snap: SlotSnapshot | null = null;
  private guard: SlotSnapshot | null = null;
  private curBase: ProfileStats = { mean: 0, p50: 0, p95: 0 };
  private firstBase: ProfileMeasure | null = null;
  private baseMeans: number[] = [];
  private entries: ProfileEntry[] = [];
  private readonly views: ProfileViewResult[] = [];
  private readonly scratch = new Float32Array(BENCH_FRAME_CAP);
  /** Every recorded rAF delta of the run (run-level refreshStats). */
  private readonly runDt = new Float32Array(PROFILE_FRAME_CAP);
  private runN = 0;
  private startMs = 0;

  constructor(
    private readonly host: ProfileHost,
    quick = false,
  ) {
    this.proto = quick ? PROFILE_PROTOCOL_QUICK : PROFILE_PROTOCOL;
  }

  get active(): boolean {
    return this.phase !== 'IDLE' && this.phase !== 'DONE';
  }

  start(): void {
    this.startMs = performance.now();
    this.viewIdx = 0;
    void this.enterView();
  }

  private async enterView(): Promise<void> {
    this.phase = 'WAIT';
    this.view = PROFILE_VIEWS[this.viewIdx];
    this.n = profileSamplesFor(this.view, this.proto);
    await this.host.enterView(this.view);
    const t = this.host.targets();
    const built = buildProfileToggles(this.view, t);
    this.toggles = built.toggles;
    this.skipped = built.skipped;
    this.guard = captureSlots(profileGuardSlots(this.toggles, t));
    this.tasks = [BASE];
    for (let i = 0; i < this.toggles.length; i++) {
      this.tasks.push(i);
      if ((i + 1) % this.proto.baseEvery === 0 && i + 1 < this.toggles.length) this.tasks.push(BASE);
    }
    this.tasks.push(BASE);
    this.task = 0;
    this.firstBase = null;
    this.baseMeans = [];
    this.entries = [];
    this.snap = null;
    this.frames = 0;
    this.settleTarget = this.proto.viewSettleFrames + this.proto.settleFrames;
    this.phase = 'SETTLE';
  }

  /** Once per rAF frame after tick (allocation-free except on measurement boundaries). */
  frame(rawMs: number): void {
    if (this.phase === 'SETTLE') {
      if (++this.frames < this.settleTarget) return;
      this.host.probe.resetSamples();
      this.frames = 0;
      this.phase = 'RECORD';
      return;
    }
    if (this.phase !== 'RECORD') return;
    if (this.runN < this.runDt.length) this.runDt[this.runN++] = rawMs;
    this.frames++;
    const g = this.host.probe.gpu;
    const got = g ? g.n : 0;
    if (got >= this.n || this.frames >= this.proto.maxFrames) this.endMeasure(got < this.n);
  }

  private measure(incomplete: boolean): ProfileMeasure {
    const p = this.host.probe;
    const g: SampleSource | null = p.gpu;
    const st = g ? sampleStats(g.samples, Math.min(g.n, this.n), this.scratch) : { mean: 0, p50: 0, p95: 0 };
    let cpu50: number | null = null;
    let cpu95: number | null = null;
    if (p.cpu.n > 0) {
      const c = sampleStats(p.cpu.samples, p.cpu.n, this.scratch);
      cpu50 = c.p50;
      cpu95 = c.p95;
    }
    return { ...st, samples: g ? Math.min(g.n, this.n) : 0, incomplete, cpuMsP50: cpu50, cpuMsP95: cpu95 };
  }

  private endMeasure(incomplete: boolean): void {
    const m = this.measure(incomplete);
    const ti = this.tasks[this.task];
    if (ti === BASE) {
      this.curBase = m;
      this.baseMeans.push(m.mean);
      if (!this.firstBase) this.firstBase = m;
      this.nextTask();
      return;
    }
    const tg = this.toggles[ti];
    this.entries.push(profileEntry(tg.id, m, this.curBase));
    if (this.snap) restoreSlots(this.snap);
    this.snap = null;
    if (tg.defines) {
      this.phase = 'WAIT';
      void this.host.warmUp().then(() => this.nextTask());
    } else this.nextTask();
  }

  private nextTask(): void {
    this.task++;
    if (this.task >= this.tasks.length) {
      this.endView();
      return;
    }
    this.frames = 0;
    this.settleTarget = this.proto.settleFrames;
    const ti = this.tasks[this.task];
    if (ti === BASE) {
      this.phase = 'SETTLE';
      return;
    }
    const tg = this.toggles[ti];
    this.snap = captureSlots(tg.slots);
    tg.apply();
    if (tg.defines) {
      this.phase = 'WAIT';
      void this.host.warmUp().then(() => {
        this.frames = 0;
        this.phase = 'SETTLE';
      });
    } else this.phase = 'SETTLE';
  }

  private endView(): void {
    const guard = this.guard;
    const mismatches = guard ? diffSlots(guard, captureSlots(guard.slots)) : ['no snapshot'];
    const first = this.firstBase ?? { mean: 0, p50: 0, p95: 0, samples: 0, incomplete: true, cpuMsP50: null, cpuMsP95: null };
    const last = this.baseMeans.length ? this.baseMeans[this.baseMeans.length - 1] : 0;
    const drift = first.mean > 0 ? (last - first.mean) / first.mean : 0;
    this.views.push({
      view: this.view,
      sector: PROFILE_VIEW_SECTOR[this.view],
      n: this.n,
      base: first,
      baseMeans: this.baseMeans,
      baseDriftPct: drift,
      noiseMs: noiseMs(this.baseMeans),
      driftOk: Math.abs(drift) <= PROFILE_DRIFT_MAX,
      toggles: sortProfileEntries(this.view, this.entries),
      skipped: this.skipped,
      restored: mismatches.length === 0,
      restoreMismatches: mismatches,
    });
    this.viewIdx++;
    if (this.viewIdx < PROFILE_VIEWS.length) {
      void this.enterView();
      return;
    }
    this.phase = 'DONE';
    const refresh = refreshStats(this.runDt, this.runN, new Float32Array(Math.max(1, this.runN)));
    const env = this.host.env(refresh);
    this.host.finish({
      schema: PROFILE_SCHEMA,
      commit: env.commit,
      env,
      protocol: { ...this.proto },
      views: this.views.slice(),
      totalS: (performance.now() - this.startMs) / 1000,
    });
  }
}
