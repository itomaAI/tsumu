/* Tsumu — 左の欄（数・ヒートマップ・カレンダー・タグの木）。状態は持たず、渡されたものを描くだけ */

import { dayKey } from './model.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 日ごとの件数 */
export function countByDay(memos) {
  const c = new Map();
  for (const m of memos) {
    const k = dayKey(m.createdAt);
    c.set(k, (c.get(k) || 0) + 1);
  }
  return c;
}

/** 今日（まだ書いていなければ昨日）から遡って、途切れず書いた日数 */
export function streak(counts, now = Date.now()) {
  let d = new Date(now);
  if (!counts.get(dayKey(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (counts.get(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

export function renderStats(el, memos, counts) {
  const s = streak(counts);
  el.innerHTML = [
    [memos.length, 'メモ'],
    [counts.size, '書いた日'],
    [s, s ? '日連続' : '連続']
  ].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join('');
}

const level = (n) => (n <= 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4);

/** 直近 17 週。列が週、行が曜日（日→土） */
export function renderHeat(el, rangeEl, counts, selDay, onPick, weeks = 17) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(start.getDate() - today.getDay() - (weeks - 1) * 7);
  const todayKey = dayKey(today);
  const cells = [];
  const d = new Date(start);
  for (let i = 0; i < weeks * 7; i++) {
    const k = dayKey(d);
    const n = counts.get(k) || 0;
    const future = d > today;
    cells.push(`<i data-day="${k}" data-l="${level(n)}" class="${future ? 'future' : ''}${k === selDay ? ' sel' : ''}" title="${k}${n ? ` — ${n} 件` : ''}"></i>`);
    d.setDate(d.getDate() + 1);
  }
  el.style.gridTemplateColumns = `repeat(${weeks}, 1fr)`;
  el.innerHTML = cells.join('');
  let total = 0;
  for (const [k, n] of counts) if (k >= dayKey(start) && k <= todayKey) total += n;
  rangeEl.textContent = `${total}`;
  rangeEl.title = `直近 ${weeks} 週で ${total} 件`;
  el.onclick = (e) => {
    const k = e.target?.dataset?.day;
    if (k) onPick(k);
  };
}

/** 月のカレンダー。点の濃さが件数 */
export function renderCal(el, labelEl, ym, counts, selDay, onPick) {
  const [y, m] = ym;
  labelEl.textContent = `${y}年 ${m + 1}月`;
  const first = new Date(y, m, 1);
  const days = new Date(y, m + 1, 0).getDate();
  const todayKey = dayKey(Date.now());
  const out = ['日', '月', '火', '水', '木', '金', '土'].map((w) => `<span class="wd">${w}</span>`);
  for (let i = 0; i < first.getDay(); i++) out.push('<button class="out" tabindex="-1"></button>');
  for (let d = 1; d <= days; d++) {
    const k = dayKey(new Date(y, m, d));
    const n = counts.get(k) || 0;
    const cls = [n ? 'has' : '', k === todayKey ? 'today' : '', k === selDay ? 'sel' : ''].filter(Boolean).join(' ');
    const o = n ? Math.min(1, 0.35 + n * 0.13).toFixed(2) : 0;
    out.push(`<button data-day="${k}" class="${cls}" style="--o:${o}" title="${n ? `${n} 件` : ''}">${d}</button>`);
  }
  el.innerHTML = out.join('');
  el.onclick = (e) => {
    const k = e.target.closest('button')?.dataset?.day;
    if (k) onPick(k);
  };
}

/** タグの木。collapsed は畳んだタグ（full）の集合 */
export function renderTags(el, tree, selTag, collapsed, onPick, onToggle) {
  const rows = [];
  const walk = (node, depth) => {
    const kids = [...node.children.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja'));
    for (const k of kids) {
      const hasKids = k.children.size > 0;
      const open = !collapsed.has(k.full);
      rows.push(
        `<div class="tag-row${selTag && selTag.toLowerCase() === k.full.toLowerCase() ? ' sel' : ''}" style="--d:${depth}" data-tag="${esc(k.full)}">` +
        `<span class="twisty" data-toggle="${hasKids ? esc(k.full) : ''}">${hasKids ? (open ? '▾' : '▸') : ''}</span>` +
        `<span class="hash">#</span><span>${esc(k.name)}</span><span class="n">${k.count}</span></div>`
      );
      if (hasKids && open) walk(k, depth + 1);
    }
  };
  walk(tree, 0);
  el.innerHTML = rows.length ? rows.join('') : '<div class="empty-note">本文に <b>#タグ</b> と書くと、ここに並びます。<br>#親/子 で入れ子にできます。</div>';
  el.onclick = (e) => {
    const tg = e.target.closest('[data-toggle]');
    if (tg && tg.dataset.toggle) { onToggle(tg.dataset.toggle); return; }
    const row = e.target.closest('.tag-row');
    if (row) onPick(row.dataset.tag);
  };
}