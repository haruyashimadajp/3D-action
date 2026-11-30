/**
 * STRAND // PROTOCOL — Entry point.
 * Fixed-step simulation (120 Hz, frame clamp 0.05 s) + variable-rate rendering with interpolation,
 * global game clock (bullet-time × hitstop time scaling), screen flow
 * (title → playing ⇄ paused → skill choice → gate transition → … → Sector 05 result → endless loop),
 * scene orchestration: input → equipment → player → enemies → projectiles → camera → view-model → HUD → render.
 * Also hosts the FLOW RANK system (§2.4) and the runtime triggers of the 15 roguelite skills (§8.2).
 */
import * as THREE from 'three';
import {
  AUDIO,
  FIXED_DT,
  MAX_FRAME_DT,
  GAME_TITLE,
  GAME_SUBTITLE,
  CAMERA,
  CITY_FX,
  FLOW_POINTS,
  FLOW_RANKS,
  INPUT,
  LEVEL,
  PLAYER,
  RENDER,
  SHAKE,
  DEG2RAD,
  HITSTOP,
  type HitstopDef,
  type ShakeDef,
  type QualityPreset,
  QUALITY_PRESETS,
  clamp,
  lerpFactor,
} from './config/constants';
import {
  ENERGY_COLORS,
  MODIFIERS,
  ONE_SHOT_HP,
  SCREEN_FILTERS,
  SECTORS,
  SKILL_BY_ID,
  SKILL_CONSTANTS,
  SKILLS,
  averageFlowRankIndex,
  checkHeadshotUnlock,
  computeRunRank,
  createDerivedModifiers,
  createRunStats,
  deriveModifiers,
  emptySkillLevels,
  headshotRate,
  modifierScoreMultiplier,
  recordRun,
  rollSkillChoices,
  skillValue,
  skillValue2,
  type EnemyKind,
  type EnergyColorId,
  type ModifierId,
  type RunStats,
  type SaveSettings,
  type ScreenFilterId,
  type SkillId,
  type SkillLevels,
} from './config/skills';
import { GRAPPLE, GUNS } from './config/weapons';
import { AudioEngine } from './engine/AudioEngine';
import { Renderer, type RendererWarmUp } from './engine/Renderer';
import {
  BENCH_BOSS_AT_S,
  BENCH_FIRE_EVERY_S,
  BENCH_FIRE_MAX_M,
  BENCH_FIRE_MIN_M,
  BENCH_FRAME_CAP,
  BENCH_LIGHTNING_EVERY_S,
  BENCH_RECORD_S,
  BENCH_SCHEMA,
  BENCH_SECTORS,
  BENCH_SETTLE_S,
  FrameProbe,
  FrameRecorder,
  GpuTimer,
  applyRunRefresh,
  benchCommit,
  benchRenderScale,
  gpuStrings,
  benchBudgetMs,
  isUncapped,
  measureIdleRaf,
  refreshStats,
  sectorResult,
  showBenchPanel,
  type BenchEnv,
  type BenchResult,
  type BenchSectorResult,
  type RefreshStats,
} from './engine/Bench';
import {
  PROFILE_BOSS_DIST_M,
  PROFILE_BOSS_FX_EVERY_S,
  PROFILE_NO_TIMER,
  PROFILE_P2_PITCH,
  PROFILE_VIEW_SECTOR,
  ProfileRunner,
  showProfilePanel,
  type ProfileResult,
  type ProfileViewId,
} from './engine/Profile';
import { VALKYRIE_BEHAVIOUR } from './config/enemies';
import { getProceduralTextures } from './engine/ProceduralTextures';
import { InputManager } from './engine/InputManager';
import { CityBuilder, type LightningSample, type SectorLayout, blimpPose, lightningAt } from './world/CityBuilder';
import { queryIndoor, type IndoorResult } from './world/IndoorQuery';
import { ThunderScheduler } from './world/CityAtmosphere';
import { PhysicsWorld, createRayHit, createTargetHit, type HitboxTarget } from './world/PhysicsWorld';
import { EffectsPool, BURST, DEBRIS_SURFACE, type ProjectileImpact, type ProjectileOwner, type ProjectileSpec } from './entities/EffectsPool';
import { EnemyManager, RICOCHET_TAG, type HitMarkerKind, type KillInfo, type RadarEnemySample } from './entities/EnemyManager';
import { PlayerController } from './player/PlayerController';
import { EquipmentManager } from './player/EquipmentManager';
import { BOOT_KICK, ViewModelRenderer } from './player/ViewModelRenderer';
import { DestructibleManager, PROP_KICK } from './entities/DestructibleManager';
import { HUD_MAX_AWARE, HUD_MAX_RADAR, HUD_MAX_TRACKS, HUD_MAX_WARNINGS, HudManager, SaveStore, formatTime, type HudFrame } from './ui/HudManager';

// ---------------------------------------------------------------------------
// Game clock: simulation dt = real dt × min(bullet-time scale, hitstop scale).
// Mouse look always uses real dt (handled by the input layer).
// ---------------------------------------------------------------------------
export class GameClock {
  /** Bullet-time scale (1.0 or 0.25). */
  bulletTimeScale = 1.0;
  private hitstopRemainingMs = 0;
  private hitstopScale = 1.0;
  /**
   * 12B-2: a weaker but longer hitstop that arrived during a stronger one (e.g. the 450 ms / 0.18 boss slow-mo
   * right after an 85 ms / 0.03 wing-break freeze). Its window runs concurrently and takes over when the strong
   * one expires, so it is never dropped.
   */
  private pendingRemainingMs = 0;
  private pendingScale = 1.0;
  /** Accumulated scaled simulation time (s). */
  simTime = 0;
  /** Accumulated real time (s). */
  realTime = 0;

  /** 12D-1a `?bench=1`: the scripted run never changes sim speed (hit-stop requests are ignored). */
  hitstopDisabled = false;

  /** Starts / extends a hitstop; the strongest (lowest scale) wins while overlapping. */
  hitstop(def: HitstopDef): void {
    if (def.durationMs <= 0 || this.hitstopDisabled) return;
    if (this.hitstopRemainingMs <= 0 || def.timeScale <= this.hitstopScale) {
      // A weaker hitstop that would outlast the new stronger one keeps running underneath it: the stronger one
      // only lasts its own duration, then the weaker window resumes for whatever is left of it.
      if (this.hitstopRemainingMs > def.durationMs && def.timeScale < this.hitstopScale) {
        this.queueHitstop(this.hitstopScale, this.hitstopRemainingMs);
        this.hitstopRemainingMs = def.durationMs;
      } else this.hitstopRemainingMs = Math.max(this.hitstopRemainingMs, def.durationMs);
      this.hitstopScale = def.timeScale;
    } else if (def.durationMs > this.hitstopRemainingMs) {
      this.queueHitstop(def.timeScale, def.durationMs);
    }
  }

  private queueHitstop(scale: number, ms: number): void {
    if (ms > this.pendingRemainingMs || this.pendingRemainingMs <= 0) {
      this.pendingScale = scale;
      this.pendingRemainingMs = ms;
    }
  }

  get timeScale(): number {
    return Math.min(this.bulletTimeScale, this.hitstopRemainingMs > 0 ? this.hitstopScale : 1.0);
  }

  get inHitstop(): boolean {
    return this.hitstopRemainingMs > 0;
  }

  /** Advances clocks; returns scaled simulation dt for this frame. */
  advance(realDt: number): number {
    const scaled = realDt * this.timeScale;
    this.realTime += realDt;
    this.simTime += scaled;
    if (this.pendingRemainingMs > 0) this.pendingRemainingMs = Math.max(0, this.pendingRemainingMs - realDt * 1000);
    if (this.hitstopRemainingMs > 0) {
      this.hitstopRemainingMs = Math.max(0, this.hitstopRemainingMs - realDt * 1000);
      if (this.hitstopRemainingMs === 0) {
        // Hand over to a still-running weaker window (boss slow-mo), otherwise back to real speed.
        if (this.pendingRemainingMs > 0) {
          this.hitstopScale = this.pendingScale;
          this.hitstopRemainingMs = this.pendingRemainingMs;
          this.pendingRemainingMs = 0;
        } else this.hitstopScale = 1.0;
      }
    }
    return scaled;
  }
}

// ---------------------------------------------------------------------------
// §2.4 FLOW RANK: points from technical actions, multi-kill bonus, decay after 3.5 s, −40 % on hit
// (at most one rank lost per hit). Runs on simulation time (bullet time stretches the windows).
// ---------------------------------------------------------------------------
export class FlowSystem {
  points = 0;
  rankIndex = 0;
  /** FLOW points earned this loop (before decay) — the run's FLOW score base. */
  earned = 0;
  peak = 0;
  private sinceGain = 1e9;
  private lastKillAt = -1e9;
  private chain = 0;
  private time = 0;

  reset(): void {
    this.points = 0;
    this.rankIndex = 0;
    this.earned = 0;
    this.peak = 0;
    this.sinceGain = 1e9;
    this.lastKillAt = -1e9;
    this.chain = 0;
  }

  /** Clears the per-loop score but keeps the current rank (endless loops / new run). */
  resetScore(): void {
    this.earned = 0;
    this.peak = this.points;
  }

  add(points: number): void {
    this.points += points;
    this.earned += points;
    this.sinceGain = 0;
    if (this.points > this.peak) this.peak = this.points;
    this.updateRank();
  }

  /** Kill points: body 100 / HS 220 + air 80 | wall-run 100 | swing 120, × multi-kill (+25 % per chained kill within 2.5 s, max +100 %). */
  kill(info: KillInfo, out: { label: string; points: number }): void {
    const P = FLOW_POINTS;
    let pts = info.headshot ? P.HEADSHOT_KILL : P.BODY_KILL;
    let tag = '';
    // 8A-5: +120 for killing an UNAWARE / ALERT enemy (STEALTH KILL / STEALTH HS).
    if (info.stealth) {
      pts += P.STEALTH_KILL_BONUS;
      tag = 'STEALTH ';
    }
    if (info.swinging) {
      pts += P.SWING_KILL_BONUS;
      tag = 'SWING ';
    } else if (info.wallRun) {
      pts += P.WALLRUN_KILL_BONUS;
      tag = 'WALLRUN ';
    } else if (info.airborne) {
      pts += P.AIR_KILL_BONUS;
      tag = 'AIR ';
    }
    if (this.time - this.lastKillAt <= P.MULTIKILL_WINDOW_MS / 1000) this.chain++;
    else this.chain = 0;
    this.lastKillAt = this.time;
    const mult = 1 + Math.min(P.MULTIKILL_MAX, P.MULTIKILL_STEP * this.chain);
    out.points = Math.round(pts * mult);
    out.label = `${tag}${info.headshot ? (info.stealth ? 'HS' : 'HEADSHOT') : 'KILL'}${mult > 1 ? ` ×${mult.toFixed(2)}` : ''}`;
    this.add(out.points);
  }

  /** Player hit: −40 % of the current points, never more than one rank down. */
  hit(): void {
    const floor = this.rankIndex > 0 ? FLOW_RANKS[this.rankIndex - 1].minPoints : 0;
    this.points = Math.max(floor, this.points * (1 - FLOW_POINTS.HIT_PENALTY_RATIO));
    this.updateRank();
  }

  update(dt: number): void {
    this.time += dt;
    this.sinceGain += dt;
    if (this.sinceGain * 1000 > FLOW_POINTS.DECAY_DELAY_MS && this.points > 0) {
      this.points = Math.max(0, this.points - FLOW_RANKS[this.rankIndex].decayPerS * dt);
      this.updateRank();
    }
  }

  private updateRank(): void {
    let r = 0;
    for (let i = FLOW_RANKS.length - 1; i >= 0; i--) {
      if (this.points >= FLOW_RANKS[i].minPoints) {
        r = i;
        break;
      }
    }
    this.rankIndex = r;
  }

  /** 0..1 toward the next rank (1 at SSS). */
  get progress(): number {
    const r = this.rankIndex;
    if (r >= FLOW_RANKS.length - 1) return 1;
    const lo = FLOW_RANKS[r].minPoints;
    return clamp((this.points - lo) / (FLOW_RANKS[r + 1].minPoints - lo), 0, 1);
  }

  /** 1 → 0 across the 3.5 s grace before decay starts. */
  get decayGrace(): number {
    return clamp(1 - (this.sinceGain * 1000) / FLOW_POINTS.DECAY_DELAY_MS, 0, 1);
  }
}

// ---------------------------------------------------------------------------
// Title-screen attract camera: arc-length-parameterised fly-through of the live district.
// ---------------------------------------------------------------------------
/** 7A-4: ADS target read-out cone (deg) and scratch. */
const AIM_HP_MAX_DEG = 3.5;
/** 7B-8: seconds without shots, hits or telegraph locks before the HUD settles. */
const ADAPTIVE_HUD_QUIET_S = 4.0;
const _groundQ = new THREE.Vector3();
const _aimFwd = new THREE.Vector3();
const _aimInfo = { hp: 0, maxHp: 1, name: '', dist: 0 };
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _look = new THREE.Vector3();
const _t0 = new THREE.Vector3();
const _t1 = new THREE.Vector3();

class AttractCamera {
  private curve: THREE.CatmullRomCurve3 | null = null;
  private length = 1;
  private u = 0;
  private prevU = 0;
  readonly speed = 15.5;
  private roll = 0;

  /** Uses the district's collision-free cinematic loop (low along the avenue, under the expressway, then over the roofs). */
  rebuild(layout: SectorLayout): void {
    this.curve = new THREE.CatmullRomCurve3(layout.cinematicPath.map((p) => p.clone()), true, 'centripetal', 0.5);
    this.curve.arcLengthDivisions = 800;
    this.length = this.curve.getLength();
    this.u = 0;
    this.prevU = 0;
  }

  /** Fixed-step advance. */
  step(dt: number): void {
    this.prevU = this.u;
    this.u = (this.u + (this.speed * dt) / this.length) % 1;
  }

  /** Interpolated pose → camera. Returns the camera world position. */
  apply(camera: THREE.PerspectiveCamera, alpha: number, realDt: number): void {
    if (!this.curve) return;
    let u = this.prevU + (this.u - this.prevU) * alpha;
    if (this.u < this.prevU) u = (this.prevU + (this.u + 1 - this.prevU) * alpha) % 1;
    this.curve.getPointAt(u, _a);
    this.curve.getPointAt((u + 18 / this.length) % 1, _b);
    _look.copy(_b);
    _look.y -= 1.5;
    camera.position.copy(_a);
    camera.lookAt(_look);
    // Bank into turns from tangent change (≤ 9°, same cap as swing roll).
    this.curve.getTangentAt(u, _t0);
    this.curve.getTangentAt((u + 6 / this.length) % 1, _t1);
    const turn = _t0.x * _t1.z - _t0.z * _t1.x;
    const target = clamp(-turn * 2.2, -CAMERA.SWING_ROLL_MAX_DEG * DEG2RAD, CAMERA.SWING_ROLL_MAX_DEG * DEG2RAD);
    this.roll += (target - this.roll) * lerpFactor(CAMERA.SWING_ROLL_LERP, realDt);
    camera.rotateZ(this.roll);
  }
}

// ---------------------------------------------------------------------------
// Application
// ---------------------------------------------------------------------------
type AppState = 'TITLE' | 'PLAYING' | 'PAUSED' | 'SKILL' | 'TRANSITION' | 'RESULT' | 'PHOTO';

const _lookDelta = { yaw: 0, pitch: 0 };
/** 10D-1 non-lethal traffic bump impulse (scratch). */
const _bumpImpulse = new THREE.Vector3();
/** 10D-4 zero-allocation scratch: lightning sample, spark direction, drip point. */
const _lightning: LightningSample = { k: 0, start: 0, azimuth: 0, intensity: 0 };
const _sparkDir = new THREE.Vector3();
const _dripPos = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);
const _lateLookDelta = { yaw: 0, pitch: 0 };
/** 12B-4 Photo Mode scratch (zero per-frame allocations). */
const _photoMove = new THREE.Vector3();
const _photoEuler = new THREE.Euler(0, 0, 0, 'YXZ');
/** 12B-4 Photo Mode free-cam limits: x / z within the district (±LEVEL.HALF_EXTENT_M), y in [0.6, 110] m. */
const PHOTO = { Y_MIN: 0.6, Y_MAX: 110, SPEED: 7, FAST: 4, SLOW: 0.25, FOV_MIN: 35, FOV_MAX: 105, ROLL_MAX_DEG: 25, LOOK_RAD_PER_PX: 0.0026 } as const;
/** 12B-4 the 5 live screen filters, in Photo Mode key order [1]–[5]. */
const PHOTO_FILTERS: readonly ScreenFilterId[] = ['CYBER_NOIR', 'NEON_OVERDRIVE', 'COLD_STEEL', 'AMBER_DUST', 'RAW'];
/** 12B-3 indoor query result (scratch). */
const _indoor: IndoorResult = { indoor: false, openness: 0, room: -1 };
/** 11A-2 interact scratch (zero per-frame allocations). */
const _iFwd = new THREE.Vector3();
/** `kickDoor` sentinel: the pending kick targets props (no door in view). */
const KICK_PROPS = -2;
const KICK_SHAKE: ShakeDef = { trauma: BOOT_KICK.TRAUMA, maxPitchYawDeg: 1.6, maxRollDeg: 1.2 };
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camBack = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _toSrc = new THREE.Vector3();
const _bossStatus = { hp: 0, maxHp: 1, wingL: 1, wingR: 1, phase: 1, downed: false };
const _proj = new THREE.Vector3();
const _awarePos = Array.from({ length: HUD_MAX_AWARE }, () => new THREE.Vector3());
const _feet = new THREE.Vector3();
const _chest = new THREE.Vector3();
const _killPos = new THREE.Vector3();
const _ricoDir = new THREE.Vector3();
const _ricoTargets = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _flowOut = { label: '', points: 0 };
const UP = new THREE.Vector3(0, 1, 0);
const _trkPos = Array.from({ length: HUD_MAX_TRACKS }, () => new THREE.Vector3());
const _trkBoss = new Uint8Array(HUD_MAX_TRACKS);
const _rangeHit = createRayHit();
// 12D-1a debug catalogue / bench scratch (debug-only and bench-only paths; allocation-free when they run).
const _dbgP = new THREE.Vector3();
const _dbgF = new THREE.Vector3();
const _dbgR = new THREE.Vector3();
const _dbgU = new THREE.Vector3();
const _dbgV = new THREE.Vector3();
const _dbgS = new THREE.Vector3();
const _dbgDown = new THREE.Vector3(0, -1, 0);
const _dbgHit = createRayHit();
const _dbgImpact: ProjectileImpact = {
  owner: 'PLAYER',
  tag: 1,
  pierce: false,
  damage: 0,
  headMultiplier: 1,
  shieldMultiplier: 1,
  point: new THREE.Vector3(),
  normal: new THREE.Vector3(0, 1, 0),
  direction: new THREE.Vector3(0, 0, -1),
  kind: null,
  target: null,
  region: 'BODY',
  travelled: 0,
};
/** Humanoid + drone kinds the catalogue kills once each (VALKYRIE is handled by the S5 boss entries). */
const DBG_DEATH_KINDS: readonly EnemyKind[] = ['ENFORCER', 'AEGIS', 'VEIL', 'PHANTOM', 'DRONE'];
/** 12D-1a: one visual one-shot of the debug catalogue; `bench` = safe for ?bench=1 (no sim-speed change, no black frame). */
interface FxEntry {
  readonly name: string;
  readonly bench: boolean;
  /** `p` = point 6–20 m ahead of the camera, `f` = camera forward (both scratch; read only). */
  readonly fire: (p: THREE.Vector3, f: THREE.Vector3) => void;
  /** debugFireAllEffects: fire this long after the others (s) — e.g. wings after the phase-2 shift was processed. */
  readonly delayS?: number;
}
/** 12D-1a pause hint while a define-changing settings warm-up is in flight / the normal resume hint (index.html). */
const PAUSE_HINT_CALIBRATING = 'CALIBRATING…';
const PAUSE_HINT_RESUME = 'CLICK TO RESUME';
/** debugFireAllEffects window (s): delayed entries fire inside it; the emulated death glitch ends with it. */
const DEBUG_FX_WINDOW_S = 1;
type BenchPhase = 'WARMING' | 'SETTLE' | 'RECORD' | 'DONE';
const _rangeTargetHit = createTargetHit();
const _radarTargets: RadarEnemySample[] = Array.from({ length: HUD_MAX_RADAR }, () => ({
  id: 0,
  x: 0,
  y: 0,
  z: 0,
  state: 'UNAWARE',
}));
/** Tracking diamonds clamp this far inside the screen edge (px). */
const TRACK_EDGE_MARGIN_PX = 44;
/** Volume-slider preview tick throttle (s). */
const VOLUME_TICK_S = 0.06;
/** 5B-5 speed lines: FLOW D / C intensity at ≥ 18 m/s and the on-ramp downhill slide boost. */
const SPEEDLINE_LOW_RANK = 0.22;
const SPEEDLINE_RAMP_BOOST = 0.2;

