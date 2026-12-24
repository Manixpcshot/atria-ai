/* Atria UI · scheduled tasks and the chat that collects their results */
'use strict';

const SCHED_CHAT_ID = '__scheduled__';
const SCHED_CHAT_TITLE = t('Schedule results');
let schedEditing = null; // the job in the form, or null for a new one
let schedJobs = [];

/* ---------------- results ---------------- */

function scheduleChat() {
  let chat = chatById(SCHED_CHAT_ID);
  if (!chat) {
    chat = { id: SCHED_CHAT_ID, title: SCHED_CHAT_TITLE, createdAt: Date.now(), messages: [] };
    st.chats.unshift(chat);
  }
  return chat;
}
// Adds one result. The engine writes it to a log first and forgets it only when
// it is acknowledged, so the same run can arrive twice: once live, once at the
// next launch. `sched` is what tells them apart.
function addScheduleResult(r) {
  const chat = scheduleChat();
  const key = `${r.job_id}@${r.ran_at}`;
  if (chat.messages.some((m) => m.sched === key)) return false;
  const ts = Date.parse(r.ran_at) || Date.now();
  const head = `${r.label || r.job_id} · ${fullDateText(ts)}${r.caught_up ? t(' (late: the app was closed)') : ''}`;
  const question = `${head}\n${r.prompt || ''}`;
  chat.messages.push({ role: 'user', text: question, plain: question, ts, sched: key });
  const answer = { role: 'ai', text: r.is_error ? '' : r.output || t('(no output)'), ts, sched: key };
  answer.plain = answer.text;
  if (r.is_error) answer.failed = String(r.output || t('Unknown error'));
  chat.messages.push(answer);
  saveChats(chat.id);
  return true;
}
function showScheduleChat() {
  renderConvList();
  if (st.currentId === SCHED_CHAT_ID) renderHistory('keep');
}
function ackSchedule(ranAt) {
  // Not on the disk yet: the engine keeps it and offers it again at the next launch.
  if (ranAt && !dirtyChats.has(SCHED_CHAT_ID)) window.__atria.invoke('schedule_ack', { ranAt }).catch((e) => console.warn('schedule_ack', e));
}
function onScheduleResult(r) {
  if (!r || !r.job_id) return;
  const added = addScheduleResult(r);
  flushChats().then(() => ackSchedule(r.ran_at));
  if (!added) return;
  showScheduleChat();
  toast((r.is_error ? t('Scheduled task failed: ') : t('Scheduled task ran: ')) + iso(r.label || ''), r.is_error ? 'err' : 'ok',
    { action: { label: t('View'), run: () => switchChat(SCHED_CHAT_ID) } });
}
// Results of runs this window never saw. Runs after the chats were loaded.
async function collectScheduleResults() {
  try {
    const items = await window.__atria.invoke('schedule_unprocessed', {});
    if (!Array.isArray(items) || !items.length) return;
    const added = items.filter(addScheduleResult).length;
    await flushChats();
    ackSchedule(items[items.length - 1].ran_at);
    if (!added) return;
    showScheduleChat();
    toast(t('{0} new result{s} from scheduled tasks.', num(added)), 'ok', { action: { label: t('View'), run: () => switchChat(SCHED_CHAT_ID) } });
  } catch (e) { console.warn('schedule_unprocessed', e); }
}

/* ---------------- window ---------------- */

