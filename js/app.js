/* Tsumu — 画面の実体。
   正は保存層（Itera では VFS、単体では IndexedDB）。画面はメモリ上の Map を描き、保存は後から追いつく。 */

import { makeMemo, dayKey, dayHeading, timeLabel, stamp, extractTags, tagTree, parseQuery, matches, countChars, hasTag, buildGraph, refLabel, excerpt } from './model.js';
import { createStore } from './store.js';
import { render, toggleTask, setResolver } from './render.js';
import { ICONS, paintIcons } from './icons.js';
import { countByDay, renderStats, renderHeat, renderCal, renderTags } from './side.js';
import { openSettings, runSync, applyAppearance, syncLabel } from './settings.js';
import { threadHtml } from './thread.js';
import * as gistCodec from './gist.js';

const DATA_DIR = 'user/appdata/tsumu';
const PAGE = 150;
const PROMPTS = [
  'いま、何を考えている？',
  '思いついたことを、ひとつ。',
  '今日、気づいたこと',
  'あとで考えたいこと',
  '書きかけでいい。',
  '小さな石を、ひとつ積む。'
];
const $ = (id) => document.getElementById(id);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const modKey = (e) => (isMac ? e.metaKey : e.ctrlKey);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const now = new Date();
export const app = {
  store: null,
  memos: new Map(),
  graph: { replies: new Map(), backlinks: new Map() },
  meta: { tombstones: {} },
  filter: { q: '', tag: '', day: '', memo: '' },   // memo = スレッド表示の中心
  ym: [now.getFullYear(), now.getMonth()],
  collapsed: new Set(),
  unfolded: new Set(),   // 開いた長いメモ（覚えるのはこの画面の間だけ）
  limit: PAGE,
  editing: null,
  freshId: null,
  focusReply: false,
  syncing: false
};
setResolver((id) => app.memos.get(id) || null);

/* ========================================================
   描画
   ======================================================== */
function noFilter() { const f = app.filter; return !f.q.trim() && !f.tag && !f.day; }

