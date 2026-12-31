/* Atria UI · settings window: sections, search, behaviour, access levels, GitHub, MCP, network */
'use strict';

let settingsTab = 'conn';

const SETTINGS_TAB_COPY = {
  conn: [t('Connections & models'), t('The services Atria talks to, their keys and models.')],
  behavior: [t('Behavior'), t('Tone, length and form of the answers.')],
  tier: [t('Model config'), t('How hard the model is allowed to work: free, balanced or full.')],
  look: [t('Appearance'), t('Language, design, text size and keys.')],
  access: [t('Access & tools'), t('What Atria may touch and when it asks you first.')],
  integrations: [t('GitHub & MCP'), t('Your GitHub account and the external tools you connect to Atria.')],
  voice: [t('Voice'), t('The microphone, and the language packs it reads.')],
  sys: [t('System'), t('Updates, network and the data on this computer.')],
};

// The four doors, as anchors: the address is visible before the click, and the browser
// opens them the way it opens any link.
function paintGitHubLinks() {
  const box = els.ghLinks;
  if (!box) return;
  if (els.ghRepo) els.ghRepo.onclick = () => openExternal(GH_REPO);
  box.replaceChildren(...ghLinks().map((x) => h('a.gh-link', {
    href: x.href, target: '_blank', rel: 'noopener noreferrer', data: { gh: x.key },
  }, iconEl(x.icon, 'gh-ico'), h('span', { text: x.text }))));
}
function stabGo(tab) {
  const selected = SETTINGS_TAB_COPY[tab] ? tab : 'conn';
  settingsTab = selected;
  document.querySelectorAll('.stab').forEach((x) => {
    const active = x.dataset.tab === selected;
    x.classList.toggle('active', active);
    x.setAttribute('aria-current', active ? 'page' : 'false');
  });
  document.querySelectorAll('.stab-body').forEach((x) => x.classList.toggle('active', x.dataset.tab === selected));
  if (els.settingsTitle) els.settingsTitle.textContent = SETTINGS_TAB_COPY[selected][0];
  if (els.settingsSubtitle) els.settingsSubtitle.textContent = SETTINGS_TAB_COPY[selected][1];
  // The connection summary only means something in the connections section.
  setHidden(els.connSummary, selected !== 'conn');
  // Updates are checked while this section is often closed, so it is filled now.
  if (selected === 'sys') paintGitHubLinks();
  if (selected === 'voice') paintVoice();
  if (selected === 'sys' && typeof paintUpdateLog === 'function') {
    paintUpdateLog();
    if (typeof updateSeen !== 'undefined' && updateSeen) renderUpdateDetails(updateSeen, appMeta);
  }
  movePill();
  // Focus in the menu goes along with the open section.
  const now = document.activeElement;
  if (now && now.matches('.stab:not(.active)')) document.querySelector('.stab.active').focus({ preventScroll: true });
}
// The soft mark behind the open section slides to it.
function movePill() {
  const tab = document.querySelector('.stab.active');
  if (!tab || !tab.offsetWidth) return;
  Object.assign(els.settingsPill.style, { width: tab.offsetWidth + 'px', height: tab.offsetHeight + 'px', transform: `translate(${tab.offsetLeft}px, ${tab.offsetTop}px)` });
  if (els.settingsNav.scrollWidth > els.settingsNav.clientWidth) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
// Opens the last visited section; a chat that cannot run yet always lands on
// the connections section instead.
function openSettings(tab) {
  const wanted = typeof tab === 'string' ? tab : connProblem(activeConn()) ? 'conn' : settingsTab;
  openConns(null);
  stabGo(wanted);
}
function openConns(id) {
  const requested = id ? st.conns.find((c) => c.id === id) : null;
  const current = requested || activeConn();
  selectConn(current ? current.id : null);
  clearSettingsSearch();
  openModal(els.settingsModal);
  stabGo('conn');
  // Keyboard and screen readers start inside the window, not behind it.
  if (!els.settingsModal.contains(document.activeElement)) document.querySelector('.stab.active').focus({ preventScroll: true });
}

/* ---------------- search ---------------- */

// Every section and every setting that is on the page now: its name and the text
// around it. `data-find` holds other words people use for it.
function settingEntries() {
  const out = [];
  for (const body of document.querySelectorAll('.stab-body')) {
    const [section, about] = SETTINGS_TAB_COPY[body.dataset.tab];
    out.push({ tab: body.dataset.tab, section: t('Section'), title: section, box: null, text: foldText(section), all: foldText(section + ' ' + about) });
    for (const name of body.querySelectorAll('.set-group > h3, .cx-sec > h3, .set-label, .flabel, .acc-copy > b, .look-copy > b, #connAdd')) {
      const heading = name.tagName === 'H3';
      const box = heading ? name : name.closest('.set-row, .field, .acc, .look') || name;
      if (box.closest('.hidden')) continue;
      const title = [...name.childNodes].filter((n) => n.nodeName !== 'EM').map((n) => n.textContent).join('').trim();
      out.push({ tab: body.dataset.tab, section, title, box, text: foldText(title), all: foldText([title, heading ? '' : box.textContent, box.dataset.find || ''].join(' ')) });
    }
  }
  return out;
}
function findSettings(query) {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const inTitle = (x) => (words.every((w) => x.text.includes(w)) ? 0 : 1);
  return settingEntries().filter((x) => words.every((w) => x.all.includes(w))).sort((a, b) => inTitle(a) - inTitle(b)).slice(0, 12);
}
function paintSettingsSearch() {
  const query = els.settingsFind.value.trim();
  setHidden(els.settingsHits, !query);
  setHidden(els.settingsNav, !!query);
  els.settingsHits.innerHTML = '';
  if (!query) { movePill(); return; }
  const hits = findSettings(query);
  for (const x of hits) els.settingsHits.appendChild(h('button.sp-hit', { onclick: () => showSetting(x) }, h('span', { text: x.title }), h('small', { text: x.section })));
  if (!hits.length) els.settingsHits.appendChild(h('p', { text: t('No setting matches this.') }));
}
function clearSettingsSearch() {
  if (!els.settingsFind.value) return;
  els.settingsFind.value = '';
  paintSettingsSearch();
}
function showSetting({ tab, box }) {
  clearSettingsSearch();
  stabGo(tab);
  if (!box) { document.querySelector('.stab.active').focus({ preventScroll: true }); return; }
  box.scrollIntoView({ block: 'center' });
  box.classList.remove('found');
  void box.offsetWidth; // starts the mark again when it is the same setting
  box.classList.add('found');
  setTimeout(() => box.classList.remove('found'), 1800);
  const control = box.matches('button') ? box : box.querySelector('input:not(:disabled), select, textarea, button:not(:disabled)');
  (control || document.querySelector('.stab.active')).focus({ preventScroll: true });
}
function bindSettingsNav() {
  const step = (list, e) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by || !list.length) return null;
    e.preventDefault();
    return list[(list.indexOf(document.activeElement) + by + list.length) % list.length];
  };
  els.settingsNav.addEventListener('keydown', (e) => {
    const next = step([...els.settingsNav.querySelectorAll('.stab')], e);
    if (next) stabGo(next.dataset.tab);
  });
  els.settingsFind.oninput = paintSettingsSearch;
  const hits = () => [...els.settingsHits.querySelectorAll('.sp-hit')];
  const onKey = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && els.settingsFind.value) { e.preventDefault(); clearSettingsSearch(); els.settingsFind.focus(); return; }
    if (e.key === 'Enter' && e.target === els.settingsFind && hits()[0]) { e.preventDefault(); hits()[0].click(); return; }
    const next = step([els.settingsFind, ...hits()], e);
    if (next) next.focus();
  };
  els.settingsFind.addEventListener('keydown', onKey);
  els.settingsHits.addEventListener('keydown', onKey);
  window.addEventListener('resize', movePill);
}

