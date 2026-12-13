/* Tsumu — スレッド表示（1 枚のメモを中心に、つながりを並べる）
     上: 祖先（根から順に。返信をたどって上る）
     中: そのメモ ＋「続きを書く」欄（ここで書いたものは、このメモへの返信になる）
     下: 返信の木（古い順・入れ子）、そのあと被参照（本文の [[id]] でこのメモを指しているもの）
   描画の部品（memoHtml）は app.js から受け取る。メモの見た目を 1 か所で決めるため */

import { ancestorsOf, refLabel } from './model.js';

const MAX_DEPTH = 6;   // これより深い返信は字下げを止める（画面幅を食い尽くさないため）

export function threadHtml({ id, byId, graph, memoHtml, icons, isMac }) {
  const focus = byId.get(id);
  if (!focus) {
    return `<div class="thread"><div class="thread-head"><button class="back" data-act="close-thread">${icons.chevL}<span>タイムライン</span></button></div>
      <div class="blank">このメモは見つかりません（消えたか、まだ同期されていません）。</div></div>`;
  }
  const out = [];
  out.push(`<div class="thread"><div class="thread-head"><button class="back" data-act="close-thread">${icons.chevL}<span>タイムライン</span></button><span class="thread-title">スレッド</span></div>`);

  // 祖先
  const anc = ancestorsOf(focus, byId);
  if (anc.length) {
    out.push('<div class="chain">');
    for (const a of anc) {
      if (a.missing) out.push(`<div class="ghost">消えたメモへの返信</div>`);
      else out.push(memoHtml(a, { variant: 'ancestor', noContext: true }));
    }
    out.push('</div>');
  }

  // 中心
  out.push(memoHtml(focus, { variant: 'focus', noContext: anc.length > 0 }));
  out.push(`<div class="reply-box" data-re="${focus.id}">
      <textarea rows="1" spellcheck="false" placeholder="続きを書く…"></textarea>
      <div class="composer-bar"><span class="grow"></span><span class="counter"></span>
      <button class="post" data-act="post-reply" disabled>続ける <kbd>${isMac ? '⌘' : 'Ctrl'}↵</kbd></button></div></div>`);

  // 返信の木
  const kids = graph.replies.get(focus.id) || [];
  if (kids.length) {
    out.push(`<div class="thread-sec">返信 <span>${countTree(focus.id, graph)}</span></div><div class="tree">`);
    const walk = (m, depth, seen) => {
      out.push(`<div class="branch" style="--depth:${Math.min(depth, MAX_DEPTH)}">${memoHtml(m, { variant: 'reply', noContext: true })}</div>`);
      for (const c of graph.replies.get(m.id) || []) if (!seen.has(c.id)) { seen.add(c.id); walk(c, depth + 1, seen); }
    };
    const seen = new Set([focus.id]);
    for (const k of kids) { seen.add(k.id); walk(k, 0, seen); }
    out.push('</div>');
  }

  // 被参照
  const back = graph.backlinks.get(focus.id) || [];
  if (back.length) {
    out.push(`<div class="thread-sec">このメモを参照している <span>${back.length}</span></div>`);
    out.push(back.map((m) => memoHtml(m, { variant: 'backlink' })).join(''));
  }
  if (!kids.length && !back.length) {
    out.push(`<div class="thread-empty">まだ何もつながっていません。<br>上の欄で続きを書くか、ほかのメモから <b>[[</b> で参照できます。</div>`);
  }
  out.push('</div>');
  return out.join('');
}

export function countTree(id, graph, seen = new Set()) {
  let n = 0;
  for (const c of graph.replies.get(id) || []) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    n += 1 + countTree(c.id, graph, seen);
  }
  return n;
}

export { refLabel };