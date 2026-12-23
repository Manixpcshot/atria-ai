/* Atria UI · model picker */
'use strict';

function updateModelPick() {
  const model = effModel();
  const conn = activeConn();
  const problem = connProblem(conn);
  els.mpName.textContent = model || (conn && conn.kind === 'deepseek_web' ? 'DeepSeek' : 'انتخاب مدل');
  els.modelPick.classList.toggle('needs-setup', !!problem);
  els.modelPick.title = conn ? `${model || kindLabel(conn.kind)} · ${conn.name}${problem ? '\n' + problem : ''}` : 'هنوز اتصالی نساخته‌ای';
  els.modelPick.setAttribute('aria-label', conn ? `مدل: ${model || kindLabel(conn.kind)}؛ اتصال: ${conn.name}` : 'انتخاب مدل');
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
const CAP_LABEL = [['vision', 'تصویر'], ['tools', 'ابزار'], ['reasoning', 'استدلال']];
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
  els.modelPick.setAttribute('aria-expanded', 'true');
  const search = els.modelMenu.querySelector('.mp-search');
  if (search) search.focus();
}

let favoritesOnly = false;
function renderModelMenu() {
  const menu = els.modelMenu;
  const active = activeConn();
  const selected = effModel();
  menu.innerHTML = '';
  menu.onkeydown = (e) => menuKeys(menu, e);
  const search = h('input.mp-search', { type: 'search', placeholder: 'جست‌وجوی مدل یا اتصال', spellcheck: false, autocomplete: 'off', attrs: { dir: 'auto', 'aria-label': 'جست‌وجوی مدل یا اتصال' } });
  const favs = h('button.mp-favorites-toggle', { title: 'فقط مدل‌های ستاره‌دار' }, iconEl('star'));
  menu.appendChild(h('div.mp-search-wrap', null, iconEl('search'), search, favs));

  const results = h('div.mp-results');
  menu.appendChild(results);
  const groups = [];
  const conns = st.conns.filter((c) => c.enabled !== false).sort((a, b) => (a === active ? -1 : b === active ? 1 : 0));
  for (const conn of conns) {
    const rows = [];
    const root = h('section.mp-group', null, h('div.mp-group-head', null,
      h('bdi.mp-group-name', { text: conn.name || 'اتصال بی‌نام' }), h('span.mp-group-meta', { text: kindLabel(conn.kind) })));
    for (const model of conn.models) {
      const current = conn === active && model === selected;
      const caps = modelCapabilities(conn, model);
      const star = iconButton('star', '', null, 'mp-fav');
      const paintStar = () => {
        const on = isFavorite(conn, model);
        star.classList.toggle('on', on);
        star.title = on ? 'برداشتن ستاره' : 'ستاره‌دار کردن';
        star.setAttribute('aria-label', star.title);
        star.setAttribute('aria-pressed', String(on));
      };
      star.onclick = (e) => { if (e && e.stopPropagation) e.stopPropagation(); toggleModelFavorite(conn, model); paintStar(); filter(); };
      paintStar();
      const pick = h('button.mp-option', { cls: current ? 'active' : '', data: { model, connectionId: conn.id }, attrs: { 'aria-pressed': String(current) }, onclick: () => chooseModelFor(conn.id, model) },
        h('bdi.mp-model-name', { text: model, attrs: { dir: 'ltr' } }),
        h('span.mp-caps', { text: CAP_LABEL.filter(([key]) => caps[key]).map(([, label]) => label).join('، ') }),
        current ? iconEl('check', 'mp-check') : null);
      const row = h('div.mp-row', null, pick, star);
      root.appendChild(row);
      rows.push({ row, model });
    }
    let hint = null;
    if (!rows.length) {
      hint = h('button.mp-no-models', { text: connProblem(conn) ? connProblem(conn) + '؛ در تنظیمات کاملش کن' : 'استفاده از ' + kindLabel(conn.kind),
        onclick: () => { closeModelMenu(); if (connProblem(conn)) openConns(conn.id); else setActiveConn(conn.id); } });
      root.appendChild(hint);
    }
    results.appendChild(root);
    groups.push({ root, conn, rows, hint });
  }
  const empty = h('div.mp-empty.hidden');
  results.appendChild(empty);
  menu.appendChild(h('button.mp-manage', { onclick: () => { closeModelMenu(); openConns(null); } }, iconEl('conn'), 'مدیریت اتصال‌ها و مدل‌ها'));

  function filter() {
    const q = String(search.value || '').trim();
    let shown = 0;
    for (const g of groups) {
      const byConn = !!q && findMatches(`${g.conn.name} ${kindLabel(g.conn.kind)} ${g.conn.base}`, q).length > 0;
      let any = false;
      for (const { row, model } of g.rows) {
        const match = (!favoritesOnly || isFavorite(g.conn, model)) && (!q || byConn || findMatches(model, q).length > 0);
        setHidden(row, !match);
        if (match) { any = true; shown++; }
      }
      if (g.hint && !favoritesOnly && (!q || byConn)) { any = true; shown++; }
      setHidden(g.root, !any);
    }
    setHidden(empty, shown > 0);
    empty.textContent = !groups.length ? 'هنوز اتصالی نساخته‌ای.' : q ? 'مدلی با این عبارت پیدا نشد.' : 'هنوز مدلی را ستاره‌دار نکرده‌ای.';
    favs.classList.toggle('on', favoritesOnly);
    favs.setAttribute('aria-pressed', String(favoritesOnly));
  }
  search.oninput = filter;
  favs.onclick = () => { favoritesOnly = !favoritesOnly; filter(); };
  search.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const first = groups.flatMap((g) => g.rows).find(({ row }) => !row.classList.contains('hidden') && !row.parentElement.classList.contains('hidden'));
    if (first) first.row.querySelector('.mp-option').click();
  };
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
