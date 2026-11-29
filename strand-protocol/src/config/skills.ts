/**
 * STRAND // PROTOCOL — Roguelite data: 15 technical skills, 5-sector structure,
 * endless-loop scaling, rank criteria and hardcore challenge modifiers (§8).
 * Also the pure progression logic built on that data: skill rolls, the derived FLOW / skill / modifier numbers
 * handed to the player, equipment and enemy systems, run-rank evaluation, energy-colour unlocks and the
 * persistent save schema (`localStorage` key strand_protocol_save_v1).
 */
import { INPUT, PLAYER, type FlowRankDef } from './constants';

// ---------------------------------------------------------------------------
// §8.1 Sector structure
// ---------------------------------------------------------------------------
export type EnemyKind = 'ENFORCER' | 'AEGIS' | 'VEIL' | 'PHANTOM' | 'DRONE' | 'VALKYRIE';

export interface SectorWave {
  readonly count: number;
}

/** District layout family: street grid (Sectors 1–4) or central scramble with a ring of supertalls (Sector 5). */
export type DistrictLayout = 'GRID' | 'RING';

/** 10B-3 skyline-defining cyber megastructures (Type A towers, merged into the existing G.* buckets). */
export type MegaStructureKind = 'X_TRUSS_TOWER' | 'CYLINDER_RING_TOWER' | 'TWIN_ARCH_GATE' | 'SLANT_CORP_TOWER';
export const MEGA_STRUCTURE_KINDS: readonly MegaStructureKind[] = ['X_TRUSS_TOWER', 'CYLINDER_RING_TOWER', 'TWIN_ARCH_GATE', 'SLANT_CORP_TOWER'];

/**
 * 10B-4 per-sector architectural & colour identity: district name, neon palette (lamps, vending, crowns, terraces,
 * megastructure neon, Mega-Billboard mist), megastructure quotas, minimum massing counts, archetype shares and
 * Mega-Billboard density / preferred ad cells.
 */
export interface SectorIdentity {
  readonly name: string;
  readonly palette: readonly number[];
  readonly megastructures: Readonly<Partial<Record<MegaStructureKind, number>>>;
  /** Minimum counts of the 9A base massings (topped up where eligible lots exist). */
  readonly minMassings: Readonly<Partial<Record<'L_SHAPE' | 'PODIUM_OFFSET' | 'STEPPED_SETBACK' | 'GALLERY_DANCHI' | 'PENCIL_TOWER', number>>>;
  /** A / B / C / D archetype shares (default ARCHETYPE.SHARES). */
  readonly archShares?: readonly number[];
  /** Mega-Billboard density 0..1 (avenue screens, L-corner wraps, monolith blades). */
  readonly billboardDensity: number;
  /** Preferred Mega-Billboard atlas cells (0–7) for this district. */
  readonly adCells: readonly number[];
}

export interface SectorDef {
  /** 10B-4 district identity. */
  readonly identity: SectorIdentity;
  readonly index: number;
  readonly name: string;
  readonly subtitle: string;
  readonly layout: DistrictLayout;
  /** 10B-1: MINIMUM number of towers (every valid ≥ 10 × 10 m lot is built; at most one becomes a covered market). */
  readonly buildingCount: number;
  /** Building height band (m) inside 16 … 95 m. */
  readonly heightMin: number;
  readonly heightMax: number;
  /** Elevated expressways (Y = 9.5 m). */
  readonly highways: number;
  /** Two expressways crossing at grade (Sector 3). */
  readonly highwayCrossing: boolean;
  /** Ring expressway around the central plaza (Sector 5). */
  readonly highwayRing: boolean;
  /** Ground-connected on-ramps (one per expressway system). */
  readonly onRamps: number;
  /** Canal through (or around) the district. */
  readonly canal: 'NONE' | 'THROUGH' | 'OUTER_RING';
  /** Neon truss bridges over the canal. */
  readonly bridges: number;
  /** Narrow wall-run alleys between towers (Sector 3). */
  readonly narrowAlleys: boolean;
  /** Mid-level (Layer 2) sky-bridges between towers. */
  readonly skyBridges: number;
  /** Dense low-rise neon sign street (Sector 4). */
  readonly denseNeon: boolean;
  /** Central scramble crossing plaza (Sector 5). */
  readonly scramblePlaza: boolean;
  /** Parked cyber-cars on streets / expressways (25–45). */
  readonly parkedCars: number;
  readonly waves: readonly SectorWave[];
  /** Total enemy composition (excluding boss summons). */
  readonly roster: Readonly<Partial<Record<EnemyKind, number>>>;
  /** Boss phase-2 summons (sector 5). */
  readonly bossSummons?: Readonly<Partial<Record<EnemyKind, number>>>;
  readonly reward: 'SKILL' | 'RUN_COMPLETE';
}

