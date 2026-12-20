const CACHE_NAME = 'finatrack-v26';
const SHARE_TMP_CACHE = 'finatrack-share-tmp';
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

// Share Target handler (ephemeral single-use image cache + text SMS forwarding)
// plus Network-First for dynamic pages and Cache-First for static assets
self.addEventListener('fetch', (event) => {
  const req = event.request;
  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  // 1. Handle Android PWA Share Target POST /share-target
  if (req.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith((async () => {
      try {
        const formData = await req.formData();
        const file = formData.get('screenshot');
        if (file && typeof file !== 'string' && file.size > 0 && file.size <= 15 * 1024 * 1024 && /^image\//i.test(file.type || '')) {
          const cache = await caches.open(SHARE_TMP_CACHE);
          const tmpRes = new Response(file, {
            headers: {
              'Content-Type': file.type || 'image/png',
              'X-Finatrack-Temp-Share': '1'
            }
          });
          await cache.put('/_share_tmp/latest', tmpRes);
          return Response.redirect('/rider?shared_scan=1#live-shift-card', 303);
        }

        const title = String(formData.get('title') || '').trim();
        const text = String(formData.get('text') || '').trim();
        const sharedUrl = String(formData.get('url') || '').trim();
        const combined = [text, title, sharedUrl].filter(Boolean).join(' ').slice(0, 1000).trim();
        if (combined) {
          return Response.redirect('/?shared_text=' + encodeURIComponent(combined) + '#smart-autopilot-hub', 303);
        }
      } catch (e) {}
      return Response.redirect('/rider?auto_scan=1#live-shift-card', 303);
    })());
    return;
  }

  // 2. Serve ephemeral shared image once, then delete immediately
  if (req.method === 'GET' && url.pathname === '/_share_tmp/latest') {
    event.respondWith((async () => {
      const cache = await caches.open(SHARE_TMP_CACHE);
      const cached = await cache.match('/_share_tmp/latest');
      await caches.delete(SHARE_TMP_CACHE);
      return cached || new Response('Not Found', { status: 404 });
    })());
    return;
  }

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

// Notification click handler for Alarm-style Morning Flip, Mid-Shift & Evening Check-In reminders
self.addEventListener('notificationclick', (event) => {
  const notifData = (event.notification && event.notification.data) || {};
  const title = (event.notification && event.notification.title) || 'FinaTrack Alarm';
  const body = (event.notification && event.notification.body) || 'Time to check your FinaTrack shift target.';
  const targetUrl = notifData.url || '/rider#morning-quest-card';
  const isSnooze = event.action === 'snooze';
  event.notification.close();

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      if (isSnooze) {
        if (clientList.length > 0) {
          const client = clientList[0];
          try {
            client.postMessage({ type: 'ALARM_SNOOZED', minutes: 15, title, body, url: targetUrl });
          } catch (e) {}
          return 'focus' in client ? client.focus() : undefined;
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow('/rider?snooze=15#morning-quest-card');
        }
        return;
      }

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

// Receive alarm-grade nudge triggers from the app page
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
        vibrate: [300, 150, 300, 150, 450],
        requireInteraction: true,
        renotify: true,
        actions: [
          { action: 'open', title: '🎯 Open Quest' },
          { action: 'snooze', title: '⏰ Snooze 15m' }
        ],
        data: { url }
      })
    );
  }
});