/* ---------------- fields ---------------- */

function bindNumber(input, key, min, max, after) {
  if (!input) return;
  input.value = st.settings[key];
  input.onchange = () => {
    const v = Math.round(Number(input.value));
    st.settings[key] = Math.min(max, Math.max(min, Number.isFinite(v) && v ? v : DEFAULTS[key]));
    input.value = st.settings[key];
    saveSettings();
    if (after) after();
  };
}
function bindSwitch(input, key, after) {
  if (!input) return;
  input.checked = !!st.settings[key];
  input.onchange = () => { st.settings[key] = input.checked; saveSettings(); if (after) after(); };
}
// Text is stored while typing (so nothing is lost) and trimmed when the field is left.
function bindText(input, key, after) {
  if (!input) return;
  input.value = st.settings[key] || '';
  input.oninput = () => { st.settings[key] = input.value; saveSettingsSoon(); };
  input.onblur = () => {
    input.value = input.value.trim();
    st.settings[key] = input.value;
    saveSettings();
    if (after) after();
  };
}
// The model card changes the same value.
function paintTemp() {
  els.tempVal.value = st.settings.temp;
  els.tempOut.textContent = Number(st.settings.temp).toFixed(1);
  els.tempVal.style.setProperty('--at', Number(st.settings.temp) * 100 + '%');
}
function bindSettings() {
  document.querySelectorAll('.stab').forEach((b) => b.addEventListener('click', () => stabGo(b.dataset.tab)));
  bindSettingsNav();
  paintTemp();
  els.tempVal.oninput = () => {
    st.settings.temp = Number(els.tempVal.value);
    paintTemp();
    saveSettingsSoon();
  };
  bindSwitch(els.thinkVal, 'thinking', syncChips);
  bindThinkLevel();
  bindSwitch(els.streamVal, 'stream');
  bindSwitch(els.speechOutVal, 'speech_out', () => renderHistory('keep'));
  bindSwitch(els.autoMemVal, 'auto_mem');
  bindSwitch(els.dsSearchVal, 'ds_search');
  bindSwitch(els.webToolsVal, 'web_tools');
  bindSwitch(els.githubToolsVal, 'github_tools');
  bindSwitch(els.computerToolsVal, 'computer_tools');
  bindSwitch(els.terminalToolsVal, 'terminal_tools', syncChips); // Codex says so when it is off
  bindNumber(els.maxTokVal, 'max_tokens', 256, 65536, syncTierUI);
  bindNumber(els.ctxLimitVal, 'context_tokens', 4096, 200000, syncTierUI);
  // The config page carries the same two numbers, so it has to say Custom when one of them
  // is moved by hand.
  bindNumber(els.tierMaxTok, 'max_tokens', 256, 65536, syncTierUI);
  bindNumber(els.tierCtx, 'context_tokens', 4096, 200000, syncTierUI);
  bindText(els.wsVal, 'workspace', syncChips);
  bindText(els.dlRootVal, 'downloads_root', refreshDlRootInfo);
  refreshDlRootInfo();

  els.sysVal.value = st.settings.system || '';
  els.sysVal.oninput = () => { st.settings.system = els.sysVal.value; saveSettingsSoon(); };
  els.sysVal.onblur = saveSettings;
  els.sysReset.onclick = async () => {
    if (st.settings.system === PERSONA) return toast(t('This is already the default text.'), 'ok');
    if (st.settings.system.trim() && !await ask({ title: t('Restore the default text?'), body: t('The text you wrote is deleted.'), yes: t('Restore'), danger: true })) return;
    st.settings.system = PERSONA;
    els.sysVal.value = PERSONA;
    saveSettings();
  };

  els.fullAccessProfileVal.value = accessScope();
  els.fullAccessProfileVal.onchange = () => {
    const v = els.fullAccessProfileVal.value;
    st.settings.full_access_system = v === 'system';
    st.settings.full_access_profile = v !== 'workspace';
    saveSettings();
  };
  els.accessAsk.onchange = () => setAccessLevel(false);
  els.accessAuto.onchange = () => setAccessLevel(true);
  els.fullAccessVal.onchange = () => setFullAccessMode(els.fullAccessVal.checked);
  syncAccess();

  els.githubConnect.onclick = connectGithub;
  els.githubDisconnect.onclick = disconnectGithub;
  refreshGithubStatus();
  els.mcpAddBtn.onclick = mcpAddServer;
  if (els.mcpJsonBtn) els.mcpJsonBtn.onclick = mcpImportJson;
  if (els.mcpFullBtn) els.mcpFullBtn.onclick = () => setFullAccessMode(true);
  renderMcpHub();
  mcpRender();
  bindNetwork();
  els.btnRevealAtria.onclick = () => window.__atria.reveal_dir().catch((e) => toast(t('Could not open the folder: {0}', errText(e)), 'err'));
  els.btnDiagCopy.onclick = async () => {
    if (await copyText(diagText())) toast(t('The report is on the clipboard.'));
    else toast(t('Could not copy the report.'), 'err');
  };
  els.btnDiagSave.onclick = async () => {
    try {
      const where = await window.__atria.invoke('code_save', { text: diagText(), suggestedName: 'atria-diagnostics.txt' });
      if (where) toast(t('Saved: {0}', where));
    } catch (e) { toast(t('The report was not saved: {0}', errText(e)), 'err'); }
  };
  els.btnWipe.onclick = async () => {
    const count = st.chats.length;
    if (!count) return toast(t('There are no chats to delete.'), 'ok');
    if (!await ask({ title: t('Delete {0} chat{s}?', num(count)), body: t('All chats are deleted from this computer. This cannot be undone.'), yes: t('Delete all'), danger: true })) return;
    if (st.sending) stop();
    wipeChats();
    toast(t('All chats deleted.'), 'ok');
  };
}
function refreshDlRootInfo() {
  if (!els.dlRootInfo) return;
  if (!(window.__atria && window.__atria.downloads_root_info)) { els.dlRootInfo.textContent = ''; return; }
  window.__atria.downloads_root_info((st.settings.downloads_root || '').trim()).then((r) => {
    els.dlRootInfo.dataset.tone = r && r.error ? 'bad' : 'idle';
    els.dlRootInfo.textContent = r && r.error ? errText(r.error) : r && r.resolved ? t('Folder in use: {0}', ltr(r.resolved)) : '';
  }).catch(() => { els.dlRootInfo.textContent = ''; });
}

