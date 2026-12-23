/* Atria UI · one request from send to finish: live view, engine events, outcome */
'use strict';

/* ---------------- live view ---------------- */

function newRun(chat) {
  return {
    chatId: chat.id,
    startedAt: Date.now(),
    log: [],            // the steps that are saved with the answer
    cards: new Map(),   // tool call id -> card
    step: null,         // the thinking step being written
    parts: [],          // stretches of answer text: { el, live, text }
    split: false,       // a tool ran since the last text, so the next text is a new part
    joined: false,      // this round continues a text that hit the output limit
    mark: { parts: 0, length: 0 }, // where the current round started, for retries
    view: liveViewEl(),
    timer: 0,
  };
}
function liveViewEl() {
  const body = h('div.md');
  const panel = runPanelEl();
  panel.classList.add('live', 'open');
  setHidden(panel, true);
  panel.querySelector('.run-title').textContent = 'در حال کار';
  panel.querySelector('.run-head').addEventListener('click', () => { panel._touched = true; });
  const typing = h('div.typing', { attrs: { role: 'status', 'aria-label': 'در انتظار پاسخ' } }, mk('i'), mk('i'), mk('i'));
  const bubble = h('div.bubble.streaming', null, body, typing);
  const wrap = h('div.msg.ai.live', null, aiMark(), h('div.stack', null, panel, bubble));
  return { wrap, panel, flow: panel.querySelector('.flow'), body, typing };
}
function setTyping(run, on) { setHidden(run.view.typing, !on); }
function setNow(run, text) { run.view.panel.querySelector('.run-now').textContent = text || ''; }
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
function addStep(run, node, item) {
  setHidden(run.view.panel, false);
  run.view.flow.appendChild(node);
  if (item) run.log.push(item);
}

/* ---------------- text ---------------- */

function closePart(run) {
  const part = run.parts[run.parts.length - 1];
  if (part && part.live) { part.live.done(); part.live = null; }
}
function openPart(run, text) {
  const el = h('div.stream-answer');
  run.view.body.appendChild(el);
  const part = { el, live: window.md.createLiveStream(el), text: '' };
  if (text) { part.text = text; part.live.push(text); }
  return part;
}
function runText(run) { return run.parts.map((p) => p.text.trim()).filter(Boolean).join('\n\n'); }

function onText(delta) {
  if (!delta) return;
  live((run) => {
    setTyping(run, false);
    run.step = null;
    let part = run.parts[run.parts.length - 1];
    if (!part || !part.live || run.split) {
      closePart(run);
      part = openPart(run);
      run.parts.push(part);
      run.split = false;
    }
    run.joined = false;
    part.text += delta;
    part.live.push(delta);
  });
}

/* ---------------- thinking ---------------- */

