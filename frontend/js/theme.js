/* Atria UI · the two designs of the app. «Dawn» is the window with the horizon;
 * «terminal» is a session in a terminal: a prompt, one line per action with its
 * result under it, and the keys that go with that. styles.css draws the first,
 * theme-terminal.css the second. */
'use strict';

const THEMES = ['dawn', 'terminal'];
function theme() { return THEMES.includes(st.settings.theme) ? st.settings.theme : 'dawn'; }
function terminalOn() { return theme() === 'terminal'; }
function setTheme(name) {
  if (!THEMES.includes(name) || name === theme()) return;
  st.settings.theme = name;
  saveSettings();
  paintTheme();
}
function toggleTheme() { setTheme(terminalOn() ? 'dawn' : 'terminal'); }
// Both designs share the same elements, so changing the design needs no redraw,
// not even in the middle of an answer.
function paintTheme() {
  document.documentElement.dataset.theme = theme();
  document.querySelectorAll('input[name="theme"]').forEach((x) => { x.checked = x.value === theme(); });
  paintWelcome();
  paintHints();
  autosize();
  updateScrollButton();
}
function bindTheme() {
  document.querySelectorAll('input[name="theme"]').forEach((x) => { x.onchange = () => { if (x.checked) setTheme(x.value); }; });
  paintTheme();
  document.querySelectorAll('input[name="zoom"]').forEach((x) => { x.onchange = () => { if (x.checked) setZoom(Number(x.value)); }; });
  paintZoom();
  if (st.settings.zoom !== 1) applyZoom();
  bindSwitch(els.contrastVal, 'more_contrast', paintReading);
  bindSwitch(els.motionVal, 'less_motion', paintReading);
  paintReading();
}

/* ---------------- easier to read ---------------- */

// The webview scales the whole page, so menus and the layout stay right.
function applyZoom() {
  return window.__atria.ui_zoom({ factor: st.settings.zoom }).catch((e) => { console.error('ui_zoom:', e); toast('اندازهٔ نوشته‌ها عوض نشد.', 'err'); });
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
function glide() { return st.settings.less_motion || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'; }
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
    ? [[key('@'), 'نام یک فایل را در پیام می‌آورد'], [key('Shift+Tab'), 'دسترسی کدکس را عوض می‌کند']]
    : [[key('/'), 'همهٔ دستورها را نشان می‌دهد'], [key('/code'), 'روی یک پوشهٔ کد کار می‌کند']];
  const recent = [...st.chats].filter((c) => c.messages.length).sort((a, b) => chatTime(b) - chatTime(a)).slice(0, 3);
  els.wlList.replaceChildren(
    h('b', { text: 'برای شروع' }), ...tips.map(([k, text]) => h('p', null, k, h('span', { text }))),
    h('hr'),
    h('b', { text: 'گفتگوهای اخیر' }),
    ...(recent.length ? recent.map((c) => h('button.wl-chat', { title: c.title, onclick: () => switchChat(c.id) },
      h('span', { text: c.title, attrs: { dir: 'auto' } }), h('small', { text: whenText(chatTime(c)) })))
      : [h('p', null, h('span', { text: 'هنوز گفتگویی نیست.' }))]));
}

/* ---------------- keys ---------------- */

// The line under the prompt names the keys that work right now.
function paintHints() {
  if (!els.keyHints || !terminalOn()) return;
  const codex = codexOn();
  const cycle = codex && st.settings.full_access_mode !== true;
  const list = [['/', 'دستورها'], codex ? ['@', 'فایل‌ها'] : null, cycle ? ['Shift+Tab', 'دسترسی'] : null, st.sending ? ['Esc', 'توقف'] : ['Ctrl+K', 'جست‌وجو']];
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

const WORK_WORDS = ['فکر کردن', 'سبک‌سنگین کردن', 'سرنخ گرفتن', 'گره باز کردن', 'چای دم کردن', 'ورق زدن', 'کلنجار رفتن', 'نقشه کشیدن', 'مزه‌مزه کردن', 'سپیده زدن'];
function workWord() { return 'در حال ' + WORK_WORDS[Math.floor(Math.random() * WORK_WORDS.length)] + '…'; }

const TAIL_LINES = 4;
// The result of a finished call in a few words, the way a person would report it.
function resultText(item) {
  const raw = String(item.out || '');
  const lines = clearMarkerOutput(raw).split('\n').filter((x) => x.trim());
  const cut = /\n…$/.test(raw.trimEnd());
  const count = (n, what) => (cut ? 'بیش از ' : '') + faNum(n) + ' ' + what;
  const took = item.ms >= 2000 ? '، ' + tookText(item.ms) : '';
  const run = commandResult(item.name, raw);
  if (run) return (run.exit ? 'کد خروجی ' + faNum(run.exit) : cleanTerminal(run.text).trim() ? 'اجرا شد' : 'اجرا شد، بدون خروجی') + took;
  if (item.ok === false) return clip(lines[0] || 'خطا', 220) + took;
  const stat = reviewKind(item.name) === 'edit' ? diffStat(raw) : null;
  if (stat) return [stat.added ? faNum(stat.added) + ' خط اضافه' : '', stat.removed ? faNum(stat.removed) + ' خط حذف' : ''].filter(Boolean).join(' و ') + (stat.added || stat.removed ? ' شد' : 'بی‌تغییر');
  switch (item.name) {
    case 'read_file': return count(raw.trimEnd().split('\n').length, 'خط خوانده شد');
    case 'search_files': {
      const hits = lines.map((x) => /^(.+?):\d+:/.exec(x)).filter(Boolean);
      if (hits.length) return count(hits.length, 'نتیجه') + ' در ' + faNum(new Set(hits.map((x) => x[1])).size) + ' فایل';
      break;
    }
    case 'list_files': case 'find_files': if (lines.length > 1) return count(lines.length, 'مورد'); break;
    default:
  }
  return lines.length === 1 && lines[0].length <= 160 ? lines[0] : 'انجام شد' + took;
}
function setToolSum(card, text, tone) {
  const node = card.querySelector('.tool-sum');
  node.textContent = text;
  node.dataset.tone = tone || '';
}
// The end of what a command printed; the card opens to all of it.
function setToolTail(card, output) {
  const node = card.querySelector('.tool-tail');
  const lines = cleanTerminal(output).split('\n').map((x) => x.trimEnd()).filter(Boolean);
  const hidden = lines.length - TAIL_LINES;
  node.textContent = lines.slice(-TAIL_LINES).join('\n');
  node.dataset.more = hidden > 0 ? `… ${faNum(hidden)} خط پیش از این` : '';
  setHidden(node, !lines.length);
}
