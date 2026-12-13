/* Tsumu — 設定・同期・書き出し。
   どこに置くか:
     見た目（theme / font）と gistId … meta.json（Itera では同期される。どの端末でも同じ）
     PAT と lastSyncAt              … 端末だけ（storage.local / IndexedDB）。lastSyncAt は「この端末が最後に揃えた時刻」で、
                                       競合の判定に使うので端末ごとでなければならない */

import { syncGist } from './gist.js';
import { relative, dayKey, timeLabel, stamp } from './model.js';
import { ICONS } from './icons.js';

const THEMES = [['paper', '紙'], ['sepia', 'セピア'], ['mono', 'モノ'], ['dark', '夜']];
const FONTS = [['sans', 'ゴシック'], ['serif', '明朝']];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function settingsOf(app) { return app.meta.settings || {}; }

export async function applyAppearance(app) {
  const s = settingsOf(app);
  document.documentElement.dataset.theme = s.theme || 'paper';
  document.documentElement.dataset.font = s.font || 'sans';
  app.lastSyncAt = Number(await app.store.getSecret('lastSyncAt').catch(() => 0)) || 0;
  app.hasPat = !!(await app.store.getSecret('pat').catch(() => ''));
}

function saveSettings(app, patch) {
  app.meta.settings = { ...settingsOf(app), ...patch };
  app.store.setMeta({ settings: app.meta.settings });
  applyAppearance(app);
}

export function syncLabel(app) {
  if (app.syncing) return '同期しています…';
  if (!app.hasPat) return 'Gist 未設定';
  if (!app.lastSyncAt) return 'まだ同期していません';
  return `同期 ${relative(app.lastSyncAt)}`;
}

/* ========================================================
   同期
   ======================================================== */
export async function runSync(app) {
  if (app.syncing) return;
  const pat = await app.store.getSecret('pat');
  if (!pat) { app.toast('先に GitHub のトークンを登録してください'); openSettings(app); return; }
  if (app.editing) { app.toast('編集を終えてから同期してください'); return; }

  const btn = document.getElementById('sync-btn');
  const label = document.getElementById('sync-state');
  app.syncing = true;
  btn.classList.add('spin');
  try {
    await app.store.flush();
    const lastSyncAt = Number(await app.store.getSecret('lastSyncAt')) || 0;
    const r = await syncGist({
      pat, gistId: app.meta.gistId || '', lastSyncAt,
      tombstones: app.meta.tombstones || {},
      memos: app.memos,
      onPut: (m) => app.store.put(m),
      onRemove: (m) => app.store.remove(m),
      onProgress: (t) => { label.textContent = t; }
    });
    app.meta.tombstones = r.tombstones;
    app.meta.gistId = r.gistId;
    app.store.setMeta({ tombstones: r.tombstones, gistId: r.gistId });
    await app.store.setSecret('lastSyncAt', r.syncedAt);
    app.lastSyncAt = r.syncedAt;
    await app.store.flush();

    const parts = [];
    if (r.pulled) parts.push(`取り込み ${r.pulled}`);
    if (r.pushed) parts.push(`送信 ${r.pushed}`);
    if (r.removedLocal + r.removedRemote) parts.push(`削除 ${r.removedLocal + r.removedRemote}`);
    if (r.conflicts) parts.push(`競合 ${r.conflicts}（#tsumu/競合 に退避）`);
    app.toast(parts.length ? `同期しました — ${parts.join(' ・ ')}` : '同期しました（変更なし）');
    if (r.warnings.length) setTimeout(() => app.toast(r.warnings.join(' ')), 2600);
  } catch (e) {
    app.toast(e.message || String(e));
  } finally {
    app.syncing = false;
    btn.classList.remove('spin');
    app.renderAll();
  }
}

/* ========================================================
   書き出し・読み込み
   ======================================================== */
/** 書き出しの Markdown。参照 [[id]] と返信先は「YYYY-MM-DD HH:MM」に置き換える（見出しがそのまま目印になる） */
function toMarkdown(memos) {
  const list = [...memos].sort((a, b) => a.createdAt - b.createdAt);
  const byId = new Map(list.map((m) => [m.id, m]));
  const label = (id) => (byId.has(id) ? `（${stamp(byId.get(id).createdAt)}）` : '（消えたメモ）');
  const out = ['# Tsumu', ''];
  let cur = null;
  for (const m of list) {
    const k = dayKey(m.createdAt);
    if (k !== cur) { out.push(`## ${k}`, ''); cur = k; }
    out.push(`### ${timeLabel(m.createdAt)}${m.pinned ? '（ピン）' : ''}`, '');
    if (m.re) out.push(`> ↳ ${label(m.re)} への返信`, '');
    out.push(m.body.replace(/\[\[([0-9a-z]{6,24})\]\]/g, (_, id) => `→${label(id)}`), '');
  }
  return out.join('\n');
}

async function saveFile(name, text, mime, filters) {
  const OS = window.MetaOS;
  if (OS?.host?.showSaveDialog) {
    const path = await OS.host.showSaveDialog({ title: '書き出す', defaultName: name, filters });
    if (!path) return null;
    await OS.fs.write(path, text, { overwrite: true });
    return path;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return name;
}

async function readFile() {
  const OS = window.MetaOS;
  if (OS?.host?.showOpenDialog) {
    const path = await OS.host.showOpenDialog({ title: 'バックアップを選ぶ', filters: ['.json'] });
    return path ? OS.fs.read(path) : null;
  }
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = () => inp.files[0] ? inp.files[0].text().then(resolve) : resolve(null);
    inp.click();
  });
}

