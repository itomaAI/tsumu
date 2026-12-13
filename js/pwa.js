/* Tsumu — PWA の登録と、ブラウザの帯の色をテーマに合わせる係。
   classic script。本体（ES module）には触らない。ここが落ちてもアプリは動く。 */
(function () {
  'use strict';

  /* このスクリプト自身の場所からアプリの根を求める（/tsumu/js/pwa.js → /tsumu/）。サブパスに置いても狂わない */
  var SRC = (document.currentScript && document.currentScript.src) || '';
  var ROOT = SRC ? new URL('../', SRC) : new URL('./', location.href);

  /* ---------- theme-color ---------- */
  function syncThemeColor() {
    try {
      var bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      if (!bg) return;
      var m = document.querySelector('meta[name="theme-color"]');
      if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m); }
      m.setAttribute('content', bg);
    } catch (e) { /* 色が合わないだけ */ }
  }
  syncThemeColor();
  document.addEventListener('DOMContentLoaded', syncThemeColor);
  try {
    new MutationObserver(syncThemeColor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  } catch (e) {}

  /* ---------- Service Worker ---------- */
  var secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!('serviceWorker' in navigator) || !secure || typeof window.MetaOS !== 'undefined') return;

  function toast(msg) {
    try { if (window.__tsumu && window.__tsumu.toast) { window.__tsumu.toast(msg); return; } } catch (e) {}
  }

  window.addEventListener('load', function () {
    navigator.serviceWorker.register(new URL('sw.js', ROOT).href, { scope: ROOT.href })
      .then(function (reg) {
        reg.addEventListener('updatefound', function () {
          var sw = reg.installing;
          if (!sw) return;
          sw.addEventListener('statechange', function () {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) {
              toast('新しい版を取り込みました。次に開いたときから反映されます。');
            }
          });
        });
        reg.update().catch(function () {});
      })
      .catch(function (err) { console.warn('[Tsumu] Service Worker を登録できませんでした:', err); });
  });

  /* 困ったときの手動リセット。コンソールで tsumuClearCaches() を呼んでから再読込 */
  window.tsumuClearCaches = function () {
    if (!navigator.serviceWorker.controller) return Promise.resolve(false);
    navigator.serviceWorker.controller.postMessage({ type: 'tsumu-clear-caches' });
    return new Promise(function (resolve) {
      navigator.serviceWorker.addEventListener('message', function h(e) {
        if (e.data && e.data.type === 'tsumu-caches-cleared') {
          navigator.serviceWorker.removeEventListener('message', h);
          resolve(true);
        }
      });
    });
  };
})();