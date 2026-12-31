/* Atria UI · state, storage and disk sync */
'use strict';

const THEMES = ['dawn', 'day', 'midnight', 'aurora', 'christmas', 'snow', 'claude', 'cowork', 'linen', 'moss', 'iris', 'ember', 'sakura', 'terminal', 'neon', 'graphite', 'norouz', 'yalda']; // the same list stands at the top of index.html
// What a person can pick. 'auto' is not a palette — it is a pointer into THEMES, chosen by the
// clock in theme.js — so every place that paints a design still sees one of THEMES.
const THEME_CHOICES = [...THEMES, 'auto'];
const DEFAULTS = {
  provider: 'atria',
  api_key: '',
  base_url: 'https://api.atria-asi.ai',
  api_kind: 'anthropic',
  model: 'Atria-Dawn-Preview',
  thinking: true,
  think_level: '', // how much thinking the model is asked for: '', 'low', 'medium', 'high'
  codex: false,
  language: LANG, // 'en' or 'fa'
  theme: 'dawn', // one of THEMES, or 'auto' to follow the clock
  zoom: 1,
  more_contrast: false,
  less_motion: false,
  auto_update: true, // look for a new version at start-up and say so
  code_access: 'auto', // or 'ask', 'read'
  temp: 0.7,
  tier: '', // the chosen model config; '' means the numbers below are the person's own
  stream: true,
  system: PERSONA,
  max_tokens: 8192,
  context_tokens: 32768,
  tools_enabled: true,
  file_tools: true,
  web_tools: true,
  github_tools: true,
  autonomous_mode: false,
  full_access_mode: false,
  full_access_profile: true,
  full_access_system: false,
  computer_tools: true,
  mcp_servers: [],
  workspace: '',
  downloads_root: '',
  terminal_tools: true,
  ds_search: false,
  auto_mem: false,
  speech_out: true,
  // v0.47.0: the microphone, and which downloaded pack it reads with.
  voice_pack: '',
  voice_lang: '',
  voice_device: '',
  voice_beam: 3,
  voice_threads: 0,
};
const ZOOMS = [0.9, 1, 1.15, 1.3];
const LS_SETTINGS = 'atria.settings.v2';
const LS_LANG_SEEN = 'atria.lang.v1';
const LS_CHATS = 'atria.chats.v1';
const LS_CURRENT = 'atria.current.v1';
const LS_CONNS = 'atria.conns.v1';
const LS_ACTIVE_CONN = 'atria.activeconn.v1';
const LS_UPDATES = 'atria.update.log.v1'; // the last few update checks
const LS_SKILL = 'atria.skill.brief.v1';     // the brief in the Skill Creator
const LS_PROJECTS = 'atria.projects.v1';
const LS_CURRENT_PROJECT = 'atria.currentproject.v1';

const st = {
  settings: loadSettings(),
  chats: loadChats(),
  projects: loadProjects(),
  currentProjectId: localStorage.getItem(LS_CURRENT_PROJECT) || '', // the one open in the projects window
  currentId: localStorage.getItem(LS_CURRENT) || null,
  sending: false,
  run: null,      // the request in flight and its on-screen parts
  conns: [],
  activeConnId: '',
  pendingImgs: [],
  pendingFiles: [],
};
const dirtyChats = new Set();
const goneChats = new Set();
let flushTimer = 0;
let flushing = Promise.resolve();
let diskDirs = null;

function uid(prefix) { return prefix + Date.now() + Math.random().toString(36).slice(2, 7); }

/* ---------------- settings ---------------- */

