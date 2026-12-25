/* Atria UI · connections: endpoints, keys, models and their settings pane */
'use strict';

/* ---------------- storage ---------------- */

function normConn(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    id: c.id || ('conn_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
    name: String(c.name || t('Connection')),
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
// A service that moved keeps working: the saved address follows it.
function followMove(c) {
  const here = normEndpoint(chatEndpoint(c.kind, c.base));
  const moved = Object.values(CONN_TEMPLATES).find((x) => x.was && x.kind === c.kind && normEndpoint(chatEndpoint(x.kind, x.was)) === here);
  if (moved && here) { c.base = moved.base; c.lastHealth = null; }
  return c;
}
function loadConns() {
  try {
    const a = JSON.parse(localStorage.getItem(LS_CONNS) || '[]');
    if (Array.isArray(a)) return a.map(normConn).filter(Boolean).map(followMove);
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
    toast(t('The key could not be stored securely and stays in memory only until the app closes: {0}', connSaveError), 'err');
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
      toast(t("The key could not be saved to the system's secure store. Enter it again in Settings."), 'err');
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
    toast(t('The stored key could not be deleted: {0}', connSaveError), 'err');
    return false;
  });
  return connSaveQueue;
}

function normEndpoint(value) {
  return String(value || '').trim().replace(/\/+$/, '').toLowerCase();
}
function isPhantomDefaultConn(c) {
  const lastModel = String(c && c.lastModel || '').trim();
  return !!c && sameText(c.name, 'My connection') && !String(c.key || '').trim() &&
    normEndpoint(c.base) === normEndpoint(DEFAULTS.base_url) &&
    (!lastModel || lastModel === DEFAULTS.model) && Array.isArray(c.models) &&
    c.models.length === 1 && c.models[0] === DEFAULTS.model;
}
function isGeneratedConnName(name) {
  const value = String(name || '').trim();
  return !value || /^(?:Connection|New connection|اتصال|اتصال جدید)(?: \d+)?$/.test(value);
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
      name: t('My connection'),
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
  return kind === 'deepseek_web' ? t('DeepSeek web') : kind === 'openai' ? 'Chat Completions' : 'Messages API';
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
  if (!c) return t('No connection yet');
  if (c.kind === 'openai' && !String(c.base || '').trim()) return t('No address yet');
  if (CLOSED_SERVICES[hostOf(c.base)]) return t('This service has closed');
  if (!connHasAccess(c)) return c.kind === 'deepseek_web' ? t('No token yet') : t('No API key yet');
  if (c.kind !== 'deepseek_web' && !(c.models || []).length) return t('No model chosen');
  return '';
}
function connState(c) {
  const problem = connProblem(c);
  if (problem) return { tone: 'warn', text: problem };
  if (c.lastHealth && c.lastHealth.ok) return { tone: 'ok', text: t('Healthy · {0}', ltr(c.lastHealth.latency_ms + ' ms')), at: c.lastHealth.at };
  if (c.lastHealth) return { tone: 'bad', text: t('Last test failed'), at: c.lastHealth.at };
  return { tone: 'idle', text: t('Not tested') };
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
  if (code === 403 && /(^|\.)opencode\.ai$/.test(hostOf(c && c.base))) return t('OpenCode answers its free models only in its own app. Choose one of the paid models.');
  if (code === 402 && c && matchingTemplate(c) === 'dahl') return CONN_TEMPLATES.dahl.note;
  if (code === 401 || code === 403) return t('The server rejected the key. Copy it again and check that it has not expired.');
  if (code === 402) return t("This account has run out of credit. Top it up on the provider's site.");
  if (code === 404) return t('The server did not find this address or model. Check the base URL, the API format and the model name.');
  if (code === 429) return t('The server refused because of a rate limit or quota. Try again in a little while.');
  if (code >= 500) return t('The server itself reported an error. Try again in a little while.');
  if (code >= 400) return t('The server rejected the request. Check the API format and the model name.');
  if (/network error/i.test(text)) {
    return isLocalBase(c && c.base)
      ? t('The local app did not answer. Make sure it is running and the port is right.')
      : t('Could not reach the server. Check the base URL and your internet; if your network is restricted, set a proxy.');
  }
  return t('The test failed.');
}

/* ---------------- settings pane ---------------- */

let connEditId = null;
let connSrv = [];
let connSrvRequest = 0;

function editConn() { return st.conns.find((c) => c.id === connEditId) || null; }
// Show one connection in the detail pane; null shows the provider gallery.
function selectConn(id) {
  const moved = connEditId !== id;
  connEditId = id;
  resetConnServerModels();
  renderConnsModal();
  els.connForm.scrollTop = 0;
  if (moved) freshen(id ? els.connForm : els.connGallery);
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
  paintConnNote('bad', explainConnError(raw, c), engineText(String(raw || '')).slice(0, 220),
    /network error/i.test(String(raw || '')) && !isLocalBase(c && c.base));
}
// Header line of the open connection: state, and whether the chat uses it.
function paintConnHead() {
  const c = editConn();
  if (!c || !els.cfState) return;
  const state = connState(c);
  const ago = agoText(state.at);
  els.cfState.textContent = state.text + (ago ? t(', {0}', ago) : '');
  els.cfState.dataset.tone = state.tone;
  const live = c.id === st.activeConnId;
  els.cfSetActive.disabled = live;
  els.cfSetActive.textContent = live ? t('The chat uses this one') : t('Use in chat');
  els.cfSetActive.classList.toggle('primary', !live && state.tone !== 'warn');
  els.cfMark.replaceChildren(...connMark(c).childNodes);
  els.cfEndpoint.textContent = chatEndpoint(c.kind, c.base) || t('Known once you enter the address');
}

function matchingTemplate(conn) {
  if (!conn) return '';
  const canon = (u) => normEndpoint(u).replace('://127.0.0.1', '://localhost');
  const base = canon(conn.base);
  const entry = Object.entries(CONN_TEMPLATES).find(([, x]) =>
    x.kind === conn.kind && base && canon(x.base) === base);
  return entry ? entry[0] : '';
}
// The mark of a service: its logo, or letters when it has none.
function markEl(x, cls) {
  const box = h('span.cx-mark', { cls, attrs: { 'aria-hidden': 'true' } });
  const logo = PROVIDER_LOGOS[x.logo];
  if (x.logo === 'atria') box.appendChild(h('img', { src: 'logo.svg', alt: '' }));
  else if (logo) box.innerHTML = `<svg viewBox="${logo[0]}" ${logo[1]}>${logo[2]}</svg>`;
  else box.textContent = x.mark;
  // Claude carries its own warm look: a clay A on a cream tile.
  if (x.logo === 'anthropic') box.classList.add('claude');
  return box;
}
function connMark(c, cls) {
  return markEl(CONN_TEMPLATES[matchingTemplate(c)] || { mark: [...String(c.name || '').trim()][0] || t('?') }, cls);
}
function hostOf(base) { return String(base || '').replace(/^https?:\/\//i, '').split('/')[0]; }
function renderConnList() {
  els.connList.innerHTML = '';
  const list = Array.isArray(st.conns) ? st.conns : [];
  if (!list.length) {
    els.connList.appendChild(mk('p', 'cx-empty', t('You have no connections yet.')));
    return;
  }
  for (const c of list) {
    try {
      const state = connState(c);
      const it = mk('button', 'conn-card' + (c.id === connEditId ? ' active' : ''));
      it.type = 'button';
      it.appendChild(connMark(c));
      const copy = mk('span', 'cc-copy');
      const top = mk('span', 'cc-top');
      top.appendChild(mk('bdi', 'cc-name', c.name || t('Unnamed connection')));
      copy.appendChild(top);
      const trouble = state.tone === 'warn' || state.tone === 'bad';
      const sub = mk(trouble ? 'span' : 'bdi', 'cc-sub', trouble ? state.text : hostOf(c.base) || kindLabel(c.kind));
      sub.dataset.tone = state.tone;
      if (!trouble) sub.dir = 'ltr';
      const second = mk('span', 'cc-top');
      second.appendChild(sub);
      if (c.id === st.activeConnId) second.appendChild(mk('span', 'cc-live', t('In chat')));
      copy.appendChild(second);
      it.appendChild(copy);
      it.onclick = () => selectConn(c.id);
      els.connList.appendChild(it);
    } catch (e) { console.error('renderConnList item:', e); }
  }
}

/* the gallery: every service, with a search and one filter per kind */
let galleryGroup = '';
function providerWords(id, x) { return [x.label, id, hostOf(x.base), x.find || ''].join(' '); }
function findProviders(query) {
  return Object.entries(CONN_TEMPLATES).filter(([id, x]) => findMatches(providerWords(id, x), query).length > 0);
}
function providerChip(id, x) {
  const added = !!x.base && st.conns.some((c) => matchingTemplate(c) === id);
  const place = x.base ? hostOf(x.base) : t('Enter the address yourself');
  return h('button.preset-chip', { onclick: () => createConnFrom(id), cls: x.logo === 'anthropic' ? 'claude' : '' }, markEl(x),
    h('span.cc-copy', null, h('bdi.cc-name', { text: x.label, title: x.label }),
      h(x.base ? 'bdi.cc-sub' : 'span.cc-sub', { text: place, title: place, attrs: x.base ? { dir: 'ltr' } : {} })),
    added ? h('span.cx-added', { title: t('You already have a connection to this service') }, iconEl('check')) : null);
}
function renderProviderGallery() {
  const box = els.connPresets;
  if (!box) return;
  const q = els.connFind.value.trim();
  const found = q ? findProviders(q) : Object.entries(CONN_TEMPLATES);
  const groups = PROVIDER_GROUPS.map(([group, title, short]) => [group, short, found.filter(([, x]) => x.group === group), title]);
  els.connKinds.replaceChildren(...[['', t('All'), found], ...groups.filter((x) => x[2].length)].map(([group, title, list]) => h('button.cx-kind', {
    cls: group === galleryGroup ? 'on' : '', attrs: { 'aria-pressed': String(group === galleryGroup) },
    onclick: () => { slideLit(els.connKinds, '.on', () => { galleryGroup = group; renderProviderGallery(); }); els.connGallery.scrollTop = 0; freshen(box); },
  }, title, h('small', { text: num(list.length) }))));
  const shown = groups.filter(([group, , list]) => list.length && (!galleryGroup || group === galleryGroup));
  box.replaceChildren(...shown.map(([, , list, title]) => h('div.cx-group', null, h('h4', { text: title }), h('div.cx-grid', null, list.map(([id, x]) => providerChip(id, x))))));
  if (!shown.length) {
    box.appendChild(h('div.cx-none', null, h('p', { text: t('No service matches “{0}”.', q) }),
      h('button.btn', { text: t('Add it with its address'), onclick: () => createConnFrom('custom', q) })));
  }
}
function searchProviders() { galleryGroup = ''; renderProviderGallery(); els.connGallery.scrollTop = 0; }
function createConnFrom(templateId, givenName) {
  const template = CONN_TEMPLATES[templateId];
  if (!template) return;
  const base = givenName || (template.base ? template.label : t('New connection'));
  let name = base;
  for (let n = 2; st.conns.some((c) => c.name === name); n++) name = base + ' ' + n;
  const c = normConn({ name, kind: template.kind, base: template.base, key: '', models: template.model ? [template.model] : [] });
  const hadWorkingConn = !connProblem(activeConn());
  st.conns.unshift(c);
  saveConns();
  // Never pull a working chat onto a connection that has no key yet.
  if (!hadWorkingConn) setActiveConn(c.id);
  selectConn(c.id);
  updateConnTab();
  updateModelPick();
  if (!template.base) els.cfBase.focus();
  else if (connHasAccess(c)) fetchConnModels();
  else els.cfKey.focus();
}

/* ------- form ------- */

function loadConnForm() {
  const c = editConn();
  els.connForm.classList.toggle('hidden', !c);
  els.connGallery.classList.toggle('hidden', !!c);
  if (!c) renderProviderGallery();
  if (els.connAdd) els.connAdd.classList.toggle('current', !c);
  els.cfKey.type = 'password';
  els.cfKeyEye.innerHTML = icon('eye');
  els.cfModelInput.value = '';
  els.cfTestConn.disabled = false;
  els.cfTestConn.textContent = t('Test connection');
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
  c.name = els.cfName.value.trim() || (finalize ? t('New connection') : '');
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
  const template = CONN_TEMPLATES[matchingTemplate(c)] || {};
  const local = !isDs && isLocalBase(c.base);
  els.cfKeyLabel.textContent = isDs ? t('DeepSeek web account token') : local ? t('API key (optional)') : t('API key');
  els.cfKey.placeholder = isDs ? t('userToken value') : local ? t('Leave empty if your server needs no key') : t('Key for this connection');
  els.cfTokenGuide.classList.toggle('hidden', !isDs);
  // The web account has no model list; the site itself picks the model.
  els.cfFetchModels.classList.toggle('hidden', isDs);
  let hint = '';
  const closed = CLOSED_SERVICES[hostOf(c.base)];
  if (closed) hint = closed;
  else if (isDs) hint = t('This route is unofficial and DeepSeek may restrict the account. Use it at your own risk.');
  else if (c.base.includes('20128') || /omniroute/i.test(c.name)) hint = t('Run OmniRoute (npm i -g omniroute) and create the key under Dashboard → Endpoint → Registered Keys.');
  else if (template.keyFrom && !local) hint = t('Get a key at {0}.', ltr(template.keyFrom)) + (template.note ? ' ' + template.note : '');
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
      ? t("You don't need to add a model. The DeepSeek site picks it.")
      : t('No models yet. Get the list from the server or type a model name.')));
    return;
  }
  const current = defaultModelOf(c);
  for (const m of c.models) {
    const row = mk('div', 'model-tag' + (m === current ? ' current' : ''));
    const pick = mk('button', 'mt-pick');
    pick.type = 'button';
    pick.title = m === current ? t('Default model of this connection') : t('Make it the default of this connection');
    pick.setAttribute('aria-pressed', String(m === current));
    pick.appendChild(mk('i', 'mt-radio'));
    const name = mk('bdi', 'mt-name', m);
    name.dir = 'ltr';
    pick.appendChild(name);
    if (m === current) pick.appendChild(mk('span', 'mt-default', t('Default')));
    pick.onclick = () => setDefaultModel(c, m);
    row.appendChild(pick);

    const capBox = mk('span', 'mt-caps');
    const caps = modelCapabilities(c, m);
    for (const [key, label] of [['vision', t('Image')], ['tools', t('Tools')], ['reasoning', t('Reasoning')]]) {
      const cap = mk('button', 'model-cap-toggle' + (caps[key] ? ' on' : ''), label);
      cap.type = 'button';
      cap.title = caps[key] ? t('This model has “{0}”. Click to turn it off', label) : t('This model does not have “{0}”. Click to turn it on', label);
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
    del.title = t('Remove from this connection');
    del.setAttribute('aria-label', t('Remove {0}', m));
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
  if (!base) { paintConnNote('warn', t('Enter the base URL first.')); els.cfBase.focus(); return; }
  const requestId = ++connSrvRequest;
  const connId = c.id;
  const stale = () => requestId !== connSrvRequest || connEditId !== connId;
  els.cfFetchModels.disabled = true;
  els.cfFetchModels.textContent = t('Loading…');
  connSrv = [];
  renderSrvList();
  try {
    const result = await window.__atria.list_models({ base, key: els.cfKey.value.trim(), kind: c.kind });
    if (stale()) return;
    connSrv = Array.isArray(result)
      ? [...new Set(result.map((x) => String(x || '').trim()).filter(Boolean))]
      : [];
    renderSrvList();
    if (connSrv.length) paintConnNote('ok', t('{0} models from the server. Pick the ones you want from the list below.', fmtN(connSrv.length)));
    else paintConnNote('warn', t('The server answered, but its model list is empty. Type the model name below and press “Add”.'));
    if (els.cfSrvWrap.scrollIntoView) els.cfSrvWrap.scrollIntoView({ block: 'nearest' });
  } catch (e) {
    if (stale()) return;
    const raw = errText(e);
    // Some services (Perplexity, for one) have no model catalog at all.
    if (/api error \((404|405)\)|model list/i.test(raw)) {
      paintConnNote('warn', t('There is no model list at this address. Check the base URL; if it is right, type the model name below and press “Add”.'), raw.slice(0, 220));
      els.cfModelInput.focus();
    } else paintConnFailure(raw, c);
    revealConnNote();
  } finally {
    if (!stale()) {
      els.cfFetchModels.disabled = false;
      els.cfFetchModels.textContent = t('Get from server');
    }
  }
}
function resetConnServerModels() {
  connSrvRequest++;
  connSrv = [];
  if (els.cfSrvSearch) els.cfSrvSearch.value = '';
  renderSrvList();
  els.cfFetchModels.disabled = false;
  els.cfFetchModels.textContent = t('Get from server');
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
    ? t('{0} of {1}. Search to narrow it down', fmtN(SRV_LIST_MAX), fmtN(found.length))
    : t('{0} model{s}', fmtN(found.length));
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
  if (!found.length) els.cfSrvList.appendChild(mk('p', 'cx-empty srv-empty', t('No model matches this.')));
}

// One button for the whole setup: without a model it asks the server for its
// catalog; with one it sends a short real request to the default model.
async function testConn() {
  const c = editConn();
  if (!c || els.cfTestConn.disabled) return;
  if (c.kind === 'openai' && !c.base) { paintConnNote('warn', t('Enter the base URL first.')); els.cfBase.focus(); return; }
  if (!connHasAccess(c)) { paintConnNote('warn', c.kind === 'deepseek_web' ? t('Enter the token first.') : t('Enter the API key first.')); els.cfKey.focus(); return; }
  const model = defaultModelOf(c);
  if (c.kind !== 'deepseek_web' && !model) return fetchConnModels();
  const base = c.base || (c.kind === 'anthropic' ? 'https://api.anthropic.com' : c.base);
  const asked = [c.kind, c.base, c.key].join('\n');
  els.cfTestConn.disabled = true;
  els.cfTestConn.textContent = t('Testing…');
  paintConnNote('idle', t('Waiting for the server…'));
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
  els.cfTestConn.textContent = t('Test connection');
  if (!current) return paintConnNote();
  paintConnHead();
  if (health.ok) paintConnNote('ok', t('{0} answered · {1}', ltr(model || 'DeepSeek'), ltr(health.latency_ms + ' ms')));
  else paintConnFailure(health.error, c);
  revealConnNote();
}
// Where the engine keeps credentials on this platform (see secrets.rs).
function secretPlace() {
  return /Windows/i.test(navigator.userAgent || '')
    ? t('Windows {0}', ltr('Credential Manager'))
    : t('a file only your own user account can read');
}
function bindConns() {
  document.querySelectorAll('.secret-place').forEach((x) => { x.textContent = secretPlace(); });
  els.cfTemplate.replaceChildren(h('option', { value: '', text: t('Custom') }), ...PROVIDER_GROUPS.map(([group, title]) => h('optgroup', { label: title },
    Object.entries(CONN_TEMPLATES).filter(([, x]) => x.base && x.group === group).map(([id, x]) => h('option', { value: id, text: x.label })))));
  els.connFind.oninput = searchProviders;
  els.connFind.onkeydown = (e) => {
    if (e.isComposing || e.key !== 'Enter') return;
    e.preventDefault();
    const first = els.connPresets.querySelector('button');
    if (first && els.connFind.value.trim()) first.click();
  };
  els.connAdd.onclick = () => { els.connFind.value = ''; galleryGroup = ''; selectConn(null); els.connFind.focus(); };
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
    const template = CONN_TEMPLATES[els.cfTemplate.value];
    const c = editConn();
    if (!c || !template) return;
    // A name the app gave follows the new service; a name of the user's own stays.
    const previous = CONN_TEMPLATES[matchingTemplate(c)];
    if (isGeneratedConnName(c.name) || (previous && sameText(c.name, previous.label))) c.name = template.label;
    c.kind = template.kind;
    c.base = template.base;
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
    els.cfKeyEye.title = show ? t('Hide key') : t('Show key');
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
    toast(t('The chat now uses {0}.', iso(c.name)), 'ok');
  };
  els.cfDelete.onclick = async () => {
    const c = editConn();
    if (!c) return;
    if (!await ask({ title: t('Delete connection {0}?', iso(c.name)), body: t('Its saved key is removed from this computer too.'), yes: t('Delete connection'), danger: true })) return;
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
      const name = mk('bdi', 'conn-summary-name', c.name || t('Unnamed connection'));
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
