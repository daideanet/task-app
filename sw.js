'use strict';

// 電波がないときも開けるようにする。つながるときは常に新しい版を使う
const CACHE = 'task-app-v11';
const FILES = ['./', 'style.css', 'logic.js', 'config.js', 'store.js', 'drag.js', 'app.js', 'manifest.webmanifest', 'apple-touch-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    // 端末に残った古いファイル（GitHub Pages は10分間使い回す）ではなく、毎回サーバーに確かめる
    fetch(request, { cache: 'no-cache' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }))
  );
});
