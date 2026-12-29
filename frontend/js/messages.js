/* Atria UI · the conversation: messages, their actions and scrolling */
'use strict';

/* ---------------- text of a message ---------------- */

// Works for a stored message ({ plain | text }) and for one from the engine
// ({ content: [{ type: 'text', … }] }).
function msgText(m) {
  if (!m) return '';
  if (typeof m === 'string') return m;
  if (typeof m.plain === 'string' && m.plain) return m.plain;
  if (typeof m.text === 'string' && m.text) return m.text;
  if (Array.isArray(m.content)) {
    return m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n');
  }
  return '';
}

/* ---------------- scrolling ---------------- */

function nearBottom() {
  const m = els.messages;
  return (m.scrollHeight - m.scrollTop - m.clientHeight) < 90;
}
function forceScrollBottom(instant) {
  if (instant) els.messages.scrollTop = els.messages.scrollHeight;
  else els.messages.scrollTo({ top: els.messages.scrollHeight, behavior: glide() });
}
// Follows new content only while the reader is at the bottom. `stick` is that
// answer from before the content was added, when the caller knows it.
function scrollBottom(instant, stick) {
  if (stick === undefined ? nearBottom() : stick) forceScrollBottom(instant);
}
function updateScrollButton() {
  const m = els.messages;
  setHidden(els.btnScroll, m.scrollHeight - m.scrollTop - m.clientHeight <= 240);
}
// The composer grows with its text, its attachments and the question above it,
// and the workbench changes the width. A reader who was at the end stays there.
function watchMessages() {
  const m = els.messages;
  let height = m.clientHeight;
  let width = m.clientWidth;
  let atEnd = true;
  m.addEventListener('scroll', () => { atEnd = nearBottom(); updateScrollButton(); });
  if (!window.ResizeObserver) return;
  new ResizeObserver(() => {
    // The text has other lines in another width, so only the last scroll knows.
    const stick = m.clientWidth === width ? m.scrollHeight - m.scrollTop - height < 90 : atEnd;
    height = m.clientHeight;
    width = m.clientWidth;
    scrollBottom(true, stick);
    updateScrollButton();
  }).observe(m);
}

/* ---------------- steps of an answer (thinking + tools) ---------------- */

function thinkStepEl(item) {
  // The terminal design shows the first lines of a thought; a click shows the rest.
  const step = h('div.step', null, h('div.step-text', { text: item.text || item.title || '', attrs: { dir: 'auto' }, onclick: () => { if (!String(window.getSelection() || '')) step.classList.toggle('open'); } }));
  return step;
}
function roundChipEl(text) { return h('div.round-chip', { text }); }

function flowItemEl(item) {
  if (item.k === 't') return thinkStepEl(item);
  if (item.k !== 'p') return roundChipEl(item.text || t('Next step'));
  const card = toolCardEl(item, false);
  paintToolResult(card, item);
  return card;
}
function tookText(ms) {
  const sec = Math.round(Number(ms || 0) / 1000);
  if (sec < 1) return '';
  if (sec < 60) return t('{0} s', num(sec));
  const min = Math.floor(sec / 60), rest = sec % 60;
  // An hour of work is said as hours. "62 min 3 s" is what a run that has been going since
  // breakfast used to read, and nobody reads that as one and a half hours.
  if (min < 60) return t('{0} min{1}', num(min), rest ? t(' {0} s', num(rest)) : '');
  const hr = Math.floor(min / 60);
  return t('{0} h{1}', num(hr), min % 60 ? t(' {0} min', num(min % 60)) : '');
}

