// Contrast of the code header — language label, file name, separator dot,
// hover ink, the done tint — against the code background of every design.
// 4.5:1 for text is the bar the themes hold; the decorative dot and the small
// tint get a lower one. Run: node scripts/theme-contrast.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// dirname of this file's parent, spelled the way every OS wants it.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..') + path.sep;
const NAMES = ['dawn', 'day', 'midnight', 'aurora', 'christmas', 'snow', 'claude', 'cowork', 'linen', 'moss', 'terminal', 'iris', 'ember', 'sakura', 'neon', 'graphite', 'norouz', 'yalda'];
let weak = 0;

const tokens = (text) => Object.fromEntries([...text.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
// Top-level blocks with their selector, comments removed so braces cannot lie.
function blocks(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    let depth = 1, j = open + 1;
    while (j < text.length && depth) { if (text[j] === '{') depth += 1; else if (text[j] === '}') depth -= 1; j += 1; }
    out.push({ sel: text.slice(i, open).replace(/\s+/g, ' ').trim(), body: text.slice(open + 1, j - 1) });
    i = j;
  }
  return out;
}

const themes = Object.fromEntries(NAMES.map((n) => [n, {}]));
for (const file of ['frontend/styles.css', 'frontend/themes.css', 'frontend/theme-terminal.css']) {
  let css = '';
  try { css = fs.readFileSync(ROOT + file, 'utf8'); }
  catch (e) { console.log(`${file} could not be read: ${e.message}`); weak += 1; continue; }
  for (const b of blocks(css)) {
    if (/data-contrast|@/.test(b.sel)) continue;
    for (const part of b.sel.split(',')) {
      const sel = part.trim();
      // Only a block whose subject is the root element carries tokens.
      const isDawn = sel === ':root' || sel === ':root[dir="ltr"]' || sel === ':root[dir="rtl"]';
      const root = /^(?::root)?\[data-theme="(\w+)"\]$/.exec(sel);
      const name = isDawn ? 'dawn' : (root ? root[1] : null);
      if (!name || !NAMES.includes(name)) continue;
      Object.assign(themes[name], tokens(b.body));
    }
  }
}

const hex = (x) => {
  const m = x && /#([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(x);
  if (!m) return null;
  let h = m[1]; if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// A block only lists what it changes: every design starts from :root, like CSS.
for (const name of NAMES) if (name !== 'dawn') themes[name] = Object.assign({}, themes.dawn, themes[name]);

// An ink never sits on a token: it sits on what the token paints over. A panel written as
// `rgba(52, 56, 110, .045)` is 4.5% of that colour over the page, and on the light designs that
// blend — not the raw rgb — is what the text has to hold against.
function over(token, base) {
  if (!token) return null;
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(token);
  if (/^transparent$/.test(token.trim())) return base || null;   // the terminal design paints no panel
  const c = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : hex(token);
  if (!c) return null;
  const a = m && m[4] !== undefined ? Number(m[4]) : 1;
  if (a === 1 || !base) return c;
  return c.map((v, i) => Math.round(v * a + base[i] * (1 - a)));
}

for (const name of NAMES) {
  const t = themes[name];
  if (process.env.SHOW) console.log(name.padEnd(10), 'code-bg', t['code-bg'], '· soft', t.soft, '· faint', t.faint);
  const bg = hex(t['code-bg']);
  const page = hex(t.bg);
  const well = over(t.well, page);
  // The first five pairs are the code header, as they have always been. The three after them are
  // the buttons of the model shelf, added in v0.47.2 — the section where a button was painted
  // with `--accent` and written with `--accent-text`, an ink meant for accent *text on the page*.
  // Measured, that pair is 1.2:1 to 2.0:1 in all eighteen designs, so the bar below is what the
  // fixed recipe (`--solid` + `--on-solid`, the app's own filled-button pair) has to clear, and
  // `accent-on-accent` is printed next to it as the number that must never come back.
  const pairs = [
    ['lang', 'soft', 4.5, bg], ['file', 'dim', 4.5, bg], ['dot', 'faint', 2.6, bg],
    ['hover', 'bright', 4.5, bg], ['done', 'ok', 3.2, bg],
    ['get', 'on-solid', 4.5, hex(t.solid)],
    ['use', 'ok', 3.2, well], ['stop', 'warn', 3.2, well],
  ];
  const out = pairs.map(([label, key, min, panel]) => {
    const fg = hex(t[key]) || over(t[key], page);
    if (!fg || !panel) { weak += 1; return `${label}=MISSING`; }
    const r = ratio(fg, panel);
    if (r < min) { weak += 1; return `${label} ${r.toFixed(2)} WEAK`; }
    return `${label} ${r.toFixed(2)}`;
  });
  // Printed, not gated: whether the pairing is *used* in a rule is a stylesheet question, and the
  // interface suite refuses it there. Here it is the number that shows what was wrong — a design
  // could in principle make this pair readable, and that would not be a failure.
  const bad = ratio(hex(t['accent-text']) || [0, 0, 0], hex(t.accent) || [0, 0, 0]);
  out.push(`accent-on-accent ${bad.toFixed(2)}`);
  console.log(name.padEnd(10), out.join(' · '));
}
console.log(weak ? `${weak} WEAK` : 'all clean');
process.exit(weak ? 1 : 0);