function loadSettings() {
  let s;
  try { s = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}') }; }
  catch { s = { ...DEFAULTS }; }
  // The engine's own limits; also repairs broken values from old versions.
  s.max_tokens = Math.min(65536, Math.max(256, Number(s.max_tokens) || DEFAULTS.max_tokens));
  s.context_tokens = Math.min(200000, Math.max(4096, Number(s.context_tokens) || DEFAULTS.context_tokens));
  for (const key of ['web_tools', 'github_tools', 'full_access_profile', 'computer_tools', 'terminal_tools', 'speech_out']) s[key] = s[key] !== false;
  for (const key of ['autonomous_mode', 'full_access_mode', 'full_access_system', 'auto_mem', 'more_contrast', 'less_motion']) s[key] = s[key] === true;
  if (!['read', 'ask', 'auto'].includes(s.code_access)) s.code_access = DEFAULTS.code_access;
  if (!['', 'low', 'medium', 'high'].includes(s.think_level)) s.think_level = DEFAULTS.think_level;
  // 'auto' is a choice but not a palette, so the list to validate against is the wider one
  if (!THEME_CHOICES.includes(s.theme)) s.theme = DEFAULTS.theme;
  if (!ZOOMS.includes(s.zoom)) s.zoom = 1;
  s.language = LANG;
  s.downloads_root = typeof s.downloads_root === 'string' ? s.downloads_root : '';
  for (const key of ['voice_pack', 'voice_lang', 'voice_device']) s[key] = typeof s[key] === 'string' ? s[key] : '';
  s.voice_beam = Math.min(8, Math.max(1, Number(s.voice_beam) || DEFAULTS.voice_beam));
  s.voice_threads = Math.min(32, Math.max(0, Number(s.voice_threads) || 0));
  s.mcp_servers = Array.isArray(s.mcp_servers) ? s.mcp_servers : [];
  s.recent_models = Array.isArray(s.recent_models) ? s.recent_models.filter((x) => x && x.c && x.m) : [];
  return s;
}
function saveSettings() {
  const persisted = { ...st.settings };
  if (Array.isArray(persisted.mcp_servers)) persisted.mcp_servers = mcpForStorage(persisted.mcp_servers);
  delete persisted.api_key; // secrets live in the OS credential store, never in browser storage
  localStorage.setItem(LS_SETTINGS, JSON.stringify(persisted));
  if (els.mpName) els.mpName.textContent = effModel() || '—';
}
let saveSetTimer = 0;
function saveSettingsSoon() {
  clearTimeout(saveSetTimer);
  saveSetTimer = setTimeout(() => { saveSetTimer = 0; saveSettings(); }, 250);
}
// Moves users who are still on a stock persona to the current text of their
// language. Custom prompts are left alone; an empty one is filled only once,
// because later it is a choice.
function migratePersona() {
  const cur = String(st.settings.system || '').trim();
  const stock = [PERSONA_LEGACY, PERSONA_FA, PERSONA_EN].some((x) => x.trim() === cur);
  const first = !localStorage.getItem('atria.persona.v2');
  if (cur !== PERSONA.trim() && (stock || (!cur && first))) {
    st.settings.system = PERSONA;
    saveSettings();
  }
  localStorage.setItem('atria.persona.v2', '1');
}
// The names the app gives to chats follow its language; the user's own do not.
function localTitle(chat) {
  for (const own of [t('New chat'), t('Schedule results')]) if (chat.title !== own && sameText(chat.title, own)) chat.title = own;
  return chat;
}

/* ---------------- conversations ---------------- */

