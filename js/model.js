/* Tsumu — メモの形と、本文から読み取るもの（タグ・日付）。
   UI にも保存層にも依存しない純粋な関数だけを置く。 */

export const APP_NAME = 'Tsumu';

/** 時刻順に並ぶ短い id（36 進の時刻 + 乱数 4 桁） */
export function newId(t = Date.now()) {
  return t.toString(36) + Math.random().toString(36).slice(2, 6).padEnd(4, '0');
}

export function makeMemo(body, now = Date.now()) {
  return { id: newId(now), body, createdAt: now, updatedAt: now };
}

/* ---------- 日付 ---------- */
const pad = (n) => String(n).padStart(2, '0');

export function monthKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function timeLabel(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function stamp(ts) {
  return `${dayKey(ts)} ${timeLabel(ts)}`;
}

const WD = ['日', '月', '火', '水', '木', '金', '土'];
export function dayHeading(key, today = dayKey(Date.now())) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const yest = dayKey(Date.now() - 86400000);
  const base = `${m}月${d}日（${WD[date.getDay()]}）`;
  if (key === today) return { main: '今日', sub: base };
  if (key === yest) return { main: '昨日', sub: base };
  const nowY = new Date().getFullYear();
  return { main: base, sub: y === nowY ? '' : `${y}年` };
}

export function relative(ts, now = Date.now()) {
  const s = Math.round((now - ts) / 1000);
  if (s < 45) return 'たった今';
  if (s < 3600) return `${Math.round(s / 60)}分前`;
  if (dayKey(ts) === dayKey(now)) return timeLabel(ts);
  return timeLabel(ts);
}

/* ---------- タグ ----------
   `#tag` / `#親/子`。直前は行頭か空白か括弧。純粋な数字（#1 など）はタグにしない。
   コードブロックとコードスパンの中は見ない。見出し（`# 見出し`）は空白が挟まるので当たらない。 */
const TAG_BODY = "[^\\s#.,!?;:、。！？「」『』()（）\\[\\]{}<>\"'`]+";
export const TAG_RE = new RegExp(`(^|[\\s(（「『])#(${TAG_BODY})`, 'gu');

export function stripCode(text) {
  return String(text || '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

export function normTag(t) {
  return t.replace(/\/+$/, '').replace(/^\/+/, '');
}

export function extractTags(body) {
  const out = new Set();
  const src = stripCode(body);
  for (const m of src.matchAll(TAG_RE)) {
    const t = normTag(m[2]);
    if (!t || /^\d+$/.test(t)) continue;
    out.add(t);
  }
  return [...out];
}

/** タグの木: { name, full, count, children: Map } */
export function tagTree(memos) {
  const root = { name: '', full: '', count: 0, children: new Map() };
  for (const m of memos) {
    for (const t of extractTags(m.body)) {
      let node = root;
      const parts = t.split('/');
      parts.forEach((p, i) => {
        if (!node.children.has(p)) {
          node.children.set(p, { name: p, full: parts.slice(0, i + 1).join('/'), count: 0, children: new Map() });
        }
        node = node.children.get(p);
        node.count++;
      });
    }
  }
  return root;
}

/** `#a` は `#a` と `#a/...` に当たる */
export function hasTag(memo, tag) {
  const tl = tag.toLowerCase();
  return extractTags(memo.body).some((t) => {
    const x = t.toLowerCase();
    return x === tl || x.startsWith(tl + '/');
  });
}

/* ---------- 検索 ----------
   語は空白区切りの AND。`#tag` はタグ条件、`-語` は除外、`"…"` は句。 */
export function parseQuery(q) {
  const terms = [], tags = [], not = [];
  const re = /(-?)(?:"([^"]+)"|(\S+))/g;
  for (const m of String(q || '').matchAll(re)) {
    const neg = m[1] === '-';
    const w = (m[2] || m[3] || '').trim();
    if (!w) continue;
    if (!m[2] && w.startsWith('#') && w.length > 1) tags.push(normTag(w.slice(1)));
    else (neg ? not : terms).push(w.toLowerCase());
  }
  return { terms, tags, not };
}

export function matches(memo, pq) {
  const b = memo.body.toLowerCase();
  for (const t of pq.terms) if (!b.includes(t)) return false;
  for (const t of pq.not) if (b.includes(t)) return false;
  for (const t of pq.tags) if (!hasTag(memo, t)) return false;
  return true;
}

export function countChars(body) {
  return [...String(body || '').replace(/\s/g, '')].length;
}