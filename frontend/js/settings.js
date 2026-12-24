/* Atria UI · settings window: sections, search, behaviour, access levels, GitHub, MCP, network */
'use strict';

let settingsTab = 'conn';

const SETTINGS_TAB_COPY = {
  conn: ['اتصال‌ها و مدل‌ها', 'سرویس‌هایی که آتریا با آن‌ها حرف می‌زند، کلیدها و مدل‌هایشان.'],
  behavior: ['رفتار و پاسخ‌گویی', 'لحن، طول و شکل پاسخ‌ها.'],
  look: ['ظاهر', 'طراحی، اندازهٔ نوشته‌ها و کلیدها.'],
  access: ['دسترسی و ابزارها', 'آتریا به چه چیزهایی دست بزند و کِی از تو اجازه بگیرد.'],
  integrations: ['GitHub و MCP', 'حساب GitHub و ابزارهای خارجی که به آتریا وصل می‌کنی.'],
  sys: ['سیستم', 'به‌روزرسانی، شبکه و داده‌های روی همین رایانه.'],
};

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
    out.push({ tab: body.dataset.tab, section: 'بخش', title: section, box: null, text: foldText(section), all: foldText(section + ' ' + about) });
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
  if (!hits.length) els.settingsHits.appendChild(h('p', { text: 'تنظیمی با این نام پیدا نشد.' }));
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

