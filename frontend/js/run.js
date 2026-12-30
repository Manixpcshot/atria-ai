/* Atria UI · one request from send to finish: live view, engine events, outcome */
'use strict';

/* ---------------- live view ---------------- */

// The answer grows in the order things happen: a group of steps, text, the next
// group, more text. `log` holds the same order and is saved with the answer.
//   { k: 't', text }  a thought          { k: 'p', name, in, out, … }  a tool call
//   { k: 'x', text }  a piece of text    { k: 'r', text }              a note
function newRun(chat) {
  return {
    chatId: chat.id,
    startedAt: Date.now(),
    log: [],
    nodes: new Map(),   // log item -> what shows it
    cards: new Map(),   // tool call id -> card
    planIds: new Set(), // calls that only updated the plan
    plan: null,         // the plan of this answer: { item, steps, el }
    group: null,        // the group of steps being filled: { panel, flow, items }
    step: null,         // the thought being written
    part: null,         // the text being written: { item, live, el }
    split: false,       // a tool ran since the last text, so the next text is a new part
    joined: false,      // this round continues a text that hit the output limit
    mark: { log: 0, item: null, length: 0 }, // where the current round started, for retries
    waiting: null,      // the action the user has to allow: { card, answer }
    older: null,        // earlier answers to the same question
    view: liveViewEl(),
    timer: 0,
    beat: Date.now(),     // the last word from the engine; a long silence is worth saying
    calls: new Map(),     // name+input -> how often this run asked for the same thing
  };
}
function liveViewEl() {
  const now = h('span.live-now');
  const clock = h('span.run-time');
  // How much has been done, said while it happens and not afterwards: twelve tool calls in
  // four minutes is heavy work, one tool call in four minutes is a stall.
  const tally = h('span.live-tally hidden', { attrs: { role: 'status' } });
  const wait = h('span.live-wait hidden', { attrs: { role: 'status' } });

  const typing = h('div.typing', { attrs: { role: 'status' } }, h('span.dots', null, mk('i'), mk('i'), mk('i')),
    h('b.live-word', { text: workWord() }), now, clock, tally, wait, h('span.live-esc', { text: t('Esc to stop') }));
  const stack = h('div.stack', null, typing);
  return { wrap: h('div.msg.ai.live', null, aiMark(), stack), stack, typing, now, clock, tally, wait };
}
function setTyping(run, on) { setHidden(run.view.typing, !on); }
// `what` is a command, a path or a query. It has its own direction, so the end
// of a long one is cut and not its first word.
function setNow(run, text, what) {
  run.view.now.replaceChildren(...(text ? [h('span', { text })] : []), ...(what ? [h('bdi', { text: what, title: what, attrs: { dir: 'auto' } })] : []));
}
// Runs a change to the live view and keeps following it only when the reader
// was already at the end.
function live(change) {
  const run = st.run;
  if (!run) return;
  const visible = run.view.wrap.isConnected;
  const stick = visible && nearBottom();
  change(run);
  if (visible) scrollBottom(true, stick);
}
function addNode(run, node) { run.view.stack.insertBefore(node, run.view.typing); }

/* ---------------- groups of steps ---------------- */

function addStep(run, node, item) {
  closePart(run);
  if (!run.group) {
    const panel = runPanelEl();
    panel.classList.add('live');
    panel.querySelector('.run-head').addEventListener('click', () => { panel._touched = true; });
    setPanelOpen(panel, true);
    addNode(run, panel);
    run.group = { panel, flow: panel.querySelector('.flow'), items: [] };
  }
  run.group.flow.appendChild(node);
  if (item) { run.log.push(item); run.group.items.push(item); run.nodes.set(item, node); }
  paintGroup(run.group);
}
function paintGroup(group) {
  if (group) setPanelTitle(group.panel, group.items);
}
// Text follows: the finished group folds into one line, unless the reader
// opened it or something in it still waits for them.
function closeGroup(run) {
  const group = run.group;
  if (!group) return;
  run.group = null;
  run.step = null;
  group.panel.classList.remove('live');
  paintGroup(group);
  if (!group.panel._touched && !flowNeedsReview(group.items)) fold(group.panel.querySelector('.run-body'), () => setPanelOpen(group.panel, false));
}

