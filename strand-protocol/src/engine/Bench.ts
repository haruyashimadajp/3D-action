/**
 * PHASE 12D-1a — `?bench=1` real-GPU baseline (the player runs it on their own PC, see BENCH.md).
 *
 * The run itself is orchestrated by main.ts (normal sector path incl. the warming hold, PLAYING with an invulnerable
 * player, gameplay input off, AttractCamera on `layout.cinematicPath`, HUD + view model visible). This module holds
 * the pure / reusable parts:
 *  - FrameRecorder: raw rAF deltas (not the 50 ms-clamped realDt) + draw calls into preallocated typed arrays;
 *  - frameStats(): nearest-rank percentiles, max, 1 % low FPS (1000 / mean of the slowest 1 % frame times),
 *    hitches (> 33.4 ms; exported as `hitches33` since schema v2);
 *  - 12E-1a refreshStats(): run-level refresh detection (median of the lowest-decile deltas, snapped within ±5 %),
 *    refreshCounts(): refresh-relative hitches (> 1.5 × refresh) and frames over budget (> refresh + 1.5 ms);
 *  - FrameProbe: CPU submission time (performance.now() around composer.render()) + the optional GPU timer, or the
 *    `&profileFake=1` stand-in (CPU time incl. gl.finish(), for SwiftShader which has no timer query);
 *  - GpuTimer: EXT_disjoint_timer_query_webgl2 ring around composer.render() (never nested, read only when
 *    QUERY_RESULT_AVAILABLE, discarded on GPU_DISJOINT_EXT);
 *  - the result schema, its validator (tests) and the ASCII results panel with COPY JSON.
 * Everything on the per-frame path is allocation-free.
 */

/** Sectors measured, in order. */
export const BENCH_SECTORS: readonly number[] = [1, 3, 4, 5];
/** Recorded seconds per sector (after the warming hold + settle). */
export const BENCH_RECORD_S = 20;
/** Settle wait after the warming hold before recording (s). */
export const BENCH_SETTLE_S = 1.0;
/** Frame-time samples per sector (20 s at 600 Hz). */
export const BENCH_FRAME_CAP = 12000;
/** Catalogue effect cadence and lightning cadence (s), boss placement time in Sector 5 (s). */
export const BENCH_FIRE_EVERY_S = 0.5;
export const BENCH_LIGHTNING_EVERY_S = 4;
export const BENCH_BOSS_AT_S = 5;
/** Effects are fired this far ahead of the camera (m), cycling through the range. */
export const BENCH_FIRE_MIN_M = 6;
export const BENCH_FIRE_MAX_M = 20;
/** A frame slower than this is a hitch (ms; two 60 Hz vsync intervals). */
export const BENCH_HITCH_MS = 33.4;
export const BENCH_SCHEMA = 'strand-bench/2';
/** 12E-1a standard display intervals (ms) a detected refresh snaps to (only within ±REFRESH_SNAP_TOL). */
export const REFRESH_SNAP_MS: readonly number[] = [4.17, 6.06, 6.94, 8.33, 10.0, 11.11, 13.33, 16.67, 20.0, 33.33];
export const REFRESH_SNAP_TOL = 0.05;
/** Lowest-decile spread ((max − min) of the decile after dropping the fastest 1 %, relative to its median) above which VRR is suspected. */
export const REFRESH_VRR_SPREAD = 0.15;
/** Refresh-relative hitch factor and over-budget slack (ms). */
export const HITCH_REFRESH_FACTOR = 1.5;
export const OVER_BUDGET_SLACK_MS = 1.5;
/** 12E-1a director decision: frame budget of an uncapped run (the 60 fps target; refreshMs is then not a display refresh). */
export const UNCAPPED_BUDGET_MS = 16.67;
/** Uncapped when the idle rAF median is below this share of the detected refresh. */
export const UNCAPPED_FRAC = 0.8;
/** Idle rAF frames sampled before the run (no rendering) for the uncapped check. */
export const IDLE_RAF_FRAMES = 90;
/** 12E-1a render scales a `?bench=1&scale=` may request (12E-1b uses the same whitelist). */
export const RENDER_SCALES: readonly number[] = [1, 0.85, 0.75, 0.67];
/** GPU timer ring size (≥ 4 queries in flight). */
export const GPU_TIMER_RING = 6;

