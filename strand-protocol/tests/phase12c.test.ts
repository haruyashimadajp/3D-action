/**
 * Phase 12C: helmet-visor HUD ("VISOR//OS") — contextual pod presence timers, heading-tape math, the
 * `hudAutoHide` setting and the index.html DOM / CSS contract (compositor-only slides, no CJK / arrow glyphs).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { defaultSave, sanitizeSave } from '../src/config/skills';
import {
  HEADING_TX,
  VISOR_BOOT_S,
  VISOR_HOLD_S,
  VISOR_POD_ARMS,
  VISOR_POD_COUNT,
  VISOR_POD_FLOW,
  VISOR_POD_VITALS,
  VisorPresence,
  headingFromYaw,
  headingIndex,
} from '../src/ui/VisorPresence';

/** Timing tolerance (s): holdT is a Float32Array, so checks use single large steps with this margin. */
const EPS = 0.02;
const ALL = (1 << VISOR_POD_COUNT) - 1;

// =============================================================================================
// 12C-3 presence timers
// =============================================================================================
test('12C-7.1 basics: wake shows a pod, the quiet hold hides it', () => {
  const p = new VisorPresence();
  assert.equal(p.shownMask, 0, 'new instance shows nothing');
  assert.equal(p.holdT.length, VISOR_POD_COUNT);
  p.wake(VISOR_POD_ARMS);
  p.step(0.016, 0, true, true, true);
  assert.ok(p.isShown(VISOR_POD_ARMS), 'ARMS shown after wake');
  assert.equal(p.shownMask, 1 << VISOR_POD_ARMS, 'only ARMS shown');
  p.step(VISOR_HOLD_S[VISOR_POD_ARMS], 0, true, true, true);
  assert.ok(!p.isShown(VISOR_POD_ARMS), 'ARMS hidden after its hold');
  assert.equal(p.holdT[VISOR_POD_ARMS], 0, 'holdT clamps at 0');
});

test('12C-7.2 pin refill: a pin refills the hold, which then runs out after unpin', () => {
  const p = new VisorPresence();
  p.step(10, 1 << VISOR_POD_VITALS, true, true, true);
  assert.ok(p.isShown(VISOR_POD_VITALS), 'pinned VITALS shown');
  p.step(VISOR_HOLD_S[VISOR_POD_VITALS] - EPS, 0, true, true, true);
  assert.ok(p.isShown(VISOR_POD_VITALS), 'still shown just before the hold ends');
  p.step(2 * EPS, 0, true, true, true);
  assert.ok(!p.isShown(VISOR_POD_VITALS), 'hidden just after the hold ends');
});

test('12C-7.3 freeze: timers do not advance outside PLAYING', () => {
  const p = new VisorPresence();
  p.wake(VISOR_POD_FLOW);
  const before = p.holdT[VISOR_POD_FLOW];
  p.step(100, 0, false, true, true);
  assert.ok(p.isShown(VISOR_POD_FLOW), 'FLOW still shown while not playing');
  assert.equal(p.holdT[VISOR_POD_FLOW], before, 'holdT unchanged');
});

test('12C-7.4 death: nothing is shown while dead (auto-hide on), even if pinned', () => {
  const p = new VisorPresence();
  p.wakeAll();
  p.step(0.016, 0b1111, true, false, true);
  assert.equal(p.shownMask, 0);
});

test('12C-7.5 auto-hide off: legacy always-on HUD, alive or dead', () => {
  const p = new VisorPresence();
  p.step(0.016, 0, true, false, false);
  assert.equal(p.shownMask, 0b1111);
  for (let i = 0; i < VISOR_POD_COUNT; i++) assert.ok(p.isShown(i));
});

test('12C-7.6 wakeAll: every pod shown for VISOR_BOOT_S', () => {
  const p = new VisorPresence();
  p.wakeAll();
  p.step(VISOR_BOOT_S - EPS, 0, true, true, true);
  assert.equal(p.shownMask, ALL, 'all pods shown just before the boot hold ends');
  p.step(2 * EPS, 0, true, true, true);
  assert.equal(p.shownMask, 0, 'no pod shown just after the boot hold ends');
  p.wake(VISOR_POD_ARMS);
  p.reset();
  assert.equal(p.shownMask, 0, 'reset clears the mask');
  for (let i = 0; i < VISOR_POD_COUNT; i++) assert.equal(p.holdT[i], 0, 'reset clears holdT');
});

