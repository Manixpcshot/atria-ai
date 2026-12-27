/* Atria UI · conversations: sidebar list, rename/pin/export/delete, palette, search */
'use strict';

const DEFAULT_TITLE = t('New chat');

/* ---------------- list ---------------- */

const CHAT_GROUPS = [['pinned', t('Pinned')], ['today', t('Today')], ['yesterday', t('Yesterday')], ['week', t('Last week')], ['older', t('Older')]];
function chatGroup(c) {
  if (c.pinned) return 'pinned';
  const days = daysAgo(chatTime(c));
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? 'week' : 'older';
}
function chatPreview(c) {
  const last = c.messages[c.messages.length - 1];
  if (!last) return t('No messages yet');
  // The start of the message without its Markdown signs.
  const text = msgText(last).slice(0, 400).replace(/```\w*|[*`>|]|^#+ /gm, ' ').replace(/\s+/g, ' ').replace(/ (?=[.,:;!?،؛؟](?:\s|$))/g, '').trim();
  if (text) return clip(text, 80);
  return last.error || last.failed ? t('Answer not finished') : last.stopped ? t('Stopped') : t('Attachment');
}
function renderConvList() {
  // A name being typed is left alone; the list is drawn again when it is done.
  if (!els.convList || els.convList.querySelector('.conv-rename')) return;
  if (els.frame.classList.contains('home')) paintWelcome(); // it lists the last chats too
  moveRows(els.convList, drawConvList);
}
function drawConvList() {
  els.convList.innerHTML = '';
  if (!st.chats.length) { els.convList.appendChild(h('div.empty-note', { text: t('No chats yet.') })); return; }
  const sorted = [...st.chats].sort((a, b) => chatTime(b) - chatTime(a));
  for (const [key, label] of CHAT_GROUPS) {
    const chats = sorted.filter((c) => chatGroup(c) === key);
    if (!chats.length) continue;
    els.convList.appendChild(h('div.conv-group', { text: label }));
    for (const c of chats) els.convList.appendChild(convItemEl(c));
  }
}
function convItemEl(c) {
  const running = !!(st.run && st.run.chatId === c.id);
  const project = projectForChat(c);
  const title = h('span.conv-title', { text: c.title || DEFAULT_TITLE, attrs: { dir: 'auto' } });
  const item = h('div.conv', { cls: (c.id === st.currentId ? 'active' : '') + (c.pinned ? ' pinned' : '') + (running ? ' running' : ''), data: { row: c.id } });
  const act = (name, label, fn, cls) => iconButton(name, label, (e) => { if (e && e.stopPropagation) e.stopPropagation(); fn(); }, 'conv-act ' + (cls || ''));
  item.appendChild(h('button.conv-main', { onclick: () => switchChat(c.id), title: `${iso(c.title || DEFAULT_TITLE)}\n${fullDateText(chatTime(c))}` },
    title,
    h('span.conv-sub', null,
      running ? h('span.conv-run', { text: st.run.waiting ? t('Waiting for your permission') : t('Answering…') }) : h('span', { text: chatPreview(c), attrs: { dir: 'auto' } }),
      project ? h('span.conv-proj', { text: project.name, attrs: { dir: 'auto' } }) : null)));
  item.appendChild(h('div.conv-acts', null,
    act('edit', t('Rename'), () => startRename(c, title)),
    act('pin', c.pinned ? t('Unpin') : t('Pin'), () => togglePinChat(c.id), c.pinned ? 'on' : ''),
    act('download', t('Export as Markdown'), () => exportChat(c.id)),
    act('trash', t('Delete chat'), () => deleteChat(c.id), 'del')));
  return item;
}
function togglePinChat(id) {
  const c = chatById(id);
  if (!c) return;
  c.pinned = !c.pinned;
  saveChats(id);
  renderConvList();
}
function startRename(c, titleEl) {
  const input = h('input.conv-rename', { value: c.title || '', spellcheck: false, maxLength: 120, attrs: { dir: 'auto', 'aria-label': t('Chat name') } });
  titleEl.textContent = '';
  titleEl.appendChild(input);
  input.focus();
  if (input.select) input.select();
  let done = false;
  const commit = (apply) => {
    if (done) return;
    done = true;
    const value = String(input.value || '').trim();
    if (apply && value && value !== c.title) { c.title = value; saveChats(c.id); }
    input.remove();
    renderConvList();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter') { if (e.preventDefault) e.preventDefault(); commit(true); }
    else if (e.key === 'Escape') commit(false);
  };
  input.onblur = () => commit(true);
  input.onclick = (e) => { e.stopPropagation(); if (e.preventDefault) e.preventDefault(); };
}