export const SECTORS: readonly SectorDef[] = [
  {
    identity: {
      name: 'NEON DOWNTOWN', palette: [0x00f0ff, 0xff2bd6, 0xffa21f],
      megastructures: { TWIN_ARCH_GATE: 1 }, minMassings: { L_SHAPE: 1, PODIUM_OFFSET: 2, GALLERY_DANCHI: 2 },
      billboardDensity: 1.0, adCells: [0, 1, 5, 6, 3],
    },
    index: 1, name: 'SECTOR 01', subtitle: 'MAIN AVENUE // EXPRESSWAY ENTRANCE',
    layout: 'GRID', buildingCount: 14, heightMin: 18, heightMax: 65,
    highways: 1, highwayCrossing: false, highwayRing: false, onRamps: 1,
    canal: 'NONE', bridges: 0, narrowAlleys: false, skyBridges: 2, denseNeon: false, scramblePlaza: false,
    parkedCars: 28,
    // 8A-5: unified initial patrol deployment (no mid-fight wave pop-in in Sectors 1–4).
    waves: [{ count: 9 }],
    roster: { ENFORCER: 7, VEIL: 2 },
    reward: 'SKILL',
  },
  {
    identity: {
      name: 'KOWLOON CANAL', palette: [0xffb347, 0x19e6c1, 0xff6f5e],
      megastructures: {}, minMassings: { GALLERY_DANCHI: 4, L_SHAPE: 2 },
      archShares: [0.2, 0.4, 0.2, 0.2], billboardDensity: 0.55, adCells: [6, 3, 0, 2],
    },
    index: 2, name: 'SECTOR 02', subtitle: 'CANAL // TRUSS BRIDGE QUARTER',
    layout: 'GRID', buildingCount: 16, heightMin: 18, heightMax: 75,
    highways: 1, highwayCrossing: false, highwayRing: false, onRamps: 1,
    canal: 'THROUGH', bridges: 2, narrowAlleys: false, skyBridges: 2, denseNeon: false, scramblePlaza: false,
    parkedCars: 32,
    waves: [{ count: 13 }],
    roster: { ENFORCER: 5, AEGIS: 3, VEIL: 2, DRONE: 3 },
    reward: 'SKILL',
  },
  {
    identity: {
      name: 'INDUSTRIAL INTERCHANGE', palette: [0xff1f3d, 0xff7a00, 0x9fc3dc],
      megastructures: { X_TRUSS_TOWER: 3 }, minMassings: { PENCIL_TOWER: 5 },
      billboardDensity: 0.6, adCells: [2, 4, 7, 1],
    },
    index: 3, name: 'SECTOR 03', subtitle: 'EXPRESSWAY INTERCHANGE // HIGH-RISE ALLEYS',
    layout: 'GRID', buildingCount: 18, heightMin: 22, heightMax: 85,
    highways: 2, highwayCrossing: true, highwayRing: false, onRamps: 2,
    canal: 'NONE', bridges: 0, narrowAlleys: true, skyBridges: 6, denseNeon: false, scramblePlaza: false,
    parkedCars: 36,
    waves: [{ count: 14 }],
    roster: { ENFORCER: 4, AEGIS: 3, VEIL: 3, PHANTOM: 2, DRONE: 2 },
    reward: 'SKILL',
  },
  {
    identity: {
      name: 'MEGA-PLAZA OVERDRIVE', palette: [0x00f0ff, 0xff2bd6, 0xb6ff2e, 0xffa21f, 0xb44bff],
      megastructures: { CYLINDER_RING_TOWER: 2, TWIN_ARCH_GATE: 1 }, minMassings: { STEPPED_SETBACK: 3 },
      billboardDensity: 1.0, adCells: [0, 1, 2, 3, 5, 6, 7],
    },
    index: 4, name: 'SECTOR 04', subtitle: 'NEON CANAL DISTRICT // TWIN EXPRESSWAYS',
    layout: 'GRID', buildingCount: 22, heightMin: 24, heightMax: 95,
    highways: 2, highwayCrossing: false, highwayRing: false, onRamps: 2,
    canal: 'THROUGH', bridges: 3, narrowAlleys: false, skyBridges: 3, denseNeon: true, scramblePlaza: false,
    parkedCars: 42,
    waves: [{ count: 14 }],
    roster: { ENFORCER: 3, AEGIS: 3, VEIL: 3, PHANTOM: 3, DRONE: 2 },
    reward: 'SKILL',
  },
  {
    // Spec gives no car count for Sector 5; 34 sits inside the 25–45 global band.
    identity: {
      name: 'VALKYRIE CITADEL', palette: [0xff1f3d, 0xf2f6ff, 0x5b4bff],
      megastructures: { SLANT_CORP_TOWER: 4, X_TRUSS_TOWER: 3 }, minMassings: {},
      archShares: [0.5, 0.2, 0.15, 0.15], billboardDensity: 0.8, adCells: [4, 7, 5, 1],
    },
    index: 5, name: 'SECTOR 05', subtitle: 'CENTRAL SCRAMBLE // VALKYRIE-09',
    layout: 'RING', buildingCount: 16, heightMin: 30, heightMax: 95,
    highways: 1, highwayCrossing: false, highwayRing: true, onRamps: 1,
    canal: 'OUTER_RING', bridges: 4, narrowAlleys: false, skyBridges: 4, denseNeon: false, scramblePlaza: true,
    parkedCars: 34,
    waves: [{ count: 1 }],
    roster: { VALKYRIE: 1 },
    bossSummons: { DRONE: 3, VEIL: 2 },
    reward: 'RUN_COMPLETE',
  },
];

