/**
 * Phase 12E-1a: uncapped GPU profiler bookkeeping (snapshot / restore, toggle list, sorting, noise, schema) and the
 * bench schema v2 refinements (run-level refresh detection, refresh-relative hitches, cpu ms, forced scale 1).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import {
  BENCH_ENV_KEYS,
  BENCH_SCHEMA,
  BENCH_SECTOR_KEYS,
  BENCH_SECTORS,
  FrameProbe,
  FrameRecorder,
  applyRunRefresh,
  benchRenderScale,
  frameStats,
  benchBudgetMs,
  isUncapped,
  refreshCounts,
  refreshStats,
  sectorResult,
  validateBenchResult,
  type BenchEnv,
  type BenchResult,
} from '../src/engine/Bench';
import {
  PROFILE_DRIFT_MAX,
  PROFILE_ENTRY_KEYS,
  PROFILE_PROTOCOL,
  PROFILE_PROTOCOL_QUICK,
  PROFILE_SCHEMA,
  PROFILE_VIEWS,
  PROFILE_VIEW_KEYS,
  PROFILE_VIEW_SECTOR as PROFILE_VIEW_SECTOR_CHECK,
  buildProfileToggles,
  captureSlots,
  diffSlots,
  driftWarning,
  profileTable,
  noiseMs,
  profileEntry,
  profileGuardSlots,
  restoreSlots,
  slot,
  sortProfileEntries,
  validateProfileResult,
  type ProfileResult,
  type ProfileTargets,
  type ProfileViewResult,
} from '../src/engine/Profile';

/** Deterministic jitter (LCG) so the synthetic runs are reproducible. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function run(n: number, f: (i: number, r: () => number) => number, seed = 7): Float32Array {
  const r = lcg(seed);
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = f(i, r);
  return a;
}

// =============================================================================================
// refreshStats / refreshCounts
// =============================================================================================
test('12E-1a refreshStats detects 30 / 60 / 75 / 120 / 144 / 165 Hz (±2 % jitter) and snaps within ±5 %', () => {
  const cases: Array<[number, number]> = [[30, 33.33], [60, 16.67], [75, 13.33], [120, 8.33], [144, 6.94], [165, 6.06]];
  for (const [hz, ms] of cases) {
    const dt = run(1200, (_i, r) => (1000 / hz) * (1 + (r() - 0.5) * 0.04));
    const st = refreshStats(dt, dt.length, new Float32Array(dt.length));
    assert.equal(st.refreshMs, ms, `${hz} Hz → ${st.refreshMs} (raw ${st.refreshMsRaw})`);
    assert.ok(Math.abs(st.refreshHz - 1000 / ms) < 1e-9);
    assert.equal(st.vrrSuspect, false, `${hz} Hz is not VRR`);
  }
});

test('12E-1a refreshStats: an S5-like 60 Hz run with 30 % missed frames still detects 16.67 ms', () => {
  const dt = run(2000, (_i, r) => (r() < 0.3 ? 33.33 + r() * 3 : 16.67 + (r() - 0.5) * 0.4));
  const st = refreshStats(dt, dt.length, new Float32Array(dt.length));
  assert.equal(st.refreshMs, 16.67);
  assert.equal(st.vrrSuspect, false);
  // frameStats is unchanged: its 33.4 ms count is the schema-v1 hitch number (hitches33).
  const fs = frameStats(dt, dt.length, new Float32Array(dt.length));
  const rc = refreshCounts(dt, dt.length, st.refreshMs);
  assert.ok(rc.hitches >= fs.hitches, 'every > 33.4 ms frame is also > 1.5 × 16.67');
  assert.ok(rc.hitches > 500 && rc.hitches < 700, String(rc.hitches));
});

test('12E-1a refreshStats: a VRR-like spread is flagged, and a raw value off every standard rate is kept raw', () => {
  const dt = run(1500, (_i, r) => 7 + r() * 13);
  const st = refreshStats(dt, dt.length, new Float32Array(dt.length));
  assert.equal(st.vrrSuspect, true);
  // A single catch-up delta in an otherwise steady 60 Hz run never flags VRR.
  const steady = run(1200, (i, r) => (i === 500 ? 2 : 16.67 + (r() - 0.5) * 0.3));
  assert.equal(refreshStats(steady, steady.length, new Float32Array(steady.length)).vrrSuspect, false);
  const off = run(600, (_i, r) => 18.2 + (r() - 0.5) * 0.1); // 18.2 ms: 9 % from 16.67 and from 20 → stays raw
  const so = refreshStats(off, off.length, new Float32Array(off.length));
  assert.equal(so.refreshMs, so.refreshMsRaw);
  assert.ok(Math.abs(so.refreshMs - 18.2) < 0.1);
  assert.deepEqual(refreshStats([], 0, new Float32Array(1)), { refreshMsRaw: 0, refreshMs: 0, refreshHz: 0, vrrSuspect: false });
});

test('12E-1a hitches = frames > 1.5 × refresh, framesOverBudget = frames > refresh + 1.5 ms', () => {
  const dt = [16.6, 18.1, 18.2, 25.0, 25.1, 40, 16.7];
  const rc = refreshCounts(dt, dt.length, 16.67);
  // 1.5 × 16.67 = 25.005 → 25.1, 40 ; 16.67 + 1.5 = 18.17 → 18.2, 25.0, 25.1, 40.
  assert.equal(rc.hitches, 2);
  assert.equal(rc.framesOverBudget, 4);
  const at144 = refreshCounts(dt, dt.length, 6.94);
  assert.equal(at144.hitches, 7);
  assert.equal(at144.framesOverBudget, 7);
});

test('12E-1a uncapped = idle rAF median < 0.8 × refreshMs', () => {
  assert.equal(isUncapped(16.7, 16.67), false, 'vsync-capped idle loop runs at the refresh');
  assert.equal(isUncapped(0.4, 7.9), true, 'uncapped idle loop spins far faster than the busy frame');
  assert.equal(isUncapped(0, 16.67), false, 'no idle sample → never claims uncapped');
  assert.equal(isUncapped(16.7, 900), false, 'every frame missing vsync (SwiftShader / slow GPU) is still capped');
  assert.equal(isUncapped(3.6, 7), false, 'a 240 Hz-ish capped idle loop is not uncapped');
});

// =============================================================================================
// Bench schema v2
// =============================================================================================
function env(): BenchEnv {
  return {
    userAgent: 'ua', gpuRenderer: 'masked', gpuVendor: 'masked', canvasW: 640, canvasH: 360, dpr: 1, quality: 'HIGH', lowLatency: false,
    msaaSamples: 2, commit: 'dev', uncapped: false, idleRafMs: 16.7, refreshMs: 16.67, refreshMsRaw: 16.65, refreshHz: 60, vrrSuspect: false,
    budgetMs: 16.67,
  };
}

test('12E-1a strand-bench/2 keys, run-level refresh re-application, cpu ms, texture deltas, null GPU fields validate', () => {
  assert.equal(BENCH_SCHEMA, 'strand-bench/2');
  for (const k of ['hitches33', 'framesOverBudget', 'gpuMsP99', 'cpuMsP50', 'cpuMsP95', 'renderScale', 'texturesDelta', 'geometriesDelta'] as const) {
    assert.ok(BENCH_SECTOR_KEYS.includes(k), k);
  }
  for (const k of ['uncapped', 'idleRafMs', 'refreshMs', 'refreshMsRaw', 'refreshHz', 'vrrSuspect'] as const) assert.ok(BENCH_ENV_KEYS.includes(k), k);
  const rec = new FrameRecorder(64);
  for (let i = 0; i < 60; i++) rec.record(i % 10 === 0 ? 40 : 16.7, 80);
  const cpu = { samples: Float32Array.from({ length: 60 }, (_, i) => 2 + (i % 4)), n: 60 };
  const s = sectorResult(4, rec, new Float32Array(64), 78, 78, 900, null, {
    cpu, refreshMs: 16.67, renderScale: 1, texturesStart: 40, texturesEnd: 43, geometriesStart: 10, geometriesEnd: 10,
  });
  assert.deepEqual(Object.keys(s).sort(), [...BENCH_SECTOR_KEYS].sort());
  assert.equal(s.hitches33, 6);
  assert.equal(s.hitches, 6);
  assert.equal(s.framesOverBudget, 6);
  assert.equal(s.gpuMsP50, null, 'no timer query → null, not 0');
  assert.equal(s.gpuMsP99, null);
  assert.equal(s.cpuMsP50, 3);
  assert.equal(s.cpuMsP95, 5);
  assert.equal(s.texturesDelta, 3);
  assert.equal(s.geometriesDelta, 0);
  // A 30 Hz run refresh makes the 40 ms frames non-hitches (40 < 1.5 × 33.33) but still over budget.
  applyRunRefresh(s, rec, 33.33);
  assert.equal(s.hitches, 0);
  assert.equal(s.framesOverBudget, 6);
  assert.equal(s.hitches33, 6, 'frameStats count is untouched by the run refresh');
  const r: BenchResult = { schema: BENCH_SCHEMA, commit: 'dev', env: env(), sectors: BENCH_SECTORS.map(() => s), totalS: 95 };
  assert.deepEqual(validateBenchResult(JSON.parse(JSON.stringify(r))), []);
  const broken = JSON.parse(JSON.stringify(r));
  broken.sectors[0].cpuMsP50 = 'x';
  delete broken.env.uncapped;
  const errs = validateBenchResult(broken);
  assert.ok(errs.includes('sectors[0].cpuMsP50 type') && errs.includes('env.uncapped'), errs.join());
});

test('12E-1a FrameProbe: cpu ms around composer.render; fake mode adds gl.finish samples; no GPU source otherwise', () => {
  let finishes = 0;
  const gl = { finish: () => void finishes++ } as unknown as WebGL2RenderingContext;
  const fake = new FrameProbe(gl, null, true, 16);
  for (let i = 0; i < 5; i++) {
    fake.begin();
    fake.end();
  }
  assert.equal(finishes, 5);
  assert.equal(fake.cpu.n, 5);
  assert.equal(fake.gpu?.n, 5);
  assert.ok(fake.hasGpu && fake.isFake);
  fake.resetSamples();
  assert.equal(fake.cpu.n, 0);
  assert.equal(fake.gpu?.n, 0);
  const none = new FrameProbe(gl, null, false, 16);
  none.begin();
  none.end();
  assert.equal(finishes, 5, 'no gl.finish outside fake mode');
  assert.equal(none.gpu, null);
  assert.equal(none.hasGpu, false);
  assert.equal(none.cpu.n, 1);
});

test('12E-1a ?bench and ?profile force render scale 1 (bench honours a whitelisted ?scale=)', () => {
  const q = (s: string): URLSearchParams => new URLSearchParams(s);
  assert.equal(benchRenderScale(q('bench=1')), 1);
  assert.equal(benchRenderScale(q('bench=1&profile=1')), 1);
  assert.equal(benchRenderScale(q('bench=1&profile=1&scale=0.75')), 1, 'profile is always scale 1');
  assert.equal(benchRenderScale(q('bench=1&scale=0.75')), 0.75);
  assert.equal(benchRenderScale(q('bench=1&scale=0.5')), 1, 'not whitelisted');
  assert.equal(benchRenderScale(q('bench=1&scale=abc')), 1);
  assert.equal(benchRenderScale(q('scale=0.75')), 1, 'normal play: no scale in 12E-1a');
  const m = readFileSync('src/main.ts', 'utf8');
  assert.match(m, /if \(this\.benchMode\) this\.renderer\.renderScale = benchRenderScale\(params\);/);
  const r = readFileSync('src/engine/Renderer.ts', 'utf8');
  assert.match(r, /const dpr = this\.scale === 1 \? baseDpr : Math\.max\(0\.5, baseDpr \* this\.scale\);/, 'scale 1 keeps the exact pre-12E DPR');
});

// =============================================================================================
// Profile bookkeeping
// =============================================================================================
test('12E-1a slot snapshot / restore round-trips exactly (fields, accessors, absent defines, layers)', () => {
  const sideEffects: string[] = [];
  let samples: number | null = null;
  const renderer = {
    get debugMsaa(): number | null { return samples; },
    set debugMsaa(v: number | null) { samples = v; sideEffects.push(`msaa=${v}`); },
  };
  const defines: Record<string, unknown> = { USE_FOG: '' };
  const mesh = new THREE.Mesh();
  const pass = { enabled: true };
  const uni = { value: 0.6 };
  const slots = [
    slot(renderer, 'debugMsaa', 'msaa'), slot(defines, 'STRAND_LITE', 'lite'), slot(defines, 'USE_FOG', 'fog'),
    slot(mesh.layers, 'mask', 'mask'), slot(pass, 'enabled', 'pass'), slot(uni, 'value', 'uni'),
  ];
  const before = captureSlots(slots);
  renderer.debugMsaa = 0;
  defines.STRAND_LITE = '';
  delete defines.USE_FOG;
  mesh.layers.mask = 0;
  pass.enabled = false;
  uni.value = 0;
  assert.equal(diffSlots(before, captureSlots(slots)).length, 6);
  sideEffects.length = 0;
  assert.equal(restoreSlots(before), 6);
  assert.deepEqual(diffSlots(before, captureSlots(slots)), []);
  assert.equal('STRAND_LITE' in defines, false, 'an absent define is deleted again, not set to undefined');
  assert.equal(defines.USE_FOG, '');
  assert.equal(mesh.layers.mask, 1);
  assert.deepEqual(sideEffects, ['msaa=null'], 'accessor side effect runs once');
  assert.equal(restoreSlots(before), 0, 'restoring an equal state writes nothing');
});

/** A small profile target set built from real three objects (no WebGL). */
function mockTargets(): { t: ProfileTargets; scene: THREE.Scene; city: THREE.Group; state: { lite: boolean; cityLights: boolean } } {
  const scene = new THREE.Scene();
  scene.add(new THREE.DirectionalLight(), new THREE.Object3D(), new THREE.PointLight());
  const city = new THREE.Group();
  city.name = 'City';
  for (const n of ['Towers', 'Roads', 'LampCones']) {
    const m = new THREE.Mesh();
    m.name = n;
    city.add(m);
  }
  const empty = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 4);
  empty.name = 'GatePillar';
  empty.count = 0;
  city.add(empty);
  scene.add(city);
  const rain = new THREE.Mesh();
  rain.name = 'Rain';
  const tracers = new THREE.Mesh();
  tracers.name = 'Tracers';
  tracers.visible = false;
  scene.add(rain, tracers);
  const state = { lite: false, cityLights: false };
  const postMat = new THREE.ShaderMaterial({ uniforms: { uSharpen: { value: 0.5 }, uAnamorphic: { value: 0.3 } } });
  let scale = 1;
  let msaa: number | null = null;
  const rt1 = { samples: 2 };
  const rt2 = { samples: 2 };
  const t: ProfileTargets = {
    scene,
    cityRoot: city,
    renderer: {
      get renderScale(): number { return scale; },
      set renderScale(v: number) { scale = v; },
      get debugMsaa(): number | null { return msaa; },
      set debugMsaa(v: number | null) { msaa = v; rt1.samples = rt2.samples = v ?? 2; },
      composer: { renderTarget1: rt1, renderTarget2: rt2 },
      bloomPass: { enabled: true },
      postFxPass: { enabled: true, material: postMat },
      hdrSanitizePass: { enabled: true },
      viewModelPass: { enabled: true },
    },
    city: {
      uMegaReflEnabled: { value: 1 },
      fxDebug: { streak: { value: 1 } },
      get debugCityLightsOff(): boolean { return state.cityLights; },
      set debugCityLightsOff(v: boolean) { state.cityLights = v; },
      get debugBuildingLiteOn(): boolean { return state.lite; },
      debugBuildingLite(on: boolean): void { state.lite = on; },
    },
    overrides: { lensDropsOff: false },
  };
  return { t, scene, city, state };
}

