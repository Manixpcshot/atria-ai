/* Atria UI · long-term memory: the notes window and saving notes from answers */
'use strict';

function openMemory() {
  els.memInput.value = '';
  els.memSearch.value = '';
  openModal(els.memoryModal);
  return renderMemory();
}
let memNotes = [];
async function renderMemory() {
  try { memNotes = await window.__atria.memory_list() || []; }
  catch (e) {
    memNotes = [];
    els.memList.innerHTML = '';
    els.memList.appendChild(h('div.empty-note', { text: t('Could not read memory: {0}', errText(e)) }));
    return;
  }
  paintMemory();
}
function paintMemory() {
  const q = String(els.memSearch.value || '').trim();
  const shown = [...memNotes].reverse().filter((n) => !q || findMatches(n.title + ' ' + n.content, q).length);
  els.memList.innerHTML = '';
  setHidden(els.memClear, !memNotes.length);
  setHidden(els.memSearch, memNotes.length < 6);
  if (!shown.length) {
    els.memList.appendChild(h('div.empty-note', { text: memNotes.length ? t('No note matches this.')
      : t('Memory is empty. Write a note, or press the memory button under an answer.') }));
  }
  for (const n of shown) {
    els.memList.appendChild(h('div.mem-note', null,
      h('div.mem-copy', null,
        h('b.mem-title', { text: n.title, attrs: { dir: 'auto' } }),
        n.content !== n.title ? h('p.mem-content', { text: n.content, attrs: { dir: 'auto' } }) : null,
        h('small.mem-ts', { text: noteTime(n.ts) })),
      iconButton('trash', t('Delete note'), () => deleteNote(n), 'mem-del')));
  }
}
// The engine writes «2026-12-20 09:12 UTC».
function noteTime(ts) {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d)(?::\d\d)? UTC$/.exec(String(ts || ''));
  return m ? fullDateText(Date.parse(m[1] + 'T' + m[2] + ':00Z')) : String(ts || '');
}
async function addNote() {
  const content = String(els.memInput.value || '').trim();
  if (!content) return;
  try {
    await window.__atria.memory_add({ title: clip(content.split('\n')[0], 60), content });
    els.memInput.value = '';
    await renderMemory();
  } catch (e) { toast(t('Note not saved: {0}', errText(e)), 'err'); }
}
async function deleteNote(n) {
  try {
    const gone = await window.__atria.memory_delete({ title: n.title, content: n.content, ts: n.ts });
    await renderMemory();
    if (!gone) return toast(t('This note was no longer in memory.'), 'warn');
  } catch (e) { return toast(t('Note not deleted: {0}', errText(e)), 'err'); }
  toast(t('Note deleted.'), '', { action: { label: t('Undo'), run: async () => {
    try { await window.__atria.memory_add({ title: n.title, content: n.content }); await renderMemory(); }
    catch (e) { toast(t('Not restored: {0}', errText(e)), 'err'); }
  } } });
}
async function clearMemory() {
  if (!await ask({ title: t('Delete {0} note{s}?', num(memNotes.length)), body: t('All long-term memory is deleted. This cannot be undone.'), yes: t('Delete'), danger: true })) return;
  try { await window.__atria.memory_clear(); await renderMemory(); toast(t('Memory cleared.'), 'ok'); }
  catch (e) { toast(t('Memory not cleared: {0}', errText(e)), 'err'); }
}

/* ---------------- notes out of a conversation ---------------- */

async function extractMemory(text, btn, silent) {
  const conn = activeConn();
  if (connProblem(conn)) { if (!silent) readyToSend(); return; }
  if (btn) btn.disabled = true;
  try {
    const facts = await window.__atria.invoke('memory_extract', { payload: {
      text: String(text || '').slice(0, 12000),
      api_key: conn.key,
      base_url: connBase(conn),
      model: effModel(),
      kind: conn.kind,
      max: 5,
    } });
    const n = Array.isArray(facts) ? facts.length : 0;
    if (!silent) toast(n ? t('{0} note{s} saved to memory.', num(n)) : t('There was nothing lasting to remember in this answer.'), n ? 'ok' : 'warn',
      n ? { action: { label: t('View'), run: openMemory } } : null);
  } catch (e) { if (!silent) toast(t('Notes not saved: {0}', errText(e)), 'err'); }
  finally { if (btn) btn.disabled = false; }
}
// Automatic memory: one small extra request after each answer, about the chat
// that was answered, which may no longer be the open one.
function rememberFrom(chat, answer) {
  if (!st.settings.auto_mem) return;
  const at = chat.messages.indexOf(answer);
  const question = chat.messages.slice(0, at < 0 ? undefined : at).reverse().find((m) => m.role === 'user');
  extractMemory(msgText(answer) + (question ? t('\n\nUser: {0}', msgText(question)) : ''), null, true);
}
function bindMemory() {
  els.memAdd.onclick = addNote;
  els.memInput.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); addNote(); } };
  els.memSearch.oninput = paintMemory;
  els.memClear.onclick = clearMemory;
}
