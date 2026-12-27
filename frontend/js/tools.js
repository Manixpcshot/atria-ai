/* Atria UI · tool cards: what the assistant did, and the review of anything
 * that needs the user's approval (file edits, commands, GitHub changes, links) */
'use strict';

const TOOL_META = {
  calculator: [t('Calculator'), 'calc'],
  current_time: [t('Time and date'), 'clock'],
  remember: [t('Save to memory'), 'save'],
  recall: [t('Search memory'), 'memory'],
  list_files: [t('List files'), 'folder'],
  read_file: [t('Read file'), 'file'],
  write_file: [t('Write file'), 'edit'],
  edit_file: [t('Edit file'), 'edit'],
  extract_text: [t('Extract text from file'), 'file'],
  run_command: [t('Run command'), 'terminal'],
  run_code: [t('Run code'), 'terminal'],
  bash: [t('Run command'), 'terminal'],
  start_process: [t('Run in background'), 'terminal'],
  process_output: [t('Process output'), 'terminal'],
  stop_process: [t('Stop process'), 'stop'],
  search_files: [t('Search code'), 'search'],
  find_files: [t('Find a file'), 'folder'],
  git_changes: [t('Git changes'), 'branch'],
  update_plan: [t('Plan'), 'plan'],
  system_info: [t('System info'), 'system'],
  list_apps: [t('List apps'), 'list'],
  open_app: [t('Open app'), 'open'],
  open_path: [t('Open file or folder'), 'open'],
  list_windows: [t('List windows'), 'windows'],
  window_action: [t('Switch window'), 'windows'],
  clipboard: [t('Clipboard'), 'paste'],
  media_control: [t('Media keys'), 'speaker'],
  screenshot: [t('Screenshot'), 'camera'],
  open_windows_settings: [t('Open Windows settings'), 'system'],
  web_search: [t('Web search'), 'search'],
  multi_search: [t('Several web searches'), 'search'],
  open_web_page: [t('Read web page'), 'globe'],
  open_url: [t('Open in browser'), 'globe'],
  download_web_file: [t('Download web file'), 'download'],
  pinterest_tag_images: [t('Download Pinterest images'), 'download'],
  github_search: [t('Search GitHub'), 'branch'],
  github_get_repository: [t('GitHub repository info'), 'branch'],
  github_list_issues: [t('List GitHub issues'), 'branch'],
  github_list_pull_requests: [t('List pull requests'), 'branch'],
  github_read_file: [t('Read GitHub file'), 'branch'],
  github_propose_change: [t('Draft GitHub change'), 'branch'],
};
const COMPUTER_TOOLS = ['system_info', 'list_apps', 'open_app', 'open_path', 'list_windows', 'window_action', 'clipboard',
  'media_control', 'screenshot', 'open_windows_settings'];
// What an action or a filter of a tool is called.
const TOOL_WORDS = {
  read: t('Read'), write: t('Copy text'),
  focus: t('Bring to front'), minimize: t('Minimize'), maximize: t('Maximize'), restore: t('Restore size'),
  play_pause: t('Play or pause'), next: t('Next track'), previous: t('Previous track'), stop: t('Stop'),
  mute: t('Mute'), volume_up: t('Louder'), volume_down: t('Quieter'), set_volume: t('Volume'),
  day: t('last day'), week: t('last week'), month: t('last month'), year: t('last year'),
};
function toolWord(key) { return Object.hasOwn(TOOL_WORDS, key) ? TOOL_WORDS[key] : ''; }
function isMcpTool(name) { return String(name || '').startsWith('mcp__'); }
// Saved chats carry the title of their time; a known tool is named in the language of now.
function toolTitle(name, given) { return TOOL_META[name] ? toolLabel(name) : given || toolLabel(name); }
function toolLabel(name) { return isMcpTool(name) ? t('MCP tool') : (TOOL_META[name] || [t('Tool')])[0]; }
function toolIcon(name) { return isMcpTool(name) ? 'conn' : (TOOL_META[name] || ['', 'tool'])[1]; }

