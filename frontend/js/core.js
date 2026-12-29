/* Atria UI · core: DOM helpers, icons, dates, toasts, dialogs.
 * The files in js/ are classic scripts that share one scope and are loaded in
 * the order listed in index.html. There is no build step. */
'use strict';

const els = {};

// Where the app keeps its own files (logs, downloads) is shown in Settings.
let appMeta = null;

// Where the project lives. tests/ui_harness.mjs compares this string with the
// `repository` line of Cargo.toml, so the two cannot drift apart.
const GH_REPO = 'https://github.com/Manixpcshot/atria-ai';
function ghVersion() { return String((appMeta && appMeta.version) || '').replace(/^v/, ''); }
// The four doors out of the app. The checks one is the honest answer to "is this slow
// because the work is heavy, or because it is broken": a running check says heavy.
function ghLinks() {
  const tag = ghVersion();
  return [
    { key: 'release', icon: 'star', href: GH_REPO + (tag ? '/releases/tag/v' + tag : '/releases'),
      text: tag ? t('Release v{0}', tag) : t('All releases') },
    { key: 'all', icon: 'list', href: GH_REPO + '/releases', text: t('Every version') },
    { key: 'checks', icon: 'bench', href: GH_REPO + '/actions', text: t('Builds and checks') },
    { key: 'issues', icon: 'ask', href: GH_REPO + '/issues/new', text: t('Report a problem') },
  ];
}

// A link out of the app, asked for by a click: the same anchor a person would
// press, so nothing needs a special permission.
function openExternal(url) {
  const a = document.createElement('a');
  a.href = String(url || '');
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  if (!a.href || a.href === 'about:blank') return;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* ---------------- DOM ---------------- */

// h('button.btn.primary', { type: 'button', onclick }, 'text', node, …)
// Strings always become text nodes, so model and user text can never be markup.
function h(spec, props, ...kids) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  if (tag === 'button') node.type = 'button';
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key === 'data') for (const [k, v] of Object.entries(value)) node.dataset[k] = v;
    else if (key === 'attrs') for (const [k, v] of Object.entries(value)) node.setAttribute(k, v);
    else if (key === 'cls') String(value).split(/\s+/).forEach((c) => c && node.classList.add(c));
    else node[key] = value;
  }
  for (const kid of kids.flat()) {
    if (kid === undefined || kid === null || kid === false || kid === '') continue;
    node.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

// Short form for a plain element with a class and text.
function mk(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Every icon is a <symbol> in the sprite at the top of index.html.
function icon(name) { return '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"/></svg>'; }
function iconEl(name, cls) {
  const box = document.createElement('span');
  box.className = 'ico' + (cls ? ' ' + cls : '');
  box.innerHTML = icon(name);
  return box;
}
function iconButton(name, title, onclick, cls) {
  return h('button.icon-btn', { cls, title, onclick, attrs: { 'aria-label': title } }, iconEl(name));
}
function setHidden(node, hidden) { if (node) node.classList.toggle('hidden', !!hidden); }

/* ---------------- text, numbers, dates ---------------- */

// Keeps a Latin fragment in its own direction inside a sentence.
function ltr(text) { return '\u2066' + text + '\u2069'; }
// Isolates text of unknown direction (chat titles, file names, project names).
function iso(text) { return '\u2068' + text + '\u2069'; }
function errText(e) { return engineText((e && e.message) || e || t('Unknown error')); }
function num(n) { return Number(n || 0).toLocaleString(LOCALE, { useGrouping: false }); }
function fmtN(n) {
  const v = Number(n || 0);
  if (v <= 999) return num(v);
  return t('{0}k', (v / 1000).toLocaleString(LOCALE, { maximumFractionDigits: v < 10000 ? 1 : 0 }));
}
function fmtBytes(n) {
  const v = Number(n || 0);
  if (v < 1024) return ltr(v + ' B');
  if (v < 1048576) return ltr(Math.max(1, Math.round(v / 1024)) + ' KB');
  // A gigabyte is worth a word of its own: a 3.5 GB file read out as "3337.9 MB" is a number
  // nobody can hold in their head.
  if (v < 1073741824) return ltr((v / 1048576).toFixed(1) + ' MB');
  return ltr((v / 1073741824).toFixed(1) + ' GB');
}
function clip(text, max) {
  const s = String(text || '');
  return s.length > max ? s.slice(0, max).trimEnd() + '…' : s;
}
function dayStart(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
// Whole calendar days between two moments. Rounded, because a day around a
// clock change has 23 or 25 hours.
function daysAgo(ts) { return Math.round((dayStart(Date.now()) - dayStart(ts)) / 86400000); }
function clockText(ts) { return new Date(ts).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }); }
function whenText(ts) {
  if (!ts) return '';
  const days = daysAgo(ts);
  if (days <= 0) return clockText(ts);
  if (days === 1) return t('Yesterday {0}', clockText(ts));
  if (days < 7) return new Date(ts).toLocaleDateString(LOCALE, { weekday: 'long' });
  return new Date(ts).toLocaleDateString(LOCALE, { dateStyle: LANG === 'fa' ? 'short' : 'medium' });
}
function fullDateText(ts) {
  return ts ? new Date(ts).toLocaleString(LOCALE, { dateStyle: 'long', timeStyle: 'short' }) : '';
}
function agoText(ts) {
  const min = Math.floor((Date.now() - Number(ts || 0)) / 60000);
  if (!ts || min < 0) return '';
  if (min < 1) return t('Just now');
  if (min < 60) return t('{0} min ago', num(min));
  if (min < 1440) return t('{0} h ago', num(Math.floor(min / 60)));
  return t('{0} day{s} ago', num(Math.floor(min / 1440)));
}

/* ---------------- clipboard ---------------- */

async function copyText(text) {
  const value = String(text || '');
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* the webview can refuse without focus; try the old way */ }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.className = 'copy-area';
    document.body.appendChild(area);
    area.select();
    const done = !!document.execCommand('copy');
    area.remove();
    return done;
  } catch { return false; }
}
// Shows the check mark only when the text really reached the clipboard.
async function copyWithFeedback(button, text) {
  const done = await copyText(text);
  if (!done) { toast(t('Not copied. Select the text and copy it by hand.'), 'err'); return false; }
  if (button && button.classList) {
    button.classList.add('done');
    setTimeout(() => button.classList.remove('done'), 1400);
  }
  return true;
}

