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

/* ---------- つながり ----------
   返信 … memo.re（親の id。1 つだけ）。木になる（ルーマンの Folgezettel）
   参照 … 本文の [[id]]。多対多。指された側から見ると「被参照」 */
export const LINK_RE = /\[\[([0-9a-z]{6,24})\]\]/g;

export function linksOf(body) {
  const out = new Set();
  for (const m of stripCode(body).matchAll(LINK_RE)) out.add(m[1]);
  return [...out];
}

/** 被参照と返信の索引。memos が変わるたびに作り直す（数千件でも数 ms） */
export function buildGraph(memos) {
  const replies = new Map();   // id -> [memo]（古い順）
  const backlinks = new Map(); // id -> [memo]（新しい順）
  for (const m of memos) {
    if (m.re) {
      if (!replies.has(m.re)) replies.set(m.re, []);
      replies.get(m.re).push(m);
    }
    for (const id of linksOf(m.body)) {
      if (id === m.id) continue;
      if (!backlinks.has(id)) backlinks.set(id, []);
      backlinks.get(id).push(m);
    }
  }
  for (const l of replies.values()) l.sort((a, b) => a.createdAt - b.createdAt);
  for (const l of backlinks.values()) l.sort((a, b) => b.createdAt - a.createdAt);
  return { replies, backlinks };
}

/** 祖先（根から順に）。親が消えていれば、そこで止まる。循環にも耐える */
export function ancestorsOf(memo, byId) {
  const out = [];
  const seen = new Set([memo.id]);
  let cur = memo;
  while (cur.re && !seen.has(cur.re)) {
    seen.add(cur.re);
    const p = byId.get(cur.re);
    if (!p) { out.unshift({ missing: cur.re }); break; }
    out.unshift(p);
    cur = p;
  }
  return out;
}

/** 参照の見出し: 「12/13 14:27」。今年でなければ年も */
export function refLabel(ts) {
  const d = new Date(ts);
  const y = d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}/`;
  return `${y}${d.getMonth() + 1}/${d.getDate()} ${timeLabel(ts)}`;
}

/** 一覧用の冒頭（記法を落として 1 行に） */
export function excerpt(body, n = 40) {
  const s = stripCode(body).replace(LINK_RE, '').replace(/[#>*`~=_\-\[\]()!]/g, ' ').replace(/\s+/g, ' ').trim();
  const a = [...s];
  return a.length > n ? a.slice(0, n).join('') + '…' : s;
}

export function countChars(body) {
  return [...String(body || '').replace(/\s/g, '')].length;
}