function visible() {
  const pq = parseQuery(app.filter.q);
  const list = [];
  for (const m of app.memos.values()) {
    if (app.filter.day && dayKey(m.createdAt) !== app.filter.day) continue;
    if (app.filter.tag && !hasTag(m, app.filter.tag)) continue;
    if (!matches(m, pq)) continue;
    list.push(m);
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

const FOLD_CHARS = 400;   // これ以上の字数（空白・改行を除く。入力欄の「n 字」と同じ数え方）で折りたたむ
const foldLabel = (open, chars) => (open ? 'たたむ' : `続きを読む（${chars} 字）`);

/** その場で開け閉めする（一覧は描き直さないので、読んでいる位置が動かない） */
function toggleFold(article, m) {
  const open = !app.unfolded.has(m.id);
  if (open) app.unfolded.add(m.id); else app.unfolded.delete(m.id);
  article.querySelector('.fold').classList.toggle('closed', !open);
  const btn = article.querySelector('.fold-btn');
  btn.textContent = foldLabel(open, countChars(m.body));
  btn.setAttribute('aria-expanded', String(open));
  // 長い本文の末尾でたたむと、メモが画面の上へ消える。そのときだけ頭まで戻す
  if (!open && article.getBoundingClientRect().top < 0) article.scrollIntoView({ block: 'center' });
}

/**
 * 1 枚のメモ。variant: 'timeline'（既定）| 'ancestor' | 'focus' | 'reply' | 'backlink'
 * noContext: 返信先の行（↳ …）を出さない（スレッドの中では上下の並びがそれを示すので）
 */
function memoHtml(m, { dateInTime = false, variant = 'timeline', noContext = false } = {}) {
  const edited = m.updatedAt - m.createdAt > 60000;
  const title = `作成 ${stamp(m.createdAt)}${edited ? `\n更新 ${stamp(m.updatedAt)}` : ''}\nクリックでスレッドを開く`;
  const inThread = variant !== 'timeline';
  const t = dateInTime || inThread ? refLabel(m.createdAt) : timeLabel(m.createdAt);

  let context = '';
  if (m.re && !noContext) {
    const p = app.memos.get(m.re);
    context = `<a class="reply-to" href="#" data-open="${m.re}">${ICONS.reply}<b>${p ? refLabel(p.createdAt) : '消えたメモ'}</b><span>${p ? esc(excerpt(p.body, 40)) : ''}</span></a>`;
  }
  let links = '';
  if (variant !== 'focus' && variant !== 'reply') {   // 木の中では子がすぐ下に並ぶので、数は要らない
    const nr = (app.graph.replies.get(m.id) || []).length;
    const nb = (app.graph.backlinks.get(m.id) || []).length;
    if (nr || nb) {
      links = `<a class="links" href="#" data-open="${m.id}">${nr ? `${ICONS.reply}<span>返信 ${nr}</span>` : ''}${nb ? `${ICONS.link}<span>参照 ${nb}</span>` : ''}</a>`;
    }
  }
  // 長いメモは畳む。スレッドの中心と検索中は畳まない（読みに来た本文・当たった語を隠さないため）
  const chars = countChars(m.body);
  const foldable = chars >= FOLD_CHARS && variant !== 'focus' && !app.filter.q.trim();
  const open = app.unfolded.has(m.id);
  const content = foldable
    ? `<div class="fold${open ? '' : ' closed'}">${render(m.body)}</div><button class="fold-btn" data-act="fold" aria-expanded="${open}">${foldLabel(open, chars)}</button>`
    : render(m.body);
  return `<article class="memo v-${variant}${m.pinned ? ' pinned' : ''}${m.id === app.freshId ? ' fresh' : ''}" data-id="${m.id}">
    <a class="time" href="#" data-open="${m.id}" title="${title}">${t}</a><div class="rail"></div>
    <div class="body">${context}${content}${links}</div>
    <div class="actions">
      <button class="icon-btn small" data-act="reply" title="続きを書く（返信）">${ICONS.reply}</button>
      <button class="icon-btn small" data-act="link" title="このメモを参照して書く">${ICONS.link}</button>
      <button class="icon-btn small" data-act="pin" title="${m.pinned ? 'ピンを外す' : 'ピン留め'}">${ICONS.pin}</button>
      <button class="icon-btn small" data-act="edit" title="編集（ダブルクリック）">${ICONS.edit}</button>
      <button class="icon-btn small" data-act="copy" title="本文をコピー">${ICONS.copy}</button>
      <button class="icon-btn small" data-act="delete" title="削除">${ICONS.trash}</button>
    </div></article>`;
}

function renderTimeline() {
  const tl = $('timeline');
  const threading = !!app.filter.memo;
  $('main').classList.toggle('threading', threading);
  if (threading) {
    tl.innerHTML = threadHtml({ id: app.filter.memo, byId: app.memos, graph: app.graph, memoHtml, icons: ICONS, isMac });
    if (app.focusReply) { app.focusReply = false; requestAnimationFrame(() => $('input').focus()); }
    app.freshId = null;
    return;
  }
  const list = visible();
  if (!app.memos.size) {
    tl.innerHTML = `<div class="blank"><div class="mark">${ICONS.mark}</div>まだ何も積まれていません。<br>最初のひとつを、上の欄に。</div>`;
    return;
  }
  if (!list.length) {
    tl.innerHTML = `<div class="blank">当たるメモはありません。</div>`;
    return;
  }
  const html = [];
  const plain = noFilter();
  const pinned = plain ? list.filter((m) => m.pinned) : [];
  const rest = plain ? list.filter((m) => !m.pinned) : list;
  if (pinned.length) {
    html.push(`<section class="day"><div class="day-head"><b>ピン留め</b><span class="count">${pinned.length}</span></div>`);
    html.push(pinned.map((m) => memoHtml(m, { dateInTime: true })).join(''), '</section>');
  }
  const shown = rest.slice(0, app.limit);
  const today = dayKey(Date.now());
  let cur = null;
  const dayCount = new Map();
  for (const m of rest) { const k = dayKey(m.createdAt); dayCount.set(k, (dayCount.get(k) || 0) + 1); }
  for (const m of shown) {
    const k = dayKey(m.createdAt);
    if (k !== cur) {
      if (cur) html.push('</section>');
      const h = dayHeading(k, today);
      html.push(`<section class="day"><div class="day-head"><b>${h.main}</b><span>${h.sub}</span><span class="count">${dayCount.get(k)}</span></div>`);
      cur = k;
    }
    html.push(memoHtml(m));
  }
  if (cur) html.push('</section>');
  if (rest.length > shown.length) html.push(`<button class="more" id="more">さらに ${Math.min(PAGE, rest.length - shown.length)} 件（残り ${rest.length - shown.length}）</button>`);
  tl.innerHTML = html.join('');
  highlight(tl, parseQuery(app.filter.q).terms);
  app.freshId = null;
}

/* 書く場所は上の入力欄ひとつに固定する。スレッドを開いている間は、そこで書いたものが中心のメモへの返信になる
   （以前はスレッドの中に別の欄を出していたが、書く位置が動くのが落ち着かない、という声で改めた） */
function replyTarget() {
  const id = app.filter.memo;
  return id && !app.replyDetached && app.memos.has(id) ? id : '';
}

/** 入力欄の上の「〜への返信」の札。× で返信をやめ、ひとつの投稿として積める（スレッドからは出ない） */
function renderReplyChip() {
  const chip = $('reply-chip');
  const id = replyTarget();
  const inThread = !!app.filter.memo && app.memos.has(app.filter.memo);
  $('composer').classList.toggle('replying', !!id);
  $('post').firstChild.nodeValue = id ? '続ける ' : '積む ';
  if (id) {
    const m = app.memos.get(id);
    chip.innerHTML = `${ICONS.reply}<b>${refLabel(m.createdAt)}</b><span>${esc(excerpt(m.body, 30))}</span><em>への返信</em>` +
      `<button type="button" data-chip="detach" title="返信にしない（ひとつの投稿として積む）">${ICONS.x}</button>`;
  } else if (inThread) {
    chip.innerHTML = `<button type="button" class="reattach" data-chip="attach">${ICONS.reply}このメモへの返信にする</button>`;
  } else {
    chip.innerHTML = '';
  }
  chip.classList.toggle('hidden', !id && !inThread);
}

/** 検索語に印を付ける（描いた後の文字だけを相手にする。HTML は壊さない） */
function highlight(root, terms) {
  if (!terms.length) return;
  const re = new RegExp(terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('.body') && !n.parentElement.closest('code') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const s = n.nodeValue;
    re.lastIndex = 0;
    if (!re.test(s)) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    s.replace(re, (m, i) => {
      frag.append(s.slice(last, i));
      const mark = document.createElement('span');
      mark.className = 'hl'; mark.textContent = m;
      frag.append(mark);
      last = i + m.length;
    });
    frag.append(s.slice(last));
    n.replaceWith(frag);
  }
}

function renderSide() {
  const all = [...app.memos.values()];
  const counts = countByDay(all);
  renderStats($('stats'), all, counts);
  renderHeat($('heat'), $('heat-range'), counts, app.filter.day, (k) => pickDay(k));
  renderCal($('cal'), $('cal-label'), app.ym, counts, app.filter.day, (k) => pickDay(k));
  renderTags($('tags'), tagTree(all), app.filter.tag, app.collapsed,
    (t) => setFilter({ tag: app.filter.tag.toLowerCase() === t.toLowerCase() ? '' : t }),
    (t) => { app.collapsed.has(t) ? app.collapsed.delete(t) : app.collapsed.add(t); saveUi(); renderSide(); });
  $('sync-state').textContent = syncLabel(app);
}

function renderFilters() {
  const f = app.filter;
  const chips = [];
  if (f.tag) chips.push(`<span class="chip">#${esc(f.tag)}<button data-clear="tag" title="外す">${ICONS.x}</button></span>`);
  if (f.day) {
    const h = dayHeading(f.day);
    chips.push(`<span class="chip">${h.main}${h.sub && h.main.length < 4 ? ' ' + h.sub : ''}<button data-clear="day" title="外す">${ICONS.x}</button></span>`);
  }
  if (!noFilter()) chips.push(`<span class="result-count">${visible().length} 件</span>`);
  $('filters').innerHTML = chips.join('');
  $('filters').classList.toggle('hidden', !chips.length);
  $('input').placeholder = replyTarget() ? '続きを書く…' : f.tag ? `#${f.tag} に積む…` : app.prompt;
}

app.renderAll = function () {
  app.graph = buildGraph(app.memos.values());
  renderSide();
  renderFilters();
  renderReplyChip();
  if (!app.editing) renderTimeline();
};

/* ========================================================
   絞り込み・スレッドと「戻る」
   ======================================================== */
function setFilter(patch, { declare = true } = {}) {
  if (!('memo' in patch)) patch = { ...patch, memo: '' };   // 絞り込みを変えたらスレッドから出る
  if (patch.memo !== app.filter.memo) app.replyDetached = false;   // 別のスレッドに入ったら、また返信が既定
  Object.assign(app.filter, patch);
  app.limit = PAGE;
  if (patch.day) {
    const [y, m] = patch.day.split('-').map(Number);
    app.ym = [y, m - 1];
  }
  closeDrawer();
  app.editing = null;
  app.renderAll();
  $('main').scrollTop = 0;
  if (declare) declareRoute();
}

function pickDay(k) { setFilter({ day: app.filter.day === k ? '' : k }); }

/** スレッドを開く。focusReply なら入力欄に入る（入力欄はそのまま「続きを書く」欄になる） */
function openThread(id, { focusReply = false } = {}) {
  if (app.editing) finishEdit(true);
  app.focusReply = focusReply;
  setFilter({ memo: id });
}

function routeOf(f) {
  const p = new URLSearchParams();
  if (f.memo) p.set('memo', f.memo);
  else {
    if (f.tag) p.set('tag', f.tag);
    if (f.day) p.set('day', f.day);
  }
  return p.toString() ? `?${p}` : '?view=all';
}

let lastRoute = null;
function declareRoute() {
  const route = routeOf(app.filter);
  if (route === lastRoute) return;
  lastRoute = route;
  if (hasHostNav()) {
    try { window.MetaOS.nav.declare(route); } catch (e) { /* 申告できなくても画面は動く */ }
    return;
  }
  // 単体ホスト: 自分で History に積む。URL にも出すので ?tag=… や ?memo=… をそのままブックマークできる
  try {
    const url = route === '?view=all' ? location.pathname : location.pathname + route;
    if (history.state?.tsumu === undefined) history.replaceState({ tsumu: route }, '', url);
    else history.pushState({ tsumu: route }, '', url);
  } catch (e) { /* 履歴に積めなくても画面は動く */ }
}

function hasHostNav() { return !!(window.MetaOS?.nav && typeof window.MetaOS.nav.declare === 'function'); }

function applyRoute(uri) {
  const p = new URLSearchParams(String(uri || '').split('?')[1] || '');
  const next = { tag: p.get('tag') || '', day: p.get('day') || '', memo: p.get('memo') || '' };
  lastRoute = routeOf(next);
  const f = app.filter;
  if (next.tag === f.tag && next.day === f.day && next.memo === f.memo) return;
  setFilter(next, { declare: false });
}

/* ========================================================
   メモの操作
   ======================================================== */
function touch(m, patch) {
  const next = { ...m, ...patch, updatedAt: Date.now() };
  app.memos.set(m.id, next);
  app.store.put(next);
  return next;
}

function post() {
  const input = $('input');
  let body = input.value.replace(/\s+$/, '').replace(/^\n+/, '');
  if (!body.trim()) return;
  const re = replyTarget();
  if (!re && app.filter.tag && !hasTag({ body }, app.filter.tag)) body += (body.includes('\n') ? '\n' : ' ') + '#' + app.filter.tag;
  const memo = re ? { ...makeMemo(body), re } : makeMemo(body);
  app.memos.set(memo.id, memo);
  app.store.put(memo);
  input.value = '';
  onComposerInput();
  app.store.setSecret('draft', '');
  app.freshId = memo.id;
  app.prompt = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
  if (app.filter.memo) {
    // スレッドの中: その場に留まる。積んだものは下の木（返信なら）か、タイムラインに入る
    app.renderAll();
    if (!re) toast('ひとつの投稿として積みました');
    input.focus();
    return;
  }
  if (app.filter.day && app.filter.day !== dayKey(memo.createdAt)) app.filter.day = '';
  if (!matches(memo, parseQuery(app.filter.q))) { app.filter.q = ''; $('q').value = ''; }
  app.renderAll();
  $('main').scrollTo({ top: 0, behavior: 'smooth' });
  input.focus();
}

function removeMemo(m) {
  const el = document.querySelector(`.memo[data-id="${m.id}"]`);
  const doIt = () => {
    app.memos.delete(m.id);
    app.store.remove(m);
    app.meta.tombstones = { ...app.meta.tombstones, [m.id]: Date.now() };
    app.store.setMeta({ tombstones: app.meta.tombstones });
    if (app.filter.memo === m.id) { setFilter({ memo: '' }); return; }   // 開いていたスレッドの中心を消した
    app.renderAll();
  };
  if (el) { el.classList.add('leaving'); setTimeout(doIt, 220); } else doIt();
  toast('削除しました', '元に戻す', () => {
    // 戻したメモは「消した後に書き直した」扱い（updatedAt を進める）。同期でも生き残る
    const back = { ...m, updatedAt: Date.now() };
    app.memos.set(back.id, back);
    app.store.put(back);
    app.freshId = back.id;
    app.renderAll();
  });
}

function startEdit(article) {
  const m = app.memos.get(article.dataset.id);
  if (!m) return;
  if (app.editing) finishEdit(true);
  app.editing = m.id;
  article.classList.add('editing');
  const body = article.querySelector('.body');
  body.innerHTML = `<textarea spellcheck="false"></textarea><div class="edit-bar">` +
    `<button class="icon-btn small shift-btn touch-only" data-act="outdent" title="段を上げる（Shift+Tab）">${ICONS.outdent}</button>` +
    `<button class="icon-btn small shift-btn touch-only" data-act="indent" title="段を下げる（Tab）">${ICONS.indent}</button>` +
    `<span class="grow"></span>` +
    `<button class="ghost" data-act="cancel">やめる <kbd>Esc</kbd></button><button class="solid" data-act="save">保存 <kbd>${isMac ? '⌘' : 'Ctrl'}↵</kbd></button></div>`;
  const ta = body.querySelector('textarea');
  ta.value = m.body;
  attachEditor(ta, article, { submit: () => finishEdit(true), cancel: () => finishEdit(false) });
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function finishEdit(save) {
  const id = app.editing;
  if (!id) return;
  const article = document.querySelector(`.memo[data-id="${id}"]`);
  const ta = article?.querySelector('textarea');
  app.editing = null;
  const m = app.memos.get(id);
  if (save && m && ta) {
    const body = ta.value.replace(/\s+$/, '');
    if (!body.trim()) { app.renderAll(); removeMemo(m); return; }
    if (body !== m.body) touch(m, { body });
  }
  app.renderAll();
}

function onTimelineClick(e) {
  if (e.target.id === 'more') { app.limit += PAGE; renderTimeline(); return; }
  const tag = e.target.closest('a.tag');
  if (tag) { e.preventDefault(); setFilter({ tag: tag.dataset.tag }); return; }
  // 参照（[[id]]）・返信先・時刻・「返信 n」は、どれもそのメモのスレッドを開く
  const opener = e.target.closest('a.ref, [data-open]');
  if (opener && !e.target.closest('.memo.editing textarea')) {
    e.preventDefault();
    const id = opener.dataset.ref || opener.dataset.open;
    if (id && id !== app.filter.memo) openThread(id);
    else if (id) $('input').focus();
    return;
  }
  const act0 = e.target.closest('[data-act]')?.dataset.act;
  if (act0 === 'close-thread') { closeThread(); return; }
  const article = e.target.closest('.memo');
  if (!article) return;
  const m = app.memos.get(article.dataset.id);
  const check = e.target.closest('.check');
  if (check && m && !app.editing) {
    touch(m, { body: toggleTask(m.body, Number(check.dataset.line)) });
    app.renderAll();
    return;
  }
  const act = act0;
  if (!act || !m) return;
  if (act === 'fold') toggleFold(article, m);
  else if (act === 'reply') openThread(m.id, { focusReply: true });
  else if (act === 'link') insertRef(m);
  else if (act === 'pin') { touch(m, { pinned: !m.pinned }); app.renderAll(); }
  else if (act === 'edit') startEdit(article);
  else if (act === 'copy') copyText(m.body);
  else if (act === 'delete') removeMemo(m);
  else if (act === 'save') finishEdit(true);
  else if (act === 'indent' || act === 'outdent') {
    const ta = article.querySelector('textarea');
    if (ta) shiftByButton(ta, act === 'indent' ? 1 : -1);
  }
  else if (act === 'cancel') finishEdit(false);
}

/** スレッドから出る。来た道（履歴）があれば戻る */
function closeThread() {
  if (app.editing) finishEdit(true);
  setFilter({ memo: '' });
}

/** 「このメモを参照して書く」: いま書いている欄に [[id]] を差し込む。
    メモを編集中ならその欄（古いメモに、後から参照を足すため）、そうでなければ上の入力欄 */
function insertRef(m) {
  const editing = app.editing && document.querySelector(`.memo[data-id="${app.editing}"] textarea`);
  if (editing && app.editing === m.id) return;             // 自分自身は指さない
  const ta = editing || $('input');
  const v = ta.value;
  const s = ta.selectionStart ?? v.length;
  const pre = s > 0 && !/\s/.test(v[s - 1]) ? ' ' : '';
  ta.focus({ preventScroll: !!editing });
  ta.setRangeText(`${pre}[[${m.id}]] `, s, ta.selectionEnd ?? s, 'end');
  ta.dispatchEvent(new Event('input'));
  if (editing) editing.closest('.memo').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  else $('main').scrollTo({ top: 0, behavior: 'smooth' });
  toast(`${refLabel(m.createdAt)} のメモへの参照を${editing ? '編集中のメモに' : ''}入れました`);
}

async function copyText(text) {
  try {
    if (window.MetaOS?.host?.copyText) await window.MetaOS.host.copyText(text);
    else await navigator.clipboard.writeText(text);
    toast('コピーしました');
  } catch (e) { toast('コピーできませんでした'); }
}

/* ========================================================
   書く欄（入力欄と編集欄で共有）
   ======================================================== */
function autosize(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.6) + 'px';
}

function allTags() {
  const c = new Map();
  for (const m of app.memos.values()) for (const t of extractTags(m.body)) c.set(t, (c.get(t) || 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]);
}

function attachEditor(ta, host, { submit, cancel }) {
  const box = document.createElement('div');
  box.className = 'suggest hidden';
  host.append(box);
  // 候補は { html, text }。text は置き換える文字列、span は置き換える範囲
  let items = [], on = 0, span = null;

  const close = () => { box.classList.add('hidden'); items = []; };
  const show = () => {
    on = 0;
    box.innerHTML = items.map((it, i) => `<div class="${i === on ? 'on' : ''}" data-i="${i}">${it.html}</div>`).join('');
    const hr = host.getBoundingClientRect(), tr = ta.getBoundingClientRect();
    box.style.left = (tr.left - hr.left) + 'px';
    box.style.top = (tr.bottom - hr.top + 4) + 'px';
    box.classList.remove('hidden');
  };
  const update = () => {
    const caret = ta.selectionStart;
    const before = ta.value.slice(0, caret);
    // [[ … ] → メモを探して参照を入れる（日本語入力の ［［ も受ける）
    const r = before.match(/(?:\[\[|［［)([^\]］\n]*)$/u);
    if (r) {
      const pq = parseQuery(r[1]);
      const self = app.editing;
      const focus = app.filter.memo;
      const list = [...app.memos.values()]
        .filter((m) => m.id !== self && matches(m, pq))
        .sort((a, b) => (b.id === focus) - (a.id === focus) || b.createdAt - a.createdAt)
        .slice(0, 8);
      if (!list.length) return close();
      items = list.map((m) => ({
        html: `<b class="when">${refLabel(m.createdAt)}</b><em>${esc(excerpt(m.body, 34))}</em>`,
        text: `[[${m.id}]] `
      }));
      span = [caret - r[0].length, caret];
      return show();
    }
    // # … → タグ
    const m = before.match(/(^|[\s(（「])#([^\s#]*)$/u);
    if (!m) return close();
    const q = m[2].toLowerCase();
    const tags = allTags().filter(([t]) => t.toLowerCase().includes(q) && t.toLowerCase() !== q).slice(0, 8);
    if (!tags.length) return close();
    items = tags.map(([t, n]) => ({ html: `#${esc(t)}<span>${n}</span>`, text: t + ' ' }));
    span = [caret - m[2].length, caret];
    show();
  };
  const paint = () => [...box.children].forEach((d, i) => d.classList.toggle('on', i === on));
  const accept = (i) => {
    ta.setRangeText(items[i].text, span[0], span[1], 'end');
    close();
    ta.dispatchEvent(new Event('input'));
    ta.focus();
  };
  box.addEventListener('mousedown', (e) => {
    const d = e.target.closest('[data-i]');
    if (d) { e.preventDefault(); accept(Number(d.dataset.i)); }
  });

  ta.addEventListener('input', () => { autosize(ta); update(); });
  // 下の # ボタンなどを押すと、一度フォーカスが外れてすぐ戻る。戻っていたら閉じない（開いた候補が一瞬で消えるため）
  ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ta) close(); }, 120));
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;          // 変換中の Enter は確定のためのもの
    if (items.length && !box.classList.contains('hidden')) {
      if (e.key === 'ArrowDown') { e.preventDefault(); on = (on + 1) % items.length; paint(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); on = (on - 1 + items.length) % items.length; paint(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); accept(on); return; }
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    }
    if (e.key === 'Enter' && modKey(e)) { e.preventDefault(); submit(); return; }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); return; }
    if (e.key === 'Tab' && !modKey(e) && !e.altKey) {
      // 箇条書きの段を上げ下げする。箇条書きの行が無ければ、Tab は既定のまま（次の要素へ移る）
      if (shiftLines(ta, e.shiftKey ? -1 : 1)) e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) continueList(ta, e);
  });
  requestAnimationFrame(() => autosize(ta));
}

