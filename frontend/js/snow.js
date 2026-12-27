/* Atria UI · the snow over the head of the chat.
 *
 * One layer, one broom. Snow falls into the band above the conversation; the cursor is a
 * brush that pushes it, and snow that is pushed to the middle of the band packs into a
 * mound — and the mound is the snowman. A base first, then a torso on top of it, then a
 * head, then a face and a scarf. He only exists because of the snow you moved there.
 *
 * There is nothing to click and nothing to dress. The physics is deliberately tiny: a flake
 * is a point with a velocity, the broom is a circle that pushes, the ground is a row of
 * columns whose height is the snow that is lying on them, and a column that stands higher
 * than its neighbour slides over. Those four rules are all a heap of snow needs.
 */
'use strict';

const LS_SNOW = 'atria.snow.v1';
const SNOW_COLS = 64;          // columns of the height field, across the band
const SNOW_PACK = 1.7;         // how much one settled flake adds, in pixels of depth
const SNOW_MAX_H = 58;         // a column cannot be deeper than the band
const SNOW_BROOM_R = 36;       // radius of the cursor as a brush, in pixels
const SNOW_FALL = [12, 26];    // px/s, slow flakes in the far layer .. quick ones near you
const SNOW_STAGES = [12, 24, 36, 46]; // mound depth for a base, a torso, a head, a finished man

let snowField = null;   // the whole simulation, built once the band has a size
let snowFrame = 0;      // the animation handle
let snowSeen = false;   // said "he is finished" already
let snowLast = 0;       // the previous frame's stamp, so dt is real time and not a guess

function snowOn() { return theme() === 'snow'; }
function snowStages() { return SNOW_STAGES; }

// The band has a real width only in a live window; a headless document reports 0, and the
// field would then be one pixel wide, so the fallback is what a normal chat column looks like.
function snowBox() {
  const box = els.snowBand ? els.snowBand.getBoundingClientRect() : null;
  const w = Math.max(240, Math.round((box && box.width) || 680));
  const h = Math.max(72, Math.round((box && box.height) || 104));
  return { w, h };
}

function snowNew() {
  const { w, h } = snowBox();
  return {
    w, h, cols: new Array(SNOW_COLS).fill(0), flakes: [],
    broom: { x: -99, y: -99, vx: 0, vy: 0, at: 0 },
  };
}
function snowLoad() {
  const f = snowNew();
  try {
    const raw = JSON.parse(localStorage.getItem(LS_SNOW) || 'null');
    if (raw && Array.isArray(raw.cols) && raw.cols.length === SNOW_COLS) {
      for (let i = 0; i < SNOW_COLS; i += 1) f.cols[i] = Math.min(SNOW_MAX_H, Math.max(0, Number(raw.cols[i]) || 0));
    }
    if (raw && Number.isFinite(raw.w) && raw.w > 0) { f.w = raw.w; f.h = raw.h || f.h; }
  } catch { /* a private window starts with a clean sill */ }
  snowField = f;
  return f;
}
function snow() { return snowField || snowLoad(); }
function snowSave() {
  try { localStorage.setItem(LS_SNOW, JSON.stringify({ cols: snow().cols.map((c) => Math.round(c * 10) / 10), w: snow().w, h: snow().h })); } catch { /* private mode */ }
}
function snowReset() {
  const f = snowNew();
  try { localStorage.removeItem(LS_SNOW); } catch { /* nothing to forget */ }
  snowField = f; snowSeen = false;
  snowPaint();
  toast(t('The snow was swept away'));
}

// The top of the snow at a place across the band.
function snowDepthAt(f, x) {
  const at = Math.min(SNOW_COLS - 1, Math.max(0, Math.floor((x / f.w) * SNOW_COLS)));
  return f.cols[at];
}
function snowGround(f, x) { return f.h - 6 - snowDepthAt(f, x); }
// The mound in the middle is the snowman: measured, not counted by hand.
function snowMound(f) {
  const mid = Math.floor(SNOW_COLS / 2);
  return (f.cols[mid - 1] + f.cols[mid] + f.cols[mid + 1]) / 3;
}
function snowBuilt(f) {
  const m = snowMound(f);
  let n = 0;
  for (const need of SNOW_STAGES) if (m >= need) n += 1;
  return n; // 0 nothing · 1 a base · 2 a torso · 3 a head · 4 finished
}
function snowPercent(f) { return Math.max(0, Math.min(100, Math.round((snowMound(f) / SNOW_STAGES[3]) * 100))); }