function loadChats() {
  try {
    const list = JSON.parse(localStorage.getItem(LS_CHATS) || '[]');
    return Array.isArray(list) ? list.filter((c) => c && c.id && Array.isArray(c.messages)).map(localTitle) : [];
  } catch { return []; }
}
function currentChat() { return st.chats.find((c) => c.id === st.currentId) || null; }
function chatById(id) { return st.chats.find((c) => c.id === id) || null; }
function setCurrentId(id) {
  st.currentId = id || null;
  if (id) localStorage.setItem(LS_CURRENT, id);
  else localStorage.removeItem(LS_CURRENT);
}
// When something was last said in a chat; the list is ordered by this.
function chatTime(c) {
  const last = c.messages[c.messages.length - 1];
  return Number((last && last.ts) || c.createdAt || 0);
}
// Always pass the id of the chat that changed: only those are written to disk,
// and at the next launch the copy on disk wins.
function saveChats(changedId) {
  const chat = changedId ? chatById(changedId) : null;
  if (chat) { chat.savedAt = Date.now(); dirtyChats.add(changedId); }
  // The browser copy is only a fallback for the disk; it may hit its quota.
  try { localStorage.setItem(LS_CHATS, JSON.stringify(st.chats)); }
  // An old copy that stays behind would bring deleted chats back at the next launch.
  catch { localStorage.removeItem(LS_CHATS); }
  scheduleFlush();
}
function scheduleFlush() {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushChats, 250);
}
// One write at a time, so an older copy never lands after a newer one.
function flushChats() {
  clearTimeout(flushTimer);
  flushTimer = 0;
  flushing = flushing.then(writeChats);
  return flushing;
}
async function writeChats() {
  if (!window.__atria || !window.__atria.chats_sync) return;
  const files = [];
  for (const c of st.chats) if (dirtyChats.has(c.id)) files.push({ id: c.id, data: JSON.stringify(c), at: c.savedAt });
  const remove = Array.from(goneChats);
  if (!files.length && !remove.length) return;
  try {
    await window.__atria.chats_sync({ files: files.map(({ id, data }) => ({ id, data })), remove });
    // A chat that changed again during the write stays marked.
    for (const f of files) { const c = chatById(f.id); if (!c || c.savedAt === f.at) dirtyChats.delete(f.id); }
    for (const id of remove) goneChats.delete(id);
  } catch {
    setTimeout(() => { if (!flushTimer) scheduleFlush(); }, 2500);
  }
}
function removeChatFile(id) { goneChats.add(id); dirtyChats.delete(id); scheduleFlush(); }
function wipeChats() {
  for (const c of st.chats) goneChats.add(c.id);
  dirtyChats.clear();
  st.chats = [];
  AppSearch.drop();             // the folded text of every chat goes with them
  try { localStorage.setItem(LS_CHATS, '[]'); } catch {}
  scheduleFlush();
  newChat(true);
}
// The newer copy of the same chat. Older files have no savedAt; there the one
// with more messages wins, and the disk wins a tie.
function newerChat(local, disk) {
  if (local.savedAt || disk.savedAt) return (local.savedAt || 0) > (disk.savedAt || 0) ? local : disk;
  return local.messages.length > disk.messages.length ? local : disk;
}
// Conversations live in ~/.atria/chats; browser storage is only the cache.
async function restoreFromDisk() {
  if (!window.__atria || !window.__atria.chats_load) return;
  try {
    diskDirs = await window.__atria.dirs_info();
    if (!st.settings.workspace && diskDirs && diskDirs.workspace) {
      st.settings.workspace = String(diskDirs.workspace);
      if (els.wsVal) els.wsVal.value = st.settings.workspace;
      saveSettings();
    }
    renderStorage();
    const list = await window.__atria.chats_load();
    const byId = new Map(st.chats.map((c) => [c.id, c]));
    let found = 0;
    for (const raw of list || []) {
      let c = null;
      try { c = JSON.parse(raw); } catch { continue; }
      if (!c || !c.id || !Array.isArray(c.messages) || goneChats.has(c.id)) continue;
      found++;
      localTitle(c);
      const local = byId.get(c.id);
      const keep = local ? newerChat(local, c) : c;
      if (keep === local) dirtyChats.add(c.id); // the last write before closing did not reach the disk
      byId.set(c.id, keep);
    }
    if (!found) {
      if (!st.chats.length) return;
      for (const c of st.chats) dirtyChats.add(c.id); // first run with disk storage
      flushChats();
      return;
    }
    st.chats = Array.from(byId.values()).sort((a, b) => chatTime(b) - chatTime(a));
    if (!currentChat()) setCurrentId(st.chats[0] ? st.chats[0].id : null);
    if (dirtyChats.size) scheduleFlush();
    renderConvList();
    renderHistory();
    renderProjectChip();
    syncChips();
  } catch (e) {
    toast(t('Could not read the chats from disk: {0}', errText(e)), 'err');
  }
}
/* The System section answers “what exactly is on this computer” as well: the
 * versions, the folders, the key that signs a release. A person can read it and
 * copy it, and no secret of theirs is in it. */
function diagRows() {
  const conn = (typeof activeConn === 'function') ? activeConn() : null;
  return [
    [t('Atria'), (appMeta && appMeta.version) || ''],
    [t('Engine'), (appMeta && appMeta.engine) || ''],
    [t('This computer'), [(appMeta && appMeta.os), (appMeta && appMeta.arch)].filter(Boolean).join(' · ')],
    [t('Service'), [conn && conn.label, st.settings.model].filter(Boolean).join(' · ')],
    [t('Update file'), (appMeta && appMeta.platform_asset) || t('none for this system')],
    [t('Signing key'), (appMeta && appMeta.signing_key) || ''],
    [t('Chats'), diskDirs ? diskDirs.chats : ''],
    [t('Workspace'), diskDirs ? diskDirs.workspace : ''],
  ].filter((row) => row[1]);
}
function renderDiag() {
  if (!els.diagList) return;
  els.diagList.replaceChildren(...diagRows().map(([key, value]) =>
    h('div.updr', {}, h('span', { text: key }), h('bdi', { dir: 'ltr', text: String(value) }))));
}
function diagText() {
  const extra = [
    [t('Language'), LANG],
    [t('Tools'), st.settings.tools_enabled ? 'on' : 'off'],
    [t('Proxy'), st.settings.proxy || t('direct')],
  ];
  return `Atria ${appMeta && appMeta.version ? appMeta.version : ''} — ${new Date().toLocaleString()}\n`
    + [...diagRows(), ...extra].map(([key, value]) => `${key}: ${value}`).join('\n') + '\n';
}
function renderStorage() {
  renderDiag();
  if (!els.storageBox || !diskDirs) return;
  els.storageBox.innerHTML = '';
  for (const [label, value] of [[t('Chats'), diskDirs.chats], [t('Workspace'), diskDirs.workspace], [t('Memory'), diskDirs.memory]]) {
    els.storageBox.appendChild(h('div.st-row', null, h('b', { text: label }), h('span', { text: String(value || '') })));
  }
}