/** Records one sector's frames: raw rAF delta (ms) + `renderer.info.render.calls`. */
export class FrameRecorder {
  readonly dt: Float32Array;
  readonly calls: Uint16Array;
  n = 0;
  /** Frames offered beyond the capacity (`truncated` when > 0). */
  dropped = 0;

  constructor(capacity = BENCH_FRAME_CAP) {
    this.dt = new Float32Array(capacity);
    this.calls = new Uint16Array(capacity);
  }

  get truncated(): boolean {
    return this.dropped > 0;
  }

  /** Total frames offered (recorded + dropped). */
  get frames(): number {
    return this.n + this.dropped;
  }

  reset(): void {
    this.n = 0;
    this.dropped = 0;
  }

  record(dtMs: number, calls: number): void {
    if (this.n >= this.dt.length) {
      this.dropped++;
      return;
    }
    this.dt[this.n] = dtMs;
    this.calls[this.n] = calls > 65535 ? 65535 : calls;
    this.n++;
  }
}

/** Nearest-rank percentile of an ascending `sorted[0..n)`: sorted[ceil(p/100·n) − 1] (n ≥ 1). */
export function nearestRank(sorted: ArrayLike<number>, n: number, pct: number): number {
  if (n <= 0) return 0;
  const k = Math.min(n, Math.max(1, Math.ceil((pct / 100) * n)));
  return sorted[k - 1];
}

export interface FrameStats {
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
  /** 1000 / mean(slowest ceil(0.01·n) frame times) — NOT mean(1000 / dt). */
  low1Fps: number;
  hitches: number;
}

/** Frame-time statistics of `dt[0..n)`; `scratch` (≥ n) receives the sorted copy. */
export function frameStats(dt: ArrayLike<number>, n: number, scratch: Float32Array): FrameStats {
  if (n <= 0) return { p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, meanMs: 0, low1Fps: 0, hitches: 0 };
  let sum = 0;
  let hitches = 0;
  for (let i = 0; i < n; i++) {
    const v = dt[i];
    scratch[i] = v;
    sum += v;
    if (v > BENCH_HITCH_MS) hitches++;
  }
  const s = scratch.subarray(0, n);
  s.sort();
  const slow = Math.ceil(0.01 * n);
  let slowSum = 0;
  for (let i = n - slow; i < n; i++) slowSum += s[i];
  const slowMean = slowSum / slow;
  return {
    p50Ms: nearestRank(s, n, 50),
    p95Ms: nearestRank(s, n, 95),
    p99Ms: nearestRank(s, n, 99),
    maxMs: s[n - 1],
    meanMs: sum / n,
    low1Fps: slowMean > 0 ? 1000 / slowMean : 0,
    hitches,
  };
}

export interface RefreshStats {
  /** Median of the lowest-decile deltas (ms). */
  refreshMsRaw: number;
  /** refreshMsRaw snapped to the nearest REFRESH_SNAP_MS entry when within ±5 %, else refreshMsRaw. */
  refreshMs: number;
  refreshHz: number;
  /** Lowest-decile spread > 15 % (variable refresh, or an unstable run). */
  vrrSuspect: boolean;
}

/**
 * 12E-1a run-level refresh detection over every recorded frame `dt[0..n)` (called once per run; `scratch` ≥ n).
 * Missed frames (2×, 3× the interval) never reach the lowest decile, so a 60 Hz run with 30 % misses still reads 16.67.
 */
