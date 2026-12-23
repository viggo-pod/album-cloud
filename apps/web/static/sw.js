const CACHE_NAME = 'album-cloud-shell-v4';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/health/') ||
    url.pathname.startsWith('/media/')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => response)
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  if (['script', 'style', 'font', 'manifest'].includes(request.destination)) {
    // 静态资源采用 Network-First：在线时优先拉取最新版本并更新缓存，离线时回退已缓存副本
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          throw new Error('Network unavailable and asset not cached');
        }),
    );
  }
});

self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.slice(0, 120)
      : 'New arrival · 新品上架';
  const body =
    typeof payload.body === 'string' && payload.body.trim()
      ? payload.body.slice(0, 200)
      : 'Tap to view · 点击查看新品';
  let candidate = null;
  try {
    if (typeof payload.url === 'string')
      candidate = new URL(payload.url, self.location.origin);
  } catch {
    candidate = null;
  }
  const url =
    candidate &&
    candidate.origin === self.location.origin &&
    (candidate.pathname.startsWith('/products/') ||
      (candidate.pathname === '/' && candidate.searchParams.has('newArrivals')))
      ? candidate.href
      : self.location.origin;
  const notificationPath = new URL(url).pathname;
  const tag =
    typeof payload.tag === 'string' && payload.tag.trim()
      ? payload.tag.slice(0, 120)
      : `new-arrivals:${notificationPath}`;
  let image = null;
  try {
    if (typeof payload.image === 'string' && payload.image.trim()) {
      image = new URL(payload.image, self.location.origin);
    }
  } catch {
    image = null;
  }
  const safeImage =
    image &&
    image.origin === self.location.origin &&
    image.pathname.startsWith('/media/')
      ? image.href
      : undefined;
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      ...(safeImage ? { image: safeImage } : {}),
      tag,
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let candidate;
  try {
    candidate = new URL(
      typeof event.notification.data?.url === 'string'
        ? event.notification.data.url
        : '/',
      self.location.origin,
    );
  } catch {
    candidate = new URL('/', self.location.origin);
  }
  const target =
    candidate.origin === self.location.origin &&
    (candidate.pathname.startsWith('/products/') ||
      (candidate.pathname === '/' && candidate.searchParams.has('newArrivals')))
      ? candidate.href
      : self.location.origin;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(
      async (clients) => {
        for (const client of clients) {
          if ('focus' in client) {
            await client.navigate(target);
            return client.focus();
          }
        }
        return self.clients.openWindow(target);
      },
    ),
  );
});
