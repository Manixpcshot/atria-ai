/* Atria UI · the model card: which model answers, and how */
'use strict';

function updateModelPick() {
  const model = effModel();
  const conn = activeConn();
  const problem = connProblem(conn);
  els.mpName.textContent = model || (conn && conn.kind === 'deepseek_web' ? 'DeepSeek' : 'انتخاب مدل');
  els.modelPick.classList.toggle('needs-setup', !!problem);
  els.modelPick.title = conn ? `${model || kindLabel(conn.kind)} · ${conn.name}${problem ? '\n' + problem : ''}` : 'هنوز اتصالی نساخته‌ای';
  els.modelPick.setAttribute('aria-label', conn ? `مدل: ${model || kindLabel(conn.kind)}؛ اتصال: ${conn.name}` : 'انتخاب مدل');
  paintWelcome();
}
// Guessed from the model name until the user corrects it in settings.
function modelCapabilities(conn, model) {
  const name = String(model || '');
  const saved = (conn && conn.capabilities && conn.capabilities[model]) || {};
  const guess = {
    vision: /(vision|\bvl\b|gpt-4o|gpt-4\.1|gpt-5|gemini|claude-(3|opus|sonnet|haiku)|pixtral|llava|qwen.*vl)/i.test(name),
    tools: !!conn && conn.kind !== 'deepseek_web',
    reasoning: /(reason|thinking|(^|[-_/])o[1-9]([-.]|$)|r1|qwq|deepseek.*reason)/i.test(name),
  };
  const pick = (key) => (typeof saved[key] === 'boolean' ? saved[key] : guess[key]);
  return { vision: pick('vision'), tools: pick('tools'), reasoning: pick('reasoning') };
}
const CAPS = [['vision', 'eye', 'تصویر را می‌بیند'], ['tools', 'tool', 'از ابزارها استفاده می‌کند'], ['reasoning', 'bulb', 'پیش از پاسخ فکر می‌کند']];
function capsEl(conn, model) {
  const caps = modelCapabilities(conn, model);
  return h('span.mp-caps', null, CAPS.filter(([key]) => caps[key]).map(([, name, title]) => h('i', { title, attrs: { role: 'img', 'aria-label': title } }, iconEl(name))));
}
function toggleModelFavorite(conn, model) {
  if (!conn) return;
  const list = Array.isArray(conn.favorites) ? conn.favorites : [];
  conn.favorites = list.includes(model) ? list.filter((m) => m !== model) : [...list, model];
  saveConns();
}
function isFavorite(conn, model) { return (conn.favorites || []).includes(model); }

function closeModelMenu() {
  setHidden(els.modelMenu, true);
  els.modelPick.setAttribute('aria-expanded', 'false');
}
function openModelMenu() {
  renderModelMenu();
  placeMenu(els.modelMenu, els.modelPick);
  // The card belongs to the composer: it starts where the composer starts.
  const edge = els.input.closest('.composer').getBoundingClientRect().left;
  els.modelMenu.style.left = Math.max(8, Math.min(edge, window.innerWidth - els.modelMenu.offsetWidth - 8)) + 'px';
  els.modelPick.setAttribute('aria-expanded', 'true');
  const current = els.modelMenu.querySelector('.mp-option.active');
  if (current) current.scrollIntoView({ block: 'nearest' });
  els.modelMenu.querySelector('.mp-search').focus();
}

/* ---------------- the card ---------------- */

const TONES = [[0.2, 'دقیق', 'برای کد، ترجمه و محاسبه'], [0.7, 'متعادل', 'برای بیشتر کارها'], [1, 'خلاق', 'برای ایده و داستان']];
let modelView = 'all'; // 'all', 'fav' or the id of a connection

