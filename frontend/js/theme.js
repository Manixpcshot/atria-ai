/* Atria UI · the designs of the app. «Dawn» is the window with the horizon; day,
 * midnight and aurora are the same window under another sky (themes.css);
 * «terminal» is a session in a terminal: a prompt, one line per action with its
 * result under it, and the keys that go with that (theme-terminal.css). */
'use strict';

const THEME_NAMES = { auto: t('Auto'), dawn: t('Dawn'), day: t('Day'), midnight: t('Midnight'), aurora: t('Aurora'), christmas: t('Christmas'), cowork: t('Cowork'), snow: t('Snow'), claude: t('Claude'), linen: t('Linen'), moss: t('Moss'), iris: t('Iris'), ember: t('Ember'), sakura: t('Sakura'), terminal: t('Terminal'), neon: t('Neon'), graphite: t('Graphite'), norouz: t('Norouz'), yalda: t('Yalda') };
/* ---------------- the design that follows the clock ----------------
 * Eighteen palettes exist. scripts/theme-audit.mjs measures how far each one stands from its nearest
 * neighbour: the closest pair is 1.3 apart, the median is 2.7 and the widest is 4.4, on a scale the
 * script defines for itself (it compares colour tokens, not texture, type or rounding). That is why
 * new designs since then have been grown from behaviour and from a copied product face, not from
 * another hue. What was missing was not a colour but a reason to leave one: a window that is light
 * when the room is light and colourless at two in the morning, without anybody remembering to click.
 *
 * The spans are minutes from local midnight. Norouz, Yalda and Christmas win over the clock: those
 * three designs exist for their days and nothing else.
 */
