/*
 * app.js — UI logic. Replaces every fetch("/api/...") call from the
 * Flask frontend with local functions. All data stays on the phone.
 */

// ── Local storage (replaces PostgreSQL) ─────────────────────────────────────
const Store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem("hearty." + key)) ?? fallback; }
    catch { return fallback; }
  },
  set(key, val) {
    try { localStorage.setItem("hearty." + key, JSON.stringify(val)); } catch { /* storage full / private mode */ }
  },
  getPlays() { return this.get("plays", {}); },
  savePlays(p) { this.set("plays", p); },
  getProfile() { return this.get("profile", null); },
  saveProfile(p) { this.set("profile", p); },
  getSessions() { return this.get("sessions", []); },
  addSession(s) {
    const all = [s, ...this.getSessions()].slice(0, 20);
    this.set("sessions", all);
  },
  getFavorites() { const f = this.get("favorites", []); return Array.isArray(f) ? f : []; },
  saveFavorites(f) { this.set("favorites", f); },
  getLocalSongs() { const r = this.get("localSongs", []); return Array.isArray(r) ? r : []; },
  saveLocalSongs(r) { this.set("localSongs", r); },
  getServer() { return this.get("server", {}) || {}; },
  saveServer(v) { this.set("server", v); },
  getRequests() { const r = this.get("requests", []); return Array.isArray(r) ? r : []; },
  saveRequests(r) { this.set("requests", r); },
};

