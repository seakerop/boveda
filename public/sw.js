// Service worker: la app abre sin conexión con el último código descargado (los
// datos viven cifrados en IndexedDB, no aquí). El build sustituye __BUILD_ID__ por
// un id que crece con el tiempo y __ASSETS__ por la lista de archivos de la versión.
//
// Cada versión se sirve entera de su caché, página incluida: nunca se mezclan la
// página de una con los trozos de otra. Una versión nueva se descarga completa y
// espera; entra cuando la persona lo pide (mensaje 'actualizar') o al volver a abrir
// la app. La anterior se guarda una versión más, por si queda una pestaña con ella.
// Las llamadas a /api y a APIs externas nunca se cachean.
const ID = '__BUILD_ID__';
const CACHE = `boveda-${ID}`;
const ASSETS = __ASSETS__;
const SHELL = ['/', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/apple-touch-icon.png'];

// Lo guardado se busca solo por su dirección. Un hosting que responda con
// "Vary: Origin" haría que los trozos precargados no se encontrasen nunca (el
// navegador pide los módulos con otra cabecera que la precarga).
const SAME = { ignoreVary: true };

async function install() {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
  // La página tiene que ser la de esta versión: si el despliegue estaba a medias,
  // la instalación falla, sigue la anterior y se reintenta en la próxima visita.
  const html = await (await cache.match('/')).text();
  const main = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  if (main && !ASSETS.includes(main)) throw new Error('página de otra versión');
  // Los nombres llevan hash: lo que no ha cambiado se copia de la versión anterior.
  await Promise.all(
    ASSETS.map(async (u) => {
      const old = await caches.match(u, SAME);
      return old ? cache.put(u, old) : cache.add(u);
    })
  );
}

async function activate() {
  const mine = (await caches.keys()).filter((k) => k.startsWith('boveda-')).sort();
  const previous = mine.filter((k) => k < CACHE).pop();
  await Promise.all(mine.filter((k) => k !== CACHE && k !== previous).map((k) => caches.delete(k)));
  await self.clients.claim();
}

self.addEventListener('install', (e) => e.waitUntil(install().catch((err) => caches.delete(CACHE).then(() => Promise.reject(err)))));
self.addEventListener('activate', (e) => e.waitUntil(activate()));

self.addEventListener('message', (e) => {
  if (e.data === 'actualizar') self.skipWaiting();
  // ¿Esta versión contiene el archivo con el que está funcionando la página?
  if (e.data?.main) e.ports[0]?.postMessage(ASSETS.includes(e.data.main));
  // Con la app bloqueada y en segundo plano, si no hay más ventanas, entra sola.
  if (e.data === 'actualizar-si-sola') {
    e.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => all.length <= 1 && self.skipWaiting())
    );
  }
});

// Solo se guarda lo que de verdad es ese archivo (un 200 que no sea el HTML de la
// página, que el hosting devuelve para rutas desconocidas).
const isFile = (res) => res.ok && res.type !== 'opaque' && !(res.headers.get('content-type') || '').includes('text/html');

async function page(req) {
  return (await (await caches.open(CACHE)).match('/', SAME)) || fetch(req);
}

// Primero esta versión y después cualquiera: una pestaña con la anterior sigue
// encontrando sus trozos.
async function asset(req) {
  const cache = await caches.open(CACHE);
  const hit = (await cache.match(req, SAME)) || (await caches.match(req, SAME));
  if (hit) return hit;
  const fresh = await fetch(req);
  if (isFile(fresh)) cache.put(req, fresh.clone());
  return fresh;
}

async function other(req) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(req);
    if (isFile(fresh)) cache.put(req, fresh.clone());
    return fresh;
  } catch {
    return (await cache.match(req, { ignoreSearch: true, ...SAME })) || Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api') || url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') e.respondWith(page(req));
  else if (url.pathname.startsWith('/assets/')) e.respondWith(asset(req));
  else e.respondWith(other(req));
});