const AUTO_SPANS = [[270, 480, 'dawn'], [480, 960, 'day'], [960, 1170, 'ember'], [1170, 1380, 'midnight'], [1380, 1440, 'graphite'], [0, 270, 'graphite']];
const AUTO_DAYS = [['norouz', 3, 20, 3, 24], ['yalda', 12, 20, 12, 22], ['christmas', 12, 24, 12, 26]];
function autoDesign(at) {
  const m = at.getMonth() + 1, d = at.getDate();
  for (const [name, m1, d1, m2, d2] of AUTO_DAYS) {
    const after = m > m1 || (m === m1 && d >= d1);
    const before = m < m2 || (m === m2 && d <= d2);
    if (m1 <= m2 ? after && before : after || before) return name;
  }
  const mins = at.getHours() * 60 + at.getMinutes();
  for (const [from, to, name] of AUTO_SPANS) if (mins >= from && mins < to) return name;
  return 'dawn';
}
function themeChoice() { return THEME_CHOICES.includes(st.settings.theme) ? st.settings.theme : 'dawn'; }
function theme(at) { const c = themeChoice(); return c === 'auto' ? autoDesign(at instanceof Date ? at : new Date()) : c; }
let autoTimer = 0;
let autoPainted = '';
// Called once a minute: nothing else notices the hour by itself. `now` is there so the test can
// advance the clock instead of waiting for it.
function autoTick(now) {
  if (themeChoice() !== 'auto') { autoPainted = ''; return ''; }
  const at = now instanceof Date ? now : new Date();
  const want = autoDesign(at);
  if (want === autoPainted) return want;
  const known = !!autoPainted;
  autoPainted = want;
  paintTheme(at);   // the same instant that caused the change paints it, so a test can move the clock
  if (known) toast(t('The clock changed the design: {0}', THEME_NAMES[want]));
  return want;
}
function watchAuto() { if (!autoTimer) autoTimer = setInterval(() => autoTick(), 60000); }
function terminalOn() { return theme() === 'terminal'; }
function setTheme(name, from) {
  if (!THEME_CHOICES.includes(name) || name === themeChoice()) return;
  st.settings.theme = name;
  saveSettings();
  autoPainted = name === 'auto' ? autoDesign(new Date()) : '';
  if (name === 'auto') watchAuto();
  changeLook(paintTheme, from);
}
function nextTheme() {
  setTheme(THEME_CHOICES[(THEME_CHOICES.indexOf(themeChoice()) + 1) % THEME_CHOICES.length]);
  toast(t('Design: {0}', THEME_NAMES[themeChoice() === 'auto' ? 'auto' : theme()]));
}
// All designs share the same elements, so changing the design needs no redraw,
// not even in the middle of an answer.
function paintTheme(at) {
  document.documentElement.dataset.theme = theme(at);
  document.querySelectorAll('input[name="theme"]').forEach((x) => { x.checked = x.value === themeChoice(); });
  paintWelcome();
  paintHints();
  paintSnow();      // the snow only lies over the chat in the snowy designs
  paintMarks();     // the one thing a design changes in place: which mark a model wears
  autosize();
  updateScrollButton();
}
// The other language needs every text of the page anew, so the page is loaded
// again and opens where the choice was made.
async function setLanguage(name) {
  if (name === LANG || !['en', 'fa'].includes(name)) return;
  const back = () => document.querySelectorAll('input[name="language"]').forEach((x) => { x.checked = x.value === LANG; });
  if (st.run) { back(); return toast(t('An answer is still being written. Change the language when it is done.'), 'warn'); }
  st.settings.language = name;
  saveSettings();
  localStorage.setItem(LS_LANG_SEEN, '1');
  sessionStorage.setItem('atria.reopen', els.settingsModal.classList.contains('hidden') ? '' : 'look');
  await flushChats();
  reloadPage();
}
function reloadPage() { window.location.reload(); }
// Said once: Atria was in Persian up to 0.32, and both languages are one click away.
function offerLanguage() {
  if (localStorage.getItem(LS_LANG_SEEN)) return;
  localStorage.setItem(LS_LANG_SEEN, '1');
  if (LANG === 'en') toast('Atria is in English now. آتریا فارسی هم هست.', '', { ms: 20000, action: { label: 'فارسی', run: () => setLanguage('fa') } });
}
function bindTheme() {
  document.querySelectorAll('input[name="language"]').forEach((x) => { x.checked = x.value === LANG; x.onchange = () => { if (x.checked) setLanguage(x.value); }; });
  document.querySelectorAll('input[name="theme"]').forEach((x) => { x.onchange = () => { if (x.checked) setTheme(x.value, x); }; });
  paintTheme();
  document.querySelectorAll('input[name="zoom"]').forEach((x) => { x.onchange = () => { if (x.checked) setZoom(Number(x.value)); }; });
  paintZoom();
  if (st.settings.zoom !== 1) applyZoom();
  bindSwitch(els.contrastVal, 'more_contrast', paintReading);
  bindSwitch(els.motionVal, 'less_motion', paintReading);
  paintReading();
  autoTick();          // in the auto choice, the window takes the design of this hour
  watchAuto();
}

/* ---------------- easier to read ---------------- */

// The webview scales the whole page, so menus and the layout stay right.
function applyZoom() {
  return window.__atria.ui_zoom({ factor: st.settings.zoom }).catch((e) => { console.error('ui_zoom:', e); toast(t('The text size did not change.'), 'err'); });
}
function paintZoom() { document.querySelectorAll('input[name="zoom"]').forEach((x) => { x.checked = Number(x.value) === st.settings.zoom; }); }
function setZoom(value) {
  if (!ZOOMS.includes(value) || value === st.settings.zoom) return;
  st.settings.zoom = value;
  saveSettings();
  paintZoom();
  applyZoom();
}
// Ctrl and + or −: one step; 0: back to normal.
function zoomKey(e) {
  const by = { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1, Digit0: 0, Numpad0: 0 }[e.code];
  if (by === undefined) return false;
  e.preventDefault();
  setZoom(by ? ZOOMS[ZOOMS.indexOf(st.settings.zoom) + by] : 1);
  return true;
}
// How a jump inside the page moves: at once for people who asked for less motion.
function glide() { return calm() ? 'auto' : 'smooth'; }
function paintReading() {
  const d = document.documentElement.dataset;
  if (st.settings.more_contrast) d.contrast = 'more'; else delete d.contrast;
  if (st.settings.less_motion) d.motion = 'less'; else delete d.motion;
}

