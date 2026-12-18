// Lock In offline support: the app's own files come from the network when it is
// there (so updates show at once) and from this cache when it is not.
// Pictures in img/ never change under the same name, so they come from the cache
// first; the big Focus backgrounds are kept the first time they are shown.
const CACHE = 'lockin-v4';
const IMG = [
  ...['mako', 'focus', 'savings', 'sport', 'rest', 'celebrate'].map((k) => `img/mako-${k}.webp`),
  ...['bani', 'obiective', 'proiecte', 'obiceiuri', 'focus', 'jurnal'].map((k) => `img/page-${k}.webp`),
  ...['on-fire', 'unstoppable', 'first-thousand', 'locked-in', 'discipline-master'].map((k) => `img/badge-${k}.svg`),
  ...['tokyo', 'cabin', 'penthouse', 'library', 'mountains', 'studio'].map((k) => `img/focus-${k}-mini.webp`),
  'img/focus-tokyo.webp',
];
const SHELL = [
  './', 'index.html', 'cloud.js', 'supabase.js', 'lucide.min.js', 'manifest.webmanifest',
  'lockin-192.png', 'lockin-512.png', 'lockin-touch.png', ...IMG,
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function keep(req, res) {
  if (res && (res.ok || res.type === 'opaque')) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && url.pathname.includes('/img/')) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => keep(req, res))));
  } else if (url.origin === location.origin) {
    e.respondWith(
      // no-cache: ask the server every time (a quick check), so a new version shows at once.
      fetch(req, { cache: 'no-cache' }).then((res) => keep(req, res)).catch(() =>
        caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html')))
    );
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => keep(req, res))));
  }
  // Everything else (the Supabase data) goes straight to the network.
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((cs) => (cs.length ? cs[0].focus() : self.clients.openWindow('./')))
  );
});
