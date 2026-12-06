/*
 * recommender.js — JavaScript port of recommender/data_loader.py,
 * recommender/clustering.py and recommender/recommender.py.
 * Same weights, same DBSCAN, same ranking and diversity rules.
 */

const VALID_OCCASIONS = ["work", "travel", "devotion", "simply mere"];
const VARIATION_PATTERN =
  /\s*\((?:karaoke|instrumental|unplugged|reprise|remix|acoustic|live|cover|version)[^)]*\)\s*$/i;

// ── data_loader.py ──────────────────────────────────────────────────────────
function inferOccasion(genre, emotion) {
  const g = (genre || "").trim().toLowerCase();
  const e = (emotion || "").trim().toLowerCase();
  if (g === "devotional" || g === "classical" || e === "devotion") return "devotion";
  if (["motivational", "inspirational", "rebellion"].includes(e) || (g === "mass" && e === "swagger")) return "work";
  if (["dance", "electronic", "pop", "folk"].includes(g) || ["celebration", "playful", "longing"].includes(e)) return "travel";
  return "simply mere";
}

function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some(v => v !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(v => v !== "")) rows.push(row);
  return rows;
}

function loadSongs(csvText) {
  const [header, ...rows] = parseCSV(csvText);
  const keys = header.map(k => k.trim().toLowerCase().replace(/ /g, "_"));
  const songs = [];
  for (const r of rows) {
    const s = {};
    keys.forEach((k, i) => { s[k] = (r[i] || "").trim(); });
    if (s.singer_male === "-") s.singer_male = "";
    if (s.singer_female === "-") s.singer_female = "";
    if (!s.genre || !s.music_director) continue;
    if (!s.period && /^\d{4}/.test(s.release_year || "")) s.period = `${Math.floor(Number(s.release_year.slice(0, 4)) / 10) * 10}s`;
    const occ = (s.occasion || "").toLowerCase();
    s.occasion = VALID_OCCASIONS.includes(occ) ? occ : inferOccasion(s.genre, s.song_emotion);
    songs.push(s);
  }
  return songs;
}

// ── clustering.py (DBSCAN) ──────────────────────────────────────────────────
class SongClusterer {
  constructor(w1 = 0.45, w2 = 0.30, w3 = 0.15, w4 = 0.10) {
    Object.assign(this, { w1, w2, w3, w4 });
    this.songs = [];
    this.labels = [];
  }
  distance(a, b) {
    const d = a.music_director === b.music_director ? 0 : 1;
    const g = a.genre === b.genre ? 0 : 1;
    const p = a.period === b.period ? 0 : 1;
    const o = a.occasion === b.occasion ? 0 : 1;
    return this.w1 * d + this.w2 * g + this.w3 * p + this.w4 * o;
  }
  neighbors(idx, eps) {
    const out = [];
    for (let j = 0; j < this.songs.length; j++) {
      if (j !== idx && this.distance(this.songs[idx], this.songs[j]) <= eps) out.push(j);
    }
    return out;
  }
  fit(songs, eps = 0.4, minSamples = 2) {
    this.songs = songs;
    const n = songs.length;
    this.labels = new Array(n).fill(-1);
    const visited = new Array(n).fill(false);
    let clusterId = 0;
    for (let i = 0; i < n; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      const nbrs = this.neighbors(i, eps);
      if (nbrs.length >= minSamples) {
        this.labels[i] = clusterId;
        const queue = [...nbrs];
        while (queue.length) {
          const q = queue.shift();
          if (!visited[q]) {
            visited[q] = true;
            const qn = this.neighbors(q, eps);
            if (qn.length >= minSamples) queue.push(...qn);
          }
          if (this.labels[q] === -1) this.labels[q] = clusterId;
        }
        clusterId++;
      }
    }
    songs.forEach((s, i) => { s.cluster_id = this.labels[i]; });
    return this;
  }
}

// ── recommender.py ──────────────────────────────────────────────────────────
class SongRecommender {
  /**
   * @param {object} store  { getPlays(): {name:count}, savePlays(obj) }
   */
  constructor(store, w1 = 0.45, w2 = 0.30, w3 = 0.15, w4 = 0.10) {
    Object.assign(this, { w1, w2, w3, w4, store });
    this.clusterer = new SongClusterer(w1, w2, w3, w4);
    this.songs = [];
    this.history = store.getPlays();
  }

  loadData(songs, eps = 0.4, minSamples = 2) {
    const copies = songs.map(s => ({ ...s, occasion: s.occasion || inferOccasion(s.genre, s.song_emotion) }));
    this.clusterer.fit(copies, eps, minSamples);
    this.songs = copies;
  }