/* ---------------- the welcome box ---------------- */

// The sun over the horizon, one character per pixel.
const SUNRISE = [
  '..........r..........',
  '....r...........r....',
  '......r.......r......',
  '.........sss.........',
  '.r.....sssssss.....r.',
  '......sssssssss......',
  '.....sssssssssss.....',
  'hhhhhhhhhhhhhhhhhhhhh',
  '..w..wwwwwwwwwww..w..',
  '.....w..wwwww..w.....',
];
function sunriseEl() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${SUNRISE[0].length} ${SUNRISE.length}`);
  svg.setAttribute('class', 'wl-art');
  svg.setAttribute('aria-hidden', 'true');
  SUNRISE.forEach((row, y) => {
    for (const m of row.matchAll(/([a-z])\1*/g)) {
      const r = document.createElementNS(NS, 'rect');
      for (const [k, v] of Object.entries({ x: m.index, y, width: m[0].length, height: 1, class: 'px-' + m[1] })) r.setAttribute(k, v);
      svg.appendChild(r);
    }
  });
  return svg;
}
// What a session starts with: the model and folder in use, two things worth
// knowing, and the way back into the last chats.
function paintWelcome() {
  if (!els.wlFacts || !terminalOn()) return;
  if (!els.wlArt.firstChild) els.wlArt.appendChild(sunriseEl());
  const codex = codexOn();
  const folder = codex ? workFolder() : projectFolder();
  els.wlFacts.replaceChildren(...[effModel(), folder].filter(Boolean).map((x) => h('bdi', { text: x, title: x, attrs: { dir: 'ltr' } })));
  const key = (text) => h('kbd', { text, attrs: { dir: 'ltr' } });
  const tips = codex
    ? [[key('@'), t('names a file in the message')], [key('Shift+Tab'), t('switches Codex access')]]
    : [[key('/'), t('lists every command')], [key('/code'), t('works on a code folder')]];
  const recent = [...st.chats].filter((c) => c.messages.length).sort((a, b) => chatTime(b) - chatTime(a)).slice(0, 3);
  els.wlList.replaceChildren(
    h('b', { text: t('Getting started') }), ...tips.map(([k, text]) => h('p', null, k, h('span', { text }))),
    h('hr'),
    h('b', { text: t('Recent chats') }),
    ...(recent.length ? recent.map((c) => h('button.wl-chat', { title: c.title, onclick: () => switchChat(c.id) },
      h('span', { text: c.title, attrs: { dir: 'auto' } }), h('small', { text: whenText(chatTime(c)) })))
      : [h('p', null, h('span', { text: t('No chats yet.') }))]));
}

/* ---------------- keys ---------------- */

// The line under the prompt names the keys that work right now.
function paintHints() {
  if (!els.keyHints || !terminalOn()) return;
  const codex = codexOn();
  const cycle = codex && st.settings.full_access_mode !== true;
  const list = [['/', t('Commands')], codex ? ['@', t('Files')] : null, cycle ? ['Shift+Tab', t('Access')] : null, codex ? ['Ctrl+`', t('Terminal')] : null, st.sending ? ['Esc', t('Stop')] : ['Ctrl+K', t('Search')]];
  els.keyHints.replaceChildren(...list.filter(Boolean).map(([k, text]) => h('span', null, h('kbd', { text: k, attrs: { dir: 'ltr' } }), text)));
}
const ACCESS_CYCLE = ['ask', 'auto', 'read'];
// Keys of the terminal design inside the message field. True when used.
function terminalKey(e) {
  if (!terminalOn()) return false;
  if (e.key === 'Tab' && e.shiftKey && codexOn() && st.settings.full_access_mode !== true) {
    e.preventDefault();
    setCodeAccess(ACCESS_CYCLE[(ACCESS_CYCLE.indexOf(codeAccess()) + 1) % ACCESS_CYCLE.length]);
    return true;
  }
  // The question above the prompt numbers its answers. A digit is an answer only
  // while the field is empty; otherwise it belongs to the message.
  const digit = /^Digit([123])$/.exec(e.code || '');
  if (digit && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !els.input.value && st.run && st.run.waiting) {
    e.preventDefault();
    [els.askBarYes, els.askBarAll, els.askBarNo][digit[1] - 1].click();
    return true;
  }
  return false;
}
// Escape with nothing open to close: refuse what is being asked, or stop the
// answer of this chat. True when used.
function terminalEscape() {
  const run = st.run;
  if (!terminalOn() || !run || run.chatId !== st.currentId) return false;
  if (run.waiting) els.askBarNo.click(); else if (!els.btnStop.disabled) stop();
  return true;
}

