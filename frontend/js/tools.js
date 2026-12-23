/* Atria UI · tool cards: what the assistant did, and the review of anything
 * that needs the user's approval (file edits, commands, GitHub changes, links) */
'use strict';

const TOOL_META = {
  calculator: ['ماشین‌حساب', 'calc'],
  current_time: ['ساعت و تاریخ', 'clock'],
  remember: ['ذخیره در حافظه', 'memory'],
  recall: ['جست‌وجوی حافظه', 'memory'],
  list_files: ['فهرست فایل‌ها', 'folder'],
  read_file: ['خواندن فایل', 'file'],
  write_file: ['نوشتن فایل', 'edit'],
  edit_file: ['ویرایش فایل', 'edit'],
  extract_text: ['بازیافت متن از فایل', 'file'],
  run_command: ['اجرای دستور', 'terminal'],
  run_code: ['اجرای کد', 'terminal'],
  bash: ['اجرای دستور', 'terminal'],
  system_info: ['اطلاعات سیستم', 'system'],
  open_windows_settings: ['بازکردن تنظیمات ویندوز', 'system'],
  web_search: ['جست‌وجوی وب', 'search'],
  multi_search: ['چند جست‌وجوی وب', 'search'],
  open_web_page: ['خواندن صفحهٔ وب', 'globe'],
  open_url: ['بازکردن در مرورگر', 'globe'],
  download_web_file: ['دانلود فایل وب', 'download'],
  pinterest_tag_images: ['دانلود تصاویر پینترست', 'download'],
  github_search: ['جست‌وجوی GitHub', 'branch'],
  github_get_repository: ['اطلاعات مخزن GitHub', 'branch'],
  github_list_issues: ['فهرست issueهای GitHub', 'branch'],
  github_list_pull_requests: ['فهرست pull requestها', 'branch'],
  github_read_file: ['خواندن فایل GitHub', 'branch'],
  github_propose_change: ['پیش‌نویس تغییر GitHub', 'branch'],
};
function isMcpTool(name) { return String(name || '').startsWith('mcp__'); }
function toolLabel(name) { return isMcpTool(name) ? 'ابزار MCP' : (TOOL_META[name] || ['ابزار'])[0]; }
function toolIcon(name) { return isMcpTool(name) ? 'conn' : (TOOL_META[name] || ['', 'tool'])[1]; }

