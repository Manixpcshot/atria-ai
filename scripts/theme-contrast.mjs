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

for (const name of NAMES) {
  const t = themes[name];
  if (process.env.SHOW) console.log(name.padEnd(10), 'code-bg', t['code-bg'], '· soft', t.soft, '· faint', t.faint);
  const bg = hex(t['code-bg']);
  const out = [['lang', 'soft', 4.5], ['file', 'dim', 4.5], ['dot', 'faint', 2.6], ['hover', 'bright', 4.5], ['done', 'ok', 3.2]].map(([label, key, min]) => {
    const fg = hex(t[key]);
    if (!fg || !bg) { weak += 1; return `${label}=MISSING`; }
    const r = ratio(fg, bg);
    if (r < min) { weak += 1; return `${label} ${r.toFixed(2)} WEAK`; }
    return `${label} ${r.toFixed(2)}`;
  });
  console.log(name.padEnd(10), out.join(' · '));
}
console.log(weak ? `${weak} WEAK` : 'all clean');
process.exit(weak ? 1 : 0);
