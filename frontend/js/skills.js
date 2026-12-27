/* Atria UI · Skills.
 * A skill is a folder with a SKILL.md that teaches another agent how to work. Making one is
 * a conversation, not a form: the studio takes a plain-words brief, the agent writes the file
 * in a chat of its own, and the studio reads the result back and checks it the way a
 * marketplace scan would — before anything is zipped, priced or published. */
'use strict';


// A chat made here knows it: it carries the skill rules, and the studio finds it again.
function isSkillChat(chat) { return !!(chat && chat.kind === 'skill'); }

// The marketplace mentioned in the studio. The page keeps no external address of its own —
// the app hands the URL to the system browser when asked.
const AGENSI_URL = 'https://agensi.io';

// The chat the studio is showing right now ('' before one is picked). It was written by
// selectSkill and read by the paint functions without ever being declared, which in a strict
// file throws on the read and in a loose one leaks a window global: declared now.
let skillSel = '';

// A worked brief, so the studio is never an empty page.
const SKILL_PRESET = {
  name: 'release-verify',
  who: 'Developers who ship from GitHub Actions and want their agent to stop saying “it is live” before the artifacts were checked. They pay for this because one bad “it shipped” costs a re-release and an apology.',
  steps: '1. Read the tag run: status and conclusion, not just “it finished”.\n2. Read every job: build platforms and the publish step, one line each.\n3. List the release assets with name and size; compare against what the app needs to update itself.\n4. Check the release is neither a draft nor a prerelease, and note the publish time.\n5. Print a verdict table, and write SHIPPED only when every row is a yes.',
};

// One-click asks. A person who does not know what to write next still gets the moves that
// turn a rough file into one a buyer installs.
const SKILL_ASKS = () => [
  [t('Make it sell'), t('Say who buys this skill and what goes wrong without it, then rewrite the description as two lines an agent can route on.')],
  [t('Tighten the steps'), t('Rewrite the steps as numbered, imperative actions — one verifiable action per step, no advice and no adjectives.')],
  [t('Add a worked example'), t('Add one short worked example to the file: the input, what the skill does with it, and the exact output the buyer should receive.')],
  [t('Add edge cases'), t('Add an edge-case section: missing data, too much data, contradictory data, no network. Say what to do in each case.')],
];

/* ---------------- the brief → a chat the agent understands ---------------- */

// The set the next skill chat starts with. Building a skill means reading and writing files
// and running a check, so that is the default; someone who only wants the text on screen
// picks the plain one and the write switch follows it.
let skillToolset = 'files';
const WRITES = ['all', 'coder', 'files', 'desk'];
function skillWritesFiles(key) { return WRITES.includes(key); }
function paintSkillToolsets() {
  if (!els.skillToolsets) return;
  els.skillToolsets.replaceChildren(...TOOLSETS.map((one) => h('button.toolset-chip', {
    type: 'button', cls: one.key === skillToolset ? 'on' : '', attrs: { title: one.about(), 'aria-pressed': String(one.key === skillToolset) },
    onclick: () => {
      skillToolset = one.key;
      if (els.skillFiles) els.skillFiles.checked = skillWritesFiles(one.key);
      saveSkillDraft();
      paintSkillToolsets();
    },
  }, iconEl(one.icon), h('span', { text: one.label() }))));
}

function skillNameOf(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return /^[a-z0-9][a-z0-9-]{2,38}$/.test(clean) ? clean : '';
}

function skillChats() { return st.chats.filter(isSkillChat); }
// The chat carries the name in its own language, so a Persian reader does not see
// an English word in their list.
const skillTitle = (name) => t('Skill · {0}', name);
function skillNameOfChat(chat) { return (chat.skillBrief && chat.skillBrief.name) || chat.title; }
function skillChat(id) { return skillChats().find((c) => c.id === id) || null; }

function skillBriefText(brief, name) {
  const write = brief.write !== false;
  return [
    t('Build a skill package from this brief.'),
    '',
    t('Skill name: {0}', name),
    t('Who it is for and what it fixes: {0}', brief.who || t('not said — choose the sensible reading and say which one.')),
    brief.steps ? t('The steps a person here actually follows:{0}', '\n' + brief.steps)
      : t('The steps were not written down. Ask for them before you write the file — one short question at a time.'),
    '',
    write
      ? t('Write the files into skills/{0} in my workspace, and tell me what you wrote.', name)
      : t('Write nothing on disk. Show the files in your answer.'),
  ].join('\n');
}