// What a group of steps did, in words: “Edited 2 files, Ran 1 command”.
const STEP_KINDS = [
  ['edit', ['write_file', 'edit_file'], (n) => t('Edited {0} file{s}', n)],
  ['run', ['run_command', 'run_code', 'bash', 'start_process'], (n) => t('Ran {0} command{s}', n)],
  ['read', ['read_file', 'extract_text'], (n) => t('Read {0} file{s}', n)],
  ['find', ['search_files', 'find_files', 'list_files', 'git_changes'], (n) => t('Looked at the project {0}×', n)],
  ['web', ['web_search', 'multi_search', 'open_web_page'], (n) => t('{0} web action{s}', n)],
  ['pc', COMPUTER_TOOLS, (n) => t('{0} computer action{s}', n)],
];
function flowSummary(flow) {
  const calls = flow.filter((x) => x.k === 'p' && x.name !== 'update_plan');
  const parts = [];
  let known = 0;
  for (const [key, names, say] of STEP_KINDS) {
    const hits = calls.filter((x) => names.includes(x.name));
    known += hits.length;
    // The same file read or edited twice is one file.
    const n = key === 'edit' || key === 'read' ? new Set(hits.map((x) => String(x.desc || '').split(' · ')[0] || x)).size : hits.length;
    if (n) parts.push(say(num(n)));
  }
  if (calls.length > known) parts.push(known ? t('{0} more tool{s}', num(calls.length - known)) : t('{0} tool{s}', num(calls.length)));
  const failed = calls.filter(stepFailed).length;
  if (failed) parts.push(t('{0} failed', num(failed)));
  // One sentence: only its first word starts with a capital.
  if (parts.length) return parts.map((x, i) => (i && LANG === 'en' ? x[0].toLowerCase() + x.slice(1) : x)).join(t(', '));
  return flow.some((x) => x.k === 't') ? t('Thought') : t('{0} step{s}', num(flow.length));
}
// One group of steps between two pieces of text.
function runPanelEl() {
  const box = h('div.run-panel', null,
    h('button.run-head', { attrs: { 'aria-expanded': 'false' }, onclick: () => fold(box.querySelector('.run-body'), () => setPanelOpen(box, !box.classList.contains('open'))) },
      h('span.run-orb'),
      h('span.run-title'),
      iconEl('chev', 'chev')),
    h('div.run-body', null, h('div.flow')));
  return box;
}
function setPanelOpen(box, open) {
  box.classList.toggle('open', open);
  box.querySelector('.run-head').setAttribute('aria-expanded', String(open));
}
function setPanelTitle(box, items) {
  const title = box.querySelector('.run-title');
  title.textContent = title.title = flowSummary(items); // a narrow column cuts it
}
function historyPanelEl(flow) {
  const box = runPanelEl();
  setPanelTitle(box, flow);
  const list = box.querySelector('.flow');
  for (const item of flow) list.appendChild(flowItemEl(item));
  // Something still waits for the user: it must not hide in a closed panel.
  setPanelOpen(box, flowNeedsReview(flow));
  return box;
}

// An answer in the order it happened: steps, text, steps, text. Answers from
// older versions keep only their steps and one text after them.
function answerParts(m) {
  const parts = [];
  const flow = m.flow || [];
  const ordered = flow.some((x) => x.k === 'x');
  let steps = null;
  for (const item of flow) {
    if (item.k === 'x') { parts.push({ text: item.text }); steps = null; continue; }
    if (item.name === 'update_plan') {
      let plan = [];
      try { plan = planSteps(JSON.parse(item.in)); } catch { /* cut */ }
      if (plan.length) { parts.push({ plan }); steps = null; }
      continue;
    }
    if (!steps) { steps = []; parts.push({ steps }); }
    steps.push(item);
  }
  if (!ordered && msgText(m)) parts.push({ text: msgText(m) });
  return parts;
}

/* ---------------- files changed by an answer ---------------- */