test('12E-1a toggle list: layer-safe hiding, skips, P3 scope; every toggle restores to the pre-profile snapshot', () => {
  for (const view of PROFILE_VIEWS) {
    const { t, scene, city } = mockTargets();
    const { toggles, skipped } = buildProfileToggles(view, t);
    const ids = toggles.map((x) => x.id);
    for (const id of ['scale75', 'msaa0', 'bloomOff', 'postFxOff', 'hdrSanitizeOff', 'viewModelOff', 'rcasOff', 'anamorphicOff', 'lensDropsOff', 'cityLightsOff', 'roadReflOff', 'scene:City', 'scene:Rain']) {
      assert.ok(ids.includes(id), `${view} ${id}`);
    }
    // Pooled effects are transiently hidden / empty at build time: still toggled (P3 needs rings / particles / tracers).
    assert.ok(ids.includes('scene:Tracers') && !skipped.includes('scene:Tracers'), 'transiently hidden pool is still toggled');
    assert.ok(!ids.some((id) => /^scene:.*(Light|Object3D)/.test(id)), 'lights / moonLight.target are never toggled');
    if (view === 'P3') {
      assert.ok(!ids.some((id) => id.startsWith('city:')), 'P3: no City-mesh sweep');
      assert.ok(!ids.includes('parallaxOff') && !ids.includes('wetStreakOff'));
    } else {
      for (const id of ['parallaxOff', 'wetStreakOff', 'city:Towers', 'city:Roads', 'city:LampCones']) assert.ok(ids.includes(id), `${view} ${id}`);
      assert.ok(skipped.includes('city:GatePillar'), 'count 0 is skipped');
      assert.equal(toggles.find((x) => x.id === 'parallaxOff')?.defines, true, 'parallaxOff warms up');
    }
    const visBefore: boolean[] = [];
    scene.traverse((o) => visBefore.push(o.visible));
    const guard = captureSlots(profileGuardSlots(toggles, t));
    for (const tg of toggles) {
      const snap = captureSlots(tg.slots);
      tg.apply();
      assert.ok(diffSlots(snap, captureSlots(tg.slots)).length > 0, `${tg.id} changes something`);
      if (tg.id === 'scene:City') city.traverse((o) => { if ((o as THREE.Mesh).isMesh && o.name !== 'GatePillar') assert.equal(o.layers.mask, 0); });
      restoreSlots(snap);
    }
    assert.deepEqual(diffSlots(guard, captureSlots(guard.slots)), [], `${view}: all restored`);
    const visAfter: boolean[] = [];
    scene.traverse((o) => visAfter.push(o.visible));
    assert.deepEqual(visAfter, visBefore, 'visible is never written');
    assert.equal(scene.children.length, 6, 'nothing is removed from the scene');
  }
});