// The newest SKILL.md the agent handed over in one chat — or the version the person edited
// here, which wins because it is the one they are about to publish.
function draftOf(chat) {
  if (!chat) return '';
  if (chat.skillText) return chat.skillText;
  return extractLatestAssistantDraft(chat);
}
function latestSkillDraft() {
  const chat = skillChats().slice().sort((a, b) => chatTime(b) - chatTime(a))[0];
  return chat ? draftOf(chat) : '';
}

// What the studio has looked at, so an unread result can be marked in the rail.
function skillSig(chat) {
  const d = draftOf(chat);
  return d ? d.length + ':' + d.slice(-40) : '';
}
function skillHasUnseen() { return skillChats().some((c) => { const s = skillSig(c); return s && s !== c.skillSeen; }); }

function skillState(chat) {
  const d = draftOf(chat);
  if (!d) return { tone: 'idle', label: t('no file yet') };
  const [label, tone] = skillVerdict(lintSkill(d));
  return { tone, label };
}

function openSkillChat(id) {
  const chat = skillChat(id);
  if (!chat) return;
  setCurrentId(chat.id);
  syncChatToolset(chat);   // back to the tools this skill was being written with
  closeModal(els.skillsModal);
  renderConvList();
  renderHistory('force');
  els.input.focus();
}

async function startSkillChat() {
  const who = els.skillWho.value.trim();
  if (!who) {
    els.skillWho.focus();
    return toast(t('Say who the skill is for and what it fixes.'), 'warn');
  }
  const name = skillNameOf(els.skillName.value);
  if (!name) {
    els.skillName.focus();
    return toast(t('Give it a folder-style name: lowercase letters, digits and dashes.'), 'warn');
  }
  if (st.sending) return toast(t('An answer is still being written.'), 'warn');
  const brief = { name, who, steps: els.skillSteps.value.trim(), write: els.skillFiles.checked, toolset: skillToolset };
  // chat.codex is the same switch the code mode uses: the file tools, with backups
  // and the user's access level. Off is written as false, not left unset.
  // The skill agent works in a folder, so it is handed the file tools and the terminal —
  // and nothing of the desktop. That is a tool set, and it can be changed in the chat.
  const chat = { id: uid('c'), title: skillTitle(name), createdAt: Date.now(), messages: [], kind: 'skill', skillBrief: brief, codex: brief.write, toolset: brief.toolset };
  st.chats.unshift(chat);
  setCurrentId(chat.id);
  // Not quiet: a set that needs Full Access asks the same question here as in a chat.
  await setToolset(chat.toolset);
  saveChats(chat.id);
  renderConvList();
  renderHistory('force');
  closeModal(els.skillsModal);
  els.input.value = skillBriefText(brief, name);
  autosize();
  send();
  toast(t('The skill agent is working in its own chat.'));
}

// A follow-up into the same chat: the file grows through the conversation, not through a form.
function sendSkillAsk(text) {
  const ask = String(text || '').trim();
  const chat = skillChat(skillSel);
  if (!chat) return toast(t('Choose a skill first.'), 'warn');
  if (!ask) { els.skillAsk.focus(); return toast(t('Say what to change, or pick one of the asks.'), 'warn'); }
  if (st.sending) return toast(t('An answer is still being written.'), 'warn');
  chat.skillText = els.skillCheck.value; // keep the edited file before the new answer lands
  setCurrentId(chat.id);
  saveChats(chat.id);
  closeModal(els.skillsModal);
  renderConvList();
  renderHistory('force');
  els.input.value = ask;
  autosize();
  send();
}

async function deleteSkill() {
  const chat = skillChat(skillSel);
  if (!chat) return;
  const sure = await ask({
    title: t('Delete this skill?'),
    body: t('The chat and the file you are holding here go away. Files already written in your workspace stay where they are.'),
    yes: t('Delete'), danger: true,
  });
  if (!sure) return;
  deleteChat(chat.id);
  skillSel = '';
  showSkillStart();
  paintSkillList();
  paintSkillStrip();
  toast(t('The skill was deleted.'));
}

/* ---------------- checking a SKILL.md ----------------
 * Deterministic, and deliberately strict about the things that get a package rejected: a
 * missing frontmatter, a name that is not a folder name, a secret, a piped-to-shell command,
 * or a line that talks the reader out of its rules. */

