/*
 * mood.js — offline replacement for llm.py.
 * Picks 5 questions from data/questions.json and scores the answers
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

/**
 * Choose 5 questions: one per slot.
 * - With a previous session: follow-up, feeling, activity, energy, (vibe or time).
 * - Without:                 feeling, activity, energy, vibe, time.
 */
function selectQuestions(db, lastMood = null) {
  const bySlot = slot => db.questions.filter(q => q.slot === slot);
  const tod = timeOfDay();
  const timeQs = bySlot("time").filter(q => !q.time_of_day || q.time_of_day.includes(tod));

  const chosen = [];
  if (lastMood) {
    chosen.push({ ...db.followup, question: db.followup.question.replace("{mood}", lastMood), lastMood });
  }
  chosen.push(pickRandom(bySlot("feeling")), pickRandom(bySlot("activity")), pickRandom(bySlot("energy")));
  if (lastMood) {
    chosen.push(pickRandom(Math.random() < 0.5 && timeQs.length ? timeQs : bySlot("vibe")));
  } else {
    chosen.push(pickRandom(bySlot("vibe")), pickRandom(timeQs.length ? timeQs : bySlot("vibe")));
  }
  return chosen;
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