test('12E-1a profile sorting (P1 / P2 by saveMean, P3 by saveP95), savePct and noiseMs', () => {
  const m = (mean: number, p95: number) => ({ mean, p50: mean, p95, samples: 90, incomplete: false, cpuMsP50: 1, cpuMsP95: 2 });
  const base = { mean: 10, p50: 10, p95: 14 };
  const mk = () => [profileEntry('a', m(9, 13.9), base), profileEntry('b', m(7, 13.5), base), profileEntry('c', m(9.5, 9), base)];
  assert.deepEqual(sortProfileEntries('P1', mk()).map((e) => e.id), ['b', 'a', 'c']);
  assert.deepEqual(sortProfileEntries('P2', mk()).map((e) => e.id), ['b', 'a', 'c']);
  assert.deepEqual(sortProfileEntries('P3', mk()).map((e) => e.id), ['c', 'b', 'a']);
  const b = profileEntry('b', m(7, 13.5), base);
  assert.equal(b.saveMean, 3);
  assert.equal(b.saveP95, 0.5);
  assert.ok(Math.abs(b.savePct - 0.3) < 1e-12);
  assert.deepEqual(Object.keys(b).sort(), [...PROFILE_ENTRY_KEYS].sort());
  assert.ok(Math.abs(noiseMs([10.2, 9.8, 10.5, 10.1]) - 0.7) < 1e-9);
  assert.equal(noiseMs([]), 0);
});