export function refreshStats(dt: ArrayLike<number>, n: number, scratch: Float32Array): RefreshStats {
  if (n <= 0) return { refreshMsRaw: 0, refreshMs: 0, refreshHz: 0, vrrSuspect: false };
  for (let i = 0; i < n; i++) scratch[i] = dt[i];
  const s = scratch.subarray(0, n);
  s.sort();
  const d = Math.max(1, Math.ceil(0.1 * n));
  const raw = nearestRank(s, d, 50);
  // Spread over the lowest decile after dropping the fastest 1 % (one catch-up delta never flags VRR).
  const k0 = Math.min(n - d, Math.floor(0.01 * n));
  const lo = s[k0];
  const hi = s[k0 + d - 1];
  let refreshMs = raw;
  let best = Infinity;
  for (const c of REFRESH_SNAP_MS) {
    const e = Math.abs(raw - c) / c;
    if (e <= REFRESH_SNAP_TOL && e < best) {
      best = e;
      refreshMs = c;
    }
  }
  return {
    refreshMsRaw: raw,
    refreshMs,
    refreshHz: refreshMs > 0 ? 1000 / refreshMs : 0,
    vrrSuspect: raw > 0 && (hi - lo) / raw > REFRESH_VRR_SPREAD,
  };
}

/** Refresh-relative counts of `dt[0..n)`: hitches (> 1.5 × refreshMs) and framesOverBudget (> refreshMs + 1.5 ms). */
export function refreshCounts(dt: ArrayLike<number>, n: number, refreshMs: number): { hitches: number; framesOverBudget: number } {
  let hitches = 0;
  let over = 0;
  const hitchMs = HITCH_REFRESH_FACTOR * refreshMs;
  const budgetMs = refreshMs + OVER_BUDGET_SLACK_MS;
  for (let i = 0; i < n; i++) {
    const v = dt[i];
    if (v > hitchMs) hitches++;
    if (v > budgetMs) over++;
  }
  return { hitches, framesOverBudget: over };
}

/**
 * Uncapped = the idle rAF median (no rendering) is below 0.8 × the detected refresh AND below 0.8 × the fastest
 * standard interval (4.17 ms): a vsync-capped idle loop runs at the display refresh, so a run whose frames all miss
 * vsync (a slow GPU, SwiftShader) is not mistaken for an uncapped one. (A > 300 Hz display would read as uncapped.)
 */
export function isUncapped(idleRafMedianMs: number, refreshMs: number): boolean {
  return idleRafMedianMs > 0 && refreshMs > 0 && idleRafMedianMs < UNCAPPED_FRAC * Math.min(refreshMs, REFRESH_SNAP_MS[0]);
}

/**
 * Frame budget for hitches / framesOverBudget: the detected refresh when vsync-capped; the 60 fps target (16.67 ms) when
 * uncapped, where the run-level refreshMs is only the fastest-frame time.
 */
export function benchBudgetMs(uncapped: boolean, refreshMs: number): number {
  return uncapped ? UNCAPPED_BUDGET_MS : refreshMs;
}

/**
 * 12E-1a render scale for `?bench=1` / `?profile=1` runs: always 1 with `profile=1`; `bench=1` honours a whitelisted
 * `?scale=`; every other session stays at 1 (12E-1b AUTO never reaches the measured runs).
 */
export function benchRenderScale(params: URLSearchParams): number {
  if (params.get('bench') !== '1' || params.get('profile') === '1') return 1;
  const v = Number(params.get('scale'));
  return RENDER_SCALES.includes(v) ? v : 1;
}

export interface BenchSectorResult {
  sector: number;
  frames: number;
  truncated: boolean;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
  low1Fps: number;
  /** Frames > 1.5 × env.budgetMs (12E-1a; the 12D-1a 33.4 ms count is `hitches33`). */
  hitches: number;
  /** frameStats() count of frames > 33.4 ms (schema v1 `hitches`). */
  hitches33: number;
  /** Frames > env.budgetMs + 1.5 ms. */
  framesOverBudget: number;
  callsAvg: number;
  callsMax: number;
  programsStart: number;
  programsEnd: number;
  programsDelta: number;
  warmUpMs: number;
  gpuMsP50: number | null;
  gpuMsP95: number | null;
  gpuMsP99: number | null;
  /** CPU submission time (performance.now() around composer.render()). */
  cpuMsP50: number | null;
  cpuMsP95: number | null;
  /** Render scale of the run (always 1 in 12E-1a unless `?bench=1&scale=`). */
  renderScale: number;
  /** renderer.info.memory deltas from record start to sector end (first-use uploads show up here). */
  texturesDelta: number;
  geometriesDelta: number;
}