// The one thing worth reading about a call: the command, path, query or link.
function toolDesc(name, input) {
  const v = (k) => (input && input[k] !== undefined && input[k] !== null ? String(input[k]) : '');
  switch (name) {
    case 'start_process':
    case 'run_command': return v('command');
    case 'run_code': return (v('lang') ? v('lang') + ': ' : '') + clip(v('code').trim().split('\n')[0], 120);
    case 'multi_search':
    case 'web_search': return [Array.isArray(input && input.queries) ? input.queries.join(' + ') : v('query'), v('site'), toolWord(v('recency'))].filter(Boolean).join(' · ');
    case 'recall': return v('query');
    case 'open_web_page': return v('url') + (v('find') ? ' · ' + t('look for “{0}”', v('find')) : Number(v('start')) ? ' · ' + t('from character {0}', num(v('start'))) : '');
    case 'open_url': return v('url');
    case 'download_web_file': return v('url') || v('path');
    case 'search_files': return v('query') + (v('glob') || v('path') ? ' · ' + [v('path'), v('glob')].filter(Boolean).join('/') : '');
    case 'find_files': return v('pattern') || v('path') || t('Whole project');
    case 'git_changes': return v('path');
    case 'process_output':
    case 'stop_process': return v('id');
    case 'update_plan': return planSummary(planSteps(input));
    case 'read_file': return v('path') + (v('offset') ? t(' · from line {0}', num(v('offset'))) : '');
    case 'extract_text':
    case 'write_file':
    case 'edit_file': return v('path');
    case 'list_files': return v('path') || t('Workspace');
    case 'calculator': return v('expression');
    case 'remember': return v('title') || v('text') || v('content');
    case 'open_windows_settings': return v('area');
    case 'open_app': return v('name');
    case 'list_apps': return v('search');
    case 'open_path': return v('path');
    case 'clipboard': case 'window_action': return toolWord(v('action'));
    case 'media_control': return toolWord(v('action')) + (v('action') === 'set_volume' && v('level') ? ' ' + num(v('level')) + '%' : '');
    case 'screenshot': return input && input.all_screens ? t('All screens') : '';
    case 'current_time': case 'list_windows':
    case 'system_info': return '';
    default: {
      const first = input && typeof input === 'object'
        ? Object.values(input).find((x) => typeof x === 'string' && x && x.length <= 200) || '' : '';
      if (isMcpTool(name)) return String(name).split('__').slice(1).join(' / ') + (first ? ' · ' + first : '');
      return first;
    }
  }
}
function fmtInput(input, name) {
  let s;
  try { s = JSON.stringify(input ?? {}, null, 2); } catch { s = String(input); }
  // A GitHub change is approved from this text, so it must be complete.
  const limit = name === 'github_propose_change' ? 36000 : name === 'update_plan' ? 14000 : 4000;
  return s.length > limit ? t('{0}\n… ({1} characters; the preview is incomplete)', s.slice(0, limit), num(s.length)) : s;
}
// Long output is cut before it is saved, but never its markers: the one that
// allows undoing an automatic edit comes last.
function clipOutput(name, output) {
  const text = String(output || '');
  const limit = name === 'github_propose_change' ? 36000 : 12000;
  if (text.length <= limit) return text;
  const lost = reviewKind(name) ? (text.slice(limit).match(MARKERS) || []) : [];
  return text.slice(0, limit) + '\n…' + (lost.length ? '\n' + lost.join('\n') : '');
}

/* ---------------- what a finished call says ---------------- */

