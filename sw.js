/* Stashday service worker.
   The app page comes from the network first (with a short timeout) so a new
   release shows up on the next open; the saved copy is the fallback when the
   phone is offline or slow. Static files stay cache-first with a background
   refresh.

   VERSION is the single place the app's version lives. Bump it on a release:
   index.html asks this worker for it, so nothing else needs editing. */
const VERSION = '1.1.0';
const CACHE = 'stashday-' + VERSION;
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/privacy.html'];
const HTML_TIMEOUT = 3000;   // how long a slow network gets before the saved page is shown

self.addEventListener('install', e => {
  // No skipWaiting here: the new worker waits until the page says it is safe,
  // so an update can never land mid-typing or reload in a loop.
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      // Only Stashday's own caches. Never localStorage, IndexedDB, the Firestore
      // offline cache or anything holding a login.
      .then(keys => Promise.all(keys.filter(k => k.startsWith('stashday-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  const msg = e.data && e.data.type;
  if (msg === 'SKIP_WAITING') return self.skipWaiting();
  if (msg === 'GET_VERSION' && e.ports && e.ports[0]) e.ports[0].postMessage({ version: VERSION });
});

/* The page itself: network first, saved copy if the network is slow or gone. */
async function pageFirst(event, req, key) {
  const cache = await caches.open(CACHE);
  const net = fetch(req).then(res => {
    if (res && !res.redirected && res.ok) cache.put(key, res.clone()).catch(() => {});
    return res;
  });
  const cached = await cache.match(key);
  if (!cached) return net;                      // nothing saved yet, so the network is the only option
  let timer;
  const slow = new Promise(r => { timer = setTimeout(() => r(slow), HTML_TIMEOUT); });
  try {
    const res = await Promise.race([net, slow]);
    clearTimeout(timer);
    if (res === slow) { event.waitUntil(net.catch(() => {})); return cached; }
    return res;
  } catch (_) {
    clearTimeout(timer);                        // offline
    return cached;
  }
}

/* Everything else: serve the saved copy at once, refresh it in the background. */
async function staleWhileRevalidate(event, req, key, isFont) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(key);
  const net = fetch(req).then(res => {
    if (res && !res.redirected && (res.ok || (isFont && res.type === 'opaque'))) cache.put(key, res.clone()).catch(() => {});
    return res;
  });
  if (cached) { event.waitUntil(net.catch(() => {})); return cached; }
  return net;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  // Google sign-in and the Digital Asset Links file are never touched or cached.
  if (sameOrigin && (url.pathname.startsWith('/.well-known/') || url.pathname.startsWith('/__/'))) return;
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  // Everything else off-site — Firebase, Firestore, Google accounts — goes straight through.
  if (!sameOrigin && !isFont) return;

  const isNav = sameOrigin && req.mode === 'navigate';
  const isAppShell = isNav && (url.pathname === '/' || url.pathname === '/index.html');
  const key = isAppShell ? '/' : (isNav ? url.origin + url.pathname : req);

  e.respondWith(isNav ? pageFirst(e, req, key) : staleWhileRevalidate(e, req, key, isFont));
});