// ── State ───────────────────────────────────────────────────────────────────
let recsys, questionDb, emotionCounts = {};
let catalog = [];                  // every song in data/songs.csv (with or without audio)
let currentQuestions = [];
let selectedAnswers = {};
let currentOccasion = null;
let currentPeriod = null;          // preferred era from the quiz, e.g. "1990s"
let currentRecs = [];
let sessionPlayed = [];            // song names played this session (oldest first)
let playHistory = [];              // songs in play order, for "Previous"
let playTimer = null, progressPct = 0, isPaused = false, autoSubmitting = false;
let currentMood = null;
let audioIndex = {};               // song_name -> "audio/<sno>.mp3"
let posterIndex = {};              // movie_name -> "posters/<movie>.jpg"
let audioUrl = null;               // current blob URL
let playToken = 0;                 // guards against overlapping loads
let songsDone = 0;                 // songs finished since the last check-in
const CHECK_IN_EVERY = 3;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ── Boot ────────────────────────────────────────────────────────────────────
async function boot() {
  hydrateIcons();
  applyThemeUI(document.documentElement.getAttribute("data-theme") || "dark");
  const [csv, qdb, audio, posters] = await Promise.all([
    fetch("data/songs.csv").then(r => r.text()),
    fetch("data/questions.json").then(r => r.json()),
    fetch("data/audio.json").then(r => (r.ok ? r.json() : {})).catch(() => ({})),
    fetch("data/posters.json").then(r => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  posterIndex = posters || {};
  questionDb = qdb;
  audioIndex = audio || {};
  catalog = loadSongs(csv);
  recsys = new SongRecommender(Store);
  await mergeLocalSongs();
  reloadRecommender();
  loadServerAddress();

  const profile = Store.getProfile();
  if (profile) enterApp(profile);
  else $("authView").classList.remove("hidden");
}

// Recommendations only use songs that actually have an audio file on the phone
function reloadRecommender() {
  recsys.loadData(catalog.filter(s => audioIndex[s.song_name]));
  for (const k in emotionCounts) delete emotionCounts[k];
  recsys.songs.forEach(s => { emotionCounts[s.song_emotion] = (emotionCounts[s.song_emotion] || 0) + 1; });
}

// ── Songs downloaded through the PC server (kept in the "hearty-audio" cache) ─
const LOCAL_CACHE = "hearty-audio";
const absUrl = p => new URL(p, location.href).href;

async function mergeLocalSongs() {
  const keep = [];
  for (const it of Store.getLocalSongs()) {
    const s = it.song || {};
    if (audioIndex[s.song_name]) {          // now bundled by a sync: drop the phone copy
      try {
        const c = await caches.open(LOCAL_CACHE);
        await c.delete(absUrl(it.audio));
        if (it.poster) await c.delete(absUrl(it.poster));
      } catch { /* ignore */ }
      continue;
    }
    keep.push(it);
    addSongToCatalog(s, it.audio, it.poster);
  }
  Store.saveLocalSongs(keep);
}

function addSongToCatalog(s, audio, poster) {
  const i = catalog.findIndex(c => c.song_name.toLowerCase() === s.song_name.toLowerCase());
  const song = i >= 0 ? catalog[i] : { ...s };
  for (const k of Object.keys(s)) if (!song[k] && s[k] != null) song[k] = String(s[k]);
  if (i < 0) catalog.push(song);
  audioIndex[song.song_name] = audio;
  if (poster && song.movie_name && !posterIndex[song.movie_name]) posterIndex[song.movie_name] = poster;
  return song;
}

// ── PC server (phone_api.py through a Cloudflare tunnel) ─────────────────
let serverOk = null;                // null = unknown, true/false after a ping
function serverCfg() { const v = Store.getServer(); return { url: (v.url || "").replace(/\/+$/, ""), key: v.key || "" }; }

async function loadServerAddress() {
  // start_phone_server.py publishes its current tunnel address to data/server.json
  try {
    const r = await fetch("data/server.json", { cache: "no-store" });
    if (r.ok) {
      const { url } = await r.json();
      const cur = Store.getServer();
      if (url && !cur.manual && url !== cur.url) Store.saveServer({ ...cur, url });
    }
  } catch { /* offline */ }
  renderServerSettings();
}

async function serverApi(path, opts = {}, timeoutMs = 15000) {
  const { url, key } = serverCfg();
  if (!url || !key) throw new Error("Set up your PC server in Settings first.");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url + path, {
      ...opts, signal: ctrl.signal,
      headers: { "X-Hearty-Key": key, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    });
    serverOk = true;
    if (opts.raw) { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.status !== "ok") throw new Error(j.message || `HTTP ${r.status}`);
    return j.data;
  } catch (e) {
    if (e.name === "AbortError" || e instanceof TypeError) {
      serverOk = false;
      throw new Error("Your PC server is not reachable. Run start_phone_server.py on the PC.");
    }
    throw e;
  } finally { clearTimeout(t); }
}

// Save a song the server prepared: audio + poster into phone storage
async function storeFromServer(payload) {
  const s = payload.song;
  const audio = `audio/local-${s.sno}${payload.audio_ext || ".mp3"}`;
  const cache = await caches.open(LOCAL_CACHE);
  const ar = await serverApi(payload.audio_path, { raw: true }, 180000);
  await cache.put(absUrl(audio), new Response(await ar.blob(), { headers: { "Content-Type": ar.headers.get("Content-Type") || "audio/mpeg" } }));
  let poster = null;
  if (payload.poster_path) {
    try {
      const pr = await serverApi(payload.poster_path, { raw: true }, 30000);
      poster = `posters/local-${String(s.movie_name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}.jpg`;
      await cache.put(absUrl(poster), new Response(await pr.blob(), { headers: { "Content-Type": pr.headers.get("Content-Type") || "image/jpeg" } }));
    } catch { poster = null; }
  }
  const list = Store.getLocalSongs().filter(x => x.song.song_name.toLowerCase() !== s.song_name.toLowerCase());
  Store.saveLocalSongs([...list, { song: s, audio, poster, date: new Date().toISOString() }]);
  const song = addSongToCatalog(s, audio, poster);
  reloadRecommender();
  // Remove it from the request list if it was there
  Store.saveRequests(Store.getRequests().filter(r => (r.name || "").toLowerCase() !== s.song_name.toLowerCase()));
  return song;
}

function renderServerSettings() {
  if (!$("srvUrl")) return;
  const v = Store.getServer();
  if (document.activeElement !== $("srvUrl")) $("srvUrl").value = v.url || "";
  if (document.activeElement !== $("srvKey")) $("srvKey").value = v.key || "";
  const n = Store.getLocalSongs().length;
  $("srvStatus").textContent =
    (serverOk === true ? "Connected." : serverOk === false ? "Not reachable right now." : (v.url && v.key ? "Not tested yet." : "Not set up.")) +
    (n ? ` · ${n} song${n > 1 ? "s" : ""} downloaded to this phone` : "");
}

async function saveServerSettings() {
  const url = $("srvUrl").value.trim(), key = $("srvKey").value.trim();
  const cur = Store.getServer();
  Store.saveServer({ url, key, manual: !!url && url !== cur.url ? true : cur.manual });
  $("srvStatus").textContent = "Testing…";
  try { const d = await serverApi("/phone/ping"); $("srvStatus").textContent = `Connected · ${d.songs} songs on PC`; }
  catch (e) { $("srvStatus").textContent = e.message; }
  if (searchQuery) searchSong();
}

function getHeartyWish() {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return "Good morning! Wishing you a great day ahead";
  if (hr >= 12 && hr < 17) return "Good afternoon! Hope your day is going great";
  if (hr >= 17 && hr < 21) return "Good evening! Hope you're unwinding nicely";
  return "Hope your day went good! Let's wind down tonight";
}

// ── Profile (replaces login/register) ───────────────────────────────────────
function saveProfile() {
  const name = $("profileName").value.trim();
  if (!name) { $("authError").textContent = "Please enter your name."; return; }
  const profile = { name, created: new Date().toISOString() };
  Store.saveProfile(profile);
  enterApp(profile);
}

function editProfile() {
  stopAutoTimer();
  stopAudio();
  $("profileName").value = (Store.getProfile() || {}).name || "";
  $("appView").classList.add("hidden");
  $("authView").classList.remove("hidden");
}

function enterApp(profile) {
  $("authView").classList.add("hidden");
  $("appView").classList.remove("hidden");
  $("userBadge").innerHTML = `${icon("user")}${esc(profile.name)}`;
  $("heartyGreeting").innerHTML = `Hi ${esc(profile.name)}, I'm Hearty! ${icon("heart")}`;
  $("heartyWish").textContent = getHeartyWish();
  showMoodStage();
  loadQuestions();
  loadDirectEmotions();
  restoreSession();
}

// ── Resume: reopening within 5 minutes brings back the same screen & song ───
const RESUME_MS = 5 * 60 * 1000;
let nowSong = null;
const byName = n => catalog.find(c => c.song_name === n);

function saveSession() {
  if ($("appView").classList.contains("hidden")) return;
  const el = $("audioPlayer");
  const tab = ["discover", "search", "library", "favorites"].find(t => $(`tabBtn-${t}`).classList.contains("active"));
  Store.set("session", {
    t: Date.now(), tab, searchQuery,
    player: !$("playerStage").classList.contains("hidden"),
    song: nowSong && nowSong.song_name, pos: el.currentTime || 0, paused: el.paused,
    mood: currentMood, occasion: currentOccasion, period: currentPeriod,
    label: $("detectedMoodLabel").textContent, line: $("detectedCatchyLine").textContent, pill: $("occasionPill").textContent,
    heading: $("recListHeading").innerHTML, sub: $("recListSub").textContent,
    recs: currentRecs.map(r => r.song_name), played: sessionPlayed, history: playHistory.map(h => h.song_name),
  });
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveSession(); });
window.addEventListener("pagehide", saveSession);
setInterval(() => { if (document.visibilityState === "visible") saveSession(); }, 5000);

function restoreSession() {
  const v = Store.get("session", null);
  if (!v || !v.t || Date.now() - v.t > RESUME_MS) return;
  try {
    currentMood = v.mood; currentOccasion = v.occasion; currentPeriod = v.period;
    sessionPlayed = (v.played || []).filter(byName);
    playHistory = (v.history || []).map(byName).filter(Boolean);
    if (v.player) {
      $("moodStage").classList.add("hidden");
      $("playerStage").classList.remove("hidden");
      $("detectedMoodLabel").textContent = v.label || "";
      $("detectedCatchyLine").textContent = v.line || "";
      $("occasionPill").textContent = v.pill || "";
      const song = v.song && byName(v.song);
      if (song) {
        playSong(song, { fromHistory: true, resumeAt: v.pos, startPaused: true });
      } else {
        currentRecs = (v.recs || []).map(byName).filter(Boolean);
        $("recListHeading").innerHTML = v.heading || "";
        $("recListSub").textContent = v.sub || "";
        renderRecommendations(currentRecs, false);
      }
    }
    if (v.tab && v.tab !== "discover") {
      if (v.tab === "search" && v.searchQuery) $("searchInput").value = v.searchQuery;
      switchMainTab(v.tab);
    }
  } catch (e) { console.warn("resume failed", e); }
}

// ── Tabs: Discover / Search / Library ───────────────────────────────────────
function switchMainTab(tab) {
  if (!["discover", "search", "library", "favorites"].includes(tab)) tab = "discover";
  ["discover", "search", "library", "favorites"].forEach(t => $(`tabBtn-${t}`).classList.toggle("active", t === tab));
  $("discoverStage").classList.toggle("hidden", tab !== "discover");
  $("searchStage").classList.toggle("hidden", tab !== "search");
  $("libraryStage").classList.toggle("hidden", tab !== "library");
  $("favStage").classList.toggle("hidden", tab !== "favorites");
  if (tab === "favorites") renderFavorites();
  if (tab === "library") renderLibrary();
  if (tab === "search") { searchSong(); setTimeout(() => $("searchInput").focus(), 50); }
}

function showMoodStage() {
  nowSong = null;
  stopAutoTimer();
  stopAudio();
  switchMainTab("discover");
  $("moodStage").classList.remove("hidden");
  $("playerStage").classList.add("hidden");
  $("nowPlayingCard").classList.add("hidden");
  chooseMoodPath(null);            // always start with "Should I catch the song for you?"
  window.scrollTo(0, 0);
}

// null = show the question card, "ai" = questions, "direct" = mood chips
function chooseMoodPath(path) {
  $("askCard").classList.toggle("hidden", !!path);
  $("aiPath").classList.toggle("hidden", path !== "ai");
  $("directPath").classList.toggle("hidden", path !== "direct");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ── Questions: 2 from data/questions.json + 1 era question ──────────────────
function loadQuestions() {
  const last = Store.getSessions()[0];
  currentQuestions = selectQuestions(questionDb, last ? last.mood : null, recsys.getAllPeriods());
  selectedAnswers = {};
  autoSubmitting = false;
  renderQuestions();
}

function updateQAProgress() {
  const total = currentQuestions.length;
  const answered = Object.keys(selectedAnswers).length;
  $("qaProgress").textContent = `${answered} / ${total} answered`;
  return total > 0 && answered >= total;
}

function renderQuestions() {
  updateQAProgress();
  $("questionsContainer").innerHTML = currentQuestions.map((q, qi) => `
    <div class="q-card">
      <div class="q-text">${qi + 1}. ${esc(q.question)}</div>
      <div class="opt-grid">
        ${q.options.map((opt, oi) => `
          <button class="opt-btn" id="opt-${qi}-${oi}" onclick="selectOption(${qi}, ${oi})">${esc(opt.label)}</button>
        `).join("")}
      </div>
      <div class="custom-row">
        <input type="text" id="custom-${qi}" placeholder="${q.slot === "era" ? "Or type a year, e.g. 1995 or 90s" : "Not listed? Type your own answer..."}"
               onkeydown="if(event.key==='Enter') submitCustomOption(${qi})" />
        <button class="btn-secondary" onclick="submitCustomOption(${qi})">Use</button>
      </div>
      <div class="catchy-box hidden" id="catchy-${qi}"></div>
    </div>
  `).join("");
}

function afterAnswer() {
  if (updateQAProgress() && !autoSubmitting) {
    autoSubmitting = true;
    setTimeout(submitAnswers, 450);
  }
}

function selectOption(qi, oi) {
  const q = currentQuestions[qi];
  const opt = q && q.options[oi];
  if (!opt) return;
  selectedAnswers[qi] = { question: q.question, answer: opt.label, option: opt, lastMood: q.lastMood };
  q.options.forEach((_, i) => $(`opt-${qi}-${i}`).classList.toggle("selected", i === oi));
  $(`custom-${qi}`).value = "";
  const el = $(`catchy-${qi}`);
  el.innerHTML = `${icon("sparkles")} ${esc(opt.catchy_line)}`;
  el.classList.remove("hidden");
  afterAnswer();
}

function submitCustomOption(qi) {
  const q = currentQuestions[qi];
  const val = $(`custom-${qi}`).value.trim();
  if (!q || !val) return;
  selectedAnswers[qi] = { question: q.question, answer: val, custom: val };
  q.options.forEach((_, i) => $(`opt-${qi}-${i}`).classList.remove("selected"));
  const el = $(`catchy-${qi}`);
  if (q.slot === "era") {
    const p = parsePeriod(val, recsys.getAllPeriods());
    el.innerHTML = `${icon("sparkles")} ${p ? `Got it — ${esc(p)} songs first!` : "Got it — mixing every era for you!"}`;
  } else {
    el.innerHTML = `${icon("sparkles")} Got it — "${esc(val)}"! Hearty noted that down for you.`;
  }
  el.classList.remove("hidden");
  afterAnswer();
}

function preferredPeriodFrom(answers) {
  const a = answers.find(x => x.question === ERA_QUESTION_TEXT);
  if (!a) return null;
  if (a.option) return a.option.period || null;
  return parsePeriod(a.custom, recsys.getAllPeriods());
}

function submitAnswers() {
  const answers = currentQuestions.map((_, qi) => selectedAnswers[qi]).filter(Boolean);
  const result = detectMood(questionDb, answers, recsys.getAllEmotions(), emotionCounts);
  currentPeriod = preferredPeriodFrom(answers);

  Store.addSession({
    date: new Date().toISOString(),
    mood: result.mood,
    occasion: result.occasion,
    period: currentPeriod,
    qa: answers.map(a => ({ question: a.question, answer: a.answer })),
  });

  currentOccasion = result.occasion;
  const recs = recsys.recommendByMood(result.mood, 10, result.occasion, currentPeriod);
  showMoodPlaylist(result.mood, result.occasion, result.catchy_line, recs);
  if (recs.length) playSong(recs[0]);
}

// ── Direct mood picker ──────────────────────────────────────────────────────
function loadDirectEmotions() {
  $("directMoodGrid").innerHTML = recsys.getAllEmotions().map(m =>
    `<button class="mood-chip" onclick="pickDirectMood('${esc(m)}')">${esc(m)}</button>`).join("");
}

function pickDirectMood(mood) {
  currentOccasion = null;
  currentPeriod = null;
  showMoodPlaylist(mood, "direct pick",
    `You picked ${mood} — here are 10 hand-picked songs to start!`,
    recsys.recommendByMood(mood, 10));
}

function showMoodPlaylist(mood, occasion, line, songs) {
  favQueue = [];
  currentMood = mood;
  songsDone = 0;
  hideCheckIn();
  switchMainTab("discover");
  $("moodStage").classList.add("hidden");
  $("playerStage").classList.remove("hidden");
  $("detectedMoodLabel").textContent = `Detected Mood: ${mood}`;
  $("detectedCatchyLine").textContent = line || "";
  $("occasionPill").textContent = `Occasion: ${occasion || "simply mere"}${currentPeriod ? ` · Era: ${currentPeriod}` : ""}`;
  $("recListHeading").innerHTML = `${icon("note")} Top ${songs.length} Songs for "${esc(mood)}"`;
  $("recListSub").textContent = "Tap a song to play & load the next 5 similar songs";
  currentRecs = songs;
  renderRecommendations(songs, false);
  window.scrollTo(0, 0);
}

// Play a single song picked from Search or Library
function playStandalone(song, label) {
  favQueue = [];
  if (!song) return;
  currentOccasion = null;
  currentPeriod = null;
  currentMood = song.song_emotion || null;
  songsDone = 0;
  hideCheckIn();
  switchMainTab("discover");
  $("moodStage").classList.add("hidden");
  $("playerStage").classList.remove("hidden");
  $("detectedMoodLabel").textContent = label;
  $("detectedCatchyLine").textContent = "";
  $("occasionPill").textContent = song.song_emotion || "";
  playSong(song);
  window.scrollTo(0, 0);
}

// ── Player ──────────────────────────────────────────────────────────────────
function playSong(song, opts = {}) {
  if (!song || !song.song_name) return;
  stopAutoTimer();
  if (!opts.fromHistory) {
    const last = playHistory[playHistory.length - 1];
    if (!last || last.song_name !== song.song_name) playHistory.push(song);
    if (playHistory.length > 100) playHistory.shift();
  }
  updateMediaSession(song);
  nowSong = song;

  $("nowPlayingCard").classList.remove("hidden");
  $("npTitle").textContent = song.song_name;
  showNowPlayingPoster(song);
  $("npFav").innerHTML = heartBtn(song);
  $("npMeta").textContent = [song.movie_name, song.music_director, song.genre, song.period, song.song_emotion].filter(Boolean).join(" · ");

  // Remember what was played this session; skip those when picking what's next
  sessionPlayed = sessionPlayed.filter(n => n !== song.song_name);
  sessionPlayed.push(song.song_name);
  // Keep enough unplayed songs to fill the "next 5"; forget the oldest plays first
  while (sessionPlayed.length > 1 && recsys.songs.length - sessionPlayed.length < 10) sessionPlayed.shift();
  try {
    currentRecs = recsys.recommend(song.song_name, 5, currentOccasion, new Set(sessionPlayed), currentPeriod);
  } catch { currentRecs = []; }
  $("recListHeading").innerHTML = `${icon("next")} Next 5 Recommended Songs`;
  $("recListSub").textContent =
    `Ranked by Director > Genre > Period > Occasion & Plays (played "${song.song_name}" ${recsys.getPlayCount(song.song_name)}x)`;
  renderRecommendations(currentRecs, true);

  const src = audioIndex[song.song_name];
  if (src) playAudio(src, opts);
  else { stopAudio(); startAutoTimer(); }
}

// ── Real audio (exported from PostgreSQL into mobile/audio/) ────────────────
async function playAudio(src, opts = {}) {
  const el = $("audioPlayer");
  stopAudio();
  $("simProgressWrap").classList.add("hidden");
  el.classList.remove("hidden");
  const token = ++playToken;
  try {
    // Load as a blob so playback works the same from the offline cache
    let hit = null;
    try { hit = await (await caches.open(LOCAL_CACHE)).match(absUrl(src)); } catch { /* no cache API */ }
    const blob = hit ? await hit.blob() : await fetch(src).then(r => { if (!r.ok) throw new Error(r.status); return r.blob(); });
    if (token !== playToken) return;   // user already moved to another song
    audioUrl = URL.createObjectURL(blob);
    el.src = audioUrl;
    el.onended = onSongEnd;
    if (opts.resumeAt) el.currentTime = opts.resumeAt;
    if (opts.startPaused) return;          // resumed screen: tap play to continue
    await el.play().catch(() => { /* autoplay blocked: the play button shows "play" */ });
  } catch {
    if (token !== playToken) return;
    stopAudio();
    startAutoTimer();
  }
}

function stopAudio() {
  playToken++;
  const el = $("audioPlayer");
  el.pause();
  el.onended = null;
  el.removeAttribute("src");
  el.load();
  el.classList.add("hidden");
  $("simProgressWrap").classList.remove("hidden");
  if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
}

function playByIndex(i) { if (currentRecs[i]) playSong(currentRecs[i]); }

function renderRecommendations(songs, highlightTop) {
  if (!songs.length) { $("recList").innerHTML = "<p class='muted'>No matching songs found.</p>"; return; }
  $("recList").innerHTML = songs.map((s, i) => `
    <div class="song-row ${highlightTop && i === 0 ? "top-pick" : ""}" onclick="playByIndex(${i})">
      <div class="song-left">
        <div class="rank-num">${i + 1}</div>
        ${posterThumb(s)}
        <div>
          <div class="song-name">${esc(s.song_name)}
            ${highlightTop && i === 0 ? '<span class="upnext-tag">Up Next</span>' : ""}</div>
          <div class="song-meta">${esc([s.movie_name, s.music_director, s.genre, s.period, s.occasion].filter(Boolean).join(" · "))}</div>
        </div>
      </div>
      <div class="row-right"><span class="play-badge">${icon("equalizer")}${s.play_count || 0}</span>${heartBtn(s)}</div>
    </div>
  `).join("");
}

function startAutoTimer() {
  stopAutoTimer();
  isPaused = false;
  progressPct = 0;
  $("playPauseBtn").innerHTML = icon("pause") + "Pause";
  $("progressFill").style.width = "0%";
  playTimer = setInterval(() => {
    if (isPaused) return;
    progressPct += 2;
    $("progressFill").style.width = `${Math.min(progressPct, 100)}%`;
    if (progressPct >= 100) onSongEnd();
  }, 250);
}

// ── Check-in after every 3 songs ────────────────────────────────────────────
function onSongEnd() {
  stopAutoTimer();
  stopAudio();
  songsDone++;
  if (songsDone >= CHECK_IN_EVERY) showCheckIn();
  else playNextTopSong();
}

function showCheckIn() {
  $("checkInTitle").textContent = currentMood ? `${songsDone} songs of "${currentMood}" done!` : `${songsDone} songs done!`;
  $("checkInMoods").innerHTML = recsys.getAllEmotions()
    .filter(m => m !== currentMood)
    .map(m => `<button class="mood-chip" onclick="switchMood('${esc(m)}')">${esc(m)}</button>`).join("");
  $("checkInMoods").classList.add("hidden");
  $("checkInCard").classList.remove("hidden");
  $("checkInCard").scrollIntoView({ behavior: "smooth", block: "center" });
}

function hideCheckIn() { $("checkInCard").classList.add("hidden"); }

function toggleCheckInMoods() { $("checkInMoods").classList.toggle("hidden"); }

function continueSameMood() {
  songsDone = 0;
  hideCheckIn();
  playNextTopSong();
}

function switchMood(mood) {
  currentOccasion = null;
  currentPeriod = null;
  const recs = recsys.recommendByMood(mood, 10);
  showMoodPlaylist(mood, "direct pick", `Switched to ${mood} — fresh vibes coming up!`, recs);
  if (recs.length) playSong(recs[0]);
}

function stopAutoTimer() { if (playTimer) { clearInterval(playTimer); playTimer = null; } }

function togglePlayPause() {
  const el = $("audioPlayer");
  if (!el.classList.contains("hidden")) {
    // Button icons are updated by the audio element's play / pause events
    if (el.paused) el.play().catch(() => {});
    else el.pause();
    return;
  }
  isPaused = !isPaused;
  $("playPauseBtn").innerHTML = isPaused ? icon("play") + "Resume" : icon("pause") + "Pause";
}

function playNextTopSong() {
  // "Play all" favourites: go through the queue first, then continue with recommendations
  while (favQueue.length) {
    const next = favQueue.shift();
    if (next && audioIndex[next.song_name]) { playSong(next); return; }
  }
  if (currentRecs.length) playSong(currentRecs[0]);
}

function playPrevSong() {
  const a = $("audioPlayer");
  // Like any music app: more than 3 s in -> restart this song; otherwise go to the previous one
  if (!a.classList.contains("hidden") && a.currentTime > 3) { a.currentTime = 0; return; }
  if (playHistory.length < 2) { if (!a.classList.contains("hidden")) a.currentTime = 0; return; }
  playHistory.pop();
  hideCheckIn();
  playSong(playHistory[playHistory.length - 1], { fromHistory: true });
}

function skipBy(sec) {
  const a = $("audioPlayer");
  if (a.classList.contains("hidden")) {
    if (!playTimer) return;
    progressPct = Math.max(0, Math.min(99, progressPct + sec * 8));
    $("progressFill").style.width = `${progressPct}%`;
    return;
  }
  if (!isFinite(a.duration) || a.duration <= 0) return;
  a.currentTime = Math.max(0, Math.min(a.duration - 0.25, a.currentTime + sec));
}

// ── Themed player: seek pointer + time + synced buttons ─────────────────────
function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return "0:00";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}
function setRangeFill(el) {
  el.style.setProperty("--p", `${(Number(el.value) / (Number(el.max) || 1)) * 100}%`);
}
(function wirePlayer() {
  const a = $("audioPlayer"), seek = $("npSeek"), cur = $("npCur"), dur = $("npDur");
  let dragging = false;
  const syncButtons = () => {
    const playing = !a.paused && !a.ended;
    $("npPlayBtn").innerHTML = icon(playing ? "pause" : "play");
  };
  const syncTime = () => {
    dur.textContent = fmtTime(a.duration);
    if (dragging) return;
    cur.textContent = fmtTime(a.currentTime);
    seek.value = a.duration > 0 ? Math.round((a.currentTime / a.duration) * 1000) : 0;
    setRangeFill(seek);
  };
  ["play", "pause", "ended", "emptied"].forEach(ev => a.addEventListener(ev, syncButtons));
  ["timeupdate", "loadedmetadata", "durationchange", "emptied", "seeked"].forEach(ev => a.addEventListener(ev, syncTime));
  seek.addEventListener("input", () => {
    dragging = true;
    setRangeFill(seek);
    if (a.duration > 0) cur.textContent = fmtTime((seek.value / 1000) * a.duration);
  });
  seek.addEventListener("change", () => {
    if (a.duration > 0) a.currentTime = (seek.value / 1000) * a.duration;
    dragging = false;
    syncTime();
  });
  syncButtons(); syncTime();
})();

// ── Movie posters (exported from PostgreSQL into mobile/posters/) ─────────
function posterUrl(movie) { return (movie && posterIndex[movie]) || ""; }
function posterThumb(s) {
  // No poster for this movie -> app icon, so rows stay aligned
  const src = posterUrl(s && s.movie_name) || "icons/icon-192.png";
  return `<img class="thumb" src="${esc(src)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='icons/icon-192.png'" />`;
}
function showNowPlayingPoster(song) {
  const img = $("npPoster");
  const src = posterUrl(song.movie_name);
  img.classList.add("hidden");
  img.onload = () => img.classList.remove("hidden");
  img.onerror = () => { img.classList.add("hidden"); img.removeAttribute("src"); };
  if (src) img.src = src; else img.removeAttribute("src");
}

// ── Lock screen / notification / headset controls (Media Session API) ──────
function updateMediaSession(song) {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.song_name || "Hearty Music",
      artist: [song.music_director, song.singer_male, song.singer_female].filter(Boolean).join(", ") || "Hearty Music",
      album: song.movie_name || "",
      artwork: [
        ...(posterUrl(song.movie_name) ? [{ src: new URL(posterUrl(song.movie_name), location.href).href, sizes: "600x600", type: "image/jpeg" }] : []),
        { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    });
  } catch { /* MediaMetadata unsupported */ }
}
(function wireMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const a = $("audioPlayer");
  const handlers = {
    play: () => a.play().catch(() => {}),
    pause: () => a.pause(),
    previoustrack: () => playPrevSong(),
    nexttrack: () => onSongEnd(),
    seekbackward: d => skipBy(-((d && d.seekOffset) || 10)),
    seekforward: d => skipBy((d && d.seekOffset) || 10),
    seekto: d => { if (d && isFinite(d.seekTime) && a.duration > 0) a.currentTime = d.seekTime; },
    stop: () => { a.pause(); a.currentTime = 0; },
  };
  for (const [action, fn] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* not supported */ }
  }
  const syncState = () => {
    navigator.mediaSession.playbackState = a.paused ? "paused" : "playing";
    if ("setPositionState" in navigator.mediaSession && isFinite(a.duration) && a.duration > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: a.duration, playbackRate: a.playbackRate || 1, position: Math.min(a.currentTime, a.duration),
        });
      } catch { /* ignore during load */ }
    }
  };
  ["play", "pause", "seeked", "loadedmetadata", "durationchange"].forEach(ev => a.addEventListener(ev, syncState));
})();

