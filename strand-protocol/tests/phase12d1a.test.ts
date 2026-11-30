/**
 * Phase 12D-1a: render-target-correct program warm-up (pure warmUpScenes + single-flight) and the `?bench=1`
 * statistics / result schema (nearest-rank percentiles, 1 % low FPS, truncation, commit fallback).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type * as THREE from 'three';
import { singleFlight, warmUpScenes, type WarmUpRenderer } from '../src/engine/WarmUp';
import {
  BENCH_ENV_KEYS,
  BENCH_FRAME_CAP,
  BENCH_HITCH_MS,
  BENCH_SCHEMA,
  BENCH_SECTOR_KEYS,
  BENCH_SECTORS,
  FrameRecorder,
  benchCommit,
  frameStats,
  nearestRank,
  sectorResult,
  validateBenchResult,
  type BenchResult,
} from '../src/engine/Bench';

type RT = THREE.WebGLRenderTarget;

/** Mock renderer: logs every call; compileAsync resolves later and links `adds` programs on resolve. */
function mockRenderer(prev: RT | null, adds: number) {
  const log: string[] = [];
  let current: RT | null = prev;
  const programs: unknown[] = [{}, {}, {}];
  const resolvers: (() => void)[] = [];
  const r: WarmUpRenderer & { log: string[]; current: () => RT | null; flush: () => void } = {
    log,
    current: () => current,
    info: { get programs() { return programs; } },
    getRenderTarget: () => current,
    setRenderTarget: (t) => {
      current = t;
      log.push(`set:${t === null ? 'null' : (t as unknown as { name: string }).name}`);
    },
    compileAsync: (scene) => {
      log.push(`compile:${(scene as unknown as { name: string }).name}@${current === null ? 'null' : (current as unknown as { name: string }).name}`);
      return new Promise<unknown>((res) => {
        resolvers.push(() => {
          for (let i = 0; i < adds; i++) programs.push({});
          res(scene);
        });
      });
    },
    flush: () => {
      for (const f of resolvers.splice(0)) f();
    },
  };
  return r;
}

const target = { name: 'readBuffer' } as unknown as RT;
const prevRt = { name: 'prev' } as unknown as RT;
const sceneA = { name: 'scene' } as unknown as THREE.Object3D;
const sceneB = { name: 'vmScene' } as unknown as THREE.Object3D;
const cam = {} as THREE.Camera;

test('12D-1a warmUpScenes: target bound before every compileAsync, prev restored before the first await', async () => {
  const r = mockRenderer(prevRt, 2);
  const p = warmUpScenes(r, target, [
    [sceneA, cam],
    [sceneB, cam],
  ]);
  // Synchronously after the call (nothing awaited yet): every compile ran against the read buffer…
  const compiles = r.log.filter((l) => l.startsWith('compile:'));
  assert.deepEqual(compiles, ['compile:scene@readBuffer', 'compile:vmScene@readBuffer']);
  for (let i = 0; i < r.log.length; i++) {
    if (!r.log[i].startsWith('compile:')) continue;
    assert.equal(r.log[i - 1], 'set:readBuffer', `setRenderTarget(target) directly before ${r.log[i]}`);
  }
  // …and the previous target is already bound again although no compile promise has resolved.
  assert.equal(r.current(), prevRt);
  assert.equal(r.log[r.log.length - 1], 'set:prev');
  r.flush();
  const res = await p;
  assert.equal(res.programsBefore, 3);
  assert.equal(res.programsAfter, 7);
  assert.ok(res.ms >= 0);
  assert.equal(r.current(), prevRt, 'still restored after resolving');
});

test('12D-1a warmUpScenes: a null previous target (screen) is restored too', async () => {
  const r = mockRenderer(null, 0);
  const p = warmUpScenes(r, target, [[sceneA, cam]]);
  assert.equal(r.current(), null);
  r.flush();
  const res = await p;
  assert.equal(res.programsAfter, res.programsBefore);
});

