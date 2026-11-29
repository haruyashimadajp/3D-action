/**
 * Phase 12B: strippable humanoid armour + endo-core (inside the 2 enemy BatchedMesh draws), coupled head flinch,
 * mouse-safe micro hit-stop, VALKYRIE spectacle / real-time sky lightning, ViewModel rain streaks + indoor drying,
 * grapple ShockRing + cable whip, spatial interior acoustics + PA, and Pause Photo Mode (+0 net draw calls).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { HITSTOP, LEVEL } from '../src/config/constants';
import { SCREEN_FILTERS, SECTORS, defaultSave, sanitizeSave } from '../src/config/skills';
import { indoorAcousticTargets, type IndoorAcousticTargets } from '../src/engine/AudioEngine';
import { DEBRIS_SURFACE, EffectsPool } from '../src/entities/EffectsPool';
import { ARMOR_STRIP_BITS, CANONICAL_JOINTS, EnemyManager, type EnemyEvents } from '../src/entities/EnemyManager';
import { PlayerController } from '../src/player/PlayerController';
import { PhysicsWorld } from '../src/world/PhysicsWorld';
import { GRAPPLE_WHIP_S, grappleWhipOffset } from '../src/player/EquipmentManager';
import { stepWetAmount } from '../src/player/ViewModelRenderer';
import { CityBuilder } from '../src/world/CityBuilder';
import { queryIndoor, type IndoorResult } from '../src/world/IndoorQuery';
import { getProceduralTextures } from '../src/engine/ProceduralTextures';

const MAIN_SRC = readFileSync('src/main.ts', 'utf8');
const KIT_SRC = readFileSync('src/player/ViewModelKit.ts', 'utf8');
const EQUIP_SRC = readFileSync('src/player/EquipmentManager.ts', 'utf8');
const CITY_SRC = readFileSync('src/world/CityBuilder.ts', 'utf8');

/** Source of a class method / function from its signature to the next 2-space closing brace. */
function methodSrc(src: string, signature: string): string {
  const i = src.indexOf(signature);
  assert.ok(i >= 0, `${signature} exists`);
  const next = src.indexOf('\n  }\n', i);
  return src.slice(i, next < 0 ? undefined : next);
}

const mockRenderer = { capabilities: { getMaxAnisotropy: () => 1 } };
const CITY = new CityBuilder(getProceduralTextures(mockRenderer as never));

// =============================================================================================
// 1. Strippable armour & endo-core (+0 draw calls)
// =============================================================================================
function makeEnemyWorld(sector = 1, events: EnemyEvents = {}): { em: EnemyManager; scene: THREE.Scene; fx: EffectsPool } {
  const scene = new THREE.Scene();
  const renderer = {
    camera: new THREE.PerspectiveCamera(84, 16 / 9, 0.1, 400),
    renderer: { capabilities: { getMaxAnisotropy: () => 1 } },
    postFx: { frameFlash: 0, glitch: 0, fade: 0, critical: 0 },
    flashLight() {},
    triggerChromaSpike() {},
  };
  const layout = CITY.buildSector(sector, 0);
  const physics = new PhysicsWorld();
  physics.setLayout(layout);
  const fx = new EffectsPool(scene, physics);
  const input = { isDown: () => false, consumeBuffered: () => false, hasBuffered: () => false, clearBuffer: () => {} };
  const player = new PlayerController(input as never, physics);
  const em = new EnemyManager(scene, physics, fx, player, renderer as never, events);
  em.startSector(layout, 0);
  return { em, scene, fx };
}
const STRIP_ROLE: Record<number, string> = { [ARMOR_STRIP_BITS.CHEST]: 'STRIP_CHEST', [ARMOR_STRIP_BITS.SHOULDER_L]: 'STRIP_SHOULDER_L', [ARMOR_STRIP_BITS.SHOULDER_R]: 'STRIP_SHOULDER_R' };