// ── Search (offline: songs on phone / in database / not in database) ───────
let searchResults = [];
let searchQuery = "";

function searchSong() {
  const q = $("searchInput").value.trim();
  searchQuery = q;
  if (q.length < 2) {
    searchResults = [];
    $("searchStatus").textContent = q ? "Type at least 2 characters." : `${Object.keys(audioIndex).length} songs on this phone · ${catalog.length} in the database`;
    $("searchResults").innerHTML = "";
    $("searchNewSong").innerHTML = "";
    return;
  }
  const ql = q.toLowerCase();
  const hits = catalog.filter(s => [s.song_name, s.movie_name, s.music_director].some(v => (v || "").toLowerCase().includes(ql)));
  // Same order as the server: exact name, originals, songs with audio
  hits.sort((a, b) =>
    ((b.song_name.toLowerCase() === ql) - (a.song_name.toLowerCase() === ql)) ||
    ((b.type === "Song") - (a.type === "Song")) ||
    ((!!audioIndex[b.song_name]) - (!!audioIndex[a.song_name])));
  searchResults = hits.slice(0, 25);
  const onPhone = searchResults.filter(s => audioIndex[s.song_name]).length;
  $("searchStatus").textContent = searchResults.length
    ? `${searchResults.length} match${searchResults.length > 1 ? "es" : ""} · ${onPhone} on phone · ${searchResults.length - onPhone} audio missing`
    : `"${q}" is not in the database yet.`;
  ytResults = []; ytState = "";
  renderSearchResults();
  searchOnline(q);
}