/* ---------------- access level ---------------- */

function accessScope() {
  return st.settings.full_access_system ? 'system' : st.settings.full_access_profile ? 'profile' : 'workspace';
}
// The three access levels are stored as two flags: Full Access, and what stays
// in force without it (ask first / open public links unasked).
function syncAccess() {
  const full = st.settings.full_access_mode === true;
  const auto = st.settings.autonomous_mode === true;
  if (els.fullAccessVal) els.fullAccessVal.checked = full;
  if (els.accessAuto) els.accessAuto.checked = !full && auto;
  if (els.accessAsk) els.accessAsk.checked = !full && !auto;
  if (els.agentToolsState) els.agentToolsState.textContent = full ? t('On') : t('Off');
  if (els.mcpList) mcpRender();   // the notice on the MCP cards is about this very switch
  if (els.navAccessFlag) {
    els.navAccessFlag.classList.toggle('hidden', !full);
    els.navAccessFlag.title = t('Full Access is on');
  }
}
function setAccessLevel(autonomous) {
  st.settings.autonomous_mode = autonomous;
  saveSettings();
  if (st.settings.full_access_mode === true) { setFullAccessMode(false); return; }
  syncAccess();
  toast(autonomous ? t('Public links open without asking.') : t('Asks you before every action.'), 'ok');
}
const SCOPE_LABEL = {
  workspace: t('Workspace only'),
  profile: t('User profile, except protected paths'),
  system: t('Whole system, except protected paths'),
};
async function setFullAccessMode(enabled) {
  const next = enabled === true;
  const repaint = () => { syncAccess(); syncChips(); };
  if (next === (st.settings.full_access_mode === true)) { repaint(); return false; }
  if (next && !await ask({
    title: t('Turn on Full Access?'),
    body: t('Atria runs terminal commands, writes files, opens links, changes GitHub and calls MCP tools without asking each time.\n\nWhere it may write files: {0}.\nEach command runs for at most 10 minutes, without admin rights, and its text and output stay in the chat. Deleting files directly, merging, and GitHub settings and secrets stay off.\n\nThe main risk: text on a web page or in an untrusted file can trick the model into running a harmful command (prompt injection).', SCOPE_LABEL[accessScope()]),
    yes: t('Turn on'),
    danger: true,
  })) { repaint(); return false; }
  st.settings.full_access_mode = next;
  saveSettings();
  repaint();
  const stopping = !next && st.sending;
  if (stopping) stop();
  toast(next
    ? t('Full Access is on and works from the next message.')
    : t('Full Access is off.{0}', stopping ? t(' The current answer is stopped too.') : ''), next ? 'warn' : 'ok');
  return true;
}

/* ---------------- GitHub ---------------- */

function paintGithubStatus(identity, error) {
  if (!els.githubStatus) return;
  if (error) {
    els.githubStatus.textContent = t('GitHub status: {0}', error);
    return;
  }
  if (identity && identity.login) {
    els.githubStatus.textContent = t('Connected as {0}.', ltr('@' + identity.login));
    if (els.githubDisconnect) els.githubDisconnect.disabled = false;
  } else {
    els.githubStatus.textContent = t('Not connected. Public repositories can still be read without a token.');
    if (els.githubDisconnect) els.githubDisconnect.disabled = true;
  }
}
async function refreshGithubStatus() {
  if (!els.githubStatus || !window.__atria || !window.__atria.github_status) return;
  els.githubStatus.textContent = t("Checking the system's secure store…");
  try { paintGithubStatus(await window.__atria.github_status()); }
  catch (e) {
    paintGithubStatus(null, errText(e));
    if (els.githubDisconnect) els.githubDisconnect.disabled = false; // an expired token must be removable
  }
}
async function connectGithub() {
  if (!els.githubTokenInput || !window.__atria || !window.__atria.github_connect) return;
  let token = String(els.githubTokenInput.value || '').trim();
  if (!token) { toast(t('Enter the token here in Settings. Do not send it in the chat.'), 'warn'); return; }
  els.githubConnect.disabled = true;
  els.githubStatus.textContent = t('Testing the token and saving it securely…');
  try {
    const identity = await window.__atria.github_connect({ token });
    els.githubTokenInput.value = '';
    paintGithubStatus(identity);
    toast(t('GitHub connected and saved.'), 'ok');
  } catch (e) {
    // The token stays in its field: the network may be all that failed.
    const message = errText(e).split(token).join(t('[hidden]'));
    paintGithubStatus(null, message);
    toast(t('GitHub could not be saved. Details are in Settings.'), 'err');
  } finally {
    token = '';
    els.githubConnect.disabled = false;
  }
}
async function disconnectGithub() {
  if (!window.__atria || !window.__atria.github_disconnect) return;
  if (!await ask({ title: t('Disconnect GitHub?'), body: t('The token is removed from this computer. It stays valid on GitHub; revoke it there if you no longer need it.'), yes: t('Disconnect'), danger: true })) return;
  try {
    await window.__atria.github_disconnect();
    if (els.githubTokenInput) els.githubTokenInput.value = '';
    paintGithubStatus(null);
    toast(t('GitHub disconnected.'), 'ok');
  } catch (e) { paintGithubStatus(null, errText(e)); }
}