function appliedEdits(flow) {
  return (flow || []).filter((x) => x.k === 'p' && reviewKind(x.name) === 'edit' && x.ok && x.state !== 'undone' && x.state !== 'rejected'
    && (x.state === 'applied' || /\[ATRIA_BACKUP:/.test(x.out || '')));
}
function changesEl(m) {
  const files = new Map();
  for (const item of appliedEdits(m.flow)) {
    const path = item.desc || t('file');
    const file = files.get(path) || { items: [], added: 0, removed: 0 };
    const stat = diffStat(item.out) || { added: 0, removed: 0 };
    file.items.push(item);
    file.added += stat.added;
    file.removed += stat.removed;
    files.set(path, file);
  }
  if (!files.size) return null;
  const all = [...files.values()];
  const box = h('div.changes');
  const sum = { added: all.reduce((n, f) => n + f.added, 0), removed: all.reduce((n, f) => n + f.removed, 0) };
  const undo = appliedEdits(m.flow).filter(canUndo).length
    ? h('button.linkish.changes-undo', { text: t('Revert all'), onclick: () => undoAnswer(m, undo) }) : null;
  box.appendChild(h('div.changes-head', null, iconEl('edit'), h('b', { text: t('{0} file{s} changed', num(files.size)) }), statEl(sum), h('span.bar-gap'), undo));
  for (const [path, file] of files) {
    box.appendChild(h('button.change-row', { title: t('View change'), onclick: () => showStep(box, file.items[file.items.length - 1]) },
      h('bdi.change-path', { text: path, attrs: { dir: 'ltr' } }), statEl(file)));
  }
  return box;
}
// Opens the card of one step and brings it into view.
function showStep(from, item) {
  const card = [...from.closest('.msg').querySelectorAll('.tool-card')].find((c) => c._item === item);
  if (!card) return;
  setPanelOpen(card.closest('.run-panel'), true);
  card.classList.add('open');
  card.scrollIntoView({ block: 'center', behavior: glide() });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1200);
}
async function undoAnswer(m, button) {
  const edits = appliedEdits(m.flow).filter(canUndo).reverse(); // the last change comes off first
  if (!await ask({ title: t('Revert every change of this answer?'), body: t('{0} edit{s} will be undone and the files go back to how they were before this answer.', num(edits.length)), yes: t('Revert'), danger: true })) return;
  button.disabled = true;
  const failed = [];
  for (const item of edits) {
    try { await undoEdit(item); } catch (e) { failed.push(`${ltr(item.desc)}: ${errText(e)}`); }
  }
  renderHistory('keep');
  codeChanged();
  if (failed.length) toast(t('Not reverted: {0}', failed.join(t('; '))), 'err');
  else toast(t('The changes of this answer were reverted.'), 'ok');
}

/* ---------------- one message ---------------- */

function imageStrip(images) {
  const shown = (images || []).filter((im) => im && im.data);
  if (!shown.length) return null;
  return h('div.msg-imgs', null, shown.map((im) =>
    h('img.msg-img', { alt: im.name || t('Attached image'), src: 'data:' + im.media + ';base64,' + im.data })));
}
function fileStrip(files) {
  if (!files || !files.length) return null;
  return h('div.msg-files', null, files.map((fl) =>
    h('span.msg-file', { title: fl.path || fl.name }, iconEl('file'), h('span', { text: fl.name, attrs: { dir: 'auto' } }),
      fl.size ? h('small', { text: fmtBytes(fl.size) }) : null)));
}
function markdownEl(text) {
  const box = h('div.md');
  window.md.renderAll(box, text || '');
  return box;
}
// The answer carries the mark of the model that wrote it, in the shapes of the design that is
// on: inline svg, so it takes the colours of the theme the way every other mark does.
function aiMark() {
  const box = h('div.avatar', { attrs: { 'aria-hidden': 'true' } });
  box.innerHTML = markIcon(modelMark());
  box.dataset.mark = modelMark();
  return box;
}

function messageEl(m) {
  const text = msgText(m);
  if (m.role === 'user') {
    return h('div.msg.user', null, h('div.stack', null,
      imageStrip(m.images),
      fileStrip(m.files),
      text ? h('div.bubble', null, markdownEl(text)) : null,
      messageFoot(m, text)));
  }
  return h('div.msg.ai', null, aiMark(), h('div.stack', null,
    answerParts(m).map((part) => (part.plan ? planCardEl(part.plan) : part.steps ? historyPanelEl(part.steps) : h('div.bubble', null, markdownEl(part.text)))),
    imageStrip(m.images),
    changesEl(m),
    m.error || m.failed || m.stopped ? endCardEl(m) : null,
    messageFoot(m, text)));
}
// Actions under a message. They stay visible for the last answer and appear on
// hover or keyboard focus for the others.
function messageFoot(m, text) {
  const foot = h('div.msg-actions');
  const add = (name, title, run, cls) => { const b = iconButton(name, title, () => run(b), 'msg-act ' + cls); foot.appendChild(b); return b; };
  if (text) {
    const copy = add('copy', m.role === 'user' ? t('Copy message') : t('Copy answer'), (b) => copyWithFeedback(b, text), 'act-copy');
    copy.appendChild(iconEl('check', 'done-ic'));
  }
  if (m.role === 'user') add('edit', t('Edit and resend'), () => startEdit(m), 'act-edit');
  else if (text) {
    // The stylesheet shows this one only under the last answer.
    if (!m.error && !m.stopped && !m.failed) add('retry', t('Try another answer'), () => regenerate(m), 'act-again');
    if (st.settings.speech_out !== false) add('speaker', t('Read the answer aloud'), (b) => speak(text, b), 'act-speak');
    add('save', t('Save notes from this answer to memory'), (b) => extractMemory(text, b), 'act-memory');
  }
  if (m.versions && m.versions.length > 1) foot.appendChild(versionsEl(m));
  const meta = [m.ts ? whenText(m.ts) : '', m.role === 'user' ? '' : tookText(m.took)];
  if (m.usage && (m.usage.in || m.usage.out)) meta.push(t('{0} input tokens, {1} output', fmtN(m.usage.in), fmtN(m.usage.out)));
  foot.appendChild(h('span.msg-meta', { text: meta.filter(Boolean).join(t(', ')), title: fullDateText(m.ts) }));
  return foot;
}

