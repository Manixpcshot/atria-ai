/* Atria UI · the terminal: coloured output, and the workbench tab where the
 * user types commands. Commands the user types run at once and are never shown
 * to the model unless the user sends them. */
'use strict';

/* ---------------- output with its colours ---------------- */

const TERM_COLOURS = ['', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', ''];
// One escape sequence changes the running style.
function applySgr(style, codes) {
  const list = codes.split(';').map(Number);
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!c) { style.colour = style.rgb = ''; style.bold = style.dim = style.line = false; }
    else if (c === 1) style.bold = true;
    else if (c === 2) style.dim = true;
    else if (c === 4) style.line = true;
    else if (c === 22) style.bold = style.dim = false;
    else if (c === 24) style.line = false;
    else if (c >= 30 && c <= 37) { style.colour = TERM_COLOURS[c - 30]; style.rgb = ''; }
    else if (c === 39) style.colour = style.rgb = '';
    else if (c === 90) { style.colour = 'grey'; style.rgb = ''; }
    else if (c > 90 && c <= 97) { style.colour = TERM_COLOURS[c - 90]; style.rgb = ''; }
    else if (c === 38 || c === 48) {
      const rgb = list[i + 1] === 5 ? paletteRgb(list[i + 2]) : list.slice(i + 2, i + 5);
      i += list[i + 1] === 5 ? 2 : 4;
      // A colour made for white paper would be unreadable here. Backgrounds are left out.
      if (c === 38) { style.colour = ''; style.rgb = rgb.length === 3 && rgb[0] * .3 + rgb[1] * .59 + rgb[2] * .11 > 95 ? 'rgb(' + rgb.map((v) => v | 0).join(' ') + ')' : ''; }
    }
  }
}
// The 256 colour table: 16 named ones, a cube of 6 x 6 x 6, 24 greys.
function paletteRgb(n) {
  if (n < 16) return [[], [240, 113, 120], [98, 211, 168], [242, 184, 102], [130, 160, 255], [199, 146, 234], [100, 200, 220], []][n % 8];
  if (n > 231) return Array(3).fill((n - 232) * 10 + 8);
  const step = (v) => (v ? v * 40 + 55 : 0);
  return [step(Math.floor((n - 16) / 36)), step(Math.floor((n - 16) / 6) % 6), step((n - 16) % 6)];
}
// Programs print no colours into a pipe unless asked, so a plain result gets
// the ones that help reading: what failed, what is a warning, what passed.
const TERM_TONES = [
  ['red', /^\s*(?:error\b|fatal\b|npm err!|npm error|traceback\b|exception\b|FAIL(?:ED)?\b|[×✗✘✖]|thread '.*' panicked|AssertionError\b)/i],
  ['yellow', /^\s*(?:warn(?:ing)?\b|⚠)/i],
  ['green', /^\s*(?:✓|✔|√|PASS(?:ED)?\b)/i],
];
const TERM_LINK = /https?:\/\/[^\s"'<>`\u001b]+/g;
const SGR = /\u001b\[([\d;]*)m/;
// Fills a <pre> with terminal text. The text itself is what cleanTerminal() gives,
// without empty lines around it.
function paintTerminal(node, text) {
  const kept = cleanTerminal(text, true);
  const plain = !SGR.test(kept);
  const style = { colour: '', rgb: '', bold: false, dim: false, line: false };
  const parts = kept.split(/\u001b\[([\d;]*)m/);
  const runs = [];
  parts.forEach((part, i) => {
    if (i % 2) { applySgr(style, part); return; }
    if (!part) return;
    if (!plain) { runs.push({ text: part, ...style }); return; }
    for (const line of part.split(/(?<=\n)/)) runs.push({ text: line, colour: (TERM_TONES.find(([, re]) => re.test(line)) || [''])[0] });
  });
  while (runs.length && !runs[0].text.trim()) runs.shift();
  while (runs.length && !(runs[runs.length - 1].text = runs[runs.length - 1].text.trimEnd())) runs.pop();
  if (runs.length) runs[0].text = runs[0].text.replace(/^(?:[ \t]*\n)+/, '');
  const box = document.createDocumentFragment();
  let open = null, key = '';
  for (const run of runs) {
    const cls = [run.colour && 'tc-' + run.colour, run.bold && 'tc-bold', run.dim && 'tc-dim', run.line && 'tc-line'].filter(Boolean).join(' ');
    const now = cls + '|' + (run.rgb || '');
    if (!open || now !== key) {
      key = now;
      open = now === '|' ? box : box.appendChild(h('span', { cls }));
      if (run.rgb) open.style.color = run.rgb;
    }
    let at = 0;
    for (const m of run.text.matchAll(TERM_LINK)) {
      const url = m[0].replace(/[.,;:!?)\]}]+$/, '');
      open.append(run.text.slice(at, m.index), h('a.term-link', { text: url, href: url }));
      at = m.index + url.length;
    }
    open.append(run.text.slice(at));
  }
  node.replaceChildren(box);
  return node.textContent;
}

