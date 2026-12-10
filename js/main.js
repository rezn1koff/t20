"use strict";
// Start-up: theme, test mode, navigation, offline support.
(function (T20) {
  const {ui} = T20;
  const {$} = ui;
  const THEME_KEY = "t20-theme-v1";

  function setTheme(theme, persist = true) {
    const dark = theme === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const toggle = $("theme-toggle");
    toggle.setAttribute("aria-pressed", String(dark));
    toggle.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
    toggle.textContent = dark ? "Light" : "Dark";
    document.querySelector('meta[name="theme-color"]').content = dark ? "#0b130f" : "#173a2e";
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
      } catch {
        // Theme stays until the app is closed.
      }
    }
  }

  setTheme(document.documentElement.dataset.theme, false);
  $("theme-toggle").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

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
  const requested = location.hash.match(/^#tab=(plan|visit|hours|bonus|history)$/)?.[1];
  ui.tab(requested || (ui.currentVisit() || ui.currentStandby() ? "visit" : "plan"));

  // Ask Safari to keep the data (helps against clean-up of rarely used sites).
  navigator.storage?.persist?.().catch(() => {});

  // Offline support. Not available when the page is opened as a local file.
  const secure = location.protocol === "https:" || location.hostname === "localhost";
  if ("serviceWorker" in navigator && secure) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})(window.T20 = window.T20 || {});