export interface BenchEnv {
  userAgent: string;
  gpuRenderer: string;
  gpuVendor: string;
  canvasW: number;
  canvasH: number;
  /** Effective device pixel ratio (includes any render scale). */
  dpr: number;
  quality: string;
  lowLatency: boolean;
  msaaSamples: number;
  commit: string;
  /** Idle rAF median < 0.8 × refreshMs (vsync / frame limit off): GPU ms are valid headroom only then. */
  uncapped: boolean;
  /** Median idle rAF delta measured before the run with nothing rendering (ms). */
  idleRafMs: number;
  /** Run-level refreshStats() over every recorded frame. */
  refreshMs: number;
  refreshMsRaw: number;
  refreshHz: number;
  vrrSuspect: boolean;
  /** Budget the refresh-relative counts use: refreshMs when capped, 16.67 ms (60 fps target) when uncapped. */
  budgetMs: number;
}

export interface BenchResult {
  schema: string;
  commit: string;
  env: BenchEnv;
  sectors: BenchSectorResult[];
  totalS: number;
}

export const BENCH_SECTOR_KEYS: readonly (keyof BenchSectorResult)[] = [
  'sector', 'frames', 'truncated', 'p50Ms', 'p95Ms', 'p99Ms', 'maxMs', 'meanMs', 'low1Fps', 'hitches',
  'callsAvg', 'callsMax', 'programsStart', 'programsEnd', 'programsDelta', 'warmUpMs', 'gpuMsP50', 'gpuMsP95',
  'hitches33', 'framesOverBudget', 'gpuMsP99', 'cpuMsP50', 'cpuMsP95', 'renderScale', 'texturesDelta', 'geometriesDelta',
];
/** Sector fields that are `null` when unmeasured (no timer query / no samples). */
export const BENCH_NULLABLE_KEYS: readonly (keyof BenchSectorResult)[] = ['gpuMsP50', 'gpuMsP95', 'gpuMsP99', 'cpuMsP50', 'cpuMsP95'];
export const BENCH_ENV_KEYS: readonly (keyof BenchEnv)[] = [
  'userAgent', 'gpuRenderer', 'gpuVendor', 'canvasW', 'canvasH', 'dpr', 'quality', 'lowLatency', 'msaaSamples', 'commit',
  'uncapped', 'idleRafMs', 'refreshMs', 'refreshMsRaw', 'refreshHz', 'vrrSuspect', 'budgetMs',
];

/** Env-block problems (shared by the bench and profile validators). */
export function validateBenchEnv(env: Record<string, unknown> | undefined, errs: string[]): void {
  if (!env || typeof env !== 'object') {
    errs.push('env');
    return;
  }
  for (const k of BENCH_ENV_KEYS) if (!(k in env)) errs.push(`env.${k}`);
  for (const k of ['userAgent', 'gpuRenderer', 'gpuVendor', 'quality', 'commit']) if (typeof env[k] !== 'string') errs.push(`env.${k} type`);
  for (const k of ['canvasW', 'canvasH', 'dpr', 'msaaSamples', 'idleRafMs', 'refreshMs', 'refreshMsRaw', 'refreshHz', 'budgetMs']) {
    if (typeof env[k] !== 'number' || !Number.isFinite(env[k] as number)) errs.push(`env.${k} type`);
  }
  for (const k of ['lowLatency', 'uncapped', 'vrrSuspect']) if (typeof env[k] !== 'boolean') errs.push(`env.${k} type`);
}

