/*
 * mood.js — offline replacement for llm.py.
 * Picks 3 questions (2 from data/questions.json + 1 era question) and scores the answers
 * into a mood (one of the dataset's emotions) and an occasion.
 */

function timeOfDay(date = new Date()) {
  const h = date.getHours();
  if (h >= 5 && h < 12) return "morning";
  if (h >= 12 && h < 17) return "afternoon";
  if (h >= 17 && h < 21) return "evening";
  return "night";
}

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// ── Era (year) question — same text as llm.py so both apps behave alike ──────
const ERA_QUESTION_TEXT = "Which era of music do you prefer right now?";
const ANY_ERA_LABEL = "Any era — surprise me";
const ERA_CATCHY = {
  "1970s": "Vintage gold — timeless classics coming up!",
  "1980s": "Retro 80s magic — Ilaiyaraaja-era goosebumps ahead!",
  "1990s": "Golden 90s melodies — pure nostalgia unlocked!",
  "2000s": "2000s hits — the soundtrack of growing up!",
  "2010s": "2010s bangers — the playlist that never gets old!",
  "2020s": "Fresh 2020s tracks — the latest and greatest!",
};
const DEFAULT_PERIODS = ["1980s", "1990s", "2000s", "2010s", "2020s"];

function buildEraQuestion(periods) {
  const list = [...new Set((periods || []).map(p => String(p || "").trim()).filter(Boolean))].sort();
  const use = list.length ? list : DEFAULT_PERIODS;
  return {
    slot: "era",
    question: ERA_QUESTION_TEXT,
    options: [
      ...use.map(p => ({ label: p, period: p, catchy_line: ERA_CATCHY[p] || `${p} hits — tuned to your era!` })),
      { label: ANY_ERA_LABEL, period: null, catchy_line: "Mixing every era — no limits on good music!" },
    ],
  };
}

/**
 * Map an era answer to a dataset period: "1990s", "90s", "80's", "nineties", "1995" -> "1990s".
 * Returns null for "any era", unknown text, or eras not in the dataset.
 */
function parsePeriod(text, periods) {
  const valid = new Map((periods && periods.length ? periods : DEFAULT_PERIODS).map(p => [p.toLowerCase(), p]));
  const a = String(text || "").trim().toLowerCase();
  if (!a || a.includes("any")) return null;
  if (valid.has(a)) return valid.get(a);
  const words = { seventies: "1970s", eighties: "1980s", nineties: "1990s" };
  for (const [w, p] of Object.entries(words)) if (a.includes(w) && valid.has(p)) return valid.get(p);
  let m = a.match(/\b(19|20)?(\d)0'?s\b/);
  if (m) {
    const century = m[1] || (Number(m[2]) >= 3 ? "19" : "20");
    const p = `${century}${m[2]}0s`;
    if (valid.has(p)) return valid.get(p);
  }
  m = a.match(/\b(19|20)(\d)\d\b/);
  if (m && valid.has(`${m[1]}${m[2]}0s`)) return valid.get(`${m[1]}${m[2]}0s`);
  return null;
}

/**
 * Choose 3 questions:
 * - With a previous session: follow-up, activity (occasion), era.
 * - Without:                 feeling (mood), activity (occasion), era.
 */
function selectQuestions(db, lastMood = null, periods = []) {
  const bySlot = slot => db.questions.filter(q => q.slot === slot);
  const chosen = [];
  if (lastMood && db.followup) {
    chosen.push({ ...db.followup, question: db.followup.question.replace("{mood}", lastMood), lastMood });
  } else {
    chosen.push(pickRandom(bySlot("feeling")));
  }
  chosen.push(pickRandom(bySlot("activity")));
  chosen.push(buildEraQuestion(periods));
  return chosen.filter(Boolean);
}

function addScores(target, scores, mult = 1) {
  for (const [k, v] of Object.entries(scores || {})) target[k] = (target[k] || 0) + v * mult;
}

/**
 * @param answers  [{ question, option?: optionObj, custom?: string, lastMood? }]
 * @param available  emotions present in the song dataset
 * @param songCounts {emotion: count} used to break ties (richer playlist wins)
 */
function detectMood(db, answers, available, songCounts = {}) {
  const emo = {}, occ = {};

  for (const a of answers) {
    if (a.question === ERA_QUESTION_TEXT) continue;   // era answer must not skew the mood
    if (a.option) {
      addScores(emo, a.option.emotions);
      addScores(occ, a.option.occasion);
      if (a.option.repeat_last_mood && a.lastMood) emo[a.lastMood] = (emo[a.lastMood] || 0) + a.option.repeat_last_mood;
    } else if (a.custom) {
      const text = a.custom.toLowerCase();
      for (const [e, kws] of Object.entries(db.keywords.emotions)) {
        if (kws.some(k => text.includes(k))) emo[e] = (emo[e] || 0) + 2;
      }
      for (const [o, kws] of Object.entries(db.keywords.occasions)) {
        if (kws.some(k => text.includes(k))) occ[o] = (occ[o] || 0) + 2;
      }
    }
  }

  const candidates = available.filter(e => (emo[e] || 0) > 0);
  let mood;
  if (candidates.length) {
    candidates.sort((a, b) => (emo[b] - emo[a]) || ((songCounts[b] || 0) - (songCounts[a] || 0)));
    mood = candidates[0];
  } else {
    mood = available.includes("Romantic") ? "Romantic" : available[0];
  }

  const occList = Object.entries(occ).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const occasion = occList.length ? occList[0][0] : "simply mere";

  return {
    mood,
    occasion,
    catchy_line: db.result_lines[mood] || `Locked in your ${mood} vibe for ${occasion} — enjoy the playlist!`,
    scores: emo,
  };
}
