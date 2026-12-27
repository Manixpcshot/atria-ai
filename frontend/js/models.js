/* Atria UI · the model card: which model answers, and how */
'use strict';

function updateModelPick() {
  const model = effModel();
  const conn = activeConn();
  const problem = connProblem(conn);
  els.mpName.textContent = model || (conn && conn.kind === 'deepseek_web' ? 'DeepSeek' : t('Choose a model'));
  // A named service keeps its own logo; anything else is shown by the design's mark, which is
  // the shape of the model rather than a letter of its name.
  els.mpMark.dataset.mark = modelMark(conn);
  if (conn && brandMark(conn)) els.mpMark.replaceChildren(...connMark(conn).childNodes);
  else els.mpMark.innerHTML = markIcon(els.mpMark.dataset.mark);
  els.modelPick.classList.toggle('needs-setup', !!problem);
  els.modelPick.title = conn ? `${model || kindLabel(conn.kind)} · ${conn.name}${problem ? '\n' + problem : ''}` : t('No connection yet');
  els.modelPick.setAttribute('aria-label', conn ? t('Model: {0}; connection: {1}', model || kindLabel(conn.kind), conn.name) : t('Choose a model'));
  paintWelcome();
}
// Guessed from the model name until the user corrects it in settings.
function modelCapabilities(conn, model) {
  const name = String(model || '');
  const saved = (conn && conn.capabilities && conn.capabilities[model]) || {};
  const guess = {
    vision: /(vision|\bvl\b|gpt-4o|gpt-4\.1|gpt-[5-9]|gemini|gemma-?[3-9]|claude-(?!instant|2)|pixtral|llava|llama-4|grok-[4-9]|qwen.*vl)/i.test(name),
    tools: !!conn && conn.kind !== 'deepseek_web',
    reasoning: /(reason|thinking|(^|[-_/])o[1-9]([-.]|$)|\br1\b|qwq|gpt-[5-9]|gpt-oss)/i.test(name),
  };
  const pick = (key) => (typeof saved[key] === 'boolean' ? saved[key] : guess[key]);
  return { vision: pick('vision'), tools: pick('tools'), reasoning: pick('reasoning') };
}
const CAPS = [['vision', 'eye', t('Can see images')], ['tools', 'tool', t('Uses tools')], ['reasoning', 'bulb', t('Thinks before answering')]];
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
  els.modelMenu.inert = true; // it is still there while it fades
  els.modelPick.setAttribute('aria-expanded', 'false');
}
function openModelMenu() {
  els.modelMenu.inert = false;
  renderModelMenu();
  placeMenu(els.modelMenu, els.modelPick);
  // The card belongs to the composer: it starts where the composer starts.
  const edge = els.input.closest('.composer').getBoundingClientRect().left;
  const left = Math.max(8, Math.min(edge, window.innerWidth - els.modelMenu.offsetWidth - 8));
  els.modelMenu.style.left = left + 'px';
  const pick = els.modelPick.getBoundingClientRect();
  els.modelMenu.style.transformOrigin = `${Math.round(pick.left + pick.width / 2 - left)}px ${els.modelMenu.offsetTop < pick.top ? '100%' : '0'}`;
  els.modelPick.setAttribute('aria-expanded', 'true');
  const current = els.modelMenu.querySelector('.mp-option.active');
  if (current) current.scrollIntoView({ block: 'nearest' });
  els.modelMenu.querySelector('.mp-search').focus();
}

/* ---------------- the card ---------------- */

const TONES = [[0.2, t('Precise'), t('For code, translation and maths')], [0.7, t('Balanced'), t('For most things')], [1, t('Creative'), t('For ideas and stories')]];
let modelView = 'all'; // 'all', 'fav' or the id of a connection

