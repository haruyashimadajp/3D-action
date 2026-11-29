/**
 * PHASE 12D-2 — legible heading tape, Mega-Billboard luminance soft-knee, prop-scaled debris slabs, pistol empty
 * stub (the §2.0 spec-AA revert guards live in tests/phase12d1b.test.ts).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { SECTORS } from '../src/config/skills';
import type { PbrTextureSet, ProceduralTextureLibrary } from '../src/engine/ProceduralTextures';
import { DestructibleManager, PROP_DEBRIS_SLAB, PROP_DESTRUCTION, PROP_SLAB_PROFILES, propDebrisScale } from '../src/entities/DestructibleManager';
import { DEBRIS, EffectsPool } from '../src/entities/EffectsPool';
import { PhysicsWorld, createRayHit } from '../src/world/PhysicsWorld';
import { PISTOL_BAR_AMBER_FRAC, PISTOL_EMPTY_BAR_STUB } from '../src/player/ViewModelRenderer';
import { CityBuilder, MEGA_KNEE_K, MEGA_KNEE_M, MEGA_KNEE_SAT_HI, MEGA_KNEE_SAT_LO, megaKneeFactor, megaKneeLuma } from '../src/world/CityBuilder';
import { PROP_DEFS } from '../src/world/CityProps';

const HTML = readFileSync('index.html', 'utf8');
const CITY_SRC = readFileSync('src/world/CityBuilder.ts', 'utf8');
const DEST_SRC = readFileSync('src/entities/DestructibleManager.ts', 'utf8');

test('12D-2 §2.1 heading tape: 26 px window + strip, 12 px bold --vz-hi cardinals with glow, static glass', () => {
  assert.match(HTML, /\.vz-tape-window \{[^}]*height: 26px;[^}]*background: var\(--vz-glass\), var\(--vz-scan\);/);
  assert.match(HTML, /#vz-tape \{[^}]*height: 26px;/);
  assert.match(HTML, /\.vz-tick\.maj \{ height: 12px; width: 2px; margin-left: -0\.5px;/);
  assert.match(HTML, /\.vz-tick\.maj b \{ left: 1px; font-size: 12px; font-weight: 700; color: var\(--vz-hi\); text-shadow: var\(--vz-glow\); \}/);
  assert.match(HTML, /\.vz-tick b\.n \{ font-size: 9px; font-weight: 400; color: var\(--vz-core\); opacity: 0\.85; \}/);
  assert.match(HTML, /\.vz-caret \{[^}]*top: 27px;/);
  assert.match(HTML, /viewBox="0 0 440 34"/);
  // The glass is static: no transition / animation of background anywhere in the tape rules.
  const tape = HTML.slice(HTML.indexOf('.vz-tape-window {'), HTML.indexOf('.vz-caret {'));
  assert.doesNotMatch(tape, /transition|animation/);
});

test('12D-2 §2.2 Mega-Billboard saturation-weighted soft-knee: ranges, C¹ at K, asymptote below M, sat 0 identity, sat 1 plain knee', () => {
  assert.ok(MEGA_KNEE_K >= 0.6 && MEGA_KNEE_K <= 0.85, `K ${MEGA_KNEE_K}`);
  assert.ok(MEGA_KNEE_M >= 1.0 && MEGA_KNEE_M <= 1.4, `M ${MEGA_KNEE_M}`);
  // Identity below K (red / magenta / blue ads at L ≤ 0.55 are untouched).
  for (const l of [0, 0.2, 0.55, MEGA_KNEE_K]) assert.equal(megaKneeLuma(l), l);
  // C¹: value and slope match at K (slope 1 on both sides).
  const h = 1e-6;
  assert.ok(Math.abs(megaKneeLuma(MEGA_KNEE_K + h) - (MEGA_KNEE_K + h)) < 1e-9);
  const slope = (megaKneeLuma(MEGA_KNEE_K + 2 * h) - megaKneeLuma(MEGA_KNEE_K + h)) / h;
  assert.ok(Math.abs(slope - 1) < 1e-4, `slope at K ${slope}`);
  // Monotonic, compressing, always below the asymptote M.
  let prev = megaKneeLuma(MEGA_KNEE_K);
  for (let l = MEGA_KNEE_K + 0.01; l < 50; l *= 1.05) {
    const v = megaKneeLuma(l);
    assert.ok(v > prev && v <= l && v < MEGA_KNEE_M, `l=${l} → ${v}`);
    prev = v;
  }
  assert.ok(MEGA_KNEE_M - megaKneeLuma(1e6) < 1e-3, 'asymptote is M');
  // Saturation weighting (SAT_LO / SAT_HI within ±0.1 of the director's 0.25 / 0.6): grey / white (sat 0) → identity,
  // pure hue (sat 1) → exactly the plain knee; C¹ in L at K for every saturation; never brighter than the input.
  assert.ok(Math.abs(MEGA_KNEE_SAT_LO - 0.25) <= 0.1 + 1e-9 && Math.abs(MEGA_KNEE_SAT_HI - 0.6) <= 0.1 + 1e-9);
  assert.ok(MEGA_KNEE_SAT_HI > MEGA_KNEE_SAT_LO);
  for (const l of [0.5, MEGA_KNEE_K, 1.0, 1.7, 5]) {
    assert.equal(megaKneeFactor(l, 0), 1, `sat 0 identity at L=${l}`);
    assert.ok(Math.abs(megaKneeFactor(l, 1) * l - megaKneeLuma(l)) < 1e-12, `sat 1 = plain knee at L=${l}`);
    for (const sat of [0, 0.2, 0.35, 0.6, 1]) {
      const f = megaKneeFactor(l, sat);
      assert.ok(f > 0 && f <= 1 + 1e-12, `factor ${f}`);
      assert.ok(f * l < MEGA_KNEE_M || l <= MEGA_KNEE_K || sat < 1, 'below the asymptote for pure hues');
    }
  }
  for (const sat of [0.2, 0.35, 0.6, 1]) {
    const lo = megaKneeFactor(MEGA_KNEE_K + h, sat) * (MEGA_KNEE_K + h);
    const hi2 = megaKneeFactor(MEGA_KNEE_K + 2 * h, sat) * (MEGA_KNEE_K + 2 * h);
    assert.ok(Math.abs(lo - (MEGA_KNEE_K + h)) < 1e-9 && Math.abs((hi2 - lo) / h - 1) < 1e-4, `C¹ at K, sat ${sat}`);
  }
  // Shader: right after the HDR colour, before the output, saturation from the UN-KNEED colour, constants as defines.
  assert.match(CITY_SRC, /#define MEGA_KNEE_K \$\{MEGA_KNEE_K\.toFixed\(3\)\}/);
  assert.match(CITY_SRC, /#define MEGA_KNEE_SAT_HI \$\{MEGA_KNEE_SAT_HI\.toFixed\(3\)\}/);
  const frag = CITY_SRC.slice(CITY_SRC.indexOf('vec3 c = t * vMega.x * uBoost * scan * rain + t * shimmer;'));
  assert.match(frag, /float sat = \(mx - mn\) \/ max\(mx, 1e-4\);\s*float L = dot\(c, vec3\(0\.2126, 0\.7152, 0\.0722\)\);\s*if \(L > MEGA_KNEE_K\) \{/);
  assert.match(frag, /float Lc = MEGA_KNEE_K \+ \(L - MEGA_KNEE_K\) \/ \(1\.0 \+ \(L - MEGA_KNEE_K\) \/ \(MEGA_KNEE_M - MEGA_KNEE_K\)\);/);
  assert.match(frag, /c \*= mix\(1\.0, Lc \/ L, smoothstep\(MEGA_KNEE_SAT_LO, MEGA_KNEE_SAT_HI, sat\)\);/);
  assert.ok(frag.indexOf('float sat =') < frag.indexOf('c *= mix(') && frag.indexOf('c *= mix(') < frag.indexOf('gl_FragColor = vec4(c, 1.0);'));
});

test('12D-2 §2.3 prop-scaled debris: scale clamp, slab eligibility, slab size cap, speed before landShard, margins', () => {
  const S = PROP_DEBRIS_SLAB;
  assert.equal(S.SLAB_MIN_HALF_M, 0.3);
  assert.equal(S.SLAB_HALF_MAX_M, 0.3);
  assert.equal(S.SLAB_SPEED, 0.6);
  assert.equal(S.WALL_MARGIN_M, 0.25);
  assert.equal(S.FLAT_TOL_M, 0.02);
  assert.equal(propDebrisScale(0.05, 0.05, 0.05), 1);
  assert.equal(propDebrisScale(2, 2, 2), 1.8);
  for (const id of ['DRUMS', 'PALLETS', 'BOXES'] as const) {
    const d = PROP_DEFS[id];
    const hx = d.w / 2, hy = d.h / 2, hz = d.d / 2;
    assert.ok(Math.max(hx, hy, hz) > S.SLAB_MIN_HALF_M, `${id} qualifies for slabs`);
    const s = propDebrisScale(hx, hy, hz);
    assert.ok(s >= 1 && s <= 1.8, `${id} scale ${s}`);
    // Largest possible slab (0.7 × the largest extent) still respects the 0.30 m half-extent cap.
    const largest = 2 * Math.max(hx, hy, hz);
    assert.ok(Math.min(largest * S.SLAB_FRAC_MAX, 2 * S.SLAB_HALF_MAX_M) / 2 <= 0.3);
  }
  const fn = DEST_SRC.slice(DEST_SRC.indexOf('  private spawnPropDebris('), DEST_SRC.indexOf('  private slabRestClear('));
  const iSpeed = fn.indexOf('_lv.set(vx * S.SLAB_SPEED, vy * S.SLAB_SPEED, vz * S.SLAB_SPEED);');
  const iLand = fn.indexOf('this.landShard(px, py, pz, fl, true, PROP_WALL_IGNORE, S.WALL_MARGIN_M + Math.hypot(la, lb) * 0.5);');
  assert.ok(iSpeed > 0 && iLand > iSpeed, 'slab speed scaled before landShard plans the flight');
  assert.match(fn, /la = Math\.min\(ea \* [^;]*slabRand\(\)[^;]*, 2 \* S\.SLAB_HALF_MAX_M\)/);
  assert.match(fn, /lb = Math\.min\(eb \* [^;]*slabRand\(\)[^;]*, 2 \* S\.SLAB_HALF_MAX_M\)/);
  // Regular chunks keep the 11B rand() order: velocity → landShard → chunkStyle.
  assert.ok(fn.indexOf('chunkStyle(profile, tint, k);') > fn.indexOf('floor = this.landShard(px, py, pz, fl, true, PROP_WALL_IGNORE, S.WALL_MARGIN_M * sc);'));
  assert.match(fn, /if \(slab && this\.slabRestClear\(px, py, pz, floor, Math\.hypot\(la, lb\) \* 0\.5\)\)/);
  assert.match(fn, /else if \(sc > 1\.05 && !this\.slabRestClear\(px, py, pz, floor, Math\.hypot\(sx, sy, sz\) \* 0\.5\)\)/);
  assert.match(fn, /PROP_SLAB_PROFILES\.includes\(PROFILE_NAMES\[profile\]\)/);
  assert.match(fn, /let sx = _chunk\.sx \* sc;/);
  // Chunk count unchanged: still pDebris[i] (halved on LITE).
  assert.match(fn, /const cnt = this\.pDebris\[i\];\n\s*const n = this\.lite \? Math\.max\(1, Math\.ceil\(cnt \/ 2\)\) : cnt;/);
  assert.match(DEST_SRC, /wallMargin = 0\.25\): number \{/);
  const flat = DEST_SRC.slice(DEST_SRC.indexOf('  private slabRestClear('), DEST_SRC.indexOf('  private slabRestClear(') + 2200);
  assert.match(flat, /for \(let c = 0; c < 8; c\+\+\)/);
  assert.match(flat, /hi - lo > PROP_DEBRIS_SLAB\.FLAT_TOL_M/);
  assert.match(flat, /this\.physics\.raycast\(_sa, _v, R, _ray, PROP_WALL_IGNORE\)/);
  // Slabs only for the board / sheet profiles the spec targets (BOXES / BOX_TOWER / BOX_PILE, PALLETS, DRUMS).
  assert.deepEqual([...PROP_SLAB_PROFILES].sort(), ['FLAP', 'RUST', 'SPLINTER']);
  const slabbers = Object.entries(PROP_DESTRUCTION).filter(([, d]) => d && PROP_SLAB_PROFILES.includes(d.profile)).map(([k]) => k).sort();
  assert.deepEqual(slabbers, ['BOXES', 'BOX_PILE', 'BOX_TOWER', 'DRUMS', 'PALLETS']);
});

test('12D-2 §2.4 pistol empty-magazine stub 0.28: visible and below the amber threshold', () => {
  assert.equal(PISTOL_EMPTY_BAR_STUB, 0.28);
  assert.ok(PISTOL_EMPTY_BAR_STUB > 0 && PISTOL_EMPTY_BAR_STUB < PISTOL_BAR_AMBER_FRAC);
});

function mockPbr(): Required<PbrTextureSet> {
  return { map: new THREE.Texture(), roughnessMap: new THREE.Texture(), normalMap: new THREE.Texture(), emissiveMap: new THREE.Texture() };
}
function mockTextures(): ProceduralTextureLibrary {
  return {
    facades: mockPbr(), roof: mockPbr(), roads: mockPbr(), machinery: mockPbr(), neonAtlas: new THREE.Texture(), neonAtlasStrips: 8,
    signAtlas: new THREE.Texture(), tech: mockPbr(), archDetail: mockPbr(), manhole: mockPbr(), plaqueAtlas: new THREE.Texture(),
    graffitiAtlas: new THREE.Texture(), megaBillboard: new THREE.Texture(), vendingAtlas: new THREE.Texture(), furnishingsAtlas: new THREE.Texture(),
    glove: mockPbr(), gun: mockPbr(),
  };
}

test('12D-2 §2.3 behaviour: every slab-eligible prop (S1, S4) broken toward its nearest wall — settled slabs never penetrate', () => {
  type DebrisInternals = { live: Uint8Array; pos: Float32Array; rot: Float32Array; scl: Float32Array };
  const CITY = new CityBuilder(mockTextures());
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const c = new THREE.Vector3();
  const hit = createRayHit();
  let slabsSeen = 0;
  let props = 0;
  for (const s of [1, 4]) {
    assert.ok(s <= SECTORS.length);
    const L = CITY.buildSector(s, 0);
    const scene = new THREE.Scene();
    const effects = new EffectsPool(scene);
    const dm = new DestructibleManager(scene, effects, () => undefined);
    const physics = new PhysicsWorld();
    physics.setLayout(L);
    dm.setLevel(physics, L.colliders, L.breachDoors, L.glassPanes);
    dm.setProps(L.destructibleProps, L.interiorProps, (k) => CITY.propMeshes.kitMesh(k), CITY.propMeshes.shadowMesh, CITY.interiorKit.mesh);
    const D = effects.debris as unknown as DebrisInternals;
    const walls = L.colliders.filter((b) => b.kind === 'BUILDING');
    const cam = new THREE.Vector3();
    for (let ri = 0; ri < L.destructibleProps.length; ri++) {
      const r = L.destructibleProps[ri];
      const spec = PROP_DESTRUCTION[r.propId];
      if (!spec || !PROP_SLAB_PROFILES.includes(spec.profile)) continue;
      const i = dm.propIndexOf('STREET', ri);
      if (i < 0 || dm.propBroken(i)) continue;
      // Worst case: break toward the nearest building face.
      let best = Infinity;
      const dir = new THREE.Vector3(1, -0.05, 0);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        physics.raycast(new THREE.Vector3(r.worldPos.x, r.floorY + 0.3, r.worldPos.z), new THREE.Vector3(dx, 0, dz), 6, hit);
        if (hit.hit && hit.distance < best) {
          best = hit.distance;
          dir.set(dx, -0.05, dz).normalize();
        }
      }
      effects.debris.clear();
      dm.breakProp(i, r.worldPos, dir, true);
      props++;
      cam.set(r.worldPos.x, 1.7, r.worldPos.z);
      for (let k = 0; k < 105; k++) effects.update(1 / 60, 1 / 60, cam, new THREE.Vector3(), k / 60);
      for (let k = 0; k < 2; k++) {
        if (!D.live[k]) continue;
        const sx = D.scl[k * 3], sy = D.scl[k * 3 + 1], sz = D.scl[k * 3 + 2];
        // A slab is wide on both horizontal axes; a fallback / regular plank is not (both are penetration-checked).
        if (Math.min(sx, sz) >= 0.15) {
          slabsSeen++;
          assert.ok(Math.max(sx, sz) / 2 <= PROP_DEBRIS_SLAB.SLAB_HALF_MAX_M + 1e-6, `slab half-extent ${Math.max(sx, sz) / 2}`);
        }
        p.set(D.pos[k * 3], D.pos[k * 3 + 1], D.pos[k * 3 + 2]);
        q.set(D.rot[k * 4], D.rot[k * 4 + 1], D.rot[k * 4 + 2], D.rot[k * 4 + 3]);
        for (let m = 0; m < 8; m++) {
          c.set(((m & 1 ? 1 : -1) * sx) / 2, ((m & 2 ? 1 : -1) * sy) / 2, ((m & 4 ? 1 : -1) * sz) / 2).applyQuaternion(q).add(p);
          for (const b of walls) {
            if (c.x > b.min.x && c.x < b.max.x && c.y > b.min.y && c.y < b.max.y && c.z > b.min.z && c.z < b.max.z) {
              const pen = Math.min(c.x - b.min.x, b.max.x - c.x, c.y - b.min.y, b.max.y - c.y, c.z - b.min.z, b.max.z - c.z);
              assert.ok(pen <= 0.02, `S${s} ${r.propId} slab corner ${pen.toFixed(3)} m inside a building`);
            }
          }
          // Floor: no corner below the walkable surface under it by more than 0.02 m.
          physics.raycast(new THREE.Vector3(c.x, c.y + 0.5, c.z), new THREE.Vector3(0, -1, 0), 3, hit);
          if (hit.hit) assert.ok(c.y >= hit.point.y - 0.02, `S${s} ${r.propId} slab corner ${(hit.point.y - c.y).toFixed(3)} m into the floor`);
        }
      }
    }
  }
  assert.ok(props > 10, `props broken ${props}`);
  assert.ok(slabsSeen > 10, `slabs placed ${slabsSeen}`);
  assert.ok(DEBRIS.CAP === 200);
});