/** バックアップの取り込みはメモ単位で新しい方を採る（消えるものは無い） */
function importBackup(app, text) {
  const doc = JSON.parse(text);
  if (doc.format !== 'tsumu-backup' || !Array.isArray(doc.memos)) throw new Error('Tsumu のバックアップではありません');
  let n = 0;
  for (const m of doc.memos) {
    if (!m || !m.id || typeof m.body !== 'string') continue;
    delete m.base;   // 「Gist と揃えた印」は端末のもの。持ち込まない
    const cur = app.memos.get(m.id);
    if (cur && cur.updatedAt >= m.updatedAt) continue;
    app.memos.set(m.id, m);
    app.store.put(m);
    n++;
  }
  return n;
}

/* ========================================================
   設定画面
   ======================================================== */
export async function openSettings(app) {
  const s = settingsOf(app);
  const pat = await app.store.getSecret('pat').catch(() => '');
  const seg = (name, list, val) => `<div class="seg" data-seg="${name}">${list.map(([v, l]) => `<button data-v="${v}" class="${v === val ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const where = app.store.kind === 'vfs'
    ? 'Itera の VFS（<code>user/appdata/tsumu/</code>）。月ごとに 1 ファイル。OS のクラウド同期にも乗ります。'
    : 'このブラウザの IndexedDB。ほかの端末とは Gist 同期でつなぎます。';

  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="dialog" role="dialog" aria-label="設定">
    <h2>設定</h2>
    <h3>見た目</h3>
    <div class="field">${seg('theme', THEMES, s.theme || 'paper')}</div>
    <div class="field">${seg('font', FONTS, s.font || 'sans')}</div>

    <h3>Gist 同期</h3>
    <label class="field">GitHub トークン（PAT・gist 権限）
      <input type="password" id="f-pat" value="${esc(pat)}" autocomplete="off" placeholder="ghp_… / github_pat_…">
      <small>この端末だけに保存し、GitHub 以外へは送りません。バックアップにも含めません。共用の端末には入れないでください。</small>
    </label>
    <label class="field">Gist ID
      <input id="f-gist" value="${esc(app.meta.gistId || '')}" autocomplete="off" placeholder="空なら最初の同期で新しく作ります">
      <small>別の端末で作った Gist を使うときは、その ID を入れてください。</small>
    </label>

    <h3>データ</h3>
    <div class="field"><small>保存先: ${where}</small></div>
    <div class="seg">
      <button id="x-md">Markdown で書き出す</button>
      <button id="x-json">バックアップ（JSON）</button>
      <button id="x-import">バックアップを読み込む</button>
    </div>

    <h3>キー操作</h3>
    <div class="field"><small>
      <b>⌘/Ctrl + Enter</b> 積む・保存 ／ <b>Esc</b> 抜ける・絞り込みを外す ／ <b>/</b> 検索 ／ <b>n</b> 書く<br>
      <b>#</b> でタグの候補（↑↓ で選び Enter）／ 箇条書きの中の Enter は次の行にも印 ／ ダブルクリックで編集
    </small></div>

    <div class="row-btns"><button class="btn" data-close>閉じる</button><button class="btn solid" id="f-save">保存</button></div>
  </div>`;
  document.body.append(ov);

  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  ov.querySelector('[data-close]').onclick = close;

  ov.querySelectorAll('[data-seg]').forEach((g) => {
    g.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      g.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      saveSettings(app, { [g.dataset.seg]: b.dataset.v });   // 見た目はその場で
    };
  });

  ov.querySelector('#f-save').onclick = async () => {
    const nextPat = ov.querySelector('#f-pat').value.trim();
    const nextGist = ov.querySelector('#f-gist').value.trim().replace(/^https:\/\/gist\.github\.com\/[^/]+\//, '');
    await app.store.setSecret('pat', nextPat);
    if (nextGist !== (app.meta.gistId || '')) {
      app.meta.gistId = nextGist;
      app.store.setMeta({ gistId: nextGist });
      await app.store.setSecret('lastSyncAt', 0);   // 別の Gist とは、まだ一度も揃えていない
    }
    await applyAppearance(app);
    app.renderAll();
    close();
    app.toast('保存しました');
  };

  const all = () => [...app.memos.values()];
  const fstamp = () => stamp(Date.now()).replace(/[-: ]/g, '').slice(0, 12);
  ov.querySelector('#x-md').onclick = async () => {
    try {
      await app.store.flush();
      const p = await saveFile(`tsumu-${fstamp()}.md`, toMarkdown(all()), 'text/markdown', ['.md']);
      if (p) app.toast(`書き出しました: ${p}`);
    } catch (e) { app.toast('書き出せませんでした: ' + e.message); }
  };
  ov.querySelector('#x-json').onclick = async () => {
    try {
      await app.store.flush();
      const doc = { format: 'tsumu-backup', v: 1, exportedAt: Date.now(), memos: all(), settings: settingsOf(app) };
      const p = await saveFile(`tsumu-backup-${fstamp()}.json`, JSON.stringify(doc, null, 1), 'application/json', ['.json']);
      if (p) app.toast(`書き出しました: ${p}`);
    } catch (e) { app.toast('書き出せませんでした: ' + e.message); }
  };
  ov.querySelector('#x-import').onclick = async () => {
    try {
      const text = await readFile();
      if (!text) return;
      const n = importBackup(app, text);
      app.renderAll();
      app.toast(`${n} 件を取り込みました`);
    } catch (e) { app.toast('読み込めませんでした: ' + e.message); }
  };
}