/* ---------------- how much the model may think ----------------
 * The switch above it only shows or hides a thinking block. This asks for one:
 * the same number ends up in the request body, in the words of whichever dialect is
 * connected (client.rs: ask_for_thinking), and a provider that does not know the
 * parameter gets the request without it instead of an error nobody can act on.
 */
const THINK_LEVELS = ['', 'low', 'medium', 'high'];
const THINK_TOKENS = { low: 2048, medium: 8192, high: 16384 };
const THINK_LEVEL_WORDS = { low: 'Some', medium: 'More', high: 'Most' };
// Mirrors Reasoning::budget in the engine, so the number shown is the number asked for.
function thinkBudget(level) {
  const want = THINK_TOKENS[level] || 0;
  const fit = Math.min(want, Math.max(0, (Number(st.settings.max_tokens) || 0) - 1024));
  return fit >= 1024 ? fit : 0;
}
function thinkLevelNote(level) {
  if (!level) return t('The model answers straight away, with no thinking block asked for.');
  const fit = thinkBudget(level);
  const model = String(effModel() || '');
  if (!fit) return t('The answer allowance ({0} tokens) is too small for a thought, so none is asked.', fmtN(Number(st.settings.max_tokens) || 0));
  const conn = typeof activeConn === 'function' ? activeConn() : null;
  let cost = t('Up to {0} of the {1} answer tokens may go to thinking.', fmtN(fit), fmtN(Number(st.settings.max_tokens) || 0));
  // The switch above only decides whether the block is visible. Saying so is the honest
  // half of the contract: without it, hiding the thought would silently stop the model from thinking.
  if (!st.settings.thinking) cost = t('{0} The switch above is off, so you will not see it — the tokens are still spent.', cost);
  // The web account has one switch for this, not a budget (dsweb.rs sends thinking_enabled).
  if (conn && conn.kind === 'deepseek_web') return t('{0} On the DeepSeek web account this is the DeepThink switch of the site itself: any level above none turns it on, and the thought stays out of the next turn.', cost);
  // Every current Messages model can think, name aside; the heuristic over model names only
  // has to carry third-party chat completions, where the parameter is optional.
  const can = !conn || conn.kind !== 'openai' || (typeof modelCapabilities === 'function' && modelCapabilities(conn, model).reasoning);
  if (can) return cost;
  return t('{0} The model “{1}” does not look like one that thinks — a provider that does not know this gets the request without it.', cost, ltr(model || t('no model chosen')));
}
function paintThinkLevel() {
  const want = THINK_LEVELS.includes(st.settings.think_level) ? st.settings.think_level : '';
  document.querySelectorAll('input[name="thinkLevel"]').forEach((x) => { x.checked = x.value === want; });
  if (els.thinkLevelNote) els.thinkLevelNote.textContent = thinkLevelNote(want);
}
function bindThinkLevel() {
  if (!els.thinkLevelNote) return;
  document.querySelectorAll('input[name="thinkLevel"]').forEach((x) => {
    x.onchange = () => {
      if (!x.checked) return;
      st.settings.think_level = x.value;
      saveSettings();
      syncTierUI();
      paintThinkLevel();
      toast(x.value ? t('Thinking depth: {0}', t(THINK_LEVEL_WORDS[x.value])) : t('Thinking depth: none'), 'ok');
    };
  });
  paintThinkLevel();
}

/* ---------------- MCP servers (Full Access only) ----------------
 * An MCP server is a program on this computer that hands Atria more tools. The engine speaks the
 * protocol (crates/atria-core/src/mcp.rs, with its own tests against a real stdio server); this is
 * the part where a person adds one, finds out whether it answered, and takes it out of the way
 * again without deleting it.
 */

function mcpServers() {
  if (!Array.isArray(st.settings.mcp_servers)) st.settings.mcp_servers = [];
  return st.settings.mcp_servers;
}
// A server can be parked (off) and stay configured; only the awake ones go to the engine.
function mcpActive() { return mcpServers().filter((sv) => !sv.off); }
// The engine advertises MCP tools only under Full Access, so a configured server that is not being
// used has to say so on the card instead of quietly doing nothing.
function mcpIdle() { return st.settings.full_access_mode !== true && mcpActive().length > 0; }
/* What the browser may keep: the shape of a server and the NAMES of its variables. A test result
 * is not stored — a green "Connected, 4 tools" that survived a restart would be a lie about a
 * server that nothing has asked since. */
