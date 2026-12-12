const CACHE = 'ayini-shell-v4';
const ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/fonts.css',
  '/app.js',
  '/api.js',
  '/ui.js',
  '/views.js',
  '/control.js',
  '/intel.js',
  '/charts.js',
  '/manifest.webmanifest',
  '/assets/icon.svg',
  '/assets/icon-192.png',
  '/assets/icon-512.png',
  '/assets/icon-maskable-512.png',
  '/assets/apple-touch-icon.png',
  '/assets/fonts/sora-normal-100-800.woff2',
  '/assets/fonts/grotesk-normal-300-700.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => Promise.allSettled(ASSETS.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.pathname.startsWith('/v1/')) return;
  e.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok && url.origin === location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(request).then((m) => m || (request.mode === 'navigate' ? caches.match('/index.html') : Response.error()))),
  );
});
