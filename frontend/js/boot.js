/* Atria UI · start-up: window buttons, dialogs, shortcuts, links */
'use strict';

function cacheEls() {
  document.querySelectorAll('[id]').forEach((x) => { els[x.id] = x; });
}

// Every dialog closes the same way: its own buttons, the backdrop, or Escape.
function bindDialogs() {
  document.querySelectorAll('.modal-backdrop, .settings-page').forEach((m) => {
    m.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dismiss(m); });
    // Pressed and released on the backdrop: a text selection that ends outside
    // the box is not a request to close it.
    let pressed = false;
    m.addEventListener('mousedown', (e) => { pressed = e.target === m; });
    m.addEventListener('click', (e) => { if (pressed && e.target === m) dismiss(m); });
  });
}
function dismiss(m) {
  if (m === els.updateModal && updateInstalling) return;
  closeModal(m);
}

function closeMenus() {
  let closed = false;
  // The two lists of the ⋯ chips hang off closeMoreMenu, so they need no line here.
  for (const [menu, close] of [[els.modelMenu, closeModelMenu], [els.projectMenu, closeProjectMenu], [els.moreMenu, closeMoreMenu], [els.accessMenu, closeAccessMenu]]) {
    if (!menu.classList.contains('hidden')) { close(); closed = true; }
  }
  return closed;
}
function bindMenus() {
  document.addEventListener('mousedown', (e) => {
    if (!els.modelMenu.contains(e.target) && !els.modelPick.contains(e.target)) closeModelMenu();
    if (!els.projectMenu.contains(e.target) && !els.projectChip.contains(e.target)) closeProjectMenu();
    // The config and tool-set chips are rows of the ⋯ menu and their lists are placed outside
    // it, on the body. A click in one of those lists is a click on the tools menu as far as
    // folding goes, otherwise choosing a config would fold the panel it was chosen from.
    const insideTools = els.moreMenu.contains(e.target) || els.btnMore.contains(e.target)
      || (els.tierMenu && (els.tierMenu.contains(e.target) || els.tierPick.contains(e.target)))
      || (els.toolsetMenu && (els.toolsetMenu.contains(e.target) || els.toolsetPick.contains(e.target)));
    if (!insideTools) closeMoreMenu();
    if (!els.accessMenu.contains(e.target) && !els.accessPick.contains(e.target)) closeAccessMenu();
  });
  window.addEventListener('resize', () => { closeMenus(); if (benchShown() === els.bench.classList.contains('hidden')) syncBench(); else paintSide(); });
}

function onShortcut(e) {
  if (e.isComposing) return;
  const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
  // `code` is the physical key, so the shortcuts also work on a Persian layout.
  if (ctrl && e.code === 'KeyK') {
    e.preventDefault();
    if (topModal() === els.cmdk) closeModal(els.cmdk); else if (!topModal()) openCmdk();
  } else if (ctrl && e.code === 'KeyF' && topModal() === els.settingsModal) {
    e.preventDefault();
    els.settingsFind.focus();
    els.settingsFind.select();
  } else if (ctrl && e.code === 'KeyF' && !topModal()) {
    e.preventDefault();
    openSearch();
  } else if (ctrl && e.code === 'Comma' && !topModal()) {
    e.preventDefault();
    openSettings();
  } else if (ctrl && zoomKey(e)) {
    // done
  } else if (ctrl && e.code === 'Backquote' && !topModal()) {
    e.preventDefault();
    toggleTerminal();
  } else if (ctrl && e.code === 'KeyN' && !topModal()) {
    e.preventDefault();
    newChat();
  } else if (e.key === 'Escape' && !e.defaultPrevented) {
    if (closeMenus()) return;
    if (topModal()) dismiss(topModal());
    else if (!els.chatSearchBar.classList.contains('hidden')) closeSearch();
    else terminalEscape();
  } else trapTab(e);
}

// A link in an answer opens in the browser. Without this the webview itself
// would try to leave the app.
function onLinkClick(e) {
  const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
  if (!a) return;
  e.preventDefault();
  const url = a.getAttribute('href') || '';
  if (!/^https?:/i.test(url)) return;
  window.__atria.open_link({ url }).catch((err) => toast(t('Could not open the link: {0}', errText(err)), 'err'));
}

// Before the window goes away: what is on screen reaches the disk, including the
// part of an answer that is still being written. Never waits for long.
function saveEverything() {
  try {
    if (st.run) endRun({ stopped: true });
    saveConns();
    saveSettings();
  } catch (e) { console.error('save before closing:', e); }
  const written = dirtyChats.size || goneChats.size ? flushChats() : Promise.resolve();
  return Promise.race([Promise.all([written, connSaveQueue]), new Promise((done) => setTimeout(done, 1500))]);
}

// The window is transparent around its rounded corners, so a maximised window
// has to square them or the desktop shows through. The system also maximises it
// by a double click or a shortcut, hence the look at every change of size.
function watchMaximized() {
  let timer = 0;
  const look = async () => {
    let on;
    try { on = await window.__atria.invoke('plugin:window|is_maximized', { label: 'main' }); } catch { return; }
    document.body.classList.toggle('maxed', on === true);
    const name = on === true ? t('Restore the previous size') : t('Maximize');
    els.btnMax.title = name;
    els.btnMax.setAttribute('aria-label', name);
  };
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(look, 60); });
  look();
}