/* ---------------- the terminal of the workbench ---------------- */

const TERM_HISTORY = 100;
const TERM_SHARE = 4000; // characters of output that go into a message to Atria
const term = {
  el: null, log: null, line: null, input: null, where: null,
  root: null,        // the project the folder below belongs to
  cwd: '',           // '' is the project folder itself
  blocks: new Map(), // process id -> what is on screen for it
  hidden: new Set(), // cleared from the screen
  history: [], at: 0, draft: '',
  busy: false,
};

function buildTerm() {
  term.log = h('div.term-log', { attrs: { dir: 'ltr', role: 'log', 'aria-label': t('Terminal') } });
  term.where = h('bdi.term-where', { attrs: { dir: 'ltr' } });
  term.input = h('input.term-input', { type: 'text', autocomplete: 'off', placeholder: t('Type a command'), attrs: { spellcheck: 'false', dir: 'ltr', autocapitalize: 'off', 'aria-label': t('Command for the terminal') }, onkeydown: onTermKey });
  term.line = h('div.term-line', { attrs: { dir: 'ltr' }, onmousedown: (e) => { if (e.target !== term.input) { e.preventDefault(); term.input.focus(); } } },
    h('span.term-mark', { text: '❯', attrs: { 'aria-hidden': 'true' } }), term.input,
    iconButton('clear', t('Clear the terminal (Ctrl+L)'), clearTerm, 'term-clear'),
    h('button.icon-btn.term-run', { title: t('Run (Enter)'), attrs: { 'aria-label': t('Run the command') }, onclick: () => runTyped() }, iconEl('play')));
  term.el = h('div.term', null, term.log, h('div.term-foot', null, term.where, term.line));
}
function termFolder() { return term.cwd || (bench.info && bench.info.root) || bench.key || ''; }
// The folder the next command starts in, seen from the project.
function paintTermFolder() {
  const root = (bench.info && bench.info.root) || bench.key || '';
  const full = termFolder();
  const base = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
  const inside = root && full !== root && full.toLowerCase().startsWith(root.toLowerCase()) && /[\\/]/.test(full[root.length] || '');
  term.where.textContent = full ? (inside ? base(root) + full.slice(root.length).replace(/\\/g, '/') : full === root ? base(root) : full) : t('Atria workspace');
  term.where.title = full;
}
function termBottom() { return term.log.scrollHeight - term.log.scrollTop - term.log.clientHeight < 40; }