/** Endless Protocol scaling per loop (Loop 2+). */
export const ENDLESS = {
  ENEMY_HP_PER_LOOP: 0.25,
  LOCK_TIME_REDUCTION_PER_LOOP: 0.08,
  LOCK_TIME_FLOOR_MS: 140,
  SPAWN_COUNT_PER_LOOP: 0.2,
} as const;

// ---------------------------------------------------------------------------
// §8.2 Technical roguelite skills (max Lv.3 each)
// ---------------------------------------------------------------------------
export type SkillId =
  | 'SK_01' | 'SK_02' | 'SK_03' | 'SK_04' | 'SK_05'
  | 'SK_06' | 'SK_07' | 'SK_08' | 'SK_09' | 'SK_10'
  | 'SK_11' | 'SK_12' | 'SK_13' | 'SK_14' | 'SK_15';

export type SkillCategory = '切替連携' | '立体機動' | '武器特化' | '精密射撃' | 'バレットタイム' | '見切り回避' | '非交戦回復' | 'ハイリスク' | 'ステルス';

export interface SkillDef {
  readonly id: SkillId;
  readonly name: string;
  readonly nameEn: string;
  readonly category: SkillCategory;
  readonly trigger: string;
  /** Human-readable per-level effect text (Lv.1 / Lv.2 / Lv.3). */
  readonly levelText: readonly [string, string, string];
  /** Primary numeric parameter per level. */
  readonly values: readonly [number, number, number];
  /** Optional secondary numeric parameter per level. */
  readonly values2?: readonly [number, number, number];
}

export const SKILL_MAX_LEVEL = 3;