// The chat list may also be away because the workbench has its place.
function paintSide() {
  els.btnSide.setAttribute('aria-expanded', String(!els.frame.classList.contains('side-hidden') && !benchInPlaceOfList()));
}
function bindWindow() {
  const win = (name) => () => window.__atria[name]().catch((e) => console.error(name, e));
  els.btnMin.onclick = win('minimize_win');
  els.btnMax.onclick = win('maximize_win');
  els.btnClose.onclick = async () => { await saveEverything(); win('close_win')(); };
  watchMaximized();
  // The buttons sit on the drag strip of the frameless window.
  document.querySelectorAll('.titlebar button').forEach((b) => b.addEventListener('mousedown', (e) => e.stopPropagation()));
  const side = (hidden) => {
    els.frame.classList.toggle('side-hidden', hidden);
    paintSide();
    try { localStorage.setItem('atria.side.v1', hidden ? '0' : '1'); } catch {}
  };
  side(localStorage.getItem('atria.side.v1') === '0');
  els.btnSide.onclick = () => {
    if (!benchInPlaceOfList()) return side(!els.frame.classList.contains('side-hidden'));
    side(false);
    toggleBench(false);
  };
  window.addEventListener('beforeunload', saveEverything);
  document.addEventListener('visibilitychange', () => { if (document.hidden && (dirtyChats.size || goneChats.size)) flushChats(); });
}

// Runs one part of the start-up. A failure is reported and the rest still
// works, so one broken part never leaves a dead window.
const bootErrors = [];
function part(name, fn) {
  const failed = (e) => { bootErrors.push(name); console.error('boot ' + name + ':', e); };
  try {
    const r = fn();
    return r && r.catch ? r.catch(failed) : r;
  } catch (e) { return failed(e); }
}

async function boot() {
  cacheEls();
  part('window', bindWindow);
  part('dialogs', bindDialogs);
  part('menus', bindMenus);
  st.conns = loadConns();
  await part('connections', migrateConns);
  await part('mcp', hydrateMcpEnv);
  await part('secrets', hydrateConnSecrets);
  part('persona', migratePersona);
  const saved = localStorage.getItem(LS_ACTIVE_CONN) || '';
  st.activeConnId = st.conns.some((c) => c.id === saved) ? saved : st.conns[0] ? st.conns[0].id : '';
  localStorage.setItem(LS_ACTIVE_CONN, st.activeConnId);
  if (!projectById(st.currentProjectId)) setCurrentProject('');

  for (const [name, fn] of [['theme', bindTheme], ['settings', bindSettings], ['connection form', bindConns], ['chats', bindChats], ['projects', bindProjects],
    ['composer', bindComposer], ['code', bindBench], ['models', bindModels], ['memory', bindMemory], ['schedule', bindSchedule], ['updates', bindUpdates], ['skill studio', bindSkillStudio], ['the snow', bindSnow], ['tool sets', bindToolset], ['model config', bindTier]]) part(name, fn);
  els.btnSettings.onclick = () => openSettings();
  els.btnMemory.onclick = openMemory;
  els.btnProjects.onclick = openProjects;
  els.btnSchedule.onclick = openSchedule;
  els.btnSkills.onclick = () => openSkillsStudio();
  els.btnPalette.onclick = openCmdk;
  els.btnScroll.onclick = () => scrollBottom(true, true);
  watchMessages();
  document.addEventListener('click', onLinkClick);
  document.addEventListener('keydown', onShortcut);

  part('paint', () => {
    renderConvList();
    renderHistory('force');
    renderProjectChip();
    updateModelPick();
    updateConnTab();
    syncChips();
    paintUsage();
    autosize();
  });
  part('motion', bindMotion);
  part('events', listenEvents);
  part('version', async () => {
    const meta = await window.__atria.app_meta();
    appMeta = meta || null;
    if (meta && meta.version) els.spVersion.textContent = meta.version;
    // The release link carries the version, so it is written once the app knows it.
    paintGitHubLinks();
  });
  if (bootErrors.length) toast(t('Part of the app did not start ({0}). Restart the app.', ltr(bootErrors.join(', '))), 'err');

  // Scheduled results are added to the chats from the disk, never before them.
  part('disk', () => restoreFromDisk().then(collectScheduleResults));
  if (st.settings.auto_update) setTimeout(() => checkForUpdate(true), 1500);
  part('language', offerLanguage);
  // After a change of language the settings open again where they were.
  const reopen = sessionStorage.getItem('atria.reopen');
  sessionStorage.removeItem('atria.reopen');
  if (reopen) { openSettings(reopen); return; }
  // A first launch goes straight to the one thing that is missing.
  const conn = activeConn();
  if (connProblem(conn)) openConns(conn ? conn.id : null);
  else els.input.focus();
}

document.addEventListener('DOMContentLoaded', () => { window.__atriaBootPromise = boot(); });
