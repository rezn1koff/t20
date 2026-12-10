"use strict";
// Plan tab: crew setup, Excel import, turbine selection and check-in.
(function (T20) {
  const {core, ui} = T20;
  const {$, el} = ui;
  let picked = "";
  let spreadsheetLibrary = null;

  // ---- crew setup ----
  function saveCrewProfile(crewProfile) {
    if (!ui.save({...ui.state, crewProfile})) return;
    $("crew-setup").elements.setup.value = "";
    $("crew-settings").open = false;
    ui.renderAll();
    ui.status(Object.keys(crewProfile.rates).length
      ? "Crew setup saved with time rates."
      : "Crew name saved. Without a setup code the time allowance has to be entered manually.");
  }

  $("crew-setup").onsubmit = event => {
    event.preventDefault();
    const profile = core.crewSetupFromInput(event.target.elements.setup.value);
    if (!profile) return ui.status("Enter a crew name, or paste a valid T20 setup code or link.", true);
    saveCrewProfile(profile);
  };

  // A personal link opened in the browser: https://…/#crew=…
  function applyCrewLink() {
    if (!location.hash.startsWith("#crew=")) return;
    const profile = core.crewSetupFromFragment(location.hash);
    try {
      history.replaceState(history.state, "", location.pathname + location.search);
    } catch {
      // Some embedded browsers do not allow changing the address.
    }
    if (!profile) return ui.status("This crew setup link is not valid.", true);
    const existing = ui.state.crewProfile;
    if (existing && core.crewKey(existing.name) !== core.crewKey(profile.name)) {
      return ui.status("This phone already has a different crew. Change it in Crew setup.", true);
    }
    saveCrewProfile(profile);
  }

  function renderCrew() {
    const profile = ui.state.crewProfile;
    $("crew-name").textContent = profile ? "Crew: " + profile.name : "";
    $("crew-name").hidden = !profile;
    if (!profile) $("crew-settings").open = true;
  }

  // ---- Excel import ----
  function loadSpreadsheetLibrary() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    spreadsheetLibrary ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "vendor/xlsx.full.min.js";
      script.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error("Excel tools did not start."));
      script.onerror = () => reject(new Error("Could not load the Excel tools. Open the app once with internet."));
      document.head.append(script);
    }).catch(error => {
      spreadsheetLibrary = null;
      throw error;
    });
    return spreadsheetLibrary;
  }

  $("import-label").onclick = event => {
    if (ui.state.crewProfile) return;
    event.preventDefault();
    $("crew-settings").open = true;
    $("crew-setup").elements.setup.focus();
    ui.status("Save your crew name first.", true);
  };

  $("file").onchange = async event => {
    const input = event.target;
    const file = input.files[0];
    const planOwner = ui.state.crewProfile?.name;
    if (!file || !planOwner) return;
    $("import-label").classList.add("busy");
    ui.status("Reading the plan…");
    try {
      const xlsx = await loadSpreadsheetLibrary();
      const workbook = xlsx.read(await file.arrayBuffer(), {cellStyles: true, sheetStubs: true});
      const {orders, foundOwner} = core.planOrders(workbook, xlsx, planOwner);
      if (ui.save({...ui.state, plan: orders, file: file.name, planOwner, planImportVersion: core.PLAN_IMPORT_VERSION})) {
        picked = "";
        $("search").value = "";
        ui.renderAll();
        if (!foundOwner) ui.status("\"" + planOwner + "\" was not found in the crew list of this plan.", true);
        else if (!orders.length) ui.status("There are no orders for your crew in this plan.");
        else ui.status("Plan imported: " + orders.length + " orders for your crew.");
      }
    } catch (error) {
      ui.status("Import failed. " + error.message, true);
    } finally {
      input.value = "";
      $("import-label").classList.remove("busy");
    }
  };

  // ---- turbine and orders ----
  function renderPlan() {
    const groups = ui.groupedOrders();
    const search = $("search").value.trim().toLowerCase();
    const matches = [...groups].filter(([wec, orders]) =>
      wec.includes(search) || orders.some(order => order.site.toLowerCase().includes(search)));
    const select = $("turbine");
    select.replaceChildren(new Option(matches.length ? "Select a turbine" : "No turbines found", ""));
    select.disabled = !matches.length;
    for (const [wec, orders] of matches) {
      select.add(new Option([wec, core.siteFor(orders)].filter(Boolean).join(" · ") + " (" + orders.length + ")", wec));
    }
    if (matches.some(([wec]) => wec === picked)) select.value = picked;
    else if (matches.length === 1) select.value = matches[0][0];
    picked = select.value;
    const state = ui.state;
    $("file-info").textContent = ui.hasFilteredPlan()
      ? state.file + " · your orders: " + state.plan.length
      : state.file ? "Import the plan again for the current crew."
        : state.crewProfile ? "Choose the weekly .xlsx plan." : "Save your crew name to import a plan.";
    renderOrders();
  }

  function selectedOrders() {
    const entries = ui.groupedOrders().get(picked) ?? [];
    const selected = new Set([...$("orders").querySelectorAll("input[type=checkbox]:checked")].map(input => input.value));
    return entries.filter(order => selected.has(order.number));
  }

  function matchingVisits(wec, orders) {
    const numbers = new Set(orders.map(order => order.number));
    return ui.currentHistory().filter(entry => entry.type !== "standby" && entry.wec === wec &&
      entry.orders.some(order => numbers.has(order.number)));
  }

  // Allowance: manual override, else the one used before for the same orders, else the crew rates.
  function checkInBase(wec, orders, override) {
    if (override) return core.hoursToMinutes(override);
    const previous = matchingVisits(wec, orders);
    const sameOrders = previous.find(entry => entry.orders.length === orders.length &&
      entry.orders.every(item => orders.some(order => order.number === item.number)));
    return sameOrders?.base ?? core.estimate(orders, ui.state.crewProfile) ??
      previous.find(entry => entry.baseOverride)?.base ?? null;
  }

  function showEstimate() {
    const orders = selectedOrders();
    const override = core.clean($("start").elements.override.value);
    const value = orders.length ? checkInBase(picked, orders, override) : null;
    $("estimate").textContent = !orders.length ? "Select the orders for this check-in."
      : value === null ? "Enter the time allowance in hours below."
        : "Crew time allowance: " + core.duration(value);
    const busy = ui.currentVisit() ? "Check out of the current visit first."
      : ui.currentStandby() ? "End standby before checking in." : "";
    const startButton = $("start").querySelector("button");
    startButton.disabled = Boolean(busy) || !orders.length;
    startButton.textContent = busy || "Check in";
    const preview = $("resume-remaining");
    preview.hidden = true;
    if (value === null || !matchingVisits(picked, orders).length) return;
    const start = ui.nextVisitStart();
    const candidate = {wec: picked, site: core.siteFor(orders), orders, base: value,
      baseOverride: Boolean(override), start, pause: 0, extras: []};
    const group = ui.currentBonus(candidate, start).groups.find(item => item.active);
    if (!group || group.visits.length < 2) return;
    preview.textContent = core.remainingLabel(group.remaining) + " · Previous work: " + core.duration(group.worked);
    preview.hidden = false;
  }

  function renderOrders() {
    const orders = ui.groupedOrders().get(picked) ?? [];
    $("orders").replaceChildren();
    $("start").hidden = !orders.length;
    $("start").elements.override.value = "";
    for (const order of orders) {
      const label = el("label", "", "check order");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = order.number;
      check.checked = true;
      const caption = el("span", core.titleFor(order.task));
      caption.append(el("small", [order.number, order.model, order.site].filter(Boolean).join(" · ")));
      label.append(check, caption);
      const previous = ui.currentHistory().find(visit => visit.type !== "standby" && visit.wec === picked &&
        visit.orders.some(item => item.number === order.number));
      const prior = previous?.orders.find(item => item.number === order.number)?.final;
      const progress = el("label", "Progress at check-in, %", "progress-row");
      const percent = document.createElement("input");
      Object.assign(percent, {type: "number", min: "0", max: "100", step: "1", required: true,
        value: prior < 100 ? String(prior) : "0"});
      percent.inputMode = "numeric";
      percent.dataset.order = order.number;
      check.onchange = () => {
        progress.hidden = !check.checked;
        percent.disabled = !check.checked;
        showEstimate();
      };
      progress.append(percent);
      $("orders").append(label, progress);
    }
    showEstimate();
  }

  $("start").elements.override.oninput = showEstimate;
  $("search").oninput = renderPlan;
  $("turbine").onchange = () => {
    picked = $("turbine").value;
    renderOrders();
  };

  $("manual").onsubmit = event => {
    event.preventDefault();
    const form = event.target;
    const order = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, core.clean(value)]));
    if (!order.site || !order.task) return ui.status("Enter the site and the task.", true);
    const manual = [...ui.state.manual.filter(item => item.number !== order.number), order];
    if (!ui.save({...ui.state, manual})) return;
    picked = order.wec;
    $("search").value = "";
    form.reset();
    form.closest("details").open = false;
    ui.renderAll();
    ui.status("Order added to the plan.");
  };

  $("start").onsubmit = event => {
    event.preventDefault();
    if (ui.currentVisit()) return ui.status("Check out of the current visit first.", true);
    if (ui.currentStandby()) return ui.status("End standby before checking in.", true);
    const selected = selectedOrders();
    if (!selected.length) return;
    const override = core.clean(event.target.elements.override.value);
    const base = checkInBase(picked, selected, override);
    if (base === null) return ui.status("Enter the time allowance in hours, such as 4 or 10.5.", true);
    const progress = new Map([...$("orders").querySelectorAll("[data-order]")]
      .map(input => [input.dataset.order, Number(input.value)]));
    const orders = selected.map(order => ({...order, initial: progress.get(order.number)}));
    const site = core.siteFor(selected) || core.siteFor(ui.groupedOrders().get(picked));
    if (!site) return ui.status("Add an order with a site name for this turbine.", true);
    const active = {site, wec: picked, base, baseOverride: Boolean(override), start: ui.nextVisitStart(),
      orders, pause: 0, extras: []};
    if (ui.state.testMode) Object.assign(active, {test: true, simulatedMinutes: 0});
    if (!ui.save({...ui.state, [ui.visitKey()]: active})) return;
    ui.renderAll();
    ui.tab("visit");
    ui.status(active.test ? "Test check-in saved. Use Fast-forward to simulate work." : "Check-in saved.");
  };

  ui.onRender(() => {
    renderCrew();
    renderPlan();
  });
  T20.plan = {applyCrewLink, refreshEstimate: showEstimate};
})(window.T20 = window.T20 || {});
