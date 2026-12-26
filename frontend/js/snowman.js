/* Atria UI · the snowman that stands above the chat.
 *
 * A small toy for the snowy design: the man is built one snowball at a time, and every
 * part of him — hat, scarf, arms, face, buttons, the bird, the lamp — is a chip you cycle
 * through. His state lives in localStorage under one key, so he is dressed the way you
 * left him the next time the window opens.
 *
 * The game in it is finishing him: ten parts, and when every one is on, the snow over the
 * window falls thicker and the app says so once. That is the whole point — a reason to
 * click around while an answer is being written.
 */
'use strict';

const LS_SNOW = 'atria.snowman.v1';
const SNOW_BALLS = [1, 2, 3];
const SNOW_PARTS = [
  { key: 'hat', label: 'Hat', items: ['Bare head', 'Top hat', 'Knit cap', 'Pine wreath'] },
  { key: 'scarf', label: 'Scarf', items: ['No scarf', 'Red wool', 'Pine green', 'Golden thread'] },
  { key: 'arms', label: 'Arms', items: ['No arms', 'Two branches', 'Branch and mitten'] },
  { key: 'eyes', label: 'Eyes', items: ['No eyes', 'Two coals', 'Twinkling'] },
  { key: 'nose', label: 'Nose', items: ['No nose', 'Carrot', 'Pine branch'] },
  { key: 'mouth', label: 'Mouth', items: ['No mouth', 'A smile', 'Surprised'] },
  { key: 'buttons', label: 'Buttons', items: ['No buttons', 'One', 'Two', 'Three'] },
  { key: 'bird', label: 'A bird', items: ['Alone', 'A robin stays'] },
  { key: 'lamp', label: 'A lamp', items: ['No lamp', 'A lantern lit'] },
  { key: 'gift', label: 'A gift', items: ['Nothing left out', 'A wrapped box'] },
];
// Which part names stand for "finished": every part on its first item is an undressed man.
const SNOW_DEFAULT = Object.fromEntries(SNOW_PARTS.map((p) => [p.key, 0]));

let snowState = null;
let snowTold = false;

function snowOn() { return theme() === 'snow'; }
// The man answers to one click, and to nobody else: assigning onclick (instead of
// adding a listener) means start-up can run twice without rolling him twice.
function bindSnowman() {
  if (!els.snowMan) return;
  els.snowMan.onclick = snowRoll;
  snowLoad();
  paintSnowman();
}
function snowLoad() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_SNOW) || 'null');
    const made = { balls: 3, ...SNOW_DEFAULT };
    if (raw && typeof raw === 'object') {
      if (SNOW_BALLS.includes(raw.balls)) made.balls = raw.balls;
      for (const p of SNOW_PARTS) {
        const at = Number(raw[p.key]);
        if (Number.isInteger(at) && at >= 0 && at < p.items.length) made[p.key] = at;
      }
    }
    snowState = made;
  } catch { snowState = { balls: 3, ...SNOW_DEFAULT }; }
  return snowState;
}
function snowSave() {
  try { localStorage.setItem(LS_SNOW, JSON.stringify(snowState || snowLoad())); } catch { /* private mode */ }
}
function snow() { return snowState || snowLoad(); }
// How many parts are on, out of ten. The snowballs count as one, so the man is finished
// when he is three deep and everything hangs on him.
function snowDressed() {
  const s = snow();
  let on = s.balls >= 3 ? 1 : 0;
  for (const p of SNOW_PARTS) if (s[p.key] > 0) on += 1;
  return on;
}
function snowWhole() { return snowDressed() === SNOW_PARTS.length + 1; }
// What he is wearing, in one line — the caption above the chat.
function snowCaption() {
  const s = snow();
  const wears = SNOW_PARTS.filter((p) => s[p.key] > 0).map((p) => t(p.items[s[p.key]]).toLowerCase());
  if (!wears.length) return t('He is only snow. Roll him up and dress him.');
  if (wears.length <= 2) return t('Wearing') + ' ' + wears.join(t(', ')) + '.';
  if (snowWhole()) return t('Every part of him is on — the snow is falling thicker now.');
  return t('Wearing') + ' ' + wears.slice(0, wears.length - 1).join(t(', ')) + t(' and ') + wears.at(-1) + '.';
}
function snowCycle(key) {
  const part = SNOW_PARTS.find((p) => p.key === key);
  if (!part) return;
  const s = snow();
  s[key] = (s[key] + 1) % part.items.length;
  snowSave();
  paintSnowman();
  snowCheer();
}
function snowRoll() {
  const s = snow();
  const at = SNOW_BALLS.indexOf(s.balls);
  s.balls = SNOW_BALLS[(at + 1) % SNOW_BALLS.length];
  snowSave();
  paintSnowman();
  snowCheer();
}
// One quiet word when the man becomes whole, and one when he stops being whole.
function snowCheer() {
  const whole = snowWhole();
  if (whole && !snowTold) { snowTold = true; toast(t('The snowman is finished · the snow is falling harder now')); }
  else if (!whole) snowTold = false;
}
function paintSnowman() {
  const band = els.snowBand;
  if (!band) return;
  const on = snowOn();
  setHidden(band, !on);
  if (snowWhole()) document.documentElement.setAttribute('data-snow-full', '');
  else document.documentElement.removeAttribute('data-snow-full');
  if (!on) return;
  const s = snow();
  band.dataset.balls = s.balls;
  for (const p of SNOW_PARTS) band.dataset[p.key] = s[p.key];
  const left = SNOW_PARTS.length + 1 - snowDressed();
  els.snowTitle.textContent = snowWhole() ? t('The finished snowman') : t('The snowman');
  els.snowHint.textContent = left > 0
    ? t('{0} more to go', num(left)) + ' · ' + snowCaption()
    : snowCaption();
  els.snowMan.setAttribute('aria-label', t('Roll another snowball'));
  // Painting only draws; bindSnowman() owns the click, so one click is one roll.
  if (!els.snowTray.childElementCount) {
    for (const p of SNOW_PARTS) {
      const chip = h('button.snow-chip', { onclick: () => snowCycle(p.key) });
      chip.dataset.part = p.key;
      els.snowTray.appendChild(chip);
    }
  }
  for (const chip of els.snowTray.children) {
    const p = SNOW_PARTS.find((x) => x.key === chip.dataset.part);
    chip.setAttribute('aria-label', t(p.label) + ': ' + t(p.items[s[p.key]]));
    chip.setAttribute('aria-pressed', s[p.key] > 0 ? 'true' : 'false');
    chip.innerHTML = '';
    chip.appendChild(h('i', { text: t(p.label) }));
    chip.appendChild(h('b', { text: t(p.items[s[p.key]]) }));
  }
}
