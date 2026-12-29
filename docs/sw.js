/* Service Worker: App-Dateien offline verfügbar machen. Daten laufen über localStorage + Sync. */
// Bei jeder Änderung VERSION hier und ?v= in index.html gemeinsam hochzählen, sonst mischt das iPhone alte und neue Dateien
var VERSION = '20', CACHE = 'edi-v' + VERSION;
var FILES = ['./', 'index.html', 'app.css?v=' + VERSION, 'logic.js?v=' + VERSION, 'bilder.js?v=' + VERSION, 'app.js?v=' + VERSION, 'manifest.webmanifest', 'fonts/inter.woff2', 'fonts/space-grotesk.woff2',
  'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES.map(function (f) { return new Request(f, { cache: 'reload' }); })); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
// Netzwerk zuerst (damit Updates sofort ankommen), offline aus dem Cache
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // no-cache: beim Server nachfragen, statt bis zu 10 Minuten alte Dateien aus dem Browser-Cache zu nehmen
  e.respondWith(fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
    if (res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); }
    return res;
  }).catch(function () {
    return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || caches.match('index.html'); });
  }));
});
