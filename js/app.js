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
  set(key, val) { localStorage.setItem("hearty." + key, JSON.stringify(val)); },
  getPlays() { return this.get("plays", {}); },
  savePlays(p) { this.set("plays", p); },
  getProfile() { return this.get("profile", null); },
  saveProfile(p) { this.set("profile", p); },
  getSessions() { return this.get("sessions", []); },
  addSession(s) {
    const all = [s, ...this.getSessions()].slice(0, 20);
    this.set("sessions", all);
  },
};

// ── State ───────────────────────────────────────────────────────────────────
let recsys, questionDb, emotionCounts = {};
let currentQuestions = [];
let selectedAnswers = {};
let currentOccasion = null;
let currentRecs = [];
let sessionPlayed = [];            // song names played this session (oldest first)
let playTimer = null, progressPct = 0, isPaused = false, autoSubmitting = false;
let currentMood = null;
let audioIndex = {};             // song_name -> "audio/<sno>.mp3"
let audioUrl = null;             // current blob URL
let playToken = 0;               // guards against overlapping loads
let songsDone = 0;               // songs finished since the last check-in
const CHECK_IN_EVERY = 3;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ── Boot ────────────────────────────────────────────────────────────────────
async function boot() {
  const [csv, qdb, audio] = await Promise.all([
    fetch("data/songs.csv").then(r => r.text()),
    fetch("data/questions.json").then(r => r.json()),
    fetch("data/audio.json").then(r => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  questionDb = qdb;
  audioIndex = audio;
  recsys = new SongRecommender(Store);
  // Only list songs that actually have an audio file on the phone
  recsys.loadData(loadSongs(csv).filter(s => audioIndex[s.song_name]));
  recsys.songs.forEach(s => { emotionCounts[s.song_emotion] = (emotionCounts[s.song_emotion] || 0) + 1; });

  const profile = Store.getProfile();
  if (profile) enterApp(profile);
  else $("authView").classList.remove("hidden");
}

function getHeartyWish() {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return "Good morning! Wishing you a great day ahead ☀️";
  if (hr >= 12 && hr < 17) return "Good afternoon! Hope your day is going great 🌤️";
  if (hr >= 17 && hr < 21) return "Good evening! Hope you're unwinding nicely 🌆";
  return "Hope your day went good! Let's wind down tonight 🌙";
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
  $("userBadge").textContent = `👤 ${profile.name}`;
  $("heartyGreeting").textContent = `Hi ${profile.name}, I'm Hearty! 💜`;
  $("heartyWish").textContent = getHeartyWish();
  showMoodStage();
  loadQuestions();
  loadDirectEmotions();
}

function showMoodStage() {
  stopAutoTimer();
  stopAudio();
  $("moodStage").classList.remove("hidden");
  $("playerStage").classList.add("hidden");
  $("nowPlayingCard").classList.add("hidden");
  window.scrollTo(0, 0);
}

// ── Questions (from data/questions.json) ────────────────────────────────────
function loadQuestions() {
  const last = Store.getSessions()[0];
  currentQuestions = selectQuestions(questionDb, last ? last.mood : null);
  selectedAnswers = {};
  autoSubmitting = false;
  renderQuestions();
}

function updateQAProgress() {
  const total = currentQuestions.length;
  const answered = Object.keys(selectedAnswers).length;
  $("qaProgress").textContent = `${answered} / ${total} answered`;
  return answered >= total;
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
        <input type="text" id="custom-${qi}" placeholder="Not listed? Type your own answer..."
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
  const opt = q.options[oi];
  selectedAnswers[qi] = { question: q.question, answer: opt.label, option: opt, lastMood: q.lastMood };
  q.options.forEach((_, i) => $(`opt-${qi}-${i}`).classList.toggle("selected", i === oi));
  $(`custom-${qi}`).value = "";
  const el = $(`catchy-${qi}`);
  el.textContent = `💬 ${opt.catchy_line}`;
  el.classList.remove("hidden");
  afterAnswer();
}

function submitCustomOption(qi) {
  const q = currentQuestions[qi];
  const val = $(`custom-${qi}`).value.trim();
  if (!val) return;
  selectedAnswers[qi] = { question: q.question, answer: val, custom: val };
  q.options.forEach((_, i) => $(`opt-${qi}-${i}`).classList.remove("selected"));
  const el = $(`catchy-${qi}`);
  el.textContent = `💬 Got it — "${val}"! Hearty noted that down for you.`;
  el.classList.remove("hidden");
  afterAnswer();
}

function submitAnswers() {
  const answers = currentQuestions.map((_, qi) => selectedAnswers[qi]).filter(Boolean);
  const result = detectMood(questionDb, answers, recsys.getAllEmotions(), emotionCounts);

  Store.addSession({
    date: new Date().toISOString(),
    mood: result.mood,
    occasion: result.occasion,
    qa: answers.map(a => ({ question: a.question, answer: a.answer })),
  });

  currentOccasion = result.occasion;
  const recs = recsys.recommendByMood(result.mood, 10, result.occasion);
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
  showMoodPlaylist(mood, "direct pick",
    `You picked ${mood} — here are 10 hand-picked songs to start!`,
    recsys.recommendByMood(mood, 10));
}

function showMoodPlaylist(mood, occasion, line, songs) {
  currentMood = mood;
  songsDone = 0;
  hideCheckIn();
  $("moodStage").classList.add("hidden");
  $("playerStage").classList.remove("hidden");
  $("detectedMoodLabel").textContent = `Detected Mood: ${mood}`;
  $("detectedCatchyLine").textContent = line || "";
  $("occasionPill").textContent = `Occasion: ${occasion || "simply mere"}`;
  $("recListHeading").textContent = `🎶 Top ${songs.length} Songs for "${mood}"`;
  $("recListSub").textContent = "Tap a song to play & load the next 5 similar songs";
  currentRecs = songs;
  renderRecommendations(songs, false);
  window.scrollTo(0, 0);
}

// ── Player ──────────────────────────────────────────────────────────────────
function playSong(song) {
  stopAutoTimer();
  $("nowPlayingCard").classList.remove("hidden");
  $("npTitle").textContent = song.song_name;
  $("npMeta").textContent = [song.movie_name, song.music_director, song.genre, song.period, song.song_emotion].filter(Boolean).join(" · ");

  // Remember what was played this session; skip those when picking what's next
  sessionPlayed = sessionPlayed.filter(n => n !== song.song_name);
  sessionPlayed.push(song.song_name);
  // Keep enough unplayed songs to fill the "next 5"; forget the oldest plays first
  while (sessionPlayed.length > 1 && recsys.songs.length - sessionPlayed.length < 10) sessionPlayed.shift();
  currentRecs = recsys.recommend(song.song_name, 5, currentOccasion, new Set(sessionPlayed));
  $("recListHeading").textContent = "⏭ Next 5 Recommended Songs";
  $("recListSub").textContent =
    `Ranked by Director > Genre > Period > Occasion & Plays (played "${song.song_name}" ${recsys.getPlayCount(song.song_name)}x)`;
  renderRecommendations(currentRecs, true);

  const src = audioIndex[song.song_name];
  if (src) playAudio(src);
  else { stopAudio(); startAutoTimer(); }
}

// ── Real audio (exported from PostgreSQL into mobile/audio/) ────────────────
async function playAudio(src) {
  const el = $("audioPlayer");
  stopAudio();
  $("simProgressWrap").classList.add("hidden");
  el.classList.remove("hidden");
  $("playPauseBtn").textContent = "⏸ Pause";
  const token = ++playToken;
  try {
    // Load as a blob so playback works the same from the offline cache
    const blob = await fetch(src).then(r => { if (!r.ok) throw new Error(r.status); return r.blob(); });
    if (token !== playToken) return;   // user already moved to another song
    audioUrl = URL.createObjectURL(blob);
    el.src = audioUrl;
    el.onended = onSongEnd;
    await el.play().catch(() => { $("playPauseBtn").textContent = "▶ Play"; });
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
        <div>
          <div class="song-name">${esc(s.song_name)}
            ${highlightTop && i === 0 ? '<span class="upnext-tag">Up Next</span>' : ""}</div>
          <div class="song-meta">${esc([s.movie_name, s.music_director, s.genre, s.period, s.occasion].filter(Boolean).join(" · "))}</div>
        </div>
      </div>
      <div class="play-badge">▶ ${s.play_count || 0}</div>
    </div>
  `).join("");
}

function startAutoTimer() {
  stopAutoTimer();
  isPaused = false;
  progressPct = 0;
  $("playPauseBtn").textContent = "⏸ Pause";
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
  $("checkInTitle").textContent = `${songsDone} songs of "${currentMood}" done!`;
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
  const recs = recsys.recommendByMood(mood, 10);
  showMoodPlaylist(mood, "direct pick", `Switched to ${mood} — fresh vibes coming up!`, recs);
  if (recs.length) playSong(recs[0]);
}

function stopAutoTimer() { if (playTimer) { clearInterval(playTimer); playTimer = null; } }

function togglePlayPause() {
  const el = $("audioPlayer");
  if (!el.classList.contains("hidden")) {
    if (el.paused) { el.play().catch(() => {}); $("playPauseBtn").textContent = "⏸ Pause"; }
    else { el.pause(); $("playPauseBtn").textContent = "▶ Resume"; }
    return;
  }
  isPaused = !isPaused;
  $("playPauseBtn").textContent = isPaused ? "▶ Resume" : "⏸ Pause";
}

function playNextTopSong() { if (currentRecs.length) playSong(currentRecs[0]); }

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
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js"));
}

boot().catch(err => {
  document.body.innerHTML = `<p style="padding:24px;color:#ff6b8b">Could not start Hearty: ${esc(err.message)}</p>`;
});
