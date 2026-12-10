"use strict";
// Pure helpers for the daily Hours diary: activity list, 15-minute slots, day report text.
(function (T20) {
  const {clean, taskType, titleFor, duration} = T20.core;

  const fallbackLabels = {
    maintenance: "Maintenance", extra: "Additional service", travel: "Travel on site",
    mobilization: "Travel Mob", office: "Work office", break: "Pause", standby: "Standby"
  };

  // Labels match the company time grid; values are stored in entries as gridActivity.
  const catalog = [
    ...[
      {value: "field-training-mws", label: "Field-Training-MWS", type: "office"},
      {value: "office", label: "office-work-client", type: "office"},
      {value: "break", label: "Pause", type: "break"},
      {value: "preparation-and-conclusion-works", label: "preparation-and-conclusion-works", type: "office"},
      {value: "rest-period-onsite", label: "Rest-Period-Onsite", type: "break"},
      {value: "training", label: "Training", type: "office"},
      {value: "mobilization", label: "Travel-Mob/Demob", type: "mobilization"},
      {value: "travel", label: "Travel-onsite", type: "travel"}
    ].map(item => ({...item, group: ""})),
    ...[
      {value: "extra", label: "Additional Services", type: "extra"},
      {value: "hoist-maintenance", label: "Climbing aid Maintenance", type: "maintenance", maintenanceType: "hoist"},
      {value: "wind-maintenance", label: "Wind-dependent Maintenance", type: "maintenance", maintenanceType: "wind"},
      {value: "main-maintenance", label: "Main Maintenance", type: "maintenance", maintenanceType: "main"},
      {value: "ft-main-maintenance", label: "FT ENERCON - Main Maintenance", type: "maintenance", maintenanceType: "main"},
      {value: "four-year-maintenance", label: "4-Year Maintenance", type: "maintenance", maintenanceType: "four-year"},
      {value: "grease-maintenance", label: "Grease Maintenance", type: "maintenance", maintenanceType: "grease"}
    ].map(item => ({...item, group: "Maintenance Type"})),
    ...[
      {value: "standby-customer", label: "standby-customer-responsability"},
      {value: "standby-mws", label: "standby-mws-responsability"},
      {value: "standby-offsite", label: "standby-offsite-home/hotel"},
      {value: "standby-weather", label: "standby-weather-cause"}
    ].map(item => ({...item, group: "Standby", type: "standby"}))
  ];
  const byValue = new Map(catalog.map(item => [item.value, item]));
  const maintenanceKinds = new Map([[0, "main"], [1, "four-year"], [2, "grease"], [3, "hoist"], [-1, "wind"]]);
  const timeOptions = Array.from({length: 96}, (_, index) =>
    String(Math.floor(index / 4)).padStart(2, "0") + ":" + String((index % 4) * 15).padStart(2, "0"));
  const timeSet = new Set(timeOptions);

  const maintenanceKindOf = task => maintenanceKinds.get(taskType(task ?? ""));

  function dateKey(value) {
    const date = new Date(value);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");
  }

  function timeLabel(value) {
    const date = new Date(value);
    return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  }

  function nextDay(value) {
    const date = new Date(value);
    date.setDate(date.getDate() + 1);
    return date.setHours(0, 0, 0, 0);
  }

  function dayStart(day) {
    return new Date(day + "T00:00").getTime();
  }

  // "End" before "Start" means the period ends on the next day.
  function period(day, startValue, endValue) {
    const start = timeSet.has(startValue) ? new Date(day + "T" + startValue).getTime() : NaN;
    let end = timeSet.has(endValue) ? new Date(day + "T" + endValue).getTime() : NaN;
    if (end < start) end = new Date(dateKey(nextDay(start)) + "T" + endValue).getTime();
    return {start, end};
  }

  function turbineType(model) {
    const match = clean(model).toUpperCase().match(/^E\s*[-–]?\s*(\d+)\b/);
    return match ? "E" + match[1] : "";
  }

  function entryActivity(entry, order) {
    const explicit = byValue.get(entry.gridActivity);
    if (explicit) return explicit;
    const maintenanceType = entry.maintenanceType ?? maintenanceKindOf(order?.task);
    if (maintenanceType) return catalog.find(item => item.maintenanceType === maintenanceType);
    return byValue.get(entry.type);
  }

  function overlaps(first, second) {
    return first.start < second.end && second.start < first.end;
  }

  function sortByTime(first, second) {
    return first.start - second.start || first.end - second.end;
  }

  // Splits entries at midnight so each part belongs to one day.
  function clipToDays(rows, from, to) {
    const result = [];
    for (const row of rows) {
      let cursor = Math.max(row.start, from);
      const end = Math.min(row.end, to);
      while (cursor < end) {
        const cut = Math.min(end, nextDay(cursor));
        if (!(cut > cursor)) break;
        result.push({...row, start: cursor, end: cut, claimedMinutes: cursor === row.start ? row.claimedMinutes : null});
        cursor = cut;
      }
    }
    return result.sort(sortByTime);
  }

  // Report rows for one day: entries enriched with activity label, WEC and model from known orders.
  function dayReport(day, entries, knownOrders) {
    const from = dayStart(day);
    if (!Number.isFinite(from)) return null;
    const to = nextDay(from);
    const rows = entries.filter(entry => entry.start < to && from < entry.end).map(entry => {
      const knownOrder = entry.type === "maintenance" && knownOrders.get(entry.order);
      const order = knownOrder && (!entry.wec || knownOrder.wec === entry.wec) ? knownOrder : null;
      return {...entry,
        activity: entryActivity(entry, order)?.label ?? (order ? titleFor(order.task) : undefined),
        turbineModel: entry.turbineModel || order?.model || entry.turbineType || "",
        wec: entry.wec || order?.wec || ""
      };
    });
    return clipToDays(rows, from, to);
  }

  function endLabel(row) {
    return dateKey(row.start) === dateKey(row.end) ? timeLabel(row.end) : "24:00";
  }

  function field(value) {
    return String(value ?? "").replace(/[\t\r\n]+/g, " ").trim();
  }

  // One line of the copied day, e.g. "07:00-08:30 - Main Maintenance - 123456 E-82 E2 - note (order)".
  function line(row) {
    const location = [row.wec, row.turbineModel || row.turbineType].filter(Boolean).join(" ");
    const note = row.type === "extra"
      ? clean(row.note).replace(/(?:^|\s)\(waiting order\)\s*$|^waiting order$/i, "").trim() : row.note;
    const claimed = row.claimedMinutes ? "Claimed: " + duration(row.claimedMinutes) : "";
    const orderLabel = row.order ? "(" + row.order + ")" : row.type === "extra" ? "(waiting order)" : "";
    const detail = [[note, claimed].filter(Boolean).join(" · "), orderLabel].filter(Boolean).join(" ");
    return [timeLabel(row.start) + "-" + endLabel(row), row.activity ?? fallbackLabels[row.type], location, detail]
      .map(field).filter(Boolean).join(" - ");
  }

  function dayText(day, rows, test) {
    const label = day.split("-").reverse().join(".");
    return [...(test ? ["TEST HOURS", ""] : []), label, ...rows.map(line)].join("\n");
  }

  function onGrid(value) {
    return value % 60000 === 0 && timeSet.has(timeLabel(value));
  }

  T20.hoursCore = {
    catalog, byValue, maintenanceKindOf, timeOptions, timeSet,
    dateKey, timeLabel, nextDay, dayStart, period, turbineType, entryActivity,
    overlaps, sortByTime, clipToDays, dayReport, line, dayText, onGrid
  };
})(window.T20 = window.T20 || {});