// =============================================================================================
// 12C-5 heading tape
// =============================================================================================
test('12C-7.7 heading: compass math and prebuilt translate strings', () => {
  assert.equal(headingFromYaw(0), 0);
  assert.ok(Object.is(headingFromYaw(0), 0), 'yaw 0 gives +0, not -0');
  assert.ok(Math.abs(headingFromYaw(-Math.PI / 2) - 90) < 1e-9, 'turning right is east');
  assert.ok(Math.abs(headingFromYaw(Math.PI / 2) - 270) < 1e-9, 'turning left is west');
  const h4 = headingFromYaw(4 * Math.PI);
  assert.ok(h4 >= 0 && h4 < 360, 'wrapped into [0, 360)');
  assert.ok(Math.min(h4, 360 - h4) < 1e-9, '4π is north');
  assert.equal(headingIndex(359.9), 0);
  assert.equal(HEADING_TX.length, 720);
  assert.equal(HEADING_TX[0], 'translate3d(-140px, 0, 0)');
  assert.equal(HEADING_TX[180], 'translate3d(-500px, 0, 0)');
  for (let i = 0; i < 2000; i++) {
    const yaw = (Math.random() - 0.5) * 40 * Math.PI;
    const h = headingFromYaw(yaw);
    assert.ok(h >= 0 && h < 360, `heading ${h} in [0, 360)`);
    const k = headingIndex(h);
    assert.ok(Number.isInteger(k) && k >= 0 && k < 720, `index ${k} in [0, 720)`);
    assert.equal(typeof HEADING_TX[k], 'string');
  }
});

test('12C-7.8 stability: cached heading strings and bounded hold timers', () => {
  for (const h of [0, 12.3, 90, 180.25, 359.9]) {
    assert.ok(HEADING_TX[headingIndex(h)] === HEADING_TX[headingIndex(h)], 'same cached string instance');
  }
  const maxHold = Math.max(...VISOR_HOLD_S, VISOR_BOOT_S);
  const p = new VisorPresence();
  for (let n = 0; n < 10000; n++) {
    const r = Math.random();
    if (r < 0.05) p.wakeAll();
    else if (r < 0.25) p.wake(Math.floor(Math.random() * VISOR_POD_COUNT));
    p.step(Math.random() * 0.5, Math.floor(Math.random() * 16), Math.random() < 0.7, Math.random() < 0.9, Math.random() < 0.8);
    for (let i = 0; i < VISOR_POD_COUNT; i++) {
      const t = p.holdT[i];
      assert.ok(t >= 0 && t <= maxHold + 1e-6, `holdT[${i}] = ${t} in [0, ${maxHold}]`);
    }
    assert.ok(p.shownMask >= 0 && p.shownMask <= ALL, 'shownMask within 4 bits');
  }
});

// =============================================================================================
// 12C-3 setting
// =============================================================================================
test('12C-7.9 settings: hudAutoHide defaults ON and sanitizes', () => {
  const autoHide = (s: { settings: object }): unknown => (s.settings as { hudAutoHide?: unknown }).hudAutoHide;
  assert.equal(autoHide(defaultSave()), true, 'default ON');
  assert.equal(autoHide(sanitizeSave({ settings: { hudAutoHide: 'x' } })), true, 'non-boolean falls back to ON');
  assert.equal(autoHide(sanitizeSave({ settings: { hudAutoHide: false } })), false, 'explicit OFF preserved');
  assert.equal(autoHide(sanitizeSave({})), true, 'missing field falls back to ON');
});

// =============================================================================================
// 12C-2 / 12C-0 index.html contract
// =============================================================================================

/** Removes `@media` / `@supports` / `@container` / `@layer` block wrappers (header + matching `}`), keeping their rules. */
function flattenAtBlocks(css: string): string {
  const header = /@(?:media|supports|container|layer)\b[^{};]*\{/;
  let out = css;
  for (let guard = 0; guard < 10000; guard++) {
    const m = header.exec(out);
    if (!m) return out;
    const open = m.index + m[0].length - 1;
    let depth = 1;
    let close = -1;
    for (let i = open + 1; i < out.length; i++) {
      const c = out[i];
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        close = i;
        break;
      }
    }
    assert.ok(close > open, `unbalanced braces after "${m[0]}"`);
    out = out.slice(0, m.index) + out.slice(open + 1, close) + out.slice(close + 1);
  }
  assert.fail('at-rule flattening did not terminate');
}

