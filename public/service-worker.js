const CACHE_NAME = 'ntw-static-v51';
const APP_ROOT = new URL('./', self.location).pathname;
const STATIC_FILE = /\.(?:css|js|webmanifest|ico|png|jpe?g|webp|svg)$/i;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll([
      new URL('./', self.location).href,
      new URL('./index.html', self.location).href,
      new URL('./manifest.webmanifest', self.location).href
    ]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('ntw-static-') && name !== CACHE_NAME).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search || !url.pathname.startsWith(APP_ROOT)) return;
  if (url.pathname.includes('/rest/v1/') || url.pathname.includes('/auth/v1/') || url.pathname.includes('/functions/v1/')) return;
  if (!STATIC_FILE.test(url.pathname)) {
    if (request.mode !== 'navigate') return;
    event.respondWith(fetch(request));
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    const update = fetch(request, { cache: 'no-cache' }).then(response => {
      if (response.ok && response.type === 'basic') cache.put(request, response.clone());
      return response;
    });
    if (cached) {
      event.waitUntil(update.catch(error => console.warn('No se pudo actualizar un recurso estático en caché:', error)));
      return cached;
    }
    return update;
  })());
});
