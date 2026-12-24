/* Atria UI · connections: endpoints, keys, models and their settings pane */
'use strict';

/* ---------------- storage ---------------- */

function normConn(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    id: c.id || ('conn_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
    name: String(c.name || 'اتصال'),
    kind: c.kind === 'deepseek_web' ? 'deepseek_web' : c.kind === 'openai' ? 'openai' : 'anthropic',
    base: String(c.base || ''),
    key: String(c.key || ''),
    lastModel: String(c.lastModel || ''),
    enabled: c.enabled !== false,
    models: Array.isArray(c.models) ? [...new Set(c.models.map((m) => String(m || '').trim()).filter(Boolean))] : [],
    favorites: Array.isArray(c.favorites) ? [...new Set(c.favorites.map((m) => String(m || '').trim()).filter(Boolean))] : [],
    capabilities: c.capabilities && typeof c.capabilities === 'object' ? c.capabilities : {},
    lastHealth: c.lastHealth && typeof c.lastHealth === 'object' ? c.lastHealth : null,
  };
}
function loadConns() {
  try {
    const a = JSON.parse(localStorage.getItem(LS_CONNS) || '[]');
    if (Array.isArray(a)) return a.map(normConn).filter(Boolean);
  } catch {}
  return [];
}
let connSaveQueue = Promise.resolve(true);
let connSaveError = '';
let connSaveTimer = 0;
// Typing in the form: one write to the OS credential store when it settles,
// not one per keystroke.
function saveConnsSoon() {
  clearTimeout(connSaveTimer);
  connSaveTimer = setTimeout(saveConns, 350);
}
function saveConns() {
  clearTimeout(connSaveTimer);
  connSaveTimer = 0;
  const snapshot = st.conns.map((c) => ({ ...c, _secretDelete: !!c._secretDelete, models: [...(c.models || [])], favorites: [...(c.favorites || [])] }));
  connSaveQueue = connSaveQueue.catch(() => false).then(async () => {
    const failures = [];
    for (const c of snapshot) {
      try {
        if (!window.__atria) throw new Error('secure credential storage is unavailable');
        if (String(c.key || '').trim()) {
          if (!window.__atria.secret_set) throw new Error('secure credential storage is unavailable');
          await window.__atria.secret_set({ id: c.id, value: c.key });
        } else if (c._secretDelete) {
          // Only an explicit clear/delete removes a stored OS credential.
          if (!window.__atria.secret_delete) throw new Error('secure credential storage is unavailable');
          await window.__atria.secret_delete({ id: c.id });
        }
        const live = st.conns.find((item) => item.id === c.id);
        // The key may have been cleared while this older copy was being written.
        if (live && c._secretDelete) live._secretDelete = false;
      } catch (error) { failures.push(errText(error)); }
    }
    // Even if the OS credential store rejects a write, never keep plaintext in browser storage.
    localStorage.setItem(LS_CONNS, JSON.stringify(snapshot.map((c) => { const safe = { ...c, key: '' }; delete safe._secretDelete; return safe; })));
    if (failures.length) throw new Error(failures.join('; '));
    connSaveError = '';
    return true;
  }).catch((e) => {
    connSaveError = errText(e);
    toast('ذخیرهٔ امن کلید ناموفق شد؛ کلید فقط تا پایان این اجرا در حافظه است: ' + connSaveError, 'err');
    return false;
  });
  return connSaveQueue;
}
async function hydrateConnSecrets() {
  for (const c of st.conns) {
    const legacy = String(c.key || '').trim();
    try {
      if (legacy) {
        // One-time migration from the old plaintext localStorage format.
        await window.__atria.secret_set({ id: c.id, value: legacy });
      } else if (window.__atria && window.__atria.secret_get) {
        c.key = String(await window.__atria.secret_get({ id: c.id }) || '');
      }
    } catch (e) {
      connSaveError = errText(e);
      toast('ذخیره/انتقال کلید در مخزن امن سیستم ناموفق بود. کلید را در تنظیمات دوباره وارد کن.', 'err');
    }
  }
  // Persist only metadata even if the credential store write failed; a missing key must be re-entered.
  await saveConns();
  st.settings.api_key = '';
  saveSettings();
}
function deleteConnSecret(id) {
  if (!window.__atria || !window.__atria.secret_delete) return Promise.resolve();
  connSaveQueue = connSaveQueue.catch(() => false).then(() => window.__atria.secret_delete({ id })).then(() => true).catch((e) => {
    connSaveError = errText(e);
    toast('حذف کلید امن ناموفق شد: ' + connSaveError, 'err');
    return false;
  });
  return connSaveQueue;
}