const COMMAND_TOOLS = ['run_command', 'run_code', 'bash'];
// Up to 0.32 the engine wrote these lines in Persian; saved chats still have them.
const COMMAND_REPORT = /(?:Exit code|کد خروجی): (-?\d+)(?:\n(?:Folder|پوشهٔ اجرا): ([^\n]*))?\n(?:Output|خروجی):\n?([\s\S]*)$/;
const EXIT_LINE = /(?:Exit code|کد خروجی): (-?\d+)/;
// The engine's report of a command: its exit code, folder and output.
function commandResult(name, output) {
  if (!COMMAND_TOOLS.includes(name)) return null;
  const m = COMMAND_REPORT.exec(String(output || ''));
  return m ? { exit: Number(m[1]), cwd: m[2] || '', text: m[3] } : null;
}
// Terminal text as it looks at the end: without colour codes, and with only the
// last state of a line that was redrawn (progress bars).
// last state of a line that was redrawn (progress bars). `colours` keeps the
// colour codes for paintTerminal().
const COLOUR_CODE = /\u001b\[[\d;]*m/g;
function cleanTerminal(text, colours) {
  const lastState = (line) => {
    const states = line.split('\r');
    let i = states.length - 1;
    while (i > 0 && !states[i].replace(COLOUR_CODE, '')) i--;
    return colours ? (states.slice(0, i).join('').match(COLOUR_CODE) || []).join('') + states.slice(i).join('') : states[i];
  };
  return String(text || '').replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|[()][A-Z0-9]|[=>78cDEHM])/g, (code) => (colours && /^\u001b\[[\d;]*m$/.test(code) ? code : ''))
    .replace(/\r\n/g, '\n').split('\n').map((line) => (line.includes('\r') ? lastState(line) : line)).join('\n');
}
const REJECTED = '[ATRIA_REJECTED]';
function wasRejected(item) { return item.state === 'rejected' || String(item.out || '').startsWith(REJECTED); }
function stepFailed(item) {
  if (item.k !== 'p' || wasRejected(item)) return false;
  const run = commandResult(item.name, item.out);
  return item.ok === false || !!(run && run.exit);
}
// Lines added and removed by an edit: { added, removed }, or null.
function diffStat(output) {
  const raw = String(output || '');
  const m = /\[ATRIA_DIFF_STAT:(\d+)-(\d+)\]/.exec(raw);
  if (m) return { added: Number(m[1]), removed: Number(m[2]) };
  const at = raw.indexOf(DIFF_HEAD);
  if (at < 0) return null;
  const lines = raw.slice(at + DIFF_HEAD.length).split('\n');
  return { added: lines.filter((x) => x[0] === '+').length, removed: lines.filter((x) => x[0] === '-').length };
}
function statEl(stat) {
  return h('span.diff-stat', { attrs: { dir: 'ltr' } },
    stat && stat.added ? h('b.st-add', { text: '+' + stat.added }) : null,
    stat && stat.removed ? h('b.st-del', { text: '−' + stat.removed }) : null);
}

/* ---------------- the plan ---------------- */

function planSteps(input) {
  return (Array.isArray(input && input.steps) ? input.steps : []).filter((x) => x && x.title)
    .map((x) => ({ title: String(x.title), status: ['active', 'done'].includes(x.status) ? x.status : 'pending' }));
}
function planSummary(steps) {
  if (!steps.length) return '';
  const now = steps.find((x) => x.status === 'active');
  return t('{0} of {1}{2}', num(steps.filter((x) => x.status === 'done').length), num(steps.length), now ? ' · ' + now.title : '');
}
const PLAN_STATE = { done: t('Done'), active: t('In progress'), pending: t('To do') };
function planEl(steps) {
  return h('ol.plan', null, steps.map((x) => h('li.plan-step', { cls: x.status, title: PLAN_STATE[x.status] },
    h('i.plan-dot', null, x.status === 'done' ? iconEl('check') : null), h('span', { text: x.title, attrs: { dir: 'auto' } }))));
}

function planCardEl(steps) {
  return h('div.plan-card', null, h('div.plan-head', null, iconEl('plan'), h('b', { text: toolLabel('update_plan') }),
    h('span', { text: t('{0} of {1}', num(steps.filter((x) => x.status === 'done').length), num(steps.length)) })), planEl(steps));
}

/* ---------------- the card ---------------- */

