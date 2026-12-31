/* Atria UI · composer: writing, attachments, snippets, modes and the ⋯ menu */
'use strict';

/* ---------------- writing and sending ---------------- */

function autosize() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(200, els.input.scrollHeight) + 'px';
  const files = [...st.pendingImgs, ...st.pendingFiles];
  els.btnSend.disabled = (!els.input.value.trim() && !files.length) || files.some((x) => x.loading);
}
// Opens the exact setting that is missing and says what it is.
function readyToSend() {
  const conn = activeConn();
  const problem = connProblem(conn);
  if (!problem) return true;
  openConns(conn ? conn.id : null);
  toast(conn ? t('{0} is not ready yet: {1}', iso(conn.name), problem) : t('Create a connection to get started.'), 'warn');
  return false;
}
function send() {
  const text = expandSnippet(els.input.value).trim();
  const images = st.pendingImgs.slice();
  const files = st.pendingFiles.slice();
  if (!text && !images.length && !files.length) return;
  if ([...images, ...files].some((x) => x.loading)) return toast(t('An attachment is still being read.'), 'warn');
  if (st.sending) {
    // The words are not thrown away any more: this chat can hold a line until the answer lands.
    if (queueMessage(text, images, files)) { els.input.value = ''; clearAttach(); autosize(); }
    return;
  }
  if (!currentChat()) newChat(true);
  if (!readyToSend()) return;
  const chat = currentChat();
  const message = { role: 'user', text, plain: text, ts: Date.now() };
  if (images.length) message.images = images;
  if (files.length) message.files = files;
  chat.messages.push(message);
  if (chat.title === DEFAULT_TITLE) {
    chat.title = clip((text || (files[0] || images[0]).name || t('Attachment')).replace(/\s+/g, ' '), 48);
  }
  saveChats(chat.id);
  closeSearch();
  closeSnippetMenu();
  closeMention();
  const sent = messageEl(message);
  sent.classList.add('fresh');
  els.messages.appendChild(sent);
  els.input.value = '';
  clearAttach();
  startTurn();
  syncModeNote();
}

/* ---------------- the short queue ----------------
 * An answer can take minutes. The next question comes while it is still being written, and
 * until now the box refused it and the words were lost. Three lines wait here, in the open:
 * numbered, readable, and sent in order the moment the turn ends.
 *
 * It lives in memory only — a restart drops the queue, and nothing pretends otherwise. A draft
 * in the box always comes first: flush waits until the box is empty.
 */
const QUEUE_MAX = 3;
function queuedFor(id) { return (st.queue || []).filter((x) => x.chatId === id); }
function queueMessage(text, images, files) {
  const chat = currentChat();
  if (!chat) { toast(t('This chat has no answer running.'), 'warn'); return false; }
  if (st.run && st.run.chatId !== chat.id) { toast(t('An answer in another chat is still being written.'), 'warn'); return false; }
  if (queuedFor(chat.id).length >= QUEUE_MAX) { toast(t('The queue holds {0} lines. Wait for this answer.', num(QUEUE_MAX)), 'warn'); return false; }
  st.queue = st.queue || [];
  st.queue.push({ id: uid('q'), chatId: chat.id, text, images: images || [], files: files || [], ts: Date.now() });
  paintQueue();
  toast(t('Queued: {0}', clip(text || t('Attachment'), 48)));
  return true;
}
function paintQueue() {
  const strip = els.queueStrip, list = els.queueList;
  if (!strip || !list) return;
  const items = queuedFor(st.currentId);
  setHidden(strip, !items.length);
  if (!items.length) { list.replaceChildren(); return; }
  els.queueCount.textContent = t('Waiting for this answer · {0}', num(items.length));
  list.replaceChildren(...items.map((x, i) => h('div.q-row', {},
    h('i.q-n', { text: num(i + 1) }),
    h('span.q-text', { text: x.text || t('Attachment'), title: x.text || '' }),
    h('button.q-btn', { type: 'button', title: t('Back to the box'), onclick: () => unqueue(x.id) }, iconEl('edit', 'ic')),
    h('button.q-btn', { type: 'button', title: t('Drop it'), onclick: () => drop(x.id) }, iconEl('close', 'ic')))));
}
function unqueue(id) {
  const item = (st.queue || []).find((x) => x.id === id);
  if (!item) return;
  st.queue = st.queue.filter((x) => x.id !== id);
  els.input.value = els.input.value ? els.input.value + '\n' + item.text : item.text;
  if (item.images.length) st.pendingImgs.push(...item.images);
  if (item.files.length) st.pendingFiles.push(...item.files);
  renderAttachTray();
  paintQueue();
  autosize();
  els.input.focus();
}
function drop(id) {
  st.queue = (st.queue || []).filter((x) => x.id !== id);
  paintQueue();
}
// Called when a turn ends. Nothing is sent over a draft, and nothing is sent while another
// chat's answer is the one still running.
function flushQueue() {
  if (st.flushing || st.sending || st.run) return;
  const items = queuedFor(st.currentId);
  if (!items.length) return;
  if (els.input.value.trim() || st.pendingImgs.length || st.pendingFiles.length) return;
  const item = items[0];
  st.queue = st.queue.filter((x) => x.id !== item.id);
  st.flushing = true;
  try {
    els.input.value = item.text;
    if (item.images.length) st.pendingImgs.push(...item.images);
    if (item.files.length) st.pendingFiles.push(...item.files);
    renderAttachTray();
    paintQueue();
    send();
  } finally { st.flushing = false; }
}