const STEP_SOFT_LIMIT = 400;
const STEP_MAX_SAVED = 6000;
function onThinking(delta) {
  if (!delta || !st.settings.thinking) return;
  live((run) => {
    if (run.parts.length && !run.joined) run.split = true;
    if (!run.step) {
      const item = { k: 't', text: '' };
      const el = thinkStepEl(item);
      run.step = { item, box: el.querySelector('.step-text'), length: 0 };
      addStep(run, el, item);
    }
    const step = run.step;
    step.length += delta.length;
    step.box.textContent += delta;
    if (step.item.text.length < STEP_MAX_SAVED) step.item.text += delta;
    setNow(run, pickStepTitle(step.item.text));
    // A long thought becomes several steps, but only at the end of a line.
    if (step.length > STEP_SOFT_LIMIT && delta.includes('\n')) run.step = null;
  });
}
// The latest complete sentence of a thought, short enough for the header line.
function pickStepTitle(text) {
  const clean = String(text || '').replace(/[#*`>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return 'در حال فکر کردن…';
  const parts = clean.split(/(?<=[.!?؟])\s+/);
  const done = parts.filter((x) => /[.!?؟]$/.test(x));
  return clip((done.length ? done[done.length - 1] : parts[0]).trim(), 70);
}

/* ---------------- tools ---------------- */

function cardDone(card) { return card.classList.contains('done') || card.classList.contains('failed'); }
function findCard(run, id) {
  const key = id ? String(id) : '';
  if (key && run.cards.has(key)) return run.cards.get(key);
  const open = run.view.flow.querySelectorAll('.tool-card:not(.done):not(.failed)');
  return open.length ? open[open.length - 1] : null;
}
function newToolCard(run, id, name, label) {
  const item = { k: 'p', title: label || toolLabel(name), name: name || '', desc: '', ok: null, in: '', out: '' };
  const card = toolCardEl(item.title, name, null, true);
  card._item = item;
  if (id) run.cards.set(String(id), card);
  addStep(run, card, item);
  return card;
}
function toolPhase(run) { closePart(run); setTyping(run, false); run.step = null; run.split = true; run.joined = false; }

function onToolPending(id, name) {
  live((run) => {
    toolPhase(run);
    const known = id ? run.cards.get(String(id)) : null;
    // Some providers use the same ids again in every round.
    if (known && !cardDone(known)) return;
    newToolCard(run, id, name);
    setNow(run, toolLabel(name));
  });
}
function onToolArgs(id, count) {
  live((run) => {
    const card = findCard(run, id);
    if (!card || cardDone(card)) return;
    card._chars = (card._chars || 0) + (Number(count) || 0);
    setToolState(card, 'در حال نوشتن… ' + fmtN(card._chars) + ' نویسه');
  });
}
function onToolStart(id, name, label, input) {
  live((run) => {
    toolPhase(run);
    let card = findCard(run, id);
    if (!card || cardDone(card)) card = newToolCard(run, id, name, isMcpTool(name) ? label : '');
    else if (id) run.cards.set(String(id), card);
    const item = card._item;
    card.classList.remove('pending');
    item.name = card._name = name || item.name;
    item.in = fmtInput(input, name);
    item.desc = clip(toolDesc(name, input), 400);
    setToolInput(card, item.in, item.desc);
    setToolState(card, 'در حال اجرا…');
    setNow(run, item.title + (item.desc ? ' · ' + clip(item.desc, 60) : ''));
  });
}
function onToolEnd(id, ok, output) {
  live((run) => {
    const card = findCard(run, id);
    if (!card) return;
    card._item.ok = !!ok;
    card._item.out = clipOutput(card._item.name, output);
    paintToolResult(card, card._item);
    setNow(run, 'بررسی نتیجه');
    setTyping(run, true);
  });
}

/* ---------------- rounds and retries ---------------- */

function onRound(n) {
  live((run) => {
    const last = run.parts[run.parts.length - 1];
    run.mark = { parts: run.parts.length, length: last ? last.text.length : 0 };
    run.step = null;
    // A new round without a tool before it continues the same sentence.
    run.joined = Number(n) > 1 && !!last && !run.split;
  });
}
// The provider dropped this round and the engine asks again. Only what this
// round wrote is thrown away; the text of earlier rounds stays.
function resetAttemptStream() {
  live((run) => {
    closePart(run);
    for (const part of run.parts.splice(run.mark.parts)) part.el.remove();
    const last = run.parts[run.parts.length - 1];
    if (last && last.text.length > run.mark.length) {
      const kept = last.text.slice(0, run.mark.length);
      last.el.remove();
      run.parts[run.parts.length - 1] = openPart(run, kept);
    }
    for (const card of run.view.flow.querySelectorAll('.tool-card.pending')) {
      run.log = run.log.filter((x) => x !== card._item);
      card.remove();
    }
    run.step = null;
    setTyping(run, true);
  });
}
function onRetry(attempt) {
  resetAttemptStream();
  live((run) => {
    const text = `سرویس جواب را نیمه‌کاره گذاشت؛ تلاش دوبارهٔ ${faNum(attempt)} از ۳`;
    addStep(run, roundChipEl(text), { k: 'r', text });
    setNow(run, 'تلاش دوباره');
  });
}

/* ---------------- start ---------------- */

function setSending(on) {
  st.sending = on;
  setHidden(els.btnSend, on);
  setHidden(els.btnStop, !on);
  els.btnStop.disabled = false;
}
function connBase(conn) {
  if (conn && conn.base) return conn.base;
  return { anthropic: 'https://api.anthropic.com', deepseek_web: 'https://chat.deepseek.com' }[conn && conn.kind] || '';
}
const compactedChats = new Set(); // chats whose compaction was already announced

function startTurn() {
  const chat = currentChat();
  const conn = activeConn();
  const s = st.settings;
  const context = buildHistory(chat, promptOverhead(chat));
  st.run = newRun(chat);
  setSending(true);
  setHidden(els.empty, true);
  if (els.frame) els.frame.classList.remove('home');
  els.messages.appendChild(st.run.view.wrap);
  forceScrollBottom(true);
  tickRun(st.run);
  renderConvList();
  renderContextMeter(context);
  if (context.dropped && !compactedChats.has(chat.id)) {
    compactedChats.add(chat.id);
    toast(`${faNum(context.dropped)} پیام قدیمی‌ترِ این گفتگو از این به بعد خلاصه برای مدل می‌رود.`, 'warn');
  }
  if (!window.__atria || !window.__atria.chat_send) return failRun('پل ارتباطی برنامه آماده نیست؛ آتریا را دوباره باز کن.');
  const full = s.full_access_mode === true;
  const codex = s.codex === true;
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
      mcp_servers: mcpServers(),
      project_root: (projectForChat(chat) || {}).folder || '',
      workspace: s.workspace || '',
      downloads_root: (s.downloads_root || '').trim(),
      thinking: !!s.thinking,
      codex_mode: codex,
      web_search: !!s.ds_search,
      session_id: chat.dsSession || '',
      messages: context.hist,
    },
  }).catch((e) => failRun(errText(e)));
}
function tickRun(run) {
  const clock = h('span.run-time');
  run.view.panel.querySelector('.run-head').insertBefore(clock, run.view.panel.querySelector('.chev'));
  run.timer = setInterval(() => { clock.textContent = tookText(Date.now() - run.startedAt); }, 1000);
}
function stop() {
  if (!st.run) return;
  els.btnStop.disabled = true;
  setNow(st.run, 'در حال توقف…');
  window.__atria.chat_stop().catch((e) => { els.btnStop.disabled = false; toast('توقف ناموفق بود: ' + errText(e), 'err'); });
}
// Runs the last question again; an unfinished answer to it is replaced.
function retryLast() {
  const chat = currentChat();
  if (st.sending || !chat) return;
  const last = chat.messages[chat.messages.length - 1];
  if (last && last.role !== 'user') {
    if (!last.error && !last.stopped) return;
    chat.messages.pop();
    saveChats(chat.id);
  }
  if (!chat.messages.length || !readyToSend()) return renderHistory('keep');
  renderHistory();
  startTurn();
}

