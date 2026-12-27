/* Atria UI · the app search (Ctrl+K).
 *
 * The first version read every message of every chat on every keystroke, folding the text
 * five times over as it went. On a short history that is fine; on a year of agent chats it
 * is a second of frozen window per letter, which is what people noticed. This version:
 *
 *  - folds each chat's text ONCE and keeps it, keyed by a cheap revision (message count,
 *    title, last timestamp, last length), so typing again after a change only re-folds the
 *    chat that changed;
 *  - answers from titles immediately, and looks through the bodies in small time slices
 *    (~8 ms) that give the window back between them, so typing never blocks the page;
 *  - cancels the running scan the moment a new letter arrives — no stale list appearing
 *    over a newer one;
 *  - ranks: a title hit beats a body hit, a recent chat beats an old one, and a chat where
 *    all the words sit together beats one where they are scattered;
 *  - keeps the exact offset of every hit, because foldText() replaces characters one for
 *    one, so the snippet can highlight the real letters from the original text.
 */
'use strict';


const AppSearch = (() => {
  const cache = new Map();           // chatId -> { rev, titleFold, parts: [{ fold, raw, role, ts }] }
  const stats = { jobs: 0, slices: 0, folds: 0, chars: 0, hits: 0, cached: 0, cancelled: 0 };
  const MAX_WORDS = 6;               // a longer query than this is not a search, it is a paste
  const SNIP = 88;                   // the width of the excerpt around a hit

  const now = () => (window.performance && performance.now ? performance.now() : Date.now());

  function revOf(c) {
    const list = c.messages || [];
    const last = list[list.length - 1];
    return [list.length, c.title || '', (last && last.ts) || 0,
      String((last && (last.plain || last.text)) || '').length, (last && last.error) ? 1 : 0].join('|');
  }

  function entryOf(c) {
    const rev = revOf(c);
    const held = cache.get(c.id);
    if (held && held.rev === rev) { stats.cached += 1; return held; }
    const parts = [];
    const list = c.messages || [];
    for (let i = 0; i < list.length; i++) {
      const raw = msgText(list[i]);
      if (!raw) continue;
      parts.push({ i, role: list[i].role === 'user' ? 'user' : 'ai', ts: list[i].ts || 0, raw, fold: foldText(raw) });
    }
    stats.folds += 1; stats.chars += parts.reduce((n, p) => n + p.fold.length, 0);
    const made = { rev, titleFold: foldText(c.title || ''), parts };
    cache.set(c.id, made);
    if (cache.size > 500) cache.delete(cache.keys().next().value); // the oldest chat falls out first
    return made;
  }

  function words(q) {
    return String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, MAX_WORDS).map(foldText);
  }

  // Where all the words of the query sit inside one folded string. null = not all of them.
  function spread(hay, list) {
    const at = [];
    for (const w of list) {
      const found = hay.indexOf(w);
      if (found < 0) return null;
      at.push(found);
    }
    return at;
  }

  function daysOld(ts) { return Math.max(0, (Date.now() - (ts || 0)) / 86400000); }

  // One chat, fully scored. Returns null when the chat does not hold the whole query.
  // Words are looked for in the folded text; because foldText() keeps the length, every
  // offset it gives is also the offset in the original text.
  function scoreChat(c, list) {
    const e = entryOf(c);
    const inTitle = spread(e.titleFold, list);
    let best = null;
    for (const p of e.parts) {
      const at = spread(p.fold, list);
      if (!at) continue;
      const span = Math.max(...at) - Math.min(...at);
      const score = 1000 - Math.min(span, 900) - p.i * 2;   // together, and early in the chat
      if (!best || score > best.score) best = { score, p, at };
    }
    if (!inTitle && !best) return null;
    let score = Math.max(0, 60 - daysOld(chatTime(c)) / 2);
    if (inTitle) score += e.titleFold.startsWith(list[0]) ? 100 : 60;
    if (best) {
      score += 30;
      if (best.p.role === 'user') score += 12;             // what the person asked beats an echo
      if (Math.min(...best.at) < 400) score += 8;          // near the start of the answer
    }
    if (list.length > 1) score += 6 * (list.length - 1);   // everything matched, not just one word
    const where = best ? best.p : null;
    return {
      id: c.id, chat: c, score,
      mi: where ? where.i : 0,
      title: c.title || t('Untitled'),
      titleAt: inTitle ? Math.min(...inTitle) : -1,
      raw: where ? where.raw : '',
      fold: where ? where.fold : '',
      at: where ? Math.min(...best.at) : 0,
      role: where ? where.role : '',
      ts: where ? where.ts : chatTime(c),
    };
  }

  // A slice of the excerpt around the hit, with the letters of the hit marked.
  function snippet(hit, list) {
    const raw = String(hit.raw || '');
    if (!raw) return { before: '', mark: '', after: '' };
    const fold = hit.fold || foldText(raw);
    const start = Math.max(0, Math.min(hit.at, Math.max(0, fold.length - 1)));
    let len = 1;
    for (const w of list) if (fold.startsWith(w, start)) { len = w.length; break; }
    const end = Math.min(raw.length, start + Math.max(1, len));
    const from = Math.max(0, start - Math.round(SNIP / 3));
    const to = Math.min(raw.length, end + SNIP - (start - from));
    // Newlines and runs of spaces become one space, but the space on either side of the
    // marked word stays put: trimming it is what used to glue "the" onto "snow".
    const flat = (s) => s.replace(/\s+/g, ' ');
    return {
      before: (from > 0 ? '…' : '') + flat(raw.slice(from, start)),
      mark: flat(raw.slice(start, end)),
      after: flat(raw.slice(end, to)) + (to < raw.length ? '…' : ''),
    };
  }

  /* -------- the job: scan in slices, cancel on a new letter -------- */

  function job(query) {
    const list = words(query);
    const chats = st.chats.slice().sort((a, b) => chatTime(b) - chatTime(a));
    let at = 0;
    const found = [];
    const out = {
      done: !list.length,
      results: found,
      scanned: () => at,
      total: chats.length,
      // Work until the budget is gone. One chat per step at the most: a chat with a huge
      // answer is where the old code lost the frame.
      step(budget) {
        if (out.done) return true;
        const stop = now() + (budget || 8);
        do {
          const hit = scoreChat(chats[at], list);
          if (hit) { found.push(hit); stats.hits += 1; }
          at += 1;
        } while (at < chats.length && now() < stop);
        if (at >= chats.length) {
          out.done = true;
          found.sort((a, b) => b.score - a.score);
        }
        return out.done;
      },
    };
    stats.jobs += 1;
    return out;
  }

  return {
    job, words, snippet, stats,
    // Titles and actions only: what can be answered without reading any message.
    quick(query) {
      const list = words(query);
      const hits = st.chats.map((c) => {
        const e = cache.get(c.id);
        const fold = e ? e.titleFold : foldText(c.title || '');
        const at = list.length ? spread(fold, list) : null;
        if (!list.length || at) {
          return { id: c.id, chat: c, title: c.title || t('Untitled'), titleAt: at ? Math.min(...at) : -1,
            mi: 0, raw: '', at: 0, score: 50 + Math.max(0, 40 - daysOld(chatTime(c)) / 2) };
        }
        return null;
      }).filter(Boolean).sort((a, b) => b.score - a.score);
      return hits;
    },
    drop(id) { if (id) cache.delete(id); else cache.clear(); },
    size() { return cache.size; },
  };
})();