export const SKILLS: readonly SkillDef[] = [
  {
    id: 'SK_01', name: 'クイック・ドロウ', nameEn: 'QUICK DRAW', category: '切替連携',
    trigger: '銃⇄ワイヤー切替時',
    levelText: ['切替所要時間 -22%', '切替所要時間 -38%', '切替所要時間 -50%'],
    values: [0.22, 0.38, 0.5],
  },
  {
    id: 'SK_02', name: 'モメンタム・チャンバー', nameEn: 'MOMENTUM CHAMBER', category: '切替連携',
    trigger: 'ワイヤー解除（または切替）後 1.8s 以内',
    levelText: ['最初の2発に貫通＋弾速 +35%', '最初の3発に貫通＋弾速 +35%', '最初の4発に貫通＋弾速 +35%'],
    values: [2, 3, 4],
    values2: [0.35, 0.35, 0.35],
  },
  {
    id: 'SK_03', name: 'スイング・リローダー', nameEn: 'SWING RELOADER', category: '切替連携',
    trigger: 'ワイヤーぶら下がり中に銃へ切替えた瞬間',
    levelText: ['マガジン即時 +40% 補充（スナイパーは 1/1）', 'マガジン即時 +70% 補充（スナイパーは 1/1）', 'マガジン即時 +100% 補充'],
    values: [0.4, 0.7, 1.0],
  },
  {
    id: 'SK_04', name: 'ウォール・オーバークロック', nameEn: 'WALL OVERCLOCK', category: '立体機動',
    trigger: 'ウォールラン中のヘッドショット命中',
    levelText: ['BTゲージ +15% ＆ 即時リロード', 'BTゲージ +25% ＆ 即時リロード', 'BTゲージ +35% ＆ 即時リロード'],
    values: [15, 25, 35],
  },
  {
    id: 'SK_05', name: 'キネティック・ブーツ', nameEn: 'KINETIC BOOTS', category: '立体機動',
    trigger: '壁蹴り / スライドジャンプ時',
    levelText: ['初速 +12% / 壁走り +0.4s', '初速 +22% / 壁走り +0.8s', '初速 +32% / 壁走り +1.2s'],
    values: [0.12, 0.22, 0.32],
    values2: [0.4, 0.8, 1.2],
  },
  {
    id: 'SK_06', name: 'グラップル・コンデンサ', nameEn: 'GRAPPLE CONDENSER', category: '立体機動',
    trigger: 'ワイヤーで敵に直接フック命中時',
    levelText: ['スタン 1.1s ＆ ワイヤーCD即リセット', 'スタン 1.6s ＆ ワイヤーCD即リセット', 'スタン 2.2s ＆ ワイヤーCD即リセット'],
    values: [1.1, 1.6, 2.2],
  },
  {
    // 8A-4: values = crouch move speed bonus, values2 = enemy alert-gauge fill multiplier (−35 / −48 / −60 %).
    id: 'SK_07', name: 'シャドウ・ステップ', nameEn: 'SHADOW STEP', category: 'ステルス',
    trigger: 'しゃがみ移動中 ＆ 敵の警戒検知',
    levelText: ['しゃがみ速度 +35% ＆ 敵警戒ゲージ上昇 -35%', 'しゃがみ速度 +50% ＆ 敵警戒ゲージ上昇 -48%', 'しゃがみ速度 +65% ＆ 敵警戒ゲージ上昇 -60%'],
    values: [0.35, 0.5, 0.65],
    values2: [0.65, 0.52, 0.4],
  },
  {
    id: 'SK_08', name: 'サーマル・ヘッドハンター', nameEn: 'THERMAL HEADHUNTER', category: '精密射撃',
    trigger: 'レールピストルでのヘッドショットキル時',
    levelText: ['半径 4.5m 電磁ショック (65dmg＋予測線キャンセル)', '半径 6.0m 電磁ショック (65dmg＋予測線キャンセル)', '半径 7.5m 電磁ショック (65dmg＋予測線キャンセル)'],
    values: [4.5, 6.0, 7.5],
    values2: [65, 65, 65],
  },
  {
    // 8A-4: pistol or sniper vs Aegis shields / VALKYRIE wing emitters; a break refills the active gun to full.
    id: 'SK_09', name: 'シールド・ピアサー', nameEn: 'SHIELD PIERCER', category: '武器特化',
    trigger: 'ピストル／スナイパーでイージス盾またはボス翼へ命中時',
    levelText: ['盾・翼ダメージ +60% ＆ 破壊時に即時フル装填', '盾・翼ダメージ +90% ＆ 破壊時に即時フル装填', '盾・翼ダメージ +120% ＆ 破壊時に即時フル装填'],
    values: [0.6, 0.9, 1.2],
  },
  {
    id: 'SK_10', name: 'クロノ・エクステンダー', nameEn: 'CHRONO EXTENDER', category: 'バレットタイム',
    trigger: 'バレットタイム発動中',
    levelText: ['消費速度 -18%', '消費速度 -32%', '消費速度 -44%'],
    values: [0.18, 0.32, 0.44],
  },
  {
    id: 'SK_11', name: 'ゼロ・タイム・ボーナス', nameEn: 'ZERO-TIME BONUS', category: 'バレットタイム',
    trigger: 'バレットタイム中の連続キル（1回の発動内）',
    levelText: ['2体目以降キルで解除時 +6 m/s (2.0s)', '2体目以降キルで解除時 +9 m/s (2.0s)', '2体目以降キルで解除時 +12 m/s (2.0s)'],
    values: [6, 9, 12],
    values2: [2.0, 2.0, 2.0],
  },
  {
    id: 'SK_12', name: 'ファントム・グレイズ', nameEn: 'PHANTOM GRAZE', category: '見切り回避',
    trigger: '敵予測線の見切り回避（GRAZE）成立時',
    levelText: ['BTゲージ +10% ＆ 周囲敵弾 0.6s 半減速', 'BTゲージ +18% ＆ 周囲敵弾 0.6s 半減速', 'BTゲージ +26% ＆ 周囲敵弾 0.6s 半減速'],
    values: [10, 18, 26],
    values2: [0.6, 0.6, 0.6],
  },
  {
    id: 'SK_13', name: 'ステルス・プロトコル', nameEn: 'STEALTH PROTOCOL', category: '非交戦回復',
    trigger: '非交戦リジェネ（撃たず・撃たれず）待機',
    levelText: ['リジェネ待機 3.0s → 2.5s', 'リジェネ待機 3.0s → 2.1s', 'リジェネ待機 3.0s → 1.7s'],
    values: [2500, 2100, 1700],
  },
  {
    id: 'SK_14', name: 'アドレナリン・サージ', nameEn: 'ADRENALINE SURGE', category: 'ハイリスク',
    trigger: 'プレイヤーHP <= 45（瀕死状態）の間',
    levelText: ['移動 +15% / 切替・リロード +30%', '移動 +22% / 切替・リロード +45%', '移動 +30% / 切替・リロード +60%'],
    values: [0.15, 0.22, 0.3],
    values2: [0.3, 0.45, 0.6],
  },
  {
    id: 'SK_15', name: 'ヘッドショット・リコシェ', nameEn: 'HEADSHOT RICOCHET', category: '精密射撃',
    trigger: '空中でのヘッドショットキル時',
    levelText: ['最寄り敵 (18m内) へ跳弾 1発 (55dmg)', '最寄り敵 (18m内) へ跳弾 2発 (55dmg)', '最寄り敵 (18m内) へ跳弾 3発 (55dmg)'],
    values: [1, 2, 3],
    values2: [55, 55, 55],
  },
];

export const SKILL_CONSTANTS = {
  MOMENTUM_WINDOW_S: 1.8,
  GRAPPLE_BASE_STUN_S: 0.4,
  RICOCHET_RANGE_M: 18,
  CHOICES_PER_CLEAR: 3,
} as const;

