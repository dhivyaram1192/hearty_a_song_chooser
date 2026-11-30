/*
 * Service worker: caches every app file on first visit, then serves them
 * from the phone's cache so the app works with no internet.
 * Bump CACHE_VERSION whenever you change any file, so phones pick up the update.
 */
const CACHE_VERSION = "hearty-v2";
const FILES = [
  "./",
  "index.html",
  "manifest.json",
  "js/recommender.js",
  "js/mood.js",
  "js/app.js",
  "data/songs.csv",
  "data/questions.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(hit => hit || fetch(event.request))
  );
});
