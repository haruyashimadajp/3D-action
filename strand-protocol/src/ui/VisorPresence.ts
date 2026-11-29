/**
 * Phase 12C: helmet-visor HUD presence logic (pure — no DOM, no three.js, runs in Node tests).
 *
 * - `VisorPresence` decides which contextual visor pods (VITALS / MOTION / ARMS / FLOW) are shown. A pod slides in
 *   when its value changes (`wake`) or while it is pinned, and slides out after its quiet hold (`VISOR_HOLD_S`).
 * - Heading-tape helpers map `PlayerController.yaw` to a compass heading and a prebuilt `translate3d` string, so the
 *   per-frame HUD path writes a cached string (zero allocations, no template strings).
 */

export const VISOR_POD_VITALS = 0; // #vz-vitals — HP / regen
export const VISOR_POD_MOTION = 1; // #vz-motion — speed / altitude
export const VISOR_POD_ARMS = 2; // #vz-arms   — weapon dock / ammo
export const VISOR_POD_FLOW = 3; // #vz-flow   — flow rank / log
export const VISOR_POD_COUNT = 4;
/** Quiet hold before a pod slides out (s), indexed by pod id. */
export const VISOR_HOLD_S: readonly number[] = [2.5, 1.6, 3.0, 4.0];
/** Hold applied to every pod by wakeAll() (spawn / respawn / sector start). */
export const VISOR_BOOT_S = 3.0;
/** Boot flicker duration incl. the largest stagger (0.36 s + 0.18 s); the lead removes boot-a/b after it. */
export const VISOR_BOOT_ANIM_S = 0.56;

/** Bit mask with every pod set (0b1111). */
const ALL_PODS_MASK = (1 << VISOR_POD_COUNT) - 1;

/**
 * Contextual slide-in / slide-out state for the four visor pods. All methods are O(4) and allocation-free.
 * NaN / negative inputs never poison the timers (comparisons are written so NaN falls through to a no-op / 0).
 */
export class VisorPresence {
  /** Remaining quiet hold per pod (s), length VISOR_POD_COUNT, starts at 0. */
  readonly holdT: Float32Array = new Float32Array(VISOR_POD_COUNT);
  /** Bit i ⇔ pod i shown (as of the last step()); starts at 0. */
  shownMask = 0;

  /** Value-change trigger: holdT[pod] = max(holdT[pod], VISOR_HOLD_S[pod]). Out-of-range pods are ignored. */
  wake(pod: number): void {
    const h = VISOR_HOLD_S[pod];
    if (h > this.holdT[pod]) this.holdT[pod] = h;
  }

  /** Boot / respawn: every holdT = max(holdT, holdS ?? VISOR_BOOT_S). */
  wakeAll(holdS: number = VISOR_BOOT_S): void {
    const t = this.holdT;
    for (let i = 0; i < VISOR_POD_COUNT; i++) if (holdS > t[i]) t[i] = holdS;
  }

  /**
   * Advances the timers and recomputes `shownMask`. Per pod i, in this order:
   * 1. pinned (pinMask bit i) → holdT = VISOR_HOLD_S[i] (refills even when !playing);
   * 2. else if playing → holdT = max(0, holdT − dt) (frozen outside PLAYING);
   * 3. autoHide → shown = alive && (pinned || holdT > 0); !autoHide → shown = true (legacy always-on, alive or dead).
   */
  step(dt: number, pinMask: number, playing: boolean, alive: boolean, autoHide: boolean): void {
    const t = this.holdT;
    let mask = 0;
    for (let i = 0; i < VISOR_POD_COUNT; i++) {
      const pinned = ((pinMask >> i) & 1) !== 0;
      if (pinned) t[i] = VISOR_HOLD_S[i];
      else if (playing) {
        const next = t[i] - dt;
        t[i] = next > 0 ? next : 0;
      }
      if (alive && (pinned || t[i] > 0)) mask |= 1 << i;
    }
    this.shownMask = autoHide ? mask : ALL_PODS_MASK;
  }

  /** True when pod `pod` was shown by the last step(). */
  isShown(pod: number): boolean {
    return ((this.shownMask >> pod) & 1) !== 0;
  }

  /** holdT = 0, shownMask = 0. */
  reset(): void {
    this.holdT.fill(0);
    this.shownMask = 0;
  }
}

// =============================================================================================
// 12C-5 heading tape
// =============================================================================================

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Compass heading (deg, clockwise, 0 = world −Z = N) from PlayerController.yaw (rad; 0 looks −Z;
 * fwd = (−sin yaw, 0, −cos yaw)). ((−yaw·180/π) % 360 + 360) % 360, result always in [0, 360); non-finite → 0.
 */
export function headingFromYaw(yaw: number): number {
  const h = (((-yaw * RAD_TO_DEG) % 360) + 360) % 360;
  // `h > 0` also folds NaN and -0 to 0; `h < 360` guards float rounding at the wrap.
  return h > 0 && h < 360 ? h : 0;
}

/** 0.5° quantisation of the heading tape. */
export const HEADING_STEPS = 720;

/** translate3d strings for heading index k (h = k·0.5°): x = 220 − (h + 90)·4 = −140 − 2k. Built once at load. */
export const HEADING_TX: readonly string[] = Array.from({ length: HEADING_STEPS }, (_, k) => `translate3d(${-140 - 2 * k}px, 0, 0)`);

/** Heading (deg, [0, 360)) → HEADING_TX index: Math.round(h·2) % 720 (359.9 → 0). Always in [0, 720). */
export function headingIndex(headingDeg: number): number {
  let k = Math.round(headingDeg * 2) % HEADING_STEPS;
  if (k < 0) k += HEADING_STEPS;
  // `k > 0` folds NaN and -0 to 0, so HEADING_TX[k] is never undefined.
  return k > 0 ? k : 0;
}