function snowSeed(f, n) {
  const want = Math.max(1, Math.round(f.w / 9));
  const count = Number.isFinite(n) ? n : want;
  while (f.flakes.length < count) {
    f.flakes.push({
      x: Math.random() * f.w, y: -Math.random() * f.h,
      vx: (Math.random() - 0.5) * 6, vy: SNOW_FALL[0] + Math.random() * (SNOW_FALL[1] - SNOW_FALL[0]),
      r: 1 + Math.random() * 2.1, wob: Math.random() * 6.28,
    });
  }
  f.flakes.length = Math.min(f.flakes.length, count);
}

/* One step of the world. `dt` is in seconds; a frame at 60fps is 0.016. */
function snowStep(dt) {
  const f = snow();
  const calm = st.settings.less_motion === true;
  const step = Math.min(0.05, Math.max(0.001, dt));
  if (!f.flakes.length) snowSeed(f);
  const b = f.broom;
  // The brush slows down between two movements, so a held cursor stops shoving snow.
  b.vx *= 0.82; b.vy *= 0.82;
  const speed = Math.hypot(b.vx, b.vy);
  const keep = [];
  for (const p of f.flakes) {
    // A flake drifts; the broom pushes it along its own path and away from the centre.
    p.wob += step * 2.4;
    p.vx += Math.cos(p.wob) * (calm ? 0.4 : 2.4) * step;
    p.vy += 26 * step;
    if (p.vy > p.r * 12) p.vy = p.r * 12;
    const dx = p.x - b.x, dy = p.y - b.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < SNOW_BROOM_R * SNOW_BROOM_R) {
      const d = Math.sqrt(d2) || 0.01;
      const reach = 1 - d / SNOW_BROOM_R;
      p.vx += (b.vx * 0.9 + (dx / d) * 30) * reach * step * 6;
      p.vy += (b.vy * 0.7 - 26) * reach * step * 6;
    }
    p.vx *= 0.985;
    p.x += p.vx * step; p.y += p.vy * step;
    if (p.x < -8) p.x = f.w + 6; else if (p.x > f.w + 8) p.x = -6;
    const ground = snowGround(f, p.x);
    if (p.y >= ground) {
      // It lands: the column under it grows, unless the pile there is already too tall.
      const at = Math.min(SNOW_COLS - 1, Math.max(0, Math.floor((p.x / f.w) * SNOW_COLS)));
      if (f.cols[at] < SNOW_MAX_H) f.cols[at] = Math.min(SNOW_MAX_H, f.cols[at] + SNOW_PACK);
      p.y = -4 - Math.random() * 24; p.x = Math.random() * f.w;
      p.vx = (Math.random() - 0.5) * 6; p.vy = SNOW_FALL[0] + Math.random() * 12;
    }
    keep.push(p);
  }
  f.flakes = keep;
  // A heap of snow cannot stand straight up: high columns slide towards their neighbours.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let i = 0; i < SNOW_COLS - 1; i += 1) {
      const diff = f.cols[i] - f.cols[i + 1];
      if (Math.abs(diff) > 2.6) {
        const move = diff * 0.18;
        f.cols[i] -= move; f.cols[i + 1] += move;
      }
    }
  }
  // The brush lying on the ground drags snow with it — that is the sweeping.
  if (speed > 0.2 && b.y > 0) {
    const at = Math.min(SNOW_COLS - 1, Math.max(0, Math.floor((b.x / f.w) * SNOW_COLS)));
    const dir = b.vx >= 0 ? 1 : -1;
    const to = Math.min(SNOW_COLS - 1, Math.max(0, at + dir * 2));
    const taken = Math.min(f.cols[at], 0.5 + speed * 0.35);
    if (taken > 0 && at !== to) { f.cols[at] -= taken; f.cols[to] = Math.min(SNOW_MAX_H, f.cols[to] + taken); }
  }
  return f;
}

