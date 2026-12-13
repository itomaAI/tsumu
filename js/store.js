/* Tsumu — 保存層。
   Itera の中では VFS が正（ゲストは不透明オリジンなので IndexedDB が使えない）。
   単体ホストでは IndexedDB が正。どちらも同じ口を持つ:
     load() → { memos: Map<id, memo>, meta }
     put(memo) / remove(memo, ts) / setMeta(patch) / flush()
     getSecret(key) / setSecret(key, value)   … 端末から出さない値（PAT）
   メモは createdAt の月ごとにまとめる（VFS では YYYY-MM.json 1 枚）。 */

import { monthKey } from './model.js';

const FLUSH_DELAY = 350;
const TOMBSTONE_TTL = 90 * 86400000;

export function pruneTombstones(t, now = Date.now()) {
  const out = {};
  for (const [id, ts] of Object.entries(t || {})) if (now - Number(ts) <= TOMBSTONE_TTL) out[id] = Number(ts);
  return out;
}

/** 1 行 1 メモの JSON（差分が読みやすく、同期の衝突も読み解きやすい） */
export function serializeMonth(memos) {
  const ids = Object.keys(memos).sort();
  if (!ids.length) return '{"v":1,"memos":{}}\n';
  return '{"v":1,"memos":{\n' + ids.map((id) => JSON.stringify(id) + ':' + JSON.stringify(memos[id])).join(',\n') + '\n}}\n';
}
function parseMonth(text) {
  if (!text || !text.trim()) return {};
  const doc = JSON.parse(text);
  return (doc && typeof doc.memos === 'object' && doc.memos) || {};
}

/* ========================================================
   VFS（Itera OS）
   ======================================================== */
export class VfsStore {
  constructor(MetaOS, dir) {
    this.os = MetaOS;
    this.fs = MetaOS.fs;
    this.dir = dir;
    this.pending = new Map();      // month -> Map(id -> memo | null)
    this.metaPatch = null;
    this.timer = null;
    this.flushing = Promise.resolve();
    this.kind = 'vfs';
  }

  path(month) { return `${this.dir}/memos/${month}.json`; }

  async load() {
    await this.fs.mkdir(`${this.dir}/memos`, { recursive: true }).catch(() => {});
    const memos = new Map();
    const errors = [];
    let names = [];
    try { names = await this.fs.list(`${this.dir}/memos`); } catch (e) { names = []; }
    for (const n of names) {
      const name = String(n).split('/').pop();
      if (!/^\d{4}-\d{2}\.json$/.test(name)) continue;
      try {
        const obj = parseMonth(await this.fs.read(`${this.dir}/memos/${name}`));
        for (const [id, m] of Object.entries(obj)) if (m && typeof m.body === 'string') memos.set(id, { ...m, id });
      } catch (e) {
        errors.push(`${name}: ${e.message}`);
      }
    }
    const meta = await this.readMeta();
    return { memos, meta, errors };
  }

  async readMeta() {
    try {
      const t = await this.fs.read(`${this.dir}/meta.json`);
      const m = JSON.parse(t || '{}') || {};
      m.tombstones = pruneTombstones(m.tombstones);
      return m;
    } catch (e) {
      return { tombstones: {} };
    }
  }