/* ---------------- text ---------------- */

function closePart(run) {
  if (run.part && run.part.live) { run.part.live.done(); run.part.live = null; run.part.el.classList.remove('streaming'); }
}
function openPart(run, text, before) {
  const box = h('div.stream-answer');
  const el = h('div.bubble.streaming', null, h('div.md', null, box));
  if (before) before.replaceWith(el); else addNode(run, el);
  const part = { el, live: window.md.createLiveStream(box), item: { k: 'x', text: '' } };
  if (text) { part.item.text = text; part.live.push(text); }
  return part;
}
function runText(run) { return run.log.filter((x) => x.k === 'x').map((x) => x.text.trim()).filter(Boolean).join('\n\n'); }

function onText(delta) {
  if (!delta) return;
  live((run) => {
    if (!run.part || !run.part.live || run.split) {
      // Blank lines between two tool calls are not a new piece of text.
      if (!delta.trim()) return;
      closePart(run);
      closeGroup(run);
      run.part = openPart(run);
      run.log.push(run.part.item);
      run.nodes.set(run.part.item, run.part.el);
      run.split = false;
    }
    setTyping(run, false);
    run.step = null;
    run.joined = false;
    run.part.item.text += delta;
    run.part.live.push(delta);
  });
}

/* ---------------- thinking ---------------- */