/* Where the cursor is, and how fast it moves. Given in band-local pixels. */
function snowSweep(x, y, dt) {
  const f = snow();
  const b = f.broom;
  const span = Math.max(0.008, dt / 1000);
  if (b.x > -50) { b.vx = ((x - b.x) / span) * 0.02; b.vy = ((y - b.y) / span) * 0.02; }
  b.x = x; b.y = y; b.at = Date.now();
  return f;
}

/* ---------------- painting ---------------- */
function snowPaint() {
  const band = els.snowBand, svg = els.snowField;
  if (!band || !svg) return;
  const on = snowOn();
  setHidden(band, !on);
  if (!on) { snowStop(); return; }
  const f = snow();
  const built = snowBuilt(f);
  const ground = f.h - 6;
  svg.setAttribute('viewBox', '0 0 ' + f.w + ' ' + f.h);
  svg.dataset.built = String(built);
  // The parts of the man appear as the mound passes them — a class each, so CSS can fade.
  for (const [cls, need] of [['has-base', 1], ['has-arms', 2], ['has-torso', 2], ['has-head', 3], ['has-face', 3], ['has-scarf', 4]]) svg.classList.toggle(cls, built >= need);
  band.dataset.built = String(built);
  document.documentElement.toggleAttribute('data-snow-full', built >= 4);
  // The mound as one path along the bottom of the band.
  const pile = els.sfPile;
  if (pile) {
    let d = 'M0 ' + ground;
    for (let i = 0; i < SNOW_COLS; i += 1) {
      const x0 = (i / SNOW_COLS) * f.w, x1 = ((i + 1) / SNOW_COLS) * f.w;
      d += ' L' + x0.toFixed(1) + ' ' + (ground - f.cols[i]).toFixed(1) + ' L' + x1.toFixed(1) + ' ' + (ground - f.cols[i]).toFixed(1);
    }
    pile.setAttribute('d', d + ' L' + f.w + ' ' + ground + ' Z');
  }
  // Three balls, sized by the snow that is really standing in the middle.
  const mid = f.w / 2;
  const m = snowMound(f);
  const rBase = Math.max(11, Math.min(26, 11 + (m - SNOW_STAGES[0]) * 0.5));
  const rTorso = rBase * 0.68;
  const rHead = rBase * 0.5;
  const shadow = els.sfShadow, base = els.sfBase, torso = els.sfTorso, head = els.sfHead;
  if (shadow) { shadow.setAttribute('cx', mid); shadow.setAttribute('cy', ground); shadow.setAttribute('rx', rBase * 1.7); }
  if (base) { base.setAttribute('cx', mid); base.setAttribute('cy', ground - rBase + 2); base.setAttribute('r', built >= 1 ? rBase : 0); }
  if (torso) { torso.setAttribute('cx', mid); torso.setAttribute('cy', ground - rBase * 2 + 2 - rTorso * 0.55); torso.setAttribute('r', built >= 2 ? rTorso : 0); }
  const arms = els.sfArms;
  if (arms) arms.setAttribute('transform', 'translate(' + mid + ' ' + (ground - rBase - rTorso * 0.5) + ')');
  if (head) { head.setAttribute('cx', mid); head.setAttribute('cy', ground - rBase * 2 - rTorso * 1.5 - rHead + 4); head.setAttribute('r', built >= 3 ? rHead : 0); }
  const face = els.sfFace;
  if (face && head) { face.setAttribute('transform', 'translate(' + mid + ' ' + (ground - rBase * 2 - rTorso * 1.5 - rHead + 4) + ')'); }
  // Flakes: one circle each, kept in step with the array without rebuilding the group.
  const box = els.sfFlakes;
  if (box) {
    while (box.childElementCount < f.flakes.length) box.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'circle'));
    while (box.childElementCount > f.flakes.length) box.removeChild(box.lastElementChild);
    const kids = box.children;
    for (let i = 0; i < f.flakes.length; i += 1) {
      const p = f.flakes[i], node = kids[i];
      node.setAttribute('cx', p.x.toFixed(1)); node.setAttribute('cy', p.y.toFixed(1));
      node.setAttribute('r', p.r.toFixed(1));
      node.setAttribute('opacity', p.y < 0 ? '0' : String(0.45 + Math.min(0.5, p.r / 4)));
    }
  }
  // The line under the man says what happened, in words and not in a percentage gauge.
  const pct = snowPercent(f);
  if (els.snowTitle) els.snowTitle.textContent = built >= 4 ? t('The finished snowman') : t('Swept snow');
  if (els.snowHint) els.snowHint.textContent = built >= 4 ? t('He is standing there because of the snow you pushed here.')
    : built === 0 ? t('Move the cursor over the band and sweep the snow to the middle — that is how he is made.')
      : t('{0} of the way up · {1} of snow in the middle', num(pct) + '%', num(Math.round(m)) + 'px');
  if (built >= 4 && !snowSeen) { snowSeen = true; toast(t('The snowman is finished · the snow is falling harder now'), 'ok'); }
  if (built < 4) snowSeen = false;
}