function normEndpoint(value) {
  return String(value || '').trim().replace(/\/+$/, '').toLowerCase();
}
function isPhantomDefaultConn(c) {
  const lastModel = String(c && c.lastModel || '').trim();
  return !!c && c.name === 'اتصال من' && !String(c.key || '').trim() &&
    normEndpoint(c.base) === normEndpoint(DEFAULTS.base_url) &&
    (!lastModel || lastModel === DEFAULTS.model) && Array.isArray(c.models) &&
    c.models.length === 1 && c.models[0] === DEFAULTS.model;
}
function isGeneratedConnName(name) {
  const value = String(name || '').trim();
  return !value || value === 'اتصال' || /^اتصال(?: \d+| جدید(?: \d+)?)?$/.test(value);
}
function isEmptyAutoConn(c) {
  return !!c && isGeneratedConnName(c.name) && !String(c.base || '').trim() &&
    !String(c.key || '').trim() && !String(c.lastModel || '').trim() &&
    Array.isArray(c.models) && c.models.length === 0;
}
// Migrate only data explicitly configured by the user. DEFAULTS always contains a
// base URL and model, so treating either as proof of setup used to invent a fake connection.
async function migrateConns() {
  const saved = localStorage.getItem(LS_CONNS);
  let hasSavedList = false;
  if (saved !== null) {
    try { hasSavedList = Array.isArray(JSON.parse(saved)); } catch {}
  }
  if (hasSavedList) {
    const clean = st.conns.filter((c) => !isPhantomDefaultConn(c) && !isEmptyAutoConn(c));
    if (clean.length !== st.conns.length || JSON.stringify(clean) !== JSON.stringify(st.conns)) {
      st.conns = clean;
      await saveConns();
    }
    return;
  }

  let legacy = {};
  try {
    const value = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) legacy = value;
  } catch {}
  const legacyKey = String(legacy.api_key ?? st.settings.api_key ?? '').trim();
  const legacyBase = String(legacy.base_url ?? st.settings.base_url ?? '').trim();
  const legacyModel = String(legacy.model ?? st.settings.model ?? '').trim();
  const changedBase = !!legacyBase && normEndpoint(legacyBase) !== normEndpoint(DEFAULTS.base_url);
  const changedModel = !!legacyModel && legacyModel !== DEFAULTS.model;
  const explicitlyConfigured = !!legacyKey || changedBase || changedModel;

  const list = [];
  if (explicitlyConfigured) {
    const c = normConn({
      name: 'اتصال من',
      kind: legacy.api_kind || st.settings.api_kind,
      base: legacyBase,
      key: legacyKey,
      models: legacyModel && (changedModel || legacyKey) ? [legacyModel] : [],
    });
    if (c) list.push(c);
  }
  st.conns = list;
  await saveConns();
}

function activeConn() {
  return st.conns.find((c) => c.id === st.activeConnId) || st.conns[0] || null;
}
function setActiveConn(id) {
  const c = st.conns.find((x) => x.id === id) || st.conns[0] || null;
  st.activeConnId = c ? c.id : '';
  localStorage.setItem(LS_ACTIVE_CONN, st.activeConnId);
  const model = c
    ? ((c.lastModel && c.models.includes(c.lastModel)) ? c.lastModel : (c.models[0] || ''))
    : '';
  if (model !== st.settings.model) {
    st.settings.model = model;
    saveSettings();
  }
  updateModelPick();
  updateConnTab();
}
function kindLabel(kind) {
  return kind === 'deepseek_web' ? 'DeepSeek وب' : kind === 'openai' ? 'Chat Completions' : 'Messages API';
}

/* ---------------- status ---------------- */

// Servers on this machine or the local network (Ollama, LM Studio…) usually
// run without a key, so an empty key must not block them.
function isLocalBase(base) {
  const m = /^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(String(base || '').trim());
  if (!m) return false;
  const host = m[1].toLowerCase();
  if (host === 'localhost' || host === '[::1]' || host.endsWith('.local')) return true;
  return /^\d+(\.\d+){3}$/.test(host) && /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}
function connHasAccess(c) {
  return !!c && (!!String(c.key || '').trim() || (c.kind !== 'deepseek_web' && isLocalBase(c.base)));
}
// The first thing that stops this connection from chatting, or '' when it is ready.
function connProblem(c) {
  if (!c) return 'هنوز اتصالی نساخته‌ای';
  if (c.kind === 'openai' && !String(c.base || '').trim()) return 'آدرس وارد نشده';
  if (!connHasAccess(c)) return c.kind === 'deepseek_web' ? 'توکن وارد نشده' : 'کلید API وارد نشده';
  if (c.kind !== 'deepseek_web' && !(c.models || []).length) return 'مدلی انتخاب نشده';
  return '';
}
function connState(c) {
  const problem = connProblem(c);
  if (problem) return { tone: 'warn', text: problem };
  if (c.lastHealth && c.lastHealth.ok) return { tone: 'ok', text: `سالم · ${ltr(c.lastHealth.latency_ms + ' ms')}`, at: c.lastHealth.at };
  if (c.lastHealth) return { tone: 'bad', text: 'آخرین آزمون ناموفق', at: c.lastHealth.at };
  return { tone: 'idle', text: 'آزموده نشده' };
}