// The last models that were chosen, newest first, without the one in use.
const RECENT_MAX = 6;
function recentModels() {
  return (st.settings.recent_models || []).map((x) => ({ conn: st.conns.find((c) => c.id === x.c && c.enabled !== false), model: x.m }))
    .filter((x) => x.conn && x.conn.models.includes(x.model) && !(x.conn === activeConn() && x.model === effModel())).slice(0, 3);
}
function rememberModel(connId, model) {
  if (!model) return;
  st.settings.recent_models = [{ c: connId, m: model }, ...(st.settings.recent_models || []).filter((x) => x.c !== connId || x.m !== model)].slice(0, RECENT_MAX);
}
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
  const search = h('input.mp-search', { type: 'search', placeholder: t('Search models or connections'), spellcheck: false, autocomplete: 'off', attrs: { dir: 'auto', 'aria-label': t('Search models or connections') } });
  const side = h('nav.mp-side', { attrs: { 'aria-label': t('Connections') } });
  const results = h('div.mp-results');
  menu.append(h('div.mp-search-wrap', null, iconEl('search'), search), h('div.mp-body', null, side, results));

  /* models */
  const groups = conns.map((conn) => {
    const problem = connProblem(conn);
    const root = h('section.mp-group', null, h('div.mp-group-head', null, connMark(conn, 'sm'),
      h('bdi.mp-group-name', { text: conn.name || t('Unnamed connection') }), h('span.mp-group-meta', { text: kindLabel(conn.kind) })));
    const rows = conn.models.map((model) => {
      const current = conn === active && model === selected;
      const star = iconButton('star', '', null, 'mp-fav');
      const paintStar = () => {
        const on = isFavorite(conn, model);
        star.classList.toggle('on', on);
        star.title = on ? t('Remove star') : t('Star');
        star.setAttribute('aria-label', star.title);
        star.setAttribute('aria-pressed', String(on));
      };
      star.onclick = (e) => { if (e && e.stopPropagation) e.stopPropagation(); toggleModelFavorite(conn, model); paintStar(); pop(star); paintSide(); filter(); };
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
        h('span', { text: problem || t("This connection has no model list; it uses the service's own model.") }), h('b', { text: problem ? t('Complete setup') : t('Use') }));
      root.appendChild(hint);
    }
    results.appendChild(root);
    return { root, conn, rows, hint };
  });
  // What was used lately is one click away, above the full list.
  const lately = recentModels();
  const recent = h('div.mp-recent', { attrs: { role: 'group', 'aria-label': t('Used recently') } }, h('span.mp-recent-title', { text: t('Recent') }),
    lately.map((x) => h('button.mp-recent-item', { title: `${x.model} · ${x.conn.name}`, onclick: () => chooseModelFor(x.conn.id, x.model) }, connMark(x.conn, 'sm'), h('bdi', { text: x.model.slice(x.model.lastIndexOf('/') + 1), attrs: { dir: 'ltr' } }))));
  results.prepend(recent);
  // A service that is not connected yet can be found and added from here.
  const more = h('section.mp-group.mp-more.hidden');
  const empty = h('div.mp-empty.hidden');
  results.append(empty, more);

  /* connections */
  function paintSide() {
    const item = (view, label, mark, count) => h('button.mp-side-item', {
      cls: modelView === view ? 'on' : '', attrs: { 'aria-pressed': String(modelView === view) },
      onclick: () => { slideLit(side, '.on', () => { modelView = view; search.value = ''; paintSide(); }); filter(); results.scrollTop = 0; freshen(results); },
    }, mark, h('bdi', { text: label, title: label }), h('small', { text: count ? num(count) : '' }));
    const stars = conns.reduce((n, c) => n + c.models.filter((m) => isFavorite(c, m)).length, 0);
    side.innerHTML = '';
    side.append(item('all', t('All'), iconEl('list'), conns.reduce((n, c) => n + c.models.length, 0)), item('fav', t('Starred'), iconEl('star'), stars));
    if (conns.length) side.appendChild(h('div.mp-side-title', { text: t('Connections') }));
    for (const c of conns) side.appendChild(item(c.id, c.name || t('Unnamed connection'), sideMark(c), c.models.length));
    side.appendChild(h('button.mp-manage', { onclick: () => { closeModelMenu(); openConns(null); } }, iconEl('plus'), t('Add and manage')));
  }

  function sideMark(c) {
    const mark = connMark(c, 'sm'), problem = connProblem(c);
    mark.appendChild(h('i.mp-state', { cls: problem ? 'warn' : 'ok', title: problem || t('Ready') }));
    return mark;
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
    setHidden(recent, !!q || modelView !== 'all' || !lately.length);
    const services = q.length > 1 ? findProviders(q).filter(([id, x]) => x.base && !st.conns.some((c) => matchingTemplate(c) === id)).slice(0, 6) : [];
    more.replaceChildren(...(services.length ? [h('div.mp-group-head', null, h('span.mp-group-name', { text: t('Not connected yet') })),
      ...services.map(([id, x]) => h('button.mp-service', { onclick: () => { closeModelMenu(); openConns(null); createConnFrom(id); } },
        markEl(x, 'sm'), h('bdi.mp-service-name', { text: x.label }), h('small', { text: hostOf(x.base), attrs: { dir: 'ltr' } }), h('b', { text: t('Add') })))] : []));
    setHidden(more, !services.length);
    setHidden(empty, shown > 0 || services.length > 0);
    empty.textContent = !groups.length ? t('You have no connections yet.') : q ? t('No model matches this.') : t('Star the models you use most to collect them here.');
  }

  /* how it answers */
  const think = h('button.mp-think', { attrs: { role: 'switch' }, onclick: () => { toggleThinking(); paintThink(); } }, h('span', { text: t('Show thinking') }), h('i.tick'));
  const paintThink = () => { think.classList.toggle('on', !!st.settings.thinking); think.setAttribute('aria-checked', String(!!st.settings.thinking)); };
  paintThink();
  const tones = h('div.mp-tones', { attrs: { role: 'group', 'aria-label': t('Answer style') } });
  const paintTones = () => {
    const temp = Number(st.settings.temp);
    const near = TONES.reduce((a, b) => (Math.abs(b[0] - temp) < Math.abs(a[0] - temp) ? b : a));
    [...tones.children].forEach((b, i) => { b.classList.toggle('on', TONES[i] === near); b.setAttribute('aria-pressed', String(TONES[i] === near)); });
  };
  for (const [temp, label, use] of TONES) tones.appendChild(h('button', { text: label, title: t('{0} · temperature {1}', use, temp), onclick: () => { st.settings.temp = temp; saveSettings(); slideLit(tones, '.on', paintTones); paintTemp(); } }));
  paintTones();
  menu.appendChild(h('div.mp-foot', null, tones, h('span.bar-gap'), think));

  search.oninput = () => { if (search.value.trim() && modelView !== 'all') { modelView = 'all'; paintSide(); } filter(); };
  const options = () => [...results.querySelectorAll('.mp-option')].filter((x) => !x.closest('.hidden'));
  search.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const first = options()[0] || more.querySelector('button');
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
  rememberModel(st.activeConnId, effModel());
  rememberModel(connId, model);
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