function bindNumber(input, key, min, max) {
  if (!input) return;
  input.value = st.settings[key];
  input.onchange = () => {
    const v = Math.round(Number(input.value));
    st.settings[key] = Math.min(max, Math.max(min, Number.isFinite(v) && v ? v : DEFAULTS[key]));
    input.value = st.settings[key];
    saveSettings();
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
  bindSwitch(els.streamVal, 'stream');
  bindSwitch(els.speechOutVal, 'speech_out', () => renderHistory('keep'));
  bindSwitch(els.autoMemVal, 'auto_mem');
  bindSwitch(els.dsSearchVal, 'ds_search');
  bindSwitch(els.webToolsVal, 'web_tools');
  bindSwitch(els.githubToolsVal, 'github_tools');
  bindSwitch(els.computerToolsVal, 'computer_tools');
  bindSwitch(els.terminalToolsVal, 'terminal_tools', syncChips); // Codex says so when it is off
  bindNumber(els.maxTokVal, 'max_tokens', 256, 65536);
  bindNumber(els.ctxLimitVal, 'context_tokens', 4096, 200000);
  bindText(els.wsVal, 'workspace', syncChips);
  bindText(els.dlRootVal, 'downloads_root', refreshDlRootInfo);
  refreshDlRootInfo();

  els.sysVal.value = st.settings.system || '';
  els.sysVal.oninput = () => { st.settings.system = els.sysVal.value; saveSettingsSoon(); };
  els.sysVal.onblur = saveSettings;
  els.sysReset.onclick = async () => {
    if (st.settings.system === PERSONA) return toast('همین حالا متن پیش‌فرض است.', 'ok');
    if (st.settings.system.trim() && !await ask({ title: 'متن پیش‌فرض برگردد؟', body: 'متنی که خودت نوشته‌ای پاک می‌شود.', yes: 'بازگرداندن', danger: true })) return;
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
  renderMcpHub();
  mcpRender();
  bindNetwork();
  els.btnRevealAtria.onclick = () => window.__atria.reveal_dir().catch((e) => toast('پوشه باز نشد: ' + errText(e), 'err'));
  els.btnWipe.onclick = async () => {
    const count = st.chats.length;
    if (!count) return toast('گفتگویی برای حذف نیست.', 'ok');
    if (!await ask({ title: `حذف ${faNum(count)} گفتگو؟`, body: 'همهٔ گفتگوها از این رایانه پاک می‌شوند و راه برگشتی نیست.', yes: 'حذف همه', danger: true })) return;
    if (st.sending) stop();
    wipeChats();
    toast('همهٔ گفتگوها حذف شدند.', 'ok');
  };
}
function refreshDlRootInfo() {
  if (!els.dlRootInfo) return;
  if (!(window.__atria && window.__atria.downloads_root_info)) { els.dlRootInfo.textContent = ''; return; }
  window.__atria.downloads_root_info((st.settings.downloads_root || '').trim()).then((r) => {
    els.dlRootInfo.dataset.tone = r && r.error ? 'bad' : 'idle';
    els.dlRootInfo.textContent = r && r.error ? r.error : r && r.resolved ? 'پوشهٔ مؤثر: ' + ltr(r.resolved) : '';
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
  if (els.agentToolsState) els.agentToolsState.textContent = full ? 'روشن' : 'خاموش';
  if (els.navAccessFlag) {
    els.navAccessFlag.classList.toggle('hidden', !full);
    els.navAccessFlag.title = 'Full Access روشن است';
  }
}
function setAccessLevel(autonomous) {
  st.settings.autonomous_mode = autonomous;
  saveSettings();
  if (st.settings.full_access_mode === true) { setFullAccessMode(false); return; }
  syncAccess();
  toast(autonomous ? 'پیوندهای عمومی بدون پرسش باز می‌شوند.' : 'پیش از هر اقدام از تو می‌پرسد.', 'ok');
}
const SCOPE_LABEL = {
  workspace: 'فقط ورک‌اسپیس',
  profile: 'پروفایل کاربر، به‌جز مسیرهای محافظت‌شده',
  system: 'کل سیستم، به‌جز مسیرهای محافظت‌شده',
};
async function setFullAccessMode(enabled) {
  const next = enabled === true;
  const repaint = () => { syncAccess(); syncChips(); };
  if (next === (st.settings.full_access_mode === true)) { repaint(); return false; }
  if (next && !await ask({
    title: 'Full Access روشن شود؟',
    body: 'آتریا بدون تأیید تک‌به‌تک دستور ترمینال اجرا می‌کند، فایل می‌نویسد، پیوند باز می‌کند، در GitHub تغییر می‌دهد و ابزارهای MCP را صدا می‌زند.\n\n'
      + 'محدودهٔ نوشتن فایل: ' + SCOPE_LABEL[accessScope()] + '.\n'
      + 'هر دستور حداکثر ۱۰ دقیقه و بدون دسترسی مدیر اجرا می‌شود و متن و خروجی‌اش در گفتگو می‌ماند. حذف مستقیم فایل، merge و تنظیمات و secrets در GitHub فعال نمی‌شوند.\n\n'
      + 'خطر اصلی: متنِ یک صفحهٔ وب یا فایلِ نامطمئن می‌تواند مدل را به اجرای دستور مخرب بکشاند (prompt injection).',
    yes: 'روشن کن',
    danger: true,
  })) { repaint(); return false; }
  st.settings.full_access_mode = next;
  saveSettings();
  repaint();
  const stopping = !next && st.sending;
  if (stopping) stop();
  toast(next
    ? 'Full Access روشن شد و از پیام بعدی کار می‌کند.'
    : 'Full Access خاموش شد.' + (stopping ? ' پاسخ جاری هم متوقف می‌شود.' : ''), next ? 'warn' : 'ok');
  return true;
}

/* ---------------- GitHub ---------------- */

function paintGithubStatus(identity, error) {
  if (!els.githubStatus) return;
  if (error) {
    els.githubStatus.textContent = 'وضعیت GitHub: ' + error;
    return;
  }
  if (identity && identity.login) {
    els.githubStatus.textContent = 'متصل با حساب ' + ltr('@' + identity.login) + '.';
    if (els.githubDisconnect) els.githubDisconnect.disabled = false;
  } else {
    els.githubStatus.textContent = 'متصل نیست؛ خواندن مخزن‌های عمومی بدون توکن همچنان ممکن است.';
    if (els.githubDisconnect) els.githubDisconnect.disabled = true;
  }
}
async function refreshGithubStatus() {
  if (!els.githubStatus || !window.__atria || !window.__atria.github_status) return;
  els.githubStatus.textContent = 'در حال بررسی مخزن امن سیستم…';
  try { paintGithubStatus(await window.__atria.github_status()); }
  catch (e) {
    paintGithubStatus(null, errText(e));
    if (els.githubDisconnect) els.githubDisconnect.disabled = false; // an expired token must be removable
  }
}
async function connectGithub() {
  if (!els.githubTokenInput || !window.__atria || !window.__atria.github_connect) return;
  let token = String(els.githubTokenInput.value || '').trim();
  if (!token) { toast('توکن را در همین بخش تنظیمات وارد کن؛ در چت نفرست.', 'warn'); return; }
  els.githubConnect.disabled = true;
  els.githubStatus.textContent = 'در حال آزمون توکن و ذخیرهٔ امن…';
  try {
    const identity = await window.__atria.github_connect({ token });
    els.githubTokenInput.value = '';
    paintGithubStatus(identity);
    toast('اتصال GitHub با موفقیت ذخیره شد.', 'ok');
  } catch (e) {
    // The token stays in its field: the network may be all that failed.
    const message = errText(e).split(token).join('[پنهان]');
    paintGithubStatus(null, message);
    toast('ذخیرهٔ GitHub ناموفق بود؛ جزئیات در تنظیمات است.', 'err');
  } finally {
    token = '';
    els.githubConnect.disabled = false;
  }
}
async function disconnectGithub() {
  if (!window.__atria || !window.__atria.github_disconnect) return;
  if (!await ask({ title: 'قطع اتصال GitHub؟', body: 'توکن از این رایانه پاک می‌شود. خودِ توکن در GitHub معتبر می‌ماند؛ اگر دیگر لازمش نداری همان‌جا باطلش کن.', yes: 'قطع اتصال', danger: true })) return;
  try {
    await window.__atria.github_disconnect();
    if (els.githubTokenInput) els.githubTokenInput.value = '';
    paintGithubStatus(null);
    toast('اتصال GitHub قطع شد.', 'ok');
  } catch (e) { paintGithubStatus(null, errText(e)); }
}

/* ---------------- MCP servers (Full Access only) ---------------- */

function mcpServers() {
  if (!Array.isArray(st.settings.mcp_servers)) st.settings.mcp_servers = [];
  return st.settings.mcp_servers;
}
// MCP servers often need tokens in their environment. Like API keys, those
// values live in the OS credential store; browser storage keeps names only.
function mcpForStorage(servers) {
  return servers.map((sv) => ({ ...sv, env: (sv.env || []).map((e) => String(e).split('=')[0] + '=') }));
}
async function storeMcpEnv(sv) {
  if (!sv || !(sv.env || []).length) return;
  if (!sv._envId) sv._envId = 'mcp-env-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  try {
    await window.__atria.secret_set({ id: sv._envId, value: JSON.stringify(sv.env) });
    saveSettings();
  } catch (e) {
    toast('مقدارهای محیطی ' + iso(sv.name) + ' در مخزن امن ذخیره نشد؛ فقط تا بستن برنامه می‌مانند.', 'err');
  }
}
async function hydrateMcpEnv() {
  for (const sv of mcpServers()) {
    if (/^در حال آزمون/.test(sv._status)) sv._status = ''; // the app was closed during a test
    if (sv._envId) {
      try {
        const stored = await window.__atria.secret_get({ id: sv._envId });
        if (stored) sv.env = JSON.parse(stored);
      } catch (e) { // the names stay, so the user sees what is missing
        sv._ok = false;
        sv._status = 'مقدارهای محیطی از مخزن امن خوانده نشد: ' + errText(e);
      }
    } else await storeMcpEnv(sv); // values saved in plain text by older versions
  }
  saveSettings();
}
const MCP_BUSY = 'در حال آزمون… بار اول که برنامهٔ سرور دریافت می‌شود، شاید تا سه دقیقه طول بکشد.';
function mcpRender() {
  if (!els.mcpList) return;
  els.mcpList.innerHTML = '';
  const servers = mcpServers();
  if (!servers.length) { els.mcpList.appendChild(mk('div', 'mcp-empty', 'هنوز سرور MCP تعریف نکرده‌ای.')); return; }
  servers.forEach((sv, i) => {
    const command = [sv.command || '', ...(Array.isArray(sv.args) ? sv.args : [])].join(' ');
    const card = h('div.mcp-card', null,
      h('div.mcp-head', null,
        h('span.mcp-name', { text: sv.name }),
        h('button.btn.tiny', { text: 'آزمون', disabled: sv._status === MCP_BUSY, onclick: () => mcpTestServer(i) }),
        h('button.btn.tiny.danger', { text: 'حذف', onclick: () => mcpRemoveServer(i) })),
      h('div.mcp-cmd', { text: command, dir: 'ltr' }));
    if (Array.isArray(sv._tools) && sv._tools.length) card.appendChild(h('div.mcp-tools', { text: 'ابزارها: ' + sv._tools.map((t) => t.name).join('، ') }));
    if (sv._status) card.appendChild(h('div.mcp-status', { cls: sv._ok ? 'ok' : sv._status === MCP_BUSY ? '' : 'err', text: sv._status }));
    els.mcpList.appendChild(card);
  });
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
  if (bad !== undefined) throw new Error('متغیر محیطی باید به شکل K=V باشد: ' + ltr(bad));
  if (out.length > 16) throw new Error('حداکثر ۱۶ متغیر محیطی پذیرفته می‌شود.');
  return out;
}
function mcpAddServer() {
  const name = String(els.mcpName.value || '').trim();
  const command = String(els.mcpCmd.value || '').trim();
  let env = [];
  try { env = parseEnv(els.mcpEnv.value); } catch (e) { return toast(errText(e), 'warn'); }
  if (!name) return toast('نام سرور MCP را بنویس.', 'warn');
  if (!command) return toast('دستور سرور MCP را بنویس.', 'warn');
  const servers = mcpServers();
  if (servers.some((s) => String(s.name).toLowerCase() === name.toLowerCase())) return toast('سروری با همین نام داری.', 'warn');
  servers.push({ name, command, args: splitWords(els.mcpArgs.value), env, _status: MCP_BUSY, _tools: [] });
  saveSettings();
  storeMcpEnv(servers[servers.length - 1]);
  for (const input of [els.mcpName, els.mcpCmd, els.mcpArgs, els.mcpEnv]) input.value = '';
  mcpTestServer(servers.length - 1);
}
async function mcpTestServer(i) {
  const sv = mcpServers()[i];
  if (!sv) return;
  sv._status = MCP_BUSY;
  mcpRender();
  try {
    const res = await window.__atria.mcp_test_server({ name: sv.name, command: sv.command, args: sv.args || [], env: sv.env || [] });
    sv._ok = true;
    sv._tools = (res && res.tools) || [];
    sv._status = 'وصل شد، ' + faNum(sv._tools.length) + ' ابزار';
  } catch (e) {
    sv._ok = false;
    sv._tools = [];
    sv._status = 'وصل نشد: ' + errText(e);
  }
  saveSettings();
  mcpRender();
}
async function mcpRemoveServer(i) {
  const sv = mcpServers()[i];
  if (!sv || !await ask({ title: 'حذف سرور ' + iso(sv.name) + '؟', body: 'دستور و متغیرهای محیطی ذخیره‌شده‌اش پاک می‌شوند.', yes: 'حذف سرور', danger: true })) return;
  st.settings.mcp_servers = mcpServers().filter((x) => x !== sv);
  if (sv._envId) window.__atria.secret_delete({ id: sv._envId }).catch(() => {});
  saveSettings();
  mcpRender();
}
const MCP_HUB = [
  { name: 'filesystem', command: 'npx', args: '-y @modelcontextprotocol/server-filesystem C:/files', env: '' , hint: 'دسترسی فایل‌های یک پوشه (مسیر را با پوشهٔ خودت عوض کن)' },
  { name: 'memory', command: 'npx', args: '-y @modelcontextprotocol/server-memory', env: '', hint: 'حافظهٔ گراف‌محور MCP' },
  { name: 'fetch', command: 'uvx', args: 'mcp-server-fetch', env: '', hint: 'خواندن محتوای پیوندها — به uv (پایتون) نیاز دارد' },
  { name: 'github', command: 'npx', args: '-y @modelcontextprotocol/server-github', env: 'GITHUB_PERSONAL_ACCESS_TOKEN=', hint: 'ابزارهای GitHub — توکن را جلوی = بنویس. نگه‌داری این بسته متوقف شده؛ ابزار GitHub خود آتریا جایگزین بهتری است' },
];
function renderMcpHub() {
  if (!els.mcpHub) return;
  els.mcpHub.innerHTML = '';
  for (const item of MCP_HUB) {
    els.mcpHub.appendChild(h('button.preset-chip', { text: item.name, title: item.hint, onclick: () => {
      els.mcpName.value = item.name;
      els.mcpCmd.value = item.command;
      els.mcpArgs.value = item.args;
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
      paint('ok', els.netProxy.value.trim() ? 'پروکسی ذخیره شد؛ گفتگو، وب، GitHub و به‌روزرسانی از آن می‌گذرند.' : 'پروکسی خالی شد؛ اتصال مستقیم است.');
    } catch (e) { paint('err', errText(e)); }
  };
  els.netConnTest.onclick = async () => {
    const btn = els.netConnTest;
    btn.disabled = true;
    paint('', 'در حال آزمون…');
    try {
      await store(); // test what the field shows, not the last saved value
      const res = await window.__atria.invoke('net_test_conn', { baseUrl: (activeConn() || {}).base || '' });
      paint(res.ok ? 'ok' : 'err', res.message);
    } catch (e) { paint('err', errText(e)); }
    finally { btn.disabled = false; }
  };
  window.__atria.invoke('net_proxy_get', {}).then((r) => { if (r) els.netProxy.value = r.url || ''; }).catch(() => {});
}
