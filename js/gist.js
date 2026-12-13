/* Tsumu — Gist 同期（zen-memo の決まりごとを踏襲し、単位を「月ファイル」にしたもの）

   Gist の中身:
     manifest.json   … { format, v, months: { 'YYYY-MM': { count, updatedAt } }, deleted: { id: ts } }
     YYYY-MM.md      … その月に書かれたメモ。人が読める Markdown。各メモを印で囲む:
                        <!-- tsumu id=… c=… u=… -->
                        本文
                        <!-- /tsumu -->
   決まりごと:
     - 比べる単位はメモ。updatedAt の新しい方が勝つ。取り込んだ時刻は塗り潰さない。
     - 前回同期より後に両方で変わっていたら、こちらの版を別のメモ（#tsumu/競合）として残してから取り込む。
     - 削除は manifest.deleted で伝わる（90 日）。消した後に向こうで編集されていたら、復活を受け入れる。
     - manifest.json が壊れていたら中止（黙って上書きしない）。1MB 超で切り詰められた本文は raw から取り直す。 */

import { monthKey, newId, stamp } from './model.js';
import { pruneTombstones } from './store.js';

const API = 'https://api.github.com/gists';
const MAX_FILE_BYTES = 900 * 1000;
const DESCRIPTION = 'Tsumu — micro memos';

// 印の属性: id・c（作成）・u（更新）は必須。p=1（ピン）と re=（返信先）は任意。順は問わない（足しても古い版が読める）
const OPEN_RE = /^<!-- tsumu id=(\S+) c=(\d+) u=(\d+)((?: [a-z]+=\S+)*) -->$/;
function attrsOf(s) {
  const o = {};
  for (const m of String(s || '').matchAll(/ ([a-z]+)=(\S+)/g)) o[m[1]] = m[2];
  return o;
}
const CLOSE = '<!-- /tsumu -->';

/* 本文の中に印と同じ形の行があっても壊れないよう、その行だけ先頭に \ を 1 つ足して書く（読むときに 1 つ外す） */
const MARKERISH = /^\\*<!-- \/?tsumu/;
const escBody = (b) => b.split('\n').map((l) => (MARKERISH.test(l) ? '\\' + l : l)).join('\n');
const unescLine = (l) => (MARKERISH.test(l) && l.startsWith('\\') ? l.slice(1) : l);

export function encodeMonth(month, memos) {
  const sorted = [...memos].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  const head = `# ${month}\n\n`;
  return head + sorted.map((m) =>
    `<!-- tsumu id=${m.id} c=${m.createdAt} u=${m.updatedAt}${m.pinned ? ' p=1' : ''}${m.re ? ` re=${m.re}` : ''} -->\n${escBody(m.body)}\n${CLOSE}\n`
  ).join('\n');
}

export function decodeMonth(text) {
  const out = [];
  const lines = String(text || '').split('\n');
  let cur = null;
  for (const line of lines) {
    if (!cur) {
      const m = line.match(OPEN_RE);
      if (m) cur = { id: m[1], createdAt: Number(m[2]), updatedAt: Number(m[3]), attrs: attrsOf(m[4]), lines: [] };
      continue;
    }
    if (line === CLOSE) {
      const memo = { id: cur.id, body: cur.lines.join('\n'), createdAt: cur.createdAt, updatedAt: cur.updatedAt };
      if (cur.attrs.p === '1') memo.pinned = true;
      if (cur.attrs.re) memo.re = cur.attrs.re;
      out.push(memo);
      cur = null;
      continue;
    }
    cur.lines.push(unescLine(line));
  }
  if (cur) throw new Error('月ファイルの終わりの印が欠けています（途中で切れている可能性）');
  return out;
}

function bytes(s) { return new TextEncoder().encode(s).length; }

async function request(url, opts) {
  try {
    return await fetch(url, opts);
  } catch (e) {
    // 直接届かないときだけ、ホストを経由する（Itera）
    if (window.MetaOS?.net?.fetch) {
      const r = await window.MetaOS.net.fetch(url, { method: opts.method || 'GET', headers: opts.headers, body: opts.body });
      const status = r.status ?? 200;
      const data = r.data ?? r.body ?? r.text ?? '';
      return {
        ok: status >= 200 && status < 300, status,
        json: async () => (typeof data === 'string' ? JSON.parse(data) : data),
        text: async () => (typeof data === 'string' ? data : JSON.stringify(data))
      };
    }
    throw new Error('GitHub に接続できませんでした（' + e.message + '）');
  }
}

/**
 * @param {object} p
 *   pat, gistId, lastSyncAt, tombstones,
 *   memos: Map<id, memo>（呼び出し側の正。ここで直接書き換える）
 *   onPut(memo), onRemove(memo) … 保存層へ流す
 *   onProgress(text)
 */