const TRANSITION_FORBIDDEN = /\b(width|height|left|top|right|bottom|margin|padding|font-size|box-shadow|filter|clip-path|background|all)\b/;

test('12C-7.10 index.html: visor DOM, nesting, compositor-only CSS and glyph-free HUD text', () => {
  const html = readFileSync('index.html', 'utf8');

  // --- IDs ---
  for (const id of [
    'vz-frame', 'vz-heading', 'vz-tape', 'vz-pod-tl', 'vz-pod-tr', 'vz-pod-bl', 'vz-pod-br',
    'vz-radar', 'vz-flow', 'vz-motion', 'vz-vitals', 'vz-arms', 'set-hudhide',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `#${id} present`);
  }
  for (const id of ['visor-l', 'visor-r']) assert.ok(!html.includes(`id="${id}"`), `#${id} removed`);

  // --- Nesting: each readout lives inside its slide (before the next slide / pod / #eliminated) ---
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['vz-radar', 'radar-canvas'],
    ['vz-flow', 'flow'],
    ['vz-motion', 'spd'],
    ['vz-vitals', 'hp'],
    ['vz-arms', 'dock'],
  ];
  for (const [slide, child] of pairs) {
    const at = html.indexOf(`id="${slide}"`);
    assert.ok(at >= 0, `#${slide} present`);
    const a = html.indexOf('>', at);
    assert.ok(a > at, `#${slide} tag closes`);
    let b = html.length;
    for (const marker of ['class="vz-slide', 'class="vz-pod', 'id="eliminated"']) {
      const j = html.indexOf(marker, a + 1);
      if (j > a && j < b) b = j;
    }
    const c = html.indexOf(`id="${child}"`, a + 1);
    assert.ok(c > a && c < b, `#${child} is inside #${slide}`);
  }

  // --- CSS ---
  const styles: string[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  for (let m = styleRe.exec(html); m; m = styleRe.exec(html)) styles.push(m[1]);
  assert.ok(styles.length > 0, '<style> block present');
  const css = flattenAtBlocks(styles.join('\n').replace(/\/\*[\s\S]*?\*\//g, ''));
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let vzRules = 0;
  for (let m = ruleRe.exec(css); m; m = ruleRe.exec(css)) {
    const sel = m[1].trim();
    const body = m[2];
    const isVz = sel.includes('.vz-') || sel.includes('#vz-');
    if (isVz) vzRules++;
    if (isVz || sel.includes('#hud')) {
      for (const bad of ['backdrop-filter', 'mix-blend-mode', 'blur(']) {
        assert.ok(!body.includes(bad), `"${sel}" must not use ${bad}`);
      }
    }
    if (!isVz) continue;
    for (const decl of body.split(';')) {
      const colon = decl.indexOf(':');
      if (colon < 0) continue;
      const prop = decl.slice(0, colon).trim().toLowerCase().replace(/^-webkit-/, '');
      if (prop !== 'transition' && prop !== 'transition-property') continue;
      const value = decl.slice(colon + 1).toLowerCase();
      const hit = TRANSITION_FORBIDDEN.exec(value);
      assert.ok(!hit, `"${sel}" ${prop} must not transition "${hit?.[1]}" (value: ${value.trim()})`);
    }
  }
  assert.ok(vzRules > 0, 'visor (.vz- / #vz-) CSS rules found');

  // --- Text: no CJK and no arrow glyphs inside the HUD markup ---
  const start = html.indexOf('<div id="hud">');
  const end = html.indexOf('<div id="eliminated">');
  assert.ok(start >= 0 && end > start, '#hud precedes #eliminated');
  const hudText = html.slice(start, end);
  assert.ok(!/[぀-ヿ㐀-鿿]/.test(hudText), 'no CJK characters in the HUD');
  for (const g of ['▼', '▲', '◀', '▶']) {
    assert.ok(!hudText.includes(g), `no U+${g.codePointAt(0)!.toString(16).toUpperCase()} glyph in the HUD`);
  }
});