let ytResults = [], ytState = "", ytBusy = new Set();
async function searchOnline(q) {
  const { url, key } = serverCfg();
  if (!navigator.onLine || !url || !key) return;
  ytState = "loading"; renderSearchResults();
  try {
    const d = await serverApi(`/phone/search?q=${encodeURIComponent(q)}`, {}, 45000);
    if (q !== searchQuery) return;
    ytResults = d.youtube || []; ytState = ytResults.length ? "ok" : (d.youtube_error ? "error" : "empty");
  } catch (e) {
    if (q !== searchQuery) return;
    ytResults = []; ytState = "error:" + e.message;
  }
  renderSearchResults();
}

const fmtDur = s => s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "";

async function downloadYoutube(i) {
  const v = ytResults[i];
  if (!v || ytBusy.has(v.video_id)) return;
  ytBusy.add(v.video_id); renderSearchResults();
  $("searchStatus").textContent = `Downloading "${v.title}" on your PC… this can take a minute.`;
  try {
    const payload = await serverApi("/phone/download", { method: "POST", body: JSON.stringify({ video_id: v.video_id, query: searchQuery }) }, 300000);
    $("searchStatus").textContent = "Saving to your phone…";
    const song = await storeFromServer(payload);
    $("searchStatus").innerHTML = `${icon("check")} "${esc(song.song_name)}" is now on your phone (works offline).`;
    searchResults = [song, ...searchResults.filter(s => s.song_name !== song.song_name)];
  } catch (e) {
    $("searchStatus").textContent = `Download failed: ${e.message}`;
  } finally { ytBusy.delete(v.video_id); renderSearchResults(); }
}

