/* Atria UI · the model config: how hard the model is allowed to work.
 *
 * The switches of Settings → Behavior are the truth: thinking, the output limit, the size of
 * the history that is sent, the temperature. Nobody wants to reason about four numbers before
 * asking a question, and a free API key punishes the people who do — a model that thinks out
 * loud on a free tier runs out of tokens and answers with an error instead of an answer. So
 * three prepared configs move those same switches: Free, Medium, Pro.
 *
 * A config never touches access: what the agent may do on this computer is the tool set beside
 * it, and that is asked about separately.
 */
'use strict';

const TIERS = [
  {
    key: 'free', icon: 'bolt',
    label: () => t('Free'),
    about: () => t('For a free API key. No thinking block, short answers, a small history — the fewest tokens a useful answer can cost.'),
    values: { thinking: false, think_level: '', max_tokens: 1024, context_tokens: 8192, temp: 0.5, stream: true },
    // Said to the model, in the language of instructions: what "free" means in practice.
    note: '[BUDGET MODE] The user is on a free API key: every token counts and a long answer can be cut off mid-sentence. Answer in short sentences, do not think out loud, do not restate the question, and make at most one tool call when a tool is really needed. Two or three correct lines beat a page.',
  },
  {
    key: 'medium', icon: 'tune',
    label: () => t('Medium'),
    about: () => t('The balanced one: thinking where the model has it, a normal answer, enough history to keep a thread.'),
    values: { thinking: true, think_level: 'low', max_tokens: 8192, context_tokens: 32768, temp: 0.7, stream: true },
    note: '[BALANCED MODE] Answer at the length the question needs — a few lines for a fact, a structured answer for real work. Use a tool when it beats guessing, and stop as soon as the task is done.',
  },
  {
    key: 'pro', icon: 'star',
    label: () => t('Pro'),
    about: () => t('For paid keys and heavy work: thinking on, a long output allowance, and a wide history so a whole project stays in view.'),
    values: { thinking: true, think_level: 'high', max_tokens: 16384, context_tokens: 65536, temp: 0.8, stream: true },
    note: '[FULL MODE] Nothing is held back: reason as long as the work needs, write complete answers with the code and the tables that belong to them, and keep going through the tools until the task is actually finished.',
  },
];