/** 箇条書き・番号・チェックリストの中で Enter を押すと、次の行にも印を付ける。
    空の項目で押すと、字下げがあれば 1 段上げ、無ければ印を外す（アウトライナーと同じ） */
function continueList(ta, e) {
  const s = ta.selectionStart, v = ta.value;
  if (s !== ta.selectionEnd) return;
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  const line = v.slice(ls, s);
  const m = line.match(/^([ \t]*)([-*+] \[[ xX]\] |[-*+] |(\d+)[.)] )/);
  if (!m) return;
  e.preventDefault();
  if (line.trim() === m[2].trim()) {
    if (m[1]) ta.setRangeText(line.replace(/^( {1,2}|\t)/, ''), ls, s, 'end');
    else ta.setRangeText('', ls, s, 'end');
  } else {
    let marker = m[2].replace(/\[[xX]\]/, '[ ]');
    if (m[3]) marker = (Number(m[3]) + 1) + marker.slice(m[3].length);
    ta.setRangeText('\n' + m[1] + marker, s, s, 'end');
  }
  ta.dispatchEvent(new Event('input'));
}

/** 選んだ行（カーソルのある行）のうち、箇条書きの行だけを 1 段下げる（dir=1）／上げる（dir=-1）。
    1 段 = 空白 2 つ。箇条書きの行が 1 つも無ければ何もせず false を返す */
