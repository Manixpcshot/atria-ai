/* Atria UI · Codex: what the agent may do, and the project beside the chat */
'use strict';

/* ---------------- mode and access ---------------- */

// Each chat keeps the mode it was written in; an empty one follows the last choice.
function codexOn(chat = currentChat()) {
  return chat && typeof chat.codex === 'boolean' ? chat.codex : st.settings.codex === true;
}
const ACCESS = {
  read: { label: t('Read only'), icon: 'eye', about: t('Reads and searches the code and explains it. Changes nothing and runs no commands.') },
  ask: { label: t('Ask me first'), icon: 'shield', about: t('Shows you every edit and command first and goes ahead after your click.') },
  auto: { label: t('Automatic'), icon: 'bolt', about: t('Edits and runs without asking. The previous version of every file is kept and everything is logged in the chat.') },
};
function codeAccess() { return ACCESS[st.settings.code_access] ? st.settings.code_access : 'auto'; }
function setCodeAccess(value) {
  if (codeAccess() === value) return;
  st.settings.code_access = value;
  saveSettings();
  syncChips();
  if (st.run) toast(t('Applies from the next message.'));
}
function paintAccessPick() {
  const full = st.settings.full_access_mode === true;
  const mode = ACCESS[codeAccess()];
  setHidden(els.accessPick, !codexOn() || full);
  els.accessPick.innerHTML = '';
  els.accessPick.append(iconEl(mode.icon), h('span', { text: mode.label }));
  els.accessPick.dataset.access = codeAccess();
  els.accessPick.title = t('Codex access: {0}', mode.about);
}
function closeAccessMenu() {
  setHidden(els.accessMenu, true);
  els.accessPick.setAttribute('aria-expanded', 'false');
}
function openAccessMenu() {
  const menu = els.accessMenu;
  menu.innerHTML = '';
  menu.appendChild(h('div.pm-title', { text: t('What may Codex do?') }));
  for (const [key, mode] of Object.entries(ACCESS)) {
    const on = key === codeAccess();
    menu.appendChild(h('button.access-option', { cls: on ? 'on' : '', data: { access: key }, attrs: { role: 'menuitemradio', 'aria-checked': String(on) }, onclick: () => { closeAccessMenu(); setCodeAccess(key); els.input.focus(); } },
      iconEl(mode.icon), h('span.pm-copy', null, h('b', { text: mode.label }), h('small', { text: mode.about })), on ? iconEl('check', 'pm-mark') : null));
  }
  if (st.settings.terminal_tools === false) menu.appendChild(h('p.access-note', { text: t('The terminal is off in Settings, so no commands run in any mode.') }));
  placeMenu(menu, els.accessPick);
  els.accessPick.setAttribute('aria-expanded', 'true');
}

/* ---------------- a folder for this chat ---------------- */

const CODE_IDEAS = [
  ['search', t('Explain the project'), t('Look through this project and tell me what it does, what its main parts are, and how to run and test it.')],
  ['tool', t('Find a bug'), t('Review the code carefully, find and fix real bugs, and prove the fixes with tests.')],
  ['check', t('Write tests'), t('Find an important part that has no tests, write tests for it and run them.')],
  ['branch', t('Review changes'), t('Review the uncommitted git changes and tell me about problems and suggestions.')],
];
// The home screen of Codex: which folder first, then what to do in it.
function paintHome() {
  const codex = codexOn();
  paintWelcome();
  setHidden(els.ideasChat, codex);
  setHidden(els.ideasCode, !codex);
  els.homeText.textContent = codex ? t('Choose the project folder and tell me what to build or fix.') : t('Ask a question, or hand me a task.');
  if (!codex) return;
  const current = projectForChat(currentChat());
  const recent = st.projects.filter((p) => p.folder).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 4);
  els.ideasCode.replaceChildren(
    h('div.idea-row', null,
      recent.map((p) => h('button.chip.folder', { cls: p === current ? 'on' : '', title: p.folder, attrs: { 'aria-pressed': String(p === current) }, onclick: () => { if (!currentChat()) newChat(true); setChatProject(p === current ? '' : p.id); } }, iconEl('folder'), h('bdi', { text: p.name }))),
      h('button.chip', { onclick: pickFolderForChat }, iconEl('plus'), t('Choose folder'))),
    h('div.idea-row', null, CODE_IDEAS.map(([name, label, text]) => h('button.chip', { onclick: () => { els.input.value = text; autosize(); els.input.focus(); } }, iconEl(name), label))));
}

