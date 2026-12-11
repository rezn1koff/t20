"use strict";
// Shared visit editor: check-in/check-out date and time, break, progress %.
// Used by the check-out confirmation (Work tab) and by "Edit" on saved visits (Log and Bonus tabs).
(function (T20) {
  const {core, ui} = T20;
  const {el} = ui;

  const pad = number => String(number).padStart(2, "0");

  // Milliseconds → value of <input type="datetime-local"> in local time.
  function toInput(ms) {
    const date = new Date(ms);
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
      "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function fromInput(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || "");
    if (!match) return NaN;
    const [, y, m, d, h, min] = match.map(Number);
    return new Date(y, m - 1, d, h, min).getTime();
  }

  function timeField(label, ms, name) {
    const wrap = el("label", label);
    const input = document.createElement("input");
    Object.assign(input, {type: "datetime-local", name, required: true, value: toInput(ms)});
    input.dataset.original = String(ms);
    wrap.append(input);
    return [wrap, input];
  }

  // Keeps the exact saved time (with seconds) when the field was not changed.
  function readTime(input) {
    return input.value === toInput(Number(input.dataset.original)) ? Number(input.dataset.original) : fromInput(input.value);
  }

  /**
   * Builds the editor.
   * visit: visit with start, end, pause, orders/extras (with `final`)
   * options.title, options.question, options.saveLabel
   * options.editPercent: show % inputs (true for saved visits; the check-out form already has them)
   * options.onSave(updatedVisit) → true when saved; options.onCancel()
   */
  function editor(visit, options) {
    const box = el("div", "", "visit-edit");
    if (options.title) box.append(el("h3", options.title));
    const [startLabel, startInput] = timeField("Check-in", visit.start, "start");
    const [endLabel, endInput] = timeField("Check-out", visit.end, "end");
    const breakLabel = el("label", "", "check");
    const breakInput = document.createElement("input");
    Object.assign(breakInput, {type: "checkbox", name: "taken", checked: visit.pause > 0});
    breakLabel.append(breakInput, document.createTextNode(" Break " + core.duration(visit.pause || core.BREAK_MINUTES)));
    box.append(startLabel, endLabel, breakLabel);

    const tasks = [...visit.orders, ...visit.extras];
    const percentInputs = [];
    if (options.editPercent) {
      box.append(el("p", "Progress at check-out, %", "muted small"));
      tasks.forEach(order => {
        const label = el("label", core.titleFor(order.task) + (order.number ? " (" + order.number + ")" : ""), "progress-row");
        const input = document.createElement("input");
        Object.assign(input, {type: "number", min: String(order.initial ?? 0), max: "100", step: "1", required: true,
          value: String(order.final ?? 100)});
        input.inputMode = "numeric";
        label.append(input);
        percentInputs.push(input);
        box.append(label);
      });
    } else if (tasks.length) {
      box.append(el("p", tasks.map(order => core.titleFor(order.task) + (order.number ? " (" + order.number + ")" : "") +
        " " + order.final + "%").join(" · ")));
    }

    const summary = el("p", "", "visit-edit-summary");
    const error = el("p", "", "visit-edit-error");
    error.hidden = true;
    box.append(summary, error);
    if (options.question) box.append(el("p", options.question, "visit-edit-question"));

    function build() {
      const pause = breakInput.checked ? (visit.pause || core.BREAK_MINUTES) : 0;
      const finals = percentInputs.map(input => Number(input.value));
      const updated = {...visit, start: readTime(startInput), end: readTime(endInput), pause};
      if (options.editPercent) {
        updated.orders = visit.orders.map((order, index) => ({...order, final: finals[index]}));
        updated.extras = visit.extras.map((order, index) => ({...order, final: finals[visit.orders.length + index]}));
      }
      return updated;
    }

    function refresh() {
      const updated = build();
      if (!Number.isFinite(updated.start) || !Number.isFinite(updated.end) || updated.end <= updated.start) {
        summary.textContent = "";
        return;
      }
      const time = core.totals(updated);
      summary.textContent = "On site: " + core.duration(core.elapsedMinutes(updated.start, updated.end)) +
        " · Work: " + core.duration(time.worked) + " · Break: " + core.duration(updated.pause) +
        " · Standby: " + core.duration(updated.standbyMinutes ?? 0);
    }

    function showError(message) {
      error.textContent = message;
      error.hidden = !message;
      if (message) ui.status(message, true);
    }

    for (const input of [startInput, endInput, breakInput]) input.addEventListener("input", () => { showError(""); refresh(); });
    breakInput.addEventListener("change", refresh);

    const actions = el("div", "", "actions");
    const save = ui.button(options.saveLabel || "Save changes", () => {
      for (const input of [startInput, endInput, ...percentInputs]) if (!input.reportValidity()) return;
      const updated = build();
      const others = ui.state.history.filter(entry => entry !== visit &&
        core.historyKey(entry) !== core.historyKey(visit));
      const problem = core.visitTimesError(updated, others);
      if (problem) return showError(problem);
      options.onSave(updated);
    }, "primary");
    save.dataset.role = "save";
    actions.append(ui.button("Cancel", () => options.onCancel?.()), save);
    box.append(actions);
    refresh();
    return box;
  }

  T20.visitEdit = {editor, toInput, fromInput};
})(window.T20 = window.T20 || {});