/* ---------------- changing a question ---------------- */

// The message becomes a small editor in its own place. Sending it starts the
// conversation again from there.
function startEdit(m) {
  const chat = currentChat();
  const at = chat ? chat.messages.indexOf(m) : -1;
  if (at < 0) return;
  if (st.sending) return toast(t('The previous answer is still being written.'), 'warn');
  const row = els.messages.children[at];
  const later = chat.messages.length - at - 1;
  const text = h('textarea.edit-text', { rows: 1, value: msgText(m), attrs: { dir: 'auto', 'aria-label': t('Edit message') } });
  const size = () => { text.style.height = 'auto'; text.style.height = Math.min(320, text.scrollHeight) + 'px'; };
  const cancel = () => { if (box.isConnected) box.replaceWith(messageEl(m)); };
  const submit = () => {
    const value = text.value.trim();
    if (!value && !(m.images || []).length && !(m.files || []).length) return toast(t('The message is empty.'), 'warn');
    if (st.sending || currentChat() !== chat || chat.messages[at] !== m || !readyToSend()) return;
    chat.messages.splice(at, chat.messages.length, { ...m, text: value, plain: value, ts: Date.now() });
    delete chat.dsSession; // the provider's own copy still has the old turns
    saveChats(chat.id);
    renderHistory();
    startTurn();
  };
  text.oninput = size;
  text.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
  };
  const box = h('div.msg.user.editing', null, h('div.stack', null, imageStrip(m.images), fileStrip(m.files), h('div.edit-box', null, text,
    h('div.edit-foot', null, h('span.review-note', { text: later > 1 ? t('{0} later message{s} will be replaced by the new answer.', num(later)) : '' }),
      h('button.btn.tiny', { text: t('Cancel'), onclick: cancel }), h('button.btn.tiny.primary', { text: t('Send'), onclick: submit })))));
  row.replaceWith(box);
  size();
  text.focus();
}

/* ---------------- other answers to the same question ---------------- */

const MAX_VERSIONS = 5;
// `versions` lists every answer to one question, the shown one too. The others
// are kept without their own list.
function bareAnswer(m) { const { versions, ...rest } = m; return rest; }
function versionIndex(m) { return Math.max(0, m.versions.findIndex((x) => x.ts === m.ts)); }
function versionsEl(m) {
  const at = versionIndex(m);
  const step = (name, title, to) => {
    const b = iconButton(name, title, () => showVersion(m, to), 'msg-act');
    b.disabled = to < 0 || to >= m.versions.length || st.sending;
    return b;
  };
  return h('span.versions', null, step('back', t('Previous answer'), at - 1), h('span', { text: t('{0} of {1}', num(at + 1), num(m.versions.length)) }), step('forward', t('Next answer'), at + 1));
}
function showVersion(m, to) {
  const chat = currentChat();
  const at = chat ? chat.messages.indexOf(m) : -1;
  if (at < 0 || st.sending || !m.versions[to]) return;
  const versions = m.versions.slice();
  versions[versionIndex(m)] = bareAnswer(m); // it may have been reviewed or undone since
  chat.messages[at] = { ...versions[to], versions };
  saveChats(chat.id);
  renderHistory('keep');
  renderConvList();
}