// ---------------------------------------------------------------------------
// §8.3 Rank criteria & challenge modifiers
// ---------------------------------------------------------------------------
export const RUN_RANK = {
  S_PLUS: { maxDeaths: 0, maxTimeS: 330, minHeadshotRate: 0.45 },
  S: { maxDeaths: 1, maxTimeS: 420, minAvgFlowRankIndex: 3 },
  /** A / B / C from clear time, deaths and the run's FLOW score (the spec leaves these thresholds open). */
  A: { maxDeaths: 3, maxTimeS: 600, minFlowScore: 15000 },
  B: { maxDeaths: 6, maxTimeS: 900, minFlowScore: 7000 },
} as const;

export type ModifierId = 'ONE_SHOT_PROTOCOL' | 'NO_BULLET_TIME' | 'HYPER_SPEED';
export interface ModifierDef {
  readonly id: ModifierId;
  readonly label: string;
  readonly description: string;
  readonly scoreMultiplier: number;
}
export const MODIFIERS: readonly ModifierDef[] = [
  { id: 'ONE_SHOT_PROTOCOL', label: 'ONE-SHOT PROTOCOL', description: 'プレイヤーHP 1（全被弾即死）', scoreMultiplier: 1.5 },
  { id: 'NO_BULLET_TIME', label: 'NO BULLET TIME', description: 'バレットタイム封印', scoreMultiplier: 1.6 },
  { id: 'HYPER_SPEED', label: 'HYPER SPEED', description: '予測線ロック時間 -25% ＆ プレイヤー速度上限 +20%', scoreMultiplier: 1.4 },
];
export const HYPER_SPEED_LOCK_REDUCTION = 0.25;
export const HYPER_SPEED_SPEED_BONUS = 0.2;
export const ONE_SHOT_HP = 1;

/** Unlockable weapon energy colors (persisted). Unlock conditions are not given by the spec; see `unlock`. */
export type EnergyColorId = 'CYAN' | 'CRIMSON' | 'GOLD' | 'VIOLET' | 'WHITE';
export const ENERGY_COLORS: readonly { readonly id: EnergyColorId; readonly label: string; readonly hex: number; readonly unlock: string }[] = [
  { id: 'CYAN', label: 'シアン', hex: 0x38f8ff, unlock: 'DEFAULT' },
  { id: 'CRIMSON', label: 'クリムゾン', hex: 0xff1e42, unlock: 'CLEAR SECTOR 05' },
  { id: 'GOLD', label: 'ゴールド', hex: 0xffb800, unlock: 'RANK S OR BETTER' },
  { id: 'VIOLET', label: 'バイオレット', hex: 0xb44bff, unlock: '250 TOTAL HEADSHOTS' },
  { id: 'WHITE', label: 'ピュアホワイト', hex: 0xffffff, unlock: 'RANK S+' },
];
export const VIOLET_HEADSHOTS = 250;

// ---------------------------------------------------------------------------
// Skill loadout (levels 0..3) and the 3-choice roll
// ---------------------------------------------------------------------------
export type SkillLevels = Record<SkillId, number>;

export function emptySkillLevels(): SkillLevels {
  const out = {} as SkillLevels;
  for (const s of SKILLS) out[s.id] = 0;
  return out;
}

export const SKILL_BY_ID: Readonly<Record<SkillId, SkillDef>> = Object.fromEntries(SKILLS.map((s) => [s.id, s])) as Record<SkillId, SkillDef>;

/** Primary value at the current level (0 when not owned). */
export function skillValue(levels: SkillLevels, id: SkillId): number {
  const l = levels[id];
  return l > 0 ? SKILL_BY_ID[id].values[l - 1] : 0;
}

/** Secondary value at the current level (0 when not owned). */
export function skillValue2(levels: SkillLevels, id: SkillId): number {
  const l = levels[id];
  const v = SKILL_BY_ID[id].values2;
  return l > 0 && v ? v[l - 1] : 0;
}

/** Up to 3 distinct skills that are not yet at Lv.3 (uniform pick). */
export function rollSkillChoices(levels: SkillLevels, rng: () => number, count: number = SKILL_CONSTANTS.CHOICES_PER_CLEAR): SkillDef[] {
  const pool = SKILLS.filter((s) => levels[s.id] < SKILL_MAX_LEVEL);
  const out: SkillDef[] = [];
  while (out.length < count && pool.length > 0) out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
  return out;
}

// ---------------------------------------------------------------------------
// Derived modifiers: FLOW rank × skills × challenge modifiers → numbers for the gameplay systems
// ---------------------------------------------------------------------------
export interface DerivedModifiers {
  // Equipment
  switchTimeMultiplier: number;
  reloadTimeMultiplier: number;
  swingReloadFraction: number;
  // Player
  /** SK_07: crouch move speed bonus (fraction). */
  crouchSpeedBonus: number;
  maxSpeedBonus: number;
  wallKickHeightBonus: number;
  kickBoostBonus: number;
  wallRunTimeBonusS: number;
  btDrainReduction: number;
  regenDelayMs: number;
  criticalMoveBonus: number;
  bulletTimeDisabled: boolean;
  // Enemies / combat
  grappleStunS: number;
  btKillRecoveryBonus: number;
  /** SK_09: pistol / sniper damage bonus vs shields and boss wings (fraction). */
  shieldPartBonus: number;
  /** SK_07: multiplier on every enemy alert-gauge fill (vision + proximity), 1 = none. */
  alertFillMultiplier: number;
  grazeBtBonus: number;
  lockTimeReduction: number;
}