test('12E-1a strand-profile/1 schema: keys, null cpu fields, validator catches breakage', () => {
  const m = { mean: 10, p50: 10, p95: 12, samples: 90, incomplete: false, cpuMsP50: null, cpuMsP95: null };
  const view = (v: (typeof PROFILE_VIEWS)[number], sector: number): ProfileViewResult => ({
    view: v, sector, n: v === 'P3' ? 180 : 90, base: m, baseMeans: [10, 10.1], baseDriftPct: 0.01, noiseMs: 0.1,
    driftOk: true,
    toggles: [profileEntry('bloomOff', { ...m, mean: 9 }, m)], skipped: ['scene:Tracers'], restored: true, restoreMismatches: [],
  });
  const r: ProfileResult = {
    schema: PROFILE_SCHEMA, commit: 'dev', env: { ...env(), timer: 'fake' }, protocol: { ...PROFILE_PROTOCOL },
    views: [view('P1', 1), view('P2', 4), view('P3', 5)], totalS: 500,
  };
  assert.deepEqual(Object.keys(r.views[0]).sort(), [...PROFILE_VIEW_KEYS].sort());
  assert.deepEqual(validateProfileResult(JSON.parse(JSON.stringify(r))), []);
  const broken = JSON.parse(JSON.stringify(r));
  delete broken.views[2].toggles[0].saveP95;
  broken.views[1].restored = 'yes';
  broken.env.timer = 3;
  delete broken.views[0].driftOk;
  delete broken.protocol.quick;
  const errs = validateProfileResult(broken);
  for (const e of ['views[2].toggles[0].saveP95', 'views[1].restored type', 'env.timer', 'protocol.quick', 'views[0].driftOk']) assert.ok(errs.includes(e), errs.join());
});

