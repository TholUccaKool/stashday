/* PWA install + self-update tests — run with:  node --test tests/pwa.test.js
   Reads the real files, so these check what actually ships. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const SRC = read('index.html');
const SW = read('sw.js');
const MANIFEST = JSON.parse(read('manifest.webmanifest'));
const VERCEL = JSON.parse(read('vercel.json'));

// Strip comments so these checks read the code, not the prose describing it.
const code = src => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
const SWC = code(SW);

const region = (src, tag) => {
  const a = src.split(`/* [${tag}:start]`);
  assert.equal(a.length, 2, `missing /* [${tag}:start] */`);
  const b = a[1].split(`/* [${tag}:end] */`);
  assert.equal(b.length, 2, `missing /* [${tag}:end] */`);
  return b[0].slice(b[0].indexOf('*/') + 2);
};

const pwa = new Function(
  region(SRC, 'pwa-core') + '\n' + region(SRC, 'pwa-install')
  + '\nreturn { updateBlocked, mayReload, mayCheck, UPDATE_GAP, RELOAD_GUARD, isStandalone, isApple };'
)();

/* A tiny stand-in for the bits of the DOM updateBlocked() looks at. */
function fakeDoc({ sheetOpen = false, focusTag = null, spendAmt = '', spendNote = '' } = {}) {
  const el = (tag, value) => ({ matches: sel => sel.split(',').some(s => s.trim() === tag), value });
  const ids = {
    overlay: { classList: { contains: c => c === 'open' && sheetOpen } },
    'sp-amt': el('input', spendAmt),
    'sp-note': el('input', spendNote)
  };
  return { getElementById: id => ids[id] || null, activeElement: focusTag ? el(focusTag, '') : null };
}
const store = () => {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };
};

/* ------------------------------------------------------------- never interrupt */
test('an idle page may update quietly', () => {
  assert.equal(pwa.updateBlocked(fakeDoc()), false);
});

test('an update never lands while a sheet is open or a field is focused', () => {
  assert.equal(pwa.updateBlocked(fakeDoc({ sheetOpen: true })), true);
  assert.equal(pwa.updateBlocked(fakeDoc({ focusTag: 'input' })), true);
  assert.equal(pwa.updateBlocked(fakeDoc({ focusTag: 'select' })), true);
  assert.equal(pwa.updateBlocked(fakeDoc({ focusTag: 'textarea' })), true);
  assert.equal(pwa.updateBlocked(fakeDoc({ focusTag: 'button' })), false);
});

test('a half-filled spend form blocks an update even when nothing is focused', () => {
  assert.equal(pwa.updateBlocked(fakeDoc({ spendAmt: '4.50' })), true);
  assert.equal(pwa.updateBlocked(fakeDoc({ spendNote: 'coffee' })), true);
  assert.equal(pwa.updateBlocked(fakeDoc({ spendAmt: '   ' })), false);   // whitespace is not typing
});

/* ------------------------------------------------------------- no reload loop */
test('a second update reload in quick succession is refused', () => {
  const s = store(), t0 = 1_000_000;
  assert.equal(pwa.mayReload(s, t0), true);
  assert.equal(pwa.mayReload(s, t0 + 1000), false);
  assert.equal(pwa.mayReload(s, t0 + 29_999), false);
  assert.equal(pwa.mayReload(s, t0 + 30_001), true);
});

test('pressing Update always applies it; only automatic reloads are guarded', () => {
  const fn = SRC.split('function applyUpdate(manual)')[1].split('\n}')[0];
  assert.match(fn, /if \(!manual && !mayReload\(/, 'the loop guard is skipped for a deliberate tap');
  assert.match(SRC, /case 'applyUpdate': return applyUpdate\(true\);/, 'the button passes manual');
  // the quiet path must stay guarded
  const ready = SRC.split('function updateReady(worker)')[1].split('\n}')[0];
  assert.match(ready, /applyUpdate\(\);/, 'automatic updates go through the guard');
  assert.ok(!/applyUpdate\(true\)/.test(ready), 'automatic updates never bypass the guard');
});

test('a missing sessionStorage does not block an update', () => {
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(pwa.mayReload(broken, Date.now()), true);
});

/* ------------------------------------------------------------- check throttle */
test('update checks are throttled to once every few minutes', () => {
  const now = 5_000_000;
  assert.equal(pwa.mayCheck(0, now), true);            // first check always runs
  assert.equal(pwa.mayCheck(now, now + 1000), false);
  assert.equal(pwa.mayCheck(now, now + 4 * 60 * 1000), false);
  assert.equal(pwa.mayCheck(now, now + pwa.UPDATE_GAP), true);
  assert.ok(pwa.UPDATE_GAP >= 60_000 && pwa.UPDATE_GAP <= 15 * 60 * 1000, 'gap is a few minutes');
});

/* ------------------------------------------------------------- install row */
test('the install row is hidden once the app is installed', () => {
  const mq = on => ({ matchMedia: () => ({ matches: on }), navigator: {}, document: {} });
  assert.equal(pwa.isStandalone(mq(true)), true);
  assert.equal(pwa.isStandalone(mq(false)), false);
  // the Google Play app (a TWA) reports itself through the referrer
  assert.equal(pwa.isStandalone({ matchMedia: () => ({ matches: false }), navigator: {}, document: { referrer: 'android-app://com.tholucca.stashday' } }), true);
  // iOS standalone
  assert.equal(pwa.isStandalone({ matchMedia: () => ({ matches: false }), navigator: { standalone: true }, document: {} }), true);
});

test('iPhone and iPad get the Share steps, Android gets the prompt', () => {
  assert.equal(pwa.isApple('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari'), true);
  assert.equal(pwa.isApple('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari'), true);
  assert.equal(pwa.isApple('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome'), false);
  const card = SRC.split('function installCardHTML()')[1].split('\n}')[0];
  assert.match(card, /if \(Install\.done\) return '';/, 'hidden when already installed');
  assert.match(card, /Share/, 'iOS branch names Share');
  assert.match(card, /Add to Home Screen/, 'iOS branch names Add to Home Screen');
});

/* ------------------------------------------------------------- manifest */
test('the manifest is installable and keeps the app identity it already had', () => {
  // These three decide which app this is. Changing any of them orphans the
  // existing installs and the Google Play app.
  assert.equal(MANIFEST.id, '/');
  assert.equal(MANIFEST.start_url, '/');
  assert.equal(MANIFEST.scope, '/');
  assert.equal(MANIFEST.name, 'Stashday');
  assert.equal(MANIFEST.short_name, 'Stashday');
  assert.equal(MANIFEST.display, 'standalone');
  assert.match(MANIFEST.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(MANIFEST.background_color, /^#[0-9a-f]{6}$/i);
});

test('the manifest has 192 and 512 icons plus a maskable one, all present on disk', () => {
  const bySize = s => MANIFEST.icons.filter(i => i.sizes === s);
  assert.ok(bySize('192x192').length >= 1, '192 icon');
  assert.ok(bySize('512x512').length >= 1, '512 icon');
  assert.ok(MANIFEST.icons.some(i => String(i.purpose || '').includes('maskable')), 'maskable icon');
  MANIFEST.icons.forEach(i => {
    assert.equal(i.type, 'image/png');
    assert.ok(fs.existsSync(path.join(root, i.src.replace(/^\//, ''))), 'missing file ' + i.src);
  });
});

/* ------------------------------------------------------------- iOS head tags */
test('the head carries what iPhone and iPad need', () => {
  assert.match(SRC, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(SRC, /<meta name="apple-mobile-web-app-title" content="Stashday">/);
  assert.match(SRC, /<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">/);
  assert.match(SRC, /<link rel="apple-touch-icon"[^>]*href="\/icon-192\.png">/);
  // black-translucent only works if the page pads for the notch and home bar
  assert.match(SRC, /viewport-fit=cover/);
  assert.ok((SRC.match(/env\(safe-area-inset-/g) || []).length >= 6, 'safe-area padding still in place');
});

/* ------------------------------------------------------------- service worker */
test('the worker waits instead of taking over mid-session', () => {
  const install = SWC.split("addEventListener('install'")[1].split("addEventListener('activate'")[0];
  assert.ok(!/skipWaiting/.test(install), 'install must not call skipWaiting');
  assert.match(SWC, /=== 'SKIP_WAITING'/, 'the page can ask it to start');
  assert.match(SWC, /=== 'GET_VERSION'/, 'the page can ask it its version');
  assert.match(SWC, /skipWaiting\(\)/, 'it can start when asked');
});

test('the page is fetched network-first with a short timeout, statics stay cached', () => {
  assert.match(SW, /HTML_TIMEOUT\s*=\s*(\d+)/);
  const ms = Number(SW.match(/HTML_TIMEOUT\s*=\s*(\d+)/)[1]);
  assert.ok(ms >= 1000 && ms <= 5000, `timeout ${ms}ms should be a few seconds`);
  assert.match(SW, /isNav \? pageFirst\(/, 'navigations go network-first');
  assert.match(SW, /: staleWhileRevalidate\(/, 'static files stay cache-first');
  assert.match(SW, /if \(!cached\) return net;/, 'with nothing saved it waits for the network');
});

test('only Stashday caches are deleted, never stored data', () => {
  const activate = SWC.split("addEventListener('activate'")[1].split("addEventListener('message'")[0];
  assert.match(activate, /k\.startsWith\('stashday-'\)/, 'scoped to this app\'s caches');
  for (const forbidden of ['localStorage', 'indexedDB', 'IDBFactory', 'deleteDatabase', 'caches.delete(k)']) {
    if (forbidden === 'caches.delete(k)') continue;   // that one is the point of activate
    assert.ok(!SWC.includes(forbidden), `service worker must never touch ${forbidden}`);
  }
  // the only thing it ever deletes is a cache whose name it checked first
  const deletes = SWC.match(/caches\.delete\([^)]*\)/g) || [];
  assert.equal(deletes.length, 1, 'exactly one delete call');
});

test('sign-in and Firestore are never cached or intercepted', () => {
  assert.match(SW, /url\.pathname\.startsWith\('\/__\/'\)/, 'the Firebase auth helper path is skipped');
  assert.match(SW, /url\.pathname\.startsWith\('\/\.well-known\/'\)/, 'assetlinks is skipped');
  assert.match(SW, /if \(!sameOrigin && !isFont\) return;/, 'all other off-site requests pass straight through');
  // the sync module and the redirect guard are untouched by this change
  assert.match(SRC, /location\.hostname !== 'stashday\.vercel\.app'\) location\.replace/, 'the redirect to the main address stays');
});

/* ------------------------------------------------------------- one version */
test('the version lives in exactly one place', () => {
  const decls = SW.match(/^const VERSION = '[^']+';$/gm) || [];
  assert.equal(decls.length, 1, 'sw.js declares VERSION once');
  assert.match(SW, /const CACHE = 'stashday-' \+ VERSION;/, 'the cache name is built from it');
  // index.html must not carry its own copy; it asks the worker
  assert.ok(!/APP_VERSION|const VERSION/.test(SRC.match(/<script>\n([\s\S]*?)\n<\/script>/)[1]),
    'index.html must not hardcode a version');
  assert.match(SRC, /type: 'GET_VERSION'/, 'the page asks the worker for it');
});

/* ------------------------------------------------------------- http caching */
test('sw.js and the page are kept out of the browser HTTP cache', () => {
  assert.match(SRC, /updateViaCache: 'none'/, 'the worker script itself bypasses the HTTP cache');
  const hdr = p => {
    const rule = VERCEL.headers.find(h => h.source === p);
    assert.ok(rule, 'no Cache-Control rule for ' + p);
    return rule.headers.find(h => h.key === 'Cache-Control').value;
  };
  assert.match(hdr('/sw.js'), /no-store/);
  assert.match(hdr('/'), /no-cache/);
  assert.match(hdr('/index.html'), /no-cache/);
  assert.match(hdr('/manifest.webmanifest'), /no-cache/);
  // the Firebase auth rewrites must survive
  assert.ok(VERCEL.rewrites.some(r => r.source === '/__/auth/:path*'), 'auth rewrite kept');
  assert.ok(VERCEL.rewrites.some(r => r.source === '/__/firebase/:path*'), 'firebase rewrite kept');
});

test('update checks are wired to open, foreground and online', () => {
  const init = SRC.split('function initServiceWorker()')[1].split('\n}\n')[0];
  assert.match(init, /visibilitychange/, 'checks when the app comes back to the front');
  assert.match(init, /addEventListener\('online'/, 'checks when a connection returns');
  assert.match(init, /checkForUpdate\(true\)/, 'checks when the app opens');
  assert.match(init, /controllerchange/, 'knows when the new worker has taken over');
  assert.match(init, /if \(!SW\.asked\)/, 'only reloads for an update it asked for');
});