/** Schema check for a parsed bench JSON; returns the list of problems (empty = valid). */
export function validateBenchResult(o: unknown): string[] {
  const errs: string[] = [];
  const r = o as Partial<BenchResult> | null;
  if (!r || typeof r !== 'object') return ['not an object'];
  if (r.schema !== BENCH_SCHEMA) errs.push('schema');
  if (typeof r.commit !== 'string') errs.push('commit');
  if (typeof r.totalS !== 'number') errs.push('totalS');
  validateBenchEnv(r.env as unknown as Record<string, unknown> | undefined, errs);
  if (!Array.isArray(r.sectors) || r.sectors.length !== BENCH_SECTORS.length) errs.push('sectors');
  else {
    r.sectors.forEach((s, i) => {
      const rec = s as unknown as Record<string, unknown>;
      for (const k of BENCH_SECTOR_KEYS) if (!(k in rec)) errs.push(`sectors[${i}].${k}`);
      for (const k of BENCH_SECTOR_KEYS) {
        const v = rec[k];
        if (k === 'truncated') {
          if (typeof v !== 'boolean') errs.push(`sectors[${i}].${k} type`);
        } else if (BENCH_NULLABLE_KEYS.includes(k)) {
          if (v !== null && typeof v !== 'number') errs.push(`sectors[${i}].${k} type`);
        } else if (typeof v !== 'number' || !Number.isFinite(v)) errs.push(`sectors[${i}].${k} type`);
      }
    });
  }
  return errs;
}

/** Commit hash baked in by vite `define` (the test bundler applies none → 'dev'). */
export function benchCommit(): string {
  return typeof __STRAND_COMMIT__ !== 'undefined' ? __STRAND_COMMIT__ : 'dev';
}

/** Unmasked GPU strings (WEBGL_debug_renderer_info) or "masked". */
export function gpuStrings(gl: WebGL2RenderingContext): { renderer: string; vendor: string } {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  if (!ext) return { renderer: 'masked', vendor: 'masked' };
  return {
    renderer: String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? 'masked'),
    vendor: String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) ?? 'masked'),
  };
}

interface TimerQueryExt {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

/**
 * GPU frame timer: a preallocated ring of WebGLQuery around composer.render(). `begin()` first harvests every
 * finished query (QUERY_RESULT_AVAILABLE), discarding all pending results on GPU_DISJOINT_EXT, then starts the next
 * free slot (skips the frame when the ring is full). Never nested; allocation-free per frame.
 */
export class GpuTimer {
  readonly samples = new Float32Array(BENCH_FRAME_CAP);
  n = 0;
  private readonly queries: WebGLQuery[] = [];
  /** 0 free · 1 pending · 2 pending but tainted by a GPU_DISJOINT event (discard). */
  private readonly pending = new Uint8Array(GPU_TIMER_RING);
  private head = 0;
  private active = -1;

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ext: TimerQueryExt,
  ) {
    for (let i = 0; i < GPU_TIMER_RING; i++) {
      const q = gl.createQuery();
      if (!q) throw new Error('createQuery failed');
      this.queries.push(q);
    }
  }

  /** null when EXT_disjoint_timer_query_webgl2 is unavailable (gpuMs* then reported as null). */
  static create(gl: WebGL2RenderingContext): GpuTimer | null {
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt | null;
    if (!ext) return null;
    try {
      return new GpuTimer(gl, ext);
    } catch {
      return null;
    }
  }

  resetSamples(): void {
    this.n = 0;
  }

  private harvest(): void {
    const gl = this.gl;
    // Reading GPU_DISJOINT_EXT clears it: every query pending now (1) is tainted → 2 = discard once available.
    if (gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean) {
      for (let i = 0; i < GPU_TIMER_RING; i++) if (this.pending[i] === 1) this.pending[i] = 2;
    }
    for (let k = 0; k < GPU_TIMER_RING; k++) {
      const i = (this.head + k) % GPU_TIMER_RING;
      const st = this.pending[i];
      if (!st) continue;
      const q = this.queries[i];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
      this.pending[i] = 0;
      if (st === 2) continue;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (this.n < this.samples.length) this.samples[this.n++] = ns / 1e6;
    }
  }