/** Delay between the last kill and the skill modal / result screen (lets the kill juice play out). */
const CLEAR_TO_MODAL_S = 1.0;
const CLEAR_TO_RESULT_S = 2.8;
/** District transition: fade out, rebuild, fade in. */
const TRANSITION_FADE_S = 0.3;
/** Crossing the opened gate plane by this much (m) starts the transition. */
const GATE_CROSS_M = 1.2;
/** SK_12: radius of "surrounding" enemy rounds slowed on a graze (spec leaves it open). */
const PHANTOM_GRAZE_RADIUS_M = 15;

/** SK_15 ricochet round: 55 damage, interrupts the target's telegraph. */
const RICOCHET_SPEC: ProjectileSpec = {
  owner: 'PLAYER',
  speed: 240,
  range: SKILL_CONSTANTS.RICOCHET_RANGE_M + 4,
  damage: 55,
  headMultiplier: 1,
  shieldMultiplier: 1,
  color: 0xffd35a,
  intensity: 3.6,
  width: 0.026,
  tag: RICOCHET_TAG,
};

class App {
  private readonly renderer: Renderer;
  private readonly city: CityBuilder;
  private readonly effects: EffectsPool;
  /** 11A-2 / 11A-3 breach doors + destructible glass (+2 calls; debris lives in EffectsPool). */
  private readonly destructibles: DestructibleManager;
  /** Door targeted by the running boot kick (−1 none). */
  private kickDoor = -1;
  private readonly physics = new PhysicsWorld();
  private readonly input: InputManager;
  private readonly viewModel: ViewModelRenderer;
  private readonly player: PlayerController;
  private readonly equipment: EquipmentManager;
  private readonly hud: HudManager;
  private readonly enemies: EnemyManager;
  private readonly audio = new AudioEngine();
  private readonly store = new SaveStore();
  private readonly clock = new GameClock();
  private readonly flow = new FlowSystem();
  /** `?gate=1` debug: keep the district gate open. */
  private readonly debugGate: boolean;
  /** `?quality=` overrides the saved preset for this session. */
  private readonly qualityOverride: boolean;
  /** `?filter=` overrides the saved screen filter for this session. */
  private readonly filterOverride: boolean;
  private readonly attract = new AttractCamera();
  private layout: SectorLayout;
  private state: AppState = 'TITLE';
  private sectorIndex: number;
  private readonly startSector: number;
  private loop = 0;
  private accumulator = 0;
  private lastFrame = performance.now();
  private readonly camVel = new THREE.Vector3();
  private readonly prevCamPos = new THREE.Vector3();
  /** 10D-5: the camera teleported (sector build / spawn / title / fixed view) — skip one frame of rain-smear velocity. */
  private camSnapped = true;
  /** 12B real (wall-clock) seconds, advancing in every state (sky lightning override in Photo Mode / pause). */
  private wallTime = 0;
  /** 12B-3 / 12B-4 indoor state of the camera this frame (interior AABB) and its room's breach openness (0..1). */
  private indoor = false;
  private indoorOpenness = 0;
  /** 12B-4 Photo Mode free camera (saved player camera restored verbatim on exit). */
  private readonly photo = {
    savedPos: new THREE.Vector3(),
    savedQuat: new THREE.Quaternion(),
    savedFov: 84,
    yaw: 0,
    pitch: 0,
    roll: 0,
    fov: 84,
    filter: 0,
    dragging: false,
    keys: { KeyW: false, KeyA: false, KeyS: false, KeyD: false, KeyQ: false, KeyE: false, ShiftLeft: false, ShiftRight: false, ControlLeft: false, ControlRight: false } as Record<string, boolean>,
  };
  /** 12A-1: sector whose palette the PMREM environment was last baked for (0 = constructor default). */
  private envSector = 0;
  /** 10D-4 breaker spark cadence (sim time of each node's next burst), canopy-drip cursor, thunder scheduler. */
  private readonly sparkNext = new Float32Array(16);
  private dripCursor = 0;
  private readonly thunder = new ThunderScheduler();
  /** 7B-8: sim time of the last enemy telegraph lock. */
  private lastLockAt = -1e9;
  private readonly hudFrame: HudFrame;
  /** Death sequence: red/white glitch 250 ms → respawn 250 ms (manual R retry 150 ms). */
  private deathTimer = -1;
  private deathDuration: number = PLAYER.DEATH_RETRY_MS / 1000;
  private splashTimer = 0;
  /** FLOW rank index (0 = D … 6 = SSS) currently applied to visuals / audio. */
  private flowRankIndex = -1;
  /** HUD sector label (rebuilt only when the district or loop changes — no per-frame strings). */
  private sectorLabel = '';

  // ---- run / progression ----
  private skills: SkillLevels = emptySkillLevels();
  private readonly derived = createDerivedModifiers();
  private activeMods = new Set<ModifierId>();
  private stats: RunStats = createRunStats(1);
  /** Seconds until the pending clear action (skill modal or result) runs; −1 = none. */
  private clearTimer = -1;
  private clearAction: 'SKILL' | 'RESULT' | null = null;
  /** The cleared sector's skill has been chosen (or none was available): the gate may be crossed. */
  private gateReady = false;
  private transitionT = -1;
  private transitionBuilt = false;
  /** SK_11: kills inside the current bullet-time activation. */
  private btKills = 0;
  /** 5A-6 wall-run boot tap timer (simulation s). */
  private wallStepTimer = 0;
  /** 5A-5: the pause overlay is the light "PROTOCOL INSTALLED — CLICK TO DEPLOY" variant. */
  private pauseMini = false;
  private lastVolumeTick = -1;
  // --- 12D-1a program warm-up ---
  /** Sector transition held (fader on, transitionT frozen) until the new district's programs are warm. */
  private transitionWarming = false;
  /** In-flight warm-up after a define-changing setting (quality / shadows / low latency); resume waits for it. */
  private settingsWarm: Promise<unknown> | null = null;
  /** A resume is already waiting for `settingsWarm` (one continuation only). */
  private resumeWaiting = false;
  /** Last completed warm-up (debug / bench report). */
  lastWarmUp: RendererWarmUp | null = null;
  // --- 12D-1a debug catalogue (`?debug=1`) and `?bench=1` ---
  private fxCatalogue: FxEntry[] | null = null;
  /** Delayed catalogue entries already fired in the current debugFireAllEffects window. */
  private fxDelayedDone: Uint8Array | null = null;
  /** Seconds left of the debugFireAllEffects window (visual states switched off half-way). */
  private debugFxT = -1;
  private readonly benchMode: boolean;
  private benchPhase: BenchPhase = 'DONE';
  private benchSector = 0;
  private benchT = 0;
  private benchNextFire = 0;
  private benchNextLightning = 0;
  private benchFireCursor = 0;
  private benchBossPlaced = false;
  private benchProgramsStart = 0;
  private benchWarmMs = 0;
  private benchStartMs = 0;
  /** 12E-1a: one recorder per BENCH_SECTORS entry (run-level refresh is computed over all of them at the end). */
  private benchRecs: FrameRecorder[] = [];
  private benchScratch: Float32Array | null = null;
  /** 12E-1a frame probe (CPU submission ms + the GPU timer) installed as Renderer.gpuTimer during the run. */
  private benchProbe: FrameProbe | null = null;
  private benchTexStart = 0;
  private benchGeoStart = 0;
  /** 12E-1a idle rAF median before the run (uncapped check; measured at boot under ?bench=1 only). */
  private benchIdleRafMs = 0;
  // --- 12E-1a `?bench=1&profile=1` ---
  private readonly profileMode: boolean;
  private readonly profileFake: boolean;
  private readonly profileQuick: boolean;
  private profileRun: ProfileRunner | null = null;
  private readonly profilePose = { pos: new THREE.Vector3(), yaw: 0, pitch: 0 };
  /** P3 boss (held by reference: summons activating earlier pool slots shift the active index). */
  private profileBoss: ReturnType<EnemyManager['debugEnemy']> = null;
  private profileFxT = 0;
  private readonly benchResults: BenchSectorResult[] = [];
  private readonly benchPropSeen = new Set<number>();

  /** Debug-only frozen camera pose from `?view=x,y,z,yawDeg,pitchDeg` or `?view=spawn` (title screen). */
  private readonly fixedView: { pos: THREE.Vector3; yaw: number; pitch: number } | null;
  private readonly debugEl: HTMLElement | null;
  private fpsFrames = 0;
  private fpsTime = 0;
  private fps = 0;
  private perfFrames = 0;
  private perfTime = 0;
  private perfLast = performance.now();