/* ---------------- open, create, delete ---------------- */

function newChat(silent) {
  // One empty chat is enough; reuse it instead of stacking new ones.
  let chat = st.chats.find((c) => !c.messages.length && !c.pinned && c.title === DEFAULT_TITLE && !(st.run && st.run.chatId === c.id));
  if (chat) { chat.createdAt = Date.now(); delete chat.projectId; delete chat.codex; }
  else {
    chat = { id: uid('c'), title: DEFAULT_TITLE, createdAt: Date.now(), messages: [] };
    st.chats.unshift(chat);
  }
  saveChats(chat.id);
  openChat(chat.id);
  if (!silent) els.input.focus();
}
function openChat(id) {
  setCurrentId(id);
  closeSearch();
  renderConvList();
  renderHistory();
  renderProjectChip();
  syncChips();
  syncChatToolset(chatById(id));   // a chat comes back with the tools it was written with
  // after the current chat is the one asked for, so a queue is never shown in the wrong chat
  if (typeof paintQueue === 'function') paintQueue();
}
function switchChat(id) {
  if (!chatById(id)) return;
  closeModal(els.cmdk);
  openChat(id);
}
// Deleting is immediate and can be taken back from the toast, so it needs no
// question.
function deleteChat(id) {
  const at = st.chats.findIndex((c) => c.id === id);
  if (at < 0) return;
  const [chat] = st.chats.splice(at, 1);
  AppSearch.drop(id);           // a deleted chat must not stay in the folded text
  const wasOpen = st.currentId === id;
  if (st.run && st.run.chatId === id) stop();
  removeChatFile(id);
  saveChats();
  if (wasOpen) {
    const next = [...st.chats].sort((a, b) => chatTime(b) - chatTime(a))[0];
    if (next) openChat(next.id); else newChat(true);
  } else renderConvList();
  toast(t('Chat {0} deleted.', iso(clip(chat.title, 40))), '', { action: { label: t('Undo'), run: () => {
    if (chatById(id)) return;
    goneChats.delete(id);
    st.chats.push(chat);
    saveChats(id);
    openChat(wasOpen ? id : st.currentId);
  } } });
}

/* ---------------- export ---------------- */