// Opens the system's folder dialog and works in that folder from now on. The
// folder becomes a project, or the project that already has it is used.
async function pickFolderForChat() {
  const dialog = window.__TAURI__ && window.__TAURI__.dialog;
  if (!dialog || typeof dialog.open !== 'function') return toast(t('The folder picker is not available. Type the path under “Projects”.'), 'err');
  let folder = '';
  try { folder = String(await dialog.open({ directory: true, multiple: false, title: t('Code folder') }) || ''); }
  catch (e) { return toast(t('Could not choose the folder: {0}', errText(e)), 'err'); }
  if (!folder) return;
  const same = (path) => String(path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  let project = st.projects.find((p) => same(p.folder) === same(folder));
  if (!project) {
    project = { id: uid('p'), name: folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || t('Project'), notes: '', tasks: [], checkpoint: null, folder, repo: '', updatedAt: Date.now() };
    st.projects.unshift(project);
    saveProjects();
  }
  if (!currentChat()) newChat(true);
  setChatProject(project.id);
}
// The folder the tools of this chat work in: its project, or Atria's own workspace.
function projectFolder() { return (projectForChat(currentChat()) || {}).folder || ''; }
function workFolder() { return projectFolder() || st.settings.workspace || ''; }

/* ---------------- the workbench ---------------- */

const LS_BENCH = 'atria.bench.v1';
const BENCH_TABS = [['changes', t('Changes')], ['files', t('Files')], ['procs', t('Processes')]];
const bench = {
  open: null,        // null: the user has not decided, so the window's width does
  width: 380,
  tab: 'changes',
  key: null,         // what is shown: the folder of the open chat
  info: null,        // the engine's overview, or { error }
  procs: [],
  opened: new Map(), // changed file -> its diff
  tree: new Map(),   // folder -> entries
  folders: new Set(),
  query: '',         // the file filter
  found: null,       // file names that match it
  file: null,        // { path, text | error }
  proc: '',          // the process whose output is open
  output: '',
  seq: 0,
  timer: 0,
  poll: 0,
};
const BENCH_ROOM = 1120; // in a narrower window the workbench takes the place of the chat list
function loadBench() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_BENCH) || '{}');
    if (typeof saved.open === 'boolean') bench.open = saved.open;
    if (Number(saved.width)) bench.width = Math.min(760, Math.max(300, Number(saved.width)));
  } catch { /* defaults */ }
}
function saveBench() { try { localStorage.setItem(LS_BENCH, JSON.stringify({ open: bench.open, width: bench.width })); } catch {} }
function benchShown() { return codexOn() && (bench.open === null ? window.innerWidth >= BENCH_ROOM : bench.open); }
function benchInPlaceOfList() { return window.innerWidth < BENCH_ROOM && benchShown(); }
function toggleBench(open) {
  bench.open = open === undefined ? !benchShown() : open;
  saveBench();
  syncBench();
}
// Shows or hides the workbench and points it at the open chat's folder.
function syncBench() {
  if (!els.bench) return;
  const shown = benchShown();
  setHidden(els.bench, !shown);
  setHidden(els.btnBench, !codexOn());
  els.btnBench.classList.toggle('on', shown);
  els.btnBench.setAttribute('aria-expanded', String(shown));
  paintSide();
  els.bench.style.setProperty('--bench-w', bench.width + 'px');
  const key = workFolder();
  if (bench.key !== key) {
    Object.assign(bench, { key, info: null, file: null, found: null, query: '' });
    bench.opened.clear();
    bench.tree.clear();
    bench.folders.clear();
  }
  paintBench();
  if (codexOn()) refreshBench(); else { clearTimeout(bench.poll); bench.seq++; }
}
// Something may have changed on the disk. Several signals in a row ask once.
function codeChanged() {
  clearTimeout(bench.timer);
  bench.timer = setTimeout(() => { if (codexOn()) refreshBench(); }, 400);
}
function changedFiles() { const git = bench.info && bench.info.git; return git ? git.changes.length + git.more : 0; }
async function refreshBench() {
  const seq = ++bench.seq;
  const root = bench.key;
  const [info, procs] = await Promise.all([
    window.__atria.project_overview({ root }).catch((e) => ({ error: errText(e) })),
    window.__atria.code_processes().catch(() => []),
  ]);
  if (seq !== bench.seq || root !== bench.key) return;
  bench.info = info || { error: t('The engine did not answer.') };
  bench.procs = procs || [];
  els.btnBench.dataset.count = changedFiles() ? num(changedFiles()) : '';
  if (!benchShown()) return;
  // Whatever is open is read again, because it may be what changed.
  await Promise.all([
    ...[...bench.opened.keys()].map((path) => loadDiff(path)),
    ...[...bench.tree.keys()].map((path) => loadFolder(path)),
    bench.file ? loadFile(bench.file.path) : null,
  ]);
  if (seq !== bench.seq || root !== bench.key) return;
  paintBench();
  watchProcesses();
}