  recordPlay(songName) {
    const n = (this.history[songName] || 0) + 1;
    this.history[songName] = n;
    this.store.savePlays(this.history);
    return n;
  }
  getPlayCount(songName) { return this.history[songName] || 0; }

  static baseSongName(name) { return (name || "").replace(VARIATION_PATTERN, "").trim().toLowerCase(); }

  deduplicate(candidates, topK, seedSongName = null) {
    const seenBase = new Set();
    if (seedSongName) seenBase.add(SongRecommender.baseSongName(seedSongName));
    const seenMovies = new Set();
    const out = [];
    for (const item of candidates) {
      const base = SongRecommender.baseSongName(item.song_name);
      const movie = (item.movie_name || "").trim().toLowerCase();
      if (seenBase.has(base)) continue;
      if (movie && seenMovies.has(movie)) continue;
      seenBase.add(base);
      if (movie) seenMovies.add(movie);
      out.push(item);
      if (out.length >= topK) break;
    }
    return out;
  }

  similarity(seed, cand, targetOccasion = null) {
    const d = seed.music_director === cand.music_director ? 1 : 0;
    const g = seed.genre === cand.genre ? 1 : 0;
    const p = seed.period && seed.period === cand.period ? 1 : 0;
    const ref = (targetOccasion || seed.occasion || "").trim().toLowerCase();
    const co = (cand.occasion || "").trim().toLowerCase();
    const o = ref && ref === co ? 1 : 0;
    return this.w1 * d + this.w2 * g + this.w3 * p + this.w4 * o;
  }

  // `exclude`: songs already played this session, so "next" never bounces back to them.
  // `period`: preferred era from the mood quiz; breaks similarity ties before play_count.
  recommend(songName, topK = 10, occasion = null, exclude = new Set(), period = null) {
    const seed = this.songs.find(s => s.song_name === songName);
    if (!seed) throw new Error(`Song '${songName}' not found.`);
    this.recordPlay(songName);

    const allowed = s => s.song_name !== songName && !exclude.has(s.song_name);
    const cid = seed.cluster_id ?? -1;
    const cluster = cid === -1
      ? this.songs.filter(s => allowed(s) && s.music_director === seed.music_director)
      : this.songs.filter(s => allowed(s) && s.cluster_id === cid);
    const clusterNames = new Set(cluster.map(c => c.song_name));
    const others = this.songs.filter(s => allowed(s) && !clusterNames.has(s.song_name));

    const per = (period || "").trim().toLowerCase();
    const era = s => (per && (s.period || "").trim().toLowerCase() === per ? 1 : 0);
    const score = list => list
      .map(c => ({ ...c, similarity: Math.round(this.similarity(seed, c, occasion) * 100) / 100, play_count: this.getPlayCount(c.song_name) }))
      .sort((a, b) => (b.similarity - a.similarity) || (era(b) - era(a)) || (b.play_count - a.play_count));

    return this.deduplicate([...score(cluster), ...score(others)], topK, songName);
  }

  // Priority: preferred era, then occasion, then plays. Topped up from other eras if needed.
  recommendByMood(mood, topK = 10, occasion = null, period = null) {
    const per = (period || "").trim().toLowerCase();
    const m = mood.trim().toLowerCase();
    let matched = this.songs.filter(s => (s.song_emotion || "").toLowerCase() === m);
    if (!matched.length) matched = this.songs.filter(s => (s.song_emotion || "").toLowerCase().includes(m));
    const occ = (occasion || "").trim().toLowerCase();
    const result = matched.map(s => ({
      ...s,
      play_count: this.getPlayCount(s.song_name),
      _occ: occ && (s.occasion || "").toLowerCase() === occ ? 1 : 0,
      _per: per && (s.period || "").trim().toLowerCase() === per ? 1 : 0,
    }));
    result.sort((a, b) => (b._per - a._per) || (b._occ - a._occ) || (b.play_count - a.play_count) ||
      (a.song_name < b.song_name ? -1 : a.song_name > b.song_name ? 1 : 0));
    result.forEach(r => { delete r._occ; delete r._per; });
    return this.deduplicate(result, topK);
  }

  getAllPeriods() {
    return [...new Set(this.songs.map(s => s.period).filter(Boolean))].sort();
  }

  getAllEmotions() {
    return [...new Set(this.songs.map(s => s.song_emotion).filter(Boolean))].sort();
  }
}