const LIST_LINE = /^[ \t]*([-*+] \[[ xX]\] |[-*+] |\d+[.)] )/;
function shiftLines(ta, dir) {
  const v = ta.value;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  const endAt = e > s && v[e - 1] === '\n' ? e - 1 : e;      // 次の行の頭まで選んでいたら、その行は含めない
  let le = v.indexOf('\n', endAt);
  if (le < 0) le = v.length;
  const lines = v.slice(ls, le).split('\n');
  if (!lines.some((l) => LIST_LINE.test(l))) return false;
  let first = 0, total = 0;
  const next = lines.map((l, i) => {
    if (!LIST_LINE.test(l)) return l;
    const nl = dir > 0 ? '  ' + l : l.replace(/^( {1,2}|\t)/, '');
    const d = nl.length - l.length;
    if (i === 0) first = d;
    total += d;
    return nl;
  });
  ta.setRangeText(next.join('\n'), ls, le, 'select');
  const ns = Math.max(ls, s + first);
  ta.setSelectionRange(ns, s === e ? ns : Math.max(ns, e + total));
  ta.dispatchEvent(new Event('input'));
  return true;
}

/** 段の上げ下げボタン（触る画面向け。キーボードの Tab が無いので） */
function shiftByButton(ta, dir) {
  if (!shiftLines(ta, dir)) toast('箇条書きの行で使えます');
  ta.focus();
}

