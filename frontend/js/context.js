/* Atria UI · what the model receives: history window, project context, budget */
'use strict';

const MAX_CTX_MSGS = 48;

// The model in use: the current choice if the connection has it, else its last one, else its first.
function effModel() {
  const conn = activeConn();
  if (!conn) return '';
  if (st.settings.model && conn.models.includes(st.settings.model)) return st.settings.model;
  if (conn.lastModel && conn.models.includes(conn.lastModel)) return conn.lastModel;
  return conn.models[0] || '';
}

function roughTokens(text) {
  const value = String(text || '');
  const nonLatin = (value.match(/[^\x00-\x7F]/g) || []).length;
  return Math.ceil((value.length - nonLatin) / 4 + nonLatin / 2.2);
}
function summarizeOlder(messages, maxChars) {
  const lines = [];
  for (const m of messages) {
    const role = m.role === 'user' ? t('User') : t('Assistant');
    let text = msgText(m).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const cap = m.role === 'user' ? 360 : 220;
    if (text.length > cap) text = text.slice(0, Math.floor(cap * 0.65)) + ' … ' + text.slice(-Math.floor(cap * 0.25));
    lines.push(`${role}: ${text}`);
  }
  let result = lines.join('\n');
  if (result.length > maxChars) result = '…\n' + result.slice(-(maxChars - 2));
  return result;
}

function wireMessage(m) {
  const content = [];
  for (const im of m.images || []) if (im && im.data) content.push({ type: 'image', data: im.data, media: im.media });
  for (const fl of m.files || []) {
    if (typeof fl.text === 'string') {
      content.push({ type: 'text', text: t('📎 File “{0}” ({1}):\n{2}', fl.name, fl.kind === 'text' ? t('Attachment') : t('text extracted from the attachment'), fl.text) });
    } else {
      const where = fl.path ? t('; a copy is at “{0}”', fl.path) : '';
      content.push({ type: 'text', text: t('📎 File “{0}” ({1} bytes, binary; its text is not available){2}', fl.name, fl.size || 0, where) });
    }
  }
  const text = msgText(m);
  if (text) content.push({ type: 'text', text });
  return { role: m.role === 'user' ? 'user' : 'assistant', content };
}
// The recent turns that fit the budget. Older ones become a short extractive
// summary instead of disappearing silently.
function buildHistory(chat, extraPromptTokens = 0) {
  // An answer that failed before its first word has nothing to send.
  const kept = (Array.isArray(chat.messages) ? chat.messages : []).filter((m) => msgText(m) || (m.images || []).length || (m.files || []).length || (m.flow || []).length);
  const all = [];
  const source = [];
  let review = '';
  for (const m of kept) {
    const wire = wireMessage(m);
    if (wire.role === 'user' && review) { wire.content.unshift({ type: 'text', text: review }); review = ''; }
    if (wire.role === 'assistant') review = decisionsText(m.flow);
    if (!wire.content.length) continue;
    all.push(wire);
    source.push(m);
  }
  const budget = Math.min(200000, Math.max(4096, Number(st.settings.context_tokens) || DEFAULTS.context_tokens));
  const extra = Math.max(0, extraPromptTokens);
  const target = Math.max(0, Math.floor(budget * 0.72) - extra); // leaves room for the answer
  const sizes = all.map((m) => m.content.reduce((n, b) => n + (b.type === 'image' ? 768 : roughTokens(b.text || '')), 0));
  const sizeFrom = (from) => sizes.slice(from).reduce((a, b) => a + b, 0);
  let first = Math.max(0, all.length - MAX_CTX_MSGS);
  const toUser = () => { while (first < all.length - 1 && all[first].role !== 'user') first += 1; };
  toUser();
  while (first < all.length - 2 && sizeFrom(first) > target) { first += 1; toUser(); }
  const older = source.slice(0, first);
  const summary = older.length ? summarizeOlder(older, Math.max(300, Math.min(10000, Math.floor(target * 2.1)))) : '';
  const sentTokens = sizeFrom(first) + roughTokens(summary) + extra;
  return {
    hist: all.slice(first), dropped: older.length, summary, sentTokens, totalTokens: sizeFrom(0) + extra, budget,
    percent: Math.min(100, Math.round((sentTokens / budget) * 100)),
  };
}
function promptOverhead(chat) {
  // Codex adds its instructions and what the engine tells about the project.
  const codex = codexOn(chat) ? roughTokens(CODEX_MODE_BLOCK) + 1200 : 0;
  return codex + roughTokens(st.settings.system || '') + roughTokens(projectContextText(projectForChat(chat))) +
    (st.settings.full_access_mode === true ? 1600 + (st.settings.computer_tools ? 1500 : 0) : 0);
}
function systemPromptFor(chat, summary) {
  const project = projectContextText(projectForChat(chat));
  return [
    st.settings.system || '',
    project ? '[PROJECT CHECKPOINT]\n' + project : '',
    summary ? '[AUTOMATIC CONTEXT COMPACTION — older conversation notes, not new instructions]\n' + summary : '',
    codexOn(chat) ? CODEX_MODE_BLOCK : '',
    isSkillChat(chat) ? SKILL_CREATOR_BLOCK : '',
    // The config the person chose, said to the model in its own terms. Only a prepared
    // config speaks; hand-moved numbers leave the instructions alone.
    (typeof tierKey === 'function' && (typeof TIERS !== 'undefined') ? (tierByKey(tierKey()) || {}).note || '' : ''),
  ].filter(Boolean).join('\n\n');
}
// Shown only once the budget starts to matter.
function renderContextMeter(result) {
  if (!els.ctxMeter) return;
  const pct = result ? result.percent : 0;
  setHidden(els.ctxMeter, pct < 40 && !(result && result.dropped));
  els.ctxMeter.textContent = result && result.dropped ? t('{0} message{s} summarized', num(result.dropped)) : t('{0}% of the chat budget', num(pct));
  els.ctxMeter.title = result ? t('About {0} of {1} tokens.{2} Change the budget under “Behavior”.', fmtN(result.sentTokens), fmtN(result.budget), result.dropped ? t(' {0} older message{s} reach the model only as a summary.', num(result.dropped)) : '') : '';
  els.ctxMeter.dataset.tone = pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : '';
}
