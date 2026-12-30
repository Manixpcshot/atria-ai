#!/usr/bin/env node
/* Atria UI · how different are the designs, really?
 *
 * A new design is a line in six to eight files — the list in state.js, its name and its thumbnail,
 * a label in the page, a palette in themes.css, its two Persian sentences, the contrast script and
 * the tests. Before paying that, the question is whether the ones that exist are distinguishable:
 * two palettes that differ by a hair are not two designs, they are one design typed twice.
 *
 * This prints, for every design: how many colour tokens it overrides of the base, and the
 * nearest other design by a perceptual distance over the surfaces plus the accent hue. Run it
 * with `node scripts/theme-audit.mjs`; `--json` for the machine-readable form.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// same block() as the tests: the tokens declared inside one selector's braces
function block(css, head) {
  const at = css.indexOf(head);
  if (at < 0) return {};
  return Object.fromEntries([...css.slice(at, css.indexOf('\n}', at)).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
const hex = (x) => String(x || '').trim();
function rgb(h) {
  const v = hex(h);
  if (!/^#[0-9a-f]{3,8}$/i.test(v)) return null;
  const parts = v.length === 4 ? [...v.slice(1)].map((c) => c + c) : v.slice(1).match(/../g).slice(0, 3);
  return parts.map((x) => parseInt(x, 16));
}
// OKLab-ish lightness is overkill; CIE L* from relative luminance separates "dark" from "darker"
// well enough to call a duplicate.
function lab(rgbT) {
  const [r, g, b] = rgbT.map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 116 * (Y > 0.008856 ? Math.cbrt(Y) : 7.787 * Y + 16 / 116) - 16;
}
function hue(rgbT) {
  const [r, g, b] = rgbT.map((x) => x / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return -1;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return ((h * 60) + 360) % 360;
}
function chroma(rgbT) {
  const [r, g, b] = rgbT.map((x) => x / 255);
  return (Math.max(r, g, b) - Math.min(r, g, b)) * 100;
}

const styles = read('frontend/styles.css');
const themes = read('frontend/themes.css');
const terminal = read('frontend/theme-terminal.css');
const base = block(styles, ':root {');
const js = readdirSync(join(ROOT, 'frontend/js')).filter((f) => !f.startsWith('lang')).map((f) => read('frontend/js/' + f)).join('\n');
const list = (/const THEMES = \[([^\]]*)\]/.exec(js) || [, ''])[1].match(/'[^']+'/g).map((x) => x.slice(1, -1));

const SURFACES = ['--bg', '--side', '--sheet', '--float', '--field', '--me', '--code-bg'];
const set = {};
for (const name of list) {
  const where = name === 'dawn' ? [base] : name === 'terminal' ? [base, block(terminal, terminal.includes('\n[data-theme="terminal"] {') ? '\n[data-theme="terminal"] {' : ':root[data-theme="terminal"] {')]
    : [base, block(themes, `[data-theme="${name}"] {`)];
  const merged = Object.assign({}, ...where);
  const token = Object.fromEntries(Object.entries(merged).filter(([, v]) => /^#[0-9a-f]{3,8}$/i.test(hex(v))));
  // how many colour tokens this design actually changes, and how many rules its block holds
  const changed = Object.keys(token).filter((k) => name !== 'dawn' && hex(token[k]) !== hex(base[k])).length;
  set[name] = {
    tokens: Object.keys(token).length,
    changed,
    L: Object.fromEntries(SURFACES.map((k) => [k, token[k] ? Math.round(lab(rgb(token[k]))) : null])),
    accent: token['--accent'] ? { L: Math.round(lab(rgb(token['--accent']))), h: Math.round(hue(rgb(token['--accent']))), c: Math.round(chroma(rgb(token['--accent']))) } : null,
    raw: token,
  };
}

// distance over the surfaces a person looks at, in L* points, plus the accent hue
function dist(a, b) {
  let sum = 0, n = 0;
  for (const k of SURFACES) {
    const x = set[a].L[k], y = set[b].L[k];
    if (x === null || y === null || x === undefined || y === undefined) continue;
    sum += Math.abs(x - y); n += 1;
  }
  let d = n ? sum / n : 99;
  const ha = set[a].accent, hb = set[b].accent;
  if (ha && hb && ha.h >= 0 && hb.h >= 0) {
    const dh = Math.min(Math.abs(ha.h - hb.h), 360 - Math.abs(ha.h - hb.h));
    d += Math.min(dh, 180 - dh) * 0.06 + Math.abs(ha.c - hb.c) * 0.03;
  }
  return Math.round(d * 10) / 10;
}

const rows = list.map((name) => {
  const others = list.filter((x) => x !== name).map((x) => [x, dist(name, x)]).sort((a, b) => a[1] - b[1]);
  return { name, tokens: set[name].tokens, changed: set[name].changed, nearest: others[0][0], distance: others[0][1], second: others[1][0], d2: others[1][1] };
});

// wiring points: every place a design has to be named for the page, the picker and the tests to know it
const files = ['frontend/themes.css', 'frontend/index.html', 'frontend/js/theme.js', 'frontend/js/marks.js', 'frontend/js/lang.fa.js', 'scripts/theme-contrast.mjs', 'tests/ui_harness.mjs', 'README.md'];
function wiring(name) {
  let n = 0;
  for (const f of files) {
    const src = read(f);
    const hits = src.split('\n').filter((l) => l.includes(name)).length;
    if (hits) n += 1;
  }
  return n;
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(rows.map((r) => ({ ...r, files: wiring(r.name) })), null, 0));
} else {
  const w = Math.max(...rows.map((r) => r.name.length));
  console.log('design'.padEnd(w), 'tokens', 'changed', 'nearest (L*+hue)', 'second nearest', 'files');
  for (const r of rows) {
    console.log(r.name.padEnd(w), String(r.tokens).padStart(6), String(r.changed).padStart(7), '  ' + r.nearest.padEnd(11) + String(r.distance).padStart(5),
      '  ' + r.second.padEnd(11) + String(r.d2).padStart(5), String(wiring(r.name)).padStart(5));
  }
  // What the numbers mean: the distance below is a scale this script invents — the mean |delta L*|
  // over seven surface tokens, plus a nudge for the accent's hue and chroma. It compares colour
  // tokens only: it cannot see a texture, a gradient, a font size or the marks a design wears.
  // So it is a crowding signal, not a perceptual difference, and there is no threshold that turns
  // it into "these two are the same design". The honest reading is the ordering.
  const d = rows.map((r) => r.distance).sort((a, b) => a - b);
  const sorted = [...rows].sort((a, b) => a.distance - b.distance);
  console.log(`\n${list.length} designs · nearest-neighbour distance: closest ${d[0]}, median ${d[Math.floor(d.length / 2)]}, widest ${d[d.length - 1]}`);
  console.log(`closest pairs: ${sorted.slice(0, 4).map((r) => `${r.name}↔${r.nearest}(${r.distance})`).join(', ')}`);
  console.log(`widest: ${sorted.slice(-2).reverse().map((r) => `${r.name}↔${r.nearest}(${r.distance})`).join(', ')}`);
  console.log(`median colour tokens a design changes: ${rows.map((r) => r.changed).sort((a, b) => a - b)[Math.floor(rows.length / 2)]} of ${rows[0].tokens}`);
  console.log(`files a design has to be written into: ${Math.min(...rows.map((r) => wiring(r.name)))}–${Math.max(...rows.map((r) => wiring(r.name)))}`);
}
