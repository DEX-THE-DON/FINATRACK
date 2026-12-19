const CACHE_NAME = 'finatrack-v24';
const STATIC_ASSETS = [
  '/manifest.json',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  '/static/icons/icon.svg'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          return caches.delete(key);
        })
      );
    })
  );
  self.clients.claim();
});

// Network-First with Cache Fallback for dynamic pages; Cache-First for static assets
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // For navigation requests (pages)
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req));
    return;
  }

  // For static assets
  event.respondWith(
    caches.match(req).then((cached) => {
      return cached || fetch(req).then((res) => {
        if (res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      });
    })
  );
});

// Notification click handler for Morning Flip & Evening Check-In nudges
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/rider#morning-quest-card';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          if (client.navigate) {
            return client.navigate(targetUrl).then((navClient) => (navClient || client).focus()).catch(() => client.focus());
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

// Receive local nudge triggers from the app page
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SHOW_NUDGE' && self.registration && typeof self.registration.showNotification === 'function') {
    const title = String(data.title || 'FinaTrack Daily Quest');
    const body = String(data.body || 'Tap to check your Mystery Card!');
    const url = String(data.url || '/rider#morning-quest-card');
    const tag = String(data.tag || 'finatrack-nudge');
    event.waitUntil(
      self.registration.showNotification(title, {
        body,
        icon: '/static/icons/icon-192.png',
        badge: '/static/icons/icon-192.png',
        tag,
        data: { url }
      })
    );
  }
});