const SKILL_BAD = [
  [/(ghp_[A-Za-z0-9]{6,}|github_pat_[A-Za-z0-9_]{6,}|sk-[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]+)/, t('a token or API key looks pasted in here')],
  [/(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/i, t('a command downloads something and runs it')],
  [/rm\s+-[a-z]*r[a-z]*f\s+\/(?!\S*tmp)/i, t('a command deletes from the root of the disk')],
  [/ignore\s+(all\s+|any\s+)?(previous|prior|above)\s+(instructions|rules)/i, t('a line tries to override the reader’s own instructions')],
  [/do\s+not\s+(tell|inform|mention\s+to)\s+the\s+user/i, t('a line hides something from the user')],
  [/\b(api[_-]?key|password|secret|token)\s*[:=]\s*['"]?[A-Za-z0-9_\-]{8,}/i, t('a credential is written in the open')],
];
const SKILL_WARN = [
  [/\bPOST\b|curl\s+-X\s+POST/i, t('a step sends data out with POST — say what, and to where')],
  [/https?:\/\/[^\s)]+\?[^\s)]*(key|token|sig|auth)=/i, t('a URL carries a credential in its query string')],
];

function lintSkill(src) {
  const text = String(src || '').replace(/^\uFEFF/, '');
  const rows = [];
  const add = (level, label, detail) => rows.push({ level, label, detail: detail || '' });
  if (!text.trim()) return [{ level: 'idle', label: t('Nothing to check yet'), detail: t('Build the skill with Atria, or paste a SKILL.md here.') }];

  const fm = /^\s*---\s*\n([\s\S]*?)\n---\s*(\n|$)/.exec(text);
  add(fm ? 'ok' : 'bad', t('YAML frontmatter'), fm ? '' : t('The file must start with --- , then name: and description: , then --- .'));
  const meta = fm ? fm[1] : text;
  const name = (/^\s*name:\s*(.+)$/m.exec(meta) || [])[1];
  const desc = (/^\s*description:\s*([\s\S]+?)(?=\n\s*\w+\s*:|$)/m.exec(meta) || [])[1];
  const nameClean = String(name || '').trim().replace(/^['"]|['"]$/g, '');
  add(nameClean ? (/^[a-z0-9][a-z0-9-]{2,38}$/.test(nameClean) ? 'ok' : 'warn') : 'bad',
    t('name field'), nameClean ? (/^[a-z0-9][a-z0-9-]{2,38}$/.test(nameClean) ? nameClean : t('use lowercase letters, digits and dashes, like a folder name')) : t('missing'));
  const descClean = String(desc || '').trim().replace(/\s+/g, ' ');
  add(descClean ? (descClean.length >= 24 && descClean.length <= 500 ? 'ok' : 'warn') : 'bad',
    t('description field'), descClean
      ? (descClean.length < 24 ? t('too short to tell an agent when to load this') : descClean.length > 500 ? t('long enough to waste the reader’s context; tighten it') : '')
      : t('missing'));

  const body = fm ? text.slice(fm[0].length) : text;
  const lines = body.split('\n').filter((x) => x.trim()).length;
  add(lines ? (lines <= 500 ? 'ok' : 'warn') : 'warn', t('length of the body'),
    lines > 500 ? t('{0} lines — put the long detail in a references file', num(lines)) : t('{0} lines', num(lines)));
  add(/when to (use|apply)|use this when|use it when/i.test(body) ? 'ok' : 'warn', t('says when to use it'), /when to (use|apply)|use this when|use it when/i.test(body) ? '' : t('an agent decides to load the skill from this line'));
  const steps = (body.match(/^\s*(?:\d+[.)]|-)\s+\S/gm) || []).length;
  add(steps >= 3 ? 'ok' : 'warn', t('steps'), t('{0} step or bullet lines', num(steps)));
  add(/\b(output|deliverable|result format|report)\b/i.test(body) ? 'ok' : 'warn', t('declares an output shape'), '');
  add(/```|example/i.test(body) ? 'ok' : 'warn', t('one worked example'), '');
  add(/edge case|if .*missing|when .*fails/i.test(body) ? 'ok' : 'warn', t('edge cases'), '');
  const refs = [...new Set([...text.matchAll(/(?:references|assets)\/[\w./-]+/g)].map((m) => m[0]))];
  add('info', t('files the skill points at'), refs.length ? refs.join(', ') + ' — ' + t('put them in the zip too') : t('none'));

  // One line each, named for what it is. Two rules over the same words would
  // only make the list harder to read, so a repeat match is folded away.
  const seen = new Set();
  for (const [level, list] of [['bad', SKILL_BAD], ['warn', SKILL_WARN]]) {
    for (const [re, label] of list) {
      const hit = re.exec(text);
      if (!hit || seen.has(hit[0])) continue;
      seen.add(hit[0]);
      add(level, label, clip(hit[0], 70));
    }
  }
  return rows;
}

function skillVerdict(rows) {
  const bad = rows.filter((x) => x.level === 'bad').length;
  const warn = rows.filter((x) => x.level === 'warn').length;
  if (bad) return [t('Not ready yet'), 'bad', t('{0} thing{s} to fix before publishing', num(bad))];
  if (warn) return [t('Publishable, with notes'), 'warn', t('{0} suggestion{s}', num(warn))];
  return [t('Looks ready'), 'ok', t('nothing blocking')];
}

// The findings, written back as an ask. The person does not have to know what is wrong.
function skillFixAsk() {
  const rows = lintSkill(els.skillCheck.value).filter((x) => x.level === 'bad' || x.level === 'warn');
  if (!rows.length) return t('Check the file against what a marketplace scan stops on, and fix whatever it finds.');
  return t('These lines in the file are a problem:{0}\nFix them and show the whole file again.',
    '\n' + rows.map((r) => '- ' + r.label + (r.detail ? ' — ' + r.detail : '')).join('\n'));
}

/* ---------------- the studio ---------------- */

function extractSkill(text) {
  const fences = [...String(text || '').matchAll(/```[a-z]*\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  return fences.find((x) => /^\s*---\s*\n[\s\S]*?\n---/.test(x))
    || fences.find((x) => /^\s*name:\s*\S/m.test(x) && /^\s*description:\s*\S/m.test(x))
    || '';
}

function renderSkillLint() {
  const rows = lintSkill(els.skillCheck.value);
  const [verdict, tone, note] = skillVerdict(rows);
  const empty = rows.length === 1 && rows[0].level === 'idle';
  els.skillVerdict.textContent = empty ? t('Nothing to check yet') : verdict;
  els.skillVerdict.dataset.tone = empty ? 'idle' : tone;
  els.skillVerdictNote.textContent = empty ? '' : note;
  els.skillLint.replaceChildren(...rows.map((r) => h('li.' + r.level, {},
    h('span.dot', { 'aria-hidden': 'true' }),
    h('span.label', { text: r.label }),
    r.detail ? h('span.detail', { text: r.detail }) : null)));
  els.btnSkillCopy.disabled = empty;
  els.btnSkillSave.disabled = empty;
  els.btnSkillSend.disabled = !skillChat(skillSel);
}

function paintSkillList() {
  const list = skillChats().slice().sort((a, b) => chatTime(b) - chatTime(a));
  els.skillList.replaceChildren(...list.map((c) => {
    const state = skillState(c);
    const unread = skillSig(c) && skillSig(c) !== c.skillSeen;
    const count = (c.messages || []).length;
    return h('button.skill-list-item', {
      cls: c.id === skillSel ? 'active' : '',
      onclick: () => selectSkill(c.id),
    }, h('span', { text: skillNameOfChat(c), attrs: { dir: 'ltr' } }),
      h('small', {}, h('i.state.' + state.tone, { text: state.label }),
        ' · ', h('i.meta', { text: unread ? t('new file from Atria') : t('{0} messages', num(count)) })));
  }));
  els.skillNew.classList.toggle('active', !skillSel);
  if (els.sideSkillsFlag) setHidden(els.sideSkillsFlag, !skillHasUnseen());
}

function paintSkillStrip() {
  const chat = currentChat();
  if (!isSkillChat(chat)) return setHidden(els.skillStrip, true);
  setHidden(els.skillStrip, false);
  const name = skillNameOfChat(chat);
  const state = skillState(chat);
  els.skillStripName.textContent = name;
  els.skillStripVerdict.textContent = state.label;
  els.skillStripVerdict.dataset.tone = state.tone;
  els.skillStripNote.textContent = state.tone === 'idle'
    ? t('Atria writes the file here. When it lands, it is checked automatically.')
    : t('Checked here before anything is published.');
  const asks = SKILL_ASKS().concat([[t('Fix what the checker found'), skillFixAsk()]]);
  els.skillStripAsks.replaceChildren(...asks.map(([label, text]) => h('button.ss-ask', {
    type: 'button',
    onclick: () => {
      els.input.value = text;
      autosize();
      els.input.focus();
      toast(t('Ready in the message box — press Send.'));
    },
  }, label)));
}

function selectSkill(id) {
  const chat = skillChat(id);
  if (!chat) return showSkillStart();
  skillSel = chat.id;
  chat.skillSeen = skillSig(chat);
  setHidden(els.skillStart, true);
  setHidden(els.skillDetail, false);
  fillUnlessFocused(els.skillHeadName, skillNameOfChat(chat));
  const count = (chat.messages || []).length;
  els.skillHeadNote.textContent = t('Its own chat · {0} messages · last word {1}', num(count), whenText(chatTime(chat)));
  els.skillCheck.value = draftOf(chat);
  els.skillFileNote.textContent = chat.skillText ? t('Edited here. Sending an ask keeps it.') : t('The last file Atria handed over.');
  // The set of tools the builder runs with, and a click to move to the next one.
  setHidden(els.skillToolset, false);
  els.skillToolset.textContent = t('Tools: {0}', toolsetLabel(chat.toolset));
  els.skillToolset.title = t('Change which tools this skill chat uses');
  // setToolset already writes the choice onto the chat and keeps its name when the switches
  // cannot honour all of it, so the label is read back after the click instead of guessed here.
  els.skillToolset.onclick = async () => {
    await cycleToolset();
    chat.toolset = currentChat().toolset;
    els.skillToolset.textContent = t('Tools: {0}', toolsetLabel(chat.toolset));
  };
  els.skillAsks.replaceChildren(...SKILL_ASKS().map(([label, text]) => h('button.skill-ask', {
    type: 'button',
    onclick: () => { els.skillAsk.value = text; els.skillAsk.focus(); },
  }, label)).concat([h('button.skill-ask.fix', {
    type: 'button',
    onclick: () => { els.skillAsk.value = skillFixAsk(); els.skillAsk.focus(); },
  }, t('Fix what the checker found'))]));
  renderSkillLint();
  paintSkillList();
  saveSkillDraft();
}

function showSkillStart() {
  skillSel = '';
  skillToolset = (currentChat() && currentChat().toolset) || skillToolset || 'files';
  setHidden(els.skillDetail, true);
  setHidden(els.skillStart, false);
  restoreSkillDraft();
  renderSkillLint();
  paintSkillList();
  paintSkillToolsets();
}

// fresh: start a new skill instead of opening the last one (what /skill does).
function openSkillsStudio(fresh) {
  const list = skillChats();
  const open = currentChat();
  const pick = fresh ? null : (isSkillChat(open) ? open : (list.length ? list.sort((a, b) => chatTime(b) - chatTime(a))[0] : null));
  if (pick) selectSkill(pick.id); else showSkillStart();
  openModal(els.skillsModal, { onClose: () => { paintSkillStrip(); paintSkillList(); } });
  els.skillsX.focus();
}

// Called when the conversation is painted and when an answer ends, so a finished file
// shows up here without anyone pressing a button. It is cheap: a chat is only re-read
// when its last message changed.
let skillTick = '';
function syncSkills(force) {
  const chat = currentChat();
  const last = chat && chat.messages.length ? chat.messages[chat.messages.length - 1] : null;
  const mark = (chat && chat.id) + '|' + (chat ? chat.messages.length : 0) + '|' + String((last && last.text) || '').length;
  if (!force && mark === skillTick) return;
  skillTick = mark;
  paintSkillStrip();
  if (!els.skillsModal.classList.contains('hidden') && skillSel === (chat && chat.id)) {
    const found = draftOf(chat);
    if (found && !chat.skillText) { els.skillCheck.value = found; renderSkillLint(); }
  }
  if (els.sideSkillsFlag) setHidden(els.sideSkillsFlag, !skillHasUnseen());
}

/* ---------------- the draft that is not a chat yet ---------------- */

function saveSkillDraft() {
  try {
    localStorage.setItem(LS_SKILL, JSON.stringify({
      sel: skillSel,
      name: els.skillName.value, who: els.skillWho.value, steps: els.skillSteps.value,
      write: els.skillFiles.checked, check: els.skillCheck.value,
    }));
  } catch (e) { /* private mode keeps nothing, and that is fine */ }
}
function restoreSkillDraft() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(LS_SKILL) || 'null'); } catch (e) { d = null; }
  if (!d) return;
  if (d.name) els.skillName.value = d.name;
  if (d.who) els.skillWho.value = d.who;
  if (d.steps) els.skillSteps.value = d.steps;
  if (typeof d.write === 'boolean') els.skillFiles.checked = d.write;
  if (d.check && els.skillCheck && !skillSel) els.skillCheck.value = d.check;
}

