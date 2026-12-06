# Hearty Music — Offline PWA

Runs entirely on the phone: no Flask, PostgreSQL or Ollama needed.

| File | Role |
|---|---|
| `index.html` | App screens |
| `js/recommender.js` | Port of `recommender/*.py` (DBSCAN + ranking) |
| `js/mood.js` | Offline replacement for `llm.py` (picks 2 mood questions + 1 era question, scores mood) |
| `js/ui.js` | Icon set, light / dark theme, settings panel |
| `js/app.js` | UI logic: Discover / Search / Library tabs, player (±10 s, previous/next, lock-screen controls), local storage (replaces PostgreSQL) |
| `data/questions.json` | **Mood-question database** (29 questions + follow-up, with emotion/occasion points) |
| `data/songs.csv` | Whole song catalogue from PostgreSQL (only songs in `audio.json` are playable; the rest power Search) |
| `sw.js` | Service worker: caches everything for offline use |
| `manifest.json`, `icons/` | Makes it installable |

## Test on your laptop
```
python -m http.server 8000 --directory mobile
```
Open http://localhost:8000

## Install on your phone
1. Upload the **contents** of `mobile/` to a free HTTPS host:
   - **Netlify Drop**: go to app.netlify.com/drop and drag the `mobile` folder in, or
   - **GitHub Pages**: push the files to a repo → Settings → Pages.
2. Open the link on your phone in Chrome (Android) or Safari (iPhone).
3. Android: menu ⋮ → **Install app**. iPhone: Share → **Add to Home Screen**.
4. Open it once, then turn on airplane mode. It keeps working.

## Updating
Edit files (e.g. add questions to `questions.json` or songs to `songs.csv`),
then change `CACHE_VERSION` in `sw.js` (e.g. `hearty-v2`) and re-upload.
Phones get the update the next time they open the app with internet.