// Mirrors `messages_url` / `chat_completions_url` in atria-core, so the form can
// show the real address a base URL resolves to.
function chatEndpoint(kind, base) {
  let b = String(base || '').trim().replace(/\/+$/, '');
  if (kind === 'deepseek_web') return b || 'https://chat.deepseek.com';
  if (kind === 'anthropic') {
    b = b || 'https://api.anthropic.com';
    for (const suffix of ['/v1/messages', '/messages', '/v1']) {
      if (b.endsWith(suffix)) { b = b.slice(0, -suffix.length); break; }
    }
    return b.replace(/\/+$/, '') + '/v1/messages';
  }
  if (!b || b.endsWith('/chat/completions')) return b;
  const at = b.indexOf('://');
  const afterScheme = at < 0 ? b : b.slice(at + 3);
  return b + (afterScheme.includes('/') ? '' : '/v1') + '/chat/completions';
}
// Turn an engine error into what went wrong and what to do about it.
function explainConnError(raw, c) {
  const text = String(raw || '');
  const code = Number((/api error \((\d{3})\)/.exec(text) || [])[1] || 0);
  if (code === 401 || code === 403) return 'سرور کلید را نپذیرفت. کلید را دوباره کپی کن و مطمئن شو منقضی نشده است.';
  if (code === 402) return 'اعتبار این حساب کافی نیست. حساب را در سایت سرویس شارژ کن.';
  if (code === 404) return 'سرور این نشانی یا مدل را پیدا نکرد. آدرس پایه، گویش API و نام مدل را بررسی کن.';
  if (code === 429) return 'سرور به‌خاطر سقف درخواست یا سهمیه جواب نداد. کمی بعد دوباره امتحان کن.';
  if (code >= 500) return 'خود سرور خطا داد. کمی بعد دوباره امتحان کن.';
  if (code >= 400) return 'سرور درخواست را نپذیرفت. گویش API و نام مدل را بررسی کن.';
  if (/network error/i.test(text)) {
    return isLocalBase(c && c.base)
      ? 'برنامهٔ محلی جواب نداد. مطمئن شو در حال اجراست و شمارهٔ درگاه درست است.'
      : 'به سرور نرسیدم. آدرس پایه و اینترنت را بررسی کن؛ اگر شبکه‌ات محدود است پروکسی بگذار.';
  }
  return 'آزمون ناموفق بود.';
}

/* ---------------- settings pane ---------------- */

let connEditId = null;
let connSrv = [];
let connSrvRequest = 0;

function editConn() { return st.conns.find((c) => c.id === connEditId) || null; }
// Show one connection in the detail pane; null shows the provider gallery.
function selectConn(id) {
  connEditId = id;
  resetConnServerModels();
  renderConnsModal();
  els.connForm.scrollTop = 0;
}
function renderConnsModal() {
  renderConnList();
  loadConnForm();
}
function paintConnNote(tone, text, detail, offerProxy) {
  if (!els.cfTestBox) return;
  els.cfTestBox.classList.toggle('hidden', !text);
  els.cfTestBox.dataset.tone = tone || 'idle';
  els.cfTestStatus.textContent = text || '';
  els.cfTestDetail.textContent = detail || '';
  els.cfTestDetail.classList.toggle('hidden', !detail);
  els.cfTestProxy.classList.toggle('hidden', !offerProxy);
}
// In a short window the answer to a button can land below the fold.
function revealConnNote() {
  if (els.cfTestBox && els.cfTestBox.scrollIntoView) els.cfTestBox.scrollIntoView({ block: 'nearest' });
}
function paintConnFailure(raw, c) {
  paintConnNote('bad', explainConnError(raw, c), String(raw || '').slice(0, 220),
    /network error/i.test(String(raw || '')) && !isLocalBase(c && c.base));
}
// Header line of the open connection: state, and whether the chat uses it.
function paintConnHead() {
  const c = editConn();
  if (!c || !els.cfState) return;
  const state = connState(c);
  const ago = agoText(state.at);
  els.cfState.textContent = state.text + (ago ? '، ' + ago : '');
  els.cfState.dataset.tone = state.tone;
  const live = c.id === st.activeConnId;
  els.cfSetActive.disabled = live;
  els.cfSetActive.textContent = live ? 'چت از همین استفاده می‌کند' : 'استفاده در چت';
  els.cfSetActive.classList.toggle('primary', !live && state.tone !== 'warn');
  els.cfMark.textContent = connMark(c);
  els.cfEndpoint.textContent = chatEndpoint(c.kind, c.base) || 'بعد از واردکردن آدرس مشخص می‌شود';
}

