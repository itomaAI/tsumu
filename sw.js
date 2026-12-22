/* Tsumu — Service Worker
   単体ホスト（GitHub Pages など https）でだけ動く。Itera の中では js/pwa.js が登録を見送る。

   方針（zen-memo と同じ）
   - 画面（ナビゲーション）: ネットワーク優先。落ちたらキャッシュ（デプロイした新版がすぐ出る）
   - 自前の css / js / icons: stale-while-revalidate（すぐ出して、裏で新しくする）
   - 導入時に全資産を先読みするので、最初の起動からオフラインで開ける
   - GitHub API と gist の raw: 一切触らない（同期データを掴むと古い本文で上書きしうる） */

const VERSION = '2026-12-22.1';          /* デプロイのたびに上げる */
const SHELL = 'tsumu-shell-' + VERSION;

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/model.js',
  './js/store.js',
  './js/gist.js',
  './js/render.js',
  './js/side.js',
  './js/settings.js',
  './js/thread.js',
  './js/icons.js',
  './js/pwa.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

const NEVER_CACHE = [
  /^https:\/\/api\.github\.com/,
  /^https:\/\/gist\.githubusercontent\.com/,
  /^https:\/\/raw\.githubusercontent\.com/
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(SHELL_ASSETS.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res && res.ok) await cache.put(url, res.clone());
      } catch (e) { /* 1 つ欠けても導入は止めない */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => (k.startsWith('tsumu-shell-') && k !== SHELL ? caches.delete(k) : null)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'tsumu-clear-caches') {
    event.waitUntil((async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('tsumu-')).map((k) => caches.delete(k)));
      event.source?.postMessage?.({ type: 'tsumu-caches-cleared' });
    })());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (NEVER_CACHE.some((re) => re.test(req.url))) return;
  if (url.origin !== self.location.origin) return;      // 外の資源は持たない（使っていない）

  if (req.mode === 'navigate') { event.respondWith(networkFirstPage(req)); return; }
  event.respondWith(staleWhileRevalidate(req));
});

async function networkFirstPage(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put('./index.html', res.clone());
    return res;
  } catch (e) {
    return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req, { ignoreSearch: true });
  const fetching = fetch(req).then((res) => {
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  }).catch(() => null);
  if (hit) return hit;
  return (await fetching) || Response.error();
}