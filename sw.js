
const BASE = new URL("./", self.location.href);

const PUBLIC_CACHE = "sol-travel-public-v3";
const ADMIN_CACHE = "sol-travel-admin-v3";
const STATIC_CACHE = "sol-travel-static-v3";

const CACHE_NAMES = [PUBLIC_CACHE, ADMIN_CACHE, STATIC_CACHE];

const PUBLIC_CORE_ASSETS = [
  "./",
  "./index.html",
  "./viaje.html",
  "./solicitar-opinion.html",
  "./manifest.webmanifest",
  "./img/logo-sol-travel.png",
  "./img/icon-192.png",
  "./img/icon-512.png",
  "./img/icon-maskable-512.png"
].map(path => new URL(path, BASE).href);

function isAdminRoute(url) {
  return url.pathname === new URL("admin.html", BASE).pathname;
}

function isAdminAsset(url) {
  return isAdminRoute(url) ||
    ["portal-admin.js", "admin-recomendaciones.js"].some(name =>
      url.pathname.endsWith("/" + name)
    );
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
      .then(keys => Promise.all(
        keys.filter(key =>
          key.startsWith("sol-travel-") &&
          !CACHE_NAMES.includes(key)
        ).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;

  if (request.method !== "GET") return;

  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(BASE.pathname)) return;

  if (request.mode === "navigate") {
    const cacheName = isAdminRoute(url)
      ? ADMIN_CACHE
      : PUBLIC_CACHE;

    event.respondWith(
      fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(cacheName).then(cache =>
            cache.put(request, copy)
          );
        }
        return response;
      }).catch(() =>
        caches.match(request).then(response =>
          response || caches.match(
            new URL(
              isAdminRoute(url) ? "admin.html" : "index.html",
              BASE
            ).href
          )
        )
      )
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      const cacheName = isAdminAsset(url)
        ? ADMIN_CACHE
        : STATIC_CACHE;

      if (cached) return cached;

      return fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(cacheName).then(cache =>
            cache.put(request, copy)
          );
        }
        return response;
      });
    })
  );
});