export async function syncGist(p) {
  const { pat, memos, onPut, onRemove, onProgress = () => {} } = p;
  if (!pat) throw new Error('GitHub のトークン（PAT）が未設定です。設定から登録してください。');
  const headers = { Authorization: `token ${pat}`, Accept: 'application/vnd.github+json' };
  const lastSync = Number(p.lastSyncAt) || 0;
  const tomb = pruneTombstones(p.tombstones);
  const st = { pulled: 0, pushed: 0, removedLocal: 0, removedRemote: 0, conflicts: 0, warnings: [] };

  /* ---------- 取得 ---------- */
  let gist = null;
  let gistId = p.gistId || '';
  if (gistId) {
    onProgress('Gist を読んでいます…');
    const r = await request(`${API}/${gistId}`, { headers });
    if (r.status === 404) throw new Error(`Gist（${gistId}）が見つかりません。`);
    if (r.status === 401 || r.status === 403) throw new Error(`GitHub の認証に失敗しました（HTTP ${r.status}）。PAT の期限と gist 権限を確かめてください。`);
    if (!r.ok) throw new Error(`Gist の取得に失敗しました（HTTP ${r.status}）`);
    gist = await r.json();
  }
  const files = (gist && gist.files) || {};

  let manifest = { format: 'tsumu', v: 1, months: {}, deleted: {} };
  if (files['manifest.json']) {
    const f = files['manifest.json'];
    if (f.truncated) throw new Error('manifest.json が大きすぎます。同期を中止しました。');
    try {
      const m = JSON.parse(f.content || '{}');
      if (m.format && m.format !== 'tsumu') throw new Error('format');
      manifest = { ...manifest, ...m, months: m.months || {}, deleted: m.deleted || {} };
    } catch (e) {
      throw new Error('manifest.json を解釈できません（壊れているか、別のアプリの Gist です）。上書きを避けるため中止しました。');
    }
  }

  /* ---------- 向こうの月ファイルを読む ---------- */
  onProgress('向こうの変更を取り込んでいます…');
  const remoteText = {};             // month -> text（比較用）
  const remoteMemos = new Map();     // id -> memo
  for (const [name, f] of Object.entries(files)) {
    const mm = name.match(/^(\d{4}-\d{2})\.md$/);
    if (!mm) continue;
    let text = f.content || '';
    if (f.truncated) {
      try {
        const r = await fetch(f.raw_url);
        if (!r.ok) throw new Error(String(r.status));
        text = await r.text();
      } catch (e) {
        throw new Error(`${name} の本文を取りきれませんでした。上書きを避けるため中止しました。`);
      }
    }
    remoteText[mm[1]] = text;
    for (const m of decodeMonth(text)) remoteMemos.set(m.id, m);
  }

  /* ---------- 向こう → こちら ----------
     memo.base = 前回この端末が Gist と揃えたときの updatedAt（端末側だけが持つ。Gist には書かない）。
     「向こうが変わった」= r.u ≠ base、「こちらが変わった」= l.u ≠ base。時計の進み具合には頼らない。
     base が無いメモ（同期前に書いた・古いデータ）は、こちらが変わったものとして扱う。 */
  const changedHere = (l) => l.base === undefined || l.updatedAt !== l.base;
  for (const [id, r] of remoteMemos) {
    const l = memos.get(id);
    const t = Number(tomb[id]) || 0;
    if (!l) {
      if (t && t >= r.updatedAt) continue;               // こちらで消した後、向こうは変わっていない
      if (t) delete tomb[id];                             // 消した後に向こうで書き直されていた＝復活を受け入れる
      memos.set(id, { ...r, base: r.updatedAt }); onPut(memos.get(id));
      st.pulled++;
      continue;
    }
    const remoteChanged = l.base === undefined ? r.updatedAt !== l.updatedAt : r.updatedAt !== l.base;
    if (!remoteChanged) continue;                         // 向こうは前回のまま（こちらの変更は後で送る）
    const same = l.body === r.body && !!l.pinned === !!r.pinned && (l.re || '') === (r.re || '');
    if (!changedHere(l) || same) {
      memos.set(id, { ...r, base: r.updatedAt }); onPut(memos.get(id));   // こちらは手付かず（か、同じ中身）
      st.pulled++;
      continue;
    }
    // 両方で書き換えられていた: 新しい方を元の id に、古い方を別のメモとして残す（どちらも消さない）
    const [win, lose, loseWhere] = r.updatedAt > l.updatedAt ? [r, l, 'この端末'] : [l, r, 'ほかの端末'];
    const copy = {
      id: newId(lose.updatedAt), createdAt: lose.createdAt, updatedAt: Date.now(),
      body: `${lose.body}\n\n#tsumu/競合 （${stamp(lose.updatedAt)} に${loseWhere}で書いた版）`
    };
    if (lose.re) copy.re = lose.re;
    memos.set(copy.id, copy); onPut(copy);
    memos.set(id, { ...win, base: r.updatedAt }); onPut(memos.get(id));   // base は向こうの版（win が l ならこの後送る）
    st.conflicts++;
    if (win === r) st.pulled++;
  }

  /* ---------- 向こうの削除 → こちら（こちらで手を入れていないものだけ消す） ---------- */
  for (const [id, ts] of Object.entries(manifest.deleted)) {
    const l = memos.get(id);
    if (!l) continue;
    const untouched = l.base !== undefined ? !changedHere(l) : l.updatedAt <= Number(ts);
    if (untouched) {
      memos.delete(id); onRemove(l);
      tomb[id] = Number(ts);
      st.removedLocal++;
    } else {
      delete manifest.deleted[id];                        // 消された後にこちらで書き直していた
    }
  }

  /* ---------- こちら → 向こう（月ごとに組み直して、違う月だけ送る） ---------- */
  onProgress('こちらの変更を送っています…');
  const byMonth = new Map();
  for (const m of memos.values()) {
    const k = monthKey(m.createdAt);
    if (!byMonth.has(k)) byMonth.set(k, []);
    byMonth.get(k).push(m);
  }
  const out = {};
  const months = {};
  const skipped = new Set();
  for (const [month, list] of byMonth) {
    const text = encodeMonth(month, list);
    months[month] = { count: list.length, updatedAt: Math.max(...list.map((m) => m.updatedAt)) };
    if (remoteText[month] === text) continue;
    if (bytes(text) > MAX_FILE_BYTES) {
      skipped.add(month);
      st.warnings.push(`${month} は 900KB を超えたため送れませんでした。`);
      if (manifest.months[month]) months[month] = manifest.months[month];
      continue;
    }
    const before = new Map(decodeMonth(remoteText[month] || '').map((m) => [m.id, m.updatedAt]));
    st.pushed += list.filter((m) => before.get(m.id) !== m.updatedAt).length;
    out[`${month}.md`] = { content: text };
  }
  for (const month of Object.keys(remoteText)) {
    if (!byMonth.has(month)) out[`${month}.md`] = null;  // 空になった月
  }

  /* ---------- 削除の記録 ---------- */
  const now = Date.now();
  for (const [id, ts] of Object.entries(tomb)) {
    const alive = memos.get(id);
    if (alive && alive.updatedAt > Number(ts)) { delete tomb[id]; continue; }   // 消した後に戻した（元に戻す）
    if (remoteMemos.has(id) && !memos.has(id) && !(manifest.deleted[id])) st.removedRemote++;
    manifest.deleted[id] = Math.max(Number(ts), Number(manifest.deleted[id]) || 0);
  }
  for (const [id, ts] of Object.entries(manifest.deleted)) {
    if (now - Number(ts) > 90 * 86400000) delete manifest.deleted[id];
  }

  const nextManifest = JSON.stringify({ format: 'tsumu', v: 1, months, deleted: manifest.deleted }, null, 2);
  const manifestChanged = !files['manifest.json'] || files['manifest.json'].content !== nextManifest;
  if (manifestChanged || Object.keys(out).length) out['manifest.json'] = { content: nextManifest };

  /* ---------- 書き込み ---------- */
  if (!gistId) {
    onProgress('新しい Gist を作っています…');
    if (!out['manifest.json']) out['manifest.json'] = { content: nextManifest };
    for (const k of Object.keys(out)) if (out[k] === null) delete out[k];
    const r = await request(API, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: DESCRIPTION, public: false, files: out })
    });
    if (!r.ok) throw new Error(`Gist の作成に失敗しました（HTTP ${r.status}）`);
    gistId = (await r.json()).id;
  } else if (Object.keys(out).length) {
    onProgress('Gist に書き込んでいます…');
    const r = await request(`${API}/${gistId}`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: DESCRIPTION, files: out })
    });
    if (!r.ok) throw new Error(`Gist の更新に失敗しました（HTTP ${r.status}）`);
  }

  /* ---------- 揃った印（base）を付ける。送れなかった月は付けない ---------- */
  for (const [month, list] of byMonth) {
    if (skipped.has(month)) continue;
    for (const m of list) {
      if (m.base === m.updatedAt) continue;
      const next = { ...m, base: m.updatedAt };
      memos.set(m.id, next); onPut(next);
    }
  }

  return { gistId, tombstones: tomb, syncedAt: Date.now(), ...st };
}