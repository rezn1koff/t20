"use strict";
// Log tab (history, CSV, backup, test cleanup) and Bonus tab.
(function (T20) {
  const {core, ui, data} = T20;
  const {$, el} = ui;
  let deletingKey = null;
  let editingKey = null;
  const BACKUP_REMINDER_DAYS = 7;

  function rangeLabel(entry) {
    // Times are wall-clock values (see core.wallNow): show them in UTC so they never shift.
    const start = new Date(entry.start);
    const end = new Date(entry.end);
    const endText = start.toISOString().slice(0, 10) === end.toISOString().slice(0, 10)
      ? end.toLocaleTimeString("en-GB", {hour: "2-digit", minute: "2-digit", timeZone: "UTC"})
      : end.toLocaleString("en-GB", {dateStyle: "short", timeStyle: "short", timeZone: "UTC"});
    return start.toLocaleString("en-GB", {dateStyle: "short", timeStyle: "short", timeZone: "UTC"}) + " – " + endText;
  }

  // Bonus group of `entry` counting only visits that started no later than it (running total).
  function runningGroup(entry, entries) {
    const upTo = entries.filter(item => item.type === "standby" ? item.start < entry.end : item.start <= entry.start);
    return T20.bonus.groups(upTo, [], ui.state.crewProfile).find(group => group.visits.includes(entry)) ?? null;
  }

  // ---- history ----
  function deleteEntry(key) {
    const state = ui.state;
    const entry = state.history.find(item => core.historyKey(item) === key);
    if (!entry) return;
    const next = {...state, history: state.history.filter(item => core.historyKey(item) !== key)};
    // A deleted standby no longer reduces the work time of the visit it happened in.
    if (entry.type === "standby" && entry.wec) {
      const minutes = core.elapsedMinutes(entry.start, entry.end);
      const subtract = visit => {
        if (!visit?.standbyMinutes || visit.type === "standby" || Boolean(visit.test) !== Boolean(entry.test) ||
            visit.wec !== entry.wec || visit.site !== entry.site ||
            visit.start > entry.start || (visit.end !== undefined && visit.end < entry.end)) return visit;
        return {...visit, standbyMinutes: Math.max(0, visit.standbyMinutes - minutes)};
      };
      next.history = next.history.map(subtract);
      const activeKey = entry.test ? "testActive" : "active";
      if (next[activeKey]) next[activeKey] = subtract(next[activeKey]);
    }
    if (!ui.save(next)) return;
    deletingKey = null;
    ui.renderAll();
    ui.status("Log entry deleted.");
  }

  // ---- edit a saved visit (times, break, %) ----
  function saveEdit(key, updated) {
    const state = ui.state;
    if (!state.history.some(item => core.historyKey(item) === key)) return ui.status("This log entry no longer exists.", true);
    const history = state.history.map(item => core.historyKey(item) === key ? updated : item);
    if (!ui.save({...state, history})) return;
    editingKey = null;
    ui.renderAll();
    ui.status("Visit updated. Bonus recalculated.");
  }

  function openEditor(key) {
    editingKey = key;
    deletingKey = null;
    renderHistory();
    const card = [...$("entries").children].find(node => node.dataset.key === key);
    card?.scrollIntoView({block: "start", behavior: "smooth"});
  }

  function entryActions(card, key) {
    const actions = el("div", "", "actions");
    if (deletingKey === key) {
      const confirm = el("div", "", "confirm");
      confirm.append(el("p", "Delete this log entry?"));
      actions.append(ui.button("Cancel", () => { deletingKey = null; renderHistory(); }),
        ui.button("Delete entry", () => deleteEntry(key), "danger"));
      confirm.append(actions);
      card.append(confirm);
      return actions;
    }
    actions.append(ui.button("Delete", () => { deletingKey = key; renderHistory(); }, "small-button danger"));
    card.append(actions);
    return actions;
  }

  function renderHistory() {
    const state = ui.state;
    $("test-cleanup").hidden = !state.testMode;
    $("clear-tests").disabled = !hasTestData();
    if ($("clear-tests").disabled) $("clear-tests-confirm").hidden = true;
    const entries = ui.currentHistory();
    $("export").disabled = !entries.length;
    $("entries").replaceChildren();
    if (!entries.length) {
      $("entries").append(el("p", state.testMode ? "Completed test visits and standby will appear here."
        : "Completed visits and standby will appear here.", "pill"));
    }
    for (const entry of entries) {
      const key = core.historyKey(entry);
      const card = el("article", "", "card");
      card.dataset.key = key;
      if (editingKey === key && entry.type !== "standby") {
        card.classList.add("focus");
        card.append(el("h2", (entry.test ? "Test · " : "") + entry.site + " · " + entry.wec),
          T20.visitEdit.editor(entry, {
            title: "Edit visit",
            editPercent: true,
            saveLabel: "Save changes",
            onCancel: () => { editingKey = null; renderHistory(); },
            onSave: updated => saveEdit(key, updated)
          }));
        $("entries").append(card);
        continue;
      }
      const prefix = entry.test ? "Test · " : "";
      if (entry.type === "standby") {
        card.append(el("h2", prefix + "Standby · " + core.standbyReasons[entry.reason]),
          el("p", rangeLabel(entry), "muted"),
          el("p", "Duration: " + core.duration(core.elapsedMinutes(entry.start, entry.end))));
        if (entry.site) card.append(el("p", entry.site + " · " + entry.wec));
      } else {
        // Same totals as the Bonus tab: all visits on these orders up to and including this one.
        const group = runningGroup(entry, entries);
        const own = core.totals(entry);
        const visits = group ? group.visits.length : 1;
        const worked = group ? group.worked : own.worked;
        const limit = group ? group.limit : own.limit;
        const remaining = group ? group.remaining : own.remaining;
        card.append(el("h2", prefix + entry.site + " · " + entry.wec),
          el("p", rangeLabel(entry), "muted"),
          el("p", [...entry.orders, ...entry.extras].map(order => core.titleFor(order.task) + " " + order.final + "%").join(" · ")),
          el("p", (visits > 1 ? "This visit: " : "Work: ") + core.duration(own.worked) +
            " · Break: " + core.duration(entry.pause) + " · Standby: " + core.duration(entry.standbyMinutes ?? 0)));
        if (visits > 1) card.append(el("p", "All " + visits + " visits on these orders: " + core.duration(worked) + " work"));
        card.append(el("p", "Allowance: " + (limit === null ? "review" : core.duration(limit))),
          el("strong", core.remainingLabel(remaining), remaining !== null && remaining < 0 ? "over" : ""));
      }
      const actions = entryActions(card, key);
      if (entry.type !== "standby" && deletingKey !== key) {
        const edit = ui.button("Edit", () => openEditor(key), "small-button");
        edit.dataset.role = "edit";
        actions.prepend(edit);
        actions.prepend(ui.button("Check-out message", () => {
          ui.showMessage(core.messageFor(entry, true));
          $("message").scrollIntoView({block: "nearest", behavior: "smooth"});
        }, "small-button"));
      }
      $("entries").append(card);
    }
    renderBackupAge();
  }

  $("export").onclick = async () => {
    const entries = ui.currentHistory();
    if (!entries.length) return;
    const name = (ui.state.testMode ? "T20-test-log-" : "T20-work-log-") + new Date().toISOString().slice(0, 10) + ".csv";
    await ui.saveFile(name, "text/csv", core.historyCsv(entries, ui.state.testMode));
  };

  // ---- test data ----
  function hasTestData() {
    const state = ui.state;
    return Boolean(state.testActive || state.testStandby || state.testHourActive ||
      state.history.some(entry => entry.test) || state.hourEntries.some(entry => entry.test));
  }

  $("clear-tests").onclick = () => {
    if (!ui.state.testMode || !hasTestData()) return;
    $("clear-tests-confirm").hidden = false;
  };
  $("cancel-clear-tests").onclick = () => { $("clear-tests-confirm").hidden = true; };
  $("confirm-clear-tests").onclick = () => {
    const state = ui.state;
    if (!state.testMode) return;
    const next = {...state, history: state.history.filter(entry => !entry.test),
      hourEntries: state.hourEntries.filter(entry => !entry.test),
      testActive: null, testStandby: null, testHourActive: null};
    if (!ui.save(next)) return;
    $("clear-tests-confirm").hidden = true;
    ui.renderAll();
    ui.status("Test data cleared.");
  };

  // ---- backup ----
  function backupReport(message, error = false) {
    $("backup-status").textContent = message;
    $("backup-status").hidden = !message;
    $("backup-status").toggleAttribute("data-error", error);
  }

  function hasRealData() {
    const state = ui.state;
    return state.history.some(entry => !entry.test) || state.hourEntries.some(entry => !entry.test);
  }

  function renderBackupAge() {
    const last = ui.readMeta().lastBackup;
    const node = $("backup-age");
    if (!last) {
      node.textContent = hasRealData() ? "No backup saved from this phone yet." : "";
    } else {
      const days = Math.floor((Date.now() - last) / 86400000);
      node.textContent = "Last backup: " + new Date(last).toLocaleDateString("en-GB") +
        (days >= 1 ? " (" + days + (days === 1 ? " day" : " days") + " ago)" : " (today)");
    }
    const overdue = hasRealData() && (!last || Date.now() - last > BACKUP_REMINDER_DAYS * 86400000);
    node.classList.toggle("warning", overdue);
    $("log-dot")?.toggleAttribute("hidden", !overdue);
  }

  $("backup-export").onclick = async () => {
    try {
      const text = data.exportBackup(ui.state);
      const name = "T20-backup-" + new Date().toISOString().slice(0, 10) + ".json";
      const result = await ui.saveFile(name, "application/json", text);
      if (result === "cancelled") return backupReport("Backup not saved.");
      ui.writeMeta({lastBackup: Date.now()});
      backupReport(result === "shared" ? "Backup created. Make sure you saved or sent it." : "Backup downloaded.");
      renderBackupAge();
    } catch (error) {
      backupReport("Could not create a backup. " + error.message, true);
    }
  };

  $("backup-import").onchange = async event => {
    const input = event.target;
    const file = input.files[0];
    if (!file) return;
    try {
      const next = data.importBackup(ui.state, await file.text());
      if (!ui.save(next)) return backupReport("Could not save the backup on this phone. Your data was kept.", true);
      ui.renderAll();
      backupReport("Backup restored. Existing records were kept and missing ones were added.");
    } catch (error) {
      backupReport(error.message, true);
    } finally {
      input.value = "";
    }
  };

  // ---- bonus ----
  function renderBonus() {
    const container = $("bonus-entries");
    container.replaceChildren();
    const active = ui.currentVisit();
    const end = active ? core.visitTime(active) : undefined;
    const groups = ui.currentBonus(active, end, active ? ui.runningStandbyMinutes(end) : 0);
    if (!groups.length) container.append(el("p", "Check-ins and check-outs will appear here.", "pill"));
    for (const group of groups) {
      const card = el("article", "", "card" + (group.active ? " focus" : ""));
      const visits = group.visits.length;
      card.append(el("h2", [group.site, group.wec].filter(Boolean).join(" · ")),
        el("p", (group.active ? "Active visit" : "Completed") + (visits > 1 ? " · " + visits + " visits" : ""), "muted"),
        el("p", [...group.orders.values()].map(order => core.titleFor(order.task) + " (" + order.number + ")").join(" · ")),
        el("strong", core.remainingLabel(group.remaining), group.remaining !== null && group.remaining < 0 ? "over" : ""),
        el("p", "Work: " + core.duration(group.worked) + " · Extra work: " + core.duration(group.extras) +
          (group.base === null ? "" : " · Base allowance: " + core.duration(group.base))));
      // Each saved visit of the group, with Edit to fix its times.
      const list = el("ul", "", "plain-list bonus-visits");
      for (const visit of [...group.visits].sort((a, b) => a.start - b.start)) {
        const item = el("li", (visit.active ? "Now: " + new Date(visit.start).toLocaleString("en-GB",
          {dateStyle: "short", timeStyle: "short", timeZone: "UTC"}) + " – running" : rangeLabel(visit)));
        if (!visit.active) {
          const edit = ui.button("Edit", () => {
            ui.tab("history");
            openEditor(core.historyKey(visit));
          }, "small-button");
          edit.dataset.role = "edit";
          item.append(edit);
        }
        list.append(item);
      }
      card.append(list);
      container.append(card);
    }
  }

  ui.onRender(() => {
    renderHistory();
    renderBonus();
  });
  ui.onTab("history", () => {
    deletingKey = null;
    editingKey = null;
    renderHistory();
  });
  ui.onTab("bonus", renderBonus);
})(window.T20 = window.T20 || {});