test('12D-1a singleFlight: never two runs at once; calls during a flight share ONE trailing re-run', async () => {
  let runs = 0;
  let active = 0;
  let maxActive = 0;
  const releases: (() => void)[] = [];
  const fn = singleFlight(() => {
    runs++;
    active++;
    maxActive = Math.max(maxActive, active);
    const id = runs;
    return new Promise<number>((res) => {
      releases.push(() => {
        active--;
        res(id);
      });
    });
  });
  const a = fn();
  assert.equal(runs, 1);
  // A "define change" lands while run 1 is in flight: its compile already ran with the old state, so the callers
  // must get a fresh trailing run — shared by every call made during the flight.
  const b = fn();
  const c = fn();
  assert.notEqual(b, a);
  assert.equal(b, c, 'one shared trailing promise');
  assert.equal(runs, 1, 'the trailing run waits for the in-flight one');
  releases.shift()!();
  assert.equal(await a, 1);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runs, 2, 'exactly one trailing run started');
  // A call while the trailing run (2) is in flight queues a new trailing run (3) behind it.
  const e = fn();
  assert.notEqual(e, b);
  releases.shift()!();
  assert.equal(await b, 2);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runs, 3);
  releases.shift()!();
  assert.equal(await e, 3);
  assert.equal(maxActive, 1, 'never two runs at once');
  // Idle again: a call starts at once.
  const d = fn();
  assert.equal(runs, 4);
  releases.shift()!();
  assert.equal(await d, 4);
  // A rejected run clears the guard; the trailing run still happens.
  let n = 0;
  const failing = singleFlight(() => (++n === 1 ? Promise.reject(new Error('x')) : Promise.resolve(n)));
  const f1 = failing();
  const f2 = failing();
  await assert.rejects(f1);
  assert.equal(await f2, 2);
});