export function createDerivedModifiers(): DerivedModifiers {
  return {
    switchTimeMultiplier: 1,
    reloadTimeMultiplier: 1,
    swingReloadFraction: 0,
    crouchSpeedBonus: 0,
    maxSpeedBonus: 0,
    wallKickHeightBonus: 0,
    kickBoostBonus: 0,
    wallRunTimeBonusS: 0,
    btDrainReduction: 0,
    regenDelayMs: PLAYER.REGEN_DELAY_MS,
    criticalMoveBonus: 0,
    bulletTimeDisabled: false,
    grappleStunS: SKILL_CONSTANTS.GRAPPLE_BASE_STUN_S,
    btKillRecoveryBonus: 0,
    shieldPartBonus: 0,
    alertFillMultiplier: 1,
    grazeBtBonus: 0,
    lockTimeReduction: 0,
  };
}

/**
 * Combines the FLOW rank bonuses (§2.4), skill levels (§8.2) and challenge modifiers (§8.3) into `out`.
 * Reductions stack multiplicatively; SK_14's +30 / 45 / 60 % switch & reload speed applies only while critical.
 */
export function deriveModifiers(levels: SkillLevels, flow: FlowRankDef, critical: boolean, mods: ReadonlySet<ModifierId>, out: DerivedModifiers): DerivedModifiers {
  const surge = critical ? 1 + skillValue2(levels, 'SK_14') : 1;
  out.switchTimeMultiplier = ((1 - flow.switchReduction) * (1 - skillValue(levels, 'SK_01'))) / surge;
  out.reloadTimeMultiplier = (1 - flow.reloadReduction) / surge;
  out.crouchSpeedBonus = skillValue(levels, 'SK_07');
  out.alertFillMultiplier = levels.SK_07 > 0 ? skillValue2(levels, 'SK_07') : 1;
  out.swingReloadFraction = skillValue(levels, 'SK_03');
  out.maxSpeedBonus = (1 + flow.maxSpeedBonus) * (1 + (mods.has('HYPER_SPEED') ? HYPER_SPEED_SPEED_BONUS : 0)) - 1;
  out.wallKickHeightBonus = flow.wallKickHeightBonus;
  out.kickBoostBonus = skillValue(levels, 'SK_05');
  out.wallRunTimeBonusS = skillValue2(levels, 'SK_05');
  out.btDrainReduction = skillValue(levels, 'SK_10');
  out.regenDelayMs = levels.SK_13 > 0 ? skillValue(levels, 'SK_13') : PLAYER.REGEN_DELAY_MS;
  out.criticalMoveBonus = skillValue(levels, 'SK_14');
  out.bulletTimeDisabled = mods.has('NO_BULLET_TIME');
  out.grappleStunS = levels.SK_06 > 0 ? skillValue(levels, 'SK_06') : SKILL_CONSTANTS.GRAPPLE_BASE_STUN_S;
  out.btKillRecoveryBonus = flow.btKillRecoveryBonus;
  out.shieldPartBonus = skillValue(levels, 'SK_09');
  out.grazeBtBonus = skillValue(levels, 'SK_12');
  out.lockTimeReduction = mods.has('HYPER_SPEED') ? HYPER_SPEED_LOCK_REDUCTION : 0;
  return out;
}

/** Product of the active challenge modifiers' score multipliers. */
export function modifierScoreMultiplier(mods: ReadonlySet<ModifierId>): number {
  let k = 1;
  for (const m of MODIFIERS) if (mods.has(m.id)) k *= m.scoreMultiplier;
  return k;
}

// ---------------------------------------------------------------------------
// Run statistics & rank (§8.3)
// ---------------------------------------------------------------------------
export type RunRankId = 'S+' | 'S' | 'A' | 'B' | 'C';

export interface RunStats {
  loop: number;
  timeS: number;
  deaths: number;
  kills: number;
  headshotKills: number;
  /** FLOW points earned this loop (before decay) × challenge multiplier. */
  flowScore: number;
  peakFlowPoints: number;
  /** Seconds spent at each FLOW rank (D … SSS) — time-weighted average rank. */
  readonly rankTime: Float64Array;
  grazes: number;
}

export function createRunStats(loop: number): RunStats {
  return { loop, timeS: 0, deaths: 0, kills: 0, headshotKills: 0, flowScore: 0, peakFlowPoints: 0, rankTime: new Float64Array(7), grazes: 0 };
}

export function headshotRate(s: RunStats): number {
  return s.kills > 0 ? s.headshotKills / s.kills : 0;
}

