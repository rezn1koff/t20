"use strict";
// Start-up: theme, test mode, navigation, offline support.
(function (T20) {
  const {ui} = T20;
  const {$} = ui;
  const {theme} = T20;
  const THEME_NAMES = {light: "light", dark: "dark", auto: "auto (dark after sunset)"};
  const THEME_LETTERS = {light: "L", dark: "D", auto: "A"};

  function renderTheme() {
    const mode = theme.getMode();
    const next = theme.MODES[(theme.MODES.indexOf(mode) + 1) % theme.MODES.length];
    const toggle = $("theme-toggle");
    toggle.textContent = THEME_LETTERS[mode];
    toggle.dataset.mode = mode;
    toggle.setAttribute("aria-label", "Theme: " + THEME_NAMES[mode] + ". Tap for " + THEME_NAMES[next]);
    toggle.title = toggle.getAttribute("aria-label");
  }

  function sunText() {
    const coords = theme.getCoords();
    if (!coords) return "Auto theme: dark 19:00–07:00 (location not known).";
    const sun = theme.sunTimes(new Date(), coords.lat, coords.lon);
    if (sun.polar) return "Auto theme: " + (sun.polar === "night" ? "polar night, dark all day." : "midnight sun, light all day.");
    const hm = (d) => String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    return "Auto theme: light " + hm(sun.rise) + "–" + hm(sun.set) + ", dark otherwise.";
  }

  // Asks for the location once per switch to auto, to know local sunrise/sunset. Kept only on this phone.
  function locate() {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition((position) => {
      theme.saveCoords(position.coords.latitude, position.coords.longitude);
      if (theme.getMode() !== "auto") return;
      theme.apply();
      ui.status(sunText());
    }, () => {}, {enableHighAccuracy: false, timeout: 15000, maximumAge: 6 * 3600 * 1000});
  }

  renderTheme();
  $("theme-toggle").onclick = () => {
    const mode = theme.MODES[(theme.MODES.indexOf(theme.getMode()) + 1) % theme.MODES.length];
    theme.setMode(mode);
    renderTheme();
    if (mode === "auto") {
      ui.status(sunText());
      locate();
    }
  };
  // In auto mode, follow sunset/sunrise while the app stays open.
  const refreshTheme = () => { if (theme.getMode() === "auto") theme.apply(); };
  setInterval(refreshTheme, 60 * 1000);
  document.addEventListener("visibilitychange", refreshTheme);

  function renderMode() {
    const test = Boolean(ui.state.testMode);
    $("test-mode").setAttribute("aria-pressed", String(test));
    $("test-mode").textContent = test ? "Exit test" : "Test";
    $("test-banner").hidden = !test;
    document.documentElement.toggleAttribute("data-test", test);
  }

  $("test-mode").onclick = () => {
    if (!ui.save({...ui.state, testMode: !ui.state.testMode})) return;
    ui.renderAll();
    ui.tab(ui.currentVisit() || ui.currentStandby() ? "visit" : "plan");
    ui.status(ui.state.testMode ? "Test mode on." : "Test mode off. Showing your real data.");
  };

  for (const node of document.querySelectorAll("[data-tab]")) {
    node.onclick = () => ui.tab(node.dataset.tab);
  }

  ui.onRender(renderMode);
  ui.renderAll();
  T20.plan.applyCrewLink();
  // "#tab=hours" opens a tab directly (handy as a bookmark).
  const requested = location.hash.match(/^#tab=(plan|visit|hours|bonus|docs|history)$/)?.[1];
  ui.tab(requested || (ui.currentVisit() || ui.currentStandby() ? "visit" : "plan"));

  // Ask Safari to keep the data (helps against clean-up of rarely used sites).
  navigator.storage?.persist?.().catch(() => {});

  // Offline support. Not available when the page is opened as a local file.
  const secure = location.protocol === "https:" || location.hostname === "localhost";
  if ("serviceWorker" in navigator && secure) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})(window.T20 = window.T20 || {});