// The one thing worth reading about a call: the command, path, query or link.
function toolDesc(name, input) {
  const v = (k) => (input && input[k] !== undefined && input[k] !== null ? String(input[k]) : '');
  switch (name) {
    case 'run_command': return v('command');
    case 'run_code': return (v('lang') ? v('lang') + ': ' : '') + clip(v('code').trim().split('\n')[0], 120);
    case 'multi_search': return Array.isArray(input && input.queries) ? input.queries.join(' + ') : '';
    case 'web_search':
    case 'recall': return v('query');
    case 'open_web_page':
    case 'open_url': return v('url');
    case 'download_web_file': return v('url') || v('path');
    case 'extract_text':
    case 'read_file':
    case 'write_file':
    case 'edit_file': return v('path');
    case 'list_files': return v('path') || 'ورک‌اسپیس';
    case 'calculator': return v('expression');
    case 'remember': return v('title') || v('text') || v('content');
    case 'open_windows_settings': return v('page');
    case 'current_time':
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
  const limit = name === 'github_propose_change' ? 36000 : 4000;
  return s.length > limit ? s.slice(0, limit) + '\n… (' + faNum(s.length) + ' نویسه؛ پیش‌نمایش ناقص است)' : s;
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

/* ---------------- the card ---------------- */

function toolCardEl(label, name, input, pending) {
  const card = h('div.tool-card', { cls: pending ? 'pending' : '' },
    h('button.tool-head', { onclick: () => card.classList.toggle('open') },
      iconEl(toolIcon(name), 'tool-ic'),
      h('span.tool-label', { text: label || toolLabel(name) }),
      h('span.tool-desc', { attrs: { dir: 'auto' } }),
      h('span.tool-state'),
      iconEl('chev', 'chev')),
    h('div.tool-io', null,
      h('span.tool-chip', { text: name || '', attrs: { dir: 'ltr' } }),
      h('pre.tool-in.hidden', { attrs: { dir: 'ltr' } }),
      h('pre.tool-out.hidden', { attrs: { dir: 'auto' } })));
  card._name = name || '';
  setToolState(card, pending ? 'در حال آماده‌سازی…' : 'در حال اجرا…');
  if (input !== null && input !== undefined) setToolInput(card, fmtInput(input, name), toolDesc(name, input));
  return card;
}
function setToolState(card, text, tone) {
  const node = card.querySelector('.tool-state');
  node.textContent = text;
  node.dataset.tone = tone || '';
}
function setToolInput(card, text, desc) {
  const node = card.querySelector('.tool-in');
  node.textContent = text || '';
  setHidden(node, !text || text === '{}');
  const line = card.querySelector('.tool-desc');
  line.textContent = desc || '';
  line.title = desc || '';
}
function setToolOutput(card, text) {
  const node = card.querySelector('.tool-out');
  node.textContent = text || '';
  setHidden(node, !text);
}
// Shows a finished call. Used for live results and for saved ones.
function paintToolResult(card, item) {
  card._item = item;
  card.classList.remove('pending');
  const raw = String(item.out || '');
  const review = pendingReview(item.name, raw);
  card.classList.add(item.ok === false ? 'failed' : 'done');
  const diffAt = raw.indexOf(DIFF_HEAD);
  const text = clearMarkerOutput(diffAt >= 0 ? raw.slice(0, diffAt) : raw).replace(STAGED_NOTE, '').trim();
  setToolOutput(card, text);
  if (diffAt >= 0) {
    renderDiff(card, raw);
    setHidden(card.querySelector('.tool-in'), true); // the diff already shows the content
  }
  if (review) paintReview(card, review.kind, review.id);
  else if (item.state) paintDecision(card, item);
  else if (item.ok === false) setToolState(card, 'خطا', 'bad');
  else if (item.ok) setToolState(card, 'انجام شد', 'ok');
  else setToolState(card, 'ناتمام', '');
  if (!review && canUndo(item)) paintUndo(card, item);
}

/* ---------------- diff ---------------- */

const DIFF_HEAD = '--- current\n+++ proposed\n';
const STAGED_NOTE = /^This edit is staged only and has NOT been applied\.[^\n]*\n?/;
const DIFF_MAX_LINES = 600;
function renderDiff(card, rawOutput) {
  const at = String(rawOutput || '').indexOf(DIFF_HEAD);
  if (at < 0 || card.querySelector('.diff-lines')) return;
  const lines = String(rawOutput).slice(at + DIFF_HEAD.length)
    .replace(/\n*Edit applied to [^\n]*\n\[ATRIA_BACKUP:[^\]]+\]\s*$/, '') // the engine's note after an automatic edit
    .trimEnd().split('\n');
  const box = h('pre.diff-lines', { attrs: { dir: 'ltr' } });
  for (const line of lines.slice(0, DIFF_MAX_LINES)) {
    const kind = line[0] === '+' ? 'dl-add' : line[0] === '-' ? 'dl-del' : line[0] === ' ' ? 'dl-ctx' : 'dl-head';
    box.appendChild(mk('div', kind, line));
  }
  if (lines.length > DIFF_MAX_LINES) box.appendChild(h('div.dl-head', { text: `… ${faNum(lines.length - DIFF_MAX_LINES)} خط دیگر نمایش داده نشد`, attrs: { dir: 'rtl' } }));
  card.querySelector('.tool-io').appendChild(box);
}

/* ---------------- approval ---------------- */

// One entry per kind of action the engine only stages. `tools` ties a marker to
// the tool that may produce it, so text read from a file or page cannot fake one.
const REVIEWS = {
  edit: {
    marker: 'PENDING_EDIT', tools: ['write_file', 'edit_file'],
    note: 'فایل هنوز تغییر نکرده است.', yes: 'اعمال تغییر', no: 'رد', busy: 'در حال اعمال…',
    apply: (id) => window.__atria.file_apply_edit({ id }), reject: (id) => window.__atria.file_reject_edit({ id }),
    applied: 'اعمال شد', rejected: 'رد شد', undone: 'برگردانده شد', failed: 'اعمال نشد', retry: true,
  },
  command: {
    marker: 'PENDING_COMMAND', tools: ['run_command', 'run_code'],
    note: 'دستور هنوز اجرا نشده است.', yes: 'اجرا', no: 'رد', busy: 'در حال اجرا…',
    apply: (id) => window.__atria.command_apply_command({ id }), reject: (id) => window.__atria.command_reject_command({ id }),
    applied: 'اجرا شد', rejected: 'رد شد', failed: 'اجرا نشد',
  },
  github: {
    marker: 'PENDING_GITHUB', tools: ['github_propose_change'],
    note: 'هنوز چیزی به GitHub فرستاده نشده است.', yes: 'ارسال به GitHub', no: 'رد', busy: 'در حال ارسال…',
    apply: (id) => window.__atria.github_apply_action({ id }), reject: (id) => window.__atria.github_reject_action({ id }),
    applied: 'به GitHub فرستاده شد', rejected: 'رد شد', failed: 'نتیجه نامشخص',
  },
  url: {
    marker: 'PENDING_URL', tools: ['open_url'],
    note: 'مرورگر هنوز باز نشده است.', yes: 'بازکردن', no: 'رد', busy: 'در حال بازکردن…',
    apply: (id) => window.__atria.open_pending_url({ id }), reject: (id) => window.__atria.reject_pending_url({ id }),
    applied: 'باز شد', rejected: 'رد شد', failed: 'باز نشد',
  },
};
const MARKERS = /\[ATRIA_(?:PENDING_EDIT|PENDING_COMMAND|PENDING_GITHUB|PENDING_URL|BACKUP|GITHUB_APPLIED):[A-Za-z0-9_-]+\]/g;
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
  if (!box) { box = h('div.tool-review', { attrs: { role: 'group', 'aria-label': 'بازبینی' } }); card.appendChild(box); }
  box.innerHTML = '';
  return box;
}
function paintReview(card, kind, id) {
  const spec = REVIEWS[kind];
  const item = card._item;
  card.classList.add('needs-approval', 'open');
  setToolState(card, 'منتظر تأیید تو', 'warn');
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
    try {
      decide('applied', appliedOutput(kind, item.out, String(await spec.apply(id) || '')));
    } catch (e) {
      const message = errText(e);
      if (spec.retry || message.includes('توکن GitHub در تنظیمات ذخیره نشده')) {
        note.textContent = 'انجام نشد: ' + message;
        lock(false);
        return;
      }
      // The engine uses a staged action once. A failed one may still have had an
      // effect, so it is never offered for a second click.
      if (kind === 'github') spec.reject(id).catch(() => {});
      decide('failed', clearMarkerOutput(item.out) + '\n\n' + message);
      reviewBox(card).appendChild(h('span.review-note', { text: kind === 'github'
        ? 'معلوم نیست GitHub تغییر را گرفته یا نه. مخزن را ببین و اگر لازم بود از آتریا پیش‌نویس تازه بخواه.'
        : 'برای تلاش دوباره همین کار را از آتریا بخواه.' }));
    }
  };
  no.onclick = async () => {
    lock(true);
    try {
      await spec.reject(id);
      decide('rejected', clearMarkerOutput(item.out).replace(STAGED_NOTE, ''));
    } catch (e) { note.textContent = 'رد نشد: ' + errText(e); lock(false); }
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
    return (backup ? backup[0] + '\n' : '') + (diffAt >= 0 ? String(before).slice(diffAt) : clearMarkerOutput(before).replace(STAGED_NOTE, ''));
  }
  return clearMarkerOutput(result) || clearMarkerOutput(before);
}
function paintDecision(card, item) {
  const kind = reviewKind(item.name);
  const spec = REVIEWS[kind] || REVIEWS.edit;
  card.classList.remove('needs-approval');
  const box = card.querySelector('.tool-review');
  if (box) box.remove();
  const exit = kind === 'command' && item.state === 'applied' ? /کد خروجی: (-?\d+)/.exec(item.out || '') : null;
  if (exit && exit[1] !== '0') setToolState(card, 'اجرا شد، کد خروجی ' + ltr(exit[1]), 'bad');
  else setToolState(card, spec[item.state] || '', { applied: 'ok', failed: 'bad' }[item.state] || '');
  if (!String(item.out || '').includes(DIFF_HEAD)) setToolOutput(card, clearMarkerOutput(item.out));
}
function canUndo(item) { return reviewKind(item.name) === 'edit' && /\[ATRIA_BACKUP:/.test(item.out || ''); }
function paintUndo(card, item) {
  const backup = /\[ATRIA_BACKUP:([A-Za-z0-9_-]+)\]/.exec(item.out || '');
  if (!backup) return;
  const box = reviewBox(card);
  const note = h('span.review-note', { text: 'نسخهٔ قبلی فایل نگه داشته شده است.', attrs: { role: 'status' } });
  const undo = h('button.btn.review-undo', { text: 'برگرداندن نسخهٔ قبلی', onclick: async () => {
    undo.disabled = true;
    try {
      await window.__atria.file_restore_backup({ id: backup[1] });
      item.state = 'undone';
      item.out = String(item.out).replace(/\[ATRIA_BACKUP:[A-Za-z0-9_-]+\]\n?/, '');
      saveFlowItem(item);
      paintDecision(card, item);
    } catch (e) { note.textContent = 'برگردانده نشد: ' + errText(e); undo.disabled = false; }
  } });
  box.appendChild(note);
  box.appendChild(undo);
}

// The engine answers the model before the user decides, so the model never sees
// what an approved command printed. The next message carries it along.
const DECISION_MAX = 3000;
function decisionsText(flow) {
  const lines = [];
  for (const it of flow || []) {
    if (it.k !== 'p' || !it.state) continue;
    const what = `${it.name} ${it.desc || ''}`.trim();
    if (it.state === 'applied') lines.push(`- approved by the user and executed: ${what}` + (reviewKind(it.name) === 'command' ? '\n' + clip(clearMarkerOutput(it.out), DECISION_MAX) : ''));
    else if (it.state === 'rejected') lines.push(`- rejected by the user, not executed: ${what}`);
    else if (it.state === 'undone') lines.push(`- applied, then undone by the user: ${what}`);
    else lines.push(`- approved, but it failed: ${what}\n` + clip(clearMarkerOutput(it.out).slice(-600), 600));
  }
  return lines.length ? '[ACTION REVIEW — outcome of the actions staged in your previous answer]\n' + lines.join('\n') : '';
}