function mcpForStorage(servers) {
  return servers.map((sv) => ({
    name: sv.name, command: sv.command, args: Array.isArray(sv.args) ? sv.args : [],
    env: (sv.env || []).map((e) => String(e).split('=')[0] + '='),
    off: !!sv.off, _envId: sv._envId || '',
  }));
}
// MCP servers often need tokens in their environment. Like API keys, those
// values live in the OS credential store; browser storage keeps names only.
async function storeMcpEnv(sv) {
  if (!sv || !(sv.env || []).length) return;
  if (!sv._envId) sv._envId = 'mcp-env-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  try {
    await window.__atria.secret_set({ id: sv._envId, value: JSON.stringify(sv.env) });
    // The values stay in memory for as long as Atria runs — the test that is being asked needs them.
    // What leaves the process is mcpForStorage's business, and that keeps names only.
    saveSettings();
  } catch (e) {
    toast(t('The environment values of {0} could not be stored securely; they last only until the app closes.', iso(sv.name)), 'err');
  }
}
async function hydrateMcpEnv() {
  for (const sv of mcpServers()) {
    sv._status = ''; sv._ok = false; sv._tools = []; sv._ms = 0;   // nothing has been asked yet
    if (sv._envId) {
      try {
        const stored = await window.__atria.secret_get({ id: sv._envId });
        if (stored) sv.env = JSON.parse(stored);
      } catch (e) { // the names stay, so the user sees what is missing
        sv._ok = false;
        sv._status = t('The environment values could not be read from the secure store: {0}', errText(e));
      }
    } else if ((sv.env || []).some((e) => String(e).split('=')[1])) await storeMcpEnv(sv); // plain text from an older version
  }
  saveSettings();
  mcpRender();
}
const MCP_BUSY = t('Testing… The first run downloads the server program and can take up to three minutes.');
function mcpRender() {
  if (!els.mcpList) return;
  els.mcpList.innerHTML = '';
  const servers = mcpServers();
  if (els.mcpIdle) els.mcpIdle.classList.toggle('hidden', !mcpIdle());
  if (!servers.length) { els.mcpList.appendChild(mk('div', 'mcp-empty', t('No MCP servers yet.'))); return; }
  servers.forEach((sv, i) => {
    const command = [sv.command || '', ...(Array.isArray(sv.args) ? sv.args : [])].join(' ');
    const tools = Array.isArray(sv._tools) ? sv._tools : [];
    const card = h('div.mcp-card', { cls: sv.off ? 'off' : '' },
      h('div.mcp-head', null,
        h('span.switch-field.sm', null, h('input', { type: 'checkbox', checked: !sv.off, onchange: (x) => mcpToggle(i, x.target.checked) }), h('span.switch')),
        h('span.mcp-name', { text: sv.name, title: sv.off ? t('Parked — Atria does not ask this server for tools') : '' }),
        h('button.btn.tiny', { text: sv._status === MCP_BUSY ? t('Testing…') : tools.length ? t('Test again') : t('Test'), disabled: sv._status === MCP_BUSY || !!sv.off, onclick: () => mcpTestServer(i) }),
        h('button.btn.tiny.danger', { text: t('Delete'), onclick: () => mcpRemoveServer(i) })),
      h('div.mcp-cmd', { text: command, dir: 'ltr' }));
    if (tools.length) card.appendChild(h('div.mcp-tools', null,
      h('b', { text: t('{0} tool{s}', num(tools.length)) }),
      ...tools.map((x) => {
        const need = ((x.input_schema || {}).required) || [];
        return h('span.mcp-tool', { text: x.name, title: [x.description, need.length ? need.join(', ') : ''].filter(Boolean).join(' · ') });
      })));
    if (sv._server) card.dataset.server = [sv._server, sv._version].filter(Boolean).join(' ');
    if (sv._status) card.appendChild(h('div.mcp-status', { cls: sv._ok ? 'ok' : sv._status === MCP_BUSY ? '' : 'err', text: sv._status + (sv._ms ? ' · ' + t('{0} ms', num(sv._ms)) : '') + (sv._server ? ' · ' + ltr([sv._server, sv._version].filter(Boolean).join(' ')) : '') }));
    else card.appendChild(h('div.mcp-status', { cls: sv.off ? 'off' : '', text: sv.off ? t('Parked — Atria does not ask this server for tools') : t('Not tested since Atria started.') }));
    // What a server asks the model to know is passed on by the engine; the card shows it, so the
    // person can see what their own tool tells the assistant.
    if (!sv.off && sv._words) card.appendChild(h('div.mcp-words', { text: t('It tells the model: {0}', clip(sv._words, 130)), title: sv._words }));
    els.mcpList.appendChild(card);
  });
}
function mcpToggle(i, on) {
  const sv = mcpServers()[i];
  if (!sv) return;
  sv.off = !on;
  if (sv.off) { sv._status = ''; sv._tools = []; }
  saveSettings();
  mcpRender();
  toast(sv.off ? t('{0} is parked. Its tools are gone from the next message.', iso(sv.name))
    : t('{0} wakes up. Its tools come back from the next message.', iso(sv.name)), 'ok');
}
// Splits a line on spaces the way a shell does, so a quoted path or value may
// contain spaces.
function splitWords(line) {
  const out = [];
  let word = '', quote = '', open = false;
  for (const ch of String(line || '')) {
    if (quote) { if (ch === quote) quote = ''; else word += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; open = true; }
    else if (/\s/.test(ch)) { if (word || open) out.push(word); word = ''; open = false; }
    else word += ch;
  }
  if (word || open) out.push(word);
  return out;
}
function parseEnv(text) {
  const out = splitWords(text);
  const bad = out.find((x) => x.indexOf('=') < 1);
  if (bad !== undefined) throw new Error(t('An environment variable must look like K=V: {0}', ltr(bad)));
  if (out.length > 16) throw new Error(t('At most 16 environment variables are accepted.'));
  return out;
}
/* Claude Desktop, Cursor and Codex all save their servers in one shape:
 *   {"mcpServers": {"fs": {"command": "npx", "args": ["-y", "…"], "env": {"K": "V"}}}}
 * Someone moving a setup that already works should be able to paste it. Atria's own list (an array
 * of {name, command, args, env}) is accepted too, as is a bare map without the wrapper. Anything
 * that is not stdio — a `url` or `type` entry — is refused with the reason, not silently dropped.
 */