function snowLoop(now) {
  snowFrame = 0;
  const dt = snowLast ? (now - snowLast) / 1000 : 0.016;
  snowLast = now;
  snowStep(dt);
  snowPaint();
  if (snowOn()) snowFrame = requestAnimationFrame(snowLoop);
}
function snowStart() {
  // With less motion there is no falling snow: the field still holds what is already swept
  // and it still answers the cursor, but nothing moves on its own.
  if (snowFrame || typeof requestAnimationFrame !== 'function' || !snowOn() || st.settings.less_motion === true) return;
  snowLast = 0;
  snowFrame = requestAnimationFrame(snowLoop);
}
function snowStop() {
  if (snowFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(snowFrame);
  snowFrame = 0; snowLast = 0;
}

/* The man only stands in the snowy designs: show the band, and run or stop the world. */
function paintSnow() {
  const band = els.snowBand;
  if (!band) return;
  const on = snowOn();
  setHidden(band, !on);
  if (!on) { snowStop(); return; }
  const f = snow();
  const { w, h } = snowBox();
  if (w !== f.w || h !== f.h) { const cols = f.cols; snowField = snowNew(); snowField.cols = cols; snowSeed(snowField); }
  snowPaint();
  snowStart();
}

function bindSnow() {
  const band = els.snowBand;
  if (!band) return;
  snowLoad();
  snowSeed(snow());
  paintSnow();
  // The cursor is the only tool. It is read on the band itself, so nothing over the chat
  // has to be clickable and the drawing never eats a click.
  band.addEventListener('pointermove', (e) => {
    const box = band.getBoundingClientRect();
    snowSweep(e.clientX - (box.left || 0), e.clientY - (box.top || 0), 16);
    if (!snowFrame) { snowStep(0.05); snowPaint(); }   // a still field answers the cursor too
  });
  band.addEventListener('pointerleave', () => { const b = snow().broom; b.x = -99; b.y = -99; b.vx = 0; b.vy = 0; });
  // A shove: the whole top layer jumps, which is what a glove does to fresh snow.
  band.addEventListener('pointerdown', () => {
    if (!snowFrame) snowStep(0.02);
    const f = snow();
    for (const p of f.flakes) {
      if (Math.hypot(p.x - f.broom.x, p.y - f.broom.y) < SNOW_BROOM_R * 1.4) { p.vy -= 40; p.vx += (Math.random() - 0.5) * 40; }
    }
  });
  // The same game with the keys, for a hand that will not find the mouse.
  band.addEventListener('keydown', (e) => {
    const f = snow();
    const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const key = keys[e.key];
    if (!key) {
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); snowReset(); }
      return;
    }
    e.preventDefault();
    const x = f.broom.x > -50 ? f.broom.x + key[0] * 44 : f.w / 2 + key[0] * 44;
    const y = f.broom.y > -50 ? f.broom.y + key[1] * 16 : f.h - 24;
    snowSweep(x, y, 40);
    snowStep(0.05);
    snowPaint();
    if (!band.dataset.keyed) { band.dataset.keyed = '1'; toast(t('The keys move the broom; Backspace clears the snow.')); }
  });
  band.addEventListener('blur', () => { if (els.snowBand.dataset.keyed) snowSave(); });
  // Snow that was packed is worth keeping: it is written down when the hand stops moving.
  let save = 0;
  band.addEventListener('pointerup', () => { clearTimeout(save); save = setTimeout(snowSave, 600); });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { paintSnow(); }).observe(band);
}