test('12E-1a protocol constants: settle 30 > timer ring, N 90 / 180, incomplete after 400, base every 6; quick only with the fake timer', () => {
  assert.deepEqual(PROFILE_PROTOCOL, { settleFrames: 30, viewSettleFrames: 60, nStatic: 90, nBoss: 180, maxFrames: 400, baseEvery: 6, quick: false });
  assert.equal(PROFILE_PROTOCOL_QUICK.quick, true);
  assert.equal(PROFILE_PROTOCOL_QUICK.baseEvery, PROFILE_PROTOCOL.baseEvery);
  assert.equal(PROFILE_PROTOCOL_QUICK.viewSettleFrames, PROFILE_PROTOCOL.viewSettleFrames, 'quick keeps the full view settle');
  const m = readFileSync('src/main.ts', 'utf8');
  assert.match(m, /this\.profileQuick = this\.profileFake && params\.get\('profileQuick'\) === '1';/);
  assert.match(m, /this\.profileFake = this\.profileMode && params\.get\('profileFake'\) === '1';/);
});

// =============================================================================================
// Source contracts: inert unless ?bench=1&profile=1, late look sync untouched
// =============================================================================================
test('12E-1a hooks are inert outside ?bench=1&profile=1; late consumeLook and the 12D-1a camera line untouched', () => {
  const m = readFileSync('src/main.ts', 'utf8');
  assert.match(m, /this\.profileMode = this\.benchMode && params\.get\('profile'\) === '1';/);
  assert.match(m, /if \(this\.benchMode\) this\.attract\.apply\(cam, alpha, realDt\);\n\s*if \(this\.profileRun !== null\) this\.profileApplyPose\(cam\);/);
  assert.match(m, /fx\.rainDrops = 0\.6 \* this\.viewModel\.wetAmount;\n\s*if \(this\.profileRun !== null\) this\.profileFrameHook\(cam, realDt\);\n\s*this\.updateInteract\(frozen\);/);
  assert.match(m, /if \(this\.profileRun !== null\) this\.profileRun\.frame\(rawMs\);/);
  // profileRun is only ever created inside runBench (which returns immediately without ?bench=1).
  assert.equal((m.match(/this\.profileRun = new ProfileRunner/g) ?? []).length, 1);
  const rb = m.slice(m.indexOf('async runBench()'), m.indexOf('async measureIdleRaf()'));
  assert.match(rb, /if \(!this\.benchMode\) return;/);
  assert.ok(rb.includes('this.profileRun = new ProfileRunner'));
  const lateIdx = m.indexOf('this.input.consumeLook(_lateLookDelta);');
  assert.ok(lateIdx > 0 && lateIdx < m.indexOf('if (this.profileRun !== null) this.profileApplyPose(cam);'));
  // P3 pins the boss through the existing bench / debug path (never fxBreakParts → FALLING / DOWNED).
  const pv = m.slice(m.indexOf('private async profileEnterView('), m.indexOf('private profileApplyPose('));
  assert.ok(pv.indexOf('this.benchPlaceBoss();') > 0 && pv.indexOf('this.benchPlaceBoss();') < pv.indexOf('this.fxBossPhase2();'));
  assert.doesNotMatch(pv, /fxBreakParts/);
  assert.match(m.slice(m.indexOf('private profileFrameHook(')), /this\.enemies\.debugPlace\(bi, _dbgP\.x, _dbgP\.y, _dbgP\.z,/);
  // The profiler hides by layers only.
  const p = readFileSync('src/engine/Profile.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(p, /\.visible\s*=(?!=)|\.remove\(|removeFromParent/, 'never writes visible or removes meshes');
  assert.match(p, /o\.layers\.mask = 0/);
});

test('12E-1a city debug gates: streak uniform branch, light cap after nearest-N, building-only STRAND_LITE hook', () => {
  const c = readFileSync('src/world/CityBuilder.ts', 'utf8');
  assert.match(c, /if \(N\.y > 0\.75 && rough < \$\{RENDER\.STREAK_MAX_ROUGHNESS\.toFixed\(2\)\} && uStreakGain > 0\.0\) \{/);
  assert.match(c, /this\.uCityLightCount\.value = this\.debugCityLightsOff \? 0 : take;/);
  assert.match(c, /debugCityLightsOff = false;/);
  const hook = c.slice(c.indexOf('debugBuildingLite(on: boolean): void {'), c.indexOf('get debugBuildingLiteOn()'));
  assert.match(hook, /this\.buildingMat\.defines/);
  assert.match(hook, /this\.buildingMat\.needsUpdate = true;/);
  assert.doesNotMatch(hook, /customProgramCacheKey/);
});

// =============================================================================================
// Director decisions (12E-1a review): run budget, drift flag, P2 pose
// =============================================================================================
test('12E-1a budgetMs: refreshMs when capped, 16.67 ms when uncapped; hitches / framesOverBudget use it', () => {
  assert.equal(benchBudgetMs(false, 6.94), 6.94, 'capped 144 Hz: the display refresh');
  assert.equal(benchBudgetMs(true, 6.06), 16.67, 'uncapped: the 60 fps target, not the fastest-frame time');
  assert.ok(BENCH_ENV_KEYS.includes('budgetMs'));
  // Uncapped run whose fastest decile is 6 ms: against refreshMs every 10 ms frame would be a hitch.
  const rec = new FrameRecorder(64);
  for (let i = 0; i < 60; i++) rec.record(i % 3 === 0 ? 6 : i % 3 === 1 ? 10 : 20, 80);
  const st = refreshStats(rec.dt, rec.n, new Float32Array(64));
  assert.equal(st.refreshMs, 6.06);
  const uncappedS = sectorResult(4, rec, new Float32Array(64), 78, 78, 0, null);
  applyRunRefresh(uncappedS, rec, benchBudgetMs(true, st.refreshMs));
  assert.equal(uncappedS.hitches, 0, '20 ms < 1.5 × 16.67');
  assert.equal(uncappedS.framesOverBudget, 20, '20 ms > 16.67 + 1.5');
  applyRunRefresh(uncappedS, rec, st.refreshMs);
  assert.equal(uncappedS.hitches, 40, 'the inflated count the budget avoids');
  // Capped 60 Hz run: budget = refresh.
  const cap = new FrameRecorder(64);
  for (let i = 0; i < 60; i++) cap.record(i % 10 === 0 ? 33 : 16.7, 80);
  const cs = sectorResult(1, cap, new Float32Array(64), 78, 78, 0, null);
  applyRunRefresh(cs, cap, benchBudgetMs(false, 16.67));
  assert.equal(cs.hitches, 6);
  assert.equal(cs.framesOverBudget, 6);
  assert.equal(cs.hitches33, 0, 'hitches33 unchanged: a 33 ms frame is not > 33.4 ms');
  const m = readFileSync('src/main.ts', 'utf8');
  assert.match(m, /budgetMs: benchBudgetMs\(uncapped, refresh\.refreshMs\),/);
  assert.match(m, /applyRunRefresh\(s, this\.benchRecs\[i\], env\.budgetMs\)/);
});

test('12E-1a driftOk = |baseDriftPct| <= 0.15; the panel warns per view (informational under the fake timer)', () => {
  assert.equal(PROFILE_DRIFT_MAX, 0.15);
  assert.equal(driftWarning({ view: 'P2', baseDriftPct: -0.181 }), 'BASE DRIFT 18.1 % in P2 — RERUN (thermal / background load)');
  const m = { mean: 2, p50: 2, p95: 3, samples: 90, incomplete: false, cpuMsP50: null, cpuMsP95: null };
  const view = (v: (typeof PROFILE_VIEWS)[number], drift: number): ProfileViewResult => ({
    view: v, sector: 1, n: 90, base: m, baseMeans: [2, 2 * (1 + drift)], baseDriftPct: drift, noiseMs: 0.1, driftOk: Math.abs(drift) <= PROFILE_DRIFT_MAX,
    toggles: [], skipped: [], restored: true, restoreMismatches: [],
  });
  const mk = (timer: string): ProfileResult => ({
    schema: PROFILE_SCHEMA, commit: 'dev', env: { ...env(), timer }, protocol: { ...PROFILE_PROTOCOL },
    views: [view('P1', 0.05), view('P2', -0.2), view('P3', 0.15)], totalS: 1,
  });
  const real = profileTable(mk('EXT_disjoint_timer_query_webgl2'));
  assert.ok(real.includes('BASE DRIFT 20.0 % in P2 — RERUN (thermal / background load)'));
  assert.ok(!real.includes('in P1 — RERUN') && !real.includes('in P3 — RERUN'), '0.15 exactly is ok');
  assert.ok(profileTable(mk('fake')).includes('in P2 — RERUN (thermal / background load)  (informational: fake timer)'));
  assert.deepEqual(validateProfileResult(JSON.parse(JSON.stringify(mk('fake')))), []);
  const p = readFileSync('src/engine/Profile.ts', 'utf8');
  assert.match(p, /driftOk: Math\.abs\(drift\) <= PROFILE_DRIFT_MAX,/);
});

test('12E-1a P2 pose: S4 player spawn at eye height, spawn yaw, pitch −5° (no cinematic-path up-look)', () => {
  const m = readFileSync('src/main.ts', 'utf8');
  const pv = m.slice(m.indexOf('private async profileEnterView('), m.indexOf('private profileApplyPose('));
  assert.match(pv, /pose\.pos\.copy\(L\.playerSpawn\)\.setY\(L\.playerSpawn\.y \+ PLAYER\.EYE_HEIGHT\);/);
  assert.match(pv, /pose\.yaw = L\.playerSpawnYaw;/);
  assert.match(pv, /pose\.pitch = view === 'P2' \? PROFILE_P2_PITCH : 0;/);
  assert.doesNotMatch(pv, /cinematicPath/);
  const p = readFileSync('src/engine/Profile.ts', 'utf8');
  assert.match(p, /export const PROFILE_P2_PITCH = \(-5 \* Math\.PI\) \/ 180;/);
  assert.deepEqual(PROFILE_VIEW_SECTOR_CHECK, { P1: 1, P2: 4, P3: 5 });
});