export function averageFlowRankIndex(s: RunStats): number {
  let t = 0;
  let w = 0;
  for (let i = 0; i < s.rankTime.length; i++) {
    t += s.rankTime[i];
    w += s.rankTime[i] * i;
  }
  return t > 0 ? w / t : 0;
}

export function computeRunRank(s: RunStats): RunRankId {
  const R = RUN_RANK;
  if (s.deaths <= R.S_PLUS.maxDeaths && s.timeS <= R.S_PLUS.maxTimeS && headshotRate(s) >= R.S_PLUS.minHeadshotRate) return 'S+';
  if (s.deaths <= R.S.maxDeaths && s.timeS <= R.S.maxTimeS && averageFlowRankIndex(s) >= R.S.minAvgFlowRankIndex) return 'S';
  if (s.deaths <= R.A.maxDeaths && s.timeS <= R.A.maxTimeS && s.flowScore >= R.A.minFlowScore) return 'A';
  if (s.deaths <= R.B.maxDeaths && s.timeS <= R.B.maxTimeS && s.flowScore >= R.B.minFlowScore) return 'B';
  return 'C';
}

const RANK_ORDER: readonly RunRankId[] = ['C', 'B', 'A', 'S', 'S+'];
export function rankAtLeast(r: RunRankId, min: RunRankId): boolean {
  return RANK_ORDER.indexOf(r) >= RANK_ORDER.indexOf(min);
}

// ---------------------------------------------------------------------------
// Persistent save (§8.3: best time, best FLOW score, max loop, total HS, unlocked energy colours)
// ---------------------------------------------------------------------------
/** 10A-4 selectable full-screen atmospheric grades (zero extra draw calls, inside KineticPostFX). */
export type ScreenFilterId = 'CYBER_NOIR' | 'NEON_OVERDRIVE' | 'COLD_STEEL' | 'AMBER_DUST' | 'RAW';
export const SCREEN_FILTERS: readonly { readonly id: ScreenFilterId; readonly label: string }[] = [
  { id: 'CYBER_NOIR', label: 'CYBER NOIR' },
  { id: 'NEON_OVERDRIVE', label: 'OVERDRIVE' },
  { id: 'COLD_STEEL', label: 'COLD STEEL' },
  { id: 'AMBER_DUST', label: 'AMBER DUST' },
  { id: 'RAW', label: 'RAW' },
];
const SCREEN_FILTER_IDS: readonly ScreenFilterId[] = SCREEN_FILTERS.map((f) => f.id);

export interface SaveSettings {
  sensitivity: number;
  /** 0 / 0.5 / 1 */
  shake: number;
  /** 0 / 0.5 / 1 */
  roll: number;
  centerDot: boolean;
  fov: number;
  quality: 'HIGH' | 'MEDIUM' | 'LOW';
  volume: number;
  /** 7A-2 LOW LATENCY: DPR 1.0 + 0× MSAA regardless of the quality preset. */
  lowLatency: boolean;
  /** 10A-1 optional lightweight player-centered directional shadows (default false for locked 60fps). */
  shadows: boolean;
  /** 10A-1 compact top-right FPS | frame ms | draw calls telemetry toggle. */
  showPerf: boolean;
  /** 10A-4 selectable atmospheric screen filter (default CYBER_NOIR). */
  filter: ScreenFilterId;
  /** 12A-4 RCAS contrast-adaptive sharpening inside KineticPostFX (default true; compiled out on LOW). */
  sharpen: boolean;
  /** 12B-2 micro hit-stop on hits / kills / boss kill (default true). Mouse look is never time-scaled. */
  microHitstop: boolean;
  /** 12C: contextual visor pods slide out after a quiet hold (false = legacy always-on HUD). */
  hudAutoHide: boolean;
}

export interface SaveData {
  bestTimeS: number | null;
  bestFlowScore: number;
  /** Highest loop reached (1 = first run). */
  maxLoop: number;
  totalHeadshots: number;
  unlockedColors: EnergyColorId[];
  selectedColor: EnergyColorId;
  bestRank: RunRankId | null;
  /** First full clear: unlocks the hardcore challenge modifiers. */
  cleared: boolean;
  activeModifiers: ModifierId[];
  settings: SaveSettings;
}

export function defaultSave(): SaveData {
  return {
    bestTimeS: null,
    bestFlowScore: 0,
    maxLoop: 1,
    totalHeadshots: 0,
    unlockedColors: ['CYAN'],
    selectedColor: 'CYAN',
    bestRank: null,
    cleared: false,
    activeModifiers: [],
    settings: {
      sensitivity: 1,
      shake: 1,
      roll: 1,
      centerDot: true,
      fov: 84,
      quality: 'HIGH',
      volume: 0.8,
      lowLatency: false,
      shadows: false,
      showPerf: false,
      filter: 'CYBER_NOIR',
      sharpen: true,
      microHitstop: true,
      hudAutoHide: true,
    },
  };
}