let draftTimer = null;
function onComposerInput() {
  const ta = $('input');
  const v = ta.value;
  $('post').disabled = !v.trim();
  $('counter').textContent = v.trim() ? `${countChars(v)} 字` : '';
  $('composer').classList.toggle('dirty', !!v.trim());
  autosize(ta);
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => app.store.setSecret('draft', v).catch(() => {}), 500);
}

function insertAtCaret(ta, text, { lineStart = false } = {}) {
  ta.focus();
  let s = ta.selectionStart;
  if (lineStart) {
    s = ta.value.lastIndexOf('\n', s - 1) + 1;
    ta.setRangeText(text, s, s, 'end');
  } else {
    const prev = ta.value[s - 1];
    ta.setRangeText((prev && !/\s/.test(prev) ? ' ' : '') + text, s, ta.selectionEnd, 'end');
  }
  ta.dispatchEvent(new Event('input'));
}

/* ========================================================
   小物
   ======================================================== */
let toastTimer = null;
function toast(msg, actionLabel, action) {
  const el = $('toast');
  el.innerHTML = `<span>${esc(msg)}</span>${actionLabel ? `<button>${esc(actionLabel)}</button>` : ''}`;
  if (actionLabel) el.querySelector('button').onclick = () => { el.classList.remove('show'); action(); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), actionLabel ? 6000 : 2200);
}
app.toast = toast;