  constructor(container: HTMLElement) {
    this.renderer = new Renderer(container);
    const params = new URLSearchParams(window.location.search);
    // 12D-1a: `?bench=1` runs the scripted benchmark (quality from `?quality=`, default HIGH).
    this.benchMode = params.get('bench') === '1';
    // 12E-1a: `?bench=1&profile=1` runs the GPU profiler instead (`&profileFake=1`: CPU + gl.finish stand-in timer).
    this.profileMode = this.benchMode && params.get('profile') === '1';
    this.profileFake = this.profileMode && params.get('profileFake') === '1';
    // Gate P only: `&profileQuick=1` shortens the protocol, honoured only with the fake timer (SwiftShader ~1 fps).
    this.profileQuick = this.profileFake && params.get('profileQuick') === '1';
    const q = params.get('quality')?.toUpperCase() ?? (this.benchMode ? 'HIGH' : undefined);
    this.qualityOverride = !!q && q in QUALITY_PRESETS;
    if (this.qualityOverride) this.renderer.setQuality(q as QualityPreset);
    // 12E-1a: measured runs render at scale 1 (profile always; bench unless a whitelisted `?scale=`).
    if (this.benchMode) this.renderer.renderScale = benchRenderScale(params);
    const flt = params.get('filter')?.toUpperCase() as ScreenFilterId | undefined;
    this.filterOverride = !!flt && SCREEN_FILTERS.some((f) => f.id === flt);
    if (this.filterOverride && flt) this.renderer.setFilter(flt);

    const t0 = performance.now();
    const textures = getProceduralTextures(this.renderer.renderer);
    const t1 = performance.now();
    this.city = new CityBuilder(textures);
    if (this.qualityOverride) this.city.setQuality(q as QualityPreset);
    this.renderer.scene.add(this.city.root);
    this.effects = new EffectsPool(this.renderer.scene);
    this.effects.setCityLightInjector(this.city.cityLightInjector);
    this.destructibles = new DestructibleManager(this.renderer.scene, this.effects, this.city.cityLightInjector);
    if (this.qualityOverride) this.destructibles.setQuality(q as QualityPreset);
    this.effects.setBreakables(this.destructibles);
    // 7B-7: rain splashes land on the first surface under their spot (street, deck, roof, puddle).
    this.effects.setGroundQuery((x, y, z) => {
      // 11A: no rain splashes on carved interior floors.
      const iv = this.layout?.interiors;
      if (iv) for (let i = 0; i < iv.length; i++) {
        const a = iv[i].aabb;
        if (x > a.minX - 0.3 && x < a.maxX + 0.3 && z > a.minZ - 0.3 && z < a.maxZ + 0.3 && y > a.minY - 0.5) return null;
      }
      return this.physics.probeGround(_groundQ.set(x, y, z), 0.05, 6.5);
    });

    this.input = new InputManager(this.renderer.renderer.domElement);
    this.viewModel = new ViewModelRenderer(this.renderer.viewModelScene, this.renderer.viewModelCamera, textures);
    this.viewModel.root.visible = false;
    const audio = this.audio;
    this.player = new PlayerController(this.input, this.physics, {
      onJump: () => audio.jump(),
      onWallKick: () => audio.jump(),
      onSlideStart: () => audio.slide(),
      onMantle: () => {
        audio.mantle();
        this.viewModel.onMantle();
      },
      onCrouch: (down) => audio.crouch(down),
      onLand: (fall, water) => {
        if (water) this.effects.burst(this.player.position, UP, BURST.LAND_SPLASH);
        else if (fall > 14) this.effects.burst(_feet.copy(this.player.position).setY(this.player.position.y + 0.05), UP, BURST.SPARK);
        if (fall > 6 || water) audio.land(fall, water);
      },
      onGrappleAttach: () => this.enemies.onRopeChanged(),
      onGrappleDetach: (mode) => {
        this.enemies.onRopeChanged();
        this.equipment.onRopeDetached(mode);
      },
      onBulletTime: (active) => this.onBulletTime(active),
      onBulletTimeDenied: () => this.hud.btDenied(),
      onRegenStart: () => audio.regenStart(),
      onDamaged: () => {
        this.renderer.postFx.damageFlash = 1;
        this.renderer.triggerChromaSpike(RENDER.CHROMA_SPIKE, 220);
        audio.playerHit();
        this.flow.hit();
      },
      onDeath: () => {
        this.stats.deaths++;
        audio.death();
        // 5A-5: the one-line cause during the glitch blackout.
        this.hud.eliminated(this.enemies.lastHitCause || 'SYSTEM FAILURE');
        this.beginDeath(PLAYER.DEATH_RETRY_MS);
      },
    });
    this.equipment = new EquipmentManager(this.input, this.player, this.physics, this.effects, this.renderer, this.viewModel, this.renderer.scene, {
      onShot: (gun, ammoLeft, airborne) => audio.gunshot(gun, ammoLeft, airborne),
      // 8A-5 acoustic sensing: 14 m suppressed pistol, 58 m rail sniper, 8 m grapple hiss.
      onGunshot: (origin, radius) => this.enemies.onPlayerGunshot(origin, radius),
      onDryFire: () => audio.dryFire(),
      onZoom: (on) => audio.zoom(on),
      onSwitchStart: (to) => audio.switchGear(to),
      onReloadStart: () => audio.reload(true),
      onReloadDone: () => audio.reload(false),
      onReloadCue: (gun, cue) => {
        audio.reloadCue(cue);
        this.viewModel.onReloadCue(gun, cue);
      },
      onHookFired: () => audio.strandFire(),
      onHookAttached: () => audio.strandAnchor(),
      onHookMissed: () => audio.strandMiss(),
    });
    this.hud = new HudManager();
    this.enemies = new EnemyManager(this.renderer.scene, this.physics, this.effects, this.player, this.renderer, {
      // 12B-2: the micro hit-stop setting gates every GameClock.hitstop (simDt only; mouse look stays real-time).
      onHitstop: (def: HitstopDef) => {
        if (this.store.data.settings.microHitstop) this.clock.hitstop(def);
      },
      // 12B-1 armour plate sheared off a humanoid: metal plate-shear crunch at the plate.
      onArmorStrip: (pos) => audio.propBreak(pos, 'METAL'),
      // 12B-2 VALKYRIE wing break / kill: real-time sky lightning override + an immediate thunder crack.
      // EnemyManager reports a yaw-style azimuth (atan2(dx, dz), +Z forward); the sky expects atan2(dz, dx).
      onSkyLightning: (azimuth, durationS) => {
        this.city.triggerLightningOverride(Math.PI / 2 - azimuth, durationS);
        audio.thunderRumble(Math.sin(azimuth - this.player.yaw), 1);
      },
      onHitMarker: (kind) => this.onHitMarker(kind),
      onKill: (info) => this.onKill(info),
      onGraze: () => this.onGraze(),
      onLockStart: (_kind, pos, lockS, sniper) => {
        this.lastLockAt = this.player.clockS;
        audio.lock(pos, lockS / Math.max(this.clock.bulletTimeScale, 0.05), sniper);
      },
      onEnemyFire: (kind, pos, sniper) => audio.enemyFire(kind, pos, sniper),
      onShieldBreak: (pos, weapon) => this.onPartBreak(pos, weapon, 'SHIELD BREAK'),
      onBossPartBreak: (pos, weapon) => this.onPartBreak(pos, weapon, 'WING BREAK'),
      onBossPhase: (phase) => {
        if (phase === 2) this.hud.flowLog('VALKYRIE // PHASE 2', 0, 'skill');
      },
      onBossDefeated: (pos) => audio.bossKill(pos),
      onPlayerHit: (_damage, from) => this.hud.damageFrom(this.screenAngle(from)),
      onArmorDeflect: () => this.hud.armorAlert(),
      onWaveStart: (wave, waves) => {
        if (wave > 1) this.hud.flowLog(`WAVE ${wave}/${waves}`, 0, 'skill');
      },
      onSectorClear: () => this.onSectorCleared(),
      onExplosion: (pos) => audio.explosion(pos),
      onEnemyStep: (pos) => {
        if (this.state === 'PLAYING') audio.enemyWetStep(pos);
      },
      onAlertState: (kind, pos) => {
        // 8A-5 awareness cues: suspicion hum, spotted sting, radio alarm, all-clear.
        if (this.state !== 'PLAYING') return;
        // 10D-4: the spotting enemy keys its radio (GLOBAL_COMBAT / DEESCALATE carry no position).
        if (pos && (kind === 'DETECTED' || kind === 'COMBAT')) audio.enemyRadioSquelch(pos, kind === 'COMBAT');
        if (kind === 'ALERT' || kind === 'DETECTED' || kind === 'GLOBAL_COMBAT' || kind === 'DEESCALATE') audio.awareness(kind);
        if (kind === 'GLOBAL_COMBAT') this.hud.flowLog('DISTRICT ALERT — COMBAT', 0, 'skill');
        else if (kind === 'DEESCALATE') this.hud.flowLog('SEARCH ABANDONED — ALERT', 0, 'skill');
      },
    });
    // 11A-2 / 11A-3 breach doors + destructible glass: audio, stealth noise, behind-door stun payoff.
    const dm = this.destructibles;
    dm.onDoorBreach = (_door, pos, inward) => {
      audio.doorBreach(pos);
      this.enemies.onPlayerGunshot(pos, 22);
      if (this.enemies.breachBlast(pos, inward, 2.4, 40, 1.5, 8.5) > 0) this.hud.flashEvent('BREACH STUN');
    };
    dm.onDoorQuietOpen = (_door, pos) => audio.doorCreak(pos);
    dm.onGlassShatter = (_pane, pos) => {
      audio.glassShatter(pos);
      this.enemies.onPlayerGunshot(pos, 26);
    };
    this.player.crashProbe = (pos, delta, r, h, doors) => dm.crashThrough(pos, delta, r, h, doors);
    // 11B-1 destructible props: material-matched break SE at the prop; player-caused breaks lure patrols to the
    // BROKEN PROP's coordinates (impact-point distraction), never to the player's position.
    dm.onPropBreak = (_prop, pos, mat, noise, byPlayer) => {
      audio.propBreak(pos, mat);
      if (byPlayer) this.enemies.onPlayerGunshot(pos, noise);
    };
    this.hud.onFullscreen = () => this.input.toggleFullscreen(false);
    // The strand can bite straight into humanoids / drones / the boss (15 dmg + stagger, anchor follows).
    this.equipment.combat = {
      targets: () => this.enemies.grappleTargets,
      onGrappleTarget: (target, point) => this.enemies.onGrappleTarget(target, point),
    };
    this.hudFrame = {
      slot: 'PISTOL',
      pendingSlot: null,
      gear: 'IDLE',
      switchProgress: -1,
      reloadProgress: -1,
      ammo: 0,
      magazine: 0,
      ropeAttached: false,
      grappleCooldown: 0,
      btGauge: 100,
      btActive: false,
      hp: 100,
      maxHp: 100,
      regenCountdown: 1,
      regenerating: false,
      sinceShot: 10,
      speed: 0,
      altitude: 0,
      anchorVisible: false,
      anchorX: 0,
      anchorY: 0,
      anchorStrong: false,
      centerDot: true,
      realDt: 0,
      warnCount: 0,
      warnAngles: new Float32Array(HUD_MAX_WARNINGS),
      sectorName: '',
      remaining: 0,
      gateOpen: false,
      bossVisible: false,
      bossHp: 0,
      bossMaxHp: 1,
      bossWingL: 1,
      bossWingR: 1,
      bossPhase: 1,
      bossDowned: false,
      zoom: 0,
      calm: false,
      aimVisible: false,
      aimFrac: 1,
      aimName: '',
      reticleKick: 0,
      buffPierce: 0,
      buffZero: false,
      buffAdren: false,
      trackCount: 0,
      trackX: new Float32Array(HUD_MAX_TRACKS),
      trackY: new Float32Array(HUD_MAX_TRACKS),
      trackDist: new Float32Array(HUD_MAX_TRACKS),
      trackOff: new Uint8Array(HUD_MAX_TRACKS),
      trackBoss: new Uint8Array(HUD_MAX_TRACKS),
      awareCount: 0,
      awareAngles: new Float32Array(HUD_MAX_AWARE),
      awareGauge: new Float32Array(HUD_MAX_AWARE),
      awareRank: new Uint8Array(HUD_MAX_AWARE),
      alertTag: '',
      rangefinderM: -1,
      playerX: 0,
      playerY: 0,
      playerZ: 0,
      playerYaw: 0,
      playing: false,
      alive: true,
      autoHide: true,
    };

    // 12D-1a: the bench always deploys into its first district (its own sector list follows).
    this.startSector = this.benchMode ? BENCH_SECTORS[0] : clamp(parseInt(params.get('sector') ?? '1', 10) || 1, 1, SECTORS.length);
    this.sectorIndex = this.startSector;
    this.layout = this.buildSector(this.sectorIndex);
    this.debugGate = params.get('gate') === '1';
    if (this.debugGate) this.setGateOpen(true);

    const viewParam = params.get('view');
    const view = viewParam?.split(',').map(Number);
    if (viewParam === 'spawn') {
      this.fixedView = {
        pos: this.layout.playerSpawn.clone().setY(this.layout.playerSpawn.y + PLAYER.EYE_HEIGHT),
        yaw: this.layout.playerSpawnYaw,
        pitch: -10 * DEG2RAD,
      };
    } else {
      this.fixedView =
        view && view.length === 5 && view.every((v) => Number.isFinite(v))
          ? { pos: new THREE.Vector3(view[0], view[1], view[2]), yaw: view[3] * DEG2RAD, pitch: view[4] * DEG2RAD }
          : null;
    }

    this.debugEl = params.get('debug') === '1' ? document.getElementById('debug-stats') : null;
    if (this.debugEl) {
      // Debug-only handle for automated mechanic verification (never exposed without ?debug=1).
      window.__STRAND_DEBUG__ = {
        app: this,
        player: this.player,
        equipment: this.equipment,
        physics: this.physics,
        enemies: this.enemies,
        effects: this.effects,
        clock: this.clock,
        flow: this.flow,
        audio: this.audio,
        hud: this.hud,
        store: this.store,
        layout: () => this.layout,
        input: this.input,
        renderer: this.renderer,
        // 7B-5 verification helpers (deterministic blimp orbit / lightning schedule).
        cityFx: {
          blimpPose: (i: number, t: number) => {
            const o = { x: 0, y: 0, z: 0, yaw: 0 };
            blimpPose(CITY_FX.BLIMPS[i], t, o);
            return o;
          },
          lightningAt,
        },
      };
      console.info(`[STRAND] procedural textures ${(t1 - t0).toFixed(0)} ms, sector build ${(performance.now() - t1).toFixed(0)} ms`);
      this.debugEl.hidden = false;
    }

    const titleEl = document.getElementById('title-name');
    const subEl = document.getElementById('title-sub');
    // The wordmark is an inline SVG (5B-5); keep the name for assistive tech.
    if (titleEl) titleEl.setAttribute('aria-label', GAME_TITLE);
    if (subEl) subEl.textContent = GAME_SUBTITLE;
    this.updateSectorLabel();

    // --- Settings, save, title panels ---
    this.applyAllSettings();
    this.hud.bindSettings(this.store.data.settings, (key) => this.onSettingChanged(key));
    this.applyEnergyColor();
    this.renderTitlePanels();

    // --- Screen flow ---
    document.getElementById('title-start')?.addEventListener('click', () => this.deploy());
    for (const [id, name] of [['title-settings-btn', 'settings'], ['title-protocol-btn', 'protocol']] as const) {
      document.getElementById(id)?.addEventListener('click', () => {
        this.audio.init();
        this.hud.toggleDrawer(name);
        this.audio.uiTick();
      });
    }
    document.getElementById('pause')?.addEventListener('click', () => {
      this.audio.init();
      this.input.requestPointerLock();
    });
    document.getElementById('pause-quit')?.addEventListener('click', () => this.returnToTitle());
    // 12B-4 Photo Mode: pause-menu button or [P] while PAUSED (the button must not bubble into "click to resume").
    document.getElementById('pause-photo')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.enterPhotoMode();
    });
    this.bindPhotoMode();
    this.input.onPointerLockChange((locked) => {
      if (locked && this.state === 'PAUSED') this.resumeAfterWarmUp();
      else if (!locked && this.state === 'PLAYING') this.setState('PAUSED');
    });
    // 5A-2: a hidden tab suspends all audio; returning resumes it (the world bus stays muted while paused).
    document.addEventListener('visibilitychange', () => this.audio.setHidden(document.hidden));
    this.setState('TITLE');

    this.attract.step(0);
    this.attract.apply(this.renderer.camera, 1, 0);
    this.prevCamPos.copy(this.renderer.camera.position);
  }

  // =============================================================================================
  // Settings (§3.1, §3.6-7, §9.2) & save
  // =============================================================================================
  private applySetting(key: keyof SaveSettings): void {
    const s = this.store.data.settings;
    switch (key) {
      case 'sensitivity':
        this.input.sensitivity = clamp(s.sensitivity, INPUT.SENSITIVITY_MIN, INPUT.SENSITIVITY_MAX);
        break;
      case 'shake':
        this.player.settings.shakeScale = s.shake;
        break;
      case 'roll':
        this.player.settings.rollScale = s.roll;
        break;
      case 'centerDot':
        this.hudFrame.centerDot = s.centerDot;
        break;
      case 'fov':
        this.player.settings.baseFov = clamp(s.fov, CAMERA.FOV_SETTING_MIN, CAMERA.FOV_SETTING_MAX);
        break;
      case 'quality':
        if (!this.qualityOverride) {
          this.renderer.setQuality(s.quality);
          this.city.setQuality(s.quality);
          this.destructibles.setQuality(s.quality);
        }
        break;
      case 'volume':
        this.audio.setVolume(s.volume);
        break;
      case 'lowLatency':
        this.renderer.setLowLatency(s.lowLatency);
        // 12A-2: the billboard road-reflection ribbons are a uniform toggle (no shader recompile).
        this.city.setLowLatency(s.lowLatency);
        break;
      case 'sharpen':
        this.renderer.setSharpen(s.sharpen);
        break;
      case 'shadows':
        this.renderer.setShadows(s.shadows);
        break;
      case 'showPerf':
        this.hud.setPerfVisible(s.showPerf);
        break;
      case 'filter':
        if (!this.filterOverride) this.renderer.setFilter(s.filter);
        break;
      default:
        break;
    }
  }

  private applyAllSettings(): void {
    for (const k of ['sensitivity', 'shake', 'roll', 'centerDot', 'fov', 'quality', 'volume', 'lowLatency', 'shadows', 'showPerf', 'filter', 'sharpen'] as const) this.applySetting(k);
  }

  private onSettingChanged(key: keyof SaveSettings): void {
    this.applySetting(key);
    this.store.write();
    // 12D-1a: settings that change shader defines re-warm the programs while the settings UI is open.
    if (key === 'quality' || key === 'shadows' || key === 'lowLatency') {
      const w = this.warmUp();
      this.settingsWarm = w;
      void w.then(() => {
        if (this.settingsWarm === w) this.settingsWarm = null;
      });
    }
    if (key === 'filter' || key === 'shadows') {
      // 10A-4: immediate 1-frame live preview in Pause / Title Settings when switching screen filter or shadows.
      this.renderer.updateShadowFocus(this.renderer.camera.position);
      this.renderer.render();
    }
    if (key === 'volume') {
      // Volume preview: only the UI tick sounds (the world bus is muted on the title / pause screens).
      this.audio.init();
      const now = performance.now() / 1000;
      if (now - this.lastVolumeTick >= VOLUME_TICK_S) {
        this.lastVolumeTick = now;
        this.audio.uiTick();
      }
    }
  }

  private applyEnergyColor(): void {
    const c = ENERGY_COLORS.find((e) => e.id === this.store.data.selectedColor) ?? ENERGY_COLORS[0];
    this.equipment.setEnergyColor(c.hex);
    this.viewModel.setEnergyColor(c.hex);
  }

  private renderTitlePanels(): void {
    this.hud.renderProtocol(
      this.store.data,
      (id: ModifierId) => {
        const d = this.store.data;
        if (!d.cleared) return;
        const i = d.activeModifiers.indexOf(id);
        if (i >= 0) d.activeModifiers.splice(i, 1);
        else d.activeModifiers.push(id);
        this.store.write();
        this.audio.uiTick();
        this.renderTitlePanels();
      },
      (id: EnergyColorId) => {
        const d = this.store.data;
        if (!d.unlockedColors.includes(id)) return;
        d.selectedColor = id;
        this.store.write();
        this.applyEnergyColor();
        this.audio.uiTick();
        this.renderTitlePanels();
      },
    );
  }

  // =============================================================================================
  // Sector lifecycle
  // =============================================================================================
  private buildSector(index: number): SectorLayout {
    const layout = this.city.buildSector(index, this.loop);
    this.physics.setLayout(layout);
    this.destructibles.setLevel(this.physics, layout.colliders, layout.breachDoors, layout.glassPanes);
    this.destructibles.setProps(layout.destructibleProps, layout.interiorProps, (k) => this.city.propMeshes.kitMesh(k), this.city.propMeshes.shadowMesh, this.city.interiorKit.mesh);
    this.effects.setIndoorVolumes(layout.interiors.map((iv) => iv.aabb));
    // 12A-1 / 12A-4: one-shot per-sector PMREM bake (only when the district changes) and the sector-tinted
    // fog, mirrored exactly into the SkyDome horizon so towers fade into the sky with no seam.
    const palette = layout.stats.palette;
    if (index !== this.envSector) {
      this.renderer.buildEnvironment(palette, index);
      this.envSector = index;
    }
    this.city.setSkyHorizon(this.renderer.setSectorAtmosphere(palette));
    this.kickDoor = -1;
    this.attract.rebuild(layout);
    this.layout = layout;
    // 10D-4: re-arm breaker sparks (staggered), forget pending thunder; 10D-5: no rain smear on the jump.
    for (let i = 0; i < this.sparkNext.length; i++) this.sparkNext[i] = this.clock.simTime + 1.5 + ((i * 2.618) % 1) * 4;
    this.dripCursor = 0;
    this.thunder.reset();
    this.camSnapped = true;
    this.sectorIndex = index;
    this.sectorLabel = this.loop > 0 ? `${layout.sector.name} · LOOP ${this.loop + 1}` : layout.sector.name;
    return layout;
  }

  private setGateOpen(open: boolean): void {
    this.city.setGateOpen(open);
    this.physics.setGateOpen(open);
  }

  private updateSectorLabel(): void {
    const sectorEl = document.getElementById('title-sector');
    if (sectorEl) sectorEl.textContent = `${this.layout.sector.name} // ${this.layout.sector.subtitle}`;
  }

  private setState(s: AppState): void {
    this.state = s;
    const playing = s === 'PLAYING';
    if (s !== 'PAUSED') this.pauseMini = false;
    // 12D-1a: the scripted benchmark plays with gameplay input off (camera on the cinematic path).
    this.input.gameplayEnabled = playing && !this.benchMode;
    // 5A-4: nothing pressed on the title / pause / modal screens leaks into the first frame of play.
    if (playing) this.input.clearActions();
    this.input.setUnloadGuard(s !== 'TITLE');
    // 5A-2: rain, wind, BGM and every world SE are fully silent while paused, on the result screen and title.
    this.audio.setPaused(s === 'PAUSED' || s === 'RESULT' || s === 'TITLE' || s === 'PHOTO');
    if (!playing) this.thunder.reset();
    const pause = document.getElementById('pause');
    pause?.classList.toggle('visible', s === 'PAUSED');
    pause?.classList.toggle('mini', s === 'PAUSED' && this.pauseMini);
    document.getElementById('title')?.classList.toggle('playing', s !== 'TITLE');
    // 5B-5: the title uses right-side drawers (SETTINGS / PROTOCOL buttons); the pause screen shows settings.
    this.hud.showPanels(s === 'PAUSED' && !this.pauseMini, false, s === 'TITLE');
    this.hud.setVisible(s !== 'TITLE' && s !== 'PHOTO');
    this.hud.setDim(s === 'SKILL' || s === 'RESULT');
    // 10B-2: the pulse-scan radar is live only while PLAYING (no sweep, blip fade, redraw or ping otherwise).
    this.hud.setRadarFrozen(!playing);
    this.viewModel.root.visible = s !== 'TITLE' && s !== 'PHOTO';
    // 12B-4 Photo Mode overlay (canvas-drag look surface + control strip).
    document.getElementById('photo')?.classList.toggle('visible', s === 'PHOTO');
    if (playing) (document.activeElement as HTMLElement | null)?.blur?.();
    if (s === 'PAUSED') this.refreshPauseInfo();
  }

  // =============================================================================================
  // 12B-3 / 12B-4 indoor query & Photo Mode
  // =============================================================================================
  /** Camera inside an interior AABB? + that room's openness (open / breached door or shattered pane). */
  private updateIndoor(p: THREE.Vector3): void {
    queryIndoor(this.layout.interiors, p.x, p.y, p.z, this.destructibles, _indoor);
    this.indoor = _indoor.indoor;
    this.indoorOpenness = _indoor.openness;
  }

  /** PAUSED → PHOTO: save the exact player camera and hand the view to the free camera. */
  private enterPhotoMode(): void {
    if (this.state !== 'PAUSED') return;
    const cam = this.renderer.camera;
    const ph = this.photo;
    ph.savedPos.copy(cam.position);
    ph.savedQuat.copy(cam.quaternion);
    ph.savedFov = cam.fov;
    _photoEuler.setFromQuaternion(cam.quaternion, 'YXZ');
    ph.yaw = _photoEuler.y;
    ph.pitch = _photoEuler.x;
    ph.roll = 0;
    ph.fov = clamp(cam.fov, PHOTO.FOV_MIN, PHOTO.FOV_MAX);
    ph.filter = Math.max(0, PHOTO_FILTERS.indexOf(this.renderer.getFilter()));
    ph.dragging = false;
    for (const k in ph.keys) ph.keys[k] = false;
    this.setState('PHOTO');
    this.updatePhotoStatus();
  }

  /** PHOTO → PAUSED: restore the player camera verbatim and the player's own screen filter. */
  private exitPhotoMode(): void {
    if (this.state !== 'PHOTO') return;
    const cam = this.renderer.camera;
    const ph = this.photo;
    cam.position.copy(ph.savedPos);
    cam.quaternion.copy(ph.savedQuat);
    this.renderer.setFov(ph.savedFov);
    cam.updateMatrixWorld();
    ph.dragging = false;
    document.getElementById('photo')?.classList.remove('dragging');
    this.applySetting('filter');
    this.setState('PAUSED');
  }

  /** Free-fly camera: WASD along the view, Q / E down / up, Shift fast, Ctrl slow; clamped to the district. */
  private updatePhotoCamera(realDt: number, cam: THREE.PerspectiveCamera): void {
    const ph = this.photo;
    const k = ph.keys;
    const sp = PHOTO.SPEED * (k.ShiftLeft || k.ShiftRight ? PHOTO.FAST : 1) * (k.ControlLeft || k.ControlRight ? PHOTO.SLOW : 1) * realDt;
    const cy = Math.cos(ph.yaw);
    const sy = Math.sin(ph.yaw);
    const cp = Math.cos(ph.pitch);
    const f = (k.KeyW ? 1 : 0) - (k.KeyS ? 1 : 0);
    const r = (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0);
    const u = (k.KeyE ? 1 : 0) - (k.KeyQ ? 1 : 0);
    _photoMove.set(-sy * cp * f + cy * r, Math.sin(ph.pitch) * f + u, -cy * cp * f - sy * r);
    cam.position.addScaledVector(_photoMove, sp);
    const H = LEVEL.HALF_EXTENT_M;
    cam.position.set(clamp(cam.position.x, -H, H), clamp(cam.position.y, PHOTO.Y_MIN, PHOTO.Y_MAX), clamp(cam.position.z, -H, H));
    cam.rotation.set(ph.pitch, ph.yaw, ph.roll, 'YXZ');
    this.renderer.setFov(ph.fov);
    cam.updateMatrixWorld();
  }

  /** Synchronous capture: render this exact frame, then read it back before the drawing buffer is cleared. */
  private capturePhoto(): void {
    if (this.state !== 'PHOTO') return;
    this.renderer.render();
    const url = this.renderer.renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `strand-protocol-${this.layout.sector.name.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${Date.now()}.png`;
    a.click();
    this.audio.uiTick();
  }

  private updatePhotoStatus(): void {
    const el = document.getElementById('photo-status');
    if (!el) return;
    const ph = this.photo;
    const label = SCREEN_FILTERS.find((x) => x.id === PHOTO_FILTERS[ph.filter])?.label ?? PHOTO_FILTERS[ph.filter];
    el.textContent = `${label.toUpperCase()} · FOV ${Math.round(ph.fov)}° · ROLL ${Math.round(ph.roll / DEG2RAD)}°`;
  }

  /** Photo Mode controls: keyboard (window), canvas-drag look + wheel FOV (overlay), capture button. */
  private bindPhotoMode(): void {
    const ph = this.photo;
    const overlay = document.getElementById('photo');
    const strip = document.getElementById('photo-strip');
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (this.state === 'PAUSED' && e.code === 'KeyP' && !e.repeat) {
        e.preventDefault();
        this.enterPhotoMode();
        return;
      }
      if (this.state !== 'PHOTO') return;
      if (e.code in ph.keys) {
        ph.keys[e.code] = true;
        e.preventDefault();
        return;
      }
      if (e.repeat && e.code !== 'BracketLeft' && e.code !== 'BracketRight' && e.code !== 'KeyZ' && e.code !== 'KeyX') return;
      let handled = true;
      switch (e.code) {
        case 'Escape':
        case 'KeyP':
          this.exitPhotoMode();
          break;
        case 'Digit1':
        case 'Digit2':
        case 'Digit3':
        case 'Digit4':
        case 'Digit5':
          ph.filter = Number(e.code.slice(5)) - 1;
          this.renderer.setFilter(PHOTO_FILTERS[ph.filter]);
          break;
        case 'BracketLeft':
          ph.fov = clamp(ph.fov - 2.5, PHOTO.FOV_MIN, PHOTO.FOV_MAX);
          break;
        case 'BracketRight':
          ph.fov = clamp(ph.fov + 2.5, PHOTO.FOV_MIN, PHOTO.FOV_MAX);
          break;
        case 'KeyZ':
          ph.roll = clamp(ph.roll - 2.5 * DEG2RAD, -PHOTO.ROLL_MAX_DEG * DEG2RAD, PHOTO.ROLL_MAX_DEG * DEG2RAD);
          break;
        case 'KeyX':
          ph.roll = clamp(ph.roll + 2.5 * DEG2RAD, -PHOTO.ROLL_MAX_DEG * DEG2RAD, PHOTO.ROLL_MAX_DEG * DEG2RAD);
          break;
        case 'KeyC':
          ph.roll = 0;
          break;
        case 'KeyL':
          // Strike toward the view direction: world forward (−sin yaw, −cos yaw) → atan2(z, x).
          this.city.triggerLightningOverride(Math.atan2(-Math.cos(ph.yaw), -Math.sin(ph.yaw)), 0.45);
          break;
        case 'Space':
          this.capturePhoto();
          break;
        case 'KeyH':
          strip?.classList.toggle('hidden');
          break;
        default:
          handled = false;
      }
      if (handled) {
        e.preventDefault();
        this.updatePhotoStatus();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code in ph.keys) ph.keys[e.code] = false;
    });
    window.addEventListener('blur', () => {
      for (const k in ph.keys) ph.keys[k] = false;
    });
    document.getElementById('photo-capture')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.capturePhoto();
    });
    if (!overlay) return;
    // Direct canvas-drag look (no pointer lock: Esc stays free to leave Photo Mode).
    overlay.addEventListener('pointerdown', (e) => {
      if (this.state !== 'PHOTO' || (e.target instanceof Element && e.target.closest('#photo-strip'))) return;
      ph.dragging = true;
      overlay.classList.add('dragging');
      overlay.setPointerCapture(e.pointerId);
    });
    overlay.addEventListener('pointermove', (e) => {
      if (!ph.dragging || this.state !== 'PHOTO') return;
      const k = PHOTO.LOOK_RAD_PER_PX * (ph.fov / 84);
      ph.yaw -= e.movementX * k;
      ph.pitch = clamp(ph.pitch - e.movementY * k, -1.5, 1.5);
    });
    const endDrag = (e: PointerEvent): void => {
      ph.dragging = false;
      overlay.classList.remove('dragging');
      if (overlay.hasPointerCapture(e.pointerId)) overlay.releasePointerCapture(e.pointerId);
    };
    overlay.addEventListener('pointerup', endDrag);
    overlay.addEventListener('pointercancel', endDrag);
    overlay.addEventListener(
      'wheel',
      (e) => {
        if (this.state !== 'PHOTO') return;
        e.preventDefault();
        ph.fov = clamp(ph.fov + Math.sign(e.deltaY) * 2.5, PHOTO.FOV_MIN, PHOTO.FOV_MAX);
        this.updatePhotoStatus();
      },
      { passive: false },
    );
  }

  private refreshPauseInfo(): void {
    const owned = SKILLS.filter((k) => this.skills[k.id] > 0).map((k) => ({ name: k.name, level: this.skills[k.id] }));
    const mods = MODIFIERS.filter((m) => this.activeMods.has(m.id)).map((m) => m.label);
    this.hud.setPauseInfo(
      `${this.layout.sector.name} · LOOP ${this.loop + 1} · TIME ${formatTime(this.stats.timeS)} · DEATHS ${this.stats.deaths}` +
        (mods.length ? ` · ${mods.join(' + ')}` : ''),
      owned,
    );
  }

  /** Title → new run: skills reset, challenge modifiers from the save, drop into the first district. */
  private deploy(): void {
    this.audio.init();
    this.skills = emptySkillLevels();
    this.activeMods = new Set(this.store.data.cleared ? this.store.data.activeModifiers : []);
    this.player.maxHp = this.activeMods.has('ONE_SHOT_PROTOCOL') ? ONE_SHOT_HP : PLAYER.MAX_HP;
    this.loop = 0;
    this.flow.reset();
    this.stats = createRunStats(1);
    this.hud.clearFlowLog();
    if (this.sectorIndex !== this.startSector || this.layout.loop !== 0) {
      // 12D-1a: a rebuild is held behind the fader until its programs are warm (play starts after).
      void this.rebuildWarm(this.startSector).then(() => {
        this.showSectorBanner();
        this.setState('PLAYING');
        if (!this.benchMode) this.input.requestPointerLock();
      });
      return;
    }
    this.spawnPlayer();
    this.showSectorBanner();
    if (this.settingsWarm) {
      // 12D-1a: a quality / shadows change from the title drawer is still compiling — wait on the light
      // "CLICK TO DEPLOY" overlay; the pointer-lock resume goes through resumeAfterWarmUp (CALIBRATING…).
      this.pauseMini = true;
      this.setState('PAUSED');
      this.input.requestPointerLock();
      return;
    }
    this.setState('PLAYING');
    if (!this.benchMode) this.input.requestPointerLock();
  }

  /**
   * 12D-1a: fader on → build `index` → spawn → await warm-up → fader off. The state stays TRANSITION (no gameplay,
   * frozen sim) until the returned promise resolves; the caller then starts play.
   */
  private async rebuildWarm(index: number): Promise<void> {
    const fader = document.getElementById('fader');
    fader?.classList.add('on');
    this.setState('TRANSITION');
    this.transitionT = -1;
    this.buildSector(index);
    this.updateSectorLabel();
    this.spawnPlayer();
    await this.warmUp();
    fader?.classList.remove('on');
  }

  /** 12D-1a: warm every program of the current scenes (single-flight; never rejects). Logs under `?debug=1`. */
  warmUp(): Promise<RendererWarmUp | null> {
    return this.renderer.warmUp().then(
      (r) => {
        this.lastWarmUp = r;
        if (this.debugEl) console.info(`[12D] warm-up: programs ${r.programsBefore} → ${r.programsAfter} in ${r.ms.toFixed(0)} ms (compile ${(r.compileMs ?? 0).toFixed(0)} + settle frame ${(r.settleMs ?? 0).toFixed(0)})`);
        return r;
      },
      (err: unknown) => {
        console.warn('[12D] warm-up failed', err);
        return null;
      },
    );
  }

  // =============================================================================================
  // 12D-1a debug effect catalogue (`?debug=1` Gate W) and `?bench=1`
  // =============================================================================================
  get isBench(): boolean {
    return this.benchMode;
  }

  /**
   * Gate W (`?debug=1` only): fires every visual one-shot once, 6–20 m ahead of the camera — impacts / bursts of
   * every kind, debris of every surface + glass, prop-break profiles, glass, door breach + boot kick, a death of
   * each humanoid kind and a drone, armour strip + endo hit, shield break, VALKYRIE wing break + phase 2 (S5),
   * sky lightning, gun fire / muzzle flashes / empty magazine, grapple fire → latch ring → whip, and the BT /
   * critical / death-glitch post states plus a hit-stop. Programs after this must equal the warm-up count.
   */
  debugFireAllEffects(): void {
    if (!this.debugEl) return;
    const cat = this.fxCatalogue ?? (this.fxCatalogue = this.buildFxCatalogue());
    const done = this.fxDelayedDone ?? (this.fxDelayedDone = new Uint8Array(cat.length));
    done.fill(0);
    for (let i = 0; i < cat.length; i++) {
      if (cat[i].delayS) continue;
      this.fxPointAhead(i, _dbgP);
      cat[i].fire(_dbgP, _dbgF);
    }
    this.debugFxT = DEBUG_FX_WINDOW_S;
  }

  /** Point `BENCH_FIRE_MIN_M … BENCH_FIRE_MAX_M` ahead of the camera, golden-ratio spaced by `k`. */
  private fxPointAhead(k: number, out: THREE.Vector3): THREE.Vector3 {
    const cam = this.renderer.camera;
    cam.getWorldDirection(_dbgF);
    const d = BENCH_FIRE_MIN_M + ((k * 0.618034) % 1) * (BENCH_FIRE_MAX_M - BENCH_FIRE_MIN_M);
    return out.copy(cam.position).addScaledVector(_dbgF, d);
  }

  /** Ground (or deck / roof) below `p` → `out`; falls back to the player's feet height. */
  private fxGround(p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    _dbgV.copy(p);
    _dbgV.y += 2;
    this.physics.raycast(_dbgV, _dbgDown, 80, _dbgHit);
    if (_dbgHit.hit) return out.copy(_dbgHit.point);
    return out.set(p.x, this.player.position.y, p.z);
  }

  /** Spawns `kind` on the ground at `p` (debug helpers); returns its debugState index or −1. */
  private fxSpawnAt(kind: EnemyKind, p: THREE.Vector3): number {
    const i = this.enemies.debugSpawn(kind);
    if (i < 0) return -1;
    this.fxGround(p, _dbgS);
    this.enemies.debugPlace(i, _dbgS.x, kind === 'DRONE' ? _dbgS.y + 3 : _dbgS.y, _dbgS.z, Math.atan2(_dbgF.x, _dbgF.z));
    return i;
  }

  /**
   * Breaks one prop of each not-yet-seen chunk profile (break material × max HP × noise radius — the inputs that
   * select its debris / sound), at most `max` per call. Numeric keys: no string building.
   */
  private fxBreakProps(max: number): void {
    const d = this.destructibles;
    let n = 0;
    for (let i = 0; i < d.propCount && n < max; i++) {
      if (d.propBroken(i)) continue;
      const key = d.propMaterial(i).charCodeAt(0) * 100000 + d.propMaxHp(i) * 1000 + Math.round(d.propNoiseRadius(i));
      if (this.benchPropSeen.has(key)) continue;
      this.benchPropSeen.add(key);
      if (d.breakProp(i, null, _dbgF, false)) n++;
    }
  }

  private buildFxCatalogue(): FxEntry[] {
    const cat: FxEntry[] = [];
    const fx = this.effects;
    const cam = this.renderer.camera;
    for (const k of Object.keys(BURST) as (keyof typeof BURST)[]) {
      cat.push({ name: `burst.${k}`, bench: true, fire: (p) => fx.burst(p, UP, BURST[k]) });
    }
    const scorch = (enemy: boolean, sniper: boolean) => (p: THREE.Vector3): void => {
      _dbgV.copy(p);
      _dbgV.y += 2;
      this.physics.raycast(_dbgV, _dbgDown, 80, _dbgHit);
      if (_dbgHit.hit) fx.addScorch(_dbgHit.point, _dbgHit.normal, enemy, sniper);
    };
    cat.push({ name: 'impact.scorch.world', bench: true, fire: scorch(false, false) });
    cat.push({ name: 'impact.scorch.sniper', bench: true, fire: scorch(false, true) });
    cat.push({ name: 'impact.scorch.enemy', bench: true, fire: scorch(true, false) });
    const surfaces: readonly [string, number, boolean, number][] = [
      ['DEFAULT', DEBRIS_SURFACE.DEFAULT, false, 0x8a8f99],
      ['MATTE', DEBRIS_SURFACE.MATTE, false, 0x6b5a48],
      ['PLASTIC', DEBRIS_SURFACE.PLASTIC, false, 0xd0402a],
      ['METAL', DEBRIS_SURFACE.METAL, false, 0x9aa4b0],
      ['GLASS', DEBRIS_SURFACE.DEFAULT, true, 0x9fd8ff],
    ];
    for (const [nm, surf, glass, col] of surfaces) {
      cat.push({
        name: `debris.${nm}`,
        bench: true,
        fire: (p, f) => {
          const floorY = this.fxGround(p, _dbgS).y;
          for (let j = 0; j < 4; j++) {
            _dbgV.set(f.x * 2 + (j - 1.5), 3 + j * 0.4, f.z * 2 - (j - 1.5) * 0.5);
            _dbgU.set(0.16 + j * 0.03, 0.05, 0.12);
            fx.debris.spawnV(p, _dbgV, _dbgU, col, glass, floorY, -1, 0, surf);
          }
        },
      });
    }
    cat.push({ name: 'ring', bench: true, fire: (p) => fx.spawnRing(p, UP, 0x38f8ff, 3, 0.4, 6, 0.45) });
    const casing = (sniper: boolean) => (p: THREE.Vector3, f: THREE.Vector3): void => {
      _dbgR.crossVectors(f, UP).normalize();
      fx.spawnCasing(p, _dbgR, UP, sniper);
    };
    cat.push({ name: 'casing.pistol', bench: true, fire: casing(false) });
    cat.push({ name: 'casing.sniper', bench: true, fire: casing(true) });
    cat.push({ name: 'barrel.steam', bench: true, fire: (p) => fx.emitBarrelSteam(p) });
    for (const g of ['PISTOL', 'SNIPER'] as const) {
      // Muzzle flash on the view model + world muzzle burst (bench-safe: no round leaves the barrel).
      cat.push({ name: `muzzle.${g}`, bench: true, fire: (p, f) => { this.viewModel.onFire(g); fx.burst(p, f, BURST.MUZZLE); } });
      // Real fire path (round, tracer, impact). In the bench too: each gun fires at most once per 20 s sector
      // (the catalogue cycle is longer), so at most two kills — never a district clear.
      cat.push({ name: `fire.${g}`, bench: true, fire: () => this.equipment.debugFire(g, cam) });
      cat.push({ name: `empty.${g}`, bench: true, fire: () => this.equipment.debugSetAmmo(g, 0) });
    }
    // Grapple fire → latch ring → whip (the player swings, so not in the bench).
    cat.push({
      name: 'grapple',
      bench: false,
      fire: () => {
        // Aim at the nearest enabled grapple anchor in range for this one shot (the real snap path latches →
        // gold ring + cable whip), then restore the view. Falls back to the current aim when none is in range.
        const pl = this.player;
        const pitch = pl.pitch;
        const yaw = pl.yaw;
        pl.eyePosition(_dbgR);
        let best = GRAPPLE.RANGE * GRAPPLE.RANGE * 0.8;
        let found = false;
        for (const a of this.layout.anchors) {
          if (!a.enabled) continue;
          const d2 = a.position.distanceToSquared(_dbgR);
          if (d2 >= best || d2 < 9) continue;
          best = d2;
          _dbgS.copy(a.position).sub(_dbgR);
          found = true;
        }
        if (found) {
          pl.yaw = Math.atan2(-_dbgS.x, -_dbgS.z);
          pl.pitch = Math.atan2(_dbgS.y, Math.hypot(_dbgS.x, _dbgS.z));
        }
        this.equipment.debugFire('GRAPPLE', cam);
        pl.pitch = pitch;
        pl.yaw = yaw;
      },
    });
    cat.push({ name: 'kick.boot', bench: true, fire: () => void this.viewModel.startKick() });
    cat.push({
      name: 'door.breach',
      bench: true,
      fire: () => {
        const d = this.destructibles;
        for (let i = 0; i < d.doorCount; i++) {
          if (d.doorState(i) !== 'CLOSED') continue;
          d.breachDoor(i, d.doorInward(i, _dbgV));
          return;
        }
      },
    });
    cat.push({
      name: 'glass.shatter',
      bench: true,
      fire: (_p, f) => {
        const d = this.destructibles;
        for (let i = 0; i < d.glassCount; i++) {
          if (d.glassBroken(i)) continue;
          const g = d.glassSpec(i);
          if (!g) continue;
          d.shatterGlass(i, _dbgS.set(g.x, g.y + g.height * 0.5, g.z), f);
          return;
        }
      },
    });
    cat.push({
      name: 'prop.profiles',
      bench: true,
      fire: () => {
        if (!this.benchMode) this.benchPropSeen.clear();
        this.fxBreakProps(this.benchMode ? 1 : 1e9);
      },
    });
    for (const kind of DBG_DEATH_KINDS) {
      cat.push({
        name: `death.${kind}`,
        bench: true,
        fire: (p) => {
          const i = this.fxSpawnAt(kind, p);
          if (i >= 0) this.enemies.debugDamage(i, 1e6, false, 0);
        },
      });
    }
    cat.push({
      name: 'armour.strip+endo',
      bench: true,
      fire: (p) => {
        const i = this.fxSpawnAt('ENFORCER', p);
        const e = i >= 0 ? this.enemies.debugEnemy(i) : null;
        if (!e) return;
        this.enemies.debugDamage(i, e.maxHp * 0.45, false, 1);
        this.enemies.debugDamage(i, e.maxHp * 0.3, false, 1);
        this.enemies.debugDamage(i, e.maxHp * 0.05, false, 0);
      },
    });
    cat.push({ name: 'shield.break', bench: true, fire: (p) => this.fxBreakParts(p, true) });
    cat.push({ name: 'boss.phase2', bench: true, fire: () => this.fxBossPhase2() });
    cat.push({ name: 'boss.wings', bench: true, delayS: 0.5, fire: (p) => this.fxBreakParts(p, false) });
    cat.push({ name: 'sky.lightning', bench: true, fire: () => this.city.triggerLightningOverride(Math.random() * Math.PI * 2, 0.45) });
    const post = this.renderer.postFx;
    cat.push({ name: 'post.bulletTime', bench: false, fire: () => void (post.bulletTime = 1) });
    cat.push({ name: 'post.critical', bench: false, fire: () => void (post.critical = 1) });
    cat.push({
      name: 'post.deathGlitch',
      bench: false,
      fire: () => {
        post.glitch = 1;
        post.fade = 0.5;
      },
    });
    cat.push({ name: 'hitstop', bench: false, fire: () => this.clock.hitstop(HITSTOP.BODY_KILL) });
    return cat;
  }

  /**
   * `shield`: breaks an AEGIS shield through the real impact path (spawns an AEGIS at `p` when none has one).
   * Otherwise (Sector 5): breaks both VALKYRIE wings through the same path.
   */
  private fxBreakParts(p: THREE.Vector3, shield: boolean): void {
    const targets = this.enemies.targets;
    if (shield) {
      let has = false;
      for (let k = 0; k < targets.length && !has; k++) has = targets[k].alive && targets[k].shield === true;
      if (!has) this.fxSpawnAt('AEGIS', p);
    }
    _dbgImpact.damage = 1e5;
    _dbgImpact.direction.copy(_dbgF);
    for (let k = 0; k < targets.length; k++) {
      const t = targets[k];
      if (!t.alive) continue;
      const part = t.id & 3;
      if (shield ? !t.shield : part < 2) continue;
      _dbgImpact.target = t;
      _dbgImpact.point.copy(t.bodyCenter);
      this.enemies.handleImpact(_dbgImpact);
      if (shield) break;
    }
    _dbgImpact.target = null;
  }

  /** Sector 5: VALKYRIE to 45 % HP — the next boss think shifts her into phase 2 (never a kill; not while downed). */
  private fxBossPhase2(): void {
    for (let i = 0; ; i++) {
      const e = this.enemies.debugEnemy(i);
      if (!e) break;
      if (!e.isBoss || !e.alive || e.bossPhase !== 1 || e.hp <= e.maxHp * 0.5) continue;
      this.enemies.debugDamage(i, e.hp - e.maxHp * 0.45, false, 1);
      break;
    }
  }

  /** `?bench=1`: deploy without pointer lock, then measure each BENCH_SECTORS district through the normal path. */
  async runBench(): Promise<void> {
    if (!this.benchMode) return;
    const gl = this.renderer.renderer.getContext() as WebGL2RenderingContext;
    this.player.invulnerable = true;
    this.clock.hitstopDisabled = true;
    const timer = GpuTimer.create(gl);
    // 12E-1a profile: needs a GPU timer query (or the explicit SwiftShader stand-in); otherwise the normal bench.
    const profile = this.profileMode && (timer !== null || this.profileFake);
    if (this.profileMode && !profile) this.benchNotice(PROFILE_NO_TIMER);
    this.benchProbe = new FrameProbe(gl, profile && this.profileFake ? null : timer, profile && this.profileFake);
    this.renderer.gpuTimer = this.benchProbe;
    this.benchScratch = new Float32Array(BENCH_FRAME_CAP);
    this.benchResults.length = 0;
    this.benchStartMs = performance.now();
    this.deploy();
    if (profile) {
      this.profileRun = new ProfileRunner(this.profileHost(this.benchProbe), this.profileQuick);
      this.profileRun.start();
      return;
    }
    this.benchRecs = BENCH_SECTORS.map(() => new FrameRecorder(BENCH_FRAME_CAP));
    this.benchSector = 0;
    await this.benchEnterSector(BENCH_SECTORS[0]);
  }

  /** ?bench=1 boot (before the loop starts): idle rAF median with nothing rendering (uncapped check). */
  async measureIdleRaf(): Promise<void> {
    if (this.benchMode) this.benchIdleRafMs = await measureIdleRaf();
  }

  /** Small top banner (bench / profile notices). */
  private benchNotice(text: string): void {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:101;padding:6px 14px;border:1px solid #ff6a6a;' +
      'background:rgba(20,4,8,0.9);color:#ffd0d0;font:12px "JetBrains Mono",Consolas,monospace;letter-spacing:0.12em;pointer-events:none;';
    document.body.appendChild(el);
    console.warn('[STRAND-PROFILE]', text);
  }

  /** Shared env block of the bench / profile JSON (run-level refresh + uncapped). */
  private benchEnv(refresh: RefreshStats): BenchEnv {
    const r = this.renderer;
    const uncapped = isUncapped(this.benchIdleRafMs, refresh.refreshMs);
    const gl = r.renderer.getContext() as WebGL2RenderingContext;
    const g = gpuStrings(gl);
    const commit = benchCommit();
    return {
      userAgent: navigator.userAgent,
      gpuRenderer: g.renderer,
      gpuVendor: g.vendor,
      canvasW: r.renderer.domElement.width,
      canvasH: r.renderer.domElement.height,
      dpr: r.renderer.getPixelRatio(),
      quality: r.qualityPreset,
      lowLatency: r.isLowLatency,
      msaaSamples: r.composer.renderTarget1.samples,
      commit,
      uncapped,
      idleRafMs: this.benchIdleRafMs,
      refreshMs: refresh.refreshMs,
      refreshMsRaw: refresh.refreshMsRaw,
      refreshHz: refresh.refreshHz,
      vrrSuspect: refresh.vrrSuspect,
      budgetMs: benchBudgetMs(uncapped, refresh.refreshMs),
    };
  }

  /** 12E-1a profile host: views (sector + pose + P3 boss), warm-up, toggle targets, result delivery. */
  private profileHost(probe: FrameProbe): ConstructorParameters<typeof ProfileRunner>[0] {
    return {
      probe,
      enterView: (view) => this.profileEnterView(view),
      warmUp: () => this.warmUp(),
      targets: () => ({
        scene: this.renderer.scene,
        cityRoot: this.city.root,
        renderer: this.renderer,
        city: this.city,
        overrides: (this.profileRun as ProfileRunner).overrides,
      }),
      env: (refresh) => ({ ...this.benchEnv(refresh), timer: probe.isFake ? 'fake' : 'EXT_disjoint_timer_query_webgl2' }),
      finish: (result) => this.profileFinish(result),
    };
  }

  private async profileEnterView(view: ProfileViewId): Promise<void> {
    this.profileBoss = null;
    await this.rebuildWarm(PROFILE_VIEW_SECTOR[view]);
    this.setState('PLAYING');
    const L = this.layout;
    const pose = this.profilePose;
    // P1 S1 / P2 S4 / P3 S5: player spawn at eye height, playerSpawnYaw (the player stands there: P3 boss has line of
    // sight). P2 (director decision 12E-1a) looks 5° down the street: road, cars, lamps and façades in frame.
    pose.pos.copy(L.playerSpawn).setY(L.playerSpawn.y + PLAYER.EYE_HEIGHT);
    pose.yaw = L.playerSpawnYaw;
    pose.pitch = view === 'P2' ? PROFILE_P2_PITCH : 0;
    if (view !== 'P3') return;
    this.player.spawn(L.playerSpawn, L.playerSpawnYaw);
    const cam = this.renderer.camera;
    cam.position.copy(pose.pos);
    cam.rotation.set(pose.pitch, pose.yaw, 0, 'YXZ');
    cam.updateMatrixWorld();
    this.benchPlaceBoss();
    this.fxBossPhase2();
    for (let i = 0; ; i++) {
      const e = this.enemies.debugEnemy(i);
      if (!e) break;
      if (e.isBoss && e.alive) {
        this.profileBoss = e;
        break;
      }
    }
    this.profileFxT = 0;
  }

  /** 12E-1a profile (per frame, after the player-camera / attract writes): fixed view pose. */
  private profileApplyPose(cam: THREE.PerspectiveCamera): void {
    const p = this.profilePose;
    cam.position.copy(p.pos);
    cam.rotation.set(p.pitch, p.yaw, 0, 'YXZ');
  }

  /**
   * 12E-1a profile (per frame, after fixedUpdate / `fx.rainDrops`, before enemies.frameUpdate): lens-drop override and
   * the P3 boss pin (25 m ahead of the camera) with a ring + spark burst at her every second. Allocation-free.
   */
  private profileFrameHook(cam: THREE.PerspectiveCamera, realDt: number): void {
    const run = this.profileRun as ProfileRunner;
    if (run.overrides.lensDropsOff) this.renderer.postFx.rainDrops = 0;
    const boss = this.profileBoss;
    if (run.view !== 'P3' || !boss || !boss.alive) return;
    let bi = -1;
    for (let i = 0; ; i++) {
      const e = this.enemies.debugEnemy(i);
      if (!e) break;
      if (e === boss) {
        bi = i;
        break;
      }
    }
    if (bi < 0) return;
    cam.getWorldDirection(_dbgF);
    _dbgP.copy(cam.position).addScaledVector(_dbgF, PROFILE_BOSS_DIST_M);
    _dbgP.y = Math.max(_dbgP.y, cam.position.y) + 4;
    this.enemies.debugPlace(bi, _dbgP.x, _dbgP.y, _dbgP.z, Math.atan2(-_dbgF.x, -_dbgF.z));
    this.profileFxT += realDt;
    if (this.profileFxT >= PROFILE_BOSS_FX_EVERY_S) {
      this.profileFxT -= PROFILE_BOSS_FX_EVERY_S;
      this.effects.spawnRing(_dbgP, UP, VALKYRIE_BEHAVIOUR.WING_COLOR_P2, 4, 0.5, 14, 0.6);
      this.effects.burst(_dbgP, UP, BURST.SPARK);
    }
  }

  private profileFinish(result: ProfileResult): void {
    this.renderer.gpuTimer = null;
    const json = JSON.stringify(result);
    console.log('[STRAND-PROFILE]', json);
    window.__STRAND_PROFILE__ = result;
    showProfilePanel(result, json);
  }

  private async benchEnterSector(index: number): Promise<void> {
    this.benchPhase = 'WARMING';
    await this.rebuildWarm(index);
    this.benchWarmMs = this.lastWarmUp ? this.lastWarmUp.ms : 0;
    this.benchPropSeen.clear();
    this.showSectorBanner();
    this.setState('PLAYING');
    this.benchT = 0;
    this.benchPhase = 'SETTLE';
  }

  /** Per frame after tick (bench only): settle → record raw rAF deltas + calls, scripted effects, next sector. */
  private benchFrame(rawMs: number): void {
    if (this.benchPhase === 'WARMING') return;
    const dt = rawMs / 1000;
    if (this.benchPhase === 'SETTLE') {
      this.benchT += dt;
      if (this.benchT < BENCH_SETTLE_S) return;
      this.benchPhase = 'RECORD';
      this.benchT = 0;
      this.benchNextFire = BENCH_FIRE_EVERY_S;
      this.benchNextLightning = BENCH_LIGHTNING_EVERY_S;
      this.benchBossPlaced = false;
      this.benchRecs[this.benchSector]?.reset();
      this.benchProbe?.resetSamples();
      this.benchProgramsStart = this.renderer.programCount;
      const mem = this.renderer.renderer.info.memory;
      this.benchTexStart = mem.textures;
      this.benchGeoStart = mem.geometries;
      return;
    }
    const rec = this.benchRecs[this.benchSector];
    if (!rec) return;
    rec.record(rawMs, this.renderer.drawCalls);
    this.benchT += dt;
    const cat = this.fxCatalogue ?? (this.fxCatalogue = this.buildFxCatalogue());
    while (this.benchT >= this.benchNextFire) {
      this.benchNextFire += BENCH_FIRE_EVERY_S;
      for (let tries = 0; tries < cat.length; tries++) {
        const e = cat[this.benchFireCursor++ % cat.length];
        if (!e.bench) continue;
        this.fxPointAhead(this.benchFireCursor, _dbgP);
        e.fire(_dbgP, _dbgF);
        break;
      }
    }
    if (this.benchT >= this.benchNextLightning) {
      this.benchNextLightning += BENCH_LIGHTNING_EVERY_S;
      this.city.triggerLightningOverride(Math.random() * Math.PI * 2, 0.45);
    }
    if (!this.benchBossPlaced && this.benchT >= BENCH_BOSS_AT_S && this.layout.sector.bossSummons) {
      this.benchBossPlaced = true;
      this.benchPlaceBoss();
    }
    if (this.benchT < BENCH_RECORD_S) return;
    const scratch = this.benchScratch ?? new Float32Array(BENCH_FRAME_CAP);
    const probe = this.benchProbe;
    const mem = this.renderer.renderer.info.memory;
    this.benchResults.push(
      sectorResult(BENCH_SECTORS[this.benchSector], rec, scratch, this.benchProgramsStart, this.renderer.programCount, this.benchWarmMs, probe ? probe.gpu : null, {
        cpu: probe ? probe.cpu : null,
        renderScale: this.renderer.renderScale,
        texturesStart: this.benchTexStart,
        texturesEnd: mem.textures,
        geometriesStart: this.benchGeoStart,
        geometriesEnd: mem.geometries,
      }),
    );
    this.benchSector++;
    if (this.benchSector < BENCH_SECTORS.length) {
      void this.benchEnterSector(BENCH_SECTORS[this.benchSector]);
      return;
    }
    this.benchFinish();
  }

  /** Sector 5 at t = 5 s: VALKYRIE in view ~24 m ahead of the camera (spawned through the debug helper if absent). */
  private benchPlaceBoss(): void {
    let bi = -1;
    for (let i = 0; ; i++) {
      const e = this.enemies.debugEnemy(i);
      if (!e) break;
      if (e.isBoss && e.alive) {
        bi = i;
        break;
      }
    }
    if (bi < 0) bi = this.enemies.debugSpawn('VALKYRIE');
    if (bi < 0) return;
    const cam = this.renderer.camera;
    cam.getWorldDirection(_dbgF);
    _dbgP.copy(cam.position).addScaledVector(_dbgF, 24);
    this.enemies.debugPlace(bi, _dbgP.x, Math.max(_dbgP.y, cam.position.y) + 4, _dbgP.z, Math.atan2(-_dbgF.x, -_dbgF.z));
  }

  private benchFinish(): void {
    this.benchPhase = 'DONE';
    this.renderer.gpuTimer = null;
    // 12E-1a: refresh detected once over every recorded frame of the run; per-sector counts use it.
    let total = 0;
    for (const rec of this.benchRecs) total += rec.n;
    const all = new Float32Array(Math.max(1, total));
    let o = 0;
    for (const rec of this.benchRecs) {
      all.set(rec.dt.subarray(0, rec.n), o);
      o += rec.n;
    }
    const refresh = refreshStats(all, total, new Float32Array(Math.max(1, total)));
    const env = this.benchEnv(refresh);
    this.benchResults.forEach((s, i) => applyRunRefresh(s, this.benchRecs[i], env.budgetMs));
    const result: BenchResult = {
      schema: BENCH_SCHEMA,
      commit: env.commit,
      env,
      sectors: this.benchResults.slice(),
      totalS: (performance.now() - this.benchStartMs) / 1000,
    };
    const json = JSON.stringify(result);
    console.log('[STRAND-BENCH]', json);
    window.__STRAND_BENCH__ = result;
    showBenchPanel(result, json);
  }

  /** Pointer lock regained while PAUSED: resume now, or once a settings warm-up finishes ("CALIBRATING…"). */
  private resumeAfterWarmUp(): void {
    if (!this.settingsWarm) {
      this.setState('PLAYING');
      return;
    }
    if (this.resumeWaiting) return;
    this.resumeWaiting = true;
    const hint = document.querySelector<HTMLElement>('#pause .hint');
    if (hint) hint.textContent = PAUSE_HINT_CALIBRATING;
    // The light "CLICK TO DEPLOY" overlay hides .hint: show the calibration notice in its message instead.
    const mini = document.querySelector<HTMLElement>('#pause .mini-msg');
    const miniHtml = mini ? mini.innerHTML : '';
    if (mini) mini.textContent = PAUSE_HINT_CALIBRATING;
    const settle = (): void => {
      // settingsWarm may have been replaced by a later define change: keep waiting for the newest one.
      const w = this.settingsWarm;
      if (w) {
        void w.then(settle);
        return;
      }
      this.resumeWaiting = false;
      if (hint) hint.textContent = PAUSE_HINT_RESUME;
      if (mini) mini.innerHTML = miniHtml;
      if (this.state === 'PAUSED' && this.input.isPointerLocked) this.setState('PLAYING');
    };
    settle();
  }

  /**
   * Deploy, district entry and the 500 ms death retry: the player and the whole sector (wave 1) restart together.
   * `restartSector` false only re-spawns the player (death after the sector was already cleared).
   */
  private spawnPlayer(restartSector = true): void {
    this.player.spawn(this.layout.playerSpawn, this.layout.playerSpawnYaw);
    this.camSnapped = true;
    this.equipment.reset();
    this.effects.clearProjectiles();
    this.accumulator = 0;
    this.deathTimer = -1;
    this.btKills = 0;
    this.wallStepTimer = 0;
    this.hud.eliminated(null);
    this.hud.resetRadar();
    // 12C-3: every (re)spawn — deploy, death retry, sector transition, endless loop — reboots the visor pods.
    this.hud.visorBoot();
    this.renderer.postFx.glitch = 0;
    this.renderer.postFx.fade = 0;
    this.renderer.postFx.critical = 0;
    if (!restartSector) return;
    // 11A / 11B: a restarted district gets its doors, glass and props back (setLevel → resetProps).
    this.destructibles.setLevel(this.physics, this.layout.colliders, this.layout.breachDoors, this.layout.glassPanes);
    this.kickDoor = -1;
    this.setGateOpen(this.debugGate);
    this.enemies.startSector(this.layout, this.loop);
    this.clearTimer = -1;
    this.clearAction = null;
    this.gateReady = this.debugGate;
    this.audio.setCalm(false);
  }

  /** 11A-2 [F] / [E]: crouched → silent open, otherwise a boot breach kick at the nearest door in view. */
  private interact(): void {
    const p = this.player;
    _iFwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    const i = this.destructibles.nearestDoor(p.position, _iFwd);
    if (i < 0) {
      // 11B-1: no door in view — a kick still smashes breakable props in boot reach.
      if (p.state !== 'CROUCHING' && this.kickablePropAhead() && this.viewModel.startKick()) {
        this.audio.kickWhoosh();
        this.kickDoor = KICK_PROPS;
      }
      return;
    }
    if (p.state === 'CROUCHING') {
      this.destructibles.openDoorQuietly(i);
      return;
    }
    if (this.viewModel.startKick()) {
      this.audio.kickWhoosh();
      this.kickDoor = i;
    }
  }

  /** 11B-1: an intact destructible prop within boot reach in front of the player (same filter + line of sight as the kick). */
  private kickablePropAhead(): boolean {
    return this.destructibles.kickBreak(this.player.position, _iFwd, PROP_KICK.REACH, true) > 0;
  }

  /** Per frame: contextual prompt + the kick's impact moment (breach the targeted door). */
  private updateInteract(frozen: boolean): void {
    const kickImpact = this.viewModel.consumeKickImpact();
    if (kickImpact && this.kickDoor >= 0) {
      const p = this.player;
      _iFwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
      // Still in reach of the boot at the impact frame (the player may have stepped away during the 0.1 s windup).
      if (this.destructibles.doorState(this.kickDoor) === 'CLOSED' && this.destructibles.nearestDoor(p.position, _iFwd, 2.6, 0.3) === this.kickDoor) {
        this.destructibles.breachDoor(this.kickDoor, _iFwd);
        p.addTrauma(KICK_SHAKE);
      }
      this.kickDoor = -1;
    } else if (kickImpact && this.kickDoor === KICK_PROPS) {
      const p = this.player;
      _iFwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
      if (this.destructibles.kickBreak(p.position, _iFwd) > 0) p.addTrauma(KICK_SHAKE);
      this.kickDoor = -1;
    }
    if (frozen || this.state !== 'PLAYING' || this.player.state === 'DEAD') {
      this.hud.setInteractPrompt(null);
      return;
    }
    const p = this.player;
    _iFwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    const near = this.destructibles.nearestDoor(p.position, _iFwd) >= 0;
    this.hud.setInteractPrompt(near ? (p.state === 'CROUCHING' ? '[F] OPEN QUIETLY' : '[F] BREACH KICK') : null);
  }

  private showSectorBanner(): void {
    const sec = this.layout.sector;
    this.hud.banner(sec.name, sec.subtitle, this.loop > 0 ? `ENDLESS PROTOCOL // LOOP ${this.loop + 1}` : '');
  }

  private beginDeath(totalMs: number): void {
    this.deathDuration = totalMs / 1000;
    this.deathTimer = 0;
  }

  /** All waves down: open the gate (Sectors 1–4) and queue the 3-choice skill modal, or the run result (Sector 5). */
  private onSectorCleared(): void {
    this.audio.setCalm(true);
    this.store.write();
    if (this.layout.sector.reward === 'RUN_COMPLETE') {
      this.clearAction = 'RESULT';
      this.clearTimer = CLEAR_TO_RESULT_S;
      return;
    }
    this.setGateOpen(true);
    this.audio.gateOpen();
    this.clearAction = 'SKILL';
    this.clearTimer = CLEAR_TO_MODAL_S;
  }

  /** §1.2 / §3.6-5: three choices, every click and the 1/2/3 keys disabled for the first 450 ms. */
  private openSkillModal(): void {
    const choices = rollSkillChoices(this.skills, Math.random);
    if (choices.length === 0) {
      this.gateReady = true;
      this.hud.flowLog('ALL PROTOCOLS MAXED', 0, 'skill');
      return;
    }
    this.setState('SKILL');
    this.input.lockClicks(INPUT.SKILL_MODAL_LOCK_MS);
    this.hud.openSkillModal(`${this.layout.sector.name} CLEARED`, choices, this.skills, this.input, (id) => this.pickSkill(id));
    this.input.exitPointerLock();
    this.audio.modalOpen();
  }

  private pickSkill(id: SkillId): void {
    this.skills[id] = Math.min(3, this.skills[id] + 1);
    this.gateReady = true;
    this.audio.uiSelect();
    this.hud.flowLog(`${SKILL_BY_ID[id].nameEn} Lv.${this.skills[id]}`, 0, 'skill');
    this.input.clearActions();
    // Resume through the pause state: the pick (click / key) is a user gesture, so the re-lock normally
    // succeeds at once; if the browser refuses it (common after a keyboard pick) a light one-click overlay
    // "PROTOCOL INSTALLED — CLICK TO DEPLOY" appears instead of the full settings pause screen (5A-5).
    this.pauseMini = true;
    this.setState('PAUSED');
    this.input.requestPointerLock();
  }

  /** Opened gate crossed (Sectors 1–4): fade, build the next district, keep skills / FLOW / run stats. */
  private beginTransition(): void {
    this.setState('TRANSITION');
    this.transitionT = 0;
    this.transitionBuilt = false;
    document.getElementById('fader')?.classList.add('on');
    this.audio.transition();
  }

  private updateTransition(realDt: number): void {
    // 12D-1a warming hold: transitionT is frozen (fader on) until the new district's programs are warm.
    if (this.transitionT < 0 || this.transitionWarming) return;
    this.transitionT += realDt;
    if (!this.transitionBuilt && this.transitionT >= TRANSITION_FADE_S) {
      this.transitionBuilt = true;
      this.buildSector(this.sectorIndex + 1);
      this.spawnPlayer();
      this.updateSectorLabel();
      this.transitionWarming = true;
      void this.warmUp().then(() => {
        this.transitionWarming = false;
        if (this.state !== 'TRANSITION') return;
        this.showSectorBanner();
        document.getElementById('fader')?.classList.remove('on');
      });
    }
    if (this.transitionBuilt && this.transitionT >= TRANSITION_FADE_S * 2) {
      this.transitionT = -1;
      this.setState(this.input.isPointerLocked ? 'PLAYING' : 'PAUSED');
    }
  }

  /** Sector 05 cleared: rank, records, unlocks, then endless loop or title (§8.3). */
  private showResult(): void {
    this.setState('RESULT');
    this.input.exitPointerLock();
    const st = this.stats;
    st.flowScore = Math.round(this.flow.earned * modifierScoreMultiplier(this.activeMods));
    const rank = computeRunRank(st);
    const save = this.store.data;
    const rec = recordRun(save, st, rank);
    save.maxLoop = Math.max(save.maxLoop, this.loop + 2);
    this.store.write();
    const avg = averageFlowRankIndex(st);
    const mult = modifierScoreMultiplier(this.activeMods);
    const notes: string[] = [];
    if (rec.newBestTime) notes.push('NEW BEST TIME');
    if (rec.newBestScore) notes.push('NEW BEST FLOW SCORE');
    for (const id of rec.unlocked) notes.push(`ENERGY COLOUR UNLOCKED — ${id}`);
    if (this.loop === 0) notes.push('ENDLESS PROTOCOL UNLOCKED · CHALLENGE MODIFIERS UNLOCKED');
    this.hud.showResult(
      {
        title: this.loop === 0 ? 'RUN COMPLETE' : `LOOP ${this.loop + 1} COMPLETE`,
        rank,
        rows: [
          ['CLEAR TIME', formatTime(st.timeS)],
          ['DEATHS', String(st.deaths)],
          ['KILLS', String(st.kills)],
          ['HEADSHOT RATE', `${Math.round(headshotRate(st) * 100)}%`],
          ['AVERAGE FLOW RANK', `${FLOW_RANKS[Math.round(avg)].id} (${avg.toFixed(2)})`],
          ['PEAK FLOW', String(Math.round(this.flow.peak))],
          ['GRAZES', String(st.grazes)],
          ['FLOW SCORE', mult > 1 ? `${st.flowScore} (×${mult.toFixed(2)})` : String(st.flowScore)],
        ],
        notes,
        endlessLabel: `ENDLESS PROTOCOL — LOOP ${this.loop + 2}`,
      },
      () => this.startNextLoop(),
      () => this.returnToTitle(),
    );
  }

  /** Endless Protocol: skills carry over; enemy HP +25 %, lock −8 %, count +20 % per loop. */
  private startNextLoop(): void {
    this.audio.init();
    this.hud.hideResult();
    this.loop++;
    this.stats = createRunStats(this.loop + 1);
    this.flow.resetScore();
    // 12D-1a: rebuild behind the fader, start only once the programs are warm.
    void this.rebuildWarm(1).then(() => {
      this.showSectorBanner();
      this.pauseMini = true;
      this.setState('PAUSED');
      this.input.requestPointerLock();
    });
  }

  private returnToTitle(): void {
    this.camSnapped = true;
    // 12B-3: the indoor drying ramp never leaves the title screen without its rain-drop lens.
    this.renderer.postFx.rainDrops = 0.6;
    this.hud.hideResult();
    this.hud.closeSkillModal();
    this.hud.eliminated(null);
    this.input.exitPointerLock();
    this.loop = 0;
    this.skills = emptySkillLevels();
    this.flow.reset();
    this.effects.clearProjectiles();
    this.enemies.clear();
    this.buildSector(this.startSector);
    // 12D-1a: the attract tolerates one compile frame — warm in the background (not awaited).
    void this.warmUp();
    this.setGateOpen(this.debugGate);
    this.updateSectorLabel();
    this.clearTimer = -1;
    this.transitionT = -1;
    this.transitionWarming = false;
    document.getElementById('fader')?.classList.remove('on');
    this.renderTitlePanels();
    this.audio.setCalm(true);
    this.setState('TITLE');
  }

  start(): void {
    const frame = (now: number): void => {
      requestAnimationFrame(frame);
      const rawMs = now - this.lastFrame;
      const realDt = Math.min(rawMs / 1000, MAX_FRAME_DT);
      this.lastFrame = now;
      this.tick(realDt);
      // 12D-1a ?bench=1: raw rAF delta (unclamped) + this frame's draw calls.
      if (this.benchPhase !== 'DONE') this.benchFrame(rawMs);
      // 12E-1a ?bench=1&profile=1: the profiler's state machine (settle / record / toggle).
      if (this.profileRun !== null) this.profileRun.frame(rawMs);
    };
    requestAnimationFrame(frame);
  }

  // =============================================================================================
  // Combat events → FLOW, skills, audio
  // =============================================================================================
  private onHitMarker(kind: HitMarkerKind): void {
    this.hud.hitMarker(kind);
    if (kind === 'BODY' || kind === 'WING') this.audio.hitBody();
    else if (kind === 'SHIELD' || kind === 'ARMOR') this.audio.hitShield();
    else if (kind === 'HEAD' || kind === 'HEAD_KILL') this.audio.headshot(kind === 'HEAD_KILL', this.clock.realTime);
    // SK_04 wall overclock: head-shot while wall-running → BT gauge + instant reload.
    if ((kind === 'HEAD' || kind === 'HEAD_KILL') && this.player.isWallRunning && this.skills.SK_04 > 0) {
      this.player.addBulletTimeGauge(skillValue(this.skills, 'SK_04'));
      this.equipment.instantReload();
      this.hud.flowLog('WALL OVERCLOCK', 0, 'skill');
    }
  }

  private onKill(info: KillInfo): void {
    // Copy everything first: skill effects below can trigger nested kills that reuse the info record.
    const headshot = info.headshot;
    const weapon = info.weapon;
    const inAir = info.airborne || info.wallRun || info.swinging;
    const bt = info.bulletTime;
    _killPos.copy(info.position);

    this.flow.kill(info, _flowOut);
    this.hud.flowLog(_flowOut.label, _flowOut.points, 'kill');
    this.stats.kills++;
    if (headshot) {
      this.stats.headshotKills++;
      this.store.data.totalHeadshots++;
      if (checkHeadshotUnlock(this.store.data).length) {
        this.store.write();
        this.hud.flowLog('ENERGY COLOUR UNLOCKED — VIOLET', 0, 'skill');
      }
    } else this.audio.kill(_killPos);
    const r = this.flow.rankIndex;
    // FLOW S+: RGB split on kills; SSS: kill frame flash.
    if (r >= 4) this.renderer.triggerChromaSpike(0.006, 160);
    if (r >= 6) this.renderer.postFx.frameFlash = Math.max(this.renderer.postFx.frameFlash, 0.55);
    if (bt) this.btKills++;

    // SK_08 thermal headhunter: rail-pistol head-shot kill → EM shock (65 dmg, cancels telegraphs).
    if (headshot && weapon === 0 && this.skills.SK_08 > 0) {
      const radius = skillValue(this.skills, 'SK_08');
      this.effects.spawnRing(_killPos, UP, 0x38f8ff, 3.6, 0.3, radius, 0.32);
      this.effects.burst(_killPos, UP, BURST.DISCHARGE_CYAN);
      this.renderer.flashLight(_killPos, 0x38f8ff, 18, radius * 3, 0.2);
      this.audio.partBreak(_killPos);
      this.hud.flowLog('THERMAL SHOCK', 0, 'skill');
      this.enemies.applyAreaDamage(_killPos, radius, skillValue2(this.skills, 'SK_08'), 4, true);
    }
    // SK_15 head-shot ricochet: airborne head-shot kill → 1/2/3 rounds to the nearest other enemies (≤ 18 m).
    if (headshot && inAir && this.skills.SK_15 > 0) {
      const shots = skillValue(this.skills, 'SK_15');
      const n = this.enemies.nearestEnemies(_killPos, SKILL_CONSTANTS.RICOCHET_RANGE_M, _ricoTargets);
      if (n > 0) {
        for (let i = 0; i < shots; i++) {
          _ricoDir.subVectors(_ricoTargets[i % n], _killPos).normalize();
          this.effects.spawnProjectile(_killPos, _ricoDir, RICOCHET_SPEC);
        }
        this.hud.flowLog(`RICOCHET ×${shots}`, 0, 'skill');
      }
    }
  }

  private onGraze(): void {
    this.hud.evade(FLOW_POINTS.GRAZE);
    this.flow.add(FLOW_POINTS.GRAZE);
    this.hud.flowLog('EVADE', FLOW_POINTS.GRAZE, 'evade');
    this.stats.grazes++;
    this.audio.graze(this.clock.realTime);
    // SK_12 phantom graze: surrounding enemy rounds at half speed for 0.6 s (the BT bonus is a combat modifier).
    if (this.skills.SK_12 > 0) {
      this.player.eyePosition(_chest);
      this.effects.scaleEnemyRoundSpeed(_chest, PHANTOM_GRAZE_RADIUS_M, 0.5, skillValue2(this.skills, 'SK_12'));
    }
  }

  private onPartBreak(pos: THREE.Vector3, weapon: number, label: string): void {
    this.flow.add(FLOW_POINTS.SHIELD_BREAK);
    this.hud.flowLog(label, FLOW_POINTS.SHIELD_BREAK, 'kill');
    this.audio.partBreak(pos);
    // 8A-4 SK_09 Shield Piercer: a pistol / sniper break instantly refills the active gun (sniper 1/1, pistol 8/8),
    // skipping the breech reload so the staggered target can be punished at once.
    if ((weapon === 0 || weapon === 1) && this.skills.SK_09 > 0 && this.equipment.refillActive()) {
      this.hud.flowLog('CHAMBER REFILLED', 0, 'skill');
    }
  }

  private onBulletTime(active: boolean): void {
    this.audio.setBulletTime(active);
    if (active) {
      this.btKills = 0;
      return;
    }
    // SK_11 zero-time bonus: 2+ kills in one activation → speed boost when time resumes.
    if (this.btKills >= 2 && this.skills.SK_11 > 0) {
      this.player.speedBoost(skillValue(this.skills, 'SK_11'), skillValue2(this.skills, 'SK_11'));
      this.hud.flowLog(`ZERO-TIME +${skillValue(this.skills, 'SK_11')} m/s`, 0, 'skill');
    }
    this.btKills = 0;
  }

  /** Player rounds test enemy hitboxes (+ shields, wings, missiles); enemy rounds test the player. */
  private readonly targetsFor = (owner: ProjectileOwner): readonly HitboxTarget[] => (owner === 'PLAYER' ? this.enemies.targets : this.enemies.playerTargets);

  private readonly onImpact = (im: ProjectileImpact): void => {
    this.enemies.handleImpact(im);
  };

  /** Screen angle (deg, clockwise from up) of a world point relative to the view (HUD arcs). */
  private screenAngle(world: THREE.Vector3): number {
    const cam = this.renderer.camera;
    _camRight.setFromMatrixColumn(cam.matrixWorld, 0);
    _camUp.setFromMatrixColumn(cam.matrixWorld, 1);
    _camBack.setFromMatrixColumn(cam.matrixWorld, 2);
    _toSrc.subVectors(world, cam.position);
    const x = _toSrc.dot(_camRight);
    const y = _toSrc.dot(_camUp);
    const z = -_toSrc.dot(_camBack);
    if (Math.abs(x) < 1e-3 && Math.abs(y) < 1e-3) return z < 0 ? 180 : 0;
    // Straight behind: point the arc downward.
    if (z < 0 && Math.hypot(x, y) < Math.abs(z) * 0.15) return 180;
    return (Math.atan2(x, y) * 180) / Math.PI;
  }

  /** FLOW rank × skills × challenge modifiers → player / equipment / enemy modifiers (SK_14 tracks HP live). */
  private applyModifiers(): void {
    const d = deriveModifiers(this.skills, FLOW_RANKS[this.flow.rankIndex], this.player.isCritical, this.activeMods, this.derived);
    const pm = this.player.modifiers;
    pm.maxSpeedBonus = d.maxSpeedBonus;
    pm.wallKickHeightBonus = d.wallKickHeightBonus;
    pm.kickBoostBonus = d.kickBoostBonus;
    pm.wallRunTimeBonusS = d.wallRunTimeBonusS;
    pm.btDrainReduction = d.btDrainReduction;
    pm.regenDelayMs = d.regenDelayMs;
    pm.criticalMoveBonus = d.criticalMoveBonus;
    pm.bulletTimeDisabled = d.bulletTimeDisabled;
    pm.crouchSpeedBonus = d.crouchSpeedBonus;
    const em = this.equipment.modifiers;
    em.switchTimeMultiplier = d.switchTimeMultiplier;
    em.reloadTimeMultiplier = d.reloadTimeMultiplier;
    em.swingReloadFraction = d.swingReloadFraction;
    em.momentumShots = skillValue(this.skills, 'SK_02');
    em.enemyHookResetsCooldown = this.skills.SK_06 > 0;
    const cm = this.enemies.modifiers;
    cm.grappleStunS = d.grappleStunS;
    cm.btKillRecoveryBonus = d.btKillRecoveryBonus;
    cm.shieldPartBonus = d.shieldPartBonus;
    cm.alertFillMultiplier = d.alertFillMultiplier;
    cm.grazeBtBonus = d.grazeBtBonus;
    cm.lockTimeReduction = d.lockTimeReduction;
  }

  /** FLOW rank visuals & BGM layers (§2.4 table). Changes are applied only when the rank changes. */
  private applyFlowRank(realDt: number): void {
    const r = this.flow.rankIndex;
    const fx = this.renderer.postFx;
    if (r !== this.flowRankIndex) {
      this.flowRankIndex = r;
      const def = FLOW_RANKS[r];
      this.renderer.setBloomStrength(def.bloomStrength);
      this.city.setNeonBoost(r >= 3 ? 0.25 : 0);
      this.equipment.setStrandBoost(r >= 3 ? 1.6 : 1);
      this.effects.setRainNeonReflect(r >= 4 ? 1 : 0);
      this.equipment.setPlasmaMuzzle(r >= 5);
      this.viewModel.setPlasmaMuzzle(r >= 5);
      this.audio.setFlowRank(r, def.bgmLayers);
    }
    // SS+: searchlights pulse on the BGM beat; SSS: OVERDRIVE cyan electric border.
    const phase = this.audio.beatPhase(this.clock.realTime);
    this.city.setSearchlightPulse(r >= 5 ? Math.pow(1 - phase, 3) : 0);
    fx.overdrive += ((r >= 6 ? 1 : 0) - fx.overdrive) * lerpFactor(6, realDt);
  }

  private fixedUpdate(dt: number): void {
    if (this.state === 'TITLE') {
      this.attract.step(dt);
      return;
    }
    if (this.state !== 'PLAYING') return;
    // 12D-1a ?bench=1: the scripted camera rides the district's cinematic loop.
    if (this.benchMode) this.attract.step(dt);
    const cam = this.renderer.camera;
    this.equipment.fixedUpdate(dt, cam, this.clock.bulletTimeScale);
    this.player.fixedUpdate(dt, this.equipment.stepContext());
    // 11B-1: sliding (≥ 6.5 m/s) / hard sprint (≥ 10.5 m/s) shatters props in the way — zero player slowdown.
    if (this.deathTimer < 0) this.destructibles.checkPlayerSlideBreak(this.player.position, this.player.velocity, this.player.state === 'SLIDING');
    // 10D-1: expressway traffic never damages — a car brushing the player shoves them inward (0 HP, 0.6 s cooldown).
    const pp = this.player.position;
    if (this.deathTimer < 0 && Math.abs(pp.y - LEVEL.HIGHWAY_DECK_Y) < 2.2 && this.city.traffic.checkPlayerBump(pp, _bumpImpulse)) {
      this.player.addImpulse(_bumpImpulse);
      this.player.addTrauma(SHAKE.GRAZE);
      this.audio.trafficWhoosh(pp);
    }
    this.enemies.fixedUpdate(dt);
    this.effects.updateProjectiles(dt, this.physics, this.targetsFor, this.onImpact, this.enemies.graze);
    this.flow.update(dt);
    this.input.markStep();
  }

  private tick(realDt: number): void {
    const playing = this.state === 'PLAYING';
    const cam = this.renderer.camera;
    this.wallTime += realDt;

    // --- Real-time input: look, discrete actions, bullet time ---
    _lookDelta.yaw = 0;
    _lookDelta.pitch = 0;
    if (playing) {
      this.applyModifiers();
      this.input.consumeLook(_lookDelta);
      this.player.applyLook(_lookDelta.yaw, _lookDelta.pitch);
      for (const a of this.equipment.handleActions()) {
        if (a === 'PAUSE') this.input.exitPointerLock();
        else if (a === 'FULLSCREEN') this.input.toggleFullscreen();
        else if (a === 'INTERACT') this.interact();
        else if (a === 'RELOAD' && this.deathTimer >= 0 && this.deathTimer < this.deathDuration - PLAYER.MANUAL_RETRY_MS / 1000) {
          // Manual instant retry from the death screen (150 ms).
          this.deathTimer = this.deathDuration - PLAYER.MANUAL_RETRY_MS / 1000;
        }
      }
      this.player.updateBulletTime(realDt);
      this.clock.bulletTimeScale = this.player.timeScaleRequest;
    } else {
      this.clock.bulletTimeScale = 1;
    }

    // --- Death → retry sequence (real time): glitch 250 ms, then respawn ---
    if (playing && this.deathTimer >= 0) {
      this.deathTimer += realDt;
      const glitchEnd = PLAYER.DEATH_GLITCH_MS / 1000;
      const fx = this.renderer.postFx;
      fx.glitch = clamp(this.deathTimer / glitchEnd, 0, 1);
      fx.fade = clamp((this.deathTimer - glitchEnd * 0.5) / glitchEnd, 0, 1);
      // A sector already cleared stays cleared (stray rounds after the last kill only respawn the player).
      if (this.deathTimer >= this.deathDuration) this.spawnPlayer(!this.enemies.isCleared);
    }
    // 12D-1a debugFireAllEffects: the emulated death-glitch / fade post switches off after its window.
    if (this.debugFxT >= 0) {
      this.debugFxT -= realDt;
      const cat = this.fxCatalogue;
      const done = this.fxDelayedDone;
      if (cat && done) {
        const elapsed = DEBUG_FX_WINDOW_S - this.debugFxT;
        for (let i = 0; i < cat.length; i++) {
          const d = cat[i].delayS;
          if (!d || done[i] || elapsed < d) continue;
          done[i] = 1;
          this.fxPointAhead(i, _dbgP);
          cat[i].fire(_dbgP, _dbgF);
        }
      }
      if (this.debugFxT < 0 && this.deathTimer < 0) {
        this.renderer.postFx.glitch = 0;
        this.renderer.postFx.fade = 0;
      }
    }

    // --- Run clock, clear → modal / result, gate crossing, district transition ---
    if (playing) {
      this.stats.timeS += realDt;
      this.stats.rankTime[this.flow.rankIndex] += realDt;
      if (this.clearTimer >= 0) {
        this.clearTimer -= realDt;
        if (this.clearTimer < 0) {
          const action = this.clearAction;
          this.clearAction = null;
          if (action === 'SKILL') this.openSkillModal();
          else if (action === 'RESULT') this.showResult();
        }
      }
      this.checkGateCrossing();
    }
    if (this.state === 'SKILL' && this.hud.updateSkillModal()) this.audio.modalUnlocked();
    if (this.state === 'TRANSITION') this.updateTransition(realDt);

    // --- Simulation clock (frozen outside PLAYING) ---
    const simDt = this.state === 'PLAYING' || this.state === 'TITLE' ? this.clock.advance(realDt) : 0;
    this.accumulator += simDt;
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < 12) {
      this.fixedUpdate(FIXED_DT);
      this.accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === 12) this.accumulator = 0;
    const alpha = this.accumulator / FIXED_DT;

    // --- Camera ---
    const fx = this.renderer.postFx;
    if (this.state === 'TITLE') {
      if (this.fixedView) {
        cam.position.copy(this.fixedView.pos);
        cam.rotation.set(this.fixedView.pitch, this.fixedView.yaw, 0, 'YXZ');
      } else {
        this.attract.apply(cam, alpha, realDt);
      }
      this.renderer.setFov(this.player.settings.baseFov);
      // 10D-5: a teleport (or > 5 m jump in one frame) never becomes a one-frame horizontal rain smear.
      if (this.camSnapped || cam.position.distanceToSquared(this.prevCamPos) > 25) {
        this.prevCamPos.copy(cam.position);
        this.camVel.set(0, 0, 0);
        this.camSnapped = false;
      }
      if (simDt > 0) this.camVel.subVectors(cam.position, this.prevCamPos).divideScalar(simDt);
      fx.speed = this.camVel.length();
      fx.bulletTime = 0;
      fx.speedLines = 0;
      fx.overdrive = 0;
      fx.zoom = 0;
      this.enemies.zoomScan.value = 0;
    } else if (this.state === 'PHOTO') {
      // 12B-4 Photo Mode: free camera only — simTime frozen (simDt = 0), no player camera, no HUD update.
      this.updatePhotoCamera(realDt, cam);
      fx.speedLines = 0;
    } else {
      const frozen = this.state !== 'PLAYING';
      // 10A-1.4: late-frame pre-render mouse sync so pointer deltas arriving during fixed physics/AI
      // steps are reflected on the current frame with zero extra frame delay.
      if (!frozen) {
        this.input.consumeLook(_lateLookDelta);
        if (_lateLookDelta.yaw !== 0 || _lateLookDelta.pitch !== 0) {
          this.player.applyLook(_lateLookDelta.yaw, _lateLookDelta.pitch);
          _lookDelta.yaw += _lateLookDelta.yaw;
          _lookDelta.pitch += _lateLookDelta.pitch;
        }
      }
      this.player.updateCamera(frozen ? 0 : realDt, alpha, cam);
      // 11A-2 boot-kick camera punch (after the late look sync; never delays the look path).
      const kp = this.viewModel.kickPunch;
      if (kp.pitch !== 0 || kp.z !== 0) {
        cam.rotateX(kp.pitch);
        cam.translateZ(kp.z);
      }
      // 12D-1a ?bench=1: override the player camera with the attract camera on layout.cinematicPath.
      if (this.benchMode) this.attract.apply(cam, alpha, realDt);
      if (this.profileRun !== null) this.profileApplyPose(cam);
      cam.updateMatrixWorld();
      this.viewModel.syncEnvironment(this.player.cameraEuler);
      // 12B-3 / 12B-4 indoor query (interior AABBs, zero allocations): weapon drying, room acoustics, lens drops.
      if (!frozen) {
        this.updateIndoor(cam.position);
        this.audio.setIndoorAcoustics(this.indoor ? 1 : 0, this.indoorOpenness);
      }
      this.equipment.vmFrame.indoor = this.indoor;
      this.equipment.frameUpdate(frozen ? 0 : realDt, cam, _lookDelta.yaw, _lookDelta.pitch);
      fx.rainDrops = 0.6 * this.viewModel.wetAmount;
      if (this.profileRun !== null) this.profileFrameHook(cam, realDt);
      this.updateInteract(frozen);
      this.enemies.frameUpdate(realDt, simDt, alpha);
      this.camVel.copy(this.player.velocity);
      if (this.camSnapped || cam.position.distanceToSquared(this.prevCamPos) > 25) {
        this.prevCamPos.copy(cam.position);
        this.camVel.set(0, 0, 0);
        this.camSnapped = false;
      }
      fx.speed = this.player.speed;
      fx.bulletTime += ((this.player.btActive ? 1 : 0) - fx.bulletTime) * lerpFactor(14, realDt);
      fx.critical += ((this.player.isCritical && this.player.isAlive ? 1 : 0) - fx.critical) * lerpFactor(6, realDt);
      fx.zoom = this.equipment.zoomBlend;
      // 7A-4: the optical scan rim follows the zoom blend smoothly (0 → 1).
      const zs = this.enemies.zoomScan;
      zs.value += ((this.player.isAlive ? this.equipment.zoomBlend : 0) - zs.value) * lerpFactor(12, realDt);
      if (zs.value < 1e-3) zs.value = 0;
      this.applyFlowRank(realDt);
      // Speed lines (5B-5): from 18 m/s at every rank — faint 0.22 at D / C, stronger and denser B → SSS
      // (always on at SSS); +0.2 while sliding down an on-ramp.
      const sp = this.player.speed;
      const rk = this.flowRankIndex;
      const fast = clamp((sp - RENDER.SPEEDLINE_MIN_SPEED) / 14, 0, 1);
      let sl = rk >= 6 ? 1 : rk >= 2 ? fast * (0.35 + 0.13 * (rk - 2)) : fast * SPEEDLINE_LOW_RANK;
      if (this.player.isRampSliding && sp >= RENDER.SPEEDLINE_MIN_SPEED) sl = Math.min(1, sl + SPEEDLINE_RAMP_BOOST);
      fx.speedLines += (sl - fx.speedLines) * lerpFactor(8, realDt);
      fx.speedLineDensity = rk >= 6 ? 1 : rk >= 2 ? 0.3 + 0.1 * (rk - 2) : 0.22;
      // 5A-6: magnetic boot taps every 0.22 s (simulation time) while wall-running.
      if (this.player.isWallRunning && this.player.isAlive) {
        this.wallStepTimer -= simDt;
        if (this.wallStepTimer <= 0) {
          this.audio.wallRunStep();
          this.wallStepTimer += AUDIO.WALLRUN_STEP.intervalS;
          if (this.wallStepTimer < 0) this.wallStepTimer = AUDIO.WALLRUN_STEP.intervalS;
        }
      } else this.wallStepTimer = 0;
      // Shallow canal: wake splashes while wading.
      this.splashTimer -= simDt;
      if (this.player.isInWater && this.player.speed > 2 && this.splashTimer <= 0) {
        this.splashTimer = 0.12;
        this.effects.burst(this.player.position, UP, BURST.WATER);
      }
      this.updateHud(realDt);
    }
    this.prevCamPos.copy(cam.position);

    // --- Audio: listener, swing wind, heartbeat / repair, calm mix ---
    _camBack.setFromMatrixColumn(cam.matrixWorld, 2);
    _camFwd.copy(_camBack).negate();
    _camUp.setFromMatrixColumn(cam.matrixWorld, 1);
    const live = playing && this.player.isAlive;
    this.audio.update(cam.position, _camFwd, _camUp, live && this.player.ropeAttached, this.player.speed, live && this.player.state === 'GRAPPLE_PULL');
    this.audio.setPlayerState(live && this.player.isCritical, live && this.player.isRegenerating);
    if (this.state === 'PLAYING') {
      this.audio.setCalm(this.enemies.isCleared || this.player.isRegenerating);
      // 8A-5 adaptive BGM: ducked tension pulse while the district is UNAWARE / ALERT.
      const hi = this.enemies.highestAlert;
      this.audio.setStealth(!this.enemies.isCleared && (hi === 'UNAWARE' || hi === 'ALERT'));
      // 12B-4 distant PA broadcasts only during calm / stealth exploration outside the boss district.
      const calm = this.enemies.isCleared || hi === 'UNAWARE' || hi === 'ALERT';
      this.audio.updatePA(realDt, calm && !this.layout.sector.bossSummons);
    } else this.audio.updatePA(realDt, false);

    // --- World & effects ---
    // 12B-2: real seconds drive the triggered sky lightning (fires in Photo Mode while simTime is frozen).
    this.city.setRealTime(this.wallTime);
    this.city.update(this.clock.simTime, cam.position);
    this.updateAmbientFx(playing, simDt, cam.position);
    this.effects.update(simDt, realDt, cam.position, this.camVel, this.clock.realTime, this.renderer.viewportHeight);
    this.destructibles.update(simDt, cam.position);
    this.renderer.update(realDt);
    this.renderer.updateShadowFocus(cam.position);
    this.renderer.render();

    if (this.store.data.settings.showPerf) this.updatePerfOverlay();
    if (this.debugEl) this.updateDebug();
  }

  /**
   * 10D-4 ambient world FX (allocation-free): faulty breaker sparks (4–9 s cadence within 52 m, flash < 18 m,
   * crackle ≤ 14 m), canopy rain drips (≤ 2 lips within 16 m, ~4.5 drips/s each) and speed-of-sound thunder.
   */
  private updateAmbientFx(playing: boolean, simDt: number, camPos: THREE.Vector3): void {
    const L = this.layout;
    const t = this.clock.simTime;
    if (playing && simDt > 0) {
      const nodes = L.sparkNodes;
      for (let i = 0; i < nodes.length && i < this.sparkNext.length; i++) {
        if (t < this.sparkNext[i]) continue;
        const h = Math.sin((i + 1) * 91.7 + Math.floor(t) * 12.9898) * 43758.5453;
        this.sparkNext[i] = t + 4 + (h - Math.floor(h)) * 5;
        const n = nodes[i];
        const d2 = n.pos.distanceToSquared(camPos);
        if (d2 > 52 * 52) continue;
        _sparkDir.set(n.nx, 0.25, n.nz).normalize();
        this.effects.burst(n.pos, _sparkDir, BURST.BREAKER_SPARK);
        if (d2 < 18 * 18) this.renderer.flashLight(n.pos, 0x70d8ff, 3.0, 10, 0.09);
        if (d2 <= 14 * 14) this.audio.breakerCrackle(n.pos);
      }
      const edges = L.canopyDripEdges;
      let sampled = 0;
      for (let k = 0; k < edges.length && sampled < 2; k++) {
        const e = edges[(this.dripCursor + k) % edges.length];
        const mx = (e.x0 + e.x1) / 2;
        const mz = (e.z0 + e.z1) / 2;
        const half = Math.hypot(e.x1 - e.x0, e.z1 - e.z0) / 2;
        if (Math.hypot(mx - camPos.x, mz - camPos.z) > 16 + half) continue;
        sampled++;
        if (Math.random() > 4.5 * simDt) continue;
        const u = Math.random();
        _dripPos.set(e.x0 + (e.x1 - e.x0) * u, e.y - 0.02, e.z0 + (e.z1 - e.z0) * u);
        this.effects.burst(_dripPos, DOWN, BURST.CANOPY_DRIP);
      }
      if (edges.length) this.dripCursor = (this.dripCursor + 1) % edges.length;
    }
    lightningAt(t, _lightning);
    if (this.thunder.step(t, _lightning, playing, this.player.yaw)) this.audio.thunderRumble(this.thunder.pan, this.thunder.intensity);
  }

  /** Opened gate (after the skill pick) crossed toward the next district. */
  private checkGateCrossing(): void {
    if (!this.gateReady || this.layout.sector.reward !== 'SKILL' || !this.player.isAlive) return;
    if (!this.enemies.isCleared && !this.debugGate) return;
    const g = this.layout.gate;
    _toSrc.subVectors(this.player.position, g.position);
    if (_toSrc.dot(g.normal) > GATE_CROSS_M) this.beginTransition();
  }

  private updateHud(realDt: number): void {
    const f = this.hudFrame;
    f.realDt = realDt;
    // Off-screen enemies in LOCK_TELEGRAPH → blinking red arcs toward them (§6.3).
    f.warnCount = 0;
    const cam = this.renderer.camera;
    for (const w of this.enemies.warnings) {
      if (!w.active || f.warnCount >= HUD_MAX_WARNINGS) continue;
      _proj.copy(w.position).project(cam);
      const onScreen = _proj.z < 1 && Math.abs(_proj.x) <= 1 && Math.abs(_proj.y) <= 1;
      if (onScreen) continue;
      f.warnAngles[f.warnCount++] = this.screenAngle(w.position);
    }
    this.updateTracking(f);
    // 8A-5 awareness arcs (≤ 4) toward enemies filling their gauge or engaging with LOS, and the district badge.
    f.awareCount = this.enemies.awareness(_awarePos, f.awareGauge, f.awareRank);
    for (let i = 0; i < f.awareCount; i++) f.awareAngles[i] = this.screenAngle(_awarePos[i]);
    f.alertTag = this.enemies.isCleared ? '' : this.enemies.highestAlert;
    f.sectorName = this.sectorLabel;
    f.remaining = this.enemies.remaining;
    f.gateOpen = (this.enemies.isCleared && this.layout.sector.reward === 'SKILL') || this.debugGate;
    f.bossVisible = this.enemies.bossStatus(_bossStatus);
    if (f.bossVisible) {
      f.bossHp = _bossStatus.hp;
      f.bossMaxHp = _bossStatus.maxHp;
      f.bossWingL = _bossStatus.wingL;
      f.bossWingR = _bossStatus.wingR;
      f.bossPhase = _bossStatus.phase;
      f.bossDowned = _bossStatus.downed;
    }
    const e = this.equipment;
    const p = this.player;
    f.slot = e.activeSlot;
    f.pendingSlot = e.pendingSlot;
    f.gear = e.state;
    f.switchProgress = e.switchProgress;
    f.reloadProgress = e.reloadProgress;
    f.ammo = e.vmFrame.ammo;
    f.magazine = e.vmFrame.magazine;
    f.ropeAttached = p.ropeAttached;
    f.grappleCooldown = e.grappleCooldown;
    f.btGauge = p.btGauge;
    f.btActive = p.btActive;
    f.hp = p.hp;
    f.maxHp = p.maxHp;
    f.regenCountdown = p.regenCountdown;
    f.regenerating = p.isRegenerating;
    f.sinceShot = e.sinceShot;
    f.zoom = e.zoomBlend;
    // 7B-8 adaptive HUD: calm 4 s after the last shot / hit / telegraph lock — with full HP, or with the sector
    // cleared — while slower than 18 m/s and not aiming down sights; any of those wakes it at once.
    {
      const since = p.clockS - Math.max(p.lastAttackTime, p.lastDamageTime, this.lastLockAt);
      const quiet = since >= ADAPTIVE_HUD_QUIET_S && (this.enemies.isCleared || p.hp >= p.maxHp);
      f.calm = p.isAlive && quiet && p.speed < RENDER.SPEEDLINE_MIN_SPEED && e.zoomBlend < 0.05;
    }
    f.aimVisible = false;
    f.rangefinderM = -1;
    if (e.zoomBlend > 0.3 && p.isAlive) {
      const cam = this.renderer.camera;
      cam.getWorldDirection(_aimFwd);
      if (this.enemies.aimTarget(cam.position, _aimFwd, AIM_HP_MAX_DEG, _aimInfo)) {
        f.aimVisible = true;
        f.aimFrac = _aimInfo.hp / Math.max(_aimInfo.maxHp, 1e-3);
        f.aimName = _aimInfo.name;
      }
      // 10A-3.4: Sniper 4x ADS digital rangefinder (lightweight center-ray distance check).
      if (e.activeSlot === 'SNIPER' && e.zoomBlend > 0.35) {
        const maxR = GUNS.SNIPER.range;
        this.physics.raycast(cam.position, _aimFwd, maxR, _rangeHit);
        let dist = _rangeHit.hit ? _rangeHit.distance : maxR;
        this.physics.raycastTargets(cam.position, _aimFwd, dist, this.enemies.targets, _rangeTargetHit);
        if (_rangeTargetHit.hit && _rangeTargetHit.distance < dist) dist = _rangeTargetHit.distance;
        f.rangefinderM = dist;
      }
    }
    // 10A-6: Top-left pulse-scan mini-radar (75 m range, 3.5 s sweep + faint sonar ping SE while enemies remain alive).
    f.playerX = p.position.x;
    f.playerY = p.position.y;
    f.playerZ = p.position.z;
    f.playerYaw = p.yaw;
    // 12C-3 visor presence: timers advance only in PLAYING; dead → contextual pods out; OFF → legacy always-on.
    f.playing = this.state === 'PLAYING';
    f.alive = p.isAlive;
    f.autoHide = this.store.data.settings.hudAutoHide;
    // 10B-2: updateHud() also runs while PAUSED / SKILL / RESULT / TRANSITION; the radar only steps (and pings) in PLAYING.
    if (this.state === 'PLAYING') {
      const radarCount = this.enemies.radarTargets(_radarTargets);
      const radarPing = this.hud.radar.step(realDt, f.playerX, f.playerY, f.playerZ, _radarTargets, radarCount);
      if (radarPing && !this.enemies.isCleared && this.enemies.remaining > 0) this.audio.radarPing();
    }
    f.reticleKick = e.reticleKick;
    f.buffPierce = e.momentumShotsLeft;
    f.buffZero = this.skills.SK_11 > 0 && p.speedBoostActive;
    f.buffAdren = this.skills.SK_14 > 0 && p.isCritical && p.isAlive;
    f.speed = p.speed;
    f.altitude = p.position.y;
    const an = e.snap.anchor;
    f.anchorVisible = false;
    if (an && p.isAlive) {
      _proj.copy(an.position).project(this.renderer.camera);
      if (_proj.z < 1) {
        f.anchorVisible = true;
        f.anchorX = (_proj.x * 0.5 + 0.5) * this.renderer.viewportWidth;
        f.anchorY = (-_proj.y * 0.5 + 0.5) * this.renderer.viewportHeight;
        f.anchorStrong = e.activeSlot === 'GRAPPLE';
      }
    }
    this.hud.update(f);
    const fl = this.flow;
    this.stats.flowScore = fl.earned * modifierScoreMultiplier(this.activeMods);
    this.stats.peakFlowPoints = fl.peak;
    this.hud.updateFlow(fl.rankIndex, fl.progress, fl.decayGrace, fl.points, this.stats.flowScore);
  }

  /**
   * 5A-5 tactical tracking: the last ≤ 3 enemies and VALKYRIE get a diamond at their screen position; off-screen
   * targets are clamped to the screen edge (44 px inset) along their view-space direction, with the distance.
   */
  private updateTracking(f: HudFrame): void {
    const n = this.enemies.trackedTargets(_trkPos, _trkBoss);
    const cam = this.renderer.camera;
    const w = this.renderer.viewportWidth;
    const h = this.renderer.viewportHeight;
    _camRight.setFromMatrixColumn(cam.matrixWorld, 0);
    _camUp.setFromMatrixColumn(cam.matrixWorld, 1);
    _camBack.setFromMatrixColumn(cam.matrixWorld, 2);
    const hx = w / 2 - TRACK_EDGE_MARGIN_PX;
    const hy = h / 2 - TRACK_EDGE_MARGIN_PX;
    for (let i = 0; i < n; i++) {
      const pos = _trkPos[i];
      _toSrc.subVectors(pos, cam.position);
      f.trackDist[i] = _toSrc.length();
      f.trackBoss[i] = _trkBoss[i];
      const forward = -_toSrc.dot(_camBack);
      let sx = 0;
      let sy = 0;
      let off = true;
      if (forward > 0.1) {
        _proj.copy(pos).project(cam);
        sx = _proj.x * (w / 2);
        sy = -_proj.y * (h / 2);
        off = Math.abs(sx) > hx || Math.abs(sy) > hy;
      }
      if (off) {
        // Direction on screen from the view-space offset (works behind the camera too).
        let dx = _toSrc.dot(_camRight);
        let dy = -_toSrc.dot(_camUp);
        if (forward <= 0.1 && Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) dy = 1;
        const k = Math.min(hx / Math.max(Math.abs(dx), 1e-6), hy / Math.max(Math.abs(dy), 1e-6));
        dx *= k;
        dy *= k;
        sx = dx;
        sy = dy;
      }
      f.trackX[i] = w / 2 + sx;
      f.trackY[i] = h / 2 + sy;
      f.trackOff[i] = off ? 1 : 0;
    }
    f.trackCount = n;
  }

  private fpsLast = performance.now();

  private updateDebug(): void {
    this.fpsFrames++;
    const now = performance.now();
    this.fpsTime += (now - this.fpsLast) / 1000; // unclamped wall time
    this.fpsLast = now;
    if (this.fpsTime < 0.5) return;
    this.fps = this.fpsFrames / this.fpsTime;
    this.fpsFrames = 0;
    this.fpsTime = 0;
    const info = this.renderer.renderer.info;
    const st = this.layout.stats;
    const p = this.player;
    if (!this.debugEl) return;
    this.debugEl.textContent =
      `FPS ${this.fps.toFixed(0)}  |  CALLS ${this.renderer.drawCalls}  |  TRIS ${(this.renderer.triangles / 1000).toFixed(1)}k  |  ` +
      `GEO ${info.memory.geometries}  TEX ${info.memory.textures}  |  ${this.renderer.getQuality()}  |  ${this.layout.sector.name}  |  ${this.state}\n` +
      `TOWERS ${st.towers}  CARS ${st.cars}  HIGHWAYS ${st.highways}  RAMPS ${st.ramps}  BRIDGES ${st.bridges}  SKYBRIDGES ${st.skybridges}  ` +
      `LAMPS ${st.lamps}  CITY-LIGHTS ${st.cityLights}\n` +
      `COLLIDERS ${this.layout.colliders.length}  ANCHORS ${this.layout.anchors.length}  RAMPS ${this.layout.ramps.length}\n` +
      `ARCH A/B/C/D ${this.layout.stats.archetypes.join('/')}  BALCONIES ${this.layout.stats.balconies}  ESCAPES ${this.layout.stats.fireEscapes}  SHUTTERS ${this.layout.stats.shutterFronts}\n` +
      `PLAYER ${p.state}  POS ${p.position.x.toFixed(1)},${p.position.y.toFixed(2)},${p.position.z.toFixed(1)}  SPD ${p.speed.toFixed(1)}  ` +
      `GEAR ${this.equipment.activeSlot}/${this.equipment.state}  ROPE ${p.ropeAttached ? p.ropeLength.toFixed(1) : '-'}  BT ${p.btGauge.toFixed(0)}  HP ${p.hp.toFixed(0)}\n` +
      `ENEMIES  WAVE ${this.enemies.waveNumber}/${this.enemies.waveTotal}  REMAINING ${this.enemies.remaining}  ${this.enemies.isCleared ? 'CLEARED' : ''}  |  ` +
      `FLOW ${FLOW_RANKS[this.flow.rankIndex].id} ${this.flow.points.toFixed(0)}  LOOP ${this.loop + 1}`;
  }

  private updatePerfOverlay(): void {
    this.perfFrames++;
    const now = performance.now();
    const dt = (now - this.perfLast) / 1000;
    this.perfLast = now;
    // Clamp jumps after paused/hidden tabs so the first sample after resuming is clean.
    this.perfTime += Math.min(dt, 0.25);
    if (this.perfTime < 0.25) return;
    const fps = this.perfFrames / this.perfTime;
    const frameMs = (this.perfTime / this.perfFrames) * 1000;
    this.perfFrames = 0;
    this.perfTime = 0;
    this.hud.updatePerf(fps, frameMs, this.renderer.drawCalls);
  }

  // =============================================================================================
  // Debug / test hooks (only reachable through ?debug=1)
  // =============================================================================================
  debugInfo(): Record<string, unknown> {
    return {
      state: this.state,
      sector: this.sectorIndex,
      loop: this.loop,
      skills: { ...this.skills },
      flow: { points: this.flow.points, rank: FLOW_RANKS[this.flow.rankIndex].id, earned: this.flow.earned },
      stats: { ...this.stats, rankTime: Array.from(this.stats.rankTime) },
      gateReady: this.gateReady,
      clearAction: this.clearAction,
      derived: { ...this.derived },
      mods: [...this.activeMods],
    };
  }

  /** Grants a skill level directly (tests). */
  debugGrantSkill(id: SkillId, level = 1): void {
    this.skills[id] = clamp(level, 0, 3);
  }

  /** Kills every enemy of the current sector (tests). */
  debugClearSector(): void {
    this.enemies.debugKillAll();
  }

  /** Sets challenge modifiers for the next deploy (tests). */
  debugSetModifiers(ids: ModifierId[]): void {
    this.store.data.cleared = true;
    this.store.data.activeModifiers = ids;
  }

  /** Starts the run without the pointer-lock gesture (tests). */
  debugDeploy(): void {
    this.deploy();
    this.setState('PLAYING');
  }

  /** Forces a screen state (tests). */
  debugForceState(s: AppState): void {
    this.setState(s);
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
declare global {
  interface Window {
    /** Set once the module has started booting (read by the loading watchdog in index.html). */
    __STRAND_BOOTED__?: boolean;
    /** Shows a fatal error on the loading overlay (defined inline in index.html). */
    strandShowError?: (message: string) => void;
    /** Debug handle (only with ?debug=1). */
    __STRAND_DEBUG__?: Record<string, unknown>;
    /** 12D-1a `?bench=1` result (also logged as `[STRAND-BENCH] <json>`). */
    __STRAND_BENCH__?: BenchResult;
    /** 12E-1a `?bench=1&profile=1` result (also logged as `[STRAND-PROFILE] <json>`). */
    __STRAND_PROFILE__?: ProfileResult;
  }
}

function boot(): void {
  window.__STRAND_BOOTED__ = true;
  const container = document.getElementById('app');
  const loading = document.getElementById('loading');
  if (!container) throw new Error('#app container missing');
  // Yield once so the loading overlay paints before the synchronous texture generation.
  // setTimeout (not requestAnimationFrame): rAF never fires in hidden tabs / some embedded previews.
  window.setTimeout(async () => {
    try {
      const app = new App(container);
      // 12D-1a: compile every program of the first district before the loading overlay lifts.
      await app.warmUp();
      // 12E-1a ?bench=1: idle rAF median before the loop renders anything (uncapped detection).
      await app.measureIdleRaf();
      app.start();
      loading?.classList.add('hidden');
      document.getElementById('title')?.classList.add('visible');
      if (app.isBench) void app.runBench();
    } catch (err) {
      console.error(err);
      const message = `INITIALISATION FAILED — ${(err as Error).message}`;
      if (window.strandShowError) window.strandShowError(message);
      else if (loading) {
        loading.textContent = message;
        loading.classList.add('error');
      }
    }
  }, 30);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
else boot();