// A line that is no process: a change of folder, or what went wrong.
function termNote(command, text, bad) {
  term.log.appendChild(h('div.tb.note', { cls: bad ? 'bad' : '' },
    h('div.tb-head', null, h('span.term-mark', { text: '❯' }), h('bdi.tb-cmd', { text: command, attrs: { dir: 'ltr' } })),
    h('div.tb-note', { text, attrs: { dir: 'auto' } })));
  term.log.scrollTop = term.log.scrollHeight;
}
function termBlock(p) {
  const block = { id: p.id, open: p.mine, output: '', reads: 0, typing: false, stopped: false, asks: true, asked: false, painted: null, p };
  const copy = iconButton('copy', t('Copy output'), (e) => copyWithFeedback(e.currentTarget, cleanTerminal(block.output).trim()), 'tb-copy act-copy');
  copy.appendChild(iconEl('check', 'done-ic'));
  block.stop = h('button.btn.tiny', { text: t('Stop'), onclick: async () => {
    block.stop.disabled = true;
    try { await window.__atria.code_process_stop({ id: p.id }); block.stopped = true; } catch (e) { toast(t('Not stopped: {0}', errText(e)), 'err'); }
    block.stop.disabled = false;
    readTerm();
  } });
  block.type = iconButton('edit', t('Type to this command'), () => { block.typing = true; paintBlock(block); block.answer.focus(); });
  block.again = iconButton('retry', t('Run again'), () => runCommand(p.command, p.cwd));
  block.ask = iconButton('ask', t('Ask Atria about this'), () => askAbout(block));
  block.state = h('span.tb-state');
  block.out = h('pre.proc-out', { data: { id: p.id }, attrs: { dir: 'ltr' } });
  block.answer = h('input.term-input', { type: 'text', autocomplete: 'off', placeholder: t('Your answer'), attrs: { spellcheck: 'false', dir: 'ltr', 'aria-label': t('Answer to the running command') }, onkeydown: (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); answerCommand(block, e.target.value); }
    else if (e.ctrlKey && e.code === 'KeyD') { e.preventDefault(); answerCommand(block, null); }
    else if (e.ctrlKey && e.code === 'KeyC' && !hasSelection(e.target)) { e.preventDefault(); block.stop.click(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); term.input.focus(); }
  } });
  block.reply = h('div.tb-answer', { attrs: { dir: 'ltr' } }, h('span.term-mark', { text: '›' }), block.answer);
  block.head = h('button.tb-head.bench-row', { title: p.command + '\n' + p.cwd, onclick: () => { block.open = !block.open; paintBlock(block); readTerm(); } },
    h('i.proc-dot'), h('bdi.tb-cmd', { text: p.mine ? p.command : p.name, attrs: { dir: 'ltr' } }), p.mine ? null : h('span.tb-by', { text: t('Atria') }), block.state);
  block.el = h('div.proc.tb', { data: { id: p.id } }, h('div.tb-top', null, block.head, h('div.tb-acts', null, block.stop, block.type, block.again, block.ask, copy)), block.out, block.reply);
  block.copy = copy;
  return block;
}
function hasSelection(input) { return input.selectionStart !== input.selectionEnd; }
// A question leaves the cursor at the end of its own line.
function waitsForAnswer(block) { return block.p.running && block.p.mine && !!block.output && !/[\r\n]$/.test(block.output) && !/\d%|\r[^\n]*$/.test(block.output.slice(-80)); }
function paintBlock(block) {
  const { p } = block;
  const failed = !p.running && !!p.exit && !block.stopped;
  block.el.className = 'proc tb' + (p.running ? ' running' : failed ? ' bad' : '') + (block.open ? ' open' : '');
  block.head.setAttribute('aria-expanded', String(block.open));
  const since = Date.now() / 1000 - p.started_at;
  block.state.title = p.running ? t('Running') : '';
  block.state.textContent = p.running ? (since < 60 ? t('Running') : since < 3600 ? tookText(Math.floor(since / 60) * 60000) : agoText(p.started_at * 1000))
    : p.exit === null || block.stopped ? t('Stopped') : p.exit ? t('Exit code {0}', num(p.exit)) : t('Done');
  setHidden(block.stop, !p.running);
  setHidden(block.again, p.running || !p.mine);
  setHidden(block.ask, p.running && !block.output);
  setHidden(block.copy, !block.output);
  const asks = block.open && p.running && (waitsForAnswer(block) || block.typing);
  setHidden(block.type, !p.running || !p.mine || !block.open || asks);
  setHidden(block.out, !block.open);
  if (block.open && block.painted !== block.output + p.running) {
    block.painted = block.output + p.running;
    const near = block.out.scrollHeight - block.out.scrollTop - block.out.clientHeight < 40;
    const from = block.out.scrollTop;
    if (!paintTerminal(block.out, block.output)) block.out.textContent = p.running ? t('Nothing printed yet.') : t('No output');
    block.out.scrollTop = near ? block.out.scrollHeight : from;
  }
  if (asks === block.asks) return;
  block.asks = asks;
  setHidden(block.reply, !asks);
  if (asks && document.activeElement === term.input && !term.input.value) block.answer.focus();
  else if (!asks && document.activeElement === document.body && block.asked) term.input.focus();
  block.asked = asks || block.asked;
}
// Brings the screen in line with the engine's list of processes.
function paintTerm() {
  if (!term.el) buildTerm();
  if (term.root !== bench.key) { term.root = bench.key; term.cwd = ''; }
  paintTermFolder();
  const down = termBottom();
  const known = new Set(bench.procs.map((p) => p.id));
  for (const [id, block] of term.blocks) if (!known.has(id)) { block.el.remove(); term.blocks.delete(id); }
  for (const p of bench.procs) {
    if (term.hidden.has(p.id)) continue;
    let block = term.blocks.get(p.id);
    if (!block) { block = termBlock(p); term.blocks.set(p.id, block); term.log.appendChild(block.el); }
    if (block.p.running && !p.running) block.reads = 0;
    block.p = p;
    paintBlock(block);
  }
  let empty = term.log.querySelector('.term-empty');
  const blank = term.log.childElementCount - (empty ? 1 : 0) === 0;
  if (blank && !empty) {
    empty = term.log.appendChild(h('div.term-empty', { attrs: { dir: LANG === 'fa' ? 'rtl' : 'ltr' } }, iconEl('terminal'), h('b', { text: t('Your terminal') }),
      h('p', { text: t('Commands you type run in the project folder. Servers that Atria starts appear here too, with their output and a stop button.') }),
      h('p.term-keys', null, ...[['↑', t('Last command')], ['Ctrl+C', t('Stop')], ['Ctrl+L', t('Clear the screen')]].map(([k, text]) => h('span', null, h('kbd', { text: k, attrs: { dir: 'ltr' } }), text)))));
  } else if (!blank && empty) empty.remove();
  if (down) term.log.scrollTop = term.log.scrollHeight;
}
// Reads what is on screen from the engine: the open ones that still run, and
// ended ones until their last lines have arrived.
async function readTerm() {
  try { bench.procs = await window.__atria.code_processes() || []; } catch { return; }
  await Promise.all([...term.blocks.values()].map(async (block) => {
    const now = bench.procs.find((p) => p.id === block.id);
    if (!now || !block.open || (!now.running && block.reads >= 2)) return;
    try { block.output = String(await window.__atria.code_process_output({ id: block.id }) || ''); } catch { return; }
    if (!now.running) block.reads += 1;
  }));
  if (benchShown() && bench.tab === 'procs') paintTerm();
  paintTermCount();
}
function termBusy() { return [...term.blocks.values()].some((b) => b.open && (b.p.running || b.reads < 2)); }
function runningCount() { return bench.procs.filter((p) => p.running).length; }
function paintTermCount() {
  const tab = els.benchTabs && els.benchTabs.querySelector('[data-tab="procs"]');
  if (!tab) return;
  const old = tab.querySelector('b');
  const n = runningCount();
  if (old) old.remove();
  if (n) tab.appendChild(h('b', { text: num(n) }));
}

