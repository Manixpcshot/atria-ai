/* Atria UI · Skill Creator.
 * A skill is a markdown file that teaches another agent how to work: SKILL.md with
 * a short frontmatter, then steps. This section takes a brief from a person who
 * knows how to do something, hands it to the agent in a dedicated chat, and then
 * checks the file that came back — the same seven things a marketplace looks at
 * before it lists a skill. */

// A chat made here knows it: it carries the skill rules, and the section can
// find its own result again later.
function isSkillChat(chat) { return !!(chat && chat.kind === 'skill'); }

// The marketplace mentioned in the section. The page keeps no external address of
// its own — the app hands the URL to the system browser when asked.
const AGENSI_URL = 'https://agensi.io';

// A worked brief, so the section is never an empty page.
const SKILL_PRESET = {
  name: 'release-verify',
  who: 'Developers who ship from GitHub Actions and want their agent to stop saying “it is live” before the artifacts were checked.',
  steps: '1. Read the tag run: status and conclusion, not just “it finished”.\n2. Read every job: build platforms and the publish step, one line each.\n3. List the release assets with name and size; compare against what the app needs to update itself.\n4. Check the release is neither a draft nor a prerelease, and note the publish time.\n5. Print a verdict table, and write SHIPPED only when every row is a yes.',
};

/* ---------------- the brief → a chat the agent understands ---------------- */

function skillNameOf(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return /^[a-z0-9][a-z0-9-]{2,38}$/.test(clean) ? clean : '';
}

function skillBriefText() {
  const name = skillNameOf(els.skillName.value) || 'my-skill';
  const who = els.skillWho.value.trim();
  const steps = els.skillSteps.value.trim();
  const write = els.skillFiles.checked;
  return [
    t('Build a skill package from this brief.'),
    '',
    t('Skill name: {0}', name),
    t('Who it is for and what it fixes: {0}', who || t('not said — choose the sensible reading and say which one.')),
    steps ? t('The steps a person here actually follows:{0}', '\n' + steps) : '',
    '',
    write
      ? t('Write the files into skills/{0} in my workspace, and tell me what you wrote.', name)
      : t('Write nothing on disk. Show the files in your answer.'),
  ].filter(Boolean).join('\n');
}

// Opens a chat of its own for one skill, so the brief and the result stay together.
function startSkillChat() {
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
  const chat = { id: uid('c'), title: 'Skill · ' + name, createdAt: Date.now(), messages: [], kind: 'skill' };
  if (els.skillFiles.checked) chat.codex = true; // the file tools, with backups and the user's access level
  st.chats.unshift(chat);
  setCurrentId(chat.id);
  saveChats(chat.id);
  renderConvList();
  renderHistory('force');
  closeModal(els.settingsModal);
  els.input.value = skillBriefText();
  autosize();
  send();
  toast(t('The skill agent is working in its own chat.'));
}

/* ---------------- checking a SKILL.md ----------------
 * Deterministic, and deliberately strict about the things that get a package
 * rejected: a missing frontmatter, a name that is not a folder name, a secret,
 * a piped-to-shell command, or a line that talks the reader out of its rules. */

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
  if (!text.trim()) return [{ level: 'bad', label: t('Nothing to check yet'), detail: t('Paste a SKILL.md, or ask the agent to build one.') }];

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

/* ---------------- pulling the result back out of the chat ---------------- */

function extractSkill(text) {
  const fences = [...String(text || '').matchAll(/```[a-z]*\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  return fences.find((x) => /^\s*---\s*\n[\s\S]*?\n---/.test(x))
    || fences.find((x) => /^\s*name:\s*\S/m.test(x) && /^\s*description:\s*\S/m.test(x))
    || '';
}
// The newest skill chat, and the last SKILL.md the agent handed over.
function latestSkillDraft() {
  const chat = st.chats.find((c) => c.kind === 'skill');
  if (!chat) return '';
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i];
    if (m.role !== 'assistant') continue;
    const found = extractSkill(m.text || m.plain || '');
    if (found) return found;
  }
  return '';
}

function renderSkillLint() {
  const rows = lintSkill(els.skillCheck.value);
  const [verdict, tone, note] = skillVerdict(rows);
  els.skillVerdict.textContent = verdict;
  els.skillVerdict.dataset.tone = tone;
  els.skillVerdictNote.textContent = note;
  els.skillLint.replaceChildren(...rows.map((r) => h('li.' + r.level, {},
    h('span.dot', { 'aria-hidden': 'true' }),
    h('span.label', { text: r.label }),
    r.detail ? h('span.detail', { text: r.detail }) : null)));
  const text = els.skillCheck.value.trim();
  els.btnSkillCopy.disabled = !text;
  els.btnSkillSave.disabled = !text;
}

// The last thing worth checking in the pasted file: does it say who it is for?
function saveSkillDraft() {
  try {
    localStorage.setItem(LS_SKILL, JSON.stringify({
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
  if (d.check) els.skillCheck.value = d.check;
}

function bindSkillStudio() {
  restoreSkillDraft();
  els.skillAdLink.onclick = () => {
    window.__atria.open_link({ url: AGENSI_URL }).catch((e) => toast(t('Could not open the site: {0}', errText(e)), 'err'));
  };
  els.skillFiles.checked = els.skillFiles.checked !== false;
  els.btnSkillMake.onclick = startSkillChat;
  els.btnSkillPreset.onclick = () => {
    els.skillName.value = SKILL_PRESET.name;
    els.skillWho.value = SKILL_PRESET.who;
    els.skillSteps.value = SKILL_PRESET.steps;
    saveSkillDraft();
    toast(t('Filled with the release-check workflow. Change it to yours.'));
  };
  els.btnSkillFromChat.onclick = () => {
    const found = latestSkillDraft();
    if (!found) { toast(t('No skill file in a skill chat yet. Ask the agent to build one first.'), 'warn'); return; }
    els.skillCheck.value = found;
    renderSkillLint();
    saveSkillDraft();
    toast(t('Pulled the last SKILL.md out of the chat.'));
  };
  els.btnSkillClear.onclick = () => { els.skillCheck.value = ''; renderSkillLint(); saveSkillDraft(); };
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
    x.oninput = () => { saveSkillDraft(); if (x === els.skillCheck) renderSkillLint(); };
  }
  els.skillFiles.onchange = saveSkillDraft;
  renderSkillLint();
}
