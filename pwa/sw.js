/**
 * Offline-first Service Worker for Wardrobe Analyzer PWA.
 *
 * Strategy:
 *   - Precaches the entire local app shell on install.
 *   - Cleans up old versioned caches on activate.
 *   - Cache-first for same-origin GET requests.
 *   - Fail-closed block (403) for any external/cross-origin network requests.
 */

const CACHE_NAME = "wardrobe-analyzer-v10";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/app.css",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-192.svg",
  "./icons/icon-512.svg",
  "./js/app.js",
  "./js/schema.js",
  "./js/crypto.js",
  "./js/engine.js",
  "./js/economics.js",
  "./js/color_harmony.js",
  "./js/anti_impulse.js",
  "./js/packing.js",
  "./js/laundry.js",
  "./js/outfit_advisor.js",
  "./js/mannequin.js",
  "./js/health_score.js",
  "./js/savings_budget.js",
  "./js/target_editor.js",
  "./js/demo_mode.js",
  "./js/db.js",
  "./js/image_capture.js",
  "./js/zip_reader.js",
  "./js/zip_writer.js",
  "./js/backup.js",
  "./js/review_queue.js",
  "./js/ui/matrix_view.js",
  "./js/ui/shopping_view.js",
  "./js/ui/anti_impulse_view.js",
  "./js/ui/inventory_view.js",
  "./js/ui/outfit_view.js",
  "./js/ui/mannequin_view.js",
  "./js/ui/packing_view.js",
  "./js/ui/capture_view.js",
  "./js/ui/data_view.js",
  "./js/ui/target_editor_view.js",
  "./js/ui/review_view.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheKeys) =>
        Promise.all(
          cacheKeys
            .filter((key) => key !== CACHE_NAME)
            .map((staleKey) => caches.delete(staleKey)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const requestUrl = new URL(request.url);

  // Fail-closed: strictly reject any external/cross-origin runtime network requests.
  if (requestUrl.origin !== self.location.origin) {
    event.respondWith(
      new Response("Offline-only PWA: external network requests are forbidden.", {
        status: 403,
        statusText: "Forbidden",
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      }),
    );
    return;
  }

  if (request.method !== "GET") {
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(async (cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      try {
        const networkResponse = await fetch(request);
        if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
          const cache = await caches.open(CACHE_NAME);
          cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      } catch (err) {
        if (request.mode === "navigate") {
          const fallbackShell = await caches.match("./index.html", { ignoreSearch: true });
          if (fallbackShell) {
            return fallbackShell;
          }
        }
        return new Response(`Offline cache miss: ${err.message}`, {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
    }),
  );
});
