/*
 * ui.js — shared look & feel for the offline app (same as the web app):
 * inline SVG icon set, light / dark theme, settings panel.
 * Loaded before app.js.
 */

// ── Icon set: inline SVG line icons (no emoji / stock download arrows) ──────
const ICONS = {
  headphones: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="7" rx="2"/><rect x="17" y="14" width="4" height="7" rx="2"/>',
  vinyl: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 5.5a6.5 6.5 0 0 1 6.5 6.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/><path d="M8.5 9.5a3 3 0 0 1 2.5-1.5"/>',
  library: '<rect x="4" y="4" width="4" height="16" rx="1"/><rect x="10" y="4" width="4" height="16" rx="1"/><path d="M15.5 5.5l3.4-.9 3.1 14.6-3.4.9z"/>',
  sparkles: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  wand: '<path d="M4 20L15 9"/><path d="M14 4v3M12.5 5.5h3M19 9v3M17.5 10.5h3M18 3l.7.7"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.3L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.3L20 15"/><path d="M20 20v-5h-5"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  next: '<path d="M5 5l9 7-9 7z"/><path d="M18 5v14"/>',
  prev: '<path d="M19 5l-9 7 9 7z"/><path d="M6 5v14"/>',
  back10: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4 3.5v3.7h3.7"/><text x="12" y="15" text-anchor="middle">10</text>',
  fwd10: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M20 3.5v3.7h-3.7"/><text x="12" y="15" text-anchor="middle">10</text>',
  equalizer: '<path d="M5 20v-6M5 10V4M12 20v-9M12 7V4M19 20v-3M19 13V4"/><path d="M3 14h4M10 7h4M17 13h4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  // "Get song": a music note gliding down into a vinyl tray — not the stock download arrow
  getSong: '<path d="M10 13V3.5l6-1.5v7"/><circle cx="8" cy="13" r="2"/><path d="M3 17c2.5 3 15.5 3 18 0"/><path d="M14 13l2 2 2-2"/>',
  install: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M12 7v7M9 11.5l3 3 3-3"/><path d="M10.5 18.5h3"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16.5 9.5"/>',
  waveOff: '<path d="M3 12h2l2-5 3 10 3-8 2 5h6"/><path d="M4 4l16 16" opacity=".6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
  alert: '<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.2v.1"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  note: '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
};

function icon(name, cls = "") {
  const body = ICONS[name] || ICONS.note;
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
}

function hydrateIcons(root = document) {
  root.querySelectorAll("i[data-icon]").forEach(el => {
    el.outerHTML = icon(el.dataset.icon, el.dataset.cls || "");
  });
}

// ── Theme: light = white + prime teal, dark = dark teal + dark grey ─────────
const THEME_KEY = "hearty-theme";

function applyThemeUI(theme) {
  ["light", "dark"].forEach(t => {
    const b = document.getElementById(`themeOpt-${t}`);
    if (b) b.classList.toggle("active", t === theme);
  });
  const hint = document.getElementById("themeHint");
  if (hint) hint.textContent = theme === "light" ? "White with prime teal accents." : "Dark teal with dark grey surfaces.";
  const color = theme === "light" ? "#ffffff" : "#101617";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", color);
  const bar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (bar) bar.setAttribute("content", theme === "light" ? "default" : "black-translucent");
}

function setTheme(theme) {
  if (theme !== "light" && theme !== "dark") theme = "dark";
  document.documentElement.setAttribute("data-theme", theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* private mode: won't persist */ }
  applyThemeUI(theme);
}

function toggleSettings(ev) {
  if (ev) ev.stopPropagation();
  const panel = document.getElementById("settingsPanel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden") && typeof renderRequests === "function") renderRequests();
}

document.addEventListener("click", () => {
  const p = document.getElementById("settingsPanel");
  if (p) p.classList.add("hidden");
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    const p = document.getElementById("settingsPanel");
    if (p) p.classList.add("hidden");
  }
});