/* ---------------- attachments ---------------- */

const MAX_IMGS = 4;
const MAX_IMG_BYTES = 4500 * 1024;
const MAX_FILES = 8;
const MAX_TEXT_FILE_BYTES = 200 * 1024;
const MAX_BIN_FILE_BYTES = 10 * 1024 * 1024;
const IMG_MEDIA = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const TEXT_EXT = /(?:^|\.)(txt|md|markdown|rs|js|cjs|mjs|ts|jsx|tsx|py|rb|go|java|kt|c|cc|cpp|h|hpp|cs|php|pl|lua|sh|bash|bat|ps1|sql|json|json5|ya?ml|toml|ini|cfg|conf|xml|html?|css|scss|csv|tsv|log|env|gitignore|dockerfile|makefile|svelte|vue|tex|r|svg|swift|dart|scala|ipynb|lock|patch|diff|srt|vtt|rst|gradle|properties|proto|graphql)$/i;
function isTextFile(name, type) { return /^text\//.test(type || '') || TEXT_EXT.test(name || ''); }
function imageMedia(name) { return IMG_MEDIA[(/\.([a-z]+)$/i.exec(name || '') || ['', ''])[1].toLowerCase()] || ''; }

function attachAllowed() {
  const conn = activeConn();
  if (!conn || conn.kind !== 'deepseek_web') return true;
  toast(t('The DeepSeek web account cannot take files or images. Choose another connection for this.'), 'warn');
  return false;
}
// Takes a place in the tray at once, so the limit holds even while several
// files are still being read. Returns null when the tray is full.
function reserve(list, max, what, entry) {
  if (list.length >= max) { toast(t('At most {0} {1}s per message.', num(max), what), 'warn'); return null; }
  const slot = { ...entry, loading: true };
  list.push(slot);
  renderAttachTray();
  return slot;
}
function settle(slot, values) { delete slot.loading; Object.assign(slot, values); renderAttachTray(); }
function dropSlot(slot, reason) {
  st.pendingImgs = st.pendingImgs.filter((x) => x !== slot);
  st.pendingFiles = st.pendingFiles.filter((x) => x !== slot);
  renderAttachTray();
  if (reason) toast(iso(slot.name) + ': ' + reason, 'err');
}
function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const m = /^data:([^;,]*)[^,]*;base64,(.*)$/s.exec(String(reader.result || ''));
      if (m) resolve({ media: m[1], data: m[2] }); else reject(new Error(t('The file could not be read')));
    };
    reader.onerror = () => reject(new Error(t('The file could not be read')));
    reader.readAsDataURL(file);
  });
}
async function stashBinary(slot, base64) {
  const { path, text } = await window.__atria.files_stash(slot.name, base64);
  settle(slot, text ? { path, text } : { path });
  if (!text && /\.(pdf|docx|xlsx)$/i.test(slot.name)) toast(t('{0}: no text found in this file. It may be only a scanned image.', iso(slot.name)), 'warn');
}
async function addUploadFiles(files) {
  const list = Array.from(files || []);
  if (!list.length || !attachAllowed()) return;
  await Promise.all(list.map(async (f) => {
    const name = f.name || t('file');
    const media = IMG_MEDIA[(f.type || '').split('/')[1]] || imageMedia(name);
    if (media) {
      if (f.size > MAX_IMG_BYTES) return toast(t('{0}: the image is larger than 4.5 MB.', iso(name)), 'warn');
      const slot = reserve(st.pendingImgs, MAX_IMGS, t('image'), { name });
      if (!slot) return;
      try { settle(slot, { media, data: (await readBase64(f)).data }); } catch (e) { dropSlot(slot, errText(e)); }
      return;
    }
    if (f.size > MAX_BIN_FILE_BYTES) return toast(t('{0}: the file is larger than 10 MB.', iso(name)), 'warn');
    const asText = isTextFile(name, f.type) && f.size <= MAX_TEXT_FILE_BYTES;
    const slot = reserve(st.pendingFiles, MAX_FILES, t('file'), { name, size: f.size, kind: asText ? 'text' : 'binary' });
    if (!slot) return;
    try {
      if (asText) settle(slot, { text: String(await f.text()) });
      else await stashBinary(slot, (await readBase64(f)).data);
    } catch (e) { dropSlot(slot, errText(e)); }
  }));
}
// Files dropped on the window arrive as paths; the engine reads them.
async function onFilesDropped(paths) {
  if (!paths.length || !attachAllowed()) return;
  let results = [];
  try { results = await window.__atria.invoke('files_read', { paths }) || []; }
  catch (e) { return toast(t('Could not read the files: {0}', errText(e)), 'err'); }
  for (const f of results) {
    const media = f.kind === 'image' ? imageMedia(f.name) : '';
    if (f.error) toast(iso(f.name) + ': ' + f.error, 'warn');
    else if (f.kind === 'image' && !media) toast(t('{0}: this kind of image is not supported.', iso(f.name)), 'warn');
    else if (f.kind === 'image' && f.b64) {
      const slot = reserve(st.pendingImgs, MAX_IMGS, t('image'), { name: f.name });
      if (slot) settle(slot, { media, data: f.b64 });
    } else {
      const slot = reserve(st.pendingFiles, MAX_FILES, t('file'), { name: f.name, size: f.size, kind: f.kind === 'text' ? 'text' : 'binary' });
      if (!slot) continue;
      if (slot.kind === 'text') settle(slot, { text: String(f.text || '') });
      else await stashBinary(slot, f.b64 || '').catch((e) => dropSlot(slot, errText(e)));
    }
  }
  els.input.focus();
}
function renderAttachTray() {
  if (!els.imgTray) return;
  els.imgTray.innerHTML = '';
  setHidden(els.imgTray, !st.pendingImgs.length && !st.pendingFiles.length);
  const x = (slot) => iconButton('close', t('Remove attachment'), () => dropSlot(slot), 'img-x');
  for (const im of st.pendingImgs) {
    els.imgTray.appendChild(h('div.img-chip', { cls: im.loading ? 'loading' : '', title: im.name },
      im.data ? h('img', { alt: im.name || '', src: 'data:' + im.media + ';base64,' + im.data }) : null, x(im)));
  }
  for (const fl of st.pendingFiles) {
    els.imgTray.appendChild(h('div.file-chip', { cls: fl.loading ? 'loading' : '', title: fl.name },
      iconEl('file'), h('span', { text: fl.name, attrs: { dir: 'auto' } }), h('small', { text: fl.loading ? t('Reading…') : fmtBytes(fl.size) }), x(fl)));
  }
  autosize();
}
function clearAttach() { st.pendingImgs = []; st.pendingFiles = []; renderAttachTray(); }