/* data */

async function loadDiff(path) {
  const root = bench.key;
  let text = '';
  try { text = String(await window.__atria.project_diff({ root, path }) || '') || t('No change since the last commit.'); }
  catch (e) { text = t('Could not read: {0}', errText(e)); }
  if (root === bench.key && bench.opened.has(path)) bench.opened.set(path, text);
}
async function loadFolder(path) {
  const root = bench.key;
  let list = [];
  try { list = await window.__atria.project_entries({ root, path }) || []; }
  catch { /* the folder is gone; the tree shows it empty */ }
  if (root === bench.key) bench.tree.set(path, list);
}
async function loadFile(path) {
  const root = bench.key;
  let file;
  try { file = { path, text: String(await window.__atria.project_file({ root, path }) ?? '') }; }
  catch (e) { file = { path, error: errText(e) }; }
  if (root === bench.key && bench.file && bench.file.path === path) bench.file = file;
}
// Only while a process runs or its output is on screen.
function watchProcesses() {
  clearTimeout(bench.poll);
  bench.poll = 0;
  const reading = bench.tab === 'procs' && !!bench.proc;
  if (!benchShown() || (!reading && !bench.procs.some((p) => p.running))) return;
  bench.poll = setTimeout(async () => {
    const before = JSON.stringify([bench.procs, bench.output]);
    try {
      bench.procs = await window.__atria.code_processes() || [];
      if (reading) bench.output = String(await window.__atria.code_process_output({ id: bench.proc }) || '');
    } catch { bench.proc = ''; }
    if (benchShown() && JSON.stringify([bench.procs, bench.output]) !== before) paintBench();
    watchProcesses();
  }, reading ? 1500 : 4000);
}

/* view */

function paintBench() {
  if (!els.bench || !benchShown()) return;
  const project = projectForChat(currentChat());
  const info = bench.info;
  els.benchName.textContent = projectFolder() ? project.name : t('Atria workspace');
  els.benchPath.textContent = (info && info.root) || bench.key;
  els.benchPath.title = els.benchPath.textContent;
  els.benchOpen.disabled = !(info && info.exists);
  els.benchFacts.innerHTML = '';
  // Two groups, so a narrow workbench breaks the line between them.
  const group = (cls) => els.benchFacts.appendChild(h('span.fact-group', { cls }));
  let to = group('fact-git');
  const fact = (name, text, title) => to.appendChild(h('span.fact', { title }, name ? iconEl(name) : null, h('bdi', { text })));
  if (info && info.git) {
    const g = info.git;
    fact('branch', g.branch || 'HEAD', t('Git branch: {0}', ltr(g.branch || 'HEAD')));
    if (g.ahead) fact('', ltr('↑' + g.ahead), t('{0} unpushed commit{s}', num(g.ahead)));
    if (g.behind) fact('', ltr('↓' + g.behind), t('{0} commit{s} behind the server', num(g.behind)));
  }
  to = group('');
  for (const stack of (info && info.stack) || []) fact('', stack, t("Detected from the project's files"));
  if (info && info.instructions) fact('file', info.instructions, t('Atria follows the instructions in this file'));
  setHidden(els.benchFacts, !els.benchFacts.querySelector('.fact'));
  setHidden(els.benchPick, !!projectFolder());
  paintBenchPlan();

  const running = bench.procs.filter((p) => p.running).length;
  const counts = { changes: changedFiles(), procs: running };
  els.benchTabs.innerHTML = '';
  for (const [key, label] of BENCH_TABS) {
    const on = bench.tab === key;
    els.benchTabs.appendChild(h('button.bench-tab', { cls: on ? 'on' : '', data: { tab: key }, attrs: { role: 'tab', 'aria-selected': String(on) }, onclick: () => openBenchTab(key) },
      label, counts[key] ? h('b', { text: num(counts[key]) }) : null));
  }

  const pane = els.benchPane;
  const top = pane.scrollTop;
  const typing = document.activeElement && document.activeElement.classList.contains('bench-find') ? document.activeElement : null;
  const caret = typing ? typing.selectionStart : 0;
  const body = !info ? h('div.empty-note', { text: t('Reading the folder…') })
    : info.error ? h('div.empty-note', { text: t('Could not read the folder: {0}', errText(info.error)) })
      : !info.exists ? h('div.empty-note', null, projectFolder() ? t('This folder was not found. It may have been moved or deleted.') : t('The workspace is still empty.'))
        : { changes: changesPane, files: filesPane, procs: procsPane }[bench.tab]();
  pane.replaceChildren(bench.tab === 'procs' && info ? procsPane() : body);
  pane.scrollTop = top;
  if (typing) { const again = pane.querySelector('.bench-find'); if (again) { again.focus(); again.setSelectionRange(caret, caret); } }
}
function openBenchTab(tab) {
  bench.tab = tab;
  els.benchPane.scrollTop = 0;
  paintBench();
  if (tab === 'files' && !bench.tree.has('')) loadFolder('').then(paintBench);
  watchProcesses();
}
// The plan stays in sight while the answer that follows it is being written.
function paintBenchPlan() {
  if (!els.benchPlan || !benchShown()) return;
  const chat = currentChat();
  const plan = st.run && chat && st.run.chatId === chat.id ? st.run.plan : null;
  const steps = plan ? plan.steps : [];
  els.benchPlan.replaceChildren(...(steps.length ? [planCardEl(steps)] : []));
  setHidden(els.benchPlan, !steps.length);
}

