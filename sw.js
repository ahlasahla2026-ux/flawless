// flawless service worker: lets the app install on phones and open without
// the network.
//
// What it does and doesn't keep:
// - The app's own files (pages, scripts, styles, icons) are always fetched
//   fresh when there is a connection. The saved copy is only used offline, so
//   a new deploy shows up right away.
// - Library files from cdn.jsdelivr.net with an exact version in their address
//   (supabase-js, MathJax) never change, so the saved copy is used first.
// - Nothing else is touched: no /api/ calls (the Supabase settings), no
//   Supabase calls (sign-in, data, photos), nothing that isn't a GET. Those
//   always go straight to the network, so sign-in and data are never stale.
// - Map tiles, the map style and place searches (OpenStreetMap, VersaTiles) are
//   never saved: their rules don't allow keeping tiles for offline use. The trip
//   map needs a connection. MapLibre (vendor/maplibre, about 1 MB) is left out of
//   the install too, so the app stays quick to install.
// - A trip's tickets, QR codes and plan are kept for offline use by trip-files.js
//   itself, in its own cache "trip-offline" (not touched here, and not cleared on a
//   new version); the trip opens from it when there is no connection.
// - Something shared into flawless from another app (Android's share sheet) arrives as
//   a POST to /share-target: it's kept in the cache "share-inbox" (not cleared on a new
//   version) until the app asks which trip it's for (share.js).
// - It also shows phone notifications (score changes, reminders) sent by the edge
//   functions notify-score and send-reminders, and opens the app when one is tapped.
const CACHE = 'flawless-v59';

// The app shell, saved at install time so the app opens offline.
const SHELL = [
  '/',
  '/styles.css',
  '/app.js',
  '/install.js',
  '/ui.js',
  '/member.js',
  '/admin.js',
  '/activities.js',
  '/trip.js',
  '/trip-files.js',
  '/trip-email.js',
  '/trip-phone.js',
  '/trip-ask.js',
  '/trip-costs.js',
  '/trip-todos.js',
  '/trip-people.js',
  '/phrasebook.js',
  '/phrases-ja.js',
  '/share.js',
  '/places.js',
  '/tripmap.js',
  '/mapstyle.js',
  '/translator.js',
  '/translator-core.js',
  '/translator-worklet.js',
  '/vendor/leaflet/leaflet.js',
  '/vendor/leaflet/leaflet.css',
  '/learn.js',
  '/learn-ui.js',
  '/kings2-verses.js',
  '/path-ask.js',
  '/path-files.js',
  '/testplan.js',
  '/tournament.js',
  '/phone.js',
  '/timer.js',
  '/school.js',
  '/errors.js',
  '/today.js',
  '/reminders.js',
  '/snapshot-card.js',
  '/student-snapshot.js',
  '/push.js',
  '/math.js',
  '/math-tex.js',
  '/figures.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // One missing file must not stop the app from installing.
    await Promise.all(SHELL.map((url) =>
      fetch(url, { cache: 'no-cache' })
        .then((res) => (res.ok ? cache.put(url, res) : null))
        .catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith('flawless-') && n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

function isPinnedLibrary(url) {
  // e.g. /npm/@supabase/supabase-js@2.120.1/+esm or /npm/mathjax@3.2.2/es5/tex-svg.js
  return url.hostname === 'cdn.jsdelivr.net' && /@\d+\.\d+\.\d+/.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Something shared into flawless from another app (manifest share_target).
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share-target') {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/')) return; // settings: always live
    event.respondWith(networkFirst(req, url));
    return;
  }
  if (isPinnedLibrary(url)) {
    event.respondWith(cacheFirst(req));
  }
  // Anything else (Supabase, Google, maps) is left to the browser as usual.
});

// Keep what was shared (its files, title, text and link) in the cache "share-inbox" for the
// app (share.js), which asks which trip it's for, then open the app. Nothing is sent anywhere here.
const INBOX = 'share-inbox';
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const cache = await caches.open(INBOX);
    const files = form.getAll('files').filter((f) => f && typeof f === 'object' && 'size' in f && f.size > 0).slice(0, 10);
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      await cache.put(`/__share/${id}/${i}`, new Response(f, {
        headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || '') },
      }));
    }
    const text = (name) => String(form.get(name) || '').slice(0, 20000);
    await cache.put(`/__share/${id}/meta`, new Response(JSON.stringify({
      at: Date.now(), title: text('title'), text: text('text'), url: text('url'), count: files.length,
    }), { headers: { 'content-type': 'application/json' } }));
  } catch {
    // Nothing kept: the app just opens.
  }
  return Response.redirect('/?shared=1', 303);
}

async function networkFirst(req, url) {
  const cache = await caches.open(CACHE);
  const isPage = req.mode === 'navigate';
  // Every page of the app is the same index.html, so one saved copy serves them.
  // The address may carry sign-in details (#access_token, ?error=…): those are
  // never part of what is saved, because the copy is always stored as '/'.
  const key = isPage ? '/' : url.pathname;
  try {
    const res = await fetch(req);
    // A redirected answer can't be replayed for a page later, so it isn't saved.
    if (res.ok && !res.redirected && (isPage || SHELL.includes(url.pathname))) {
      cache.put(key, res.clone());
    }
    return res;
  } catch (err) {
    const saved = await cache.match(key);
    if (saved) return saved;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(req);
  if (saved) return saved;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

// A notification from notify-score: { title, body, tag, url }.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: event.data?.text() }; }
  const title = data.title || 'flawless';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    tag: data.tag || undefined,          // the newest score for a match replaces the older one
    renotify: !!data.tag,                // ...and still buzzes the phone
    icon: '/icons/icon-192.png',
    badge: '/icons/favicon.png',
    data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (open) {
      const w = await open.focus();
      // A reminder opens "היום שלי" (/?go=today), the morning snapshot the Parent tab (/?go=parent):
      // load it in the open app too.
      if (url !== new URL('/', self.location.origin).href && w && 'navigate' in w) return w.navigate(url).catch(() => w);
      return w;
    }
    return self.clients.openWindow(url);
  })());
});