function convToMarkdown(c) {
  const lines = ['# ' + (c.title || t('Chat')), '', t('> Exported from Atria · {0}', fullDateText(c.createdAt || Date.now())), ''];
  for (const m of c.messages || []) {
    const text = msgText(m).trim();
    const files = (m.files || []).map((f) => f.name).concat((m.images || []).map((im) => im.name || t('image')));
    if (!text && !files.length && !(m.flow || []).length && !m.error && !m.failed) continue;
    lines.push('## ' + (m.role === 'user' ? t('User') : t('Atria')), '');
    if (files.length) lines.push(t('Attachment: {0}', files.map((x) => '`' + x + '`').join(t(', '))), '');
    const ordered = (m.flow || []).some((f) => f.k === 'x');
    for (const f of m.flow || []) {
      if (f.k === 'x') lines.push(f.text.trim(), '');
      else if (f.k === 't' && String(f.text || '').trim()) lines.push(t('> Thinking: {0}', f.text.trim().replace(/\n+/g, '\n> ')), '');
      else if (f.k === 'p') {
        const state = f.state ? (REVIEWS[reviewKind(f.name)] || {})[f.state] : f.ok === true ? t('Done') : f.ok === false ? t('Error') : t('Not finished');
        lines.push(t('> Tool: {0}{1} ({2})', f.title || f.name || t('Tool'), f.desc ? ' `' + f.desc.replace(/[`\n]+/g, ' ') + '`' : '', state || ''), '');
      }
    }
    if (text && !ordered) lines.push(text, '');
    if (m.error || m.failed) lines.push(t('> Answer not finished: {0}', (m.error || m.failed).replace(/\n+/g, ' ')), '');
    else if (m.stopped) lines.push(t('> The answer was stopped.'), '');
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}
function exportFileName(title) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const slug = String(title || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/-+/g, '-').replace(/^[-.\s]+|[-.\s]+$/g, '').slice(0, 60);
  return `${slug || 'goftegou'}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.md`;
}
async function exportChat(id) {
  const c = chatById(id);
  if (!c) return;
  if (!c.messages.length) return toast(t('This chat has no messages yet.'), 'warn');
  try {
    // The engine opens the save dialog and answers null when it is cancelled.
    const path = await window.__atria.invoke('conv_export', { markdown: convToMarkdown(c), suggestedName: exportFileName(c.title) });
    if (path) toast(t('Saved: {0}', ltr(path)), 'ok');
  } catch (e) { toast(t('Export was not saved: {0}', errText(e)), 'err'); }
}

/* ---------------- text matching ---------------- */

// Makes Persian text comparable: Arabic ye/kaf, case and half-spaces. It never
// changes the length, so a position in the result is a position in the text.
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

/* ---------------- palette (Ctrl+K) ---------------- */

const PALETTE_COMMANDS = [
  ['plus', t('New chat'), () => newChat()],
  ['folder', t('Projects'), () => openProjects()],
  ['clock', t('Schedule'), () => openSchedule()],
  ['memory', t('Long-term memory'), () => openMemory()],
  ['plan', t('Skills'), () => openSkillsStudio()],
  ['plus', t('New skill'), () => openSkillsStudio(true)],
  ['terminal', t('Terminal'), () => openTerminal()],
  ['snippet', t('Snippets'), () => openSnippets()],
  ['look', t('Next design'), () => nextTheme()],
  ['gear', t('Settings'), () => openSettings()],
  ['globe', LANG === 'fa' ? 'English' : 'فارسی', () => setLanguage(LANG === 'fa' ? 'en' : 'fa')],
];
// Every tool set is a row of its own, so Ctrl+K can hand a chat the desktop or only the web.
for (const one of TOOLSETS) PALETTE_COMMANDS.push([one.icon, t('Tools: {0}', one.label()), () => setToolset(one.key)]);
// The model config too: how hard it may think, from the same place.
for (const one of TIERS) PALETTE_COMMANDS.push([one.icon, t('Model config: {0}', one.label()), () => setTier(one.key)]);
let cmdkRows = [];
let cmdkAt = 0;
let cmdkQuery = '';
let cmdkHits = [];          // chats holding the words, best first
let cmdkMore = 0;           // rows hidden behind "show more"
let cmdkJob = null;
let cmdkTimer = 0;
let cmdkSeq = 0;            // every keystroke takes a number; late slices are dropped
let cmdkDone = true;
const CMDK_SHOW = 14;
const CMDK_FIRST = 24;      // ms of reading the letter itself pays for
const CMDK_SLICE = 8;       // ms of reading between two frames
const CMDK_FRAME = 16;      // one slice per frame

function openCmdk() {
  els.cmdkInput.value = '';
  // Closing empties the list: a row of the last search is never left in the page.
  openModal(els.cmdk, { focus: els.cmdkInput, onClose: cmdkClean });
  cmdkStart('');
}
function cmdkClean() {
  cmdkStop();
  els.cmdkInput.value = '';
  cmdkRows = [];
  cmdkHits = [];
  els.cmdkList.innerHTML = '';
  cmdkStatus('');
}
function cmdkStatus(text, busy) {
  els.cmdkStatus.textContent = text || '';
  setHidden(els.cmdkStatus, !text);
  els.cmdkStatus.classList.toggle('busy', !!busy);
}
// The part of the row that carries the query, with the matched letters kept apart.
function cmdkMarked(hit, text, at, cls) {
  if (at < 0) return h('span.' + cls, { text, attrs: { dir: 'auto' } });
  const words = AppSearch.words(cmdkQuery);
  const len = words.reduce((n, w) => Math.max(n, foldText(text).startsWith(w, at) ? w.length : 0), 1);
  return h('span.' + cls, null,
    h('span', { text: text.slice(0, at) }), h('mark.cmdk-hit', { text: text.slice(at, at + len) }),
    h('span', { text: text.slice(at + len) }));
}
function cmdkBodyRow(hit) {
  const snip = AppSearch.snippet(hit, AppSearch.words(cmdkQuery));
  const note = h('span.cmdk-note', { attrs: { dir: 'auto', title: (hit.role === 'user' ? t('You wrote') : t('Atria answered')) + ' · ' + whenText(hit.ts) } },
    h('span', { text: snip.before }), snip.mark ? h('mark.cmdk-hit', { text: snip.mark }) : null, h('span', { text: snip.after }));
  return h('button.cmdk-item two', { cls: hit.id === st.currentId ? 'active' : '', attrs: { 'data-id': hit.id } },
    iconEl('chat'), h('div.cmdk-two', null, cmdkMarked(hit, hit.title, hit.titleAt, 'cmdk-title'), note));
}
function cmdkTitleRow(hit) {
  return h('button.cmdk-item', { cls: hit.id === st.currentId ? 'active' : '', attrs: { 'data-id': hit.id } },
    iconEl('chat'), cmdkMarked(hit, hit.title, hit.titleAt, 'cmdk-title'),
    h('span.cmdk-note', { text: whenText(chatTime(hit.chat)), attrs: { dir: 'auto' } }));
}
function paintCmdkList() {
  if (els.cmdk.classList.contains('hidden')) return;   // a focus landing here must not revive rows
  const list = els.cmdkList;
  const query = cmdkQuery;
  const words = AppSearch.words(query);
  const commands = PALETTE_COMMANDS.filter(([, label]) => !words.length || spreadFold(label, words));
  const shown = cmdkHits.slice(0, CMDK_SHOW + cmdkMore);
  list.innerHTML = '';
  cmdkRows = [];
  const keep = cmdkKeptRow();
  const add = (node, run) => {
    node.addEventListener('click', run);
    node.addEventListener('mousemove', () => paintCmdk(cmdkRows.length));
    cmdkRows.push({ node, run, key: node.dataset.id || node.textContent });
    list.appendChild(node);
  };
  const section = (label, right) => list.appendChild(h('div.cmdk-group', null, h('span', { text: label }),
    right ? h('small', { text: right }) : null));
  if (commands.length) section(t('Actions'));
  for (const [name, label, run] of commands) {
    add(h('button.cmdk-item', null, iconEl(name), h('span.cmdk-title', { text: label })), () => { closeModal(els.cmdk); run(); });
  }
  if (shown.length) section(t('Chats'), cmdkDone ? null : t('searching…'));
  for (const hit of shown) {
    const run = () => gotoChatHit(hit);
    add(hit.raw ? cmdkBodyRow(hit) : cmdkTitleRow(hit), run);
  }
  const hidden = cmdkHits.length - shown.length;
  if (hidden > 0) {
    add(h('button.cmdk-item.more', null, iconEl('more'), h('span.cmdk-title', { text: t('Show {0} more chats', num(hidden)) })),
      () => { cmdkMore += 20; paintCmdkList(); });
  }
  if (!cmdkRows.length) list.appendChild(h('div.empty-note', { text: t('No chat or action matches this.') }));
  else if (query && words.length) {
    const n = cmdkHits.length;
    list.appendChild(h('div.cmdk-foot', { text: !cmdkDone ? t('reading the chats…')
      : n === 1 ? t('One chat matches, best first') : t('{0} chats match, best first', num(n)) }));
  }
  cmdkKeepSel(keep);
}
// The selection survives a repaint: it follows the row, not its place in the list.
function cmdkKeptRow() { return cmdkRows.length ? cmdkRows[cmdkAt] && cmdkRows[cmdkAt].key : ''; }
function cmdkKeepSel(key) {
  let at = key ? cmdkRows.findIndex((r) => r.key === key) : -1;
  if (at < 0) at = 0;
  paintCmdk(at, key && cmdkRows[at]);
}
function spreadFold(text, words) {
  const hay = foldText(text);
  return words.every((w) => hay.includes(w));
}
function paintCmdk(at, keepView) {
  cmdkAt = at;
  cmdkRows.forEach((row, i) => row.node.classList.toggle('sel', i === at));
  if (keepView && cmdkRows[at]) cmdkRows[at].node.scrollIntoView({ block: 'nearest' });
}
function cmdkStop() {
  clearTimeout(cmdkTimer);
  cmdkTimer = 0;
  if (cmdkJob) { cmdkJob = null; AppSearch.stats.cancelled += 1; }
  cmdkSeq += 1;                 // any slice already on its way is thrown away
  cmdkDone = true;
}
function cmdkStart(query) {
  cmdkStop();
  cmdkQuery = String(query || '');
  cmdkMore = 0;
  cmdkHits = AppSearch.quick(cmdkQuery);
  cmdkDone = !cmdkQuery.trim();
  paintCmdkList();
  if (!cmdkQuery.trim()) { cmdkStatus(t('Type to look through the chats')); return; }
  cmdkStatus(t('Title matches first — the chats are read next'), true);
  cmdkRun();                       // a short history is answered here, a long one goes on below
}
function cmdkRun() {
  cmdkTimer = 0;
  const query = cmdkQuery;
  if (!query.trim()) return;
  const seq = cmdkSeq;
  const job = AppSearch.job(query);
  cmdkJob = job;
  const report = () => {
    if (job.done) cmdkDone = true;
    cmdkMerge(job.results);
    paintCmdkList();
    cmdkStatus(cmdkDone
      ? t('{0} of {1} chats read', num(job.scanned()), num(job.total))
      : t('reading the chats… {0} of {1}', num(job.scanned()), num(job.total)), !cmdkDone);
  };
  job.step(CMDK_FIRST);            // the work that fits in the keystroke itself
  if (seq === cmdkSeq) report();
  // What is left is read in slices, one per frame, and cancelled by the next letter.
  const slice = () => {
    if (seq !== cmdkSeq || cmdkJob !== job) return;
    job.step(CMDK_SLICE);
    AppSearch.stats.slices += 1;
    report();
    if (!job.done) cmdkTimer = setTimeout(slice, CMDK_FRAME);
  };
  if (!job.done) cmdkTimer = setTimeout(slice, CMDK_FRAME);
}
// A body hit lifts the chat it was found in above the plain title rows.
function cmdkMerge(hits) {
  if (!hits.length) return;
  const byId = new Map(cmdkHits.map((h) => [h.id, h]));
  for (const hit of hits) {
    const held = byId.get(hit.id);
    if (held && held.raw && held.score >= hit.score) continue;
    byId.set(hit.id, hit);
  }
  cmdkHits = [...byId.values()].sort((a, b) => b.score - a.score);
}
function cmdkKeys(e) {
  // Escape is boot()'s business; here only the rows are moved and opened.
  if (!cmdkRows.length || e.isComposing) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    paintCmdk((cmdkAt + (e.key === 'ArrowDown' ? 1 : cmdkRows.length - 1)) % cmdkRows.length, true);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (cmdkRows[cmdkAt]) cmdkRows[cmdkAt].run();
  }
}
// Opening a hit also puts the words in the chat search, so you land on them.
function gotoChatHit(hit) {
  closeModal(els.cmdk);
  openChat(hit.id);
  // Only a hit inside a message is worth opening the in-chat search for.
  if (!cmdkQuery.trim() || !hit.raw) return;
  const box = els.messages.querySelector(`.msg[data-mi="${hit.mi}"]`);
  if (!box) return;
  setHidden(els.chatSearchBar, false);
  els.chatSearchInput.value = cmdkQuery;
  runSearch();
  const marks = [...box.querySelectorAll('mark.chat-hit')];
  if (marks.length) gotoSearch(searchHits.indexOf(marks[0]));
}

/* ---------------- search inside the open chat (Ctrl+F) ---------------- */

const searchHits = [];
const SEARCH_MAX = 500;
let searchAt = -1;
let searchTimer = 0;
function openSearch() {
  const chat = currentChat();
  if (!chat || !chat.messages.length) return toast(t('This chat has no messages yet.'), 'warn');
  setHidden(els.chatSearchBar, false);
  els.chatSearchInput.focus();
  if (els.chatSearchInput.select) els.chatSearchInput.select();
  runSearch();
}
function closeSearch() {
  clearTimeout(searchTimer);
  setHidden(els.chatSearchBar, true);
  clearSearchMarks();
}
function clearSearchMarks() {
  for (const mark of els.messages.querySelectorAll('mark.chat-hit')) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent), mark);
    if (parent.normalize) parent.normalize();
  }
  searchHits.length = 0;
  searchAt = -1;
}
function runSearch() {
  clearSearchMarks();
  const query = String(els.chatSearchInput.value || '').trim();
  els.chatSearchCount.textContent = '';
  if (!query) return;
  // The answer being written is left alone: the writer still holds its nodes.
  for (const box of els.messages.querySelectorAll('.msg:not(.live) .bubble .md')) {
    const walker = document.createTreeWalker(box, 4 /* text nodes */);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue;
      const found = findMatches(text, query);
      if (!found.length || searchHits.length >= SEARCH_MAX) continue;
      const parts = document.createDocumentFragment();
      let last = 0;
      for (const at of found) {
        parts.appendChild(document.createTextNode(text.slice(last, at)));
        const mark = mk('mark', 'chat-hit', text.slice(at, at + query.length));
        parts.appendChild(mark);
        searchHits.push(mark);
        last = at + query.length;
      }
      parts.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(parts, node);
    }
  }
  if (searchHits.length) gotoSearch(0);
  else els.chatSearchCount.textContent = t('Not found');
}
function gotoSearch(i) {
  const n = searchHits.length;
  if (!n) return;
  searchAt = ((i % n) + n) % n;
  searchHits.forEach((x, k) => x.classList.toggle('cur', k === searchAt));
  searchHits[searchAt].scrollIntoView({ block: 'center' });
  els.chatSearchCount.textContent = t('{0} of {1}{2}', num(searchAt + 1), num(n), n >= SEARCH_MAX ? '+' : '');
}
function bindChats() {
  els.btnNew.onclick = () => newChat();
  els.cmdkInput.oninput = () => cmdkStart(els.cmdkInput.value);
  els.cmdkInput.onkeydown = cmdkKeys;
  els.cmdkInput.onfocus = () => cmdkStart(els.cmdkInput.value);
  els.chatSearchInput.oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 120); };
  els.chatSearchInput.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); gotoSearch(searchAt + (e.shiftKey ? -1 : 1)); }
    else if (e.key === 'Escape') { e.stopPropagation(); closeSearch(); els.input.focus(); }
  };
  els.chatSearchNext.onclick = () => gotoSearch(searchAt + 1);
  els.chatSearchPrev.onclick = () => gotoSearch(searchAt - 1);
  els.chatSearchClose.onclick = closeSearch;
}
