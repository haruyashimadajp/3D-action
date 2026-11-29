/**
 * 12B-3 / 12B-4 indoor query: is a point inside an enterable interior (Phase 11A `layout.interiors` AABBs), and how
 * "open" is that room to the night rain (any of its breach doors not CLOSED or glass panes shattered)?
 * Feeds the ViewModel drying ramp, AudioEngine.setIndoorAcoustics and the lens rain-drop strength.
 * Pure and allocation-free (index loops only, writes into `out`), so it runs every frame and in Node tests.
 */
import type { InteriorVolume } from './InteriorBuilder';

/** The breach-door / glass state the query needs (DestructibleManager satisfies it). */
export interface OpeningStates {
  doorState(i: number): string;
  glassBroken(i: number): boolean;
}

export interface IndoorResult {
  /** True when the point lies inside an interior AABB. */
  indoor: boolean;
  /** 0 = sealed room (or outdoors), 1 = a door of the room is open / breached or a pane is shattered. */
  openness: number;
  /** Index into `interiors` (−1 outdoors). */
  room: number;
}

export function queryIndoor(
  interiors: readonly InteriorVolume[],
  x: number,
  y: number,
  z: number,
  states: OpeningStates,
  out: IndoorResult,
): IndoorResult {
  out.indoor = false;
  out.openness = 0;
  out.room = -1;
  for (let i = 0; i < interiors.length; i++) {
    const a = interiors[i].aabb;
    if (x < a.minX || x > a.maxX || y < a.minY || y > a.maxY || z < a.minZ || z > a.maxZ) continue;
    out.indoor = true;
    out.room = i;
    const iv = interiors[i];
    for (let k = 0; k < iv.doorIds.length; k++) {
      if (states.doorState(iv.doorIds[k]) !== 'CLOSED') {
        out.openness = 1;
        return out;
      }
    }
    for (let k = 0; k < iv.glassIds.length; k++) {
      if (states.glassBroken(iv.glassIds[k])) {
        out.openness = 1;
        return out;
      }
    }
    return out;
  }
  return out;
}
