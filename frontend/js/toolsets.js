/* Atria UI · the tool sets.
 *
 * Settings → Access holds the tool switches: the web, GitHub, this desktop, the
 * terminal, full access. They are what the engine receives with every message. This file
 * adds nothing to that contract: a tool set is a named bundle of those same switches, and
 * choosing one moves them. So the window, the settings page and the payload always tell one
 * story — and `/tools`, the palette and the chat each show the same current state.
 *
 * The set a chat was last in is remembered on the chat itself, so coming back to an old
 * code chat does not quietly leave the desktop tools on.
 */
'use strict';

const TOOLSETS = [
  {
    key: 'all', codex: true, icon: 'bolt',
    label: () => t('Everything'),
    about: () => t('Every tool the app has, Full Access included: it asks you once, and after that it works without asking each time.'),
    flags: { tools_enabled: true, web_tools: true, github_tools: true, computer_tools: true, terminal_tools: true, full_access_mode: true, autonomous_mode: false },
  },
  {
    key: 'plain', codex: false, icon: 'chat',
    label: () => t('Plain answer'),
    about: () => t('Only the model. No files, no commands, no web, nothing on this computer.'),
    flags: { tools_enabled: false, web_tools: false, github_tools: false, computer_tools: false, terminal_tools: false, full_access_mode: false, autonomous_mode: false },
  },
  {
    key: 'scout', codex: false, icon: 'globe',
    label: () => t('Research'),
    about: () => t('The web and GitHub, to read. It never touches the files of this computer.'),
    flags: { tools_enabled: true, web_tools: true, github_tools: true, computer_tools: false, terminal_tools: false, full_access_mode: false, autonomous_mode: false },
  },
  {
    key: 'coder', codex: true, icon: 'code',
    label: () => t('Coder'),
    about: () => t('Files and a terminal, with the web for libraries. The desktop stays shut.'),
    flags: { tools_enabled: true, web_tools: true, github_tools: false, computer_tools: false, terminal_tools: true, full_access_mode: false, autonomous_mode: false },
  },
  {
    key: 'files', codex: true, icon: 'file',
    label: () => t('File analyst'),
    about: () => t('A folder and a terminal only: documents, tables, scripts. Nothing on the network.'),
    flags: { tools_enabled: true, web_tools: false, github_tools: false, computer_tools: false, terminal_tools: true, full_access_mode: false, autonomous_mode: false },
  },
  {
    key: 'desk', codex: true, icon: 'windows',
    label: () => t('This desktop'),
    about: () => t('The computer itself: apps, windows, the screen and the clipboard. Needs Full Access, because nothing else lets it touch the desktop.'),
    flags: { tools_enabled: true, web_tools: false, github_tools: false, computer_tools: true, terminal_tools: true, full_access_mode: true, autonomous_mode: false },
  },
];

