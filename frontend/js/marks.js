/* Atria UI · the mark of a model.
 *
 * Atria names the service it talks to with the provider's own mark (provider-logos.js), and
 * that stays untouched. What a design has to say about a model is a different thing: each
 * design carries three of its own marks, and a model answers to one of them — so the same
 * model has a different face under Dawn than under Terminal, and two models under one design
 * are not the same shape either.
 *
 * The choice is a hash of the provider and the model name, not a random draw: the mark of a
 * model is the same tomorrow, and the same in the chip and above every answer it wrote.
 */
'use strict';

const MARK_SHAPES = ['orb', 'spark', 'prism', 'bloom', 'cube', 'wave', 'quill', 'leaf'];
// Three shapes per design. The design chooses its own dialect; the model chooses one word of it.
const THEME_MARKS = {
  dawn: ['spark', 'orb', 'bloom'],
  day: ['orb', 'quill', 'prism'],
  midnight: ['wave', 'prism', 'orb'],
  aurora: ['wave', 'orb', 'spark'],
  christmas: ['leaf', 'spark', 'bloom'],
  snow: ['prism', 'spark', 'orb'],
  claude: ['bloom', 'quill', 'orb'],
  cowork: ['spark', 'wave', 'bloom'],
  linen: ['quill', 'bloom', 'cube'],
  moss: ['leaf', 'bloom', 'prism'],
  terminal: ['cube', 'wave', 'prism'],
  iris: ['orb', 'bloom', 'spark'],
  ember: ['spark', 'cube', 'wave'],
  sakura: ['bloom', 'leaf', 'orb'],
  neon: ['spark', 'wave', 'orb'],
  graphite: ['cube', 'prism', 'quill'],
  norouz: ['bloom', 'spark', 'leaf'],
  yalda: ['quill', 'orb', 'spark'],
};
function themeMarks() { return THEME_MARKS[theme()] || MARK_SHAPES.slice(0, 3); }
function markHash(text) {
  let h = 0;
  for (const ch of String(text || '')) h = (h * 31 + ch.codePointAt(0)) % 9973;
  return h;
}
// The shape of one model under the present design.
function modelMark(conn, model) {
  const set = themeMarks();
  const c = conn || activeConn();
  const key = [(c && (c.id || c.name || c.base_url)) || '', model || (c && c.model) || effModel() || ''].join('/');
  return set[markHash(key) % set.length];
}
function markIcon(shape, cls) {
  return '<svg class="ic' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-mk-' + shape + '"/></svg>';
}
// True when the connection is a service with a mark of its own; then the chip keeps the
// provider's logo and only the avatar speaks the design's language.
function brandMark(conn) {
  if (!conn) return null;
  const tpl = CONN_TEMPLATES[matchingTemplate(conn)];
  return tpl && tpl.mark ? tpl.mark : null;
}
function paintMarks() {
  const want = '#i-mk-' + modelMark();
  for (const use of document.querySelectorAll('.avatar use')) {
    if (use.getAttribute('href') !== want) use.setAttribute('href', want);
  }
  if (typeof updateModelPick === 'function') updateModelPick();
}