const STEP_SOFT_LIMIT = 400;
const STEP_MAX_SAVED = 6000;
function onThinking(delta) {
  if (!delta || !st.settings.thinking) return;
  live((run) => {
    // A thought in the middle of a cut sentence does not break it.
    if (run.part && run.joined) return setNow(run, t('Thinking…'));
    if (run.part) run.split = true;
    if (!run.step) {
      if (!delta.trim()) return;
      const item = { k: 't', text: '' };
      const el = thinkStepEl(item);
      addStep(run, el, item);
      run.step = { item, box: el.querySelector('.step-text'), length: 0 };
    }
    const step = run.step;
    step.length += delta.length;
    step.box.textContent += delta;
    if (step.item.text.length < STEP_MAX_SAVED) step.item.text += delta;
    setTyping(run, true);
    setNow(run, pickStepTitle(step.item.text));
    // A long thought becomes several steps, but only at the end of a line.
    if (step.length > STEP_SOFT_LIMIT && delta.includes('\n')) run.step = null;
  });
}
// The latest complete sentence of a thought, short enough for one line.
function pickStepTitle(text) {
  const clean = String(text || '').replace(/[#*`>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return t('Thinking…');
  const parts = clean.split(/(?<=[.!?؟])\s+/);
  const done = parts.filter((x) => /[.!?؟]$/.test(x));
  return clip((done.length ? done[done.length - 1] : parts[0]).trim(), 70);
}

/* ---------------- tools ---------------- */

function cardDone(card) { return card.classList.contains('done') || card.classList.contains('failed'); }
function openCards(run) { return [...run.nodes.values()].filter((n) => n.classList.contains('tool-card') && !cardDone(n)); }
function findCard(run, id) {
  const key = id ? String(id) : '';
  if (key && run.cards.has(key)) return run.cards.get(key);
  return openCards(run).pop() || null;
}
function newToolCard(run, id, name, label) {
  const item = { k: 'p', title: toolTitle(name, label), name: name || '', desc: '', ok: null, in: '', out: '' };
  const card = toolCardEl(item, true);
  if (id) run.cards.set(String(id), card);
  addStep(run, card, item);
  return card;
}
function toolPhase(run) { closePart(run); setTyping(run, true); run.step = null; run.split = true; run.joined = false; }

// The plan is one checklist in the answer that fills up, not a card per update.
function showPlan(run, input) {
  const steps = planSteps(input);
  if (!steps.length) return;
  if (!run.plan) {
    closeGroup(run);
    const item = { k: 'p', title: toolLabel('update_plan'), name: 'update_plan', desc: '', ok: true, in: '', out: '' };
    run.plan = { item, steps, el: h('div') };
    addNode(run, run.plan.el);
    run.log.push(item);
  }
  run.plan.steps = steps;
  run.plan.item.in = fmtInput({ steps }, 'update_plan');
  run.plan.item.desc = planSummary(steps);
  const el = planCardEl(steps);
  run.plan.el.replaceWith(el);
  run.plan.el = el;
  const now = steps.find((x) => x.status === 'active');
  if (now) setNow(run, now.title);
  paintBenchPlan();
}

function onToolPending(id, name) {
  live((run) => {
    toolPhase(run);
    if (name === 'update_plan') { if (id) run.planIds.add(String(id)); return; }
    const known = id ? run.cards.get(String(id)) : null;
    // Some providers use the same ids again in every round.
    if (known && !cardDone(known)) return;
    newToolCard(run, id, name);
    setNow(run, toolLabel(name));
  });
}
function onToolArgs(id, count) {
  live((run) => {
    if (id && run.planIds.has(String(id))) return;
    const card = findCard(run, id);
    if (!card || cardDone(card)) return;
    card._chars = (card._chars || 0) + (Number(count) || 0);
    setToolState(card, t('Writing… {0} characters', fmtN(card._chars)));
  });
}
function onToolStart(id, name, label, input) {
  live((run) => {
    toolPhase(run);
    // The same call over and over is the shape of a stuck agent. Say it on the card, in the
    // same words the engine gives back to the model.
    const key = (name || '') + JSON.stringify(input === undefined ? '' : input);
    const seen = (run.calls.get(key) || 0) + 1;
    run.calls.set(key, seen);
    if (seen > 1 && id) run.repeat = (run.repeat || 0) + 1;
    if (name === 'update_plan') { if (id) run.planIds.add(String(id)); return showPlan(run, input); }
    if (id) run.planIds.delete(String(id));
    let card = findCard(run, id);
    if (!card || cardDone(card)) card = newToolCard(run, id, name, isMcpTool(name) ? label : '');
    else if (id) run.cards.set(String(id), card);
    const item = card._item;
    card.classList.remove('pending');
    item.name = name || item.name;
    item.in = fmtInput(input, name);
    item.desc = clip(toolDesc(name, input), 400);
    card._t0 = Date.now();
    paintToolInput(card);
    if (seen > 1) {
      card.classList.add('again');
      setToolState(card, t('A repeat of an earlier call — the answer is already above'));
    } else setToolState(card, t('Running…'));
    paintGroup(run.group);
    setNow(run, item.title, clip(item.desc, 90));
  });
}
const LIVE_OUTPUT_MAX = 20000;
// What a command prints while it runs. A quick one stays a closed line.
function onToolOutput(id, text) {
  live((run) => {
    const card = findCard(run, id);
    if (!card || cardDone(card) || !text) return;
    card._live = ((card._live || '') + text).slice(-LIVE_OUTPUT_MAX);
    setCommandOutput(card, card._live);
    setToolTail(card, card._live);
    if (!terminalOn() && !card._touched && !card._auto && Date.now() - card._t0 > 1000) { card._auto = true; card.classList.add('open'); }
    const out = card.querySelector('.tool-out');
    out.scrollTop = out.scrollHeight;
  });
}
function onToolEnd(id, ok, output) {
  const run = st.run;
  if (run && id && run.planIds.has(String(id))) {
    if (!ok && run.plan) run.plan.item.ok = true; // a refused update leaves the last good plan
    return;
  }
  live(() => {
    const card = findCard(run, id);
    if (!card) return;
    const item = card._item;
    item.ok = !!ok;
    item.out = clipOutput(item.name, output);
    if (COMMAND_TOOLS.includes(item.name)) item.ms = Date.now() - card._t0;
    paintToolResult(card, item);
    if (card._auto && !card._touched && !stepFailed(item)) card.classList.remove('open');
    if (run.waiting && run.waiting.card === card) { run.waiting = null; paintWaiting(); }
    paintGroup(run.group);
    setNow(run, t('Looking at the result'));
    setTyping(run, true);
    if (['edit', 'command'].includes(reviewKind(item.name)) || /_process$/.test(item.name)) codeChanged();
  });
}

/* ---------------- an action waits for the user ---------------- */

function onApproval(id, askId, preview) {
  live((run) => {
    let card = findCard(run, id);
    if (!card || cardDone(card)) card = newToolCard(run, id, 'run_command');
    paintQuestion(card, preview);
    const group = card.closest('.run-panel');
    if (group) setPanelOpen(group, true);
    run.waiting = { card, id: askId };
    setNow(run, t('Waiting for your permission'));
    paintWaiting();
  });
}
// The question sits above the composer: in one place however many there are, and
// in reach from every chat.
function paintWaiting() {
  const run = st.run;
  const waiting = run && run.waiting;
  setHidden(els.askBar, !waiting);
  if (run) run.view.wrap.classList.toggle('waiting', !!waiting);
  renderConvList();
  if (!waiting) return;
  const item = waiting.card._item;
  els.askBarText.textContent = item.title;
  els.askBarDesc.textContent = item.desc;
  els.askBarDesc.title = item.desc;
  const buttons = [els.askBarNo, els.askBarAll, els.askBarYes];
  const lock = (on) => buttons.forEach((b) => { b.disabled = on; });
  lock(false);
  buttons.forEach((b, i) => { b.onclick = async () => {
    const answer = ['no', 'all', 'yes'][i];
    lock(true);
    try { await window.__atria.code_decide({ id: waiting.id, answer }); }
    catch (e) { lock(false); return toast(t('The answer did not reach the engine: {0}', errText(e)), 'err'); }
    if (run.waiting !== waiting) return; // the result was faster than this answer
    run.waiting = null;
    const card = waiting.card;
    card.classList.remove('needs-approval');
    card._t0 = Date.now();
    if (!card._touched) card.classList.remove('open');
    if (!cardDone(card)) setToolState(card, answer === 'no' ? t('You declined') : t('Running…'));
    if (st.run === run) setNow(run, item.title);
    paintWaiting();
  }; });
  els.askBarShow.onclick = () => {
    if (run.chatId !== st.currentId) switchChat(run.chatId);
    waiting.card.scrollIntoView({ block: 'center' });
  };
}

/* ---------------- rounds and retries ---------------- */

function onRound(n) {
  live((run) => {
    run.mark = { log: run.log.length, item: run.part && run.part.item, length: run.part ? run.part.item.text.length : 0 };
    run.step = null;
    // A new round without a tool before it continues the same sentence.
    run.joined = Number(n) > 1 && !!run.part && !run.split;
  });
}
// The provider dropped this round and the engine asks again. Only what this
// round wrote is thrown away; everything of earlier rounds stays.
function resetAttemptStream() {
  live((run) => {
    closePart(run);
    const gone = new Set(run.log.slice(run.mark.log).filter((x) => x.k !== 'r' && x !== (run.plan && run.plan.item)));
    for (const item of gone) { run.nodes.get(item).remove(); run.nodes.delete(item); }
    run.log = run.log.filter((x) => !gone.has(x));
    if (run.group) {
      run.group.items = run.group.items.filter((x) => !gone.has(x));
      if (!run.group.items.length) { run.group.panel.remove(); run.group = null; } else paintGroup(run.group);
    }
    const kept = run.mark.item;
    if (run.part && gone.has(run.part.item)) run.part = null;
    if (kept && kept.text.length > run.mark.length) {
      const part = openPart(run, kept.text.slice(0, run.mark.length), run.nodes.get(kept));
      run.log[run.log.indexOf(kept)] = part.item;
      run.nodes.delete(kept);
      run.nodes.set(part.item, part.el);
      run.mark.item = part.item;
      run.part = part;
    }
    run.step = null;
    setTyping(run, true);
  });
}
function onRetry(attempt) {
  resetAttemptStream();
  live((run) => {
    const text = t('The service cut the answer short. Retry {0} of 3', num(attempt));
    addStep(run, roundChipEl(text), { k: 'r', text });
    setNow(run, t('Try again'));
  });
}

/* ---------------- start ---------------- */

function setSending(on) {
  st.sending = on;
  paintHints();
  setHidden(els.btnSend, on);
  setHidden(els.btnStop, !on);
  els.btnStop.disabled = false;
  // The queue is not sent from here. endRun sends it once the answer is written down, so a
  // waiting line can never land in the chat before the answer it was waiting for.
  if (typeof paintQueue === 'function') paintQueue();
}
function connBase(conn) {
  if (conn && conn.base) return conn.base;
  return { anthropic: 'https://api.anthropic.com', deepseek_web: 'https://chat.deepseek.com' }[conn && conn.kind] || '';
}
const compactedChats = new Set(); // chats whose compaction was already announced

// `older`: earlier answers to the same question, kept next to the new one.
function startTurn(older) {
  const chat = currentChat();
  const conn = activeConn();
  const s = st.settings;
  const context = buildHistory(chat, promptOverhead(chat));
  st.run = newRun(chat);
  if (older && older.length) st.run.older = older.slice(-(MAX_VERSIONS - 1));
  setSending(true);
  st.run.view.wrap.classList.add('fresh');
  moveComposer(() => {
    setHidden(els.empty, true);
    if (els.frame) els.frame.classList.remove('home');
  });
  els.messages.appendChild(st.run.view.wrap);
  forceScrollBottom(true);
  tickRun(st.run);
  renderConvList();
  renderContextMeter(context);
  if (context.dropped && !compactedChats.has(chat.id)) {
    compactedChats.add(chat.id);
    toast(t('From now on, {0} older message{s} of this chat go to the model as a summary.', num(context.dropped)), 'warn');
  }
  if (!window.__atria || !window.__atria.chat_send) return failRun(t("The app's internal bridge is not ready. Restart Atria."));
  const full = s.full_access_mode === true;
  const codex = codexOn(chat);
  chat.codex = codex; // the mode this chat was written in
  // The set the chat was written with. When the switches cannot fully honour it — Full Access
  // was not granted, say — the chat keeps the name it was given and the chip says what is
  // missing, instead of quietly calling itself Custom.
  chat.toolset = toolsetKey() || (toolsetByKey(chat.toolset) ? chat.toolset : '');
  window.__atria.chat_send({
    payload: {
      api_key: conn ? conn.key : '',
      base_url: connBase(conn),
      model: effModel() || DEFAULTS.model,
      max_tokens: Math.min(65536, Math.max(256, Number(s.max_tokens) || DEFAULTS.max_tokens)),
      temperature: Number(s.temp),
      system: systemPromptFor(chat, context.summary),
      tools_enabled: full,
      stream: s.stream !== false,
      kind: conn ? conn.kind : 'anthropic',
      file_tools: full || codex, // the engine limits Codex to backed-up writes in the project and home folders
      web_tools: s.web_tools !== false,
      github_tools: s.github_tools !== false,
      autonomous_mode: s.autonomous_mode === true,
      full_access_mode: full,
      full_access_profile: s.full_access_profile !== false,
      full_access_system: s.full_access_system === true,
      computer_tools: s.computer_tools !== false,
      terminal_tools: s.terminal_tools !== false,
      mcp_servers: mcpActive(),
      project_root: (projectForChat(chat) || {}).folder || '',
      workspace: s.workspace || '',
      downloads_root: (s.downloads_root || '').trim(),
      thinking: !!s.thinking,
      think_level: s.think_level || '',
      codex_mode: codex,
      code_access: codeAccess(),
      web_search: !!s.ds_search,
      session_id: chat.dsSession || '',
      messages: context.hist,
    },
  }).catch((e) => failRun(errText(e)));
}
function tickRun(run) {
  run.timer = setInterval(() => {
    run.view.clock.textContent = tookText(Date.now() - run.startedAt);
    paintTally(run);
    paintOpenCards(run);
    paintQuiet(run);
  }, 1000);
}
// The shape of the work, not only its age: distinct calls, and how many of them were the same
// call twice (which is what a stuck agent looks like from the outside).
function runTally(run) {
  let calls = 0;
  if (run && run.calls) for (const n of run.calls.values()) calls += n;
  return { calls, same: (run && run.calls ? run.calls.size : 0), again: (run && run.repeat) || 0 };
}
function paintTally(run) {
  const node = run && run.view && run.view.tally;
  if (!node) return;
  const t0 = runTally(run);
  if (!t0.calls) { setHidden(node, true); node.textContent = ''; return; }
  setHidden(node, false);
  node.textContent = t('{0} calls · {1} the same twice', num(t0.calls), num(t0.again));
}
// The card that is still open gets the age of its own work. A command printing for fifty
// seconds is a busy machine; no card opening for fifty seconds is a different problem, and a
// person should not have to guess which one they are looking at.
function paintOpenCards(run) {
  if (!run || !run.view || typeof openCards !== 'function') return;
  for (const card of openCards(run)) {
    if (!card._t0) continue;
    const node = card.querySelector('.tool-state');
    if (!node) continue;
    const took = tookText(Date.now() - card._t0);
    node.textContent = took ? (card._base || t('Running…')) + ' · ' + took : (card._base || node.textContent);
  }
}
// A run that says nothing for a quarter of a minute looks like a frozen window, and a frozen
// window is what makes people close the app. So the silence itself is said out loud, with the
// one number that matters: how long it has been quiet.
function paintQuiet(run) {
  if (!run || run.waiting) return;
  const quiet = Math.round((Date.now() - (run.beat || run.startedAt)) / 1000);
  const node = run.view.wait;
  if (!node) return;
  if (quiet < 14) { setHidden(node, true); node.textContent = ''; return; }
  setHidden(node, false);
  node.textContent = quiet < 45
    ? t('Nothing back for {0}', num(quiet) + 's')
    : t('Nothing back for {0} — a web search or a long command can take this long. Esc stops it; the same question asked in a smaller piece usually answers.', num(quiet) + 's');
  node.classList.toggle('long', quiet >= 45);
}
function stop() {
  if (!st.run) return;
  els.btnStop.disabled = true;
  setNow(st.run, t('Stopping…'));
  setTyping(st.run, true);
  window.__atria.chat_stop().catch((e) => { els.btnStop.disabled = false; toast(t('Could not stop: {0}', errText(e)), 'err'); });
}
// A task that ran out of steps is not a task to redo. One new line from the user, and the
// model sees everything it already found: it only has to finish what is left.
function continueRun() {
  const chat = currentChat();
  if (st.sending || !chat) return;
  const text = t('Finish what you started. Use what you already found here, do not repeat a search or a command that already answered, and keep to as few steps as you can.');
  const message = { role: 'user', text, plain: text, ts: Date.now(), auto: true };
  chat.messages.push(message);
  saveChats(chat.id);
  const node = messageEl(message);
  node.classList.add('fresh');
  els.messages.appendChild(node);
  startTurn();
}
// Runs the last question again; an unfinished answer to it is replaced.
function retryLast() {
  const chat = currentChat();
  if (st.sending || !chat) return;
  const last = chat.messages[chat.messages.length - 1];
  if (last && last.role !== 'user' && !last.error && !last.stopped) return;
  if (!last || !readyToSend()) return;
  if (last.role !== 'user') { chat.messages.pop(); saveChats(chat.id); }
  if (!chat.messages.length) return renderHistory('keep');
  renderHistory();
  startTurn((last.versions || []).filter((x) => x.ts !== last.ts));
}
// Another answer to the last question. The first one stays one click away.
function regenerate(m) {
  const chat = currentChat();
  if (!chat || chat.messages[chat.messages.length - 1] !== m || !readyToSend()) return;
  if (st.sending) return toast(t('The previous answer is still being written.'), 'warn');
  const versions = (m.versions || [m]).map((x) => (x.ts === m.ts ? bareAnswer(m) : x));
  chat.messages.pop(); // saved with the new answer, so a crash keeps the old one
  renderHistory();
  startTurn(versions);
}

/* ---------------- outcome ---------------- */

// The steps to save. Text pieces are kept only where the order matters: an
// answer that is steps and then one text needs no second copy of it.
function savedFlow(run, text) {
  const pieces = run.log.filter((x) => x.k === 'x');
  const plain = (x) => x.replace(/\s+/g, '');
  const inOrder = pieces.length > 0 && plain(pieces.map((x) => x.text).join('')) === plain(text);
  if (inOrder && !(pieces.length === 1 && run.log[run.log.length - 1] === pieces[0])) return run.log;
  return run.log.filter((x) => x.k !== 'x');
}

const FLOW_MAX_CHARS = 600000;
// Keeps a very long run small enough to save: old outputs shrink first, and
// never the ones that still wait for a decision or can be undone.
function compactFlow(flow) {
  let size = flow.reduce((n, x) => n + (x.out || '').length + (x.in || '').length + (x.text || '').length, 0);
  for (const it of flow) {
    if (size <= FLOW_MAX_CHARS) break;
    if (it.k !== 'p' || /\[ATRIA_/.test(it.out || '')) continue;
    size -= (it.out || '').length + (it.in || '').length;
    it.out = clip(it.out, 1200);
    it.in = clip(it.in, 600);
    size += it.out.length + it.in.length;
  }
  return flow;
}
// All text the engine reports for this run. A piece cut by the output limit is
// followed by a "continue" prompt and joins without a break.
function answerText(messages) {
  let text = '';
  let glue = '';
  for (const m of messages || []) {
    if (m.role === 'user') { if (text && msgText(m)) glue = 'cut'; continue; }
    const piece = msgText(m);
    if (!piece.trim()) continue;
    text += (text ? (glue === 'cut' ? '' : '\n\n') : '') + (glue === 'cut' ? piece : piece.trim());
    glue = '';
  }
  return text.trim();
}
// Every run ends here: finished, failed or stopped. Whatever was produced is
// saved with the chat it belongs to, open or not.
function endRun(result) {
  const run = st.run;
  if (!run) return null;
  clearInterval(run.timer);
  closePart(run);
  if (run.waiting) { run.waiting = null; paintWaiting(); }
  // What a stopped command had printed is all there is to know about it.
  for (const card of openCards(run)) if (card._live) card._item.out = clipOutput(card._item.name, cleanTerminal(card._live));
  st.run = null;
  setSending(false);
  const chat = chatById(run.chatId);
  if (!chat) { run.view.wrap.remove(); return null; }
  const text = result.text || runText(run);
  const message = { role: 'ai', text, plain: text, ts: Date.now(), took: Date.now() - run.startedAt };
  const flow = savedFlow(run, text);
  if (flow.length) message.flow = compactFlow(flow);
  if (result.usage) message.usage = result.usage;
  if (result.stopped) message.stopped = true;
  if (result.error) message.error = result.error;
  if (run.older) message.versions = [...run.older, bareAnswer(message)];
  chat.messages.push(message);
  saveChats(chat.id);
  renderConvList();
  if (chat.id === st.currentId) {
    const stick = nearBottom();
    const done = messageEl(message);
    // Groups the reader opened stay open.
    const opened = [...run.view.wrap.querySelectorAll('.run-panel')].map((p) => p._touched && p.classList.contains('open'));
    done.querySelectorAll('.run-panel').forEach((p, i) => { if (opened[i]) setPanelOpen(p, true); });
    if (run.view.wrap.parentElement === els.messages) els.messages.insertBefore(done, run.view.wrap);
    else els.messages.appendChild(done);
    run.view.wrap.remove();
    scrollBottom(true, stick);
    renderContextMeter(buildHistory(chat, promptOverhead(chat)));
  } else {
    run.view.wrap.remove();
    toast((message.error ? t('Answer not finished: ') : t('Answer ready: ')) + iso(chat.title), message.error ? 'err' : 'ok',
      { action: { label: t('View'), run: () => switchChat(chat.id) } });
  }
  if (typeof syncSkills === 'function') syncSkills(true); // the studio reads a finished answer at once
  codeChanged();
  // Only now — the answer saved, the chat list redrawn, the line on the screen — does the next
  // waiting line of this chat go out. A turn that ended is the only moment that can.
  if (typeof flushQueue === 'function') flushQueue();
  return { chat, message };
}
function finishRun(newMessages, finalText, info) {
  const text = answerText(newMessages) || String(finalText || '').trim();
  const usage = info && (info.input_tokens || info.output_tokens) ? { in: info.input_tokens || 0, out: info.output_tokens || 0 } : null;
  const run = st.run;
  const empty = !text && !(run && runText(run));
  const ended = endRun({ text, usage, error: empty ? t('The model sent an empty answer.') : '' });
  if (!ended) return;
  if (info && info.session_id) { ended.chat.dsSession = info.session_id; saveChats(ended.chat.id); }
  if (usage) addUsage(usage);
  checkpointProject(projectForChat(ended.chat), ended.chat);
  if (!empty) rememberFrom(ended.chat, ended.message);
}
function failRun(message) { endRun({ error: String(message || t('Unknown error')) }); }

/* ---------------- totals ---------------- */

const USAGE_TOT = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem('atria.usage.v1') || '{}');
    return { in: Number(saved.in) || 0, out: Number(saved.out) || 0 };
  } catch { return { in: 0, out: 0 }; }
})();
// Only numbers the provider reported; nothing is estimated.
function addUsage(usage) {
  USAGE_TOT.in += usage.in;
  USAGE_TOT.out += usage.out;
  try { localStorage.setItem('atria.usage.v1', JSON.stringify(USAGE_TOT)); } catch {}
  paintUsage();
}
function paintUsage() {
  if (els.usageTotal) els.usageTotal.textContent = USAGE_TOT.in || USAGE_TOT.out
    ? t('{0} input, {1} output', fmtN(USAGE_TOT.in), fmtN(USAGE_TOT.out)) : t('Nothing recorded yet');
}