/* ---------------- outcome ---------------- */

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
  st.run = null;
  setSending(false);
  const chat = chatById(run.chatId);
  if (!chat) { run.view.wrap.remove(); return null; }
  const text = result.text || runText(run);
  const message = { role: 'ai', text, plain: text, ts: Date.now(), took: Date.now() - run.startedAt };
  if (run.log.length) message.flow = compactFlow(run.log);
  if (result.usage) message.usage = result.usage;
  if (result.stopped) message.stopped = true;
  if (result.error) message.error = result.error;
  chat.messages.push(message);
  saveChats(chat.id);
  renderConvList();
  if (chat.id === st.currentId) {
    const stick = nearBottom();
    const done = messageEl(message);
    const panel = done.querySelector('.run-panel');
    if (panel && run.view.panel._touched && run.view.panel.classList.contains('open')) panel.classList.add('open');
    if (run.view.wrap.parentElement === els.messages) els.messages.insertBefore(done, run.view.wrap);
    else els.messages.appendChild(done);
    run.view.wrap.remove();
    scrollBottom(true, stick);
    renderContextMeter(buildHistory(chat, promptOverhead(chat)));
  } else {
    run.view.wrap.remove();
    toast((message.error ? 'پاسخ ناتمام ماند: ' : 'پاسخ آماده است: ') + iso(chat.title), message.error ? 'err' : 'ok',
      { action: { label: 'دیدن', run: () => switchChat(chat.id) } });
  }
  return { chat, message };
}
function finishRun(newMessages, finalText, info) {
  const text = answerText(newMessages) || String(finalText || '').trim();
  const usage = info && (info.input_tokens || info.output_tokens) ? { in: info.input_tokens || 0, out: info.output_tokens || 0 } : null;
  const run = st.run;
  const empty = !text && !(run && runText(run));
  const ended = endRun({ text, usage, error: empty ? 'مدل پاسخ خالی فرستاد.' : '' });
  if (!ended) return;
  if (info && info.session_id) { ended.chat.dsSession = info.session_id; saveChats(ended.chat.id); }
  if (usage) addUsage(usage);
  checkpointProject(projectForChat(ended.chat), ended.chat);
  if (!empty) rememberFrom(ended.chat, ended.message);
}
function failRun(message) { endRun({ error: String(message || 'خطای ناشناخته') }); }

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
    ? `${fmtN(USAGE_TOT.in)} ورودی، ${fmtN(USAGE_TOT.out)} خروجی` : 'هنوز چیزی ثبت نشده';
}

/* ---------------- engine events ---------------- */

function listenEvents() {
  const on = (name, fn) => window.__atria.listen(name, (e) => fn((e && e.payload) || {}));
  const notify = () => { if (document.hasFocus && !document.hasFocus()) window.__atria.invoke('notify_run_done', {}).catch(() => {}); };
  on('atria:thinking', (p) => onThinking(p.delta));
  on('atria:text', (p) => onText(p.delta));
  on('atria:round', (p) => onRound(p.round));
  on('atria:tool_pending', (p) => onToolPending(p.id, p.name));
  on('atria:tool_args', (p) => onToolArgs(p.id, p.n));
  on('atria:tool_start', (p) => onToolStart(p.id, p.name, p.label, p.input));
  on('atria:tool_end', (p) => onToolEnd(p.id, p.ok, p.output));
  on('atria:retry', (p) => onRetry(p.attempt));
  on('atria:done', (p) => { finishRun(p.new_messages, p.final_text, p); notify(); });
  on('atria:error', (p) => { failRun(p.message); notify(); });
  on('atria:stopped', () => endRun({ stopped: true }));
  on('atria:schedule_result', (p) => onScheduleResult(p));
  on('tauri://drag-drop', (p) => onFilesDropped(p.paths || []));
}