/* ---------------- the line under an action ---------------- */

const WORK_WORDS = [t('Thinking…'), t('Weighing options…'), t('Following clues…'), t('Untangling…'), t('Brewing tea…'), t('Leafing through…'), t('Wrestling with it…'), t('Drawing a map…'), t('Mulling it over…'), t('Dawning…')];
function workWord() { return WORK_WORDS[Math.floor(Math.random() * WORK_WORDS.length)]; }

const TAIL_LINES = 4;
// The result of a finished call in a few words, the way a person would report it.
function resultText(item) {
  const raw = String(item.out || '');
  const lines = clearMarkerOutput(raw).split('\n').filter((x) => x.trim());
  const cut = /\n…$/.test(raw.trimEnd());
  const count = (n) => (cut ? t('more than {0}', num(n)) : num(n));
  const took = item.ms >= 2000 ? t(', {0}', tookText(item.ms)) : '';
  const run = commandResult(item.name, raw);
  if (run) return (run.exit ? t('Exit code {0}', num(run.exit)) : cleanTerminal(run.text).trim() ? t('Ran') : t('Ran, no output')) + took;
  if (item.ok === false) return clip(engineText(lines[0]) || t('Error'), 220) + took;
  const stat = reviewKind(item.name) === 'edit' ? diffStat(raw) : null;
  if (stat) {
    const added = num(stat.added), removed = num(stat.removed);
    if (stat.added && stat.removed) return t('Added {0} line{s}, removed {1}', added, removed);
    return stat.added ? t('Added {0} line{s}', added) : stat.removed ? t('Removed {0} line{s}', removed) : t('No change');
  }
  switch (item.name) {
    case 'read_file': return t('Read {0} line{s}', count(raw.trimEnd().split('\n').length));
    case 'search_files': {
      const hits = lines.map((x) => /^(.+?):\d+:/.exec(x)).filter(Boolean);
      if (hits.length) return t('{0} result{s} in {1} file{s1}', count(hits.length), num(new Set(hits.map((x) => x[1])).size));
      break;
    }
    case 'web_search': case 'multi_search': {
      const hits = lines.filter((x) => /^\d+\. \S/.test(x)).length;
      if (hits) return t('{0} result{s}', count(hits));
      break;
    }
    case 'open_web_page': {
      const title = /^Title: (.+)$/m.exec(raw);
      if (title) return clip(title[1], 160) + took;
      break;
    }
    case 'list_files': case 'find_files': if (lines.length > 1) return t('{0} item{s}', count(lines.length)); break;
    default:
  }
  return lines.length === 1 && lines[0].length <= 160 ? saidByEngine(item, lines[0]) : t('Done{0}', took);
}
function setToolSum(card, text, tone) {
  const node = card.querySelector('.tool-sum');
  node.textContent = text;
  node.dataset.tone = tone || '';
}
// The end of what a command printed; the card opens to all of it.
function setToolTail(card, output) {
  const node = card.querySelector('.tool-tail');
  const lines = cleanTerminal(output, true).split('\n').filter((x) => x.replace(COLOUR_CODE, '').trim());
  const hidden = lines.length - TAIL_LINES;
  // A colour that began in a line above still counts.
  paintTerminal(node, (lines.slice(0, -TAIL_LINES).join('').match(COLOUR_CODE) || []).join('') + lines.slice(-TAIL_LINES).join('\n'));
  node.dataset.more = hidden > 0 ? t('… {0} line{s} before this', num(hidden)) : '';
  setHidden(node, !lines.length);
}