  begin(): void {
    this.harvest();
    const i = this.head;
    if (this.pending[i]) {
      this.active = -1;
      return;
    }
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.queries[i]);
    this.active = i;
  }

  end(): void {
    if (this.active < 0) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending[this.active] = 1;
    this.head = (this.active + 1) % GPU_TIMER_RING;
    this.active = -1;
  }
}

/** Any per-frame sample ring (GpuTimer, FrameProbe CPU / fake samples). */
export interface SampleSource {
  readonly samples: Float32Array;
  readonly n: number;
}

/** A plain growable-to-capacity sample buffer (allocation-free per push). */
export class SampleBuffer implements SampleSource {
  readonly samples: Float32Array;
  n = 0;
  constructor(capacity = BENCH_FRAME_CAP) {
    this.samples = new Float32Array(capacity);
  }
  push(v: number): void {
    if (this.n < this.samples.length) this.samples[this.n++] = v;
  }
  reset(): void {
    this.n = 0;
  }
}

/**
 * 12E-1a frame probe installed as `Renderer.gpuTimer` (?bench / ?profile only): `begin()` / `end()` bracket
 * composer.render(). Records the CPU submission time and drives the real GPU timer when present. With `fake` (the
 * `&profileFake=1` SwiftShader stand-in) it also calls gl.finish() and stores the CPU time incl. the finish as the
 * "GPU" sample. Allocation-free per frame.
 */
export class FrameProbe {
  readonly cpu: SampleBuffer;
  private readonly fakeGpu: SampleBuffer | null;
  private t0 = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly timer: GpuTimer | null,
    fake: boolean,
    capacity = BENCH_FRAME_CAP,
  ) {
    this.cpu = new SampleBuffer(capacity);
    this.fakeGpu = fake ? new SampleBuffer(capacity) : null;
  }

  /** True when GPU samples exist (a real timer query or the fake stand-in). */
  get hasGpu(): boolean {
    return this.timer !== null || this.fakeGpu !== null;
  }

  get isFake(): boolean {
    return this.fakeGpu !== null;
  }

  /** The GPU sample source (fake when `fake`, else the timer); null without either. */
  get gpu(): SampleSource | null {
    return this.fakeGpu ?? this.timer;
  }

  resetSamples(): void {
    this.cpu.reset();
    this.fakeGpu?.reset();
    this.timer?.resetSamples();
  }

  begin(): void {
    this.t0 = performance.now();
    if (this.timer) this.timer.begin();
  }

  end(): void {
    const t1 = performance.now();
    if (this.timer) this.timer.end();
    this.cpu.push(t1 - this.t0);
    if (this.fakeGpu) {
      this.gl.finish();
      this.fakeGpu.push(performance.now() - this.t0);
    }
  }
}

/** Run-level / sector extras for schema v2 (all optional so 12D-1a call sites keep working). */
export interface SectorExtra {
  cpu?: SampleSource | null;
  /** Budget (ms) for the refresh-relative counts; default = this sector's own refreshStats() (replaced by applyRunRefresh). */
  refreshMs?: number;
  renderScale?: number;
  texturesStart?: number;
  texturesEnd?: number;
  geometriesStart?: number;
  geometriesEnd?: number;
}

