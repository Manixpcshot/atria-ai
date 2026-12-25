/* Atria UI · Markdown, for finished messages and for text that is still arriving.
 *
 * Everything is built from DOM nodes and text nodes, so nothing a model or a
 * web page writes can become markup. While text arrives only the last block is
 * parsed again; the blocks before it are never touched. */
'use strict';

(function () {
  const LIST = /^(\s*)([-*+•]|[0-9۰-۹٠-٩]{1,9}[.)])(\s+)(.*)$/;
  const FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
  const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
  const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^ {0,3}>\s?(.*)$/;
  const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

  function el(tag, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  }

  /* ---------------- direction ---------------- */

  // dir="auto" looks at the first letter only, so a Persian sentence that starts
  // with a file name would be laid out left to right. The share of Persian
  // letters decides instead; code and links do not count.
  function direction(text) {
    const plain = String(text).replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ');
    const rtl = (plain.match(/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/g) || []).length;
    const ltr = (plain.match(/[A-Za-z\u00C0-\u024F\u0370-\u052F]/g) || []).length;
    if (!rtl && !ltr) return '';
    return rtl * 3 >= ltr ? (rtl ? 'rtl' : 'ltr') : 'ltr';
  }
  function setDir(node, text) {
    const dir = direction(text);
    if (dir) node.setAttribute('dir', dir);
    return node;
  }

  /* ---------------- inline ---------------- */

  const INLINE = new RegExp([
    /\\([\\`*_{}[\]()#+\-.!~|>])/,                              // 1 escaped sign
    /(`+)(?!`)([\s\S]*?[^`])\2(?!`)/,                           // 2,3 code
    /!?\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+["'][^"']*["'])?\s*\)/, // 4,5 link
    /<(https?:\/\/[^\s<>]+)>/,                                  // 6 <url>
    /(https?:\/\/[^\s<>"'`|]+)/,                                // 7 bare url
    /\*\*(?=\S)([\s\S]*?\S)\*\*(?!\*)/,                         // 8 bold
    /(?<![\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])/, // 9 bold
    /~~(?=\S)([\s\S]*?\S)~~/,                                   // 10 strike
    /(?<![*\p{L}\p{N}])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/,     // 11 italic
    /(?<![\p{L}\p{N}_])_(?=[^\s_])([^_]*?[^\s_])_(?![\p{L}\p{N}_])/, // 12 italic
    /(<br\s*\/?>)/,                                             // 13 break
  ].map((r) => r.source).join('|'), 'giu');

  function link(url, label) {
    const a = el('a', 'lnk');
    a.setAttribute('href', url);
    a.setAttribute('rel', 'noreferrer');
    a.setAttribute('title', url);
    if (label === undefined) { a.setAttribute('dir', 'ltr'); a.textContent = url; } else inline(a, label);
    return a;
  }
  function wrap(tag, text) { const node = el(tag); inline(node, text); return node; }
  function inline(parent, text) {
    const src = String(text);
    const re = new RegExp(INLINE.source, INLINE.flags);
    const plain = (s) => {
      s.split('\n').forEach((line, i) => {
        if (i) parent.appendChild(el('br'));
        if (line) parent.appendChild(document.createTextNode(line));
      });
    };
    let last = 0, m;
    while ((m = re.exec(src))) {
      let node = null, end = re.lastIndex;
      if (m[1] !== undefined) node = document.createTextNode(m[1]);
      else if (m[3] !== undefined) { node = el('code', 'ic'); node.setAttribute('dir', 'auto'); node.textContent = /^ .*\S.* $/.test(m[3]) ? m[3].slice(1, -1) : m[3]; }
      else if (m[5] !== undefined) node = link(m[5], m[4] || m[5]);
      else if (m[6] !== undefined) node = link(m[6]);
      else if (m[7] !== undefined) {
        // The sign that ends a sentence is not part of the address, and neither
        // is a bracket that was opened before it.
        let url = m[7];
        for (;;) {
          const cut = /[.,;:!?'"*_~،؛؟»…]+$/.exec(url);
          if (cut) { url = url.slice(0, cut.index); continue; }
          const end = url[url.length - 1], open = { ')': '(', ']': '[', '}': '{' }[end];
          if (open && url.split(end).length > url.split(open).length) { url = url.slice(0, -1); continue; }
          break;
        }
        if (/^https?:\/\/$/i.test(url)) continue;
        end = m.index + url.length;
        node = link(url);
      } else if (m[8] !== undefined) node = wrap('strong', m[8]);
      else if (m[9] !== undefined) node = wrap('strong', m[9]);
      else if (m[10] !== undefined) node = wrap('del', m[10]);
      else if (m[11] !== undefined) node = wrap('em', m[11]);
      else if (m[12] !== undefined) node = wrap('em', m[12]);
      else node = el('br');
      plain(src.slice(last, m.index));
      parent.appendChild(node);
      last = re.lastIndex = end;
    }
    plain(src.slice(last));
    return parent;
  }

  /* ---------------- blocks ---------------- */

  function indentOf(line) { return /^\s*/.exec(line)[0].replace(/\t/g, '    ').length; }
  function number(marker) {
    return parseInt(marker.replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660), 10);
  }
  function isOrdered(marker) { return !/^[-*+•]$/.test(marker); }
  function tableAt(lines, i) {
    return i + 1 < lines.length && lines[i].includes('|') && lines[i + 1].includes('-') && lines[i + 1].includes('|')
      && TABLE_SEP.test(lines[i + 1]) && splitRow(lines[i]).length === splitRow(lines[i + 1]).length;
  }
  // Whether a line starts something other than plain text.
  function startsBlock(lines, i) {
    const line = lines[i];
    if (HEADING.test(line) || FENCE.test(line) || RULE.test(line) || QUOTE.test(line) || tableAt(lines, i)) return true;
    const m = LIST.exec(line);
    return !!m && !!m[4] && (!isOrdered(m[2]) || number(m[2]) === 1);
  }
  // The line after the code that starts at `i`, and whether the code was closed.
  function fenceEnd(lines, i) {
    const open = FENCE.exec(lines[i])[1];
    for (let k = i + 1; k < lines.length; k++) {
      const m = FENCE.exec(lines[k]);
      if (m && !m[2].trim() && m[1][0] === open[0] && m[1].length >= open.length) return { end: k + 1, closed: true };
    }
    return { end: lines.length, closed: false };
  }

  // Splits text into blocks. `at` is where a block starts, so the live view
  // knows from where to parse again.
  function parse(text) {
    const lines = String(text).split('\n');
    const at = [0];
    for (const l of lines) at.push(at[at.length - 1] + l.length + 1);
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const start = i;
      let m;
      if ((m = FENCE.exec(line))) {
        const { end, closed } = fenceEnd(lines, i);
        const pad = indentOf(line);
        out.push({ t: 'code', at: at[start], lang: (m[2].trim().split(/[\s,{]/)[0] || '').toLowerCase(), file: codeFile(m[2].trim().split(/[\s,{]/)), closed,
          lines: lines.slice(i + 1, closed ? end - 1 : end).map((l) => dedent(l, pad)) });
        i = end;
      } else if ((m = HEADING.exec(line))) {
        out.push({ t: 'h', at: at[start], level: m[1].length, text: m[2] });
        i++;
      } else if (RULE.test(line)) {
        out.push({ t: 'hr', at: at[start] });
        i++;
      } else if (QUOTE.test(line)) {
        const body = [];
        while (i < lines.length && (m = QUOTE.exec(lines[i]))) { body.push(m[1]); i++; }
        out.push({ t: 'quote', at: at[start], text: body.join('\n') });
      } else if (tableAt(lines, i)) {
        const rows = [lines[i], lines[i + 1]];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(lines[i++]);
        out.push({ t: 'table', at: at[start], rows });
      } else if ((m = LIST.exec(line)) && m[4]) {
        const list = readList(lines, i, m);
        out.push({ t: 'list', at: at[start], ...list.block });
        i = list.end;
      } else {
        i++;
        while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) i++;
        out.push({ t: 'p', at: at[start], text: lines.slice(start, i).map((l) => l.trim()).join('\n') });
      }
    }
    return out;
  }
  function dedent(line, by) {
    let n = 0;
    while (n < by && (line[n] === ' ' || line[n] === '\t')) n += 1;
    return line.slice(n);
  }
  function readList(lines, from, first) {
    const base = indentOf(first[1]);
    const ordered = isOrdered(first[2]);
    const items = [];
    let width = 0;
    let i = from;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        let next = i + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next >= lines.length) break;
        const m = LIST.exec(lines[next]);
        const sibling = m && m[4] && isOrdered(m[2]) === ordered && indentOf(m[1]) >= base;
        if (!sibling && indentOf(lines[next]) < base + 2) break;
        items[items.length - 1].push('');
        i = next;
        continue;
      }
      const m = LIST.exec(line);
      const indent = indentOf(line);
      if (m && indent < base + 2 && !RULE.test(line)) {
        if (isOrdered(m[2]) !== ordered) break;
        width = m[1].length + m[2].length + Math.min(m[3].length, 4);
        items.push([m[4]]);
        i++;
      } else if (indent >= base + 2) {
        if (FENCE.test(line)) {
          const { end } = fenceEnd(lines, i);
          while (i < end) items[items.length - 1].push(dedent(lines[i++], width));
        } else { items[items.length - 1].push(dedent(line, width)); i++; }
      } else if (startsBlock(lines, i) || !items.length) break;
      else { items[items.length - 1].push(line.trim()); i++; }
    }
    return { end: i, block: { ordered, start: ordered ? number(first[2]) : 1, items: items.map((x) => x.join('\n')) } };
  }
  function splitRow(line) {
    const cells = [];
    let cell = '', code = false;
    const src = line.trim().replace(/^\|/, '');
    for (let i = 0; i < src.length; i++) {
      if (src[i] === '\\' && src[i + 1] === '|') { cell += '|'; i++; }
      else if (src[i] === '`') { code = !code; cell += '`'; }
      else if (src[i] === '|' && !code) { cells.push(cell.trim()); cell = ''; }
      else cell += src[i];
    }
    if (cell.trim() || !cells.length) cells.push(cell.trim());
    return cells;
  }

  function renderBlock(b, live) {
    if (b.t === 'code') return codeBlock(b, live).node;
    if (b.t === 'h') return setDir(inline(el('h' + Math.min(4, b.level)), b.text), b.text);
    if (b.t === 'hr') return el('hr');
    if (b.t === 'quote') return setDir(renderInto(el('blockquote'), b.text), b.text);
    if (b.t === 'table') return renderTable(b.rows);
    if (b.t === 'list') return renderList(b);
    return setDir(inline(el('p'), b.text), b.text);
  }
  function renderList(b) {
    const list = el(b.ordered ? 'ol' : 'ul');
    if (b.ordered && b.start !== 1) list.setAttribute('start', String(b.start));
    for (const source of b.items) {
      const li = el('li');
      const task = /^\[([ xX])\]\s+/.exec(source);
      const text = task ? source.slice(task[0].length) : source;
      if (task) {
        const done = task[1] !== ' ';
        li.className = 'task-item' + (done ? ' done' : '');
        const box = el('span', 'task ' + (done ? 'done' : 'open'));
        box.setAttribute('role', 'img');
        box.setAttribute('aria-label', done ? t('Finished') : t('Not finished yet'));
        li.appendChild(box);
      }
      const blocks = parse(text);
      blocks.forEach((x, i) => {
        // The first line of an item stands next to its marker.
        if (i === 0 && x.t === 'p') inline(li.appendChild(el('span')), x.text);
        else li.appendChild(renderBlock(x));
      });
      list.appendChild(li);
    }
    return setDir(list, b.items.join('\n'));
  }
  function renderTable(rows) {
    const align = splitRow(rows[1]).map((c) => (/^:.*:$/.test(c) ? 'center' : /:$/.test(c) ? 'end' : ''));
    const table = el('table', 'md-table');
    const row = (tag, source) => {
      const tr = el('tr');
      const cells = splitRow(source);
      align.forEach((side, i) => {
        const text = cells[i] || '';
        const cell = setDir(inline(el(tag), text), text);
        if (side) cell.className = 'to-' + side;
        tr.appendChild(cell);
      });
      return tr;
    };
    table.appendChild(el('thead')).appendChild(row('th', rows[0]));
    const body = table.appendChild(el('tbody'));
    rows.slice(2).forEach((r) => body.appendChild(row('td', r)));
    const box = setDir(el('div', 'md-table-wrap'), rows.join(' '));
    box.appendChild(table);
    return box;
  }

  /* ---------------- code ---------------- */

  const WORDS = new Set(('fn let mut const struct enum impl trait pub use mod match if else while for loop return break continue in as where '
    + 'async await move dyn ref type static crate self super true false def class import from export function var new this try catch finally '
    + 'throw switch case default do elif except lambda yield None True False null undefined void int float str bool string long double char '
    + 'unsigned signed public private protected interface extends implements package func go defer select range nil not and or is with pass '
    + 'raise global del assert then fi done esac echo local end begin elsif unless module require namespace using sizeof typeof instanceof '
    + 'delete final abstract override val when object data get set').split(' '));
  const SQL = new Set(('select from where insert into values update set delete create table index view drop alter add join left right inner outer '
    + 'full on group by order having limit offset union all distinct as and or not null is in exists between like case when then else end '
    + 'primary key foreign references default unique begin commit rollback with returning').split(' '));
  const COMMENTS = {
    hash: 'python py bash sh shell zsh fish yaml yml toml ini ruby rb perl pl r dockerfile docker makefile make cmake powershell ps1 conf nginx env gitignore elixir julia',
    dash: 'sql lua haskell hs ada',
    markup: 'html xml svg vue svelte markdown md',
    none: 'json text txt plain plaintext output log console csv diff patch',
    percent: 'tex latex matlab erlang',
  };
  const FAMILY = {};
  for (const [family, names] of Object.entries(COMMENTS)) for (const n of names.split(' ')) FAMILY[n] = family;
  const PLAIN = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'output', 'log', 'console', 'csv', 'markdown', 'md']);
  const LINE_COMMENT = { hash: '#', dash: '--', percent: '%', slash: '//' };

  // Colours one line. `state` is the comment or string still open from the line
  // before; the new one is returned.
  function colour(parent, src, lang, state) {
    const add = (cls, text) => {
      if (!text) return;
      if (!cls) return parent.appendChild(document.createTextNode(text));
      const s = el('span', cls);
      s.textContent = text;
      parent.appendChild(s);
    };
    if (PLAIN.has(lang) || src.length > 4000) { add('', src); return ''; } // a minified file is one endless line
    if (lang === 'diff' || lang === 'patch') {
      add(/^(\+\+\+|---|diff |index |@@)/.test(src) ? 'c-com' : src[0] === '+' ? 'c-add' : src[0] === '-' ? 'c-del' : '', src);
      return '';
    }
    const family = FAMILY[lang] || 'slash';
    const mark = LINE_COMMENT[family];
    let i = 0;
    let open = state || '';
    let plain = 0;
    const flush = (to) => { add('', src.slice(plain, to)); };
    while (i < src.length || open) {
      if (open) {
        const close = src.indexOf(open, i);
        const end = close < 0 ? src.length : close + open.length;
        flush(i);
        add(open === '*/' || open === '-->' ? 'c-com' : 'c-str', src.slice(i, end));
        i = plain = end;
        if (close < 0) return open;
        open = '';
        continue;
      }
      const rest = src.slice(i);
      if (family === 'markup' && rest.startsWith('<!--')) { open = '-->'; continue; }
      if (family === 'slash' && rest.startsWith('/*')) { open = '*/'; if (rest.indexOf('*/', 2) >= 0) { flush(i); const end = i + rest.indexOf('*/', 2) + 2; add('c-com', src.slice(i, end)); i = plain = end; open = ''; } else { flush(i); add('c-com', rest); return open; } continue; }
      // «#» also starts a colour in CSS and a private field in JavaScript; there
      // it is no comment. In a shell it needs a space before it.
      if (mark && rest.startsWith(mark) && (family !== 'hash' || i === 0 || /\s/.test(src[i - 1])) && !(lang === 'css' && mark === '//')) {
        flush(i); add('c-com', rest); return '';
      }
      const triple = /^("""|''')/.exec(rest);
      if (triple && /^(python|py|toml)$/.test(lang)) {
        const end = rest.indexOf(triple[1], 3);
        flush(i);
        if (end < 0) { add('c-str', rest); return triple[1]; }
        add('c-str', rest.slice(0, end + 3));
        i = plain = i + end + 3;
        continue;
      }
      let m;
      if (/^(rust|rs)$/.test(lang) && rest[0] === "'" && !/^'(\\.[^']*|[^'\\])'/.test(rest)) { i++; continue; } // a lifetime
      if ((m = /^("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/.exec(rest))) {
        flush(i);
        const key = lang === 'json' && /^\s*:/.test(rest.slice(m[0].length));
        add(key ? 'c-typ' : 'c-str', m[0]);
        i = plain = i + m[0].length;
      } else if (rest[0] === '`' && family === 'slash') { flush(i); add('c-str', rest); return '`'; }
      else if ((m = /^\d[\w.]*/.exec(rest))) { flush(i); add('c-num', m[0]); i = plain = i + m[0].length; }
      else if ((m = /^[A-Za-z_$][\w$]*/.exec(rest))) {
        const word = m[0];
        const key = lang === 'sql' ? SQL.has(word.toLowerCase()) : family !== 'markup' && WORDS.has(word);
        const type = !key && lang !== 'sql' && family !== 'markup' && /^[A-Z]/.test(word);
        if (key || type) { flush(i); add(key ? 'c-kw' : 'c-typ', word); plain = i + word.length; }
        i += word.length;
      } else i++;
    }
    flush(src.length);
    return '';
  }

  /* the file a block stands for, so a download keeps the language's own name */

  // Extension of a language. A name the model gave the block wins over this.
  const CODE_EXT = {
    python: 'py', py: 'py', python3: 'py', javascript: 'js', js: 'js', node: 'js', jsx: 'jsx', mjs: 'mjs', cjs: 'cjs',
    typescript: 'ts', ts: 'ts', tsx: 'tsx', json: 'json', jsonc: 'jsonc', json5: 'json5', yaml: 'yml', yml: 'yml',
    toml: 'toml', ini: 'ini', conf: 'conf', env: 'env', properties: 'properties', xml: 'xml', html: 'html', htm: 'html',
    css: 'css', scss: 'scss', sass: 'sass', less: 'less', vue: 'vue', svelte: 'svelte', astro: 'astro', markdown: 'md',
    md: 'md', mdx: 'mdx', txt: 'txt', text: 'txt', plain: 'txt', plaintext: 'txt', output: 'txt', console: 'txt', log: 'log',
    csv: 'csv', tsv: 'tsv', jsonl: 'jsonl', bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', fish: 'fish', powershell: 'ps1',
    ps1: 'ps1', ps: 'ps1', batch: 'bat', bat: 'bat', cmd: 'bat', sql: 'sql', sqlite: 'sql', rs: 'rs', rust: 'rs', go: 'go',
    golang: 'go', java: 'java', kt: 'kt', kotlin: 'kt', swift: 'swift', c: 'c', h: 'h', cpp: 'cpp', cxx: 'cpp', hpp: 'hpp',
    cc: 'cc', cs: 'cs', csharp: 'cs', vb: 'vb', rb: 'rb', ruby: 'rb', php: 'php', pl: 'pl', perl: 'pl', lua: 'lua', r: 'r',
    dart: 'dart', scala: 'scala', groovy: 'groovy', elixir: 'ex', exs: 'exs', erlang: 'erl', haskell: 'hs', hs: 'hs',
    zig: 'zig', nim: 'nim', julia: 'jl', ocaml: 'ml', solidity: 'sol', elm: 'elm', clojure: 'clj', coffee: 'coffee',
    fsharp: 'fs', tcl: 'tcl', awk: 'awk', sed: 'sed', vim: 'vim', matlab: 'm', tex: 'tex', latex: 'tex', svg: 'svg',
    graphql: 'graphql', proto: 'proto', tf: 'tf', terraform: 'tf', nix: 'nix', diff: 'diff', patch: 'patch',
    dockerfile: 'dockerfile', docker: 'dockerfile', makefile: 'make', cmake: 'cmake', gradle: 'gradle',
  };
  // Backwards, for a block that only named its file: app.py is Python.
  const EXT_LANG = {};
  for (const [name, ext] of Object.entries(CODE_EXT)) if (!EXT_LANG[ext]) EXT_LANG[ext] = name;

  const FILEISH = /^[\w.\-+]{1,80}\.[A-Za-z0-9]{1,7}$/;

  // `app.py` in “```python app.py”, “```=notes.txt”, or the name as the language.
  function codeFile(tokens) {
    for (const tk of tokens) {
      const clean = String(tk || '').replace(/^[=:/~]+/, '').split(/[\\/]/).pop();
      if (FILEISH.test(clean)) return clean;
    }
    return '';
  }

  // Models often name the file in a first comment line: “# app.py”.
  function codeNamedIn(lines) {
    for (const line of lines.slice(0, 4)) {
      if (/https?:\/\//.test(line) || !/^\s*(?:\/\/+|#|--|\/\*|%)/.test(line)) continue;
      const said = line.replace(/^\s*(?:\/\/+|#|--|\/\*|%+>?)\s*(?:file|filename|path)?\s*:?\s*/i, '');
      for (const tk of said.split(/[\s"'`,()\[\]{}<>]+/)) {
        if (FILEISH.test(tk) && /\.[A-Za-z][A-Za-z0-9]{0,6}$/.test(tk)) return tk.split(/[\\/]/).pop();
      }
    }
    return '';
  }

  // What the block is called, and what its header says.
  function codeTarget(b, lines) {
    let file = b.file || codeNamedIn(lines || []);
    let lang = (b.lang || '').toLowerCase().replace(/^[=:/~]+/, '');
    if (!file && lang && FILEISH.test(lang) && lang.includes('.')) file = lang;
    if (file && (!lang || FILEISH.test(lang))) lang = EXT_LANG[(file.split('.').pop() || '').toLowerCase()] || '';
    const ext = CODE_EXT[lang] || (lang && /^[a-z][a-z0-9]{0,7}$/.test(lang) ? lang : 'txt');
    return { file, name: file || `code.${ext}`, label: lang || 'code' };
  }

  // The download itself. The engine opens the system “Save” dialog, so the file
  // goes where the person chooses; in a plain browser the page saves it here.
  async function saveCode(button, name, lines) {
    const text = lines.join('\n');
    button.classList.add('busy');
    try {
      const path = window.__atria && window.__atria.invoke
        ? await window.__atria.invoke('code_save', { text, suggestedName: name }) : null;
      if (path) { toast(t('Saved: {0}', ltr(String(path).split(/[\\/]/).pop())), 'ok'); return true; }
      if (path === null && window.__atria && window.__atria.invoke) return false;   // cancelled
    } catch (e) { /* not the desktop shell: fall through to the browser */ }
    return browserSave(name, text);
  }

  function browserSave(name, text) {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return true;
  }

  function codeBlock(b, live) {
    const node = el('div', 'code-block');
    node.setAttribute('dir', 'ltr');
    const head = node.appendChild(el('div', 'code-head'));
    // The header says what the code is, and keeps the name it was given.
    const shown = codeTarget(b, b.lines);
    node.dataset.ext = shown.name.split('.').pop();
    head.appendChild(el('span', 'code-lang')).textContent = shown.label;
    if (shown.file && shown.file !== shown.label) head.appendChild(el('span', 'code-file')).textContent = shown.file;
    const acts = head.appendChild(el('div', 'code-acts'));
    const copy = acts.appendChild(el('button', 'code-copy'));
    copy.type = 'button';
    copy.textContent = t('Copy');
    // The code leaves as a file of its own kind: Python becomes a .py file.
    const dl = acts.appendChild(el('button', 'code-copy code-dl'));
    dl.type = 'button';
    dl.title = t('Download');
    dl.setAttribute('aria-label', t('Download'));
    dl.appendChild(iconEl('download'));
    dl.addEventListener('click', () => saveCode(dl, codeTarget(b, source).name, source));
    // In Codex a shell block can go to the terminal, where the user runs it.
    if (/^(bash|sh|shell|zsh|console|terminal|cmd|bat|batch)$/i.test(b.lang || '')) {
      const run = el('button', 'code-copy code-run');
      run.type = 'button';
      run.textContent = t('To the terminal');
      run.addEventListener('click', () => openTerminal(shellLine(source.join('\n'))));
      acts.insertBefore(run, copy);
    }
    const box = node.appendChild(el('div', 'code-lines'));
    let source = [];
    const states = [];
    copy.addEventListener('click', async () => {
      if (!await copyWithFeedback(copy, source.join('\n'))) return;
      copy.textContent = t('Copied');
      setTimeout(() => { copy.textContent = t('Copy'); }, 1400);
    });
    // Rewrites the lines that changed. Text only grows at its end, so usually
    // that is the last line and the new ones.
    const update = (lines, animate) => {
      let from = 0;
      while (from < source.length && from < lines.length && source[from] === lines[from]) from++;
      while (box.children.length > from) box.removeChild(box.lastChild);
      for (let i = from; i < lines.length; i++) {
        const row = el('div', 'code-line' + (animate && i >= source.length ? ' anim' : ''));
        row.appendChild(el('span', 'ln')).textContent = String(i + 1);
        states[i] = colour(row.appendChild(el('span', 'lc')), lines[i], b.lang, i ? states[i - 1] : '');
        box.appendChild(row);
      }
      source = lines.slice();
    };
    update(b.lines, live);
    return { node, update };
  }

  /* ---------------- whole text ---------------- */

  function renderInto(parent, text) {
    for (const b of parse(text)) parent.appendChild(renderBlock(b));
    return parent;
  }
  function renderAll(parent, text) {
    parent.innerHTML = '';
    return renderInto(parent, text);
  }

  // A message that grows. push(delta) adds text; done() is called once at the end.
  const FADE_MS = 420;
  function createLiveStream(parent) {
    let text = '';
    let from = 0;      // where the last block starts
    let last = null;   // that block's { t, node, update, lang }
    let ages = [];     // [when, how long the block's text was before it]
    let shown = 0;
    // What was written in the last moment fades in. The block is drawn anew with
    // every piece, so each piece goes on from where its fade had come.
    function fadeNew(node, isNew) {
      if (calm()) return;
      const now = performance.now();
      const all = node.textContent.length;
      ages = isNew ? [] : ages.filter(([at]) => now - at < FADE_MS);
      const start = isNew ? 0 : shown;
      shown = all;
      if (all > start) ages.push([now, start]);
      if (!ages.length) return;
      const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const texts = [];
      for (let pos = 0; walk.nextNode(); pos += walk.currentNode.length) texts.push([walk.currentNode, pos]);
      for (const [text, pos] of texts.reverse()) {
        if (pos + text.length <= ages[0][1]) break;
        for (let i = ages.length - 1; i >= 0; i--) {
          const at = ages[i][1] - pos;
          if (at >= text.length) continue;
          const part = at > 0 ? text.splitText(at) : text;
          const span = document.createElement('span');
          span.className = 'ink';
          span.style.animationDelay = Math.round(ages[i][0] - now) + 'ms';
          part.replaceWith(span);
          span.appendChild(part);
          if (at <= 0) break;
        }
      }
    }
    function push(delta) {
      text += delta;
      const blocks = parse(text.slice(from));
      if (!blocks.length) return;
      blocks.forEach((b, i) => {
        if (i === 0 && last) {
          if (b.t === 'code' && last.update && last.lang === b.lang) { last.update(b.lines, true); return; }
          const node = b.t === 'code' ? codeBlock(b, true) : { node: renderBlock(b) };
          if (b.t !== 'code') fadeNew(node.node, false);
          parent.replaceChild(node.node, last.node);
          last = { ...node, lang: b.lang };
          return;
        }
        const made = b.t === 'code' ? codeBlock(b, true) : { node: renderBlock(b) };
        if (b.t !== 'code') fadeNew(made.node, true);
        parent.appendChild(made.node);
        last = { ...made, lang: b.lang };
      });
      from += blocks[blocks.length - 1].at;
    }
    return { push, done() {}, isEmpty: () => !text.trim() };
  }

  // One block of code on its own, for the file viewer.
  const code = (text, lang) => codeBlock({ lang, lines: text.split('\n') }, false).node;

  window.md = { parse, inline, renderAll, createLiveStream, direction, code };
})();