/* typing */

async function runCommand(command, cwd) {
  const text = String(command || '').trim();
  if (!text || term.busy) return;
  term.busy = true;
  term.line.classList.add('busy');
  try {
    const step = await window.__atria.terminal_run({ root: bench.key || '', cwd: cwd === undefined ? term.cwd : cwd, command: text });
    if (step.process) {
      bench.procs = [...bench.procs.filter((p) => p.id !== step.process.id), step.process];
      paintTerm();
      term.log.scrollTop = term.log.scrollHeight;
    } else {
      term.cwd = step.cwd === ((bench.info && bench.info.root) || bench.key) ? '' : step.cwd;
      paintTermFolder();
      termNote(text, step.cwd);
      paintTerm();
    }
    setTimeout(() => { readTerm().then(watchProcesses); }, 150);
  } catch (e) {
    termNote(text, errText(e), true);
    paintTerm();
  } finally {
    term.busy = false;
    term.line.classList.remove('busy');
  }
}
function runTyped() {
  const text = term.input.value.trim();
  if (!text) { term.input.focus(); return; }
  term.input.value = '';
  term.input.focus();
  if (term.history[term.history.length - 1] !== text) term.history = [...term.history, text].slice(-TERM_HISTORY);
  term.at = term.history.length;
  if (/^(clear|cls)$/i.test(text)) { clearTerm(); return; }
  runCommand(text);
}
async function answerCommand(block, text) {
  block.answer.value = '';
  block.typing = false;
  try { await window.__atria.terminal_answer({ id: block.id, text }); }
  catch (e) { toast(errText(e), 'err'); }
  readTerm().then(watchProcesses);
}
// Ended commands leave the screen; what still runs stays.
function clearTerm() {
  for (const p of bench.procs) if (!p.running) { term.hidden.add(p.id); term.blocks.delete(p.id); }
  term.log.replaceChildren(...[...term.blocks.values()].map((b) => b.el));
  paintTerm();
  term.input.focus();
}
function onTermKey(e) {
  if (e.isComposing) return;
  const ctrl = e.ctrlKey && !e.altKey && !e.shiftKey;
  if (e.key === 'Enter') { e.preventDefault(); runTyped(); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    if (term.at >= term.history.length) term.draft = term.input.value;
    term.at = Math.min(term.history.length, Math.max(0, term.at + (e.key === 'ArrowUp' ? -1 : 1)));
    term.input.value = term.at < term.history.length ? term.history[term.at] : term.draft;
    term.input.setSelectionRange(term.input.value.length, term.input.value.length);
  } else if (ctrl && e.code === 'KeyL') { e.preventDefault(); clearTerm(); }
  else if (ctrl && e.code === 'KeyC' && !hasSelection(term.input) && !String(getSelection())) {
    e.preventDefault();
    const last = [...term.blocks.values()].reverse().find((b) => b.p.running && b.p.mine);
    if (term.input.value) term.input.value = ''; else if (last) last.stop.click();
  } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); els.input.focus(); }
}

