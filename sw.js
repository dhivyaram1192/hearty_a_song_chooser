/*
 * Service worker: caches every app file on first visit, then serves them
 * from the phone's cache so the app works with no internet.
 * Bump CACHE_VERSION whenever you change any file, so phones pick up the update.
 */
const CACHE_VERSION = "hearty-v11";
const FILES = [
  "./",
  "index.html",
  "manifest.json",
  "js/ui.js",
  "js/recommender.js",
  "js/mood.js",
  "js/app.js",
  "data/songs.csv",
  "data/questions.json",
  "data/audio.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-192.png",
  "icons/icon-maskable-512.png",
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    await cache.addAll(FILES);
    // Also store every MP3 listed in data/audio.json for offline playback
    const audio = await (await cache.match("data/audio.json")).json();
    await cache.addAll(Object.values(audio));
    await self.skipWaiting();
  })());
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