function closeDrawer() { $('shell').classList.remove('drawer'); }

async function saveUi() {
  try { await window.MetaOS?.storage?.local?.set('ui', { collapsed: [...app.collapsed] }); } catch (e) { /* 単体ホスト */ }
}

/** 他の端末（VFS）・他のタブ（IndexedDB）が書いた分を取り込む。編集中・同期中は待つ */
async function reloadFromStore() {
  if (app.editing || app.syncing) return;
  await app.store.flush();
  const { memos, meta } = await app.store.load();
  const tomb = meta.tombstones || {};
  for (const [id, m] of memos) if (tomb[id] && tomb[id] >= m.updatedAt) memos.delete(id);
  const sig = (map) => [...map.values()].map((m) => m.id + m.updatedAt).sort().join();
  const changed = sig(memos) !== sig(app.memos);
  app.memos = memos;
  app.meta = meta;
  if (changed) app.renderAll(); else renderSide();
}

/* ========================================================
   起動
   ======================================================== */
async function boot() {
  paintIcons();
  app.prompt = PROMPTS[0];
  $('post-kbd').textContent = isMac ? '⌘↵' : 'Ctrl↵';

  app.store = createStore(DATA_DIR);
  app.store.onError = (e) => toast('保存に失敗しました: ' + (e.message || e));
  $('store-kind').textContent = app.store.kind === 'vfs' ? 'VFS' : 'local';
  $('store-kind').title = app.store.kind === 'vfs' ? `保存先: ${DATA_DIR}/` : '保存先: このブラウザ（IndexedDB）';
  // 単体ホストでは、ブラウザが容量を理由に黙って消さないよう「永続」を願い出る（許されるかはブラウザ次第）
  if (app.store.kind === 'idb') navigator.storage?.persist?.().then((ok) => { app.persisted = ok; }).catch(() => {});

  try {
    const { memos, meta, errors } = await app.store.load();
    const tomb = meta.tombstones || {};
    for (const [id, m] of memos) if (tomb[id] && tomb[id] >= m.updatedAt) memos.delete(id);
    app.memos = memos;
    app.meta = meta;
    if (errors.length) toast(`読めなかったファイルがあります: ${errors[0]}`);
  } catch (e) {
    toast('読み込みに失敗しました: ' + e.message);
  }
  try {
    const ui = await window.MetaOS?.storage?.local?.get('ui');
    if (ui?.collapsed) app.collapsed = new Set(ui.collapsed);
  } catch (e) { /* 単体ホスト */ }

  await applyAppearance(app);

  const input = $('input');
  attachEditor(input, $('composer'), { submit: post, cancel: () => input.blur() });
  input.addEventListener('input', onComposerInput);
  try { input.value = (await app.store.getSecret('draft')) || ''; } catch (e) { /* 無し */ }
  onComposerInput();

  $('post').onclick = post;
  $('reply-chip').addEventListener('click', (e) => {
    const a = e.target.closest('[data-chip]')?.dataset.chip;
    if (!a) return;
    app.replyDetached = a === 'detach';
    renderReplyChip();
    renderFilters();
    input.focus();
  });
  $('btn-tag').onclick = () => insertAtCaret(input, '#');
  $('btn-task').onclick = () => insertAtCaret(input, '- [ ] ', { lineStart: true });
  $('btn-outdent').onclick = () => shiftByButton(input, -1);
  $('btn-indent').onclick = () => shiftByButton(input, 1);
  // 段の上げ下げボタンは、押しても欄からフォーカスを奪わない（触る画面でキーボードが閉じて開き直すのを避ける）
  document.addEventListener('pointerdown', (e) => { if (e.target.closest('.shift-btn')) e.preventDefault(); });
  $('timeline').addEventListener('click', onTimelineClick);
  $('timeline').addEventListener('dblclick', (e) => {
    const article = e.target.closest('.memo');
    if (article && !article.classList.contains('editing') && !e.target.closest('a, button')) startEdit(article);
  });
  $('filters').addEventListener('click', (e) => {
    const k = e.target.closest('[data-clear]')?.dataset.clear;
    if (k) setFilter({ [k]: '' });
  });

  let qTimer = null;
  $('q').addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      app.filter.q = $('q').value; app.limit = PAGE;
      if (app.filter.memo && app.filter.q.trim()) { setFilter({ memo: '' }); return; }   // 探し始めたらスレッドから出る
      renderFilters(); renderTimeline();
    }, 120);
  });
  $('q').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('q').value = ''; app.filter.q = ''; renderFilters(); renderTimeline(); $('q').blur(); }
  });

  $('cal-prev').onclick = () => { const [y, m] = app.ym; app.ym = m ? [y, m - 1] : [y - 1, 11]; renderSide(); };
  $('cal-next').onclick = () => { const [y, m] = app.ym; app.ym = m < 11 ? [y, m + 1] : [y + 1, 0]; renderSide(); };
  $('cal-today').onclick = () => { const d = new Date(); app.ym = [d.getFullYear(), d.getMonth()]; renderSide(); };
  $('menu-btn').onclick = (e) => { e.preventDefault(); $('shell').classList.toggle('drawer'); };
  $('shell').addEventListener('click', (e) => { if (e.target === $('shell')) closeDrawer(); });
  $('sync-btn').onclick = () => runSync(app);
  $('settings-btn').onclick = () => openSettings(app);

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (typing || e.isComposing || document.querySelector('.overlay')) return;
    if (e.key === '/') { e.preventDefault(); $('q').focus(); }
    else if (e.key === 'n' || e.key === 'Enter') { e.preventDefault(); input.focus(); }
    else if (e.key === 'Escape' && app.filter.memo) closeThread();
    else if (e.key === 'Escape' && !noFilter()) { $('q').value = ''; setFilter({ q: '', tag: '', day: '' }); }
  });
  document.addEventListener('click', (e) => {
    if ($('shell').classList.contains('drawer') && !e.target.closest('.side, #menu-btn')) closeDrawer();
  });

  const flush = () => { app.store.flush(); };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
    else reloadFromStore().catch(() => {});
  });
  window.addEventListener('pagehide', flush);
  window.addEventListener('focus', () => reloadFromStore().catch(() => {}));
  setInterval(() => { $('sync-state').textContent = syncLabel(app); }, 60000);

  // 「戻る」: Itera ではホストの履歴に委ね、単体ホストでは History API を使う
  if (hasHostNav()) {
    try {
      window.MetaOS.system.on('nav_changed', (st) => applyRoute(st?.current?.uri || ''));
      const st = await window.MetaOS.nav.state();
      const uri = st?.current?.uri || '';
      if (/[?&](tag|day|memo)=/.test(uri)) applyRoute(uri);
    } catch (e) { /* 申告できなくても画面は動く */ }
  } else {
    window.addEventListener('popstate', () => applyRoute(location.search));
    if (location.search) applyRoute(location.search);
    try { history.replaceState({ tsumu: lastRoute || '?view=all' }, ''); } catch (e) { /* file:// など */ }
  }

  app.renderAll();
  declareRoute();
  input.focus();
  window.__tsumu = app;   // 点検用
  app.gistCodec = gistCodec;
}

boot();