// A line that says what was done. It opens to the command, the diff or the
// output. `item` is the same object that is saved with the answer.
function toolCardEl(item, pending) {
  const toggle = () => { fold(card.querySelector('.tool-io'), () => card.classList.toggle('open')); card._touched = true; };
  const card = h('div.tool-card', { cls: pending ? 'pending' : '', data: { tool: item.name || '' } },
    h('button.tool-head', { onclick: toggle },
      iconEl(toolIcon(item.name), 'tool-ic'),
      h('span.tool-label', { text: toolTitle(item.name, item.title) }),
      h('span.tool-desc', { attrs: { dir: 'auto' } }),
      h('span.tool-stat'),
      h('span.tool-state'),
      iconEl('chev', 'chev')),
    // Only the terminal design shows these two: the result in words, and the end
    // of what a command printed.
    h('div.tool-sum', { attrs: { dir: 'auto' }, onclick: toggle }),
    h('pre.tool-tail.hidden', { attrs: { dir: 'ltr' }, onclick: toggle }),
    h('div.tool-io', { onclick: () => { if (!card.classList.contains('open') && !String(getSelection())) toggle(); } },
      h('pre.tool-in.hidden', { attrs: { dir: 'ltr' } }),
      h('pre.tool-out.hidden', { attrs: { dir: 'auto' } })));
  card._item = item;
  card._t0 = Date.now();
  setToolState(card, pending ? t('Getting ready…') : t('Running…'));
  if (item.in) paintToolInput(card);
  return card;
}
function setToolState(card, text, tone) {
  // The live view paints `base · 0:14` on the card that is still running; this is that base,
  // kept here so a state change replaces it instead of adding to it.
  card._base = text;
  const node = card.querySelector('.tool-state');
  node.textContent = text;
  node.dataset.tone = tone || '';
  setToolSum(card, text, tone);
}
// The input the way a person reads it; null shows the raw arguments.
function inputText(name, input) {
  switch (name) {
    case 'run_command':
    case 'bash':
    case 'start_process': return '$ ' + String(input.command || '') + (input.cwd ? '\n# ' + input.cwd : '');
    case 'run_code': return String(input.code || '');
    case 'write_file': return typeof input.content === 'string' ? input.content : null;
    // For these the line above already says everything.
    case 'read_file': case 'list_files': case 'extract_text': case 'search_files': case 'find_files': case 'git_changes':
    case 'web_search': case 'multi_search': case 'open_web_page': case 'open_url': case 'recall': case 'calculator':
    case 'process_output': case 'stop_process': case 'update_plan': return '';
    case 'clipboard': return String(input.text || '');
    default: return COMPUTER_TOOLS.includes(name) ? '' : null;
  }
}
function paintToolInput(card) {
  const item = card._item;
  let input = null;
  try { input = JSON.parse(item.in); } catch { /* cut or missing */ }
  const own = input && typeof input === 'object' ? inputText(item.name, input) : null;
  const text = own === null ? item.in || '' : own;
  const node = card.querySelector('.tool-in');
  node.textContent = text;
  node.classList.toggle('term', text.startsWith('$ '));
  setHidden(node, !text || text === '{}');
  const line = card.querySelector('.tool-desc');
  line.textContent = item.desc || toolDesc(item.name, input);
  line.title = line.textContent;
}
// The engine's own sentences in the language of the app. What a file, page or
// command holds stays as it is.
function saidByEngine(item, text) {
  return item.ok === false || COMPUTER_TOOLS.includes(item.name) || reviewKind(item.name) === 'edit' ? engineText(text) : text;
}
// The picture of a screenshot, read from disk when the card is opened.
const SHOT = /\[ATRIA_SCREENSHOT:(shot-\d+\.png)\]\s*$/;
function paintShot(card, item) {
  const m = item.name === 'screenshot' && item.ok && SHOT.exec(String(item.out || ''));
  if (!m || card.querySelector('.tool-shot')) return;
  const box = h('button.tool-shot', { title: t('Full size'), onclick: (e) => { e.stopPropagation(); box.classList.toggle('full'); } });
  card.querySelector('.tool-io').appendChild(box);
  const load = () => window.__atria.screenshot_read({ name: m[1] })
    .then((data) => box.appendChild(h('img', { alt: t('Screenshot'), src: 'data:image/png;base64,' + data })))
    .catch((e) => box.replaceWith(h('div.tool-shot-gone', { text: errText(e) })));
  if (typeof IntersectionObserver !== 'function') { load(); return; }
  const seen = new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting)) { seen.disconnect(); load(); } });
  seen.observe(box);
}
function setToolOutput(card, text) {
  const node = card.querySelector('.tool-out');
  node.textContent = text || '';
  setHidden(node, !text);
}
// What a command printed, with its colours and a button that copies it.
function setCommandOutput(card, text) {
  const node = card.querySelector('.tool-out');
  node.dir = 'ltr';
  const shown = paintTerminal(node, text);
  setHidden(node, !shown);
  let copy = card.querySelector('.out-copy');
  if (!copy) {
    copy = iconButton('copy', t('Copy output'), (e) => { e.stopPropagation(); copyWithFeedback(e.currentTarget, node.textContent); }, 'out-copy act-copy');
    copy.appendChild(iconEl('check', 'done-ic'));
    node.after(copy);
  }
  setHidden(copy, !shown);
  return shown;
}
// Shows a finished call. Used for live results and for saved ones.
// These calls name a window by a number; the result knows its title.
function paintWindowName(card, item) {
  const m = item.ok && /^(window_action|screenshot)$/.test(item.name) && / window “([^\n]+)” \(/.exec(String(item.out || ''));
  if (!m) return;
  const action = /"action"\s*:\s*"(\w+)"/.exec(String(item.in || ''));
  const line = card.querySelector('.tool-desc');
  line.textContent = line.title = [action && toolWord(action[1]), m[1]].filter(Boolean).join(' · ');
}
function paintToolResult(card, item) {
  card._item = item;
  card.classList.remove('pending', 'needs-approval');
  if (wasRejected(item) && item.ok === false) { item.state = 'rejected'; item.out = ''; }
  const raw = String(item.out || '');
  const review = pendingReview(item.name, raw);
  const failed = stepFailed(item);
  card.classList.add(failed ? 'failed' : 'done');
  const diffAt = raw.indexOf(DIFF_HEAD);
  const run = commandResult(item.name, raw);
  setToolTail(card, run ? run.text : '');
  if (run) { if (!setCommandOutput(card, run.text)) setToolOutput(card, t('No output')); }
  else setToolOutput(card, saidByEngine(item, stagedText(diffAt >= 0 ? raw.slice(0, diffAt) : raw)));
  paintShot(card, item);
  paintWindowName(card, item);
  if (diffAt >= 0) {
    renderDiff(card, raw);
    setHidden(card.querySelector('.tool-in'), true); // the diff already shows the content
    const stat = card.querySelector('.tool-stat');
    stat.textContent = '';
    stat.appendChild(statEl(diffStat(raw)));
  }
  const took = item.ms >= 2000 ? t(', {0}', tookText(item.ms)) : ''; // “·” beside a Persian digit looks like “۰”
  if (review) paintReview(card, review.kind, review.id);
  else if (item.state) paintDecision(card, item);
  else if (run && run.exit) setToolState(card, t('Exit code {0}{1}', num(run.exit), took), 'bad');
  else if (item.ok === false) setToolState(card, t('Error{0}', took), 'bad');
  else if (item.ok) setToolState(card, t('Done{0}', took), 'ok');
  else setToolState(card, t('Not finished'), '');
  if (!review && !item.state && item.ok !== null) setToolSum(card, resultText(item), failed ? 'bad' : 'ok');
  if (!review && canUndo(item)) paintUndo(card, item);
}

/* ---------------- an action that waits for the user right now ---------------- */

// With “Ask me first” the engine stops at each edit and command until the user
// decides. The card shows what it is about; the buttons are above the composer.
function paintQuestion(card, preview) {
  if (preview) {
    renderDiff(card, preview);
    setHidden(card.querySelector('.tool-in'), true);
    const stat = card.querySelector('.tool-stat');
    stat.textContent = '';
    stat.appendChild(statEl(diffStat(preview)));
  }
  card.classList.remove('pending');
  card.classList.add('needs-approval', 'open');
  setToolState(card, t('Waiting for your permission'), 'warn');
}

/* ---------------- diff ---------------- */

const DIFF_HEAD = '--- current\n+++ proposed\n';
const STAGED_NOTE = /^This edit is staged only and has NOT been applied\.[^\n]*\n?/;
// The card shows the command and its state already; only the folder is new.
const STAGED_COMMAND = /^(?:This command has not run yet|این دستور هنوز اجرا نشده است)\.[^\n]*\n\s*(?:Command|دستور): [\s\S]*\n(?:Folder|پوشهٔ اجرا): ([^\n]*)$/;
function stagedText(output) {
  const text = clearMarkerOutput(output).replace(STAGED_NOTE, '').trim();
  const command = STAGED_COMMAND.exec(text);
  return command ? t('Folder: {0}', command[1]) : text;
}
const DIFF_MAX_LINES = 600;
const DIFF_FIRST_LINES = 13; // what the terminal design shows of a closed card; the same number is in its stylesheet
function renderDiff(card, rawOutput) {
  const at = String(rawOutput || '').indexOf(DIFF_HEAD);
  if (at < 0 || card.querySelector('.diff-lines')) return;
  const lines = String(rawOutput).slice(at + DIFF_HEAD.length)
    .replace(/\n*Edit applied to [^\n]*\n\[ATRIA_BACKUP:[^\]]+\]\s*$/, '') // the engine's note after an automatic edit
    .trimEnd().split('\n');
  const box = h('pre.diff-lines', { attrs: { dir: 'ltr' } });
  addDiffLines(box, lines);
  const io = card.querySelector('.tool-io');
  io.appendChild(box);
  card.classList.add('has-diff');
  if (lines.length > DIFF_FIRST_LINES) io.dataset.more = t('… {0} more line{s}', num(lines.length - DIFF_FIRST_LINES));
}
// Each line carries its number in the file as `data-n`; the text stays as it is,
// so a copied diff is still a diff.
function addDiffLines(box, lines) {
  let before = 0;
  let after = 0;
  for (const line of lines.slice(0, DIFF_MAX_LINES)) {
    const sign = line[0] === undefined ? ' ' : line[0];
    const node = mk('div', { '+': 'dl-add', '-': 'dl-del', ' ': 'dl-ctx' }[sign] || 'dl-head', line);
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) { [before, after] = [Number(hunk[1]), Number(hunk[2])]; node.classList.add('dl-hunk'); }
    else if (after && !node.classList.contains('dl-head')) {
      node.dataset.n = sign === '-' ? before : after;
      if (sign !== '+') before++;
      if (sign !== '-') after++;
    }
    box.appendChild(node);
  }
  if (lines.length > DIFF_MAX_LINES) box.appendChild(h('div.dl-head', { text: t('… {0} more line{s} not shown', num(lines.length - DIFF_MAX_LINES)), attrs: { dir: 'rtl' } }));
}