/* ---------------- toasts ---------------- */

// opts.action = { label, run } adds one button (used for Undo).
let toastCount = 0;
function toast(message, kind, opts) {
  if (!els.toasts) return null;
  const text = String(message);
  const long = text.length > 90;
  const node = h('div.toast', { cls: (kind || '') + (long ? ' long' : ''), attrs: { role: kind === 'err' ? 'alert' : 'status' } },
    h('span.toast-text', { text }));
  const action = opts && opts.action;
  const life = (opts && opts.ms) || (action ? 8000 : long ? 6800 : 2800);
  let timer = 0;
  const leave = () => {
    clearTimeout(timer);
    node.classList.add('out');
    setTimeout(() => moveRows(els.toasts, () => node.remove()), 200);
  };
  if (action) node.appendChild(h('button.toast-action', { text: action.label, onclick: () => { leave(); action.run(); } }));
  if (long || action) node.appendChild(iconButton('close', t('Dismiss'), leave, 'toast-x'));
  timer = setTimeout(leave, life);
  node.addEventListener('mouseenter', () => clearTimeout(timer));
  node.addEventListener('mouseleave', () => { clearTimeout(timer); timer = setTimeout(leave, 2000); });
  node.dataset.row = String(++toastCount);
  moveRows(els.toasts, () => els.toasts.appendChild(node));
  while (els.toasts.children.length > 4) els.toasts.children[0].remove();
  return node;
}

/* ---------------- dialogs ---------------- */

// Open dialogs, oldest first. Escape and the backdrop close the last one.
const modalStack = [];

