/**
 * PHASE 12D-1b — geometric specular AA (per-material kappa, BRDF-only) + the x = 0 expressway seam root-cause fix
 * (non-tileable road / roof textures: fbm wrapped at the lattice period, not the octave frequency).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ROAD_ATLAS_INSET_PX, TileableValueNoise, fbm } from '../src/engine/ProceduralTextures';
import { GLSL_SPEC_AA, GLSL_SPEC_AA_APPLY, SPEC_AA, specAARoughness } from '../src/world/CityBuilder';

const CITY_SRC = readFileSync('src/world/CityBuilder.ts', 'utf8');
const TEX_SRC = readFileSync('src/engine/ProceduralTextures.ts', 'utf8');
const PROPS_SRC = readFileSync('src/world/CityPropMeshes.ts', 'utf8');
const DEST_SRC = readFileSync('src/entities/DestructibleManager.ts', 'utf8');
const ENEMY_SRC = readFileSync('src/entities/EnemyManager.ts', 'utf8');
const VM_SRC = readFileSync('src/player/ViewModelKit.ts', 'utf8');

/** Deterministic rng for the noise lattices. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Only the substring of `src` from `start` up to the next `end` marker. */
function section(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `missing ${start}`);
  const j = src.indexOf(end, i + start.length);
  return src.slice(i, j < 0 ? undefined : j);
}

test('12D-1b specAARoughness: = r at zero variance, monotonic, capped by kappa', () => {
  for (const r of [0.05, 0.13, 0.3, 0.6, 1]) {
    assert.ok(Math.abs(specAARoughness(r, 0, SPEC_AA.KAPPA) - r) < 1e-12, `r=${r}`);
    let prev = r;
    for (let k = 1; k <= 60; k++) {
      const v = specAARoughness(r, k * 0.01, SPEC_AA.KAPPA);
      assert.ok(v >= prev - 1e-12, 'monotonic in variance');
      prev = v;
    }
    // Saturated kernel = exactly the kappa cap.
    const cap = Math.min(1, Math.pow(r ** 4 + SPEC_AA.KAPPA, 0.25));
    assert.ok(Math.abs(specAARoughness(r, 1e6, SPEC_AA.KAPPA) - cap) < 1e-12);
    assert.ok(specAARoughness(r, 1e6, SPEC_AA.KAPPA_MIRROR) <= specAARoughness(r, 1e6, SPEC_AA.KAPPA));
  }
  // The mirror-wet cap keeps a 0.13 puddle below 0.45 even at infinite normal variance.
  assert.ok(specAARoughness(0.13, 1e6, 0.03) < 0.45);
  assert.equal(SPEC_AA.KAPPA, 0.18);
  assert.equal(SPEC_AA.KAPPA_MIRROR, 0.03);
});

test('12D-1b GLSL helper matches the spec form and only widens the BRDF lobe', () => {
  assert.match(GLSL_SPEC_AA, /#ifndef STRAND_SPECAA_KAPPA\s+#define STRAND_SPECAA_KAPPA 0\.180/);
  assert.match(GLSL_SPEC_AA, /float strandSpecAA\(vec3 n, float r\)/);
  assert.match(GLSL_SPEC_AA, /dFdx\(n\)[\s\S]*dFdy\(n\)/);
  assert.match(GLSL_SPEC_AA, /0\.25 \* \(dot\(du, du\) \+ dot\(dv, dv\)\)/);
  assert.match(GLSL_SPEC_AA, /min\(2\.0 \* variance, STRAND_SPECAA_KAPPA\)/);
  assert.match(GLSL_SPEC_AA, /sqrt\(sqrt\(clamp\(a \* a \+ kernel, 0\.0, 1\.0\)\)\)/);
  // Applied right after lights_physical_fragment (final normal + final roughnessFactor), roughnessFactor untouched.
  assert.ok(GLSL_SPEC_AA_APPLY.startsWith('#include <lights_physical_fragment>'));
  assert.match(GLSL_SPEC_AA_APPLY, /float strandSpecR = strandSpecAA\(normal, roughnessFactor\);/);
  assert.match(GLSL_SPEC_AA_APPLY, /material\.roughness = min\(max\(material\.roughness, strandSpecR\), 1\.0\);/);
  assert.doesNotMatch(GLSL_SPEC_AA_APPLY, /roughnessFactor\s*=/);
});

test('12D-1b shared injector + RoofMechKit carry spec AA; city lights take filtered BRDF + unfiltered gate roughness', () => {
  const inj = section(CITY_SRC, 'private injectCityLights(', '\n  }\n');
  assert.match(inj, /GLSL_SPEC_AA\}\\n\$\{GLSL_CITY_LIGHTS\}/);
  assert.match(inj, /\.replace\('#include <lights_physical_fragment>', GLSL_SPEC_AA_APPLY\)/);
  const mech = section(CITY_SRC, 'private createRoofMechKit(', "customProgramCacheKey = () => 'strand-roofmech-v1'");
  assert.match(mech, /GLSL_SPEC_AA/);
  assert.match(mech, /GLSL_SPEC_AA_APPLY/);
  // strandCityLights: BRDF lobe on `rough`, streak / wet gates on `gateRough`.
  assert.match(CITY_SRC, /vec3 strandCityLights\(vec3 P, vec3 N, vec3 V, vec3 albedo, float rough, float metal, float gateRough\)/);
  assert.match(CITY_SRC, /float a = max\(rough \* rough, 0\.0025\);/);
  assert.match(CITY_SRC, /if \(N\.y > 0\.75 && gateRough < /);
  assert.match(CITY_SRC, /smoothstep\([^;]*gateRough\);/);
  // Every caller passes strandSpecR (BRDF) + roughnessFactor (gate); none passes the old 6-argument form.
  const call = /strandCityLights\(vCityWorld, strandNw, strandV, diffuseColor\.rgb, strandSpecR, metalnessFactor, roughnessFactor\)/g;
  assert.equal((CITY_SRC.match(call) ?? []).length, 2);
  assert.equal((PROPS_SRC.match(call) ?? []).length, 1);
  assert.equal((DEST_SRC.match(call) ?? []).length, 1);
  for (const src of [CITY_SRC, PROPS_SRC, DEST_SRC]) assert.doesNotMatch(src, /diffuseColor\.rgb, roughnessFactor, metalnessFactor\)/);
  // The oil-slick and wet-clearcoat masks still read the unfiltered roughnessFactor.
  assert.match(CITY_SRC, /float sSlick = \(1\.0 - smoothstep\(0\.13, 0\.22, roughnessFactor\)\)/);
  // Never on the view model or enemies.
  for (const src of [ENEMY_SRC, VM_SRC]) assert.doesNotMatch(src, /strandSpecAA|STRAND_SPECAA_KAPPA/);
});