/* ---------------- «/» : commands and snippets ---------------- */

const LS_SNIPS = 'atria.snippets.v1';
const SNIP_NAME = '[\\p{L}\\p{N}_.\\-\\u200c]';
let snipsCache = null;
let snipMenu = null;
let snipSel = 0;
let snipEditing = '';

function snippets() {
  if (snipsCache) return snipsCache;
  try { snipsCache = JSON.parse(localStorage.getItem(LS_SNIPS) || '[]'); } catch { snipsCache = []; }
  snipsCache = (Array.isArray(snipsCache) ? snipsCache : []).filter((x) => x && x.name);
  return snipsCache;
}
function saveSnippets() {
  try { localStorage.setItem(LS_SNIPS, JSON.stringify(snippets())); }
  catch (e) { toast(t('Snippet not saved: {0}', errText(e)), 'err'); }
}
// The «/name» being typed at the start of the composer, or null.
function snippetName() {
  const m = new RegExp('^\\s*/(' + SNIP_NAME + '*)$', 'u').exec(els.input.value);
  return m ? m[1] : null;
}
// What the app can do by name. A snippet with the same name comes first.
const SLASH = [
  ['new', t('New chat'), () => newChat()],
  ['model', t('Choose a model'), () => openModelMenu()],
  ['resume', t('Go back to an earlier chat'), () => openCmdk()],
  ['code', t('Codex: work on a code folder'), () => setCodex(true)],
  ['chat', t('Normal chat'), () => setCodex(false)],
  ['project', t("Choose this chat's project"), () => openProjectMenu()],
  ['think', t("Show or hide the model's thinking"), () => { toggleThinking(); toast(st.settings.thinking ? t("The model's thinking is shown.") : t("The model's thinking is hidden."), 'ok'); }],
  // The names come from the designs themselves, so a new one is listed without a rewrite.
  ['theme', t('Next design: {0}', Object.values(THEME_NAMES).join(t(', '))), () => nextTheme()],
  ['memory', t('Long-term memory'), () => openMemory()],
  ['schedule', t('Schedule'), () => openSchedule()],
  ['snippets', t('Snippets'), () => openSnippets()],
  ['tools', t('Choose which tools this chat may use'), () => openToolsetMenu()],
  // One row: the menu of the three configs opens, like the tool set next to it.
  ['tier', t('Choose how hard the model should work'), () => openTierMenu()],
  ['skill', t('Build a new skill with Atria'), () => openSkillsStudio(true)],
  ['settings', t('Settings'), () => openSettings()],
].map(([name, text, run]) => ({ name, text, run }));
function matchingSnippets() {
  const name = snippetName();
  if (name === null) return [];
  const own = snippets();
  return [...own, ...SLASH.filter((x) => !own.some((s) => foldText(s.name) === x.name))].filter((x) => foldText(x.name).startsWith(foldText(name)));
}
// Replaces a complete «/name» at the start with its text, with or without
// words after it.
function expandSnippet(value) {
  const m = new RegExp('^\\s*/(' + SNIP_NAME + '+)(?=\\s|$)', 'u').exec(value);
  const hit = m && snippets().find((x) => foldText(x.name) === foldText(m[1]));
  return hit ? hit.text + value.slice(m[0].length) : value;
}
function closeSnippetMenu() {
  if (snipMenu) snipMenu.remove();
  snipMenu = null;
  snipSel = 0;
}
function paintSnippetMenu() {
  const items = matchingSnippets();
  if (!items.length) return closeSnippetMenu();
  if (!snipMenu) {
    snipMenu = h('div.snippet-menu', { attrs: { role: 'listbox', 'aria-label': t('Commands and snippets') } });
    els.input.closest('.composer').appendChild(snipMenu);
  }
  snipSel = Math.min(snipSel, items.length - 1);
  snipMenu.innerHTML = '';
  items.forEach((it, i) => snipMenu.appendChild(h('div.sm-item', {
    cls: i === snipSel ? 'sel' : '', attrs: { role: 'option', 'aria-selected': String(i === snipSel) },
    onmousedown: (e) => { e.preventDefault(); applySnippet(it); },
  }, h('span.sm-name', { text: '/' + it.name, attrs: { dir: 'ltr' } }), h('span.sm-prev', { text: clip(it.text.replace(/\s+/g, ' '), 90), attrs: { dir: 'auto' } }))));
  const sel = snipMenu.querySelector('.sel');
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
}
function applySnippet(it) {
  els.input.value = it.run ? '' : it.text;
  closeSnippetMenu();
  autosize();
  els.input.focus();
  // After this click or key is over: it would close a menu that opens now.
  if (it.run) setTimeout(it.run, 0);
}
// True when the open menu used the key, so the composer must not act on it.
function snippetKey(e) {
  if (!snipMenu) return false;
  const items = matchingSnippets();
  if (!items.length) return false;
  if (e.key === 'ArrowDown') snipSel = (snipSel + 1) % items.length;
  else if (e.key === 'ArrowUp') snipSel = (snipSel - 1 + items.length) % items.length;
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSnippetMenu(); return true; }
  else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); applySnippet(items[snipSel]); return true; }
  else return false;
  e.preventDefault();
  paintSnippetMenu();
  return true;
}