// opts.onClose runs however the dialog is closed; opts.focus gets the focus.
function openModal(m, opts) {
  if (!m) return;
  const at = modalStack.findIndex((x) => x.node === m);
  if (at >= 0) modalStack.splice(at, 1);
  modalStack.push({ node: m, back: document.activeElement || null, onClose: opts && opts.onClose });
  m.classList.remove('hidden');
  const target = (opts && opts.focus) || null;
  if (target && target.focus) setTimeout(() => target.focus(), 30);
}
function closeModal(m) {
  if (!m) return;
  m.classList.add('hidden');
  const at = modalStack.findIndex((x) => x.node === m);
  if (at < 0) return;
  const [entry] = modalStack.splice(at, 1);
  if (entry.onClose) entry.onClose();
  if (entry.back && entry.back.isConnected && entry.back.focus) entry.back.focus();
}
function topModal() { return modalStack.length ? modalStack[modalStack.length - 1].node : null; }
// Keeps Tab inside the open dialog.
function trapTab(event) {
  const top = topModal();
  if (!top || event.key !== 'Tab') return;
  const list = Array.from(top.querySelectorAll('button, input, textarea, select, summary, a[href]'))
    .filter((x) => !x.disabled && x.offsetParent !== null);
  if (!list.length) return;
  const first = list[0], last = list[list.length - 1];
  if (!top.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
  else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}

let askAnswer = null;
// The app's own question dialog. The desktop shell replaces window.confirm with
// an async native box, so `if (!confirm(…))` always continued, whatever the
// user answered. Every irreversible action asks here instead.
function ask({ title, body, yes, no, danger }) {
  if (!els.askModal) return Promise.resolve(false);
  if (askAnswer) askAnswer(false);
  els.askTitle.textContent = title;
  els.askBody.textContent = body || '';
  setHidden(els.askBody, !body);
  els.askYes.textContent = yes || t('Continue');
  els.askNo.textContent = no || t('Cancel');
  els.askYes.classList.toggle('danger', !!danger);
  els.askYes.classList.toggle('primary', !danger);
  return new Promise((resolve) => {
    const settle = (value) => {
      if (askAnswer !== settle) return;
      askAnswer = null;
      closeModal(els.askModal);
      resolve(value);
    };
    askAnswer = settle;
    els.askYes.onclick = () => settle(true);
    els.askNo.onclick = () => settle(false);
    // For a destructive question the safe button has the focus.
    openModal(els.askModal, { focus: danger ? els.askNo : els.askYes, onClose: () => settle(false) });
  });
}

/* ---------------- floating menus ---------------- */

// Places a menu next to its button and keeps it inside the window.
function placeMenu(menu, anchor) {
  if (menu.parentElement !== document.body) document.body.appendChild(menu);
  menu.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  const w = Math.min(menu.offsetWidth || 300, window.innerWidth - 16);
  // Nothing may slide under the title bar; everything needs room below it.
  const head = (document.querySelector('.titlebar')?.offsetHeight || 0) + 8;
  const box = Math.min(menu.offsetHeight || 320, window.innerHeight - head - 8);
  const from = LANG === 'fa' ? r.right - w : r.left; // the edge where reading starts
  const left = Math.min(Math.max(8, from), Math.max(8, window.innerWidth - w - 8));
  const above = r.top - box - 8;
  const top = above >= head ? above : Math.min(r.bottom + 8, window.innerHeight - box - 8);
  menu.style.left = left + 'px';
  menu.style.top = Math.max(head, top) + 'px';
  // It grows out of the button that opened it.
  menu.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px ${above >= head ? '100%' : '0'}`;
}
// Arrow keys, Home and End move between the buttons of a menu.
function menuKeys(menu, event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const list = Array.from(menu.querySelectorAll('button')).filter((b) => !b.disabled && !b.classList.contains('hidden') && b.offsetParent !== null);
  if (!list.length) return;
  event.preventDefault();
  const at = list.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
    : event.key === 'ArrowDown' ? (at + 1) % list.length : (at <= 0 ? list.length - 1 : at - 1);
  list[next].focus();
}