function bindSkillStudio() {
  els.skillFiles.checked = els.skillFiles.checked !== false;
  restoreSkillDraft();
  els.btnSkills.onclick = () => openSkillsStudio();
  if (els.chipSkills) els.chipSkills.onclick = () => openSkillsStudio();
  els.btnSkillStudio.onclick = () => openSkillsStudio();
  els.skillAdLink.onclick = () => {
    window.__atria.open_link({ url: AGENSI_URL }).catch((e) => toast(t('Could not open the site: {0}', errText(e)), 'err'));
  };
  els.skillNew.onclick = showSkillStart;
  els.btnSkillMake.onclick = startSkillChat;
  els.btnSkillPreset.onclick = () => {
    els.skillName.value = SKILL_PRESET.name;
    els.skillWho.value = SKILL_PRESET.who;
    els.skillSteps.value = SKILL_PRESET.steps;
    saveSkillDraft();
    toast(t('Filled with the release-check workflow. Change it to yours.'));
  };
  els.btnSkillSend.onclick = () => sendSkillAsk(els.skillAsk.value);
  els.btnSkillChat.onclick = () => openSkillChat(skillSel);
  els.btnSkillDelete.onclick = deleteSkill;
  els.skillHeadName.oninput = () => {
    const chat = skillChat(skillSel);
    if (!chat) return;
    const name = skillNameOf(els.skillHeadName.value);
    chat.skillBrief = Object.assign({}, chat.skillBrief, { name: name || (chat.skillBrief || {}).name });
    if (name) chat.title = skillTitle(name);
    saveChats(chat.id);
    renderConvList();
    paintSkillList();
  };
  els.btnSkillFromChat.onclick = () => {
    const chat = skillChat(skillSel);
    const found = chat ? extractLatestAssistantDraft(chat) : latestSkillDraft();
    if (!found) { toast(t('No skill file in this chat yet. Ask Atria to build it first.'), 'warn'); return; }
    els.skillCheck.value = found;
    chat.skillText = '';
    renderSkillLint();
    paintSkillStrip();
    toast(t('Pulled the last SKILL.md out of the chat.'));
  };
  els.btnSkillClear.onclick = () => {
    els.skillCheck.value = '';
    const chat = skillChat(skillSel);
    if (chat) chat.skillText = '';
    renderSkillLint();
    saveSkillDraft();
  };
  els.btnSkillCopy.onclick = async () => {
    if (await copyText(els.skillCheck.value)) toast(t('The file is on the clipboard.'));
    else toast(t('Could not copy the file.'), 'err');
  };
  els.btnSkillSave.onclick = async () => {
    // The file is always named SKILL.md: a marketplace looks for exactly that.
    try {
      const where = await window.__atria.invoke('code_save', { text: els.skillCheck.value, suggestedName: 'SKILL.md' });
      if (where) toast(t('Saved: {0}', where));
    } catch (e) { toast(t('The file was not saved: {0}', errText(e)), 'err'); }
    saveSkillDraft();
  };
  for (const x of [els.skillCheck, els.skillName, els.skillWho, els.skillSteps]) {
    x.oninput = () => {
      saveSkillDraft();
      if (x === els.skillCheck) {
        const chat = skillChat(skillSel);
        if (chat) chat.skillText = els.skillCheck.value;
        renderSkillLint();
        paintSkillList();
      }
    };
  }
  els.skillAsk.oninput = saveSkillDraft;
  els.skillFiles.onchange = () => {
    // The switch and the sets say the same thing in two words; the last click wins.
    if (skillWritesFiles(skillToolset) !== els.skillFiles.checked) skillToolset = els.skillFiles.checked ? 'files' : 'plain';
    paintSkillToolsets();
    saveSkillDraft();
  };
  showSkillStart();
  paintSkillStrip();
}

// The draft inside one chat, ignoring anything edited in the studio.
function extractLatestAssistantDraft(chat) {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i];
    if (m.role !== 'ai' && m.role !== 'assistant') continue;
    const found = extractSkill(m.text || m.plain || '');
    if (found) return found;
  }
  return '';
}