const SCHED_EVERY = [[0, t('Once')], [60, t('Every hour')], [1440, t('Every day')], [10080, t('Every week')]];
function everyText(min) {
  const n = Number(min) || 0;
  const known = SCHED_EVERY.find(([v]) => v === n);
  if (known) return known[1];
  if (n % 1440 === 0) return t('Every {0} days', num(n / 1440));
  if (n % 60 === 0) return t('Every {0} hours', num(n / 60));
  return t('Every {0} minutes', num(n));
}
// The engine keeps UTC; the form and the list speak local time.
function toLocalInput(iso8601) {
  const d = new Date(iso8601);
  if (isNaN(d.getTime())) return '';
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function openSchedule() {
  editJob(null);
  openModal(els.scheduleModal);
  return refreshSchedule();
}
function editJob(job) {
  schedEditing = job;
  els.schedFormTitle.textContent = job ? t('Edit {0}', iso(job.label)) : t('New task');
  els.schedLabel.value = job ? job.label : '';
  els.schedPrompt.value = job ? job.prompt : '';
  els.schedWhen.value = job ? toLocalInput(job.next_run) : '';
  const every = job ? Number(job.every_minutes) || 0 : 0;
  const known = SCHED_EVERY.some(([v]) => v === every);
  els.schedRepeat.value = known ? String(every) : 'custom';
  els.schedEvery.value = String(every || 30);
  setHidden(els.schedEveryRow, known);
  setHidden(els.schedCancel, !job);
  els.schedAdd.textContent = job ? t('Save changes') : t('Add task');
  paintJobs();
}
async function refreshSchedule() {
  paintScheduleConn();
  try { schedJobs = await window.__atria.invoke('schedule_list', {}) || []; }
  catch (e) { schedJobs = []; toast(t('Could not read the schedule: {0}', errText(e)), 'err'); }
  paintJobs();
}
function paintJobs() {
  els.schedList.innerHTML = '';
  if (!schedJobs.length) els.schedList.appendChild(h('div.empty-note', { text: t('You have not scheduled anything yet.') }));
  for (const j of [...schedJobs].sort((a, b) => Date.parse(a.next_run) - Date.parse(b.next_run))) {
    els.schedList.appendChild(h('div.sched-job', { cls: schedEditing && schedEditing.id === j.id ? 'active' : '' },
      h('div.sj-copy', null,
        h('b.sj-label', { text: j.label, attrs: { dir: 'auto' } }),
        h('span.sj-when', { text: t('{0} · next run: {1}', everyText(j.every_minutes), fullDateText(Date.parse(j.next_run))) }),
        h('p.sj-prompt', { text: j.prompt, attrs: { dir: 'auto' } })),
      iconButton('edit', t('Edit'), () => { editJob(j); els.schedLabel.focus(); }),
      iconButton('trash', t('Delete it'), () => deleteJob(j), 'sj-del')));
  }
}
async function saveJob() {
  const label = String(els.schedLabel.value || '').trim();
  const prompt = String(els.schedPrompt.value || '').trim();
  const at = new Date(els.schedWhen.value || '');
  const custom = els.schedRepeat.value === 'custom';
  const every = custom ? Math.round(Number(els.schedEvery.value)) : Number(els.schedRepeat.value) || 0;
  if (!label) { els.schedLabel.focus(); return toast(t('Give the task a name.'), 'warn'); }
  if (!prompt) { els.schedPrompt.focus(); return toast(t('Write what Atria should do.'), 'warn'); }
  if (!els.schedWhen.value || isNaN(at.getTime())) { els.schedWhen.focus(); return toast(t('Choose when it first runs.'), 'warn'); }
  if (custom && !(every >= 1)) { els.schedEvery.focus(); return toast(t('The repeat interval must be at least 1 minute.'), 'warn'); }
  if (!every && at.getTime() < Date.now() - 60000) { els.schedWhen.focus(); return toast(t('This time has passed.'), 'warn'); }
  const editing = schedEditing;
  const job = { id: editing ? editing.id : 'job-' + Date.now().toString(36), label, next_run: at.toISOString().replace(/\.\d+Z$/, 'Z'), every_minutes: every, prompt, conn_id: st.activeConnId || '' };
  try {
    schedJobs = await window.__atria.invoke('schedule_upsert', { job });
    editJob(null);
    toast(editing ? t('Changes saved.') : t('Task added.'), 'ok');
  } catch (e) { toast(t('Not added: {0}', errText(e)), 'err'); }
}
async function deleteJob(job) {
  try { schedJobs = await window.__atria.invoke('schedule_delete', { id: job.id }) || []; }
  catch (e) { return toast(t('Not deleted: {0}', errText(e)), 'err'); }
  if (schedEditing && schedEditing.id === job.id) editJob(null); else paintJobs();
  toast(t('Scheduled task {0} deleted.', iso(job.label)), '', { action: { label: t('Undo'), run: async () => {
    try { schedJobs = await window.__atria.invoke('schedule_upsert', { job }); paintJobs(); }
    catch (e) { toast(t('Not restored: {0}', errText(e)), 'err'); }
  } } });
}
// Tasks run without a window, so they keep their own copy of one connection.
async function paintScheduleConn() {
  els.schedConnPick.innerHTML = '';
  for (const c of st.conns) els.schedConnPick.appendChild(h('option', { value: c.id, text: c.name }));
  if (st.activeConnId) els.schedConnPick.value = st.activeConnId;
  let has = false;
  try { has = !!await window.__atria.invoke('schedule_has_connection', {}); } catch { /* shown as not set */ }
  els.schedConn.dataset.tone = has ? 'ok' : 'warn';
  els.schedConnLabel.textContent = has ? t('A connection is saved for scheduled tasks.') : t('Until you choose a connection, tasks get no answer.');
  setHidden(els.schedConnClear, !has);
}
async function saveScheduleConn() {
  const c = st.conns.find((x) => x.id === els.schedConnPick.value);
  if (!c) return toast(t('Create a connection in Settings first.'), 'warn');
  const problem = connProblem(c);
  if (problem) return toast(t('{0} is not ready: {1}', iso(c.name), problem), 'warn');
  try {
    await window.__atria.invoke('schedule_set_connection', { conn: { api_key: c.key || '', base_url: connBase(c), model: defaultModelOf(c), kind: c.kind } });
    await paintScheduleConn();
    toast(t('Scheduled tasks use {0}.', iso(c.name)), 'ok');
  } catch (e) { toast(t('Connection not saved: {0}', errText(e)), 'err'); }
}
async function clearScheduleConn() {
  try { await window.__atria.invoke('schedule_clear_connection', {}); await paintScheduleConn(); }
  catch (e) { toast(t('Connection not deleted: {0}', errText(e)), 'err'); }
}
function bindSchedule() {
  els.schedAdd.onclick = saveJob;
  els.schedCancel.onclick = () => editJob(null);
  els.schedRepeat.onchange = () => setHidden(els.schedEveryRow, els.schedRepeat.value !== 'custom');
  els.schedConnSave.onclick = saveScheduleConn;
  els.schedConnClear.onclick = clearScheduleConn;
}
