/* Atria UI · motion. CSS draws what opens, closes and lights up (motion.css);
 * here is what CSS cannot know: where a thing was before the page changed.
 * All of it stops when the reader asked for less motion. */
'use strict';

const EASE = 'cubic-bezier(.2, .8, .2, 1)';
function calm() {
  return !Element.prototype.animate || st.settings.less_motion || matchMedia('(prefers-reduced-motion: reduce)').matches;
}
function play(node, frames, ms, more) {
  if (!node || calm()) return null;
  return node.animate(frames, { duration: ms, easing: EASE, ...more });
}
function pop(node) { play(node, [{ transform: 'scale(.6)' }, { transform: 'scale(1.18)', offset: .55 }, { transform: 'none' }], 320); }
// New content of a pane: it comes up a little and fades in.
function freshen(node, ms = 200) { play(node, [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], ms); }

// A part that opens or folds: `change` does it, the height follows.
function fold(body, change) {
  const from = calm() || !body.isConnected ? null : body.offsetHeight;
  const shown = from ? getComputedStyle(body).display : '';
  change();
  if (from === null) return;
  const to = body.offsetHeight;
  if (from === to) return;
  const side = (px, open) => ({ height: px + 'px', opacity: px ? 1 : 0, overflow: 'clip', display: open, ...(px ? {} : { paddingTop: 0, paddingBottom: 0 }) });
  const display = shown || getComputedStyle(body).display;
  play(body, [side(from, display), side(to, display)], Math.min(320, 170 + Math.abs(to - from) / 6));
}

// The lit background of a chosen button (its ::before, see .lit) slides from
// the button that had it before `change`.
function slideLit(box, chosen, change) {
  const old = !calm() && box.querySelector(chosen);
  const from = old && old.getBoundingClientRect();
  change();
  const now = from && box.querySelector(chosen);
  if (!now) return;
  const to = now.getBoundingClientRect();
  if (!from.width || !to.width || (from.left === to.left && from.top === to.top)) return;
  now.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` }, { transform: 'none' }],
    { duration: 260, easing: EASE, pseudoElement: '::before' });
}

// Rows of a list that is drawn again: each one glides from its old place, and
// new ones fade in. Rows are told apart by data-row.
const MOVE_LIMIT = 120;
function moveRows(box, change) {
  const rows = () => [...box.querySelectorAll('[data-row]')].slice(0, MOVE_LIMIT);
  const old = calm() ? new Map() : new Map(rows().map((x) => [x.dataset.row, x.getBoundingClientRect().top]));
  change();
  if (!old.size) return;
  for (const row of rows()) {
    const before = old.get(row.dataset.row);
    if (before === undefined) { freshen(row, 260); continue; }
    const by = before - row.getBoundingClientRect().top;
    if (Math.abs(by) > 1) play(row, [{ transform: `translateY(${by}px)` }, { transform: 'none' }], 300);
  }
}

// The composer travels between the middle of the home page and the end of a chat.
function moveComposer(change) {
  const box = els.input && els.input.closest('.composer');
  if (!box || calm() || !document.documentElement.classList.contains('ready')) return change();
  const from = box.getBoundingClientRect().top;
  change();
  const by = from - box.getBoundingClientRect().top;
  if (Math.abs(by) > 8) play(box, [{ transform: `translateY(${by}px)` }, { transform: 'none' }], 460);
}

// Another design opens as a circle around the place it was chosen at.
function changeLook(change, from) {
  if (calm() || !document.startViewTransition || !document.documentElement.classList.contains('ready')) return change();
  const r = from ? from.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  document.startViewTransition(change).ready.then(() => {
    document.documentElement.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${far}px at ${x}px ${y}px)`] },
      { duration: 480, easing: 'cubic-bezier(.4, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' });
  }).catch(() => {}); // the new design is there either way
}

function bindMotion() {
  const root = document.documentElement;
  // Nothing slides in while the window is still being put together.
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('ready')));
  // The sky of the home page rests while another window is in front.
  addEventListener('blur', () => root.classList.add('away'));
  addEventListener('focus', () => root.classList.remove('away'));
}