async function fetchFromPc(i) {
  const s = searchResults[i];
  if (!s || ytBusy.has(s.song_name)) return;
  ytBusy.add(s.song_name); renderSearchResults();
  $("searchStatus").textContent = `Getting "${s.song_name}" from your PC…`;
  try {
    const payload = await serverApi("/phone/fetch", { method: "POST", body: JSON.stringify({ song_name: s.song_name }) }, 300000);
    await storeFromServer(payload);
    $("searchStatus").innerHTML = `${icon("check")} "${esc(s.song_name)}" is now on your phone (works offline).`;
  } catch (e) {
    $("searchStatus").textContent = `Could not get it: ${e.message}`;
    if (serverOk === false) addRequest(s.song_name, "audio missing");
  } finally { ytBusy.delete(s.song_name); renderSearchResults(); }
}

function hasServer() { const { url, key } = serverCfg(); return !!(url && key) && serverOk !== false; }

function isRequested(name) {
  const n = (name || "").toLowerCase();
  return Store.getRequests().some(r => (r.name || "").toLowerCase() === n);
}

function renderSearchResults() {
  $("searchResults").innerHTML = searchResults.map((s, i) => {
    const onPhone = !!audioIndex[s.song_name];
    const requested = !onPhone && isRequested(s.song_name);
    const badge = onPhone
      ? `<span class="status-badge st-library">${icon("check")}On phone</span>`
      : `<span class="status-badge st-noaudio">${icon("waveOff")}Audio missing</span>`;
    const action = onPhone
      ? `<button class="btn-play" onclick="playFromSearch(${i})">${icon("play")}Play</button>`
      : !navigator.onLine
        ? `<span class="status-badge st-new">${icon("waveOff")}Offline</span>`
        : requested
          ? `<span class="status-badge st-requested">${icon("check")}Requested</span>`
          : hasServer()
            ? `<button class="btn-get" ${ytBusy.has(s.song_name) ? "disabled" : ""} onclick="fetchFromPc(${i})">${icon("getSong")}${ytBusy.has(s.song_name) ? "Getting…" : "Get song"}</button>`
            : `<button class="btn-get" onclick="requestSong(${i})">${icon("getSong")}Get song</button>`;
    return `
      <div class="song-row static">
        <div class="song-left">
          <div class="rank-num">${icon(onPhone ? "note" : "disc")}</div>
          ${posterThumb(s)}
          <div>
            <div class="song-name">${esc(s.song_name)}${s.type && s.type !== "Song" ? ` <span class="upnext-tag">${esc(s.type)}</span>` : ""}</div>
            <div class="song-meta">${esc([s.movie_name, s.music_director, s.genre, s.release_year, s.song_emotion].filter(Boolean).join(" · "))}</div>
          </div>
        </div>
        <div class="result-actions">${badge}${action}${heartBtn(s)}</div>
      </div>`;
  }).join("");

  const exact = searchResults.some(s => s.song_name.toLowerCase() === searchQuery.toLowerCase());
  if (!searchQuery || searchQuery.length < 2 || exact) { $("searchNewSong").innerHTML = ""; return; }
  if (!navigator.onLine) {
    // No internet: nothing can be downloaded right now
    $("searchNewSong").innerHTML = `
      <div class="new-song-card">
        <div>
          <div class="song-name">${esc(searchQuery)}</div>
          <div class="song-meta">${icon("alert")} Turn on Data or Wi-Fi to download this song.</div>
        </div>
        <div class="result-actions"><span class="status-badge st-new">${icon("waveOff")}Offline</span></div>
      </div>`;
    return;
  }
  if (ytState) { $("searchNewSong").innerHTML = renderYoutube(); return; }
  const requested = isRequested(searchQuery);
  $("searchNewSong").innerHTML = `
    <div class="new-song-card">
      <div>
        <div class="song-name">${esc(searchQuery)}</div>
        <div class="song-meta">${searchResults.length ? "Not the song you meant? " : ""}Request it — it's downloaded on your PC and arrives with the next sync.</div>
      </div>
      <div class="result-actions">
        <span class="status-badge st-new">${icon("globe")}Not in database</span>
        ${requested
          ? `<span class="status-badge st-requested">${icon("check")}Requested</span>`
          : `<button class="btn-get" onclick="requestNewSong()">${icon("getSong")}Get song</button>`}
      </div>
    </div>`;
}

