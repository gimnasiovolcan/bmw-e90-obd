// Cambia VERSION al publicar cualquier cambio para renovar la caché.
const VERSION = 'v5';
const CACHE = `e90obd-${VERSION}`;
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'icon.svg',
  'src/app.js', 'src/elm.js', 'src/bmw/probe.js',
  'src/obd/parse.js', 'src/obd/pids.js', 'src/obd/dtc.js', 'src/obd/csv.js', 'src/obd/session.js',
  'src/transport/base.js', 'src/transport/ble.js', 'src/transport/serial.js', 'src/transport/simulator.js',
  'src/transport/native.js',
  'src/ui/dom.js', 'src/ui/state.js', 'src/ui/connect.js', 'src/ui/faults.js', 'src/ui/live.js',
  'src/ui/log.js', 'src/ui/terminal.js', 'src/ui/probe.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('e90obd-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  event.respondWith(caches.open(CACHE).then(async (cache) => {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    try {
      return await fetch(request);
    } catch (error) {
      if (request.mode === 'navigate') return cache.match('index.html');
      throw error;
    }
  }));
});
