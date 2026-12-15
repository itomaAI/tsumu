/* Tsumu — 本文の描画（小さな Markdown）。
   すべて一度エスケープしてから組み立てるので、本文の HTML は実行されない。
   チェックボックスは data-line（本文の行番号）を持ち、押すと本文のその行を書き換える。 */

import { TAG_RE, normTag, refLabel, excerpt } from './model.js';

/* 参照 [[id]] の相手を引く関数。画面側が setResolver で渡す（無ければ「見つからない」扱い） */
let resolveMemo = () => null;
export function setResolver(fn) { resolveMemo = fn; }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeUrl(u) {
  const s = String(u).trim();
  if (/^(https?:|mailto:)/i.test(s)) return s;
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(s)) return s;
  return null;
}

/** 1 行ぶんのインライン要素。コードスパンを先に退避してから他を処理する */
export function inline(src) {
  const stash = [];
  const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;
  let s = String(src);

  s = s.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
  s = s.replace(/\[\[([0-9a-z]{6,24})\]\]/g, (_, id) => {
    const m = resolveMemo(id);
    return keep(m
      ? `<a class="ref" href="#" data-ref="${id}" title="${esc(excerpt(m.body, 80))}">${refLabel(m.createdAt)}</a>`
      : `<a class="ref missing" href="#" data-ref="${id}" title="見つからないメモ（消えたか、まだ同期されていない）">消えたメモ</a>`);
  });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
    const u = safeUrl(url);
    return u ? keep(`<img src="${esc(u)}" alt="${esc(alt)}" loading="lazy">`) : m;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) => {
    const u = safeUrl(url);
    return u ? keep(`<a href="${esc(u)}" target="_blank" rel="noopener">${esc(text)}</a>`) : m;
  });
  s = s.replace(/https?:\/\/[^\s<>()（）「」]+[^\s<>()（）「」.,、。!?！？]/g, (u) =>
    keep(`<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, ''))}</a>`));

  s = esc(s);
  // esc の後なので、タグの文字は &... にならない範囲（TAG_RE が < > " ' を含まない）で当てる
  s = s.replace(TAG_RE, (m, pre, t) => {
    const tag = normTag(t);
    if (/^\d+$/.test(tag)) return m;
    return `${pre}<a class="tag" data-tag="${tag}" href="#">#${tag}</a>`;
  });
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  s = s.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)]);
}

/** 本文全体。返り値は HTML 文字列。
    箇条書きは行頭の字下げで入れ子にする（空白 2 つ＝1 段。タブは空白 2 つと数える）。
    子のリストは親の <li> の中に入れるので、親の <li> は次の兄弟が来るまで閉じない */
export function render(body) {
  const lines = String(body || '').split('\n');
  const out = [];
  let i = 0;
  let para = [];
  const stack = [];      // 開いているリスト { kind: 'ul'|'ol', indent, li }（外側から順）

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const closeTop = () => {
    const t = stack.pop();
    if (t.li) out.push('</li>');
    out.push(`</${t.kind}>`);
  };
  const closeList = () => { while (stack.length) closeTop(); };
  const widthOf = (ws) => ws.replace(/\t/g, '  ').length;
  const listItem = (indent, kind, attrs, html) => {
    flushPara();
    while (stack.length && stack[stack.length - 1].indent > indent) closeTop();
    let top = stack[stack.length - 1];
    if (top && top.indent === indent && top.kind !== kind) { closeTop(); top = stack[stack.length - 1]; }
    if (!top || top.indent < indent) {
      out.push(`<${kind}>`);              // 新しい段（親の <li> が開いていれば、その中に入る）
      top = { kind, indent, li: false };
      stack.push(top);
    } else if (top.li) {
      out.push('</li>');                   // 同じ段の兄弟
    }
    out.push(`<li${attrs}>${html}`);
    top.li = true;
  };

  while (i < lines.length) {
    const line = lines[i];

    // コードブロック
    const fence = line.match(/^```\s*([\w+-]*)\s*$/);
    if (fence) {
      flushPara(); closeList();
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    let m;
    if ((m = line.match(/^([ \t]*)[-*+] \[( |x|X)\] (.*)$/))) {
      const done = m[2] !== ' ';
      listItem(widthOf(m[1]), 'ul', ` class="task${done ? ' done' : ''}"`,
        `<div class="task-line"><button class="check" data-line="${i}" aria-pressed="${done}"></button><span>${inline(m[3])}</span></div>`);
    } else if ((m = line.match(/^([ \t]*)[-*+] (.*)$/))) {
      listItem(widthOf(m[1]), 'ul', '', inline(m[2]));
    } else if ((m = line.match(/^([ \t]*)(\d+)[.)] (.*)$/))) {
      listItem(widthOf(m[1]), 'ol', ` value="${m[2]}"`, inline(m[3]));
    } else if ((m = line.match(/^(#{1,3}) (.+)$/))) {
      flushPara(); closeList();
      out.push(`<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`);
    } else if ((m = line.match(/^> ?(.*)$/))) {
      flushPara(); closeList();
      const buf = [m[1]];
      while (i + 1 < lines.length && /^> ?/.test(lines[i + 1])) buf.push(lines[++i].replace(/^> ?/, ''));
      out.push(`<blockquote>${buf.map(inline).join('<br>')}</blockquote>`);
    } else if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      flushPara(); closeList();
      out.push('<hr>');
    } else if (!line.trim()) {
      flushPara(); closeList();
    } else {
      closeList();
      para.push(line);
    }
    i++;
  }
  flushPara(); closeList();
  return out.join('');
}

/** チェックボックスの行を反転した本文を返す */
export function toggleTask(body, lineNo) {
  const lines = String(body).split('\n');
  const l = lines[lineNo];
  if (l == null) return body;
  lines[lineNo] = l.replace(/^(\s*[-*] \[)( |x|X)(\])/, (_, a, c, b) => a + (c === ' ' ? 'x' : ' ') + b);
  return lines.join('\n');
}