/* ---------------- approval ---------------- */

// One entry per kind of action the engine only stages. `tools` ties a marker to
// the tool that may produce it, so text read from a file or page cannot fake one.
const REVIEWS = {
  edit: {
    marker: 'PENDING_EDIT', tools: ['write_file', 'edit_file'],
    note: t('The file has not changed yet.'), yes: t('Apply change'), no: t('Reject'), busy: t('Applying…'),
    apply: (id) => window.__atria.file_apply_edit({ id }), reject: (id) => window.__atria.file_reject_edit({ id }),
    applied: t('Applied'), rejected: t('Rejected'), undone: t('Reverted'), failed: t('Not applied'), retry: true,
  },
  command: {
    marker: 'PENDING_COMMAND', tools: ['run_command', 'run_code'],
    note: t('The command has not run yet.'), yes: t('Run'), no: t('Reject'), busy: t('Running…'),
    apply: (id) => window.__atria.command_apply_command({ id }), reject: (id) => window.__atria.command_reject_command({ id }),
    stop: (id) => window.__atria.command_stop_command({ id }),
    applied: t('Ran'), rejected: t('Rejected'), failed: t('Did not run'),
  },
  github: {
    marker: 'PENDING_GITHUB', tools: ['github_propose_change'],
    note: t('Nothing has been sent to GitHub yet.'), yes: t('Send to GitHub'), no: t('Reject'), busy: t('Sending…'),
    apply: (id) => window.__atria.github_apply_action({ id }), reject: (id) => window.__atria.github_reject_action({ id }),
    applied: t('Sent to GitHub'), rejected: t('Rejected'), failed: t('Result unknown'),
  },
  url: {
    marker: 'PENDING_URL', tools: ['open_url'],
    note: t('The browser has not opened yet.'), yes: t('Open'), no: t('Reject'), busy: t('Opening…'),
    apply: (id) => window.__atria.open_pending_url({ id }), reject: (id) => window.__atria.reject_pending_url({ id }),
    applied: t('Opened'), rejected: t('Rejected'), failed: t('Did not open'),
  },
};
const MARKERS = /\[ATRIA_(?:PENDING_EDIT|PENDING_COMMAND|PENDING_GITHUB|PENDING_URL|BACKUP|GITHUB_APPLIED|DIFF_STAT|SCREENSHOT):[A-Za-z0-9_.-]+\]/g;
function clearMarkerOutput(value) { return String(value || '').replace(MARKERS, '').trim(); }
function reviewKind(name) { return Object.keys(REVIEWS).find((k) => REVIEWS[k].tools.includes(name)) || ''; }
function pendingReview(name, output) {
  const kind = reviewKind(name);
  if (!kind) return null;
  const m = new RegExp('\\[ATRIA_' + REVIEWS[kind].marker + ':([A-Za-z0-9_-]+)\\]').exec(String(output || ''));
  return m ? { kind, id: m[1] } : null;
}
function hasPendingApproval(name, output) { return !!pendingReview(name, output); }
function flowNeedsReview(flow) { return (flow || []).some((it) => it.k === 'p' && hasPendingApproval(it.name, it.out)); }