function num(v: unknown, fallback: number, lo: number, hi: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

/** Snaps to the 0 % / 50 % / 100 % accessibility steps. */
function tri(v: unknown): number {
  const n = num(v, 1, 0, 1);
  return n < 0.25 ? 0 : n < 0.75 ? 0.5 : 1;
}

function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** Validates anything read from storage; unknown / corrupt fields fall back to defaults. */
export function sanitizeSave(raw: unknown): SaveData {
  const d = defaultSave();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const colorIds = ENERGY_COLORS.map((c) => c.id);
  const modIds = MODIFIERS.map((m) => m.id);
  const st = (r.settings && typeof r.settings === 'object' ? r.settings : {}) as Record<string, unknown>;
  const unlocked = Array.isArray(r.unlockedColors) ? r.unlockedColors.filter((c): c is EnergyColorId => (colorIds as string[]).includes(c as string)) : [];
  if (!unlocked.includes('CYAN')) unlocked.unshift('CYAN');
  const selected = pick(r.selectedColor, colorIds, 'CYAN');
  const cleared = r.cleared === true;
  return {
    bestTimeS: typeof r.bestTimeS === 'number' && Number.isFinite(r.bestTimeS) && r.bestTimeS > 0 ? r.bestTimeS : null,
    bestFlowScore: num(r.bestFlowScore, 0, 0, 1e9),
    maxLoop: Math.floor(num(r.maxLoop, 1, 1, 999)),
    totalHeadshots: Math.floor(num(r.totalHeadshots, 0, 0, 1e9)),
    unlockedColors: [...new Set(unlocked)],
    selectedColor: unlocked.includes(selected) ? selected : 'CYAN',
    bestRank: r.bestRank === null || r.bestRank === undefined ? null : pick(r.bestRank, RANK_ORDER, 'C'),
    cleared,
    activeModifiers: cleared && Array.isArray(r.activeModifiers) ? [...new Set(r.activeModifiers.filter((m): m is ModifierId => (modIds as string[]).includes(m as string)))] : [],
    settings: {
      sensitivity: num(st.sensitivity, d.settings.sensitivity, INPUT.SENSITIVITY_MIN, INPUT.SENSITIVITY_MAX),
      shake: tri(st.shake),
      roll: tri(st.roll),
      centerDot: typeof st.centerDot === 'boolean' ? st.centerDot : d.settings.centerDot,
      fov: Math.round(num(st.fov, d.settings.fov, 75, 100)),
      quality: pick(st.quality, ['HIGH', 'MEDIUM', 'LOW'] as const, 'HIGH'),
      volume: num(st.volume, d.settings.volume, 0, 1),
      lowLatency: st.lowLatency === true,
      shadows: st.shadows === true,
      showPerf: st.showPerf === true,
      filter: pick(st.filter, SCREEN_FILTER_IDS, 'CYBER_NOIR'),
      // 12A-4: older saves predate the toggle — anything but an explicit boolean falls back to ON.
      sharpen: typeof st.sharpen === 'boolean' ? st.sharpen : d.settings.sharpen,
      // 12B-2: older saves predate the toggle — anything but an explicit boolean falls back to ON.
      microHitstop: typeof st.microHitstop === 'boolean' ? st.microHitstop : d.settings.microHitstop,
      hudAutoHide: typeof st.hudAutoHide === 'boolean' ? st.hudAutoHide : d.settings.hudAutoHide,
    },
  };
}

export interface RunRecordResult {
  newBestTime: boolean;
  newBestScore: boolean;
  unlocked: EnergyColorId[];
}

/**
 * Folds a completed loop into the save (Sector 05 cleared). Energy-colour unlocks: CRIMSON on any clear,
 * GOLD at rank S or better, WHITE at S+, VIOLET at 250 total head-shots (also checked on every save).
 */
export function recordRun(save: SaveData, stats: RunStats, rank: RunRankId): RunRecordResult {
  const res: RunRecordResult = { newBestTime: false, newBestScore: false, unlocked: [] };
  if (save.bestTimeS === null || stats.timeS < save.bestTimeS) {
    save.bestTimeS = stats.timeS;
    res.newBestTime = true;
  }
  if (stats.flowScore > save.bestFlowScore) {
    save.bestFlowScore = Math.round(stats.flowScore);
    res.newBestScore = true;
  }
  if (save.bestRank === null || rankAtLeast(rank, save.bestRank)) save.bestRank = rank;
  save.cleared = true;
  const grant = (id: EnergyColorId): void => {
    if (save.unlockedColors.includes(id)) return;
    save.unlockedColors.push(id);
    res.unlocked.push(id);
  };
  grant('CRIMSON');
  if (rankAtLeast(rank, 'S')) grant('GOLD');
  if (rank === 'S+') grant('WHITE');
  for (const id of checkHeadshotUnlock(save)) res.unlocked.push(id);
  return res;
}

/** VIOLET: 250 total head-shots. Returns newly unlocked ids. */
export function checkHeadshotUnlock(save: SaveData): EnergyColorId[] {
  if (save.totalHeadshots >= VIOLET_HEADSHOTS && !save.unlockedColors.includes('VIOLET')) {
    save.unlockedColors.push('VIOLET');
    return ['VIOLET'];
  }
  return [];
}