/* ways in */

function openTerminal(command) {
  if (!codexOn()) {
    toast(t('The terminal is part of Codex.'), '', { action: { label: t('Switch to Codex'), run: () => { setCodex(true); openTerminal(command); } } });
    return;
  }
  if (!benchShown()) toggleBench(true);
  openBenchTab('procs');
  if (command) term.input.value = command;
  term.input.focus();
}
// Ctrl+` : to the terminal, and from there back to the message.
function toggleTerminal() {
  if (term.el && term.el.contains(document.activeElement)) els.input.focus(); else openTerminal();
}
// The lines of a shell block as one command, without prompts and comments.
function shellLine(source) {
  return source.replace(/\s*\\\n\s*/g, ' ').split('\n').map((l) => l.trim().replace(/^[$>]\s+/, '')).filter((l) => l && !/^(#|rem\b|::)/i.test(l)).join(' && ');
}
// Puts a command and what it printed into the message box; the user sends it.
function askAbout(block) {
  const out = cleanTerminal(block.output).trim();
  const tail = out.length > TERM_SHARE ? '…' + out.slice(-TERM_SHARE) : out;
  const ask = block.p.running || !block.p.exit ? t('Explain what this command printed:') : t('This command failed. Find the cause and fix it:');
  const text = ask + '\n```console\n$ ' + block.p.command + '\n' + tail + '\n```\n';
  els.input.value = els.input.value.trim() ? els.input.value.trimEnd() + '\n\n' + text : text;
  autosize();
  els.input.focus();
  els.input.setSelectionRange(els.input.value.length, els.input.value.length);
}
