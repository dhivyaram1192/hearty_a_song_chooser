/*
 * Service worker: keeps Hearty working offline.
 *
 *  - App files (HTML / JS / data / icons): NETWORK FIRST, so a new version shows up
 *    as soon as the phone is online; falls back to the cache when offline.
 *  - Audio + movie posters: CACHE FIRST, stored in a separate, long-lived cache
 *    ("hearty-audio") that survives app updates, so they are downloaded only once.
 *  - Installing a new version never waits for audio: songs are cached in the
 *    background afterwards (and also the first time each one is played).
 *
 * The UI is the Next.js build (web/out-mobile). Its file names change with every build,
 * so phone_sync.py lists them in precache.json and they are cached on install.
 *
 * Bump CACHE_VERSION whenever you change any app file (phone_sync.py does it).
 */
const CACHE_VERSION = "hearty-v19";
const AUDIO_CACHE = "hearty-audio";
const FILES = [
  "./",
  "index.html",
  "manifest.json",
  "data/songs.csv",
  "data/questions.json",
  "data/audio.json",
  "data/posters.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-192.png",
  "icons/icon-maskable-512.png",
];

// Next.js bundles (_next/static/...) written by phone_sync.py
async function appFiles() {
  try {
    const r = await fetch("precache.json", { cache: "reload" });
    return r.ok ? await r.json() : [];
  } catch { return []; }
}

const isAudio = url => /\/(audio\/[^/]+\.(mp3|m4a|aac|ogg|wav)|posters\/[^/]+\.(jpe?g|png|webp))$/i.test(new URL(url).pathname);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // "reload" skips the browser's HTTP cache so we really get the new files
    const files = [...new Set([...FILES, ...(await appFiles())])];
    await cache.addAll(files.map(f => new Request(f, { cache: "reload" })));
    await self.skipWaiting();             // activate immediately, don't wait for old tabs
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE_VERSION && k !== AUDIO_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
    cacheAllAudio();                      // background: not awaited, never blocks the update
  })());
});

// Download songs listed in audio.json that are not cached yet; drop removed ones.
let audioSyncRunning = false;
async function cacheAllAudio() {
  if (audioSyncRunning) return;
  audioSyncRunning = true;
  try {
    const shell = await caches.open(CACHE_VERSION);
    const load = async f => {
      try { return await ((await shell.match(f)) || (await fetch(f))).json(); } catch { return {}; }
    };
    const [audioIndex, posterIndex] = await Promise.all([load("data/audio.json"), load("data/posters.json")]);
    // Posters first: small, and they make the app look complete straight away
    const wanted = new Set([...Object.values(posterIndex), ...Object.values(audioIndex)]
      .map(p => new URL(p, self.registration.scope).href));
    const audio = await caches.open(AUDIO_CACHE);
    // Songs downloaded through the PC server (audio/local-*, posters/local-*) belong to the app, keep them
    for (const req of await audio.keys())
      if (!wanted.has(req.url) && !/\/(audio|posters)\/local-/.test(req.url)) await audio.delete(req);
    for (const url of wanted) {
      if (await audio.match(url)) continue;
      try {
        const r = await fetch(url);
        if (r.ok) await audio.put(url, r);
      } catch { /* offline or failed: try again next time */ }
    }
  } catch { /* ignore */ } finally {
    audioSyncRunning = false;
  }
}

self.addEventListener("message", event => {
  if (event.data === "cache-audio") cacheAllAudio();
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || !req.url.startsWith(self.registration.scope)) return;

  if (isAudio(req.url)) {
    // Cache first; on a miss, fetch and keep it for offline
    event.respondWith((async () => {
      const audio = await caches.open(AUDIO_CACHE);
      const hit = await audio.match(req.url);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok && r.status === 200) audio.put(req.url, r.clone()).catch(() => {});
      return r;
    })());
    return;
  }

  // App files: network first (4 s timeout), cache fallback when offline
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const r = await fetch(req, { signal: ctrl.signal, cache: "no-cache" });
      clearTimeout(timer);
      if (r.ok) cache.put(req, r.clone()).catch(() => {});
      return r;
    } catch {
      return (await cache.match(req, { ignoreSearch: true })) ||
             (req.mode === "navigate" ? await cache.match("index.html") : undefined) ||
             new Response("Offline", { status: 503 });
    }
  })());
});