/* ---------------- engine events ---------------- */

function listenEvents() {
  const on = (name, fn) => window.__atria.listen(name, (e) => {
    if (st.run) st.run.beat = Date.now();
    fn((e && e.payload) || {});
  });
  const notify = () => { if (document.hasFocus && !document.hasFocus()) window.__atria.invoke('notify_run_done', {}).catch(() => {}); };
  on('atria:thinking', (p) => onThinking(p.delta));
  on('atria:text', (p) => onText(p.delta));
  on('atria:round', (p) => onRound(p.round));
  on('atria:tool_pending', (p) => onToolPending(p.id, p.name));
  on('atria:tool_args', (p) => onToolArgs(p.id, p.n));
  on('atria:tool_start', (p) => onToolStart(p.id, p.name, p.label, p.input));
  on('atria:tool_output', (p) => onToolOutput(p.id, p.text));
  on('atria:tool_end', (p) => onToolEnd(p.id, p.ok, p.output));
  on('atria:approval', (p) => { onApproval(p.id, p.ask, p.preview); notify(); });
  on('atria:retry', (p) => onRetry(p.attempt));
  on('atria:done', (p) => { finishRun(p.new_messages, p.final_text, p); notify(); });
  on('atria:error', (p) => { failRun(p.message); notify(); });
  on('atria:stopped', () => endRun({ stopped: true }));
  on('atria:schedule_result', (p) => onScheduleResult(p));
  on('tauri://drag-drop', (p) => onFilesDropped(p.paths || []));
}