test('12B-1 strippable armour: 2 BatchedMesh draws, ENDO / STRIP_* roles + canonical joints, strip → hidden, stays hidden through death, respawn restores', () => {
  const { em, scene } = makeEnemyWorld(1);
  const batched: THREE.BatchedMesh[] = [];
  scene.traverse((o) => {
    if ((o as THREE.BatchedMesh).isBatchedMesh) batched.push(o as THREE.BatchedMesh);
  });
  assert.deepEqual(batched.map((b) => b.name).sort(), ['EnemyArmour', 'EnemyGlow'], 'exactly the 2 enemy BatchedMesh draws');
  const visible = (p: { inst: number; glow: boolean }): boolean => (p.glow ? em.glow : em.armor).getVisibleAt(p.inst);

  for (const kind of ['ENFORCER', 'AEGIS', 'VEIL', 'PHANTOM'] as const) {
    const i = em.debugSpawn(kind);
    assert.ok(i >= 0, `${kind} spawned`);
    em.frameUpdate(1 / 60, 1 / 60, 1);
    const rig = em.debugRig(i)!;
    assert.deepEqual(rig.joints, [...CANONICAL_JOINTS], `${kind}: canonical Phase 13 joint names`);
    for (const role of ['ENDO', 'CORE', 'STRIP_CHEST', 'STRIP_SHOULDER_L', 'STRIP_SHOULDER_R']) {
      assert.ok(rig.parts.some((p) => p.role === role), `${kind} rig has ${role}`);
    }
    assert.equal(rig.armorStrippedMask, 0);
    const hid = rig.parts.filter((p) => p.role !== 'FLARE' && !visible(p)).map((p) => `${p.role}/${p.geo}/${p.glow ? 'g' : 'a'}#${p.inst}`);
    assert.ok(hid.length === 0, `${kind}: intact rig fully visible (hidden: ${hid.join(', ')})`);
  }

  // ENFORCER below 60 % → one plate group stripped (hidden in the batch, dDetached = 2).
  const i = em.debugSpawn('ENFORCER');
  em.frameUpdate(1 / 60, 1 / 60, 1);
  const e = em.debugEnemy(i)!;
  em.debugDamage(i, e.maxHp * 0.45);
  assert.ok(e.alive && e.hp / e.maxHp < 0.6);
  let rig = em.debugRig(i)!;
  assert.notEqual(rig.armorStrippedMask, 0, 'below 60 % HP strips a plate');
  const strippedRoles = Object.keys(STRIP_ROLE).map(Number).filter((b) => rig.armorStrippedMask & b).map((b) => STRIP_ROLE[b]);
  assert.ok(strippedRoles.length >= 1);
  const strippedParts = rig.parts.map((p, k) => ({ ...p, k })).filter((p) => strippedRoles.includes(p.role));
  assert.ok(strippedParts.length > 0 && strippedParts.every((p) => p.detached === 2 && !visible(p)), 'stripped parts hidden via setVisibleAt + dDetached = 2');
  assert.ok(rig.parts.filter((p) => p.role === 'ENDO' || p.role === 'CORE').every((p) => visible(p)), 'endo-core revealed, never hidden');
  // Below 30 % → a second plate group.
  em.debugDamage(i, e.hp - e.maxHp * 0.25);
  rig = em.debugRig(i)!;
  assert.ok(e.alive);
  let bits = 0;
  for (let m = rig.armorStrippedMask; m; m &= m - 1) bits++;
  assert.ok(bits >= 2, 'second plate below 30 % HP');
  const hidden = rig.parts.map((p, k) => ({ p, k })).filter(({ p }) => p.detached === 2);

  // Kill: stripped plates never reappear through the death / debris animation.
  em.debugDamage(i, e.maxHp * 10);
  assert.equal(e.alive, false);
  const deadRig = e.rig!;
  let frames = 0;
  for (let f = 0; f < 240 && e.active; f++, frames++) {
    em.fixedUpdate(1 / 60);
    em.frameUpdate(1 / 60, 1 / 60, 1);
    if (!e.active) break; // released (slot recycled) — the respawn path is checked below
    for (const { p, k } of hidden) {
      assert.equal(deadRig.dDetached[k], 2, `frame ${f}: stripped part ${k} not re-detached`);
      assert.equal(visible(p), false, `frame ${f}: stripped part ${k} stays hidden`);
    }
  }
  assert.ok(frames > 30, `death animation observed for ${frames} frames`);

  // Respawn / sector reset → mask cleared, every part visible again.
  em.resetSector();
  for (let f = 0; f < 40; f++) em.fixedUpdate(1 / 60);
  em.frameUpdate(1 / 60, 1 / 60, 1);
  const states = em.debugState();
  assert.ok(states.length > 0);
  for (let k = 0; k < states.length; k++) {
    const r = em.debugRig(k)!;
    assert.equal(r.armorStrippedMask, 0, 'reset clears the strip mask');
    // (FLARE = muzzle flash, shown only while firing.)
    assert.ok(r.parts.every((p) => p.detached === 0 && (p.role === 'FLARE' || visible(p))), `enemy ${k}: all parts visible after reset`);
  }
});

