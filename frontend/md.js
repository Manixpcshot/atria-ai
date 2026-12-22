/* Atria — safe markdown streaming renderer (v0.2: incremental).
 *
 * - No HTML from the model is ever injected (escapes first).
 * - Supports: headings, bold/italic/strike, inline + fenced code, links,
 *   bullet/numbered lists, blockquotes, hr, and bare URLs.
 * - Streaming: `createLiveStream(el)` grows a message **incrementally** —
 *   finished blocks are frozen, code lines are appended one-by-one with a
 *   line-in animation and never re-rendered (no full-block refresh).
 * - Markup matches the Dawn CSS contract: `.md p/h1..h4/ul/ol/blockquote`,
 *   `code.ic`, `a.lnk`, and `.code-block > .code-head + .code-lines`.
 */
(function (global) {
  'use strict';

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------------- inline ---------------- */

  function renderInline(text) {
    let s = esc(text);

    // inline code — protect contents from further transforms
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (_, c) {
      codes.push(c);
      return '\u0000CODE' + (codes.length - 1) + '\u0000';
    });

    // bold / italic / strike
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    // links [text](url) — only http(s)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a class="lnk" href="$2" target="_blank" rel="noreferrer">$1</a>');

    // bare URLs
    s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)]+)/g,
      '$1<a class="lnk" href="$2" target="_blank" rel="noreferrer">$2</a>');

    // restore inline code
    s = s.replace(/\u0000CODE(\d+)\u0000/g, function (_, i) {
      return '<code class="ic">' + codes[+i] + '</code>';
    });
    return s;
  }

  /* ---------------- syntax highlighting (per line) ---------------- */

  const KW = [
    'fn','let','mut','const','struct','enum','impl','trait','pub','use','mod','match',
    'if','else','while','for','loop','return','break','continue','in','as','where',
    'async','await','move','dyn','ref','type','static','crate','self','super','true','false',
    'def','class','import','from','export','function','var','new','this','try','catch',
    'finally','throw','switch','case','default','do','elif','except','lambda','yield',
    'None','True','False','null','undefined','void','int','float','str','bool','string',
    'long','double','char','unsigned','signed','public','private','protected',
  ];
  const KW_SET = new Set(KW);

  function highlightLine(src) {
    let out = '';
    const re = /(\/\/.*$|#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)/gm;
    let last = 0, m;
    while ((m = re.exec(src))) {
      out += esc(src.slice(last, m.index));
      if (m[1]) out += '<span class="c-com">' + esc(m[1]) + '</span>';
      else if (m[2]) out += '<span class="c-str">' + esc(m[2]) + '</span>';
      else if (m[3]) out += '<span class="c-num">' + esc(m[3]) + '</span>';
      else if (m[4]) {
        out += KW_SET.has(m[4])
          ? '<span class="c-kw">' + esc(m[4]) + '</span>'
          : /^[A-Z]/.test(m[4])
            ? '<span class="c-typ">' + esc(m[4]) + '</span>'
            : esc(m[4]);
      }
      last = re.lastIndex;
    }
    out += esc(src.slice(last));
    return out;
  }

  /* ---------------- block parsing ---------------- */

  // Split markdown into [{t:'prose'|'code', text, lang?, closed?}].
  // Handles unclosed fences mid-stream.
  function parseBlocks(text) {
    const out = [];
    let pos = 0;
    const re = /(^|\n)[ \t]*(`{3,}|~{3,})[ \t]*([^\n`]*)\n?/g;
    let m;
    while ((m = re.exec(text))) {
      const fence = m[2];
      const lang = (m[3] || '').trim().toLowerCase();
      const contentStart = re.lastIndex;
      const close = new RegExp('\\n[ \\t]*' + fence[0] + '{' + fence.length + ',}[ \\t]*(\\n|$)');
      const rest = text.slice(contentStart);
      const cm = rest.match(close);
      const code = cm ? rest.slice(0, cm.index) : rest;
      const end = cm ? contentStart + cm.index + cm[0].length : text.length;
      const prose = text.slice(pos, m.index + (m[1] ? 1 : 0));
      if (prose.trim()) out.push({ t: 'prose', text: prose });
      out.push({ t: 'code', text: code, lang, closed: !!cm });
      pos = end;
      re.lastIndex = end;
    }
    const tail = text.slice(pos);
    if (tail.trim()) out.push({ t: 'prose', text: tail });
    return out;
  }

  function extractCodeBlocks(text) {
    return parseBlocks(text).filter(function (b) { return b.t === 'code'; });
  }

  /* ---------------- block rendering ---------------- */

  function codeShell(lang) {
    const el = document.createElement('div');
    el.className = 'code-block';
    const head = document.createElement('div');
    head.className = 'code-head';
    const langEl = document.createElement('span');
    langEl.className = 'code-lang';
    langEl.textContent = lang || 'code';
    const copy = document.createElement('button');
    copy.className = 'code-copy';
    copy.textContent = 'کپی';
    copy.addEventListener('click', function () {
      const code = Array.prototype.map.call(
        el.querySelectorAll('.code-line .lc'),
        function (n) { return n.textContent; }
      ).join('\n');
      navigator.clipboard.writeText(code).then(function () {
        copy.textContent = 'کپی شد ✓';
        copy.classList.add('ok');
        setTimeout(function () { copy.textContent = 'کپی'; copy.classList.remove('ok'); }, 1200);
      });
    });
    head.appendChild(langEl);
    head.appendChild(copy);
    el.appendChild(head);
    const lines = document.createElement('div');
    lines.className = 'code-lines';
    el.appendChild(lines);
    return el;
  }

  function lineEl(src, num, animate) {
    const line = document.createElement('div');
    line.className = 'code-line' + (animate ? ' anim' : '');
    const ln = document.createElement('span');
    ln.className = 'ln';
    ln.textContent = String(num);
    const lc = document.createElement('span');
    lc.className = 'lc';
    lc.innerHTML = highlightLine(src);
    line.appendChild(ln);
    line.appendChild(lc);
    return line;
  }

  function codeLineList(block) {
    let list = block.text.split('\n');
    if (block.closed && list[list.length - 1] === '') list = list.slice(0, -1);
    if (!list.length) list = [''];
    return list;
  }

  function buildCode(block, animate) {
    const el = codeShell(block.lang);
    const lines = el.querySelector('.code-lines');
    codeLineList(block).forEach(function (src, i) {
      const lel = lineEl(src, i + 1, animate);
      if (!block.closed && i === codeLineList(block).length - 1) lel.classList.add('partial');
      lines.appendChild(lel);
    });
    return el;
  }

  /* v0.28.0: tables + task lists + nested lists */

  function isTableSep(line) {
    return /(^|\|)\s*:?-{2,}/.test(line) && /^\s*[|:\- ]+\s*$/.test(line);
  }
  function splitRow(line) {
    return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '')
      .split('|').map(function (c) { return c.trim(); });
  }
  function renderTable(rows) {
    const wrap = document.createElement('div');
    wrap.className = 'md-table-wrap';
    const t = document.createElement('table');
    t.className = 'md-table';
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    splitRow(rows[0]).forEach(function (c) {
      const th = document.createElement('th');
      th.setAttribute('dir', 'auto');
      th.innerHTML = renderInline(c);
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    t.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (let i = 2; i < rows.length; i++) {
      const tr = document.createElement('tr');
      splitRow(rows[i]).forEach(function (c) {
        const td = document.createElement('td');
        td.setAttribute('dir', 'auto');
        td.innerHTML = renderInline(c);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    t.appendChild(tbody);
    wrap.appendChild(t);
    return wrap;
  }

  function renderList(lines) {
    const items = [];
    lines.forEach(function (l) {
      const m = l.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
      if (m) items.push({ indent: m[1].replace(/\t/g, '  ').length, text: m[2] });
    });
    const first = lines.find(function (l) { return l.trim(); }) || '';
    const ul = document.createElement(/^\s*\d+[.)]\s+/.test(first) ? 'ol' : 'ul');
    let openLi = null;
    items.forEach(function (it) {
      if (it.indent > 0 && openLi) {
        if (!openLi.__nested) {
          openLi.__nested = document.createElement('ul');
          openLi.appendChild(openLi.__nested);
        }
        const li2 = document.createElement('li');
        li2.setAttribute('dir', 'auto');
        li2.innerHTML = renderInline(it.text);
        openLi.__nested.appendChild(li2);
        return;
      }
      const li = document.createElement('li');
      li.setAttribute('dir', 'auto');
      const task = it.text.match(/^\[( |x|X)\]\s+(.*)$/);
      if (task) {
        const done = task[1].toLowerCase() === 'x';
        const cb = document.createElement('span');
        cb.className = 'task ' + (done ? 'done' : 'open');
        cb.textContent = done ? '\u2713' : '';
        li.appendChild(cb);
        const span = document.createElement('span');
        span.innerHTML = renderInline(task[2]);
        li.appendChild(span);
      } else {
        li.innerHTML = renderInline(it.text);
      }
      ul.appendChild(li);
      openLi = li;
    });
    return ul;
  }

  function renderProseLines(el, t) {
    if (/^---+$/.test(t)) { el.appendChild(document.createElement('hr')); return; }
    if (/^#{1,6}\s/.test(t)) {
      const level = Math.min(6, (t.match(/^#+/) || ['#'])[0].length);
      const h = document.createElement('h' + level);
      h.setAttribute('dir', 'auto');
      h.innerHTML = renderInline(t.replace(/^#+\s*/, ''));
      el.appendChild(h);
      return;
    }
    if (/^>\s?/.test(t)) {
      const q = document.createElement('blockquote');
      q.setAttribute('dir', 'auto');
      q.innerHTML = renderInline(t.replace(/^>\s?/gm, ''));
      el.appendChild(q);
      return;
    }
    const lines = t.split('\n');
    const listRe = /^\s*(?:[-*+]|\d+[.)])\s+/;
    if (lines.every(function (l) { return !l.trim() || listRe.test(l); }) &&
        lines.some(function (l) { return listRe.test(l); })) {
      el.appendChild(renderList(lines));
      return;
    }
    const p = document.createElement('p');
    p.setAttribute('dir', 'auto');
    p.innerHTML = renderInline(t).replace(/\n/g, '<br>');
    el.appendChild(p);
  }

  function renderPara(text) {
    const el = document.createElement('div');
    el.className = 'para';
    const chunks = text.split(/\n{2,}/);
    for (const chunk of chunks) {
      const t = chunk.trim();
      if (!t) continue;
      const lines = t.split('\n');
      let i = 0;
      while (i < lines.length) {
        if (lines[i].indexOf('|') !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
          const rows = [lines[i]];
          i++;
          while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1) { rows.push(lines[i]); i++; }
          el.appendChild(renderTable(rows));
          continue;
        }
        const buf = [];
        while (i < lines.length && !(lines[i].indexOf('|') !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
          buf.push(lines[i]); i++;
        }
        const sub = buf.join('\n').trim();
        if (sub) renderProseLines(el, sub);
      }
    }
    return el;
  }

  function renderBlock(block, animate) {
    return block.t === 'code' ? buildCode(block, animate) : renderPara(block.text);
  }

  /* ---------------- public API ---------------- */

  function render(el, text) { el.innerHTML = renderInline(text); }

  // Full render (history / final). `el` should sit inside a `.bubble`.
  function renderAll(el, text) {
    el.innerHTML = '';
    el.classList.add('md');
    const blocks = parseBlocks(text);
    if (!blocks.length) return;
    blocks.forEach(function (b) { el.appendChild(renderBlock(b, true)); });
  }

  // Incremental live renderer: push deltas as they arrive.
  // Completed blocks are frozen; code lines are appended one-by-one —
  // existing lines are never re-rendered (no per-line refresh).
  function createLiveStream(el) {
    el.classList.add('md');
    let text = '';
    const parts = []; // per-block: {el, t, raw}

    function syncCode(part, block) {
      const linesBox = part.el.querySelector('.code-lines');
      const list = codeLineList(block);
      const hasPartial = !block.closed;
      // create missing line elements (with anim)
      while (linesBox.children.length < list.length) {
        linesBox.appendChild(lineEl(list[linesBox.children.length], linesBox.children.length + 1, true));
      }
      // drop excess (rare: block closed and trailing blank trimmed)
      while (linesBox.children.length > list.length) {
        linesBox.removeChild(linesBox.lastChild);
      }
      // only the trailing line can still change
      const lastEl = linesBox.children[list.length - 1];
      lastEl.querySelector('.lc').innerHTML = highlightLine(list[list.length - 1]);
      for (let k = 0; k < linesBox.children.length; k++) {
        linesBox.children[k].classList.toggle('partial', hasPartial && k === list.length - 1);
      }
    }

    function push(delta) {
      text += delta;
      const blocks = parseBlocks(text);
      while (parts.length > blocks.length) {
        const p = parts.pop();
        if (p && p.el.parentNode) p.el.parentNode.removeChild(p.el);
      }
      blocks.forEach(function (block, i) {
        let part = parts[i];
        if (!part) {
          const bel = renderBlock(block, true);
          el.appendChild(bel);
          part = parts[i] = { el: bel, t: block.t, raw: block.text };
          return;
        }
        if (part.raw === block.text) return;
        part.raw = block.text;
        if (block.t === 'prose') {
          // paragraphs: cheap re-render inside this block only
          const fresh = renderPara(block.text);
          part.el.innerHTML = fresh.innerHTML;
        } else {
          syncCode(part, block);
        }
      });
    }

    function done() {
      const pendings = el.querySelectorAll('.code-line.partial');
      for (let i = 0; i < pendings.length; i++) pendings[i].classList.remove('partial');
    }

    return { push: push, done: done, isEmpty: function () { return !text.trim(); } };
  }

  global.md = {
    render: render,
    renderAll: renderAll,
    renderInline: renderInline,
    createLiveStream: createLiveStream,
    parseBlocks: parseBlocks,
    extractCodeBlocks: extractCodeBlocks,
  };
})(window);
