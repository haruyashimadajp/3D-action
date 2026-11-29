/**
 * PHASE 12D-1b — the x = 0 expressway seam root-cause fix (non-tileable road / roof textures: fbm wrapped at the
 * lattice period, not the octave frequency). 12D-2 §2.0: the 12D-1b specular AA is reverted; guards below.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ROAD_ATLAS_INSET_PX, TileableValueNoise, fbm } from '../src/engine/ProceduralTextures';
import * as THREE from 'three';
import type { PbrTextureSet, ProceduralTextureLibrary } from '../src/engine/ProceduralTextures';
import { CityBuilder } from '../src/world/CityBuilder';

const CITY_SRC = readFileSync('src/world/CityBuilder.ts', 'utf8');
const TEX_SRC = readFileSync('src/engine/ProceduralTextures.ts', 'utf8');
const PROPS_SRC = readFileSync('src/world/CityPropMeshes.ts', 'utf8');
const DEST_SRC = readFileSync('src/entities/DestructibleManager.ts', 'utf8');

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

// ---------------------------------------------------------------------------------------------
// 12D-2 §2.0: the 12D-1b specular AA is reverted (Gate S failed); the seam / texture-tiling fix above stays.
// ---------------------------------------------------------------------------------------------
const SPEC_AA_TOKENS = /strandSpecAA|strandSpecR|STRAND_SPECAA_KAPPA|setSpecAAKappa|GLSL_SPEC_AA|SPEC_AA|specAARoughness|gateRough/;
const CALL6 = /strandCityLights\(vCityWorld, strandNw, strandV, diffuseColor\.rgb, roughnessFactor, metalnessFactor\)/g;

test('12D-2 §2.0 guard: no spec-AA tokens left; the 6-argument city-light call appears 2 / 1 / 1 times', () => {
  for (const [name, src] of [
    ['CityBuilder.ts', CITY_SRC],
    ['CityPropMeshes.ts', PROPS_SRC],
    ['DestructibleManager.ts', DEST_SRC],
  ] as const) {
    assert.doesNotMatch(src, SPEC_AA_TOKENS, name);
  }
  assert.equal((CITY_SRC.match(CALL6) ?? []).length, 2);
  assert.equal((PROPS_SRC.match(CALL6) ?? []).length, 1);
  assert.equal((DEST_SRC.match(CALL6) ?? []).length, 1);
});

function mockPbr(): Required<PbrTextureSet> {
  return { map: new THREE.Texture(), roughnessMap: new THREE.Texture(), normalMap: new THREE.Texture(), emissiveMap: new THREE.Texture() };
}
function mockTextures(): ProceduralTextureLibrary {
  return {
    facades: mockPbr(),
    roof: mockPbr(),
    roads: mockPbr(),
    machinery: mockPbr(),
    neonAtlas: new THREE.Texture(),
    neonAtlasStrips: 8,
    signAtlas: new THREE.Texture(),
    tech: mockPbr(),
    archDetail: mockPbr(),
    manhole: mockPbr(),
    plaqueAtlas: new THREE.Texture(),
    graffitiAtlas: new THREE.Texture(),
    megaBillboard: new THREE.Texture(),
    vendingAtlas: new THREE.Texture(),
    furnishingsAtlas: new THREE.Texture(),
    glove: mockPbr(),
    gun: mockPbr(),
  };
}
function compiled(run: (sh: THREE.WebGLProgramParametersWithUniforms) => void): string {
  const sh = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  } as unknown as THREE.WebGLProgramParametersWithUniforms;
  run(sh);
  return sh.fragmentShader;
}

test('12D-2 §2.0 shader strings: injector, road, building and RoofMechKit carry no spec AA; no kappa defines', () => {
  const city = new CityBuilder(mockTextures());
  const priv = city as unknown as Record<string, THREE.MeshStandardMaterial | THREE.InstancedMesh>;
  const R = {} as THREE.WebGLRenderer;
  const frags = {
    injector: compiled((sh) => city.cityLightInjector(sh)),
    road: compiled((sh) => (priv.roadMat as THREE.MeshStandardMaterial).onBeforeCompile(sh, R)),
    building: compiled((sh) => (priv.buildingMat as THREE.MeshStandardMaterial).onBeforeCompile(sh, R)),
    roofMech: compiled((sh) => ((priv.roofMech as THREE.InstancedMesh).material as THREE.MeshStandardMaterial).onBeforeCompile(sh, R)),
  };
  for (const [name, fs] of Object.entries(frags)) {
    assert.doesNotMatch(fs, /strandSpecAA|strandSpecR|STRAND_SPECAA_KAPPA/, name);
    assert.ok(fs.includes('#include <lights_physical_fragment>'), `${name} keeps lights_physical_fragment`);
  }
  for (const key of ['roadMat', 'waterMat', 'hwConcreteMat', 'concreteMat']) {
    const defs = (priv[key] as THREE.MeshStandardMaterial).defines as Record<string, unknown> | undefined;
    assert.ok(!defs || !('STRAND_SPECAA_KAPPA' in defs), `${key} has no STRAND_SPECAA_KAPPA define`);
  }
});
