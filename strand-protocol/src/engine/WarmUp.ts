/**
 * PHASE 12D-1a — render-target-correct program warm-up (no first-use shader compiles mid-play).
 *
 * three r187 facts this relies on:
 *  - `WebGLRenderer.compile()` gathers materials with `scene.traverse` (not `traverseVisible`), so hidden objects
 *    and count-0 instanced / batched meshes are compiled too, with their real per-object defines. Lights are
 *    gathered with `traverseVisible`, so we never touch them (the pooled point lights already sit at intensity 0).
 *  - `getParameters()` reads `toneMapping` / `outputColorSpace` from the CURRENTLY BOUND render target: `null`
 *    → ACES + sRGB, a render target → NoToneMapping + Linear. In play the scene and the view model draw into the
 *    composer's HalfFloat target, so that target must be bound while `compile()` runs.
 *  - `compileAsync()` runs `compile()` synchronously before returning its promise, so every program variant is
 *    fixed while `target` is bound; the previous target is restored before the first `await`.
 *
 * Pure (no WebGL import at runtime): the renderer is the structural `WarmUpRenderer`, so Node tests drive it
 * with a mock. Never toggles `visible`, `count` or `drawRange`.
 */
import type * as THREE from 'three';

export interface WarmUpRenderer {
  compileAsync(scene: THREE.Object3D, camera: THREE.Camera, target?: THREE.Scene | null): Promise<unknown>;
  getRenderTarget(): THREE.WebGLRenderTarget | null;
  setRenderTarget(t: THREE.WebGLRenderTarget | null): void;
  readonly info: { readonly programs: readonly unknown[] | null };
}

export interface WarmUpResult {
  programsBefore: number;
  programsAfter: number;
  ms: number;
}

function programCount(r: WarmUpRenderer): number {
  return r.info.programs ? r.info.programs.length : 0;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Compiles every (scene, camera) pair against `target` (the composer's read buffer), in this order:
 * 1. record programsBefore / t0; 2. bind `target`; 3. `compileAsync` each pair (synchronous compile inside);
 * 4. restore the previous target synchronously, before any await; 5. await all; 6. return counts + ms.
 */
export async function warmUpScenes(
  r: WarmUpRenderer,
  target: THREE.WebGLRenderTarget,
  pairs: ReadonlyArray<readonly [THREE.Object3D, THREE.Camera]>,
): Promise<WarmUpResult> {
  const programsBefore = programCount(r);
  const t0 = nowMs();
  const prev = r.getRenderTarget();
  r.setRenderTarget(target);
  const promises: Promise<unknown>[] = [];
  try {
    for (let i = 0; i < pairs.length; i++) {
      // Re-bind before every pair: a compile hook must never leave a different target bound for the next one.
      r.setRenderTarget(target);
      promises.push(r.compileAsync(pairs[i][0], pairs[i][1]));
    }
  } finally {
    r.setRenderTarget(prev);
  }
  await Promise.all(promises);
  return { programsBefore, programsAfter: programCount(r), ms: nowMs() - t0 };
}

/**
 * Single-flight wrapper with one coalesced trailing run: at most one run is ever in flight. A call made while a run
 * is in flight does NOT get that run's promise — its synchronous compile already happened with the state of the
 * moment (e.g. the old quality defines) — but a promise for ONE trailing run that starts when the current one
 * settles; every further call during the flight shares that same trailing promise. Idle calls start a run at once.
 */
export function singleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null;
  let trailing: Promise<T> | null = null;
  const start = (): Promise<T> => {
    const p = fn().finally(() => {
      if (inFlight === p) inFlight = null;
    });
    inFlight = p;
    return p;
  };
  return () => {
    // A queued trailing run (still waiting, or between the in-flight settle and its own start) serves everyone.
    if (trailing) return trailing;
    if (!inFlight) return start();
    {
      trailing = inFlight
        .then(
          () => undefined,
          () => undefined,
        )
        .then(() => {
          trailing = null;
          return start();
        });
    }
    return trailing;
  };
}