const CHANGE_MARK = { new: ['+', t('New')], changed: ['•', t('Modified')], deleted: ['−', t('Deleted')], conflict: ['!', t('Conflict')] };
function diffLinesEl(text) {
  const box = h('pre.diff-lines', { attrs: { dir: 'ltr' } });
  const all = text.trimEnd().split('\n');
  // git's header lines only repeat the file name. They end at the first hunk;
  // after it «--- x» is a removed line that starts with two dashes (SQL, Lua).
  const from = all.findIndex((x) => x.startsWith('@@'));
  const lines = from >= 0 ? all.slice(from) : all.filter((x) => !/^(diff --git|index |--- |\+\+\+ |similarity |rename )/.test(x));
  addDiffLines(box, lines);
  return box;
}
function pathEl(path) {
  const at = path.replace(/\/$/, '').lastIndexOf('/') + 1;
  return h('bdi.bench-path-name', { title: path, attrs: { dir: 'ltr' } }, h('b', { text: path.slice(at) }), at ? h('span', { text: path.slice(0, at - 1) }) : null);
}
function changesPane() {
  const git = bench.info.git;
  if (!git) return h('div.empty-note', { text: t('This folder is not a git repository. Atria lists its changes under each answer, and you can revert them there.') });
  if (!git.changes.length) return h('div.empty-note', { text: t('Everything is committed. No new changes.') });
  const box = h('div.bench-list');
  for (const c of git.changes) {
    const open = bench.opened.has(c.path);
    const [mark, label] = CHANGE_MARK[c.status] || CHANGE_MARK.changed;
    box.appendChild(h('button.bench-row', { cls: open ? 'open' : '', data: { status: c.status }, attrs: { 'aria-expanded': String(open) }, onclick: async () => {
      if (open) bench.opened.delete(c.path); else { bench.opened.set(c.path, ''); await loadDiff(c.path); }
      paintBench();
    } }, h('i.change-mark', { text: mark, title: label }), pathEl(c.path), statEl(c)));
    if (open && bench.opened.get(c.path)) box.appendChild(diffLinesEl(bench.opened.get(c.path)));
  }
  if (git.more) box.appendChild(h('div.empty-note', { text: t('and {0} more file{s}', num(git.more)) }));
  return box;
}