function saveFlowItem(item) {
  const chat = st.chats.find((c) => c.messages.some((m) => (m.flow || []).includes(item)));
  if (chat) saveChats(chat.id); // during a run the item is saved with the answer
}
function reviewBox(card) {
  let box = card.querySelector('.tool-review');
  if (!box) { box = h('div.tool-review', { attrs: { role: 'group', 'aria-label': t('Review') } }); card.appendChild(box); }
  box.innerHTML = '';
  return box;
}
function paintReview(card, kind, id) {
  const spec = REVIEWS[kind];
  const item = card._item;
  card.classList.add('needs-approval', 'open');
  setToolState(card, t('Waiting for your approval'), 'warn');
  const box = reviewBox(card);
  const note = h('span.review-note', { text: spec.note, attrs: { role: 'status' } });
  const yes = h('button.btn.primary.review-yes', { text: spec.yes });
  const no = h('button.btn.review-no', { text: spec.no });
  const lock = (on) => { yes.disabled = on; no.disabled = on; };
  const decide = (state, out) => {
    item.state = state;
    item.out = out;
    saveFlowItem(item);
    paintDecision(card, item);
    if (canUndo(item)) paintUndo(card, item);
  };
  yes.onclick = async () => {
    lock(true);
    note.textContent = spec.busy;
    if (spec.stop) { // a build may take minutes
      no.textContent = t('Stop');
      no.disabled = false;
      no.onclick = () => { no.disabled = true; note.textContent = t('Stopping…'); spec.stop(id).catch(() => {}); };
      no.focus();
    }
    try {
      decide('applied', appliedOutput(kind, item.out, String(await spec.apply(id) || '')));
    } catch (e) {
      const message = errText(e);
      if (spec.retry || /No GitHub token is saved/.test(String((e && e.message) || e))) {
        note.textContent = t('Not done: {0}', message);
        lock(false);
        return;
      }
      // The engine uses a staged action once. A failed one may still have had an
      // effect, so it is never offered for a second click.
      if (kind === 'github') spec.reject(id).catch(() => {});
      decide('failed', (stagedText(item.out) + '\n\n' + message).trim());
      reviewBox(card).appendChild(h('span.review-note', { text: kind === 'github'
        ? t('It is not known whether GitHub received the change. Check the repository and ask Atria for a new draft if needed.')
        : t('To try again, ask Atria for the same thing.') }));
    }
  };
  no.onclick = async () => {
    lock(true);
    try {
      await spec.reject(id);
      decide('rejected', stagedText(item.out));
    } catch (e) { note.textContent = t('Not rejected: {0}', errText(e)); lock(false); }
  };
  box.appendChild(note);
  box.appendChild(no);
  box.appendChild(yes);
}
// What stays in the saved card after an approved action ran.
function appliedOutput(kind, before, result) {
  if (kind === 'command') return result;
  if (kind === 'edit') {
    const backup = /\[ATRIA_BACKUP:[A-Za-z0-9_-]+\]/.exec(result);
    const diffAt = String(before).indexOf(DIFF_HEAD);
    const stat = /\[ATRIA_DIFF_STAT:[0-9-]+\]/.exec(before);
    return (backup ? backup[0] + '\n' : '') + (stat ? stat[0] + '\n' : '') + (diffAt >= 0 ? String(before).slice(diffAt) : stagedText(before));
  }
  return clearMarkerOutput(result) || clearMarkerOutput(before);
}
function paintDecision(card, item) {
  const kind = reviewKind(item.name);
  const spec = REVIEWS[kind] || REVIEWS.edit;
  card.classList.remove('needs-approval');
  card.dataset.state = item.state || '';
  const box = card.querySelector('.tool-review');
  if (box) box.remove();
  const exit = kind === 'command' && item.state === 'applied' ? EXIT_LINE.exec(item.out || '') : null;
  if (exit && exit[1] !== '0') setToolState(card, t('Ran, exit code {0}', num(exit[1])), 'bad');
  else setToolState(card, spec[item.state] || '', { applied: 'ok', failed: 'bad' }[item.state] || '');
  if (String(item.out || '').includes(DIFF_HEAD)) return;
  const run = commandResult(item.name, item.out);
  setToolTail(card, run ? run.text : '');
  if (!run || !setCommandOutput(card, run.text)) setToolOutput(card, run ? t('No output') : clearMarkerOutput(item.out));
}
async function undoEdit(item) {
  const backup = /\[ATRIA_BACKUP:([A-Za-z0-9_-]+)\]/.exec(item.out || '');
  if (!backup) return;
  await window.__atria.file_restore_backup({ id: backup[1] });
  item.state = 'undone';
  item.out = String(item.out).replace(/\[ATRIA_BACKUP:[A-Za-z0-9_-]+\]\n?/, '');
  saveFlowItem(item);
}
function canUndo(item) { return reviewKind(item.name) === 'edit' && /\[ATRIA_BACKUP:/.test(item.out || ''); }
function paintUndo(card, item) {
  const backup = /\[ATRIA_BACKUP:([A-Za-z0-9_-]+)\]/.exec(item.out || '');
  if (!backup) return;
  const box = reviewBox(card);
  const note = h('span.review-note', { text: t('The previous version of the file was kept.'), attrs: { role: 'status' } });
  const undo = h('button.btn.review-undo', { text: t('Restore the previous version'), onclick: async () => {
    undo.disabled = true;
    try {
      await undoEdit(item);
      paintDecision(card, item);
      codeChanged();
    } catch (e) { note.textContent = t('Not reverted: {0}', errText(e)); undo.disabled = false; }
  } });
  box.appendChild(note);
  box.appendChild(undo);
}

// The next message tells the model what became of its earlier actions: it never
// sees the tool calls of a finished answer again, and it cannot know what the
// user decided after it had ended.
const DECISION_MAX = 3000;
const WORK_LOG_MAX = 40;
function decisionsText(flow) {
  const reviews = [];
  const done = [];
  for (const it of flow || []) {
    if (it.k !== 'p' || it.name === 'update_plan') continue;
    const what = `${it.name} ${clip(it.desc || '', 200)}`.trim();
    if (it.state === 'applied') reviews.push(`- approved by the user and executed: ${what}` + (reviewKind(it.name) === 'command' ? '\n' + clip(clearMarkerOutput(it.out), DECISION_MAX) : ''));
    else if (it.state === 'rejected') reviews.push(`- rejected by the user, not executed: ${what}`);
    else if (it.state === 'undone') reviews.push(`- applied, then undone by the user: ${what}`);
    else if (it.state) reviews.push(`- approved, but it failed: ${what}\n` + clip(clearMarkerOutput(it.out).slice(-600), 600));
    else if (it.ok !== null && !hasPendingApproval(it.name, it.out)) {
      const run = commandResult(it.name, it.out);
      done.push(`- ${what}: ${run ? 'exit code ' + run.exit : it.ok ? 'ok' : 'failed'}`);
    }
  }
  const parts = [];
  if (done.length) {
    parts.push('[WORK LOG — tools you used in your previous answer; their output is not repeated here]\n' +
      (done.length > WORK_LOG_MAX ? `… ${done.length - WORK_LOG_MAX} earlier calls\n` : '') + done.slice(-WORK_LOG_MAX).join('\n'));
  }
  if (reviews.length) parts.push('[ACTION REVIEW — outcome of the actions staged in your previous answer]\n' + reviews.join('\n'));
  return parts.join('\n\n');
}
