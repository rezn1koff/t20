"use strict";
// Hours tab: daily diary in 15-minute slots, copy the day as text.
(function (T20) {
  const {core, ui, hoursCore: H} = T20;
  const {$, el} = ui;
  const form = $("hours-form");
  const fields = form.elements;
  let editingId = null;
  let deletingId = null;
  let renderedMode;

  const clock = () => {
    const running = ui.currentVisit() ?? ui.currentStandby();
    return running ? core.visitTime(running) : Date.now();
  };
  const selectedDay = () => $("hours-day").value;
  const currentItem = () => H.byValue.get(fields.activity.value);

  // ---- form options ----
  function populateStatic() {
    const groups = new Map();
    for (const item of H.catalog) {
      const option = new Option(item.label, item.value);
      if (!item.group) {
        fields.activity.add(option);
        continue;
      }
      if (!groups.has(item.group)) {
        const group = el("optgroup");
        group.label = item.group;
        groups.set(item.group, group);
        fields.activity.append(group);
      }
      groups.get(item.group).append(option);
    }
    for (const select of [fields.start, fields.end]) {
      for (const time of H.timeOptions) select.add(new Option(time, time));
    }
  }

  // Turbines typed by hand earlier, newest first: WEC → model.
  function savedTurbines() {
    const saved = new Map();
    const entries = ui.currentHourEntries().filter(entry => entry.customTurbine && entry.wec)
      .sort((first, second) => second.start - first.start);
    for (const entry of entries) {
      if (!saved.has(entry.wec)) saved.set(entry.wec, entry.turbineModel ?? entry.turbineType ?? "");
    }
    return saved;
  }

  function formWec() {
    return fields.turbine.value === "custom" ? core.clean(fields.wec.value) : fields.turbine.value;
  }

  function showCustomWec() {
    const custom = fields.turbine.value === "custom";
    $("hours-custom-wec").hidden = !custom;
    fields.wec.disabled = !custom;
    fields.wec.required = custom;
  }

  function populateTurbines(preferred) {
    const previous = fields.turbine.value;
    const number = preferred ?? formWec();
    const plan = ui.groupedOrders();
    const custom = savedTurbines();
    const select = fields.turbine;
    select.replaceChildren(new Option("No turbine", ""));
    if (plan.size) {
      const group = el("optgroup");
      group.label = "From the plan";
      for (const [wec, orders] of plan) group.append(new Option([wec, core.siteFor(orders)].filter(Boolean).join(" · "), wec));
      select.append(group);
    }
    const saved = [...custom].filter(([wec]) => !plan.has(wec));
    if (saved.length) {
      const group = el("optgroup");
      group.label = "Used before";
      for (const [wec, model] of saved) group.append(new Option([wec, model].filter(Boolean).join(" · "), wec));
      select.append(group);
    }
    select.add(new Option("Another turbine…", "custom"));
    if ((preferred === undefined && previous === "custom") || (number && !plan.has(number) && !custom.has(number))) {
      select.value = "custom";
      fields.wec.value = number;
    } else {
      select.value = number;
      fields.wec.value = "";
    }
    showCustomWec();
  }

  function knownOrders() {
    return [
      ...[...ui.groupedOrders().values()].flat(),
      ...(ui.currentVisit()?.orders ?? []),
      ...ui.currentHistory().flatMap(entry => entry.orders ?? [])
    ];
  }

  // Plan orders on the chosen turbine that fit the chosen maintenance activity.
  function matchingPlanOrders() {
    const item = currentItem();
    const wec = formWec();
    if (!wec || !item?.maintenanceType) return [];
    const matches = (ui.groupedOrders().get(wec) ?? []).filter(order =>
      core.clean(order.site).toLowerCase() !== "extra work" && H.maintenanceKindOf(order.task) === item.maintenanceType);
    if (item.maintenanceType !== "main") return matches;
    const isFT = order => /\bFT[ -]+ENERCON\b/i.test(order.task);
    const standard = matches.filter(order => !isFT(order));
    if (item.value !== "ft-main-maintenance") return standard;
    const named = matches.filter(isFT);
    return named.length ? named : standard;
  }

  function updateOrderChoices(fill = false) {
    const {order} = fields;
    const matches = matchingPlanOrders();
    if (order.dataset.planOrder === order.value && !matches.some(candidate => candidate.number === order.value)) {
      order.value = "";
      delete order.dataset.planOrder;
    }
    if (fill && !order.value && matches.length === 1) {
      order.value = matches[0].number;
      order.dataset.planOrder = order.value;
    }
    order.placeholder = fields.activity.value === "extra" ? "Waiting order" : "";
    const choice = $("hours-order-choice");
    choice.replaceChildren(new Option("Select a matching order", ""));
    for (const candidate of matches) choice.add(new Option(candidate.number + " · " + core.titleFor(candidate.task), candidate.number));
    choice.value = matches.some(candidate => candidate.number === order.value) ? order.value : "";
    choice.disabled = matches.length < 2;
    $("hours-order-options").hidden = choice.disabled;
  }

  function suggestModel() {
    const {order, model} = fields;
    const number = core.clean(order.value);
    const known = knownOrders();
    let wec = formWec();
    if (!wec && number) {
      const turbines = new Set(known.filter(item => item.number === number).map(item => item.wec));
      if (turbines.size === 1) {
        wec = [...turbines][0];
        populateTurbines(wec);
      }
    }
    if (model.value && model.value !== model.dataset.suggested) return;
    const matches = wec ? known.filter(item => item.wec === wec) : [];
    const exact = number ? matches.filter(item => item.number === number) : [];
    const models = new Set((exact.length ? exact : matches).map(item => item.model).filter(Boolean));
    model.value = models.size === 1 ? [...models][0] : savedTurbines().get(wec) ?? "";
    model.dataset.suggested = model.value;
  }

  function turbineChanged() {
    fields.wec.value = "";
    fields.model.value = "";
    delete fields.model.dataset.suggested;
    showCustomWec();
    if (fields.turbine.value === "custom") {
      updateOrderChoices(true);
      fields.wec.focus();
      return;
    }
    if (fields.turbine.value) {
      const number = core.clean(fields.order.value);
      const candidates = number ? knownOrders().filter(item => item.number === number) : [];
      if (candidates.length && !candidates.some(item => item.wec === fields.turbine.value)) fields.order.value = "";
    }
    updateOrderChoices(true);
    if (fields.turbine.value) suggestModel();
  }

  function showActivityFields() {
    const extra = currentItem()?.type === "extra";
    fields.claimed.disabled = !extra;
    $("hours-claimed-field").hidden = !extra;
  }

  function showOvernight() {
    const {start, end} = fields;
    $("hours-overnight").hidden = !start.value || !end.value || end.value >= start.value;
  }

  // After picking a start, propose an end 15 min later (30 min for a break) until the user sets one.
  function suggestEnd() {
    const {start, end} = fields;
    if (!start.value || (end.value && !end.dataset.autoSuggested)) return;
    const {start: startTime} = H.period(selectedDay(), start.value, "");
    const minutes = fields.activity.value === "break" ? core.BREAK_MINUTES : 15;
    if (Number.isFinite(startTime)) {
      end.value = H.timeLabel(startTime + minutes * 60000);
      end.dataset.autoSuggested = "true";
    }
    showOvernight();
  }

  // ---- read and save ----
  function readFields() {
    const wec = formWec();
    if (fields.turbine.value === "custom" && !/^\d+$/.test(wec)) {
      ui.status("Enter the WEC number of the turbine.", true);
      return null;
    }
    const item = currentItem();
    if (!item) {
      ui.status("Choose an activity.", true);
      return null;
    }
    const {type, maintenanceType} = item;
    const claimedHours = type === "extra" ? core.clean(fields.claimed.value) : "";
    const claimedMinutes = claimedHours ? core.hoursToMinutes(claimedHours) : null;
    if (claimedHours && claimedMinutes === null) {
      ui.status("Enter claimed time in hours, for example 1.5.", true);
      return null;
    }
    const turbineModel = core.clean(fields.model.value);
    const turbineType = H.turbineType(turbineModel);
    if (maintenanceType === "main" && !turbineType) {
      ui.status("Enter the turbine model, such as E-82 E2.", true);
      return null;
    }
    return {
      type, wec, order: core.clean(fields.order.value), note: core.clean(fields.note.value), gridActivity: item.value,
      claimedMinutes, test: Boolean(ui.state.testMode),
      ...(maintenanceType ? {maintenanceType} : {}),
      ...(turbineModel ? {turbineModel} : {}),
      ...(turbineType ? {turbineType} : {}),
      ...(wec && (fields.turbine.value === "custom" || savedTurbines().has(wec)) ? {customTurbine: true} : {})
    };
  }

  function fillForm(entry) {
    form.reset();
    delete fields.end.dataset.autoSuggested;
    delete fields.model.dataset.suggested;
    delete fields.order.dataset.planOrder;
    populateTurbines(entry?.wec ?? "");
    if (entry) {
      const order = knownOrders().find(item => item.number === entry.order && (!entry.wec || entry.wec === item.wec));
      fields.activity.value = H.entryActivity(entry, order)?.value ?? "";
      fields.start.value = H.timeLabel(entry.start);
      fields.end.value = H.timeLabel(entry.end);
      fields.order.value = entry.order;
      if (matchingPlanOrders().some(candidate => candidate.number === entry.order)) fields.order.dataset.planOrder = entry.order;
      fields.note.value = entry.note;
      fields.claimed.value = entry.claimedMinutes ? String(Number((entry.claimedMinutes / 60).toFixed(4))) : "";
      fields.model.value = entry.turbineModel ?? entry.turbineType ?? "";
    }
    showActivityFields();
    updateOrderChoices();
    showOvernight();
  }

  function validEntry(entry, excludeId) {
    if (!Number.isFinite(entry.start) || !Number.isFinite(entry.end) || entry.end <= entry.start) {
      ui.status("End must be after start.", true);
      return false;
    }
    if (ui.currentHourEntries().some(item => item.id !== excludeId && H.overlaps(item, entry))) {
      ui.status("This time overlaps another entry.", true);
      return false;
    }
    return true;
  }

  function newId() {
    return globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + Math.random().toString(36).slice(2);
  }

  form.onsubmit = event => {
    event.preventDefault();
    if (fields.turbine.value !== "custom") suggestModel();
    updateOrderChoices(true);
    const values = readFields();
    if (!values) return;
    const editing = ui.currentHourEntries().find(entry => entry.id === editingId);
    const day = selectedDay();
    const from = fields.start.value;
    const until = fields.end.value;
    const span = H.period(day, from, until);
    // Keep exact old times (e.g. not on the 15-min grid) when an edit does not touch them.
    const unchangedTimes = editing && day === H.dateKey(editing.start) &&
      from === H.timeLabel(editing.start) && until === H.timeLabel(editing.end);
    const entry = {
      ...values, id: editing?.id ?? newId(),
      start: unchangedTimes ? editing.start : span.start,
      end: unchangedTimes ? editing.end : span.end,
      ...(values.maintenanceType === "main" && editing?.unpaidMinutes !== undefined ? {unpaidMinutes: editing.unpaidMinutes} : {})
    };
    if (!validEntry(entry, editing?.id)) return;
    const state = ui.state;
    if (!ui.save({...state, hourEntries: [...state.hourEntries.filter(item => item.id !== entry.id), entry]})) return;
    editingId = null;
    fillForm(null);
    // Continue the day: the next period starts where this one ended.
    if (!editing && H.dateKey(entry.end) === day) {
      fields.start.value = H.timeLabel(entry.end);
      suggestEnd();
    }
    ui.renderAll();
    ui.status(editing ? "Entry updated." : "Period added.");
  };

  $("hours-cancel").onclick = () => {
    editingId = null;
    fillForm(null);
    renderHours();
  };

  // ---- list ----
  function dayEntries() {
    const from = H.dayStart(selectedDay());
    const to = H.nextDay(from);
    return ui.currentHourEntries().filter(entry => entry.start < to && from < entry.end).sort(H.sortByTime);
  }

  function knownOrderIndex() {
    const index = new Map([...ui.groupedOrders().values()].flat().map(order => [order.number, order]));
    for (const visit of ui.currentHistory()) {
      for (const order of visit.orders ?? []) if (!index.has(order.number)) index.set(order.number, order);
    }
    return index;
  }

  function canSwap(first, second) {
    if (!first || !second) return false;
    const from = H.dayStart(selectedDay());
    return first.start >= from && second.end <= H.nextDay(from) && first.end <= second.start &&
      [first.start, first.end, second.start, second.end].every(H.onGrid);
  }

  // Swaps two neighbouring periods, keeping the gap between them.
  function moveEntry(id, offset) {
    const entries = dayEntries();
    const index = entries.findIndex(entry => entry.id === id);
    const first = entries[Math.min(index, index + offset)];
    const second = entries[Math.max(index, index + offset)];
    if (index < 0 || !canSwap(first, second)) return;
    const secondEnd = first.start + second.end - second.start;
    const firstStart = secondEnd + second.start - first.end;
    const replacements = new Map([
      [first.id, {...first, start: firstStart, end: second.end}],
      [second.id, {...second, start: first.start, end: secondEnd}]
    ]);
    const state = ui.state;
    if (!ui.save({...state, hourEntries: state.hourEntries.map(entry => replacements.get(entry.id) ?? entry)})) return;
    if (replacements.has(editingId)) fillForm(replacements.get(editingId));
    ui.renderAll();
  }

  function deleteEntry(id) {
    const state = ui.state;
    if (!ui.save({...state, hourEntries: state.hourEntries.filter(entry => entry.id !== id)})) return;
    deletingId = null;
    if (editingId === id) {
      editingId = null;
      fillForm(null);
    }
    ui.renderAll();
    ui.status("Entry deleted.");
  }

  function rowActions(record, row, entries) {
    const actions = el("div", "", "actions");
    if (deletingId === row.id) {
      const confirm = el("div", "", "confirm");
      confirm.append(el("p", "Delete this entry?"));
      actions.append(ui.button("Cancel", () => { deletingId = null; renderHours(); }),
        ui.button("Delete", () => deleteEntry(row.id), "danger"));
      confirm.append(actions);
      record.append(confirm);
      return;
    }
    const index = entries.findIndex(entry => entry.id === row.id);
    if (index < 0) return;
    const entry = entries[index];
    const earlier = ui.button("↑", () => moveEntry(row.id, -1), "small-button");
    const later = ui.button("↓", () => moveEntry(row.id, 1), "small-button");
    earlier.disabled = !canSwap(entries[index - 1], entry);
    later.disabled = !canSwap(entry, entries[index + 1]);
    earlier.setAttribute("aria-label", "Move earlier");
    later.setAttribute("aria-label", "Move later");
    actions.append(
      ui.button("Edit", () => {
        deletingId = null;
        editingId = entry.id;
        $("hours-day").value = H.dateKey(entry.start);
        fillForm(entry);
        renderHours();
        form.scrollIntoView({block: "start", behavior: "smooth"});
      }, "small-button"),
      earlier, later,
      ui.button("Delete", () => { deletingId = row.id; renderHours(); }, "small-button danger"));
    record.append(actions);
  }

  function renderHours() {
    const mode = Boolean(ui.state.testMode);
    if (renderedMode !== mode || !selectedDay()) {
      $("hours-day").value = H.dateKey(clock());
      editingId = null;
      deletingId = null;
      fillForm(null);
      renderedMode = mode;
    }
    const editing = Boolean(editingId);
    $("hours-form-title").textContent = editing ? "Edit entry" : "Log time";
    $("hours-submit").textContent = editing ? "Save changes" : "Add period";
    $("hours-cancel").hidden = !editing;
    populateTurbines();
    updateOrderChoices();
    showOvernight();
    $("hours-test-note").hidden = !mode;
    const day = new Date(selectedDay() + "T12:00");
    $("hours-day-heading").textContent = Number.isFinite(day.getTime())
      ? day.toLocaleDateString("en-GB", {weekday: "long", day: "numeric", month: "long"}) : "Select a date";
    const rows = H.dayReport(selectedDay(), ui.currentHourEntries(), knownOrderIndex()) ?? [];
    const host = $("hours-entries");
    host.replaceChildren();
    $("hours-copy-text").disabled = !rows.length;
    $("hours-message").hidden = true;
    if (!rows.some(row => row.id === deletingId)) deletingId = null;
    if (!rows.length) {
      $("hours-summary").textContent = "No hours logged for this day.";
      return;
    }
    let logged = 0;
    let breaks = 0;
    const entries = dayEntries();
    for (const row of rows) {
      if (row.type === "break") breaks += row.end - row.start;
      else logged += row.end - row.start;
      const record = el("div", "", "hours-row" + (row.id === editingId ? " editing" : ""));
      record.append(el("p", H.line(row), "hours-line"));
      rowActions(record, row, entries);
      host.append(record);
    }
    const parts = [core.duration(core.elapsedMinutes(0, logged)) + " logged excluding breaks"];
    if (breaks) parts.push(core.duration(core.elapsedMinutes(0, breaks)) + " breaks");
    $("hours-summary").textContent = parts.join(" · ");
  }

  function selectDay(time) {
    $("hours-day").value = H.dateKey(Number.isFinite(time) ? time : clock());
    editingId = null;
    deletingId = null;
    fillForm(null);
    renderHours();
  }

  function moveDay(offset) {
    const date = new Date(selectedDay() + "T12:00");
    date.setDate(date.getDate() + offset);
    selectDay(date.getTime());
  }

  populateStatic();
  fields.activity.onchange = () => {
    showActivityFields();
    updateOrderChoices(true);
    suggestModel();
    suggestEnd();
  };
  fields.start.onchange = suggestEnd;
  fields.end.onchange = () => {
    delete fields.end.dataset.autoSuggested;
    showOvernight();
  };
  fields.turbine.onchange = turbineChanged;
  fields.order.oninput = () => { delete fields.order.dataset.planOrder; };
  fields.order.onchange = () => {
    suggestModel();
    updateOrderChoices();
  };
  $("hours-order-choice").onchange = () => {
    const selected = $("hours-order-choice").value;
    if (!selected) return;
    fields.order.value = selected;
    fields.order.dataset.planOrder = selected;
    suggestModel();
  };
  fields.wec.onchange = () => {
    updateOrderChoices(true);
    suggestModel();
  };
  fields.model.oninput = () => { delete fields.model.dataset.suggested; };
  $("hours-day").onchange = () => selectDay(new Date(selectedDay() + "T12:00").getTime());
  $("hours-prev-day").onclick = () => moveDay(-1);
  $("hours-next-day").onclick = () => moveDay(1);
  $("hours-today").onclick = () => selectDay(clock());
  $("hours-copy-text").onclick = () => {
    const rows = H.dayReport(selectedDay(), ui.currentHourEntries(), knownOrderIndex()) ?? [];
    if (!rows.length) return ui.status("There are no hours to copy for this day.", true);
    ui.copyText(H.dayText(selectedDay(), rows, ui.state.testMode), $("hours-message"), "Day copied.");
  };

  ui.onRender(renderHours);
})(window.T20 = window.T20 || {});