function renderYoutube() {
  const head = `<div class="label" style="margin:14px 0 6px">${icon("globe")} From YouTube (downloads only when you tap Download)</div>`;
  if (ytState === "loading") return head + `<div class="muted" style="font-size:0.85rem">Searching YouTube through your PC…</div>`;
  if (ytState.startsWith("error")) {
    const msg = ytState.slice(6) || "YouTube search failed.";
    const requested = isRequested(searchQuery);
    return head + `<div class="new-song-card"><div><div class="song-name">${esc(searchQuery)}</div>
      <div class="song-meta">${icon("alert")} ${esc(msg)} You can request it instead.</div></div>
      <div class="result-actions">${requested ? `<span class="status-badge st-requested">${icon("check")}Requested</span>`
        : `<button class="btn-get" onclick="requestNewSong()">${icon("getSong")}Request</button>`}</div></div>`;
  }
  if (ytState === "empty") return head + `<div class="muted" style="font-size:0.85rem">No YouTube results for "${esc(searchQuery)}".</div>`;
  return head + ytResults.map((v, i) => {
    const busy = ytBusy.has(v.video_id);
    return `
      <div class="song-row static">
        <div class="song-left">
          ${v.thumbnail ? `<img class="thumb" style="object-fit:cover" src="${esc(v.thumbnail)}" alt="" loading="lazy">` : ""}
          <div>
            <div class="song-name">${esc(v.title)}</div>
            <div class="song-meta">${esc([v.channel, fmtDur(v.duration)].filter(Boolean).join(" · "))}</div>
          </div>
        </div>
        <div class="result-actions"><button class="btn-get" ${busy || ytBusy.size ? "disabled" : ""} onclick="downloadYoutube(${i})">${icon("getSong")}${busy ? "Downloading…" : "Download"}</button></div>
      </div>`;
  }).join("");
}