// How an unfinished answer ended, and the way to run it again. The stylesheet
// shows that button only under the last message. A scheduled run (`failed`)
// has none: it runs again at its own time.
function endCardEl(m) {
  const reason = m.error || m.failed;
  const card = h('div.end-card', { cls: reason ? 'err' : '', attrs: { role: 'status' } });
  const copy = h('div.end-copy');
  if (reason) {
    copy.appendChild(h('b', { text: explainRunError(reason) }));
    copy.appendChild(h('code', { text: clip(engineText(reason), 600), attrs: { dir: 'auto' } }));
  } else copy.appendChild(h('b', { text: t('You stopped the answer.') }));
  card.appendChild(copy);
  if (!m.failed) {
    card.appendChild(h('button.btn.retry-btn', { onclick: retryLast }, iconEl('retry'), m.error ? t('Try again') : t('Answer again')));
    // Out of steps or out of length: the work is half done, so the honest button is "continue".
    if (ranOut(m.error)) card.appendChild(h('button.btn.retry-btn.go', { onclick: continueRun }, iconEl('forward'), t('Continue')));
  }
  return card;
}
// Which errors mean "there was more to do" rather than "ask me again from the start".
function ranOut(raw) {
  const text = String(raw || '');
  return /\(508\)|limit of 64 steps|output limit/i.test(text);
}
function explainRunError(raw) {
  const text = String(raw || '');
  const code = Number((/api error \((\d{3})\)/i.exec(text) || [])[1] || 0);
  if (code === 508) return t('The task reached the limit of 64 steps. Split it into a few smaller messages.');
  if (code === 422 && /output limit/i.test(text)) return t('The answer reached the length limit. Raise the limit in Settings or ask it to continue.');
  if (code || /network error/i.test(text)) return explainConnError(text, activeConn());
  return t('The answer is incomplete.');
}

/* ---------------- the whole conversation ---------------- */

// scroll: 'force' jumps to the end; 'keep' leaves the reader where they are,
// and follows only if they were already at the end.
function renderHistory(scroll = 'force') {
  const chat = currentChat();
  if (typeof syncSkills === 'function') syncSkills(); // a finished answer lands in the studio too
  const top = els.messages.scrollTop;
  const stick = nearBottom();
  closeSearch(); // its hits belong to the nodes that go away now
  els.messages.innerHTML = '';
  const live = st.run && chat && st.run.chatId === chat.id ? st.run.view : null;
  const filled = !!(chat && (chat.messages.length || live));
  moveComposer(() => {
    setHidden(els.empty, filled);
    if (els.frame) els.frame.classList.toggle('home', !filled);
  });
  if (!chat) return;
  const msgs = chat.messages;
  for (let mi = 0; mi < msgs.length; mi++) {
    const node = messageEl(msgs[mi]);
    if (node) node.dataset.mi = mi;    // the search needs to find the row it matched
    els.messages.appendChild(node);
  }
  if (live) els.messages.appendChild(live.wrap);
  if (scroll === 'force' || stick) forceScrollBottom(true);
  else els.messages.scrollTop = top;
  updateScrollButton();
  renderContextMeter(chat.messages.length ? buildHistory(chat, promptOverhead(chat)) : null);
}

/* ---------------- speech ---------------- */

function speak(text, btn) {
  if (!('speechSynthesis' in window)) return toast(t('This system has no voice to read text aloud.'), 'warn');
  const synth = window.speechSynthesis;
  const again = btn && btn.classList.contains('on');
  synth.cancel();
  document.querySelectorAll('.act-speak.on').forEach((b) => b.classList.remove('on'));
  if (again) return;
  try {
    // Code blocks and Markdown signs are noise when read out loud.
    const plain = String(text).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[#*`>|_~]/g, ' ').replace(/https?:\/\/\S+/g, ' ');
    const u = new SpeechSynthesisUtterance(plain);
    u.lang = /[\u0600-\u06FF]/.test(plain) ? 'fa-IR' : 'en-US';
    const off = () => btn && btn.classList.remove('on');
    u.onend = off;
    u.onerror = off;
    if (btn) btn.classList.add('on');
    synth.speak(u);
  } catch (e) { toast(t('Could not read aloud: {0}', errText(e)), 'err'); }
}