test('12D-1b per-material kappa: 0.03 on the mirror-wet ground, default 0.18 elsewhere; cache keys unchanged', () => {
  for (const [fn, key] of [
    ['private createRoadMaterial(', 'strand-road-v16'],
    ['private createWaterMaterial(', 'strand-water-v11'],
    ['private createHighwayConcreteMaterial(', 'strand-hwconcrete-v12'],
    ['private createConcreteMaterial(', 'strand-concrete-v14'],
  ] as const) {
    const body = section(CITY_SRC, fn, `customProgramCacheKey = () => '${key}'`);
    assert.match(body, /setSpecAAKappa\(mat, SPEC_AA\.KAPPA_MIRROR\);/, fn);
  }
  for (const fn of ['private createBuildingMaterial(', 'private createSteelMaterial(', 'private createCarMaterial(']) {
    assert.doesNotMatch(section(CITY_SRC, fn, 'customProgramCacheKey'), /setSpecAAKappa/, `${fn} keeps the 0.18 default`);
  }
  for (const key of ['strand-building-v18', 'strand-road-v16', 'strand-hwconcrete-v12', 'strand-car-v15-detail', 'strand-roofmech-v1']) {
    assert.ok(CITY_SRC.includes(`'${key}'`), key);
  }
});

test('12D-1b seam root cause: tiled fbm wraps at every octave frequency (u = 1 meets u = 0)', () => {
  const r = rng(0x5eed);
  const noises = Array.from({ length: 5 }, () => new TileableValueNoise(128, r));
  let maxTiled = 0;
  let maxOld = 0;
  for (const period of [2, 3, 8]) {
    for (let k = 0; k <= 64; k++) {
      const v = k / 64;
      maxTiled = Math.max(maxTiled, Math.abs(fbm(noises, period, 0, v, true) - fbm(noises, period, 1, v, true)));
      maxOld = Math.max(maxOld, Math.abs(fbm(noises, period, 0, v) - fbm(noises, period, 1, v)));
      // ... and v = 1 meets v = 0.
      maxTiled = Math.max(maxTiled, Math.abs(fbm(noises, period, v, 0, true) - fbm(noises, period, v, 1, true)));
    }
  }
  assert.ok(maxTiled < 1e-9, `tiled edges must match (${maxTiled})`);
  assert.ok(maxOld > 0.05, 'the untiled form really did not tile (regression guard of the diagnosis)');
  // Interior cells are unchanged by the wrap (only the last lattice cell of each octave differs).
  for (let k = 0; k < 50; k++) {
    const u = (k / 50) * 0.45;
    const v = ((k * 7) % 50) / 50 * 0.45;
    assert.ok(Math.abs(fbm(noises, 8, u, v, true) - fbm(noises, 8, u, v)) < 1e-12);
  }
});

test('12D-1b road atlas: content periodic over the sampled inset span; region-local Sobel; roof set tiled', () => {
  assert.equal(ROAD_ATLAS_INSET_PX, 1.5);
  assert.match(CITY_SRC, /const inset = ROAD_ATLAS_INSET_PX \/ RENDER\.ROAD_TEX_SIZE;/);
  const atlas = section(TEX_SRC, 'function generateRoadAtlas(', '\n}\n');
  assert.match(atlas, /const u = \(x \+ 0\.5 - INS\) \/ \(w - 2 \* INS\);/);
  assert.match(atlas, /const v = \(y \+ 0\.5 - INS\) \/ \(h - 2 \* INS\);/);
  assert.match(atlas, /fbm\(grain, 8, u, v, true\)/);
  assert.match(atlas, /fbm\(pud, pudPeriod, u, v, true\)/);
  assert.match(atlas, /Math\.max\(2, Math\.round/);
  assert.match(atlas, /periodX: px\(r\)\.w - 2 \* INS, periodY: px\(r\)\.h - 2 \* INS/);
  const roof = section(TEX_SRC, 'function generateRoofSet(', '\n}\n');
  assert.match(roof, /fbm\(grain, 32, u, v, true\)/);
  assert.match(roof, /fbm\(puddleN, 3, u, v, true\)/);
});