const TIER_KEYS = TIERS.map((x) => x.key);
function tierByKey(key) { return TIERS.find((x) => x.key === key) || null; }
function tierLabel(key) { const one = tierByKey(key || tierKey()); return one ? one.label() : t('Custom'); }
// The config is the state of the switches, not a name written down: move one of them by hand
// and it reads Custom instead of pretending.
function tierKey() {
  const s = st.settings;
  const hit = TIERS.find((x) => Object.entries(x.values).every(([k, want]) => (k === 'temp'
    ? Math.abs(Number(s[k]) - want) < 0.05
    : s[k] === want)));
  return hit ? hit.key : '';
}
function tierOf() { return tierKey() || (tierByKey(st.settings.tier) ? st.settings.tier : ''); }
function setTier(key, quiet) {
  const one = tierByKey(key);
  if (!one) return false;
  for (const [k, v] of Object.entries(one.values)) st.settings[k] = v;
  st.settings.tier = key;
  saveSettings();
  paintTierSwitches();
  paintTierPick();
  if (typeof syncChips === 'function') syncChips();
  if (!quiet) toast(t('Model config: {0}', one.label()));
  return true;
}
// The same numbers live on the Behavior page and on the slider; all of them are moved.
function paintTierSwitches() {
  const boxes = { thinkVal: 'thinking', streamVal: 'stream' };
  for (const id in boxes) { const box = els[id]; if (box) box.checked = st.settings[boxes[id]] === true; }
  const numbers = { maxTokVal: 'max_tokens', ctxLimitVal: 'context_tokens', tierMaxTok: 'max_tokens', tierCtx: 'context_tokens' };
  for (const id in numbers) { const box = els[id]; if (box) box.value = st.settings[numbers[id]]; }
  if (typeof paintTemp === 'function') paintTemp();
  if (typeof paintThinkLevel === 'function') paintThinkLevel();
  paintTierCards();
}
// Every place that shows these numbers is redrawn from one call, so no page can be left
// holding an old value while the other one was moved.
function syncTierUI() {
  paintTierSwitches();
  paintTierPick();
}
function paintTierPick() {
  const pick = els.tierPick;
  if (!pick) return;
  const exact = tierKey();
  const want = tierOf();
  const one = tierByKey(want);
  pick.innerHTML = '';
  pick.append(iconEl(one ? one.icon : 'tune'), h('span', { text: one ? one.label() : t('Custom') }));
  pick.dataset.tier = want;
  pick.dataset.state = one && exact !== one.key ? 'partial' : 'exact';
  pick.title = !one ? t('Your own numbers — thinking, output and history in Settings → Behavior')
    : pick.dataset.state === 'partial' ? t('{0} is not fully set: a number was moved by hand.', one.label())
      : t('Model config: {0} — {1}', one.label(), one.about());
}
function closeTierMenu() {
  if (!els.tierMenu) return;
  setHidden(els.tierMenu, true);
  if (els.tierPick) els.tierPick.setAttribute('aria-expanded', 'false');
}
function openTierMenu() {
  const menu = els.tierMenu;
  if (!menu) return;
  const now = tierOf();
  menu.innerHTML = '';
  menu.appendChild(h('div.pm-title', { text: t('How hard should it work?') }));
  for (const one of TIERS) {
    const on = one.key === now;
    menu.appendChild(h('button.access-option', {
      cls: on ? 'on' : '', data: { tier: one.key },
      attrs: { role: 'menuitemradio', 'aria-checked': String(on), title: one.about() },
      onclick: () => { closeTierMenu(); setTier(one.key); els.input.focus(); },
    }, iconEl(one.icon), h('span.pm-copy', null, h('b', { text: one.label() }), h('small', { text: tierNumbersText(one) })), on ? iconEl('check', 'pm-mark') : null));
  }
  menu.appendChild(h('p.access-note', { text: t('A config moves the numbers of Settings → Behavior. What the agent may do on this computer is the tool set, and that stays a question of its own.') }));
  // The chip is a row of the ⋯ menu, so its list hangs off that menu. Called from the row
  // the menu is already open; called from elsewhere (the /tier command, a shortcut) the chip
  // has no box on screen to hang the list from — placeMenu would land it in the corner. So
  // the tools menu opens first and the list comes out where the chip is.
  if (typeof openMoreMenu === 'function' && els.moreMenu && els.moreMenu.classList.contains('hidden')) openMoreMenu();
  placeMenu(menu, els.tierPick);
  els.tierPick.setAttribute('aria-expanded', 'true');
}
// A row says what it changes in numbers, not in adjectives.
function tierNumbersText(one) {
  return t('thinking {0} · answer up to {1} tokens · history {2}',
    one.values.think_level ? t(THINK_LEVEL_WORDS[one.values.think_level]) : t('off'), fmtN(one.values.max_tokens), fmtN(one.values.context_tokens));
}
function cycleTier() {
  const at = TIER_KEYS.indexOf(tierOf());
  return setTier(TIER_KEYS[(at + 1) % TIER_KEYS.length]);
}
// The cards of the config page, painted from the switches like everything else.
function paintTierCards() {
  const wrap = els.tierCards;
  if (!wrap) return;
  const now = tierOf();
  wrap.replaceChildren(...TIERS.map((one) => h('button.tier-card', {
    cls: one.key === now ? 'on' : '', data: { tier: one.key },
    attrs: { role: 'radio', 'aria-checked': String(one.key === now) },
    onclick: () => setTier(one.key),
  }, h('span.tier-head', null, iconEl(one.icon), h('b', { text: one.label() })),
    h('span.tier-about', { text: one.about() }),
    h('span.tier-numbers', { text: tierNumbersText(one) }))));
}
function bindTier() {
  if (!els.tierPick) return;
  els.tierPick.onclick = (e) => {
    e.stopPropagation();
    if (els.tierMenu.classList.contains('hidden')) openTierMenu(); else closeTierMenu();
  };
  els.tierMenu.addEventListener('keydown', (e) => menuKeys(els.tierMenu, e));
  syncTierUI();
  paintTierCards();
}
