// A measurement of the app search, so a claim about its speed can be checked again.
// It builds a history, runs the old keystroke work against it and the new one, and prints
// both. Tune it with CHATS / PER / AI. Run: node scripts/search-bench.mjs
// Before/after measurement of the app search on a heavy history.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..') + path.sep;
const SRC = fs.readFileSync(ROOT + 'frontend/js/search.js', 'utf8');
const WORDS = ('the model wrote a long answer about the release and the build failed twice until the cache '
  + 'was cleared and the runner picked the right tag for the windows and linux platform again today').split(' ');
const FA = 'این پاسخ دربارهٔ انتشار و ساخت و خطای دوبارهٔ مخزن و برچسب درست برای ویندوز و لینوکس'.split(' ');
function text(n) { let s = ''; const pool = Math.random() < .3 ? FA : WORDS; while (s.length < n) s += pool[Math.floor(Math.random() * pool.length)] + ' '; return s; }
const now = Date.now();
const st = { chats: [], currentId: 'c0' };
for (let c = 0; c < Number(process.env.CHATS || 400); c++) {
  const messages = [];
  for (let m = 0; m < Number(process.env.PER || 26); m++) messages.push({ role: m % 2 ? 'ai' : 'user', ts: now - c * 36e5 - m * 6e4, text: text(m % 2 ? Number(process.env.AI || 1400) : 90) });
  st.chats.push({ id: 'c' + c, title: 'Chat ' + c + (c % 7 === 0 ? ' release' : ''), createdAt: now - c * 36e5, messages });
}
function foldText(text) {
  return String(text || '').replace(/[يىئ]/g, 'ی').replace(/ك/g, 'ک').replace(/\u200c/g, ' ')
    .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0x6F0 + 48)).replace(/[A-Z]/g, (x) => x.toLowerCase());
}
function findMatches(text, query) {
  const hay = foldText(text), needle = foldText(query);
  const out = [];
  if (!needle.trim()) return out;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}


const msgText = (m) => m.error ? String(m.error) : String(m.plain || m.text || '');
const chatTime = (c) => Math.max(c.createdAt || 0, ...(c.messages || []).map((m) => m.ts || 0));
const t = (x, ...v) => x;
const performance = { now: () => Date.now() };
const window = {};
eval(SRC + '\n;globalThis.AppSearch = AppSearch;');

// The old way, line for line: every chat mapped, every message of every unmatched chat
// folded and scanned, the whole list sorted, and only then cut to forty rows.
function oldRun(query) {
  const rows = st.chats.map((c) => {
    if (!query || findMatches(c.title, query).length) return { c, at: 0, text: '' };
    for (const m of c.messages) {
      const text = msgText(m);
      const at = findMatches(text, query)[0];
      if (at !== undefined) return { c, at, text };
    }
    return null;
  }).filter(Boolean).sort((a, b) => chatTime(b.c) - chatTime(a.c));
  return rows.slice(0, 40);
}
const queries = ['rel', 'rele', 'relea', 'releas', 'release', 'ببر', 'انتشار'];
const KB = st.chats.reduce((n, c) => n + c.messages.reduce((k, m) => k + msgText(m).length, 0), 0) / 1024;
console.log('corpus', (KB / 1024).toFixed(1) + ' MB of text');
let oldMs = 0;
for (let i = 0; i < 3; i++) { const t0 = Date.now(); for (const q of queries) oldRun(q); oldMs += (Date.now() - t0) / 3; }
// The new way: first letter folds everything, later letters read the cache; a query is one job.
let newMs = 0, worst = 0;
for (let i = 0; i < 3; i++) {
  AppSearch.drop();
  const t0 = Date.now();
  let last = 0;
  for (const q of queries) {
    const t1 = Date.now();
    const job = AppSearch.job(q);
    while (!job.step(8)) { /* slices */ }
    AppSearch.snippet(job.results[0] || { raw: '', at: 0 }, AppSearch.words(q));
    last = Date.now() - t1;
    worst = Math.max(worst, last);
  }
  newMs += (Date.now() - t0) / 3;
}
console.log('chats', st.chats.length, 'messages', st.chats.reduce((n, c) => n + c.messages.length, 0),
  'characters', st.chats.reduce((n, c) => n + c.messages.reduce((k, m) => k + msgText(m).length, 0), 0));
console.log('old, all seven keystrokes:', oldMs.toFixed(0) + ' ms  (~' + (oldMs / queries.length).toFixed(0) + ' ms per letter)');
console.log('new, all seven keystrokes:', newMs.toFixed(0) + ' ms  worst single letter ' + worst + ' ms');
console.log('new stats', JSON.stringify(AppSearch.stats), 'cached entries', AppSearch.size());
