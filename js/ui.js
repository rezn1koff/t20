"use strict";
// Shared UI plumbing: saved state, mode-aware accessors, status messages, copy/share helpers, tabs.
(function (T20) {
  const {core, data} = T20;
  const $ = id => document.getElementById(id);
  const META_KEY = "t20-meta-v1"; // device-only info such as the last backup time; not part of backups

  function el(tag, text = "", className = "") {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, onClick, className = "") {
    const node = el("button", label, className);
    node.type = "button";
    node.onclick = onClick;
    return node;
  }

  // ---- saved state ----
  let state;
  let savedSnapshot = null;
  try {
    savedSnapshot = localStorage.getItem(data.STORAGE_KEY);
    state = data.normalizeState(JSON.parse(savedSnapshot));
  } catch {
    state = data.emptyState();
  }

  function reloadFromStorage() {
    const snapshot = localStorage.getItem(data.STORAGE_KEY);
    state = data.normalizeState(JSON.parse(snapshot));
    savedSnapshot = snapshot;
  }

  // Saves the whole state. Refuses when another tab changed it in the meantime.
  function save(next) {
    try {
      const current = localStorage.getItem(data.STORAGE_KEY);
      if (current !== savedSnapshot) {
        reloadFromStorage();
        renderAll();
        status("Another window changed the data. Check the latest data and try again.", true);
        return false;
      }
      const snapshot = JSON.stringify(next);
      localStorage.setItem(data.STORAGE_KEY, snapshot);
      savedSnapshot = snapshot;
      state = next;
      return true;
    } catch {
      status("Could not save. Check the phone's free storage.", true);
      return false;
    }
  }

  window.addEventListener("storage", event => {
    if (event.key !== data.STORAGE_KEY || event.newValue === savedSnapshot) return;
    try {
      reloadFromStorage();
      renderAll();
      status("Updated from another window.");
    } catch {
      status("Could not read the latest data.", true);
    }
  });

  function readMeta() {
    try {
      return JSON.parse(localStorage.getItem(META_KEY)) || {};
    } catch {
      return {};
    }
  }

  function writeMeta(changes) {
    try {
      localStorage.setItem(META_KEY, JSON.stringify({...readMeta(), ...changes}));
    } catch {
      // Not critical.
    }
  }

  // ---- mode-aware accessors (test mode keeps its own records) ----
  const visitKey = () => state.testMode ? "testActive" : "active";
  const standbyKey = () => state.testMode ? "testStandby" : "standby";
  const currentVisit = () => state[visitKey()] ?? null;
  const currentStandby = () => state[standbyKey()] ?? null;
  const currentHistory = () => state.history.filter(entry => Boolean(entry.test) === Boolean(state.testMode))
    .sort((first, second) => second.start - first.start);
  const currentHourEntries = () => (state.hourEntries ?? []).filter(entry => Boolean(entry.test) === Boolean(state.testMode));

  const hasFilteredPlan = (record = state) => Boolean(record.crewProfile) &&
    core.crewKey(record.planOwner) === core.crewKey(record.crewProfile.name) &&
    record.planImportVersion === core.PLAN_IMPORT_VERSION;

  // Plan + manual orders grouped by WEC. Manual orders win over plan orders with the same number.
  function groupedOrders() {
    const plan = hasFilteredPlan() ? state.plan : [];
    const orders = new Map([...plan, ...state.manual].map(order => [order.number, order]));
    const groups = new Map();
    for (const order of orders.values()) {
      if (!groups.has(order.wec)) groups.set(order.wec, []);
      groups.get(order.wec).push(order);
    }
    return groups;
  }

  function runningStandbyMinutes(time) {
    const standby = currentStandby();
    return standby ? core.elapsedMinutes(standby.start, time) : 0;
  }

  function currentBonus(active, end, runningStandby = 0) {
    const plan = [...(hasFilteredPlan() ? state.plan : []), ...state.manual];
    const standby = active ? currentStandby() : null;
    const runningRange = standby && standby.wec === active.wec && standby.start >= active.start &&
      standby.start < end ? {start: standby.start, end} : undefined;
    return T20.bonus.groups(currentHistory(), currentHourEntries(), plan, state.crewProfile,
      active, end, runningStandby, runningRange);
  }

  // Start time for a new visit; test visits continue after the last test record.
  function nextVisitStart() {
    const now = Date.now();
    if (!state.testMode) return now;
    return currentHistory().reduce((latest, entry) => Math.max(latest, entry.end), now);
  }

  // ---- status toast ----
  let statusTimer;
  function status(message, error = false) {
    const node = $("status");
    clearTimeout(statusTimer);
    node.textContent = message;
    node.hidden = !message;
    node.toggleAttribute("data-error", error);
    if (message && !error) statusTimer = setTimeout(() => { node.hidden = true; }, 3500);
  }
  $("status").onclick = () => { $("status").hidden = true; };

  // Highlights invalid fields with a readable message instead of the browser bubble.
  let showingValidation = false;
  document.addEventListener("invalid", event => {
    event.preventDefault();
    if (showingValidation) return;
    showingValidation = true;
    queueMicrotask(() => { showingValidation = false; });
    const field = event.target;
    const {validity} = field;
    let message = "Check the value in this field.";
    if (validity.valueMissing) message = "Fill in this field.";
    else if (validity.patternMismatch) message = "Use digits only in this field.";
    else if (validity.rangeUnderflow) message = "Enter a value of at least " + field.min + ".";
    else if (validity.rangeOverflow) message = "Enter a value of at most " + field.max + ".";
    else if (validity.stepMismatch) message = "Enter a whole number.";
    status(message, true);
    field.focus({preventScroll: false});
  }, true);

  // ---- clipboard and files ----
  async function copyText(text, fallbackField, doneMessage = "Copied.") {
    try {
      await navigator.clipboard.writeText(text);
      status(doneMessage);
    } catch {
      if (fallbackField) {
        fallbackField.hidden = false;
        fallbackField.value = text;
        fallbackField.focus();
        fallbackField.select();
      }
      status("Select the text and copy it manually.");
    }
  }

  const touchDevice = () => matchMedia("(pointer: coarse)").matches;

  // On a phone opens the share sheet (Save to Files, Mail, WhatsApp…); on a computer downloads the file.
  async function saveFile(name, type, content) {
    const file = new File([content], name, {type});
    if (touchDevice() && navigator.canShare?.({files: [file]})) {
      try {
        await navigator.share({files: [file], title: name});
        return "shared";
      } catch (error) {
        if (error.name === "AbortError") return "cancelled";
      }
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return "downloaded";
  }

  // ---- views and tabs ----
  const renderers = [];
  const tabHandlers = {};
  let selectedTab = "plan";

  function onRender(fn) {
    renderers.push(fn);
  }

  function onTab(name, fn) {
    tabHandlers[name] = fn;
  }

  function renderAll() {
    for (const fn of renderers) fn();
  }

  function showMessage(message) {
    $("message").hidden = !message;
    $("message-text").value = message;
  }

  function tab(name) {
    selectedTab = name;
    for (const id of ["plan", "visit", "hours", "bonus", "history"]) $(id).hidden = id !== name;
    for (const node of document.querySelectorAll("[data-tab]")) {
      if (node.dataset.tab === name) node.setAttribute("aria-current", "page");
      else node.removeAttribute("aria-current");
    }
    const visit = currentVisit();
    showMessage(name === "visit" && visit ? core.messageFor(visit) : "");
    tabHandlers[name]?.();
    window.scrollTo(0, 0);
  }

  $("copy").onclick = () => copyText($("message-text").value, $("message-text"), "Message copied.");

  T20.ui = {
    $, el, button, save, status, copyText, saveFile, readMeta, writeMeta,
    visitKey, standbyKey, currentVisit, currentStandby, currentHistory, currentHourEntries,
    hasFilteredPlan, groupedOrders, runningStandbyMinutes, currentBonus, nextVisitStart,
    onRender, onTab, renderAll, tab, showMessage,
    get state() { return state; },
    get selectedTab() { return selectedTab; }
  };
})(window.T20 = window.T20 || {});
