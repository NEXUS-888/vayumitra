// Service worker: makes the Copilot an installable app and lets its page open without a network.
// Network first, so you always get the newest page; the cached copy is only a backup.
// Live readings still need the MQTT broker: offline, the page shows "offline" instead of data.
const CACHE = 'vayumitra-v5';
const SHELL = ['./', 'index.html', 'building-view.js', 'room.html', 'app.js', 'ai-switch.js', 'style.css', 'vendor/mqtt.min.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