const CODE_LINES_COLOURED = 1500;
function openBenchFile(path) {
  bench.file = { path };
  paintBench();
  els.benchPane.scrollTop = 0;
  loadFile(path).then(paintBench);
}
function fileView() {
  const { path, text, error } = bench.file;
  const box = h('div.bench-file', null, h('div.bench-file-head', null,
    iconButton('back', t('Back to files'), () => { bench.file = null; paintBench(); }), pathEl(path),
    h('button.btn.tiny', { text: t('Add to message'), onclick: () => insertMention(path) })));
  if (error) box.appendChild(h('div.empty-note', { text: t('Could not read: {0}', error) }));
  else if (text === undefined) box.appendChild(h('div.empty-note', { text: t('Reading…') }));
  else if (!text) box.appendChild(h('div.empty-note', { text: t('This file is empty.') }));
  else if (text.split('\n').length > CODE_LINES_COLOURED) box.appendChild(h('pre.bench-plain', { text, attrs: { dir: 'ltr' } }));
  else box.appendChild(window.md.code(text.replace(/\n$/, ''), (/\.([A-Za-z0-9]+)$/.exec(path) || ['', ''])[1].toLowerCase()));
  return box;
}
let findTimer = 0;
function filesPane() {
  if (bench.file) return fileView();
  const box = h('div.bench-list');
  const find = h('input.bench-find', { type: 'search', placeholder: t('Find a file'), value: bench.query, spellcheck: false, attrs: { dir: 'auto', 'aria-label': t('Find a file') } });
  find.oninput = () => {
    bench.query = find.value;
    clearTimeout(findTimer);
    findTimer = setTimeout(async () => {
      const query = find.value.trim(), root = bench.key;
      const found = query ? await window.__atria.project_suggest({ root, query }).catch(() => []) : null;
      if (root !== bench.key || query !== bench.query.trim()) return;
      bench.found = found;
      paintBench();
    }, 160);
  };
  box.appendChild(find);
  if (bench.found) {
    for (const path of bench.found) box.appendChild(h('button.bench-row', { onclick: () => openBenchFile(path) }, iconEl('file'), pathEl(path)));
    if (!bench.found.length) box.appendChild(h('div.empty-note', { text: t('No file has this name.') }));
    return box;
  }
  const level = (path, depth) => {
    const list = bench.tree.get(path);
    if (!list) return;
    if (!list.length && !depth) box.appendChild(h('div.empty-note', { text: t('This folder is empty.') }));
    for (const e of list) {
      const open = e.folder && bench.folders.has(e.path);
      const row = h('button.bench-row.tree', { cls: open ? 'open' : '', title: e.path, onclick: async () => {
        if (!e.folder) return openBenchFile(e.path);
        if (open) bench.folders.delete(e.path); else { bench.folders.add(e.path); if (!bench.tree.has(e.path)) await loadFolder(e.path); }
        paintBench();
      } }, e.folder ? iconEl('chev', 'tree-chev') : h('span.tree-gap'), iconEl(e.folder ? 'folder' : 'file'), h('bdi', { text: e.name, attrs: { dir: 'ltr' } }), e.folder ? null : h('small', { text: fmtBytes(e.size) }));
      row.style.setProperty('--depth', depth);
      box.appendChild(row);
      if (open) level(e.path, depth + 1);
    }
  };
  if (!bench.tree.has('')) loadFolder('').then(paintBench); // paints again when it is there
  level('', 0);
  return box;
}

function procsPane() {
  if (!bench.procs.length) return h('div.empty-note', { text: t('Nothing is running in the background. When Atria starts a dev server or a watcher, its output and stop button appear here.') });
  const box = h('div.bench-list');
  // Someone reading further up stays there when new output arrives.
  const old = els.benchPane.querySelector('.proc-out');
  const reading = old && old.dataset.id === bench.proc && old.scrollHeight - old.scrollTop - old.clientHeight > 40 ? old.scrollTop : -1;
  for (const p of [...bench.procs].reverse()) {
    const open = bench.proc === p.id;
    const state = p.running ? t('Running, {0}', agoText(p.started_at * 1000)) : p.exit === null ? t('Stopped') : t('Ended, exit code {0}', num(p.exit));
    box.appendChild(h('div.proc', { cls: (p.running ? 'running' : '') + (open ? ' open' : '') },
      h('button.bench-row', { title: p.command, attrs: { 'aria-expanded': String(open) }, onclick: async () => {
        bench.proc = open ? '' : p.id;
        bench.output = '';
        if (bench.proc) bench.output = String(await window.__atria.code_process_output({ id: p.id }).catch(errText) || '');
        paintBench();
        watchProcesses();
      } }, h('i.proc-dot'), h('span.proc-copy', null, h('bdi', { text: p.name, attrs: { dir: 'ltr' } }), h('small', { text: state }))),
      p.running ? h('button.btn.tiny', { text: t('Stop'), onclick: async (e) => {
        e.target.disabled = true;
        try { await window.__atria.code_process_stop({ id: p.id }); } catch (err) { toast(t('Not stopped: {0}', errText(err)), 'err'); }
        refreshBench();
      } }) : null));
    if (open) {
      const out = h('pre.proc-out', { text: cleanTerminal(bench.output).trimEnd() || t('Nothing printed yet.'), data: { id: p.id }, attrs: { dir: 'ltr' } });
      box.appendChild(out);
      setTimeout(() => { out.scrollTop = reading >= 0 ? reading : out.scrollHeight; }, 0);
    }
  }
  return box;
}

