/* Atria UI · language.
 * English is the language of the code: t('New chat') is both the text and its
 * key. lang.fa.js holds the Persian of every key. A sentence without a Persian
 * line is shown in English, and the UI tests report it.
 *
 * The page is written in English too. For Persian it is translated once, here,
 * before any other script sees it. The language is chosen in Settings and read
 * by the first script of index.html, so the page never changes direction while
 * it is visible. */
'use strict';

const LANG = document.documentElement.lang === 'fa' ? 'fa' : 'en';
const LOCALE = LANG === 'fa' ? 'fa-IR' : 'en-US';

// t('{0} file{s} in {1} folder{s1}', '3', '1') → “3 files in 1 folder”.
// The numbers arrive as finished text. {s} is the plural ending of the first
// value and {s1} that of the second; Persian needs neither.
function t(key, ...values) {
  const text = LANG === 'fa' && Object.hasOwn(LANG_FA, key) ? LANG_FA[key] : key;
  if (!values.length) return text;
  return text.replace(/\{(s?)(\d?)\}/g, (all, plural, at) => {
    if (plural) return String(values[Number(at || 0)]) === '1' ? '' : 's';
    return at === '' ? all : String(values[Number(at)]);
  });
}
// True when both are the same text, in either language. Names the app gave
// itself (“New chat”) are saved in the language of that moment.
function sameText(a, b) {
  return a === b || (Object.hasOwn(LANG_FA, a) && LANG_FA[a] === b) || (Object.hasOwn(LANG_FA, b) && LANG_FA[b] === a);
}

/* ---------------- what the engine says ---------------- */

// The engine speaks English, which is also what the model reads best. Its
// sentences that a person sees are in LANG_FA_ENGINE with the same {0} places.
let enginePatterns = null;
function engineText(text) {
  const raw = String(text === undefined || text === null ? '' : text);
  if (LANG !== 'fa' || !raw || raw.length > 4000) return raw;
  if (!enginePatterns) {
    enginePatterns = Object.entries(LANG_FA_ENGINE).filter(([key]) => /\{\d\}/.test(key)).map(([key, fa]) => {
      const places = [];
      const source = key.split(/(\{\d\})/).map((piece) => {
        if (!/^\{\d\}$/.test(piece)) return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        places.push(Number(piece[1]));
        return '([\\s\\S]+?)';
      }).join('');
      return { re: new RegExp('^' + source + '$'), places, fa, weight: key.replace(/\{\d\}/g, '').length };
    }).sort((a, b) => b.weight - a.weight); // the most exact sentence first
  }
  const one = (line, depth) => {
    if (Object.hasOwn(LANG_FA_ENGINE, line)) return LANG_FA_ENGINE[line];
    for (const p of depth < 3 ? enginePatterns : []) {
      const m = p.re.exec(line);
      if (!m) continue;
      const values = [];
      p.places.forEach((place, i) => { values[place] = one(m[i + 1], depth + 1); });
      return p.fa.replace(/\{(\d)\}/g, (_, at) => values[Number(at)]);
    }
    return line;
  };
  const whole = one(raw, 0);
  return whole !== raw ? whole : raw.split('\n').map((line) => one(line, 0)).join('\n');
}

/* ---------------- the page ---------------- */

const LANG_ATTRS = ['title', 'aria-label', 'placeholder', 'data-q'];
function translatePage(root) {
  // A sentence with marked-up parts is translated as a whole: the order of its
  // parts is different in Persian.
  for (const node of root.querySelectorAll('[data-t]')) {
    if (Object.hasOwn(LANG_FA_HTML, node.dataset.t)) node.innerHTML = LANG_FA_HTML[node.dataset.t];
  }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (node.nodeType === 3) {
      const text = node.nodeValue.trim().replace(/\s+/g, ' ');
      if (text && Object.hasOwn(LANG_FA, text)) node.nodeValue = node.nodeValue.replace(node.nodeValue.trim(), () => LANG_FA[text]);
      continue;
    }
    for (const name of LANG_ATTRS) {
      const value = node.getAttribute(name);
      if (value && Object.hasOwn(LANG_FA, value)) node.setAttribute(name, LANG_FA[value]);
    }
  }
}
if (LANG === 'fa') translatePage(document.body);
document.documentElement.removeAttribute('data-wait');
