// App-shell cache. API calls always go to the network.
const C = 'zoastro-v2';
const SHELL = ['./', 'index.html', 'styles.css', 'mods.css', 'app.js', 'mod-onboard.js', 'mod-discover.js', 'mod-money.js', 'mod-account.js', 'config.js', 'manifest.webmanifest', 'vendor/supabase-js-2.45.4/supabase.js', 'vendor/supabase-js-2.45.4/591.supabase.js', 'img/doodle.jpg', 'img/icon-192.png',
  'img/aarohi.jpg', 'img/neha.jpg', 'img/meera.jpg', 'img/komal.jpg', 'img/vishnu.jpg', 'img/jyotish.jpg', 'img/rhea.jpg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // Vendored libraries live under a versioned path and never change: serve them from cache first.
  if (u.pathname.includes('/vendor/')) { e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { const cp = r.clone(); if (r.ok) caches.open(C).then(c => c.put(e.request, cp)); return r; }))); return; }
  // network first so deploys show up immediately; cache as offline fallback
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