function bindBench() {
  loadBench();
  els.btnBench.onclick = () => toggleBench();
  els.benchClose.onclick = () => toggleBench(false);
  els.benchRefresh.onclick = () => { bench.info = null; paintBench(); refreshBench(); };
  els.benchOpen.onclick = () => window.__atria.reveal_path(bench.info.root).catch((e) => toast(t('Could not open the folder: {0}', errText(e)), 'err'));
  els.benchPick.onclick = pickFolderForChat;
  els.accessPick.onclick = (e) => { e.stopPropagation(); if (els.accessMenu.classList.contains('hidden')) openAccessMenu(); else closeAccessMenu(); };
  els.accessMenu.addEventListener('keydown', (e) => menuKeys(els.accessMenu, e));
  // The workbench is on the left edge, so moving right makes it wider.
  els.benchGrip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const from = e.clientX, width = els.bench.offsetWidth;
    const side = LANG === 'fa' ? 1 : -1; // the workbench is on the far side of the text
    const move = (ev) => { bench.width = Math.round(Math.min(760, window.innerWidth * 0.6, Math.max(300, width + (ev.clientX - from) * side))); els.bench.style.setProperty('--bench-w', bench.width + 'px'); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); bench.width = els.bench.offsetWidth || bench.width; saveBench(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
}

/* ---------------- «@file» in the composer ---------------- */

const mention = { menu: null, items: [], at: 0, seq: 0 };
// The «@part» being typed right before the caret: { from, query }, or null.
function mentionAt() {
  if (!codexOn()) return null;
  const before = els.input.value.slice(0, els.input.selectionStart);
  const m = /(^|[\s(«"])@([^\s@]{0,120})$/.exec(before);
  return m ? { from: before.length - m[2].length - 1, query: m[2] } : null;
}
function closeMention() {
  if (mention.menu) mention.menu.remove();
  Object.assign(mention, { menu: null, items: [], at: 0 });
  mention.seq++;
}
async function updateMention() {
  const here = mentionAt();
  if (!here) return closeMention();
  const seq = ++mention.seq;
  const items = await window.__atria.project_suggest({ root: workFolder(), query: here.query }).catch(() => []);
  if (seq !== mention.seq) return;
  mention.items = (items || []).slice(0, 12);
  mention.at = 0;
  if (!mention.items.length) return closeMention();
  paintMention();
}
function paintMention() {
  if (!mention.menu) {
    mention.menu = h('div.snippet-menu', { attrs: { role: 'listbox', 'aria-label': t('Project files') } });
    els.input.closest('.composer').appendChild(mention.menu);
  }
  mention.menu.replaceChildren(...mention.items.map((path, i) => h('div.sm-item', {
    cls: i === mention.at ? 'sel' : '', attrs: { role: 'option', 'aria-selected': String(i === mention.at) },
    onmousedown: (e) => { e.preventDefault(); pickMention(path); },
  }, iconEl('file'), pathEl(path))));
  const sel = mention.menu.querySelector('.sel');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}
// A path with a space needs quotes, or the model could not see where it ends.
function mentionText(path) { return /\s/.test(path) ? `@"${path}"` : '@' + path; }
function pickMention(path) {
  const here = mentionAt();
  closeMention();
  if (!here) return;
  const el = els.input;
  const text = mentionText(path) + ' ';
  el.setRangeText(text, here.from, el.selectionStart, 'end');
  autosize();
  el.focus();
}
function insertMention(path) {
  const el = els.input;
  const at = el.selectionStart;
  const gap = at > 0 && !/\s$/.test(el.value.slice(0, at)) ? ' ' : '';
  el.setRangeText(gap + mentionText(path) + ' ', at, el.selectionEnd, 'end');
  autosize();
  el.focus();
}
// True when the open menu used the key, so the composer must not act on it.
function mentionKey(e) {
  if (!mention.menu) return false;
  const n = mention.items.length;
  if (e.key === 'ArrowDown') mention.at = (mention.at + 1) % n;
  else if (e.key === 'ArrowUp') mention.at = (mention.at - 1 + n) % n;
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMention(); return true; }
  else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); pickMention(mention.items[mention.at]); return true; }
  else return false;
  e.preventDefault();
  paintMention();
  return true;
}