/** Builds one sector's result from the recorder (+ optional GPU samples). Called once per sector (not per frame). */
export function sectorResult(
  sector: number,
  rec: FrameRecorder,
  scratch: Float32Array,
  programsStart: number,
  programsEnd: number,
  warmUpMs: number,
  gpu: SampleSource | null,
  extra: SectorExtra = {},
): BenchSectorResult {
  const refreshMs = extra.refreshMs ?? refreshStats(rec.dt, rec.n, scratch).refreshMs;
  const rc = refreshCounts(rec.dt, rec.n, refreshMs);
  const st = frameStats(rec.dt, rec.n, scratch);
  let callSum = 0;
  let callMax = 0;
  for (let i = 0; i < rec.n; i++) {
    callSum += rec.calls[i];
    if (rec.calls[i] > callMax) callMax = rec.calls[i];
  }
  let gpu50: number | null = null;
  let gpu95: number | null = null;
  let gpu99: number | null = null;
  if (gpu && gpu.n > 0) {
    const g = frameStats(gpu.samples, gpu.n, scratch);
    gpu50 = g.p50Ms;
    gpu95 = g.p95Ms;
    gpu99 = g.p99Ms;
  }
  let cpu50: number | null = null;
  let cpu95: number | null = null;
  const cpu = extra.cpu;
  if (cpu && cpu.n > 0) {
    const c = frameStats(cpu.samples, cpu.n, scratch);
    cpu50 = c.p50Ms;
    cpu95 = c.p95Ms;
  }
  return {
    sector,
    frames: rec.frames,
    truncated: rec.truncated,
    p50Ms: st.p50Ms,
    p95Ms: st.p95Ms,
    p99Ms: st.p99Ms,
    maxMs: st.maxMs,
    meanMs: st.meanMs,
    low1Fps: st.low1Fps,
    hitches: rc.hitches,
    hitches33: st.hitches,
    framesOverBudget: rc.framesOverBudget,
    callsAvg: rec.n > 0 ? callSum / rec.n : 0,
    callsMax: callMax,
    programsStart,
    programsEnd,
    programsDelta: programsEnd - programsStart,
    warmUpMs,
    gpuMsP50: gpu50,
    gpuMsP95: gpu95,
    gpuMsP99: gpu99,
    cpuMsP50: cpu50,
    cpuMsP95: cpu95,
    renderScale: extra.renderScale ?? 1,
    texturesDelta: (extra.texturesEnd ?? 0) - (extra.texturesStart ?? 0),
    geometriesDelta: (extra.geometriesEnd ?? 0) - (extra.geometriesStart ?? 0),
  };
}

/** Re-applies the run-level budget (benchBudgetMs) to a finished sector (once per run, after refreshStats over every frame). */
export function applyRunRefresh(s: BenchSectorResult, rec: FrameRecorder, budgetMs: number): void {
  const rc = refreshCounts(rec.dt, rec.n, budgetMs);
  s.hitches = rc.hitches;
  s.framesOverBudget = rc.framesOverBudget;
}

/** Idle rAF median (ms) over IDLE_RAF_FRAMES bare frames (nothing rendered; ?bench / ?profile boot only). */
export function measureIdleRaf(frames = IDLE_RAF_FRAMES): Promise<number> {
  return new Promise((resolve) => {
    const dts = new Float32Array(frames);
    let n = -1;
    let last = 0;
    const step = (now: number): void => {
      if (n >= 0) dts[n] = now - last;
      last = now;
      n++;
      if (n < frames) requestAnimationFrame(step);
      else {
        dts.sort();
        resolve(nearestRank(dts, frames, 50));
      }
    };
    requestAnimationFrame(step);
  });
}

/** Shown whenever the run was vsync-capped. */
export const CAPPED_WARNING = 'CAPPED BY VSYNC — GPU ms UNDER-REPORT HEADROOM';