function matchingTemplate(conn) {
  if (!conn) return '';
  const canon = (u) => normEndpoint(u).replace('://127.0.0.1', '://localhost');
  const base = canon(conn.base);
  const entry = Object.entries(CONN_TEMPLATES).find(([, t]) =>
    t.kind === conn.kind && base && canon(t.base) === base);
  return entry ? entry[0] : '';
}
function connMark(c) {
  const t = CONN_TEMPLATES[matchingTemplate(c)];
  return t ? t.mark : [...String(c.name || '').trim()][0] || '؟';
}
function hostOf(base) { return String(base || '').replace(/^https?:\/\//i, '').split('/')[0]; }
function renderConnList() {
  els.connList.innerHTML = '';
  const list = Array.isArray(st.conns) ? st.conns : [];
  if (!list.length) {
    els.connList.appendChild(mk('p', 'cx-empty', 'هنوز اتصالی نساخته‌ای.'));
    return;
  }
  for (const c of list) {
    try {
      const state = connState(c);
      const it = mk('button', 'conn-card' + (c.id === connEditId ? ' active' : ''));
      it.type = 'button';
      it.appendChild(mk('span', 'cx-mark', connMark(c)));
      const copy = mk('span', 'cc-copy');
      const top = mk('span', 'cc-top');
      top.appendChild(mk('bdi', 'cc-name', c.name || 'اتصال بی‌نام'));
      copy.appendChild(top);
      const trouble = state.tone === 'warn' || state.tone === 'bad';
      const sub = mk(trouble ? 'span' : 'bdi', 'cc-sub', trouble ? state.text : hostOf(c.base) || kindLabel(c.kind));
      sub.dataset.tone = state.tone;
      if (!trouble) sub.dir = 'ltr';
      const second = mk('span', 'cc-top');
      second.appendChild(sub);
      if (c.id === st.activeConnId) second.appendChild(mk('span', 'cc-live', 'در چت'));
      copy.appendChild(second);
      it.appendChild(copy);
      it.onclick = () => selectConn(c.id);
      els.connList.appendChild(it);
    } catch (e) { console.error('renderConnList item:', e); }
  }
}

const PROVIDER_GROUPS = [
  ['main', 'پرکاربردها'],
  ['local', 'روی همین رایانه، بدون کلید'],
  ['more', 'سرویس‌های دیگر'],
  ['own', 'سرور خودت'],
];
function renderProviderGallery() {
  const box = els.connPresets;
  if (!box) return;
  box.innerHTML = '';
  for (const [group, title] of PROVIDER_GROUPS) {
    const sec = mk('div', 'cx-group');
    sec.appendChild(mk('h4', '', title));
    const grid = mk('div', 'cx-grid');
    for (const [id, t] of Object.entries(CONN_TEMPLATES)) {
      if ((t.group || 'more') !== group) continue;
      const b = mk('button', 'preset-chip');
      b.type = 'button';
      b.appendChild(mk('span', 'cx-mark', t.mark));
      const copy = mk('span', 'cc-copy');
      const name = copy.appendChild(mk('bdi', 'cc-name', t.label));
      name.title = t.label;
      const sub = mk(t.base ? 'bdi' : 'span', 'cc-sub', t.base ? hostOf(t.base) : 'آدرس را خودت وارد کن');
      sub.title = sub.textContent;
      if (t.base) sub.dir = 'ltr';
      copy.appendChild(sub);
      b.appendChild(copy);
      b.onclick = () => createConnFrom(id);
      grid.appendChild(b);
    }
    sec.appendChild(grid);
    box.appendChild(sec);
  }
}
function createConnFrom(templateId) {
  const t = CONN_TEMPLATES[templateId];
  if (!t) return;
  const base = t.base ? t.label : 'اتصال جدید';
  let name = base;
  for (let n = 2; st.conns.some((c) => c.name === name); n++) name = base + ' ' + n;
  const c = normConn({ name, kind: t.kind, base: t.base, key: '', models: t.model ? [t.model] : [] });
  const hadWorkingConn = !connProblem(activeConn());
  st.conns.unshift(c);
  saveConns();
  // Never pull a working chat onto a connection that has no key yet.
  if (!hadWorkingConn) setActiveConn(c.id);
  selectConn(c.id);
  updateConnTab();
  updateModelPick();
  if (!t.base) els.cfBase.focus();
  else if (connHasAccess(c)) fetchConnModels();
  else els.cfKey.focus();
}

/* ------- form ------- */

function loadConnForm() {
  const c = editConn();
  els.connForm.classList.toggle('hidden', !c);
  if (els.connGallery) els.connGallery.classList.toggle('hidden', !!c);
  if (els.connAdd) els.connAdd.classList.toggle('current', !c);
  els.cfKey.type = 'password';
  els.cfKeyEye.innerHTML = icon('eye');
  els.cfModelInput.value = '';
  els.cfTestConn.disabled = false;
  els.cfTestConn.textContent = 'آزمون اتصال';
  els.cfTags.innerHTML = '';
  paintConnNote();
  els.cfName.value = c ? c.name : '';
  els.cfKind.value = c ? c.kind : 'openai';
  els.cfBase.value = c ? c.base : '';
  els.cfKey.value = c ? c.key : '';
  els.cfTemplate.value = matchingTemplate(c);
  if (!c) return;
  renderModelTags();
  updateConnFormHints();
  paintConnHead();
  if (c.lastHealth && !c.lastHealth.ok && !connProblem(c)) paintConnFailure(c.lastHealth.error, c);
}
function commitConnForm(finalize = false) {
  const c = editConn();
  if (!c) return;
  const details = () => [c.kind, c.base, c.key].join('\n');
  const before = details();
  const nameBefore = c.name;
  c.name = els.cfName.value.trim() || (finalize ? 'اتصال جدید' : '');
  if (finalize && !els.cfName.value.trim()) els.cfName.value = c.name;
  c.kind = els.cfKind.value;
  c.base = els.cfBase.value.trim();
  const previousKey = String(c.key || '').trim();
  c.key = els.cfKey.value.trim();
  if (previousKey && !c.key) c._secretDelete = true;
  else if (c.key) c._secretDelete = false;
  const changed = details() !== before;
  if (finalize && connSaveTimer) saveConns();
  // Leaving a field without a change must not rebuild the list: that would
  // swallow the click that moved the focus.
  if (!changed && c.name === nameBefore) return;
  if (!finalize) saveConnsSoon(); else saveConns();
  // A result measured with other details says nothing about these ones.
  if (changed) { c.lastHealth = null; paintConnNote(); }
  els.cfTemplate.value = matchingTemplate(c);
  renderConnList();
  paintConnHead();
  updateConnTab();
  updateModelPick();
}
function updateConnFormHints() {
  const c = editConn();
  if (!c) return;
  const isDs = c.kind === 'deepseek_web';
  const t = CONN_TEMPLATES[matchingTemplate(c)] || {};
  const local = !isDs && isLocalBase(c.base);
  els.cfKeyLabel.textContent = isDs ? 'توکن حساب وب DeepSeek' : local ? 'کلید API (اختیاری)' : 'کلید API';
  els.cfKey.placeholder = isDs ? 'مقدار userToken' : local ? 'اگر سرورت کلید نمی‌خواهد خالی بگذار' : 'کلید همین اتصال';
  els.cfTokenGuide.classList.toggle('hidden', !isDs);
  // حساب وب فهرست مدل ندارد؛ مدل را خود سایت انتخاب می‌کند
  els.cfFetchModels.classList.toggle('hidden', isDs);
  let hint = '';
  if (isDs) hint = 'این راه رسمی نیست و ممکن است DeepSeek حساب را محدود کند؛ با مسئولیت خودت.';
  else if (c.base.includes('20128') || /omniroute/i.test(c.name)) hint = 'OmniRoute را اجرا کن (npm i -g omniroute) و کلید را از Dashboard → Endpoint → Registered Keys بساز.';
  else if (t.keyFrom && !local) hint = 'کلید را از ' + t.keyFrom + ' بگیر.';
  els.cfHint.textContent = hint;
  els.cfHint.classList.toggle('hidden', !hint);
}

/* ------- models of a connection ------- */

function connModelsChanged() {
  saveConns();
  renderModelTags();
  renderSrvList();
  renderConnList();
  paintConnHead();
  updateConnTab();
  updateModelPick();
}
function defaultModelOf(c) {
  return c.models.includes(c.lastModel) ? c.lastModel : (c.models[0] || '');
}
function setDefaultModel(c, model) {
  c.lastModel = model;
  if (c.id === st.activeConnId) { st.settings.model = model; saveSettings(); }
  connModelsChanged();
}
function removeConnModel(c, model) {
  c.models = c.models.filter((x) => x !== model);
  delete c.capabilities[model];
  c.favorites = (c.favorites || []).filter((x) => x !== model);
  if (c.lastModel === model) c.lastModel = '';
  if (c.id === st.activeConnId && st.settings.model === model) { st.settings.model = c.models[0] || ''; saveSettings(); }
}
function renderModelTags() {
  const c = editConn();
  els.cfTags.innerHTML = '';
  if (!c) return;
  if (!c.models.length) {
    els.cfTags.appendChild(mk('p', 'cx-empty', c.kind === 'deepseek_web'
      ? 'لازم نیست مدلی اضافه کنی؛ خود سایت DeepSeek مدل را انتخاب می‌کند.'
      : 'هنوز مدلی نداری. فهرست را از سرور بگیر یا نام مدل را بنویس.'));
    return;
  }
  const current = defaultModelOf(c);
  for (const m of c.models) {
    const row = mk('div', 'model-tag' + (m === current ? ' current' : ''));
    const pick = mk('button', 'mt-pick');
    pick.type = 'button';
    pick.title = m === current ? 'مدل پیش‌فرض این اتصال' : 'پیش‌فرض این اتصال شود';
    pick.setAttribute('aria-pressed', String(m === current));
    pick.appendChild(mk('i', 'mt-radio'));
    const name = mk('bdi', 'mt-name', m);
    name.dir = 'ltr';
    pick.appendChild(name);
    if (m === current) pick.appendChild(mk('span', 'mt-default', 'پیش‌فرض'));
    pick.onclick = () => setDefaultModel(c, m);
    row.appendChild(pick);

    const capBox = mk('span', 'mt-caps');
    const caps = modelCapabilities(c, m);
    for (const [key, label] of [['vision', 'تصویر'], ['tools', 'ابزار'], ['reasoning', 'استدلال']]) {
      const cap = mk('button', 'model-cap-toggle' + (caps[key] ? ' on' : ''), label);
      cap.type = 'button';
      cap.title = caps[key] ? `این مدل «${label}» دارد؛ برای خاموش‌کردن بزن` : `این مدل «${label}» ندارد؛ برای روشن‌کردن بزن`;
      cap.setAttribute('aria-pressed', String(!!caps[key]));
      cap.onclick = () => {
        if (!c.capabilities || typeof c.capabilities !== 'object') c.capabilities = {};
        c.capabilities[m] = { ...(c.capabilities[m] || {}), [key]: !modelCapabilities(c, m)[key] };
        saveConns(); renderModelTags(); updateModelPick();
      };
      capBox.appendChild(cap);
    }
    row.appendChild(capBox);

    const del = mk('button', 'mt-x');
    del.type = 'button';
    del.title = 'حذف از این اتصال';
    del.setAttribute('aria-label', 'حذف ' + m);
    del.innerHTML = icon('close');
    del.onclick = () => { removeConnModel(c, m); connModelsChanged(); };
    row.appendChild(del);
    els.cfTags.appendChild(row);
  }
}
function addConnModel(name) {
  const c = editConn();
  const m = (name || '').trim();
  if (!c || !m) return;
  if (!c.models.includes(m)) c.models.push(m);
  connModelsChanged();
}
async function fetchConnModels() {
  const c = editConn();
  if (!c || els.cfFetchModels.disabled) return;
  const base = els.cfBase.value.trim() || (c.kind === 'anthropic' ? 'https://api.anthropic.com' : '');
  if (!base) { paintConnNote('warn', 'اول آدرس پایه را وارد کن.'); els.cfBase.focus(); return; }
  const requestId = ++connSrvRequest;
  const connId = c.id;
  const stale = () => requestId !== connSrvRequest || connEditId !== connId;
  els.cfFetchModels.disabled = true;
  els.cfFetchModels.textContent = 'در حال دریافت…';
  connSrv = [];
  renderSrvList();
  try {
    const result = await window.__atria.list_models({ base, key: els.cfKey.value.trim(), kind: c.kind });
    if (stale()) return;
    connSrv = Array.isArray(result)
      ? [...new Set(result.map((x) => String(x || '').trim()).filter(Boolean))]
      : [];
    renderSrvList();
    if (connSrv.length) paintConnNote('ok', fmtN(connSrv.length) + ' مدل از سرور آمد. مدل‌هایی را که می‌خواهی از فهرست پایین انتخاب کن.');
    else paintConnNote('warn', 'سرور جواب داد، ولی فهرست مدلش خالی است. نام مدل را پایین بنویس و «افزودن» را بزن.');
    if (els.cfSrvWrap.scrollIntoView) els.cfSrvWrap.scrollIntoView({ block: 'nearest' });
  } catch (e) {
    if (stale()) return;
    const raw = errText(e);
    // Some services (Perplexity, for one) have no model catalog at all.
    if (/api error \((404|405)\)|model list/i.test(raw)) {
      paintConnNote('warn', 'در این نشانی فهرست مدل نیست. آدرس پایه را بررسی کن؛ اگر درست است نام مدل را پایین بنویس و «افزودن» را بزن.', raw.slice(0, 220));
      els.cfModelInput.focus();
    } else paintConnFailure(raw, c);
    revealConnNote();
  } finally {
    if (!stale()) {
      els.cfFetchModels.disabled = false;
      els.cfFetchModels.textContent = 'دریافت از سرور';
    }
  }
}
function resetConnServerModels() {
  connSrvRequest++;
  connSrv = [];
  if (els.cfSrvSearch) els.cfSrvSearch.value = '';
  renderSrvList();
  els.cfFetchModels.disabled = false;
  els.cfFetchModels.textContent = 'دریافت از سرور';
}
const SRV_LIST_MAX = 400;
function renderSrvList() {
  const q = (els.cfSrvSearch.value || '').trim().toLocaleLowerCase();
  els.cfSrvWrap.classList.toggle('hidden', !connSrv.length);
  els.cfSrvList.innerHTML = '';
  const c = editConn();
  if (!connSrv.length || !c) return;
  const found = connSrv.filter((id) => !q || id.toLocaleLowerCase().includes(q));
  els.cfSrvCount.textContent = found.length > SRV_LIST_MAX
    ? `${fmtN(SRV_LIST_MAX)} از ${fmtN(found.length)}؛ جست‌وجو کن`
    : fmtN(found.length) + ' مدل';
  for (const id of found.slice(0, SRV_LIST_MAX)) {
    const picked = c.models.includes(id);
    const it = mk('button', 'srv-item' + (picked ? ' picked' : ''));
    it.type = 'button';
    it.dir = 'ltr';
    it.title = id;
    it.setAttribute('aria-pressed', String(picked));
    const tick = mk('span', 'srv-tick');
    if (picked) tick.innerHTML = icon('check');
    it.appendChild(tick);
    it.appendChild(mk('bdi', 'srv-name', id));
    it.onclick = () => {
      const at = els.cfSrvList.scrollTop;
      if (picked) removeConnModel(c, id);
      else c.models.push(id);
      connModelsChanged();
      els.cfSrvList.scrollTop = at;
    };
    els.cfSrvList.appendChild(it);
  }
  if (!found.length) els.cfSrvList.appendChild(mk('p', 'cx-empty srv-empty', 'مدلی با این عبارت پیدا نشد.'));
}

// One button for the whole setup: without a model it asks the server for its
// catalog; with one it sends a short real request to the default model.
async function testConn() {
  const c = editConn();
  if (!c || els.cfTestConn.disabled) return;
  if (c.kind === 'openai' && !c.base) { paintConnNote('warn', 'اول آدرس پایه را وارد کن.'); els.cfBase.focus(); return; }
  if (!connHasAccess(c)) { paintConnNote('warn', c.kind === 'deepseek_web' ? 'اول توکن را وارد کن.' : 'اول کلید API را وارد کن.'); els.cfKey.focus(); return; }
  const model = defaultModelOf(c);
  if (c.kind !== 'deepseek_web' && !model) return fetchConnModels();
  const base = c.base || (c.kind === 'anthropic' ? 'https://api.anthropic.com' : c.base);
  const asked = [c.kind, c.base, c.key].join('\n');
  els.cfTestConn.disabled = true;
  els.cfTestConn.textContent = 'در حال آزمون…';
  paintConnNote('idle', 'منتظر جواب سرور…');
  let health;
  try {
    const result = await window.__atria.test_connection({ base, key: c.key || '', model, kind: c.kind });
    health = { ok: true, latency_ms: Number(result.latency_ms || 0), at: Date.now(), model };
  } catch (error) {
    health = { ok: false, at: Date.now(), model, error: errText(error).slice(0, 220) };
  }
  // Details changed while waiting: the answer belongs to the old ones.
  const current = [c.kind, c.base, c.key].join('\n') === asked;
  if (current) { c.lastHealth = health; saveConns(); renderConnList(); updateConnTab(); }
  if (editConn() !== c) return;
  els.cfTestConn.disabled = false;
  els.cfTestConn.textContent = 'آزمون اتصال';
  if (!current) return paintConnNote();
  paintConnHead();
  if (health.ok) paintConnNote('ok', `${ltr(model || 'DeepSeek')} جواب داد · ${ltr(health.latency_ms + ' ms')}`);
  else paintConnFailure(health.error, c);
  revealConnNote();
}
// Where the engine keeps credentials on this platform (see secrets.rs).
function secretPlace() {
  return /Windows/i.test(navigator.userAgent || '')
    ? ltr('Credential Manager') + ' ویندوز'
    : 'فایلی که فقط حساب کاربری خودت می‌تواند بخواند';
}
function bindConns() {
  document.querySelectorAll('.secret-place').forEach((x) => { x.textContent = secretPlace(); });
  els.cfTemplate.innerHTML = '<option value="">سفارشی</option>' +
    Object.entries(CONN_TEMPLATES).filter(([, t]) => t.base)
      .map(([id, t]) => `<option value="${id}">${t.label}</option>`).join('');
  renderProviderGallery();
  els.connAdd.onclick = () => selectConn(null);
  const nextOnEnter = (from, to) => {
    from.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229 || e.key !== 'Enter') return;
      e.preventDefault();
      to();
    };
  };
  nextOnEnter(els.cfName, () => els.cfBase.focus());
  nextOnEnter(els.cfBase, () => els.cfKey.focus());
  nextOnEnter(els.cfKey, () => { commitConnForm(true); testConn(); });
  els.cfName.oninput = () => commitConnForm();
  els.cfName.onblur = els.cfBase.onblur = els.cfKey.onblur = () => commitConnForm(true);
  els.cfKind.onchange = () => { resetConnServerModels(); commitConnForm(true); updateConnFormHints(); renderModelTags(); };
  els.cfTemplate.onchange = () => {
    const t = CONN_TEMPLATES[els.cfTemplate.value];
    const c = editConn();
    if (!c || !t) return;
    // نامی که خود برنامه گذاشته بود با سرویس تازه عوض شود؛ نام دلخواه کاربر نه
    const previous = CONN_TEMPLATES[matchingTemplate(c)];
    if (isGeneratedConnName(c.name) || (previous && c.name === previous.label)) c.name = t.label;
    c.kind = t.kind;
    c.base = t.base;
    c.lastHealth = null;
    saveConns();
    resetConnServerModels();
    renderConnsModal();
    updateConnTab();
    updateModelPick();
  };
  els.cfBase.oninput = () => { resetConnServerModels(); commitConnForm(); updateConnFormHints(); };
  els.cfKey.oninput = () => { resetConnServerModels(); commitConnForm(); };
  els.cfKeyEye.onclick = () => {
    const show = els.cfKey.type === 'password';
    els.cfKey.type = show ? 'text' : 'password';
    els.cfKeyEye.innerHTML = icon(show ? 'eye-off' : 'eye');
    els.cfKeyEye.title = show ? 'پنهان‌کردن کلید' : 'نمایش کلید';
    els.cfKeyEye.setAttribute('aria-label', els.cfKeyEye.title);
  };
  els.cfTokenGuide.onclick = () => openModal(els.tokenGuide);
  const addTyped = () => { addConnModel(els.cfModelInput.value); els.cfModelInput.value = ''; };
  els.cfModelAdd.onclick = addTyped;
  nextOnEnter(els.cfModelInput, addTyped);
  els.cfFetchModels.onclick = fetchConnModels;
  els.cfTestConn.onclick = testConn;
  els.cfTestProxy.onclick = () => { stabGo('sys'); if (els.netProxy) els.netProxy.focus(); };
  els.cfSrvSearch.oninput = renderSrvList;
  els.cfSrvClose.onclick = () => resetConnServerModels();
  els.cfSetActive.onclick = () => {
    const c = editConn();
    if (!c) return;
    setActiveConn(c.id);
    renderConnList();
    paintConnHead();
    toast('چت از این به بعد از ' + iso(c.name) + ' استفاده می‌کند.', 'ok');
  };
  els.cfDelete.onclick = async () => {
    const c = editConn();
    if (!c) return;
    if (!await ask({ title: 'حذف اتصال ' + iso(c.name) + '؟', body: 'کلید ذخیره‌شده‌اش هم از این رایانه پاک می‌شود.', yes: 'حذف اتصال', danger: true })) return;
    const wasActive = st.activeConnId === c.id;
    st.conns = st.conns.filter((x) => x.id !== c.id);
    deleteConnSecret(c.id);
    saveConns();
    if (wasActive) setActiveConn(st.conns[0] ? st.conns[0].id : '');
    selectConn(st.conns[0] ? st.conns[0].id : null);
    updateConnTab();
    updateModelPick();
  };
}
// Everything outside the form that depends on the active connection.
function updateConnTab() {
  const c = activeConn();
  const problem = connProblem(c);
  if (els.connSummary) {
    els.connSummary.innerHTML = '';
    if (c) {
      const state = connState(c);
      const summary = mk('div', 'conn-active-summary');
      summary.dataset.tone = state.tone;
      summary.appendChild(mk('span', 'conn-status-dot' + (problem ? ' needs-key' : '')));
      const model = mk('bdi', 'conn-summary-model', effModel() || kindLabel(c.kind));
      model.dir = 'ltr';
      summary.appendChild(model);
      const name = mk('bdi', 'conn-summary-name', c.name || 'اتصال بی‌نام');
      name.dir = 'auto';
      summary.appendChild(name);
      summary.appendChild(mk('span', 'conn-summary-state' + (problem ? ' missing' : ''), state.text));
      els.connSummary.appendChild(summary);
    }
  }
  if (els.navConnFlag) {
    els.navConnFlag.classList.toggle('hidden', !problem);
    els.navConnFlag.title = problem;
  }
  if (els.dsSearchRow) {
    els.dsSearchRow.classList.toggle('hidden', !(c && c.kind === 'deepseek_web'));
  }
  if (els.btnAttach) {
    els.btnAttach.classList.toggle('hidden', !!(c && c.kind === 'deepseek_web'));
  }
}