// Re-draw search results when the connection changes (offline <-> online)
window.addEventListener("online", () => { if (searchQuery) renderSearchResults(); });
window.addEventListener("offline", () => { if (searchQuery) renderSearchResults(); });

function playFromSearch(i) { playStandalone(searchResults[i], `Search: "${searchQuery}"`); }

// The phone app has no server: "Get song" adds the song to a request list.
// Share it to your PC, download it there (web app → Search → Get song), then "Sync to phone".
function addRequest(name, status) {
  const n = (name || "").trim();
  if (!n || isRequested(n)) return;
  Store.saveRequests([...Store.getRequests(), { name: n, status, date: new Date().toISOString() }]);
  $("searchStatus").innerHTML = `${icon("check")} "${esc(n)}" added to your requests (Settings → Requested songs).`;
  renderSearchResults();
  renderRequests();
}
function requestSong(i) { const s = searchResults[i]; if (s) addRequest(s.song_name, "audio missing"); }
function requestNewSong() { if (searchQuery.length >= 2) addRequest(searchQuery, "not in database"); }

function renderRequests() {
  const list = Store.getRequests();
  $("reqCount").textContent = list.length ? `(${list.length})` : "";
  $("reqActions").classList.toggle("hidden", !list.length);
  $("reqList").innerHTML = list.length
    ? list.map((r, i) => `
        <div class="req-item">
          <span style="color:var(--text)">${esc(r.name)} <span class="muted" style="font-size:0.72rem">· ${esc(r.status || "")}</span></span>
          <button class="np-icon-btn" aria-label="Remove" onclick="removeRequest(${i})">${icon("trash")}</button>
        </div>`).join("")
    : "None yet. Use Search → Get song.";
}
function removeRequest(i) {
  const list = Store.getRequests();
  list.splice(i, 1);
  Store.saveRequests(list);
  renderRequests();
  if (searchQuery) renderSearchResults();
}
function clearRequests() {
  if (!confirm("Clear all requested songs?")) return;
  Store.saveRequests([]);
  renderRequests();
  if (searchQuery) renderSearchResults();
}
async function shareRequests() {
  const list = Store.getRequests();
  if (!list.length) return;
  const text = "Hearty — songs to add:\n" + list.map(r => `• ${r.name}`).join("\n");
  try {
    if (navigator.share) { await navigator.share({ title: "Hearty song requests", text }); return; }
  } catch (e) { if (e && e.name === "AbortError") return; }
  try { await navigator.clipboard.writeText(text); alert("Request list copied — paste it on your PC."); }
  catch { prompt("Copy this list:", text); }
}