test('12B-1 VALKYRIE (isBoss) never strips humanoid chest plates', () => {
  const { em } = makeEnemyWorld(1);
  const i = em.debugSpawn('VALKYRIE');
  assert.ok(i >= 0, 'VALKYRIE spawned');
  em.frameUpdate(1 / 60, 1 / 60, 1);
  const e = em.debugEnemy(i)!;
  assert.ok(e.isBoss);
  for (let k = 0; k < 8 && e.alive && e.hp / e.maxHp > 0.2; k++) em.debugDamage(i, e.maxHp * 0.1, false, 1);
  const rig = em.debugRig(i)!;
  assert.equal(rig.armorStrippedMask, 0, 'boss mask stays 0');
  assert.ok(rig.parts.filter((p) => p.role.startsWith('STRIP_')).every((p) => p.detached !== 2), 'no boss plate hidden by stripping');
});

test('12B-2 VALKYRIE spectacle: wing break → twin 14 m shockwaves + 24 METAL plates + one sky lightning; kill → 22 m ring + lightning + 450 ms slow-mo', () => {
  const lightning: [number, number][] = [];
  const hitstops: { durationMs: number; timeScale: number }[] = [];
  const { em, fx } = makeEnemyWorld(1, {
    onSkyLightning: (az, d) => lightning.push([az, d]),
    onHitstop: (def) => hitstops.push(def),
  });
  const rings: { color: number; r0: number; r1: number; duration: number }[] = [];
  const spawnRing = fx.spawnRing.bind(fx);
  fx.spawnRing = (p, n, color, intensity, r0, r1, duration) => {
    rings.push({ color, r0, r1, duration });
    spawnRing(p, n, color, intensity, r0, r1, duration);
  };
  let metal = 0;
  const debrisSpawn = fx.debris.spawn.bind(fx.debris);
  fx.debris.spawn = (...a: Parameters<typeof debrisSpawn>) => {
    if (a[14] === DEBRIS_SURFACE.METAL) metal++;
    return debrisSpawn(...a);
  };
  const i = em.debugSpawn('VALKYRIE');
  assert.ok(i >= 0);
  em.frameUpdate(1 / 60, 1 / 60, 1);
  const e = em.debugEnemy(i)!;
  const pt = e.pos.clone().setY(e.pos.y + 1.6);
  // Break the left wing through the real wing-damage path.
  (em as unknown as { damageWing(e: unknown, side: number, dmg: number, p: THREE.Vector3, d: THREE.Vector3, w: number): void }).damageWing(e, 0, 1e6, pt, new THREE.Vector3(0, 0, -1), 1);
  const wingRings = rings.filter((r) => Math.abs(r.r1 - 14) < 1e-6);
  assert.equal(wingRings.length, 2, 'twin concentric 14 m shockwaves');
  assert.ok(wingRings.every((r) => Math.abs(r.r0 - 0.6) < 1e-6 && Math.abs(r.duration - 0.48) < 1e-6));
  assert.notEqual(wingRings[0].color, wingRings[1].color, 'crimson + cyan');
  assert.equal(metal, 24, '24 METAL debris plates');
  assert.equal(lightning.length, 1, 'exactly one sky lightning override');
  assert.equal(lightning[0][1], 0.45);
  assert.ok(Number.isFinite(lightning[0][0]));
  // Final kill.
  rings.length = 0;
  (em as unknown as { bossKilled(e: unknown, at: THREE.Vector3): void }).bossKilled(e, e.pos.clone());
  assert.ok(rings.some((r) => Math.abs(r.r1 - 22) < 1e-6), '3rd gold-crimson 22 m ring');
  assert.equal(lightning.length, 2, 'kill also triggers the sky lightning');
  assert.ok(hitstops.some((h) => h.durationMs === 450 && h.timeScale === 0.18), 'BOSS_KILL 450 ms / 0.18 slow-mo requested');
  assert.equal(e.armorStrippedMask, 0, 'the boss never strips humanoid plates');
});