// The engine only hands over the desktop under Full Access, and Full Access is a question of
// its own — so two of these six ask it, and the rest work through the code agent and the
// tool switches alone.
const TOOLSETS_NEED_FULL = TOOLSETS.filter((x) => x.flags.full_access_mode === true).map((x) => x.key);
const TOOLSET_KEYS = TOOLSETS.map((x) => x.key);
function toolsetByKey(key) { return TOOLSETS.find((x) => x.key === key) || null; }
// The switches are booleans; a missing one counts as off, the way the payload reads it.
function toolsetKey() {
  const s = st.settings;
  const hit = TOOLSETS.find((x) => Object.entries(x.flags).every(([k, want]) => (s[k] === true) === want)
    && (codexOn() === true) === x.codex);
  return hit ? hit.key : '';
}
function toolsetLabel(key) { const one = toolsetByKey(key || toolsetKey()); return one ? one.label() : t('Custom'); }
// Choosing a set is allowed to open tools, but never to grant Full Access quietly: that one
// goes through the same question the Settings page asks. Turning it back off is silent —
// fewer rights never need a conversation.
async function setToolset(key, quiet) {
  const one = toolsetByKey(key);
  if (!one) return false;
  for (const [k, v] of Object.entries(one.flags)) if (k !== 'full_access_mode') st.settings[k] = v;
  const wantsFull = one.flags.full_access_mode === true;
  if (!wantsFull) st.settings.full_access_mode = false;
  saveSettings();
  // A set that works in files is the code agent too, otherwise the file tools stay off
  // and the name would be a lie. setCodex moves the switch on the chat and in Settings.
  st.settings.codex = one.codex;   // the next chat starts where this one was left
  if (typeof setCodex === 'function') setCodex(one.codex);
  // The same switches are painted in the Settings window; they are moved from here so the
  // two places can never disagree.
  paintAccessSwitches();
  const chat = currentChat();
  if (chat) { chat.toolset = key; saveChats(); }
  if (wantsFull && st.settings.full_access_mode !== true && typeof setFullAccessMode === 'function' && !quiet) {
    // The question says what Full Access means; a tool set is not a way around it.
    await setFullAccessMode(true);
    paintAccessSwitches();
  }
  if (typeof syncChips === 'function') syncChips(); else if (typeof paintAccessPick === 'function') paintAccessPick();
  // last of all, because the chip reads the switches that were just moved
  paintToolsetPick();
  if (!quiet) toast(t('Tools: {0}', one.label()));
  return true;
}
// Settings → Access holds real checkboxes; a set has to leave them checked correctly.
const TOOLSET_SWITCHES = {
  webToolsVal: 'web_tools', githubToolsVal: 'github_tools',
  computerToolsVal: 'computer_tools', terminalToolsVal: 'terminal_tools',
};
function paintAccessSwitches() {
  for (const [id, key] of Object.entries(TOOLSET_SWITCHES)) {
    const box = els[id];
    if (box) box.checked = st.settings[key] === true;
  }
  if (typeof syncAccess === 'function') syncAccess();
}
function paintToolsetPick() {
  const pick = els.toolsetPick;
  if (!pick) return;
  const exact = toolsetKey();
  // The set of the chat is named even when the switches cannot fully honour it, and the chip
  // then says so: a name that promises the desktop must not sit there quietly while Full
  // Access is off.
  const chat = currentChat();
  const want = chat && toolsetByKey(chat.toolset) ? chat.toolset : exact;
  const one = toolsetByKey(want);
  pick.innerHTML = '';
  pick.append(iconEl(one ? one.icon : 'tool'), h('span', { text: one ? one.label() : t('Custom') }));
  pick.dataset.toolset = want;
  pick.dataset.state = one && exact !== one.key ? 'partial' : 'exact';
  pick.title = !one ? t('Your own mix — the switches in Settings → Access')
    : pick.dataset.state === 'partial' ? t('{0} is not fully on: {1}', one.label(), one.about())
      : t('Tools: {0} — {1}', one.label(), one.about());
}
function closeToolsetMenu() {
  if (!els.toolsetMenu) return;
  setHidden(els.toolsetMenu, true);
  if (els.toolsetPick) els.toolsetPick.setAttribute('aria-expanded', 'false');
}
function openToolsetMenu() {
  const menu = els.toolsetMenu;
  if (!menu) return;
  const now = toolsetKey();   // only a set the switches really match gets the check
  const chat = currentChat();
  const want = chat && toolsetByKey(chat.toolset) ? chat.toolset : now;
  menu.innerHTML = '';
  menu.appendChild(h('div.pm-title', { text: t('Which tools?') }));
  for (const one of TOOLSETS) {
    const on = one.key === now;
    // The set this chat asked for, when the switches cannot honour all of it, stays marked
    // as mixed: the tick would promise more than the app can do.
    const mixed = !on && one.key === want;
    menu.appendChild(h('button.access-option', {
      cls: on ? 'on' : mixed ? 'mixed' : '', data: { toolset: one.key },
      attrs: { role: 'menuitemradio', 'aria-checked': on ? 'true' : mixed ? 'mixed' : 'false',
        title: mixed ? t('{0} is not fully on: {1}', one.label(), one.about()) : one.about() },
      onclick: () => { closeToolsetMenu(); setToolset(one.key).then(() => els.input.focus()); },
    }, iconEl(one.icon), h('span.pm-copy', null, h('b', { text: one.label() }), h('small', { text: one.about() })), on ? iconEl('check', 'pm-mark') : null));
  }
  const granted = st.settings.full_access_mode === true;
  menu.appendChild(h('p.access-note', { text: granted
    ? t('A set moves the switches in Settings → Access. Full Access is on, so whatever the set names is available.')
    : t('A set moves the switches in Settings → Access. Full Access is asked for separately and never turned on without you.') }));
  // The chip is a row of the ⋯ menu, so its list hangs off that menu. Called from the row
  // the menu is already open; called from elsewhere (the /tools command, a shortcut) the chip
  // has no box on screen to hang the list from — placeMenu would land it in the corner. So
  // the tools menu opens first and the list comes out where the chip is.
  if (typeof openMoreMenu === 'function' && els.moreMenu && els.moreMenu.classList.contains('hidden')) openMoreMenu();
  placeMenu(menu, els.toolsetPick);
  els.toolsetPick.setAttribute('aria-expanded', 'true');
}
function cycleToolset() {
  const at = TOOLSET_KEYS.indexOf(toolsetKey());
  return setToolset(TOOLSET_KEYS[(at + 1) % TOOLSET_KEYS.length]);
}
// Coming back to a chat puts its tools back the way they were.
function syncChatToolset(chat) {
  const key = chat && TOOLSET_KEYS.includes(chat.toolset) ? chat.toolset : '';
  if (key && key !== toolsetKey()) setToolset(key, true);   // quiet: coming back asks nothing
  else paintToolsetPick();
}
function bindToolset() {
  if (!els.toolsetPick) return;
  els.toolsetPick.onclick = (e) => {
    e.stopPropagation();
    if (els.toolsetMenu.classList.contains('hidden')) openToolsetMenu(); else closeToolsetMenu();
  };
  els.toolsetMenu.addEventListener('keydown', (e) => menuKeys(els.toolsetMenu, e));
  paintToolsetPick();
}