function mcpEnvList(env) {
  if (Array.isArray(env)) return env.map(String);
  if (env && typeof env === 'object') return Object.entries(env).map(([k, v]) => `${k}=${v === undefined || v === null ? '' : v}`);
  return [];
}
function mcpFromJson(text) {
  let raw;
  try { raw = JSON.parse(String(text || '')); }
  catch (e) { throw new Error(t('This is not valid JSON: {0}', errText(e))); }
  const roots = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw.mcpServers || raw.mcp_servers || raw.servers || raw) : raw;
  const entries = Array.isArray(roots) ? roots.map((x) => [x && x.name, x])
    : (roots && typeof roots === 'object' ? Object.entries(roots) : []);
  const out = [], skipped = [];
  for (const [key, item] of entries) {
    const name = String((item && item.name) || key || '').trim();
    if (!name) { skipped.push({ name: ltr(String(key || '')), why: t('no name') }); continue; }
    if (!item || typeof item !== 'object') { skipped.push({ name, why: t('the entry is not an object') }); continue; }
    if (item.url || (item.type && item.type !== 'stdio')) {
      skipped.push({ name, why: t('Atria starts a program, it does not open a link (stdio only)') }); continue;
    }
    const command = String(item.command || item.cmd || '').trim();
    if (!command) { skipped.push({ name, why: t('no command') }); continue; }
    const argsRaw = item.args !== undefined ? item.args : (item.arguments !== undefined ? item.arguments : []);
    const args = (typeof argsRaw === 'string' ? splitWords(argsRaw) : Array.isArray(argsRaw) ? argsRaw.map(String) : []).slice(0, 16);
    out.push({ name, command, args, env: mcpEnvList(item.env) });
  }
  if (!out.length && !skipped.length) throw new Error(t('No MCP server found in this text. It needs a "mcpServers" object or a list of servers.'));
  return { servers: out, skipped };
}
async function mcpImportJson() {
  let parsed;
  try { parsed = mcpFromJson(els.mcpJson.value); }
  catch (e) { return toast(errText(e), 'warn'); }
  const servers = mcpServers();
  let added = 0;
  const skipped = parsed.skipped.map((x) => `${x.name}: ${x.why}`);
  for (const want of parsed.servers) {
    const twin = servers.find((s) => String(s.name).toLowerCase() === want.name.toLowerCase());
    if (twin) {
      if (twin.command === want.command && JSON.stringify(twin.args) === JSON.stringify(want.args)) {
        skipped.push(`${want.name}: ${t('already here, the same command')}`);
        continue;
      }
      want.name = want.name + '-2';   // two servers of the same name would be one tool namespace
    }
    const sv = { ...want, off: false, _status: MCP_BUSY, _tools: [] };
    servers.push(sv);
    added += 1;
    storeMcpEnv(sv);
    mcpTestServer(servers.length - 1);
  }
  saveSettings();
  els.mcpJson.value = '';
  mcpRender();
  if (!added) return toast(t('Nothing added. {0}', skipped.slice(0, 3).join(' · ') || t('the servers were already there')), 'warn');
  toast(t('{0} server{s} added, and Atria is asking them for their tools now{1}', num(added),
    skipped.length ? t(' · {0} skipped: {1}', num(skipped.length), skipped.slice(0, 3).join(' · ')) : ''), 'ok');
}
function mcpAddServer() {
  const name = String(els.mcpName.value || '').trim();
  const command = String(els.mcpCmd.value || '').trim();
  let env = [];
  try { env = parseEnv(els.mcpEnv.value); } catch (e) { return toast(errText(e), 'warn'); }
  if (!name) return toast(t("Enter the MCP server's name."), 'warn');
  if (!command) return toast(t("Enter the MCP server's command."), 'warn');
  const servers = mcpServers();
  if (servers.some((s) => String(s.name).toLowerCase() === name.toLowerCase())) return toast(t('You already have a server with this name.'), 'warn');
  servers.push({ name, command, args: splitWords(els.mcpArgs.value), env, off: false, _status: MCP_BUSY, _tools: [] });
  saveSettings();
  storeMcpEnv(servers[servers.length - 1]);
  for (const input of [els.mcpName, els.mcpCmd, els.mcpArgs, els.mcpEnv]) input.value = '';
  mcpTestServer(servers.length - 1);
}
async function mcpTestServer(i) {
  const sv = mcpServers()[i];
  if (!sv || sv.off) return;
  sv._status = MCP_BUSY;
  sv._ms = 0;
  mcpRender();
  const startedAt = Date.now();
  try {
    const res = await window.__atria.mcp_test_server({ name: sv.name, command: sv.command, args: sv.args || [], env: sv.env || [] });
    sv._ok = true;
    sv._tools = (res && res.tools) || [];
    // The engine timed the handshake itself, which is the part that costs anything.
    sv._ms = Number(res && res.ms) || Date.now() - startedAt;
    sv._server = String((res && res.server) || '');
    sv._version = String((res && res.version) || '');
    sv._words = String((res && res.instructions) || '');
    sv._status = sv._tools.length ? t('Connected, {0} tool{s}', num(sv._tools.length)) : t('Connected, but it advertises no tool.');
  } catch (e) {
    sv._ok = false;
    sv._tools = [];
    sv._ms = Date.now() - startedAt;
    sv._status = t('Not connected: {0}', errText(e));
  }
  saveSettings();
  mcpRender();
}
async function mcpRemoveServer(i) {
  const sv = mcpServers()[i];
  if (!sv || !await ask({ title: t('Delete server {0}?', iso(sv.name)), body: t('Its command and saved environment variables are deleted.'), yes: t('Delete server'), danger: true })) return;
  st.settings.mcp_servers = mcpServers().filter((x) => x !== sv);
  if (sv._envId) window.__atria.secret_delete({ id: sv._envId }).catch(() => {});
  saveSettings();
  mcpRender();
}
const MCP_HUB = [
  { name: 'filesystem', command: 'npx', args: (p) => `-y @modelcontextprotocol/server-filesystem ${p}`, env: '', hint: t('Access to the files of one folder (the path below is your workspace)') },
  { name: 'memory', command: 'npx', args: () => '-y @modelcontextprotocol/server-memory', env: '', hint: t("MCP's graph-based memory") },
  { name: 'fetch', command: 'uvx', args: () => 'mcp-server-fetch', env: '', hint: t('Reads the content of links — needs uv (Python)') },
  { name: 'everything', command: 'npx', args: () => '-y @modelcontextprotocol/server-everything', env: '', hint: t("The protocol's own test server: it answers with samples of every kind") },
];
/* The filesystem preset needs a real folder: the workspace if there is one, and a path shaped for
 * the system that is running, because a Windows user who pastes ~/Documents gets nothing. */
function mcpFolderHint() {
  const ws = String(st.settings.workspace || '').trim();
  if (ws) return ws.replace(/\\/g, '/');
  return (appMeta && appMeta.os === 'windows') ? 'C:/Users/you/Documents' : '~/Documents';
}
function renderMcpHub() {
  if (!els.mcpHub) return;
  els.mcpHub.innerHTML = '';
  const home = mcpFolderHint();
  for (const item of MCP_HUB) {
    const args = item.args(home);
    els.mcpHub.appendChild(h('button.preset-chip', { text: item.name, title: item.hint, onclick: () => {
      els.mcpName.value = item.name;
      els.mcpCmd.value = item.command;
      els.mcpArgs.value = args;
      els.mcpEnv.value = item.env;
      els.mcpArgs.focus();
    } }));
  }
}

/* ---------------- network ---------------- */