export function pad(s: string, n: number): string {
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

export function f1(v: number | null): string {
  return v === null ? 'n/a' : v.toFixed(1);
}

/** ASCII summary table (also used by the results panel). */
export function benchTable(r: BenchResult): string {
  const rows = [
    'STRAND // PROTOCOL BENCH  ' + r.commit,
    'GPU   ' + r.env.gpuRenderer,
    'VIEW  ' + r.env.canvasW + 'x' + r.env.canvasH + ' @' + r.env.dpr.toFixed(2) + '  ' + r.env.quality + '  MSAA ' + r.env.msaaSamples + (r.env.lowLatency ? '  LOW LATENCY' : ''),
    'SYNC  refresh ' + r.env.refreshMs.toFixed(2) + ' ms (' + r.env.refreshHz.toFixed(0) + ' Hz)  budget ' + r.env.budgetMs.toFixed(2) + ' ms' + (r.env.vrrSuspect ? '  VRR?' : '') +
      (r.env.uncapped ? '  UNCAPPED' : '  ' + CAPPED_WARNING),
    '',
    pad('SECTOR', 8) + pad('P50', 8) + pad('P95', 8) + pad('P99', 8) + pad('MAX', 8) + pad('1%LOW', 8) + pad('HITCH', 7) + pad('H33', 5) + pad('OVER', 6) +
      pad('CALLS', 7) + pad('GPU50', 7) + pad('GPU95', 7) + pad('CPU50', 7) + pad('TEX+', 6) + 'PROG',
  ];
  for (const s of r.sectors) {
    rows.push(
      pad('S' + s.sector, 8) + pad(f1(s.p50Ms), 8) + pad(f1(s.p95Ms), 8) + pad(f1(s.p99Ms), 8) + pad(f1(s.maxMs), 8) +
        pad(f1(s.low1Fps), 8) + pad(String(s.hitches), 7) + pad(String(s.hitches33), 5) + pad(String(s.framesOverBudget), 6) +
        pad(String(Math.round(s.callsAvg)), 7) + pad(f1(s.gpuMsP50), 7) + pad(f1(s.gpuMsP95), 7) + pad(f1(s.cpuMsP50), 7) + pad(String(s.texturesDelta), 6) +
        (s.programsDelta === 0 ? '0' : '+' + s.programsDelta) + (s.truncated ? ' (TRUNCATED)' : ''),
    );
  }
  rows.push('', 'Frame times in ms (raw rAF deltas). 1%LOW in FPS. HITCH > 1.5 x budget, H33 > 33.4 ms, OVER > budget + 1.5 ms. Total ' + r.totalS.toFixed(1) + ' s.');
  return rows.join('\n');
}

/** Full-screen results panel with COPY JSON (inline styles; pointer events on, above every overlay). */
export function showBenchPanel(r: BenchResult, json: string): void {
  showResultPanel(benchTable(r), json);
}

/** Shared results panel: an ASCII table + COPY JSON (bench and profile). */
export function showResultPanel(table: string, json: string): void {
  const panel = document.createElement('div');
  panel.id = 'bench-panel';
  panel.style.cssText =
    'position:fixed;inset:0;z-index:100;display:flex;flex-direction:column;align-items:center;justify-content:safe center;gap:16px;overflow:auto;padding:16px;box-sizing:border-box;' +
    'background:rgba(3,8,14,0.94);color:#bff8ff;font:12px/1.5 "JetBrains Mono",Consolas,monospace;pointer-events:auto;';
  const pre = document.createElement('pre');
  pre.style.cssText = 'margin:0;padding:16px 20px;border:1px solid rgba(127,244,255,0.5);max-width:94vw;overflow:auto;white-space:pre;';
  pre.textContent = table;
  const btn = document.createElement('button');
  btn.textContent = 'COPY JSON';
  btn.style.cssText = 'padding:8px 22px;border:1px solid #7ff4ff;background:transparent;color:#e6feff;font:inherit;letter-spacing:0.2em;cursor:pointer;';
  const area = document.createElement('textarea');
  area.value = json;
  area.readOnly = true;
  area.style.cssText = 'width:min(900px,94vw);height:120px;background:#020609;color:#7ff4ff;border:1px solid rgba(127,244,255,0.3);font:11px monospace;';
  btn.addEventListener('click', () => {
    const done = (): void => {
      btn.textContent = 'COPIED';
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(json).then(done, () => {
        area.select();
        document.execCommand('copy');
        done();
      });
    } else {
      area.select();
      document.execCommand('copy');
      done();
    }
  });
  panel.append(pre, btn, area);
  document.body.appendChild(panel);
}