// =============================================================================================
// 2. Hit-react, mouse-safe hit-stop & boss spectacle
// =============================================================================================
test('12B-2 HITSTOP table: headshot values preserved, BREACH_STUN 26 ms, BOSS_KILL 450 ms / 0.18', () => {
  assert.deepEqual({ ...HITSTOP.BODY_KILL }, { durationMs: 30, timeScale: 0.08 });
  assert.deepEqual({ ...HITSTOP.HEADSHOT_KILL }, { durationMs: 52, timeScale: 0.05 });
  assert.deepEqual({ ...HITSTOP.BT_AIR_HEADSHOT_KILL }, { durationMs: 65, timeScale: 0.04 });
  assert.deepEqual({ ...HITSTOP.BREACH_STUN }, { durationMs: 26, timeScale: 0.08 });
  assert.deepEqual({ ...HITSTOP.BOSS_KILL }, { durationMs: 450, timeScale: 0.18 });
});

test('12B-2 microHitstop setting: default ON, persists, old saves fall back to ON; gates GameClock.hitstop; look stays real-time', () => {
  assert.equal(defaultSave().settings.microHitstop, true);
  const save = defaultSave();
  save.settings.microHitstop = false;
  assert.equal(sanitizeSave(JSON.parse(JSON.stringify(save))).settings.microHitstop, false);
  const old = JSON.parse(JSON.stringify(defaultSave()));
  delete old.settings.microHitstop;
  assert.equal(sanitizeSave(old).settings.microHitstop, true);
  // main.ts: the enemy onHitstop hook only reaches the clock when the setting is on.
  assert.match(MAIN_SRC, /onHitstop: \(def: HitstopDef\) => \{\s*if \(this\.store\.data\.settings\.microHitstop\) this\.clock\.hitstop\(def\);/);
  // The clock only scales simulation dt; mouse look is consumed raw (early + late pre-render) and never multiplied.
  const advance = methodSrc(MAIN_SRC, '  advance(realDt: number): number {');
  assert.match(advance, /this\.realTime \+= realDt;/);
  assert.match(MAIN_SRC, /this\.input\.consumeLook\(_lookDelta\);\s*this\.player\.applyLook\(_lookDelta\.yaw, _lookDelta\.pitch\);/);
  assert.match(MAIN_SRC, /this\.input\.consumeLook\(_lateLookDelta\);/);
  assert.doesNotMatch(MAIN_SRC, /_lateLookDelta\.(yaw|pitch) \*=|_lookDelta\.(yaw|pitch) \*=/, 'look deltas are never time-scaled');
  // Settings UI toggle.
  assert.match(readFileSync('index.html', 'utf8'), /id="set-hitstop"/);
});

test('12B-2 SkyDome real-time lightning override: triggerLightningOverride stamps the REAL clock; update() feeds uRealTime', () => {
  CITY.setRealTime(123.5);
  CITY.update(10, new THREE.Vector3());
  assert.equal(CITY.uRealTime.value, 123.5, 'setRealTime drives uRealTime, independent of simTime');
  CITY.triggerLightningOverride(1.25, 0.45);
  const o = CITY.uLightningOverride.value;
  assert.deepEqual([o.x, o.y, o.z, o.w], [123.5, 0.45, 1.25, 1]);
  // Frozen simTime (Photo Mode): realTime still advances → the flash window progresses.
  CITY.setRealTime(123.7);
  CITY.update(10, new THREE.Vector3());
  assert.equal(CITY.uRealTime.value, 123.7);
  let sky: THREE.Mesh | null = null;
  CITY.root.traverse((ob) => {
    if (ob.name === 'SkyDome') sky = ob as THREE.Mesh;
  });
  assert.ok(sky, 'SkyDome present');
  const mat = (sky as unknown as THREE.Mesh).material as THREE.ShaderMaterial;
  assert.equal(mat.uniforms.uLightningOverride, CITY.uLightningOverride);
  assert.equal(mat.uniforms.uRealTime, CITY.uRealTime);
  assert.match(mat.fragmentShader, /uniform vec4 uLightningOverride; uniform float uRealTime;/);
  // main.ts: real wall-clock seconds reach the city every frame; boss events trigger the override.
  assert.match(MAIN_SRC, /this\.city\.setRealTime\(this\.wallTime\);\s*this\.city\.update\(this\.clock\.simTime, cam\.position\);/);
  assert.match(MAIN_SRC, /onSkyLightning: \(azimuth, durationS\) => \{\s*this\.city\.triggerLightningOverride\(Math\.PI \/ 2 - azimuth, durationS\);/);
});

// =============================================================================================
// 3. ViewModel streaks, indoor drying, grapple, spatial acoustics & Photo Mode
// =============================================================================================
test('12B-3 indoor query across 5 sectors: interior AABB → indoor; sealed rooms openness 0, a shattered pane / open door → 1', () => {
  const out: IndoorResult = { indoor: false, openness: 0, room: -1 };
  let rooms = 0;
  for (let s = 1; s <= SECTORS.length; s++) {
    const L = CITY.buildSector(s, 0);
    const sealed = { doorState: () => 'CLOSED', glassBroken: () => false };
    for (let i = 0; i < L.interiors.length; i++) {
      const a = L.interiors[i].aabb;
      const cx = (a.minX + a.maxX) / 2;
      const cy = Math.min(a.maxY - 0.05, a.minY + 1.6);
      const cz = (a.minZ + a.maxZ) / 2;
      queryIndoor(L.interiors, cx, cy, cz, sealed, out);
      assert.ok(out.indoor, `S${s} room ${i}: centre is indoor`);
      assert.equal(out.openness, 0);
      const iv = L.interiors[out.room];
      if (iv.glassIds.length > 0) {
        const g0 = iv.glassIds[0];
        queryIndoor(L.interiors, cx, cy, cz, { doorState: () => 'CLOSED', glassBroken: (g) => g === g0 }, out);
        assert.equal(out.openness, 1, 'shattered window opens the room');
      }
      if (iv.doorIds.length > 0) {
        const d0 = iv.doorIds[0];
        queryIndoor(L.interiors, cx, cy, cz, { doorState: (d) => (d === d0 ? 'BREACHED' : 'CLOSED'), glassBroken: () => false }, out);
        assert.equal(out.openness, 1, 'breached door opens the room');
      }
      rooms++;
    }
    queryIndoor(L.interiors, L.playerSpawn.x, L.playerSpawn.y + 1.7, L.playerSpawn.z, sealed, out);
    assert.equal(out.indoor, false, `S${s}: the street spawn is outdoors`);
  }
  assert.ok(rooms > 20, `${rooms} interiors checked`);
  // main.ts wiring: indoor drives the ViewModel frame, the acoustics and the lens rain drops; reset on title.
  assert.match(MAIN_SRC, /this\.equipment\.vmFrame\.indoor = this\.indoor;/);
  assert.match(MAIN_SRC, /this\.audio\.setIndoorAcoustics\(this\.indoor \? 1 : 0, this\.indoorOpenness\);/);
  assert.match(MAIN_SRC, /fx\.rainDrops = 0\.6 \* this\.viewModel\.wetAmount;/);
  assert.match(methodSrc(MAIN_SRC, '  private returnToTitle(): void {'), /this\.renderer\.postFx\.rainDrops = 0\.6;/);
});

test('12B-3 ViewModel drying ramp: indoors → 0 at 0.45/s, outdoors → 1 at 1.2/s; valid GLSL streaks gated by kWetMat × uWetAmount', () => {
  let w = 1;
  for (let i = 0; i < 60; i++) w = stepWetAmount(w, true, 1 / 60);
  assert.ok(Math.abs(w - (1 - 0.45)) < 1e-6, `1 s indoors: ${w}`);
  for (let i = 0; i < 180; i++) w = stepWetAmount(w, true, 1 / 60);
  assert.equal(w, 0, 'fully dry, clamped at 0');
  for (let i = 0; i < 30; i++) w = stepWetAmount(w, false, 1 / 60);
  assert.ok(Math.abs(w - 0.6) < 1e-6, `0.5 s outdoors: ${w}`);
  for (let i = 0; i < 60; i++) w = stepWetAmount(w, false, 1 / 60);
  assert.equal(w, 1, 'fully wet, clamped at 1');
  // GLSL ES 3.00: every literal smoothstep(a, b, x) has a < b (reversed edges are undefined behaviour).
  for (const m of KIT_SRC.matchAll(/smoothstep\(\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,/g)) {
    assert.ok(Number(m[1]) < Number(m[2]), `smoothstep(${m[1]}, ${m[2]}, …) edge0 < edge1`);
  }
  assert.match(KIT_SRC, /uWetAmount/);
  assert.match(KIT_SRC, /step\(0\.93, dh\)/);
  assert.match(KIT_SRC, /kWetMat/);
  assert.match(KIT_SRC, /varying float vLocalZ/);
  assert.match(KIT_SRC, /sin\(-vLocalZ \* 26\.0 - uWetTime \* 11\.0\)/, 'K-90 coil wave runs muzzle-ward');
});

test('12B-3 grapple: anchor ShockRing on latch + 0.25 s damped cable whip in drawRope (zero allocation)', () => {
  assert.equal(GRAPPLE_WHIP_S, 0.25);
  assert.equal(grappleWhipOffset(0, 0.5), 0, 'no whip once settled');
  assert.equal(grappleWhipOffset(-0.1, 0.5), 0);
  assert.ok(Math.abs(grappleWhipOffset(0.2, 0)) < 1e-12 && Math.abs(grappleWhipOffset(0.2, 1)) < 1e-9, 'endpoints pinned (hand / anchor)');
  const t = 0.25 - 0.03; // 30 ms after latch
  const want = 0.14 * Math.exp(-0.03 * 14) * Math.sin(0.03 * 52) * Math.sin(Math.PI * 0.5);
  assert.ok(Math.abs(grappleWhipOffset(t, 0.5) - want) < 1e-12, 'exact spec waveform');
  let peak = 0;
  for (let k = 0; k <= 250; k++) peak = Math.max(peak, Math.abs(grappleWhipOffset(0.25 - k / 1000, 0.5)));
  assert.ok(peak > 0.08 && peak <= 0.14, `visible whip, bounded by 0.14 m (${peak.toFixed(3)})`);
  assert.ok(Math.abs(grappleWhipOffset(0.01, 0.5)) < 0.14 * Math.exp(-0.24 * 14) + 1e-9, 'damped toward taut');
  // Latch: ShockRing next to the existing BURST.HOOK sparks; drawRope uses the whip with no allocation.
  const latch = EQUIP_SRC.slice(EQUIP_SRC.indexOf('BURST.HOOK') - 400, EQUIP_SRC.indexOf('BURST.HOOK') + 900);
  assert.match(latch, /spawnRing\(/);
  assert.match(latch, /whipT = GRAPPLE_WHIP_S/);
  const rope = methodSrc(EQUIP_SRC, '  private drawRope(');
  assert.match(rope, /grappleWhipOffset\(/);
  assert.doesNotMatch(rope, /new THREE\.|\.clone\(\)/, 'drawRope allocates nothing');
});

test('12B-4 interior acoustics targets: outdoors 22 kHz / 1.0, sealed room 1400 Hz / −6 dB + room send, shattered window 3600 Hz / 0.72', () => {
  const o: IndoorAcousticTargets = { cutoffHz: 0, gain: 0, roomSend: 0 };
  const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
  indoorAcousticTargets(0, 0, o);
  assert.ok(near(o.cutoffHz, 22000) && near(o.gain, 1) && near(o.roomSend, 0), JSON.stringify(o));
  indoorAcousticTargets(1, 0, o);
  assert.ok(near(o.cutoffHz, 1400), `sealed cutoff ${o.cutoffHz}`);
  assert.ok(near(o.gain, 0.5));
  assert.ok(Math.abs(20 * Math.log10(o.gain) + 6) < 0.1, '−6 dB');
  assert.ok(near(o.roomSend, 0.24));
  indoorAcousticTargets(1, 1, o);
  assert.ok(near(o.cutoffHz, 3600), `open cutoff ${o.cutoffHz}`);
  assert.ok(near(o.gain, 0.72));
  assert.ok(o.roomSend > 0 && o.roomSend <= 0.24);
  // Monotone in between (log cutoff).
  let prev = 0;
  for (let k = 0; k <= 10; k++) {
    indoorAcousticTargets(1 - k / 10, 0, o);
    assert.ok(o.cutoffHz >= prev - 1e-6, 'cutoff opens as the camera leaves the room');
    prev = o.cutoffHz;
  }
});

test('12B-4 Photo Mode: state machine, frozen sim / live real time, 5 exact filters, clamps, sync capture, exact camera restore', () => {
  assert.match(MAIN_SRC, /type AppState = [^;]*'PHOTO'/);
  const setState = methodSrc(MAIN_SRC, '  private setState(s: AppState): void {');
  assert.match(setState, /this\.audio\.setPaused\(s === 'PAUSED' \|\| s === 'RESULT' \|\| s === 'TITLE' \|\| s === 'PHOTO'\)/);
  assert.match(setState, /this\.hud\.setVisible\(s !== 'TITLE' && s !== 'PHOTO'\)/);
  assert.match(setState, /this\.viewModel\.root\.visible = s !== 'TITLE' && s !== 'PHOTO'/);
  // tick: explicit PHOTO branch before the gameplay camera branch; no updateCamera / updateHud inside it.
  const tick = methodSrc(MAIN_SRC, '  private tick(realDt: number): void {');
  const b0 = tick.indexOf("} else if (this.state === 'PHOTO') {");
  assert.ok(b0 > 0, 'PHOTO tick branch');
  const branch = tick.slice(b0, tick.indexOf('} else {', b0));
  assert.match(branch, /this\.updatePhotoCamera\(realDt, cam\)/);
  assert.doesNotMatch(branch, /updateCamera\(|updateHud\(/);
  // simDt is frozen outside PLAYING / TITLE, so PHOTO keeps simTime still.
  assert.match(tick, /const simDt = this\.state === 'PLAYING' \|\| this\.state === 'TITLE' \? this\.clock\.advance\(realDt\) : 0;/);
  // Exactly the 5 live ScreenFilterIds, in key order 1–5.
  assert.match(MAIN_SRC, /const PHOTO_FILTERS: readonly ScreenFilterId\[\] = \['CYBER_NOIR', 'NEON_OVERDRIVE', 'COLD_STEEL', 'AMBER_DUST', 'RAW'\];/);
  assert.deepEqual(SCREEN_FILTERS.map((f) => f.id).sort(), ['AMBER_DUST', 'COLD_STEEL', 'CYBER_NOIR', 'NEON_OVERDRIVE', 'RAW']);
  // Free-cam clamps: x / z within ±LEVEL.HALF_EXTENT_M, y in [0.6, 110].
  assert.equal(LEVEL.HALF_EXTENT_M, 90);
  assert.match(MAIN_SRC, /Y_MIN: 0\.6, Y_MAX: 110/);
  const cam = methodSrc(MAIN_SRC, '  private updatePhotoCamera(');
  assert.match(cam, /clamp\(cam\.position\.x, -H, H\), clamp\(cam\.position\.y, PHOTO\.Y_MIN, PHOTO\.Y_MAX\), clamp\(cam\.position\.z, -H, H\)/);
  assert.doesNotMatch(cam, /new THREE\.|\.clone\(\)/, 'free cam allocates nothing per frame');
  // Synchronous capture: render() immediately before toDataURL().
  const cap = methodSrc(MAIN_SRC, '  private capturePhoto(): void {');
  assert.ok(cap.indexOf('this.renderer.render();') >= 0 && cap.indexOf('this.renderer.render();') < cap.indexOf("toDataURL('image/png')"));
  // Enter saves / exit restores the exact player camera (position, quaternion, fov) and returns to PAUSED.
  const enter = methodSrc(MAIN_SRC, '  private enterPhotoMode(): void {');
  assert.match(enter, /ph\.savedPos\.copy\(cam\.position\);\s*ph\.savedQuat\.copy\(cam\.quaternion\);\s*ph\.savedFov = cam\.fov;/);
  const exit = methodSrc(MAIN_SRC, '  private exitPhotoMode(): void {');
  assert.match(exit, /cam\.position\.copy\(ph\.savedPos\);\s*cam\.quaternion\.copy\(ph\.savedQuat\);\s*this\.renderer\.setFov\(ph\.savedFov\);/);
  assert.match(exit, /this\.setState\('PAUSED'\)/);
  // Controls: [P] from PAUSED, Esc / [P] out, [L] real-time lightning, canvas drag (no pointer lock).
  assert.match(MAIN_SRC, /this\.state === 'PAUSED' && e\.code === 'KeyP'/);
  assert.match(MAIN_SRC, /case 'KeyL':\s*\/\/[^\n]*\n\s*this\.city\.triggerLightningOverride\(/);
  const bind = methodSrc(MAIN_SRC, '  private bindPhotoMode(): void {');
  assert.doesNotMatch(bind, /requestPointerLock/);
  assert.match(bind, /setPointerCapture/);
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /id="pause-photo"/);
  assert.match(html, /id="photo-strip"/);
  assert.doesNotMatch(html.slice(html.indexOf('<div id="photo">'), html.indexOf('<div id="settings"')), /[぀-ヿ一-鿿]/, 'English-only Photo UI');
});

test('12B CityBuilder diff stays inside the SkyDome lightning override (12A systems untouched)', () => {
  assert.match(CITY_SRC, /'strand-road-v16'/);
  assert.match(CITY_SRC, /INTENSITY: 2\.0,/);
  assert.match(CITY_SRC, /export function megaRibbonMask\(/);
});
