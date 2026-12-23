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
  else els.messages.scrollTo({ top: els.messages.scrollHeight, behavior: 'smooth' });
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

/* ---------------- steps of an answer (thinking + tools) ---------------- */

function thinkStepEl(item) {
  return h('div.step', null, h('div.step-text', { text: item.text || item.title || '', attrs: { dir: 'auto' } }));
}
function roundChipEl(text) { return h('div.round-chip', { text }); }

function flowItemEl(item) {
  if (item.k === 't') return thinkStepEl(item);
  if (item.k !== 'p') return roundChipEl(item.text || 'مرحلهٔ بعد');
  const card = toolCardEl(item.title, item.name, null, false);
  let input = null;
  try { input = JSON.parse(item.in); } catch { /* cut or missing */ }
  setToolInput(card, item.in, item.desc || toolDesc(item.name, input));
  paintToolResult(card, item);
  return card;
}
function tookText(ms) {
  const sec = Math.round(Number(ms || 0) / 1000);
  if (sec < 1) return '';
  return sec < 60 ? faNum(sec) + ' ثانیه' : `${faNum(Math.floor(sec / 60))} دقیقه` + (sec % 60 ? ` و ${faNum(sec % 60)} ثانیه` : '');
}
// «۳ ابزار · ۲ فکر»
function flowSummary(flow) {
  const tools = flow.filter((x) => x.k === 'p').length;
  const thoughts = flow.filter((x) => x.k === 't').length;
  return [tools ? faNum(tools) + ' ابزار' : '', thoughts ? faNum(thoughts) + ' فکر' : ''].filter(Boolean).join(' · ') || faNum(flow.length) + ' گام';
}
function runPanelEl() {
  const box = h('div.run-panel', null,
    h('button.run-head', { onclick: () => box.classList.toggle('open') },
      h('span.run-orb'),
      h('span.run-title'),
      h('span.run-now', { attrs: { dir: 'auto' } }),
      iconEl('chev', 'chev')),
    h('div.run-body', null, h('div.flow')));
  return box;
}
function historyPanelEl(flow, took) {
  const box = runPanelEl();
  box.querySelector('.run-title').textContent = 'روند کار';
  box.querySelector('.run-now').textContent = [flowSummary(flow), tookText(took)].filter(Boolean).join(' · ');
  const list = box.querySelector('.flow');
  for (const item of flow) list.appendChild(flowItemEl(item));
  // Something still waits for the user: it must not hide in a closed panel.
  box.classList.toggle('open', flowNeedsReview(flow));
  return box;
}

/* ---------------- one message ---------------- */

function imageStrip(images) {
  const shown = (images || []).filter((im) => im && im.data);
  if (!shown.length) return null;
  return h('div.msg-imgs', null, shown.map((im) =>
    h('img.msg-img', { alt: im.name || 'تصویر پیوست', src: 'data:' + im.media + ';base64,' + im.data })));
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
function aiMark() { return h('div.avatar', { attrs: { 'aria-hidden': 'true' } }, h('img', { src: 'logo.svg', alt: '' })); }

function messageEl(m) {
  const text = msgText(m);
  if (m.role === 'user') {
    return h('div.msg.user', null, h('div.stack', null,
      imageStrip(m.images),
      fileStrip(m.files),
      text ? h('div.bubble', null, markdownEl(text)) : null,
      messageFoot(m, text)));
  }
  const wrap = h('div.msg.ai', null, aiMark(), h('div.stack', null,
    m.flow && m.flow.length ? historyPanelEl(m.flow, m.took) : null,
    imageStrip(m.images),
    text ? h('div.bubble', null, markdownEl(text)) : null,
    m.error || m.failed || m.stopped ? endCardEl(m) : null,
    messageFoot(m, text)));
  return wrap;
}
// Actions under a message. They stay visible for the last answer and appear on
// hover or keyboard focus for the others.
function messageFoot(m, text) {
  const foot = h('div.msg-actions');
  if (text) {
    const copy = iconButton('copy', m.role === 'user' ? 'کپی پیام' : 'کپی پاسخ', () => copyWithFeedback(copy, text), 'msg-act act-copy');
    copy.appendChild(iconEl('check', 'done-ic'));
    foot.appendChild(copy);
    if (m.role !== 'user') {
      if (st.settings.speech_out !== false) {
        const say = iconButton('speaker', 'خواندن پاسخ با صدا', () => speak(text, say), 'msg-act act-speak');
        foot.appendChild(say);
      }
      const keep = iconButton('memory', 'سپردن نکته‌های این پاسخ به حافظه', () => extractMemory(text, keep), 'msg-act act-memory');
      foot.appendChild(keep);
    }
  }
  const meta = [m.ts ? whenText(m.ts) : ''];
  if (m.usage && (m.usage.in || m.usage.out)) meta.push(`${fmtN(m.usage.in)} توکن ورودی، ${fmtN(m.usage.out)} خروجی`);
  foot.appendChild(h('span.msg-meta', { text: meta.filter(Boolean).join(' · '), title: fullDateText(m.ts) }));
  return foot;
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
    copy.appendChild(h('code', { text: clip(reason, 600), attrs: { dir: 'auto' } }));
  } else copy.appendChild(h('b', { text: 'پاسخ را متوقف کردی.' }));
  card.appendChild(copy);
  if (!m.failed) card.appendChild(h('button.btn.retry-btn', { onclick: retryLast }, iconEl('retry'), m.error ? 'تلاش دوباره' : 'پاسخ از نو'));
  return card;
}
function explainRunError(raw) {
  const text = String(raw || '');
  const code = Number((/api error \((\d{3})\)/i.exec(text) || [])[1] || 0);
  if (code === 508) return 'کار به سقف ۶۴ مرحله رسید. آن را به چند پیام کوچک‌تر بشکن.';
  if (code === 422 && /output limit/i.test(text)) return 'پاسخ به سقف طول رسید. سقف را در تنظیمات بالاتر ببر یا ادامه‌اش را بخواه.';
  if (code || /network error/i.test(text)) return explainConnError(text, activeConn());
  return 'پاسخ کامل نشد.';
}

/* ---------------- the whole conversation ---------------- */

// scroll: 'force' jumps to the end; 'keep' leaves the reader where they are,
// and follows only if they were already at the end.
function renderHistory(scroll = 'force') {
  const chat = currentChat();
  const top = els.messages.scrollTop;
  const stick = nearBottom();
  els.messages.innerHTML = '';
  const live = st.run && chat && st.run.chatId === chat.id ? st.run.view : null;
  const filled = !!(chat && (chat.messages.length || live));
  setHidden(els.empty, filled);
  if (els.frame) els.frame.classList.toggle('home', !filled);
  if (!chat) return;
  for (const m of chat.messages) els.messages.appendChild(messageEl(m));
  if (live) els.messages.appendChild(live.wrap);
  if (scroll === 'force' || stick) forceScrollBottom(true);
  else els.messages.scrollTop = top;
  updateScrollButton();
  renderContextMeter(chat.messages.length ? buildHistory(chat, promptOverhead(chat)) : null);
}

/* ---------------- speech ---------------- */

function speak(text, btn) {
  if (!('speechSynthesis' in window)) return toast('این سیستم صدای خواندن متن ندارد.', 'warn');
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
  } catch (e) { toast('خواندن با صدا ممکن نشد: ' + errText(e), 'err'); }
}