  queue(month, id, value) {
    if (!this.pending.has(month)) this.pending.set(month, new Map());
    this.pending.get(month).set(id, value);
    this.schedule();
  }
  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), FLUSH_DELAY);
  }

  put(memo) { this.queue(monthKey(memo.createdAt), memo.id, { ...memo }); }
  remove(memo) { this.queue(monthKey(memo.createdAt), memo.id, null); }
  setMeta(patch) {
    this.metaPatch = { ...(this.metaPatch || {}), ...patch };
    this.schedule();
  }

  /** 溜まった変更を書き切る。並行に呼ばれても直列に流す */
  flush() {
    clearTimeout(this.timer);
    this.flushing = this.flushing.then(() => this._flush()).catch((e) => {
      console.error('[Tsumu] 保存に失敗', e);
      this.onError?.(e);
    });
    return this.flushing;
  }

  async _flush() {
    const work = this.pending;
    this.pending = new Map();
    const metaPatch = this.metaPatch;
    this.metaPatch = null;

    for (const [month, ops] of work) {
      const apply = (text) => {
        const memos = parseMonth(text);
        for (const [id, v] of ops) {
          if (v === null) delete memos[id];
          else memos[id] = v;
        }
        return serializeMonth(memos);
      };
      await this.writeMerged(this.path(month), apply);
    }
    if (metaPatch) {
      await this.writeMerged(`${this.dir}/meta.json`, (text) => {
        let cur = {};
        try { cur = JSON.parse(text || '{}') || {}; } catch (e) { cur = {}; }
        const next = { ...cur, ...metaPatch };
        // 削除の記録は和をとる（別の端末が足した記録を、こちらの古い写しで消さない）
        if (metaPatch.tombstones) {
          const t = { ...(cur.tombstones || {}) };
          for (const [id, ts] of Object.entries(metaPatch.tombstones)) t[id] = Math.max(Number(ts), Number(t[id]) || 0);
          next.tombstones = pruneTombstones(t);
        }
        return JSON.stringify(next, null, 2) + '\n';
      });
    }
    this.onSaved?.();
  }

  /** 読み直してから書く（他の端末・他のアプリの書き込みを踏まない） */
  async writeMerged(path, apply) {
    if (!(await this.fs.exists(path))) {
      try {
        await this.fs.write(path, apply(''), { ifVersion: 0 });
        return;
      } catch (e) {
        if (e && e.code !== 'ESTALE') throw e;
      }
    }
    await this.fs.update(path, (text) => apply(text));
  }

  async getSecret(key) {
    try { return (await this.os.storage.local.get(key)) ?? ''; } catch (e) { return ''; }
  }
  async setSecret(key, value) {
    await this.os.storage.local.set(key, value);
  }
}

/* ========================================================
   IndexedDB（単体ホスト）
   ======================================================== */
const IDB_NAME = 'tsumu_db';

export class IdbStore {
  constructor() { this.db = null; this.kind = 'idb'; }

  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('memos')) db.createObjectStore('memos', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = () => { this.db = req.result; resolve(this.db); };
      req.onerror = () => reject(req.error);
    });
  }

  async tx(store, mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const r = fn(t.objectStore(store));
      t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
      t.onerror = () => reject(t.error);
    });
  }

  async load() {
    const all = (await this.tx('memos', 'readonly', (s) => s.getAll())) || [];
    const memos = new Map(all.map((m) => [m.id, m]));
    const meta = (await this.tx('kv', 'readonly', (s) => s.get('meta'))) || {};
    meta.tombstones = pruneTombstones(meta.tombstones);
    return { memos, meta, errors: [] };
  }

  put(memo) { this.tx('memos', 'readwrite', (s) => s.put({ ...memo })).then(() => this.onSaved?.(), (e) => this.onError?.(e)); }
  remove(memo) { this.tx('memos', 'readwrite', (s) => s.delete(memo.id)).catch((e) => this.onError?.(e)); }
  /** 読んで足して書く。続けて呼ばれても取りこぼさないよう 1 本の列に並べる */
  setMeta(patch) {
    this.metaQueue = (this.metaQueue || Promise.resolve()).then(async () => {
      const cur = (await this.tx('kv', 'readonly', (s) => s.get('meta'))) || {};
      await this.tx('kv', 'readwrite', (s) => s.put({ ...cur, ...patch }, 'meta'));
    }).catch((e) => this.onError?.(e));
    return this.metaQueue;
  }
  async flush() { await this.metaQueue; }
  async getSecret(key) { return (await this.tx('kv', 'readonly', (s) => s.get('secret:' + key))) || ''; }
  async setSecret(key, value) { await this.tx('kv', 'readwrite', (s) => s.put(value, 'secret:' + key)); }
}

export function createStore(dir) {
  if (window.MetaOS && window.MetaOS.fs) return new VfsStore(window.MetaOS, dir);
  return new IdbStore();
}