function modelNameEl(model) {
  // «vendor/model»: the vendor is the same on many lines, the model is not.
  const at = model.lastIndexOf('/') + 1;
  return h('bdi.mp-model-name', { title: model, attrs: { dir: 'ltr' } }, at ? h('span.mp-vendor', { text: model.slice(0, at) }) : null, model.slice(at));
}
function renderModelMenu() {
  const menu = els.modelMenu;
  const active = activeConn();
  const selected = effModel();
  const conns = st.conns.filter((c) => c.enabled !== false).sort((a, b) => (a === active ? -1 : b === active ? 1 : 0));
  if (modelView !== 'all' && modelView !== 'fav' && !conns.some((c) => c.id === modelView)) modelView = 'all';
  menu.innerHTML = '';
  const search = h('input.mp-search', { type: 'search', placeholder: 'جست‌وجوی مدل یا اتصال', spellcheck: false, autocomplete: 'off', attrs: { dir: 'auto', 'aria-label': 'جست‌وجوی مدل یا اتصال' } });
  const side = h('nav.mp-side', { attrs: { 'aria-label': 'اتصال‌ها' } });
  const results = h('div.mp-results');
  menu.append(h('div.mp-search-wrap', null, iconEl('search'), search), h('div.mp-body', null, side, results));

  /* models */
  const groups = conns.map((conn) => {
    const problem = connProblem(conn);
    const root = h('section.mp-group', null, h('div.mp-group-head', null,
      h('bdi.mp-group-name', { text: conn.name || 'اتصال بی‌نام' }), h('span.mp-group-meta', { text: kindLabel(conn.kind) })));
    const rows = conn.models.map((model) => {
      const current = conn === active && model === selected;
      const star = iconButton('star', '', null, 'mp-fav');
      const paintStar = () => {
        const on = isFavorite(conn, model);
        star.classList.toggle('on', on);
        star.title = on ? 'برداشتن ستاره' : 'ستاره‌دار کردن';
        star.setAttribute('aria-label', star.title);
        star.setAttribute('aria-pressed', String(on));
      };
      star.onclick = (e) => { if (e && e.stopPropagation) e.stopPropagation(); toggleModelFavorite(conn, model); paintStar(); paintSide(); filter(); };
      paintStar();
      const pick = h('button.mp-option', { cls: current ? 'active' : '', data: { model, connectionId: conn.id }, attrs: { 'aria-pressed': String(current) }, onclick: () => chooseModelFor(conn.id, model) },
        h('i.mp-dot', null, current ? iconEl('check') : null), modelNameEl(model), capsEl(conn, model));
      const row = h('div.mp-row', null, pick, star);
      root.appendChild(row);
      return { row, model };
    });
    let hint = null;
    if (problem || !rows.length) {
      hint = h('button.mp-no-models', { onclick: () => { closeModelMenu(); if (problem) openConns(conn.id); else setActiveConn(conn.id); } },
        h('span', { text: problem || 'این اتصال فهرست مدل ندارد؛ با مدل خودِ سرویس کار می‌کند.' }), h('b', { text: problem ? 'کامل کردن' : 'استفاده' }));
      root.appendChild(hint);
    }
    results.appendChild(root);
    return { root, conn, rows, hint };
  });
  const empty = h('div.mp-empty.hidden');
  results.appendChild(empty);

  /* connections */
  function paintSide() {
    const item = (view, label, mark, count) => h('button.mp-side-item', {
      cls: modelView === view ? 'on' : '', attrs: { 'aria-pressed': String(modelView === view) },
      onclick: () => { modelView = view; search.value = ''; paintSide(); filter(); results.scrollTop = 0; },
    }, mark, h('bdi', { text: label }), h('small', { text: count ? faNum(count) : '' }));
    const stars = conns.reduce((n, c) => n + c.models.filter((m) => isFavorite(c, m)).length, 0);
    side.innerHTML = '';
    side.append(item('all', 'همه', iconEl('list'), conns.reduce((n, c) => n + c.models.length, 0)), item('fav', 'ستاره‌دار', iconEl('star'), stars));
    if (conns.length) side.appendChild(h('div.mp-side-title', { text: 'اتصال‌ها' }));
    for (const c of conns) side.appendChild(item(c.id, c.name || 'اتصال بی‌نام', h('i.mp-state', { cls: connProblem(c) ? 'warn' : 'ok', title: connProblem(c) || 'آماده' }), c.models.length));
    side.appendChild(h('button.mp-manage', { onclick: () => { closeModelMenu(); openConns(null); } }, iconEl('plus'), 'افزودن و مدیریت'));
  }

  function filter() {
    const q = String(search.value || '').trim();
    let shown = 0;
    for (const g of groups) {
      const byConn = !!q && findMatches(`${g.conn.name} ${kindLabel(g.conn.kind)} ${g.conn.base}`, q).length > 0;
      const here = modelView === 'all' || modelView === 'fav' || modelView === g.conn.id;
      let any = false;
      for (const { row, model } of g.rows) {
        const match = here && (modelView !== 'fav' || isFavorite(g.conn, model)) && (!q || byConn || findMatches(model, q).length > 0);
        setHidden(row, !match);
        if (match) { any = true; shown++; }
      }
      if (g.hint) {
        const match = here && modelView !== 'fav' && (!q || byConn);
        setHidden(g.hint, !match);
        if (match) { any = true; shown++; }
      }
      setHidden(g.root, !any);
    }
    setHidden(empty, shown > 0);
    empty.textContent = !groups.length ? 'هنوز اتصالی نساخته‌ای.' : q ? 'مدلی با این عبارت پیدا نشد.' : 'مدل‌هایی را که زیاد استفاده می‌کنی ستاره‌دار کن تا این‌جا جمع شوند.';
  }

  /* how it answers */
  const think = h('button.mp-think', { attrs: { role: 'switch' }, onclick: () => { toggleThinking(); paintThink(); } }, h('span', { text: 'نمایش تفکر' }), h('i.tick'));
  const paintThink = () => { think.classList.toggle('on', !!st.settings.thinking); think.setAttribute('aria-checked', String(!!st.settings.thinking)); };
  paintThink();
  const tones = h('div.mp-tones', { attrs: { role: 'group', 'aria-label': 'لحن پاسخ' } });
  const paintTones = () => {
    const temp = Number(st.settings.temp);
    const near = TONES.reduce((a, b) => (Math.abs(b[0] - temp) < Math.abs(a[0] - temp) ? b : a));
    [...tones.children].forEach((b, i) => { b.classList.toggle('on', TONES[i] === near); b.setAttribute('aria-pressed', String(TONES[i] === near)); });
  };
  for (const [temp, label, use] of TONES) tones.appendChild(h('button', { text: label, title: `${use} · دما ${temp}`, onclick: () => { st.settings.temp = temp; saveSettings(); paintTones(); paintTemp(); } }));
  paintTones();
  menu.appendChild(h('div.mp-foot', null, tones, h('span.bar-gap'), think));

  search.oninput = () => { if (search.value.trim() && modelView !== 'all') { modelView = 'all'; paintSide(); } filter(); };
  const options = () => [...results.querySelectorAll('.mp-option')].filter((x) => !x.closest('.hidden'));
  search.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const first = options()[0];
    if (first) first.click();
  };
  // The arrows walk through the models only; Tab reaches everything else.
  menu.onkeydown = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const list = options();
    const at = list.indexOf(document.activeElement);
    const next = at + (e.key === 'ArrowDown' ? 1 : -1);
    e.preventDefault();
    if (next < 0) search.focus(); else if (next < list.length) list[next].focus();
  };
  paintSide();
  filter();
}
function chooseModelFor(connId, model) {
  const conn = st.conns.find((c) => c.id === connId);
  if (!conn) return;
  conn.lastModel = model;
  st.settings.model = model;
  saveConns();
  saveSettings();
  setActiveConn(connId);
  closeModelMenu();
  els.input.focus();
}
function bindModels() {
  els.modelPick.onclick = (e) => {
    e.stopPropagation();
    if (els.modelMenu.classList.contains('hidden')) openModelMenu(); else closeModelMenu();
  };
}