test('12D-1a Renderer.warmUp is single-flight and restores before awaiting (source contract)', () => {
  const src = readFileSync('src/engine/Renderer.ts', 'utf8');
  assert.match(src, /warmUpOnce = singleFlight\(/);
  assert.match(src, /warmUpScenes\(this\.renderer, this\.composer\.readBuffer, \[\s*\[this\.scene, this\.camera\],\s*\[this\.viewModelScene, this\.viewModelCamera\],?\s*\]\)/);
  // Code only (doc comments explain why lights / visibility are left alone).
  const w = readFileSync('src/engine/WarmUp.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(w, /\.visible\s*=|\.count\s*=|drawRange/, 'warm-up never toggles visible / count / drawRange');
  assert.doesNotMatch(w, /\blights?\b|PointLight|DirectionalLight|\.intensity/i, 'warm-up never touches lights');
});

test('12D-1a call sites: boot awaits warm-up before #loading hides; death retry never warms up', () => {
  const m = readFileSync('src/main.ts', 'utf8');
  const boot = m.slice(m.indexOf('function boot()'));
  const iWarm = boot.indexOf('await app.warmUp()');
  assert.ok(iWarm > 0, 'boot awaits app.warmUp()');
  assert.ok(iWarm < boot.indexOf("loading?.classList.add('hidden')") && iWarm < boot.indexOf('app.start()'), 'before start() and #loading hides');
  const spawn = m.slice(m.indexOf('private spawnPlayer('), m.indexOf('private interact('));
  assert.doesNotMatch(spawn, /warmUp/, 'spawnPlayer (death retry) never warms up');
  const trans = m.slice(m.indexOf('private updateTransition('), m.indexOf('private showResult('));
  assert.match(trans, /transitionWarming\) return;/, 'transitionT frozen while warming');
  assert.ok(trans.indexOf('warmUp()') < trans.indexOf("classList.remove('on')"), 'fader removed only after the warm-up resolves');
});

// =============================================================================================
// Bench statistics
// =============================================================================================
test('12D-1a nearest-rank percentiles differ from interpolation and match sorted[ceil(p/100·n) − 1]', () => {
  const s = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(nearestRank(s, 10, 50), 5); // interpolated median would be 5.5
  assert.equal(nearestRank(s, 10, 95), 10); // interpolated p95 would be 9.55
  assert.equal(nearestRank(s, 10, 99), 10);
  assert.equal(nearestRank(s, 10, 10), 1);
  const st = frameStats(Float32Array.from([10, 1, 9, 2, 8, 3, 7, 4, 6, 5]), 10, new Float32Array(10));
  assert.equal(st.p50Ms, 5);
  assert.equal(st.p95Ms, 10);
  assert.equal(st.maxMs, 10);
  assert.equal(st.meanMs, 5.5);
});

test('12D-1a low1Fps = 1000 / mean(slowest 1 % dt), not mean(1000 / dt); hitches > 33.4 ms', () => {
  const n = 200;
  const dt = new Float32Array(n).fill(16);
  dt[17] = 50;
  dt[123] = 100;
  const st = frameStats(dt, n, new Float32Array(n));
  // Slowest ceil(0.01·200) = 2 frames: mean 75 ms → 13.33 FPS (mean of 1000/dt would be 15).
  assert.ok(Math.abs(st.low1Fps - 1000 / 75) < 1e-6, String(st.low1Fps));
  assert.ok(Math.abs(st.low1Fps - (1000 / 50 + 1000 / 100) / 2) > 1);
  assert.equal(st.hitches, 2);
  // Plain numbers: a Float32Array would store 33.4 as 33.4000015 (> 33.4).
  const edge = frameStats([BENCH_HITCH_MS, 33.5], 2, new Float32Array(2));
  assert.equal(edge.hitches, 1, 'exactly 33.4 ms is not a hitch');
});

test('12D-1a FrameRecorder: 12000 cap, truncated beyond, frames counts every offered frame', () => {
  const rec = new FrameRecorder();
  assert.equal(rec.dt.length, BENCH_FRAME_CAP);
  for (let i = 0; i < BENCH_FRAME_CAP; i++) rec.record(16.6, 80);
  assert.equal(rec.truncated, false);
  rec.record(16.6, 80);
  assert.equal(rec.truncated, true);
  assert.equal(rec.n, BENCH_FRAME_CAP);
  assert.equal(rec.frames, BENCH_FRAME_CAP + 1);
  rec.reset();
  assert.equal(rec.truncated, false);
  assert.equal(rec.frames, 0);
});

test('12D-1a bench JSON schema: keys, types, programsDelta, commit fallback (no vite define in tests)', () => {
  assert.equal(benchCommit(), 'dev');
  const rec = new FrameRecorder(64);
  for (let i = 0; i < 40; i++) rec.record(16 + (i % 5), 70 + (i % 3));
  const sectors = BENCH_SECTORS.map((s) => sectorResult(s, rec, new Float32Array(64), 78, 78, 1234, null));
  for (const s of sectors) {
    assert.deepEqual(Object.keys(s).sort(), [...BENCH_SECTOR_KEYS].sort());
    assert.equal(s.programsDelta, 0);
    assert.equal(s.callsMax, 72);
    assert.equal(s.gpuMsP50, null);
    assert.equal(s.frames, 40);
  }
  const r: BenchResult = {
    schema: BENCH_SCHEMA,
    commit: 'dev',
    env: {
      userAgent: 'ua', gpuRenderer: 'masked', gpuVendor: 'masked', canvasW: 640, canvasH: 360, dpr: 1,
      quality: 'HIGH', lowLatency: false, msaaSamples: 2, commit: 'dev',
      // 12E-1a schema v2 env fields.
      uncapped: false, idleRafMs: 16.67, refreshMs: 16.67, refreshMsRaw: 16.6, refreshHz: 60, vrrSuspect: false, budgetMs: 16.67,
    },
    sectors,
    totalS: 95,
  };
  assert.deepEqual(Object.keys(r.env).sort(), [...BENCH_ENV_KEYS].sort());
  const parsed = JSON.parse(JSON.stringify(r));
  assert.deepEqual(validateBenchResult(parsed), []);
  const broken = JSON.parse(JSON.stringify(r));
  delete broken.sectors[1].low1Fps;
  broken.env.dpr = '1';
  const errs = validateBenchResult(broken);
  assert.ok(errs.includes('sectors[1].low1Fps'), errs.join());
  assert.ok(errs.includes('env.dpr type'), errs.join());
});

test('12D-1a bench is inert without ?bench=1 (gated hooks only)', () => {
  const m = readFileSync('src/main.ts', 'utf8');
  assert.match(m, /this\.benchMode = params\.get\('bench'\) === '1'/);
  assert.match(m, /if \(this\.benchMode\) this\.attract\.apply\(cam, alpha, realDt\);/);
  assert.match(m, /this\.input\.gameplayEnabled = playing && !this\.benchMode;/);
  // The late pre-render look sync is still there, untouched, before the player camera update.
  const lateIdx = m.indexOf('this.input.consumeLook(_lateLookDelta);');
  assert.ok(lateIdx > 0 && lateIdx < m.indexOf('if (this.benchMode) this.attract.apply('));
  const p = readFileSync('src/player/PlayerController.ts', 'utf8');
  assert.match(p, /if \(this\.state === 'DEAD' \|\| this\.invulnerable\) return;/);
  assert.match(p, /invulnerable = false;/);
});