// The proxy serves both the chat and the updater.
function bindNetwork() {
  const paint = (tone, text) => { els.netConnResult.textContent = text || ''; els.netConnResult.className = 'net-result' + (tone ? ' ' + tone : ''); };
  const store = () => window.__atria.invoke('net_set_proxy', { url: String(els.netProxy.value || '').trim() });
  els.netProxySave.onclick = async () => {
    try {
      await store();
      paint('ok', els.netProxy.value.trim() ? t('Proxy saved. Chats, web, GitHub and updates go through it.') : t('Proxy cleared. The connection is direct.'));
    } catch (e) { paint('err', errText(e)); }
  };
  els.netConnTest.onclick = async () => {
    const btn = els.netConnTest;
    btn.disabled = true;
    paint('', t('Testing…'));
    try {
      await store(); // test what the field shows, not the last saved value
      const res = await window.__atria.invoke('net_test_conn', { baseUrl: (activeConn() || {}).base || '' });
      paint(res.ok ? 'ok' : 'err', engineText(res.message));
    } catch (e) { paint('err', errText(e)); }
    finally { btn.disabled = false; }
  };
  window.__atria.invoke('net_proxy_get', {}).then((r) => { if (r) els.netProxy.value = r.url || ''; }).catch(() => {});
}

/* ---------------- voice: the microphone and its language packs ---------------- */

// A pack is a group of languages, so the chip shows the codes the recognizer itself
// uses. The few names here exist so that typing "persian" or "فارسی" finds the pack;
// an unknown code is shown as it is rather than guessed at.
const ASR_LANG_NAMES = {
  en: 'English', fa: 'Persian', ar: 'Arabic', pt: 'Portuguese', es: 'Spanish', it: 'Italian',
  ru: 'Russian', uk: 'Ukrainian', fr: 'French', de: 'German', zh: 'Chinese', yue: 'Cantonese',
  ja: 'Japanese', ko: 'Korean', tr: 'Turkish', az: 'Azerbaijani', kk: 'Kazakh', ky: 'Kyrgyz',
  uz: 'Uzbek', tg: 'Tajik', tk: 'Turkmen', tt: 'Tatar', ba: 'Bashkir', be: 'Belarusian',
  hi: 'Hindi', ur: 'Urdu', ta: 'Tamil', te: 'Telugu', bn: 'Bengali', he: 'Hebrew', el: 'Greek',
};
const ASR_STATE_TEXT = {
  ready: ['Ready', 'ok'], missing: ['Not downloaded', ''], unverified: ['Copied here, not verified', 'warn'],
  stale: ['Built for another version', 'warn'], broken: ['Damaged', 'bad'],
};
let asrSeen = null;
const asrJobs = new Map();
// The last failure of each pack, kept after the job is gone: a download that
// refused to finish is exactly the moment a person wants to read why.
const asrFaults = new Map();

const asrMb = (n) => (n ? Math.max(1, Math.round(n / 1048576)) : 0);

function asrMatch(pack, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  if (pack.id.toLowerCase().includes(q)) return true;
  return (pack.langs || []).some((code) => {
    const name = ASR_LANG_NAMES[code] || '';
    return code.includes(q) || name.toLowerCase().includes(q) || t(name).toLowerCase().includes(q);
  });
}

function asrRow(pack) {
  const job = asrJobs.get(pack.id);
  const [stateText, stateTone] = ASR_STATE_TEXT[job ? 'missing' : pack.state] || [pack.state, ''];
  const chips = (pack.langs || []).map((code) => h('span.asr-code', {
    text: code, attrs: { title: (ASR_LANG_NAMES[code] || code) },
  }));
  const size = h('span.asr-size', { text: asrMb(pack.packed) + ' MB' });
  const state = h('span.asr-state' + (stateTone ? '.' + stateTone : ''), { text: job ? t('Downloading') : t(stateText) });
  // A ready pack offers both decisions: what the microphone listens with, and getting
  // the space back. An unfinished one offers one button and nothing else.
  const actions = h('span.asr-acts');
  if (job) {
    actions.appendChild(h('button.asr-btn.stop', { text: t('Stop'), onclick: () => window.__atria.asr_cancel({ id: pack.id }) }));
  } else if (pack.state === 'ready') {
    const chosen = String(st.settings.voice_pack || '') === pack.id;
    if (!pack.core) {
      actions.appendChild(h('button.asr-btn.use' + (chosen ? '.on' : ''), { text: chosen ? t('In use') : t('Use this'), onclick: () => asrPick(pack.id) }));
    }
    actions.appendChild(h('button.asr-btn.del', { text: t('Remove'), onclick: () => asrRemove(pack.id) }));
  } else {
    actions.appendChild(h('button.asr-btn.get', { text: pack.state === 'missing' ? t('Download') : t('Download again'), onclick: () => asrStart(pack.id) }));
  }
  const bar = job ? h('i.asr-bar', { attrs: { style: 'width:' + Math.min(100, Math.round((job.downloaded / Math.max(1, job.total)) * 100)) + '%' } }) : h('i.asr-bar.none');
  const fault = (job && job.error) || asrFaults.get(pack.id) || '';
  const note = fault ? h('div.asr-error', { text: ltr(fault) }) : null;
  return h('div.asr-row' + (pack.state === 'ready' ? '.have' : ''), {},
    h('div.asr-main', {}, h('span.asr-id', { text: pack.id, attrs: { dir: 'ltr' } }), ...chips),
    size, state, bar, actions, note || h('span.asr-blank'));
}

