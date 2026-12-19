const PUBLIC_CACHE = "sol-travel-public-v2";
const ADMIN_CACHE = "sol-travel-admin-v2";
const STATIC_CACHE = "sol-travel-static-v2";
const CACHE_NAMES = [PUBLIC_CACHE, ADMIN_CACHE, STATIC_CACHE];
const PUBLIC_CORE_ASSETS = [
  "/",
  "/index.html",
  "/viaje.html",
  "/solicitar-opinion.html",
  "/manifest.webmanifest",
  "/img/logo-sol-travel.png",
  "/img/icon-192.png",
  "/img/icon-512.png",
  "/img/icon-maskable-512.png"
];

function isAdminRoute(url) {
  return url.pathname === "/admin.html" || url.pathname.startsWith("/admin.html/");
}

function isAdminAsset(url) {
  return isAdminRoute(url) ||
    ["admin.html", "portal-admin.js", "admin-recomendaciones.js"].some(name =>
      url.pathname === "/" + name || url.pathname.endsWith("/" + name));
}

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(PUBLIC_CACHE)
      .then(cache => cache.addAll(PUBLIC_CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => !CACHE_NAMES.includes(key)).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    const cacheName = isAdminRoute(url) ? ADMIN_CACHE : PUBLIC_CACHE;
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(cacheName).then(cache => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then(response =>
            response || caches.match(isAdminRoute(url) ? "/admin.html" : "/index.html")
          )
        )
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      const cacheName = isAdminAsset(url) ? ADMIN_CACHE : STATIC_CACHE;
      const network = fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(cacheName).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
