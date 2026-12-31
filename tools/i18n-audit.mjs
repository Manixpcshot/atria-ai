/* Which Persian pairs are missing, checked the way tests/ui_harness.mjs checks them.
 *
 *   node tools/i18n-audit.mjs
 *
 * Three rules the harness enforces and this reports on:
 *   1. every literal t('…') in frontend/js (outside lang*.js) has a key in LANG_FA;
 *   2. every data-t="…" in frontend/index.html has a key in LANG_FA_HTML;
 *   3. the {0} {1} places of a pair agree in both languages.
 * The maps are evaluated as the JavaScript they are, so escaped apostrophes count. */
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const src = read('frontend/js/lang.fa.js');

function map(name) {
  const at = src.indexOf('const ' + name + ' = {');
  if (at < 0) throw new Error('no ' + name);
  const end = src.indexOf('\n};', at);
  return (0, eval)('(' + src.slice(at + ('const ' + name + ' = ').length, end + 2) + ')');
}
const pairs = map('LANG_FA');
const markedFa = map('LANG_FA_HTML');

const used = new Set();
for (const file of fs.readdirSync(path.join(root, 'frontend/js'))) {
  if (file.startsWith('lang') || !file.endsWith('.js')) continue;
  const code = read('frontend/js', file);
  for (const m of code.matchAll(/(?<![\w.$])t\(('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")/g)) used.add((0, eval)(m[1]));
}
const places = (x) => [...new Set(String(x).match(/\{\d\}/g) || [])].sort().join(' ');

const missingJs = [...used].filter((k) => !Object.hasOwn(pairs, k)).sort();
const html = [...read('frontend/index.html').matchAll(/data-t="([^"]+)"/g)].map((m) => m[1]);
const missingHtml = [...new Set(html.filter((x) => !Object.hasOwn(markedFa, x)))].sort();
const badPlaces = Object.entries(pairs).filter(([k, v]) => places(k) !== places(v)).map(([k]) => k);
const badHtmlPlaces = Object.entries(markedFa).filter(([k, v]) => places(k) !== places(v)).map(([k]) => k);

console.log('LANG_FA pairs: %d | literal t() keys used: %d | missing: %d', Object.keys(pairs).length, used.size, missingJs.length);
for (const k of missingJs) console.log('  MISSING        ' + JSON.stringify(k));
console.log('data-t on the page: %d | missing in LANG_FA_HTML: %d', html.length, missingHtml.length);
for (const k of missingHtml) console.log('  MISSING-HTML   ' + JSON.stringify(k));
console.log('placeholder mismatches: %d in code, %d on the page', badPlaces.length, badHtmlPlaces.length);
for (const k of [...badPlaces, ...badHtmlPlaces]) console.log('  BAD PLACES     ' + JSON.stringify(k));
process.exit(missingJs.length || missingHtml.length || badPlaces.length || badHtmlPlaces.length ? 1 : 0);