// The microphone to record from and the language to dictate in. Both are stored by name,
// not by index: an unplugged headset comes back under the same name.
function paintMic(info) {
  const pick = document.getElementById('voiceDevice');
  const langs = document.getElementById('voiceLang');
  const note = document.getElementById('voiceNote');
  const langNote = document.getElementById('voiceLangNote');
  const wanted = String(st.settings.voice_device || '');
  window.__atria.voice_devices({}).then((view) => {
    const list = (view && view.devices) || [];
    pick.innerHTML = '';
    pick.appendChild(h('option', { attrs: { value: '' }, text: t('System default') }));
    for (const device of list) {
      // `selected` is left out entirely when it does not apply: an attribute holding the
      // string "null" would still select the option.
      const attrs = { value: device.name };
      if (device.name === wanted || (!wanted && device.default)) attrs.selected = 'selected';
      pick.appendChild(h('option', {
        attrs,
        text: device.name + (device.rate ? ' · ' + device.rate + ' Hz' + (device.channels > 1 ? ' · ' + device.channels + ' ch' : '') : ''),
      }));
    }
    if (!list.length) note.textContent = t('No microphone was found on this computer.');
    else if (wanted && !list.some((d) => d.name === wanted)) note.textContent = t('The saved microphone is not here; the system default will be used.');
    else note.textContent = t('{0} of {1} devices can record.', (view.default ? 1 : 0) + (list.length - 1), list.length);
  }).catch((error) => { note.textContent = ltr(errText(error)); });
  pick.onchange = () => { st.settings.voice_device = pick.value; saveSettings(); };
  const owned = (info && info.langs) || [];
  langs.innerHTML = '';
  langs.appendChild(h('option', { attrs: { value: '' }, text: t('Whatever the pack starts with') }));
  for (const code of owned) {
    const attrs = { value: code };
    if (code === st.settings.voice_lang) attrs.selected = 'selected';
    langs.appendChild(h('option', { attrs, text: t(ASR_LANG_NAMES[code] || code) }));
  }
  langs.disabled = owned.length <= 1;
  langNote.textContent = owned.length > 1
    ? t('This pack reads {0}. Pick the one you speak.', owned.join(', '))
    : (owned.length ? t('This pack reads {0} only.', owned.join(', ')) : t('No pack is downloaded yet, so there is nothing to pick.'));
  langs.onchange = () => { st.settings.voice_lang = langs.value; saveSettings(); };
}

// A one-second listen, for the person deciding whether this is the right microphone. It
// never transcribes and never keeps the device.
function bindVoiceTry() {
  const button = document.getElementById('voiceTry');
  const bar = document.getElementById('voiceLevel');
  if (!button || button.dataset.bound === '1') return;
  button.dataset.bound = '1';
  let timer = null;
  const stop = async () => {
    if (timer) { clearInterval(timer); timer = null; }
    button.textContent = t('Listen for a second');
    bar.style.width = '0%';
    try { await window.__atria.voice_abort(); } catch { /* it already stopped */ }
  };
  button.onclick = async () => {
    if (timer) { await stop(); return; }
    try {
      await window.__atria.voice_start({ device: String(st.settings.voice_device || '') });
    } catch (error) { document.getElementById('voiceNote').textContent = ltr(errText(error)); return; }
    button.textContent = t('Stop listening');
    timer = setInterval(async () => {
      try {
        const now = await window.__atria.voice_state();
        bar.style.width = Math.round(Math.min(1, Number(now.level) || 0) * 100) + '%';
        if (!now.recording || now.seconds > 3) await stop();
      } catch { stop(); }
    }, 120);
  };
}

function paintVoice() {
  const box = document.getElementById('asrList');
  if (!box || !window.__atria || !window.__atria.asr_status) return;
  const find = document.getElementById('asrFind');
  if (!find.dataset.bound) {
    find.dataset.bound = '1';
    find.oninput = () => paintVoice();
    document.getElementById('asrFolderBtn').onclick = () => { if (asrSeen) window.__atria.reveal_path(asrSeen.dir).catch(() => toast(t('The model folder is not there yet.'), 'err')); };
    window.__atria.listen('atria:asr', (e) => {
      const p = (e && e.payload) || {};
      if (!p.id) return;
      if (p.phase === 'done' || p.phase === 'error') asrJobs.delete(p.id);
      if (p.phase === 'error') asrFaults.set(p.id, p.error || 'the download failed');
      else asrJobs.set(p.id, { downloaded: p.downloaded || 0, total: p.total || 0, error: p.error || '' });
      const flag = document.getElementById('navVoiceFlag');
      if (flag) flag.classList.toggle('hidden', !(p.phase === 'done' || p.phase === 'error'));
      paintVoice();
    });
  }
  if (!asrSeen) box.innerHTML = '<div class="asr-loading">' + t('Reading the model list') + '</div>';
  bindVoiceTry();
  window.__atria.asr_status({}).then((view) => {
    asrSeen = view;
    const space = document.getElementById('asrSpace');
    if (space) space.textContent = t('{0} free in {1}', asrMb(view.free) + ' MB', view.dir);
    const core = document.getElementById('asrCore');
    if (core) {
      core.innerHTML = '';
      core.appendChild(h('div.asr-core-title', { text: t('Needed by every pack') }));
      for (const item of view.core || []) core.appendChild(asrRow(Object.assign({}, item, { langs: [] })));
    }
    window.__atria.voice_info({ pack: String(st.settings.voice_pack || '') }).then((info) => paintMic(info)).catch(() => paintMic(null));
    const list = document.getElementById('asrList');
    const query = (document.getElementById('asrFind').value || '').trim();
    const packs = (view.packs || []).filter((p) => asrMatch(p, query));
    document.getElementById('asrCount').textContent = t('{0} of {1} packs', packs.length, (view.packs || []).length);
    list.innerHTML = '';
    for (const pack of packs) list.appendChild(asrRow(pack));
    if (!packs.length) list.appendChild(h('p.asr-none', { text: t('No language pack matches this.') }));
  }).catch((error) => {
    box.innerHTML = '';
    box.appendChild(h('p.asr-none', { text: String(error && error.message ? error.message : error) }));
  });
}

// Choosing a pack to download is also choosing what the microphone can hear: the button
// on the composer reads whichever pack is installed and picked here.
function asrPick(pack) {
  const item = ((asrSeen && asrSeen.packs) || []).find((p) => p.id === pack);
  const owned = (item && item.langs) || [];
  // The language you are reading this screen in is the language you dictate in, unless you
  // change it: `en-fa` lists English first, and a Persian interface should not have to know
  // that the pack's own order decides what their voice will be read as.
  st.settings.voice_pack = pack;
  st.settings.voice_lang = owned.includes(LANG) ? LANG : '';
  saveSettings();
  paintVoice();
  toast(t('The microphone will dictate in {0}.', pack), 'ok');
}

function asrStart(id) {
  asrFaults.delete(id);
  asrJobs.set(id, { downloaded: 0, total: 0, error: '' });
  paintVoice();
  window.__atria.asr_download({ id }).catch((error) => {
    asrJobs.set(id, { downloaded: 0, total: 0, error: String(error && error.message ? error.message : error) });
    paintVoice();
  });
}

function asrRemove(id) {
  window.__atria.asr_remove({ id }).then(() => paintVoice()).catch(() => paintVoice());
}
