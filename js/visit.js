"use strict";
// Work tab: running visit, break, standby, extra work, check-out, test-mode fast-forward.
(function (T20) {
  const {core, ui} = T20;
  const {$, el} = ui;
  let extraIndex = null;
  let breakEdited = false;
  let liveTimer;

  function showTotals() {
    const visit = ui.currentVisit();
    if (!visit) return;
    const time = core.visitTime(visit);
    const standby = ui.runningStandbyMinutes(time);
    const value = core.totals(visit, time, standby);
    const group = ui.currentBonus(visit, time, standby).find(item => item.active);
    const spentOnStandby = (visit.standbyMinutes ?? 0) + standby;
    const remaining = group ? group.remaining : value.remaining;
    const worked = group ? group.worked : value.worked;
    const limit = group ? group.limit : value.limit;
    const strong = el("strong", core.remainingLabel(remaining), remaining !== null && remaining < 0 ? "over" : "");
    $("result").replaceChildren(strong,
      el("p", (limit === null ? "" : "Allowance: " + core.duration(limit) + " · ") +
        "Work: " + core.duration(worked) + " · Break: " + core.duration(visit.pause) +
        " · Standby: " + core.duration(spentOnStandby)));
    if (group && group.visits.length > 1) $("result").append(el("p", "Includes previous visits on these orders.", "muted small"));
  }

  // Refresh the remaining time every 30 s while the Work tab is open.
  function startLiveTotals() {
    clearInterval(liveTimer);
    liveTimer = setInterval(() => {
      if (ui.selectedTab === "visit" && !document.hidden && ui.currentVisit() && !ui.currentVisit().test) showTotals();
    }, 30000);
  }

  $("remaining").onclick = showTotals;

  // ---- break ----
  $("pause").elements.taken.onchange = () => { breakEdited = true; };

  function readPause(visit) {
    if (!$("pause").elements.taken.checked) return 0;
    return !breakEdited && visit.pause ? visit.pause : core.BREAK_MINUTES;
  }

  function pauseFits(visit, minutes, time) {
    return minutes === 0 || minutes + (visit.standbyMinutes ?? 0) + ui.runningStandbyMinutes(time) <=
      core.elapsedMinutes(visit.start, time);
  }

  $("pause").onsubmit = event => {
    event.preventDefault();
    const visit = ui.currentVisit();
    if (!visit) return;
    const pause = readPause(visit);
    if (!pauseFits(visit, pause, core.visitTime(visit))) {
      return ui.status("A break needs at least 30 minutes on the visit outside standby.", true);
    }
    if (ui.save({...ui.state, [ui.visitKey()]: {...visit, pause}})) {
      breakEdited = false;
      renderBreakNote();
      showTotals();
      ui.status(pause ? "Break saved." : "Break removed.");
    }
  };

  function renderBreakNote() {
    const minutes = ui.currentVisit()?.pause;
    $("break-note").textContent = minutes && minutes !== core.BREAK_MINUTES
      ? "Previously saved break: " + core.duration(minutes) : "";
    $("break-note").hidden = !$("break-note").textContent;
  }

  // ---- extra work ----
  $("extra").onsubmit = event => {
    event.preventDefault();
    const visit = ui.currentVisit();
    if (!visit) return;
    const form = event.target;
    const minutes = core.hoursToMinutes(form.elements.hours.value);
    const task = core.clean(form.elements.task.value);
    if (!task || !minutes) return ui.status("Enter the task and the claimed hours, such as 2.", true);
    const extra = {task, number: core.clean(form.elements.number.value), minutes};
    const extras = visit.extras.slice();
    if (extraIndex === null) extras.push(extra);
    else extras[extraIndex] = extra;
    if (!ui.save({...ui.state, [ui.visitKey()]: {...visit, extras}})) return;
    resetExtra();
    renderExtras();
    showTotals();
    ui.status("Extra work saved.");
  };

  function resetExtra() {
    extraIndex = null;
    $("extra").reset();
    $("extra").querySelector("button").textContent = "Add extra work";
  }

  function renderExtras() {
    const visit = ui.currentVisit();
    $("extras").replaceChildren();
    visit.extras.forEach((extra, index) => {
      const item = el("li", extra.task + (extra.number ? " (" + extra.number + ")" : "") + " · " + core.duration(extra.minutes));
      item.append(ui.button("Edit", () => {
        extraIndex = index;
        const form = $("extra");
        form.elements.task.value = extra.task;
        form.elements.number.value = extra.number;
        form.elements.hours.value = String(extra.minutes / 60);
        form.querySelector("button").textContent = "Save changes";
        form.elements.task.focus();
      }, "small-button"));
      $("extras").append(item);
    });
    renderProgress();
  }

  function renderProgress() {
    const old = new Map([...$("progress").querySelectorAll("input")].map(input => [input.dataset.key, input.value]));
    $("progress").replaceChildren();
    const visit = ui.currentVisit();
    [...visit.orders, ...visit.extras].forEach((order, index) => {
      const label = el("label", core.titleFor(order.task) + (order.number ? " (" + order.number + ")" : ""), "progress-row");
      const input = document.createElement("input");
      Object.assign(input, {type: "number", min: String(order.initial ?? 0), max: "100", step: "1", required: true});
      input.inputMode = "numeric";
      input.dataset.key = index + ":" + order.number;
      input.value = old.get(input.dataset.key) ?? "100";
      label.append(input);
      $("progress").append(label);
    });
  }

  // ---- check-out ----
  $("finish").onsubmit = event => {
    event.preventDefault();
    const active = ui.currentVisit();
    if (!active || !$("checkout-confirm").hidden) return;
    if (ui.currentStandby()) return ui.status("End standby before checking out.", true);
    const pause = readPause(active);
    const end = core.visitTime(active);
    if (!pauseFits(active, pause, end)) {
      return ui.status("A break needs at least 30 minutes on the visit outside standby. Untick the break or keep working.", true);
    }
    const percentages = [...$("progress").querySelectorAll("input")].map(input => Number(input.value));
    const orders = active.orders.map((order, index) => ({...order, final: percentages[index]}));
    const extras = active.extras.map((order, index) => ({...order, final: percentages[orders.length + index]}));
    showCheckoutConfirm({...active, pause, end, orders, extras});
  };

  // "Is everything correct?" step: times can still be changed (e.g. a forgotten check-out).
  function showCheckoutConfirm(draft) {
    const box = $("checkout-confirm");
    $("finish-submit").hidden = true;
    box.hidden = false;
    box.replaceChildren(T20.visitEdit.editor(draft, {
      title: "Is everything correct?",
      question: "Change the time if you checked out later than you left the turbine.",
      saveLabel: "Yes, save check-out",
      onCancel: hideCheckoutConfirm,
      onSave: visit => {
        if (!ui.currentVisit()) {
          hideCheckoutConfirm();
          return ui.status("This visit is already closed.", true);
        }
        const state = ui.state;
        if (!ui.save({...state, [ui.visitKey()]: null, history: [visit, ...state.history]})) return;
        hideCheckoutConfirm();
        ui.renderAll();
        ui.tab("history");
        ui.showMessage(core.messageFor(visit, true));
        ui.status(visit.test ? "Test check-out saved." : "Check-out saved. Copy the message below.");
      }
    }));
    box.scrollIntoView({block: "nearest", behavior: "smooth"});
  }

  function hideCheckoutConfirm() {
    $("checkout-confirm").hidden = true;
    $("checkout-confirm").replaceChildren();
    $("finish-submit").hidden = false;
  }

  // ---- standby ----
  function renderStandby() {
    const standby = ui.currentStandby();
    const visit = ui.currentVisit();
    const form = $("standby");
    form.elements.reason.disabled = Boolean(standby);
    if (standby) form.elements.reason.value = standby.reason;
    $("standby-action").textContent = standby ? "End standby" : "Start standby";
    $("standby-action").classList.toggle("primary", Boolean(standby));
    const detail = $("standby-status");
    detail.textContent = standby ? "Running since " + new Date(standby.start).toLocaleString("en-GB",
      {dateStyle: "short", timeStyle: "short", timeZone: "UTC"}) + (standby.site ? " · " + standby.site + " · " + standby.wec : "") : "";
    detail.hidden = !standby;
    const simulate = $("simulate-standby");
    simulate.hidden = !standby?.test || Boolean(visit);
    if (!simulate.hidden) $("standby-simulated-time").textContent = "Simulated standby: " + core.duration(standby.simulatedMinutes);
    $("finish-submit").disabled = Boolean(standby);
  }

  $("standby").onsubmit = event => {
    event.preventDefault();
    const visit = ui.currentVisit();
    const standby = ui.currentStandby();
    const key = ui.standbyKey();
    const state = ui.state;
    if (standby) {
      const end = core.visitTime(visit ?? standby);
      const next = {...state, [key]: null, history: [{...standby, end}, ...state.history]};
      if (visit) {
        next[ui.visitKey()] = {...visit, standbyMinutes: (visit.standbyMinutes ?? 0) + core.elapsedMinutes(standby.start, end)};
      }
      if (!ui.save(next)) return;
      ui.status("Standby saved to the log.");
    } else {
      const reason = event.target.elements.reason.value;
      if (!Object.hasOwn(core.standbyReasons, reason)) return ui.status("Choose a standby reason.", true);
      const active = {type: "standby", reason, start: visit ? core.visitTime(visit) : ui.nextVisitStart(),
        site: visit?.site ?? "", wec: visit?.wec ?? ""};
      if (state.testMode) Object.assign(active, {test: true, simulatedMinutes: 0});
      if (!ui.save({...state, [key]: active})) return;
      $("simulate-standby").reset();
      ui.status("Standby started.");
    }
    ui.renderAll();
  };

  // ---- test mode clock ----
  function fastForward(event, key) {
    event.preventDefault();
    const active = ui.state[key];
    if (!active?.test) return;
    const extraMinutes = Number(event.target.elements.minutes.value);
    const simulatedMinutes = active.simulatedMinutes + extraMinutes;
    const updated = {...active, simulatedMinutes};
    if (!Number.isSafeInteger(simulatedMinutes) || extraMinutes < 1 ||
        !Number.isFinite(new Date(core.visitTime(updated)).getTime())) {
      return ui.status("Enter a valid number of minutes.", true);
    }
    if (!ui.save({...ui.state, [key]: updated})) return;
    ui.renderAll();
  }

  $("simulate").onsubmit = event => fastForward(event, ui.visitKey());
  $("simulate-standby").onsubmit = event => {
    if (!ui.currentVisit()) fastForward(event, ui.standbyKey());
    else event.preventDefault();
  };

  function renderVisit() {
    const active = ui.currentVisit();
    $("active").hidden = !active;
    $("active-details").hidden = !active;
    $("empty-visit").hidden = Boolean(active);
    $("visit-dot").hidden = !active && !ui.currentStandby();
    $("result").replaceChildren();
    hideCheckoutConfirm();
    if (!active) {
      $("progress").replaceChildren();
      resetExtra();
      renderStandby();
      return;
    }
    $("visit-name").textContent = active.site + " · " + active.wec;
    $("visit-start").textContent = (active.test ? "Test visit · started " : "Checked in ") +
      new Date(active.start).toLocaleString("en-GB", {dateStyle: "short", timeStyle: "short", timeZone: "UTC"});
    $("simulate").hidden = !active.test;
    if (active.test) $("simulated-time").textContent = "Simulated time: " + core.duration(active.simulatedMinutes);
    $("pause").elements.taken.checked = active.pause > 0;
    breakEdited = false;
    renderBreakNote();
    if (extraIndex === null) resetExtra();
    renderExtras();
    renderStandby();
    showTotals();
  }

  ui.onRender(renderVisit);
  ui.onTab("visit", () => {
    showTotals();
    startLiveTotals();
  });
})(window.T20 = window.T20 || {});