// ── Favourites (heart) — saved on this phone ────────────────────────────────
let favQueue = [];            // remaining songs of "Play all"
let favView = [];             // rows currently shown in the Favourites tab

function isFav(name) {
  const n = String(name || "").toLowerCase();
  return Store.getFavorites().some(f => String(f.name || "").toLowerCase() === n);
}

function heartBtn(s) {
  if (!s || !s.song_name) return "";
  const on = isFav(s.song_name);
  const key = encodeURIComponent(s.song_name).replace(/'/g, "%27");
  return `<button class="fav-btn ${on ? "on" : ""}" data-fav="${key}" aria-pressed="${on}"
            aria-label="${on ? "Remove from favourites" : "Add to favourites"}"
            onclick="toggleFav(event, '${key}')">${icon("heart")}</button>`;
}

function toggleFav(ev, key) {
  if (ev) { ev.stopPropagation(); ev.preventDefault(); }
  const name = decodeURIComponent(key);
  const list = Store.getFavorites();
  const i = list.findIndex(f => String(f.name || "").toLowerCase() === name.toLowerCase());
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ name, added: new Date().toISOString() });
  Store.saveFavorites(list);
  const on = i < 0;
  document.querySelectorAll(`.fav-btn[data-fav="${CSS.escape(key)}"]`).forEach(b => {
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", on);
  });
  if (ev && ev.currentTarget) { ev.currentTarget.classList.remove("pop"); void ev.currentTarget.offsetWidth; ev.currentTarget.classList.add("pop"); }
  if (!$("favStage").classList.contains("hidden")) renderFavorites();
  else $("favCount").textContent = list.length;
}

function favoriteSongs() {
  // Keep the saved order (newest first); details come from the catalogue
  const byName = new Map(catalog.map(s => [s.song_name.toLowerCase(), s]));
  return Store.getFavorites()
    .map(f => byName.get(String(f.name || "").toLowerCase()) || { song_name: f.name, movie_name: "" })
    .filter(s => s && s.song_name);
}

function renderFavorites() {
  const f = $("favFilter").value.trim().toLowerCase();
  const all = favoriteSongs();
  favView = all.filter(s => !f || [s.song_name, s.movie_name, s.music_director].some(v => (v || "").toLowerCase().includes(f)));
  $("favCount").textContent = all.length;
  $("favPlayAll").disabled = !favView.some(s => audioIndex[s.song_name]);
  $("favList").innerHTML = favView.length ? favView.map((s, i) => {
    const onPhone = !!audioIndex[s.song_name];
    return `
    <div class="song-row" onclick="playFromFav(${i})">
      <div class="song-left">
        <div class="rank-num">${icon(onPhone ? "play" : "waveOff")}</div>
        ${posterThumb(s)}
        <div>
          <div class="song-name">${esc(s.song_name)}</div>
          <div class="song-meta">${esc([s.movie_name, s.music_director, s.period].filter(Boolean).join(" · "))}${onPhone ? "" : " · not on phone yet"}</div>
        </div>
      </div>
      <div class="row-right">${heartBtn(s)}</div>
    </div>`;
  }).join("")
    : `<p class="muted">${all.length ? "No favourites match the filter." : "No favourites yet — tap the heart on any song."}</p>`;
}

function playFromFav(i) {
  const s = favView[i];
  if (!s) return;
  if (!audioIndex[s.song_name]) {
    alert(`"${s.song_name}" isn't on this phone yet. Request it from Search, then sync from your PC.`);
    return;
  }
  playStandalone(s, "From your favourites");
}

function playAllFavorites() {
  const playable = favView.filter(s => audioIndex[s.song_name]).sort(() => Math.random() - 0.5);
  if (!playable.length) return;
  playStandalone(playable[0], "Your favourites");
  favQueue = playable.slice(1);   // set after playStandalone (which clears the queue)
}

// ── Library: songs on this phone ────────────────────────────────────────────
let libSongs = [];
function renderLibrary() {
  const f = $("libFilter").value.trim().toLowerCase();
  const songs = libSongs = recsys.songs.filter(s =>
    !f || [s.song_name, s.movie_name, s.music_director].some(v => (v || "").toLowerCase().includes(f)));
  $("libCount").textContent = `${recsys.songs.length} songs`;
  $("libList").innerHTML = songs.length ? songs.map((s, i) => `
    <div class="song-row" onclick="playFromLibrary(${i})">
      <div class="song-left">
        <div class="rank-num">${icon("play")}</div>
        ${posterThumb(s)}
        <div>
          <div class="song-name">${esc(s.song_name)}</div>
          <div class="song-meta">${esc([s.movie_name, s.music_director, s.period, s.song_emotion].filter(Boolean).join(" · "))}</div>
        </div>
      </div>
      <div class="row-right"><span class="play-badge">${icon("equalizer")}${recsys.getPlayCount(s.song_name)}</span>${heartBtn(s)}</div>
    </div>`).join("") : "<p class='muted'>No songs.</p>";
}
function playFromLibrary(i) { playStandalone(libSongs[i], "From your library"); }

// ── PWA: service worker + install button ────────────────────────────────────
let deferredInstall = null;
window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  deferredInstall = e;
  $("installBtn").classList.remove("hidden");
});
function installApp() {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  deferredInstall.userChoice.finally(() => { deferredInstall = null; $("installBtn").classList.add("hidden"); });
}

if ("serviceWorker" in navigator) {
  // When a new version takes over, reload once so the new UI shows immediately
  // (but never in the middle of a song).
  let reloading = false;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;          // first install: nothing old on screen
    const a = document.getElementById("audioPlayer");
    const reload = () => { if (!reloading) { reloading = true; location.reload(); } };
    if (a && !a.paused) a.addEventListener("ended", reload, { once: true });
    else reload();
  });

  window.addEventListener("load", async () => {
    try {
      // updateViaCache "none": always fetch sw.js fresh, so updates are never missed
      const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
      reg.update().catch(() => {});
      // Check again whenever the app comes back to the foreground
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
      // Resume downloading songs for offline use
      navigator.serviceWorker.ready.then(r => r.active && r.active.postMessage("cache-audio"));
      // Ask the browser not to evict our songs when storage gets tight
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch { /* service worker unsupported or blocked */ }
  });
}

boot().catch(err => {
  document.body.innerHTML = `<p style="padding:24px;color:#ff6f7d">Could not start Hearty: ${esc(err.message)}</p>`;
});