function openSnippets() {
  editSnippet('');
  openModal(els.snippetsModal);
}
function editSnippet(name) {
  const it = snippets().find((x) => x.name === name);
  snipEditing = it ? it.name : '';
  els.snipName.value = it ? it.name : '';
  els.snipText.value = it ? it.text : '';
  els.snipTitle.textContent = it ? t('Edit {0}', ltr('/' + it.name)) : t('New snippet');
  setHidden(els.snipDelete, !it);
  setHidden(els.snipNew, !it);
  renderSnippetList();
}
function renderSnippetList() {
  els.snipList.innerHTML = '';
  if (!snippets().length) els.snipList.appendChild(h('div.empty-note', { text: t('Save text you write often here, then call it with “/name”.') }));
  for (const it of snippets()) {
    els.snipList.appendChild(h('button.snip-item', { cls: it.name === snipEditing ? 'active' : '', title: clip(it.text, 400), onclick: () => editSnippet(it.name) },
      h('span.sn-name', { text: '/' + it.name, attrs: { dir: 'ltr' } }), h('span.sn-prev', { text: clip(it.text.replace(/\s+/g, ' '), 90), attrs: { dir: 'auto' } })));
  }
}
function saveSnippet() {
  const name = String(els.snipName.value || '').trim().replace(/^\//, '').toLowerCase();
  const text = String(els.snipText.value || '');
  if (!new RegExp('^' + SNIP_NAME + '{1,40}$', 'u').test(name)) return toast(t('The name must be 1 to 40 characters without spaces: letters, numbers, dot, dash and underscore.'), 'warn');
  if (!text.trim()) return toast(t('The text is empty.'), 'warn');
  const items = snippets();
  if (name !== snipEditing && items.some((x) => x.name === name)) return toast(t('You already have a snippet with this name.'), 'warn');
  const old = items.find((x) => x.name === snipEditing);
  if (old) { old.name = name; old.text = text; } else items.push({ name, text });
  saveSnippets();
  editSnippet(name);
  toast(t('{0} saved.', ltr('/' + name)), 'ok');
}
function deleteSnippet() {
  const items = snippets();
  const at = items.findIndex((x) => x.name === snipEditing);
  if (at < 0) return;
  const [gone] = items.splice(at, 1);
  saveSnippets();
  editSnippet('');
  toast(t('{0} deleted.', ltr('/' + gone.name)), '', { action: { label: t('Undo'), run: () => {
    if (snippets().some((x) => x.name === gone.name)) return;
    snippets().push(gone);
    saveSnippets();
    editSnippet(gone.name);
  } } });
}

/* ---------------- modes ---------------- */

function setCodex(on) {
  if (codexOn() === on) return;
  st.settings.codex = on;
  saveSettings();
  const chat = currentChat();
  if (chat) { chat.codex = on; saveChats(chat.id); }
  syncChips();
  els.input.focus();
}
function toggleThinking() {
  st.settings.thinking = !st.settings.thinking;
  els.thinkVal.checked = st.settings.thinking;
  saveSettings();
  syncChips();
}
function syncChips() {
  const codex = codexOn();
  const full = st.settings.full_access_mode === true;
  const press = (btn, on) => { if (!btn) return; btn.classList.toggle('on', on); btn.setAttribute(btn.getAttribute('role') === 'menuitemcheckbox' ? 'aria-checked' : 'aria-pressed', String(on)); };
  press(els.codexChatBtn, !codex);
  press(els.codexCodeBtn, codex);
  press(els.chipThink, !!st.settings.thinking);
  press(els.fullAccessIndicator, full);
  if (els.codexSwitch) els.codexSwitch.classList.toggle('codex-on', codex);
  els.input.placeholder = codex ? t('What should I build, review or fix? Name a file with @') : t('Write a message…');
  if (!codex) closeMention();
  syncModeNote();
  paintAccessPick();
  paintHome();
  paintHints();
  syncBench();
}
// What the user should know before sending: Full Access for as long as it is on,
// and in Codex whatever is missing. The access itself has its own button.
function syncModeNote() {
  if (!els.modeNote) return;
  const codex = codexOn();
  const full = st.settings.full_access_mode === true;
  const folder = projectFolder();
  const terminal = st.settings.terminal_tools !== false;
  // The home screen of Codex offers the folders itself.
  const home = !(currentChat() && currentChat().messages.length);
  const shown = full || (codex && ((!folder && !home) || !terminal));
  setHidden(els.modeNote, !shown);
  if (!shown) return;
  els.modeNote.dataset.tone = full ? 'warn' : '';
  els.modeNoteText.textContent = full
    ? t('Full Access is on: all tools work without asking.')
    : !terminal ? t('The terminal is off in Settings, so Codex runs no commands.') : t('No folder chosen. Codex is working in the Atria workspace.');
  els.modeNoteBtn.textContent = full ? t('Turn off') : !terminal ? t('Turn it on') : t('Choose folder');
  els.modeNoteBtn.onclick = (e) => { e.stopPropagation(); if (full) setFullAccessMode(false); else if (!terminal) openSettings('access'); else openProjectMenu(); };
}

/* ---------------- ⋯ menu ---------------- */

function closeMoreMenu() {
  setHidden(els.moreMenu, true);
  els.btnMore.classList.remove('open');
  els.btnMore.setAttribute('aria-expanded', 'false');
}
function openMoreMenu() {
  setHidden(els.moreMenu, false);
  els.btnMore.classList.add('open');
  els.btnMore.setAttribute('aria-expanded', 'true');
}
async function pasteClipboard() {
  try {
    const text = String(await window.__atria.invoke('clipboard_read', {}) || '');
    if (!text) return toast(t('There is no text on the clipboard.'), 'warn');
    els.input.value = (els.input.value ? els.input.value + '\n' : '') + text;
    autosize();
    els.input.focus();
  } catch (e) { toast(t('Could not read the clipboard: {0}', errText(e)), 'warn'); }
}

let dictation = null;
function toggleDictation() {
  if (dictation) { try { dictation.stop(); } catch {} return; }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return toast(t('Dictation is not available on this system.'), 'warn');
  const rec = new Recognition();
  const finish = () => { dictation = null; els.btnMic.classList.remove('on'); };
  rec.lang = LANG === 'fa' ? LOCALE : navigator.language || LOCALE;
  rec.onresult = (ev) => {
    const text = Array.from(ev.results || []).map((r) => r[0] && r[0].transcript || '').join(' ').trim();
    if (!text) return;
    els.input.value = (els.input.value ? els.input.value + ' ' : '') + text;
    autosize();
  };
  rec.onerror = (ev) => { finish(); if (ev.error !== 'aborted') toast(ev.error === 'no-speech' ? t('I did not hear anything.') : t('Dictation failed: {0}', ltr(ev.error || '?')), 'warn'); };
  rec.onend = finish;
  try {
    rec.start();
    dictation = rec;
    els.btnMic.classList.add('on');
    toast(t('Go ahead and speak. Press the dictation button again to finish.'), 'ok');
  } catch (e) { finish(); toast(t('Dictation did not start: {0}', errText(e)), 'err'); }
}

/* ---------------- dictation on this computer ---------------- */

// One recording at a time. The object holds what was already in the box when the button
// was pressed and what the recognizer has written on top of it, which is the only way to
// know whether the person has typed meanwhile — and their typing must never be eaten.
let voiceRun = null;
let voiceTick = null;

function voiceArgs() {
  const threads = Math.max(0, Math.min(32, Number(st.settings.voice_threads) || 0));
  const beam = Math.min(8, Math.max(1, Number(st.settings.voice_beam) || 3));
  return { pack: String(st.settings.voice_pack || ''), lang: String(st.settings.voice_lang || ''), beam, threads };
}

function voiceClock(ms) {
  const at = Math.max(0, Math.floor(Number(ms) / 1000));
  return Math.floor(at / 60) + ':' + String(at % 60).padStart(2, '0');
}

function voiceStrip(on, note) {
  els.voiceStrip.classList.toggle('hidden', !on);
  els.btnVoice.classList.toggle('on', !!on);
  els.btnVoice.setAttribute('aria-pressed', on ? 'true' : 'false');
  els.vsPack.textContent = note || '';
}

function voiceMeter(level) {
  const at = Math.max(0, Math.min(1, Number(level) || 0));
  els.vsLevel.style.width = Math.round(at * 100) + '%';
}

// The recognizer answers while it decodes, so words appear as they are ready. They are
// only written over the box while it still holds exactly what the recording put there.
function voicePreview(text) {
  const run = voiceRun;
  if (!run) return;
  if (els.input.value !== run.rendered) return;
  const head = run.base.trim() ? run.base.replace(/\s+$/, '') + ' ' : '';
  run.rendered = head + text;
  els.input.value = run.rendered;
  autosize();
}

function insertVoiceText(text) {
  const now = els.input.value;
  els.input.value = now + (now.trim() && !/\s$/.test(now) ? ' ' : '') + text;
  autosize();
}

async function voiceStart() {
  if (voiceRun) return;
  els.btnVoice.disabled = true;
  try {
    const args = voiceArgs();
    const info = await window.__atria.voice_info({ pack: args.pack });
    if (!info || !info.ready) {
      openSettings('voice');
      toast(info && info.installed && info.installed.length
        ? t('The voice detector is the small file every pack needs. Download it in Settings → Voice.')
        : t('Download a language pack before dictating. Settings → Voice.'), 'warn');
      return;
    }
    const out = await window.__atria.voice_start({ device: String(st.settings.voice_device || '') });
    voiceRun = {
      base: els.input.value, rendered: els.input.value,
      pack: (info && info.pack) || args.pack, lang: args.lang, beam: args.beam, threads: args.threads,
      began: Date.now(), limit: Math.max(1, Number((info && info.limit) || 300)) * 1000,
    };
    els.vsTime.textContent = '0:00';
    voiceMeter(0);
    voiceStrip(true, String((args.lang && args.lang) || (info.langs && info.langs[0]) || ''));
    if (out && out.fellBack) toast(t('That microphone is not here any more — recording from the system default.'), 'warn');
    voiceTick = setInterval(voicePoll, 120);
  } catch (error) {
    voiceRun = null;
    voiceStrip(false, '');
    toast(t('The microphone did not open: {0}', ltr(errText(error))), 'err');
  } finally {
    els.btnVoice.disabled = false;
  }
}

async function voicePoll() {
  const run = voiceRun;
  if (!run) return;
  try {
    const now = await window.__atria.voice_state();
    if (voiceRun !== run) return;
    els.vsTime.textContent = voiceClock((now.recording ? now.seconds : (Date.now() - run.began) / 1000) * 1000);
    voiceMeter(now.level);
    if (!now.recording) { voiceStop(false); return; }
    if (Date.now() - run.began > run.limit) toast(t('Five minutes is the most one recording holds. Writing what you said so far.'), 'warn');
  } catch { /* the window is closing */ }
}

async function voiceStop(cancelled) {
  const run = voiceRun;
  voiceRun = null;
  if (voiceTick) { clearInterval(voiceTick); voiceTick = null; }
  voiceStrip(false, '');
  voiceMeter(0);
  if (!run) return;
  // Take the preview back out: the finished text arrives on atria:voice and is put in
  // once, at the end, wherever the caret has reached by then.
  if (els.input.value === run.rendered) { els.input.value = run.base; autosize(); }
  try {
    if (cancelled) { await window.__atria.voice_abort(); return; }
    const out = await window.__atria.voice_stop({ pack: run.pack, lang: run.lang, beam: run.beam, threads: run.threads });
    if (out && out.empty) { toast(t('I did not hear anything.'), 'warn'); return; }
    toast(t('Writing what you said…'), 'ok');
  } catch (error) { toast(ltr(errText(error)), 'err'); }
}

function bindVoiceEvents() {
  window.__atria.listen('atria:voice', (event) => {
    const p = (event && event.payload) || {};
    if (p.phase === 'note') { if (p.note) toast(ltr(p.note), 'warn'); return; }
    if (p.phase === 'error') { if (p.error) toast(ltr(p.error), 'err'); return; }
    if (p.phase === 'text') { voicePreview(String(p.text || '')); return; }
    if (p.phase === 'done') {
      const text = String(p.text || '').trim();
      if (!text) { toast(t('I did not hear anything.'), 'warn'); return; }
      insertVoiceText(text);
      toast(t('Dictated {0} words.', text.split(/\s+/).filter(Boolean).length), 'ok');
    }
  });
}

/* ---------------- wiring ---------------- */

function bindComposer() {
  els.input.addEventListener('input', () => {
    autosize(); paintSnippetMenu(); updateMention();
    // The box came back empty: whatever was waiting behind the draft can go now.
    if (!els.input.value.trim() && !st.pendingImgs.length && !st.pendingFiles.length) flushQueue();
  });
  els.input.addEventListener('click', updateMention);
  els.input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // an input method is still writing a word
    if (snippetKey(e) || mentionKey(e) || terminalKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  els.input.addEventListener('blur', () => setTimeout(() => { closeSnippetMenu(); closeMention(); }, 150));
  els.input.addEventListener('paste', (e) => {
    const files = e.clipboardData ? Array.from(e.clipboardData.files || []) : [];
    if (files.length) { e.preventDefault(); addUploadFiles(files); }
  });
  els.btnSend.onclick = send;
  els.btnStop.onclick = stop;
  els.btnAttach.onclick = () => els.fileInput.click();
  els.fileInput.onchange = () => { addUploadFiles(els.fileInput.files); els.fileInput.value = ''; };
  els.btnClipboard.onclick = pasteClipboard;
  els.btnMic.onclick = toggleDictation;
  els.btnVoice.onclick = () => (voiceRun ? voiceStop(false) : voiceStart());
  els.vsStop.onclick = () => voiceStop(false);
  els.vsCancel.onclick = () => voiceStop(true);
  bindVoiceEvents();
  els.btnChatSearch.onclick = openSearch;
  els.chipThink.onclick = toggleThinking;
  els.fullAccessIndicator.onclick = () => { closeMoreMenu(); setFullAccessMode(st.settings.full_access_mode !== true); };
  const modes = els.codexChatBtn.parentElement;
  els.codexChatBtn.onclick = () => slideLit(modes, '.on', () => setCodex(false));
  els.codexCodeBtn.onclick = () => slideLit(modes, '.on', () => setCodex(true));
  els.projectChip.onclick = (e) => {
    e.stopPropagation();
    if (els.projectMenu.classList.contains('hidden')) openProjectMenu(); else closeProjectMenu();
  };
  els.btnMore.onclick = (e) => {
    e.stopPropagation();
    if (els.moreMenu.classList.contains('hidden')) openMoreMenu(); else closeMoreMenu();
  };
  // One-off actions close the menu; the two switches leave it open.
  for (const btn of [els.btnAttach, els.btnClipboard, els.btnMic, els.btnChatSearch]) btn.addEventListener('click', closeMoreMenu);
  for (const menu of [els.moreMenu, els.projectMenu]) menu.addEventListener('keydown', (e) => menuKeys(menu, e));
  document.querySelectorAll('.chip[data-q]').forEach((c) => {
    c.onclick = () => { els.input.value = c.dataset.q; autosize(); els.input.focus(); };
  });
  els.snippetsManageBtn.onclick = openSnippets;
  els.snipSave.onclick = saveSnippet;
  els.snipDelete.onclick = deleteSnippet;
  els.snipNew.onclick = () => { editSnippet(''); els.snipName.focus(); };
}
