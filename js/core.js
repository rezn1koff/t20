"use strict";
// Pure logic: plan import, time allowance, visit totals and messages. No DOM access here.
(function (T20) {
  // [pattern, title, type]. Type selects the rate column: 0 master, 1 four-year, 2 grease, 3 hoist, -1 wind.
  const taskRules = [
    [/hauptwartung|\b(?:main|master) maintenance/i, "Master maintenance", 0],
    [/4\s*[- ]?\s*(?:jahreswartung|years?\b|y\b)/i, "4y maintenance", 1],
    [/fettwartung|grease maintenance/i, "Grease maintenance", 2],
    [/aufstiegshilfe|hoist maintenance|climbing[ -]+aid maintenance|service lift maintenance/i, "Service hoist maintenance", 3],
    [/windabhängige wartung|wind[ -](?:based|dependent)/i, "Wind Based maintenance", -1]
  ];
  const TASK = {MASTER: 0, FOUR_YEAR: 1, GREASE: 2, HOIST: 3, WIND: -1};
  const PLAN_IMPORT_VERSION = 2;
  const BREAK_MINUTES = 30;
  const standbyReasons = {
    weather: "Weather",
    customer: "Customer responsibility",
    mws: "MWS responsibility"
  };

  const clean = value => String(value ?? "").trim();
  const taskKind = text => taskRules.find(([pattern]) => pattern.test(text));
  const taskType = text => taskKind(text)?.[2];
  const titleFor = text => taskKind(text)?.[1] ?? text;
  const isPlaceholderSite = site => /^(?:extra work|double planned)$/i.test(clean(site));

  function crewKey(value) {
    return clean(value).normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
  }

  // Matches the crew name as whole words inside a longer label, e.g. "Name + Colleague".
  function crewMatcher(owner) {
    const name = crewKey(owner).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp("(?:^|[^\\p{L}\\p{N}])" + name + "(?=$|[^\\p{L}\\p{N}])", "u");
    return value => pattern.test(crewKey(value));
  }

  // Setup is either a plain crew name or JSON: [name, crewSize, liftHours, {model: [master, fourYear, grease]}].
  function parseCrewSetup(value) {
    const code = clean(value);
    let profile = [code, 2, 0, {}];
    if (code.startsWith("[")) {
      try {
        profile = JSON.parse(code);
      } catch {
        return null;
      }
    }
    if (!Array.isArray(profile) || profile.length !== 4) return null;
    const [name, crewSize, liftHours, rates] = profile;
    if (typeof name !== "string" || !crewKey(name) || name.length > 120 ||
        !Number.isSafeInteger(crewSize) || crewSize < 1 ||
        !Number.isFinite(liftHours) || liftHours < 0 ||
        !rates || typeof rates !== "object" || Array.isArray(rates)) return null;
    for (const [model, hours] of Object.entries(rates)) {
      if (!/^(?:E-\d+|E-82 E2\/3\/4)$/.test(model) ||
          !Array.isArray(hours) || hours.length !== 3 ||
          !hours.every(item => Number.isFinite(item) && item >= 0)) return null;
    }
    return {name: clean(name), crewSize, liftHours, rates};
  }

  function crewSetupFromFragment(fragment) {
    const match = clean(fragment).match(/^#crew=([A-Za-z0-9_-]{1,2048})$/);
    if (!match) return null;
    try {
      const encoded = match[1].replace(/-/g, "+").replace(/_/g, "/");
      const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      return parseCrewSetup(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
    } catch {
      return null;
    }
  }

  // Accepts a crew name, a setup code, "#crew=..." or a personal link from any address (old links keep working).
  function crewSetupFromInput(value) {
    const input = clean(value);
    if (input.startsWith("#crew=")) return crewSetupFromFragment(input);
    if (/^https?:\/\//i.test(input)) {
      try {
        return crewSetupFromFragment(new URL(input).hash);
      } catch {
        return null;
      }
    }
    return parseCrewSetup(input);
  }

  function fillColor(cell) {
    const fill = cell?.s;
    if (fill?.patternType !== "solid") return null;
    const color = fill.fgColor;
    if (!color) return null;
    if (color.rgb) return color.rgb.slice(-6).toUpperCase();
    if (color.theme !== undefined) return "theme:" + color.theme + ":" + (color.tint ?? 0);
    return color.indexed === undefined ? null : "indexed:" + color.indexed;
  }

  // Reads the weekly MWS plan. Crews are listed above the Location header with their colour one cell to the left;
  // an order belongs to the crew when one of its day cells (1–31, right of Location) is filled with that colour.
  function planOrders(workbook, xlsx, planOwner) {
    if (!crewKey(planOwner)) throw new Error("Save a crew name before importing the plan.");
    const matchesCrew = crewMatcher(planOwner);
    const keys = {number: "order", wec: "wec", task: "task", model: "wec type", site: "location"};
    const result = new Map();
    let foundTable = false;
    let foundLegend = false;
    let foundOwner = false;
    const hiddenSheets = new Set((workbook.Workbook?.Sheets ?? [])
      .filter(sheet => sheet.Hidden).map(sheet => sheet.name));
    for (const [name, sheet] of Object.entries(workbook.Sheets)) {
      if (hiddenSheets.has(name) || !sheet["!ref"]) continue;
      const range = xlsx.utils.decode_range(sheet["!ref"]);
      range.s = {r: 0, c: 0};
      const rows = xlsx.utils.sheet_to_json(sheet, {header: 1, raw: false, range, blankrows: true});
      const header = rows.findIndex(row => Object.values(keys).every(key =>
        (row ?? []).some(cell => clean(cell).toLowerCase() === key)));
      if (header < 0) continue;
      foundTable = true;
      const columns = rows[header].map(cell => clean(cell).toLowerCase());
      const location = columns.indexOf(keys.site);
      const dayColumns = [...columns.keys()].filter(col => col > location &&
        /^(?:[1-9]|[12]\d|3[01])$/.test(columns[col]));
      if (!dayColumns.length || !location) continue;
      const getCell = (r, c) => sheet[xlsx.utils.encode_cell({r, c})];
      const crewColors = new Map();
      for (let row = 0; row < header; row++) {
        const crew = clean(rows[row]?.[location]);
        if (!crew) continue;
        const isOwner = matchesCrew(crew);
        const color = fillColor(getCell(row, location - 1));
        if (isOwner && !color) throw new Error("There is no crew colour next to " + planOwner + ".");
        if (!color) continue;
        if (!crewColors.has(color)) crewColors.set(color, new Set());
        crewColors.get(color).add(isOwner);
      }
      if (!crewColors.size) continue;
      foundLegend = true;
      const ownColors = new Set();
      for (const [color, owners] of crewColors) {
        if (!owners.has(true)) continue;
        if (owners.size > 1) throw new Error("Another crew uses the same colour as " + planOwner + ".");
        ownColors.add(color);
      }
      if (!ownColors.size) continue;
      foundOwner = true;
      for (let row = header + 1; row < rows.length; row++) {
        if (sheet["!rows"]?.[row]?.hidden) continue;
        const cells = rows[row] ?? [];
        const order = Object.fromEntries(Object.entries(keys).map(([field, key]) =>
          [field, clean(cells[columns.indexOf(key)])]));
        if (!/^\d+$/.test(order.number) || !/^\d+$/.test(order.wec) || !order.task) continue;
        if (!dayColumns.some(col => ownColors.has(fillColor(getCell(row, col))))) continue;
        const previous = result.get(order.number);
        if (!previous || (order.site && !isPlaceholderSite(order.site))) result.set(order.number, order);
      }
    }
    if (!foundTable) throw new Error("The file has no visible table with Order, WEC, Task, WEC type and Location columns.");
    if (!foundLegend) throw new Error("The colour-coded crew list above Location could not be found.");
    return {orders: [...result.values()], foundOwner};
  }

  function modelKey(model) {
    const normalized = clean(model).toUpperCase().replace(/\s+/g, " ");
    const family = normalized.match(/^E\s*-?\s*(\d+)\b/);
    if (!family) return "";
    if (family[1] === "82" && /\bE[234]\b/.test(normalized)) return "E-82 E2/3/4";
    return "E-" + family[1];
  }

  // Crew time allowance in minutes, or null when a rate is missing.
  // Man-hours from the rate table, plus the lift (service hoist) hours only when the plan has a hoist order
  // among the selected ones (older turbines such as E-40 have no hoist), divided by the crew size.
  function estimate(orders, profile) {
    let total = 0;
    let lift = false;
    if (!orders.length || !profile) return null;
    for (const order of orders) {
      const type = taskType(order.task);
      if (type === TASK.HOIST) {
        lift = true;
        continue;
      }
      const hours = profile.rates[modelKey(order.model)]?.[type];
      if (hours === undefined) return null;
      total += hours;
    }
    if (lift && !profile.liftHours) return null;
    const minutes = Math.round((total + (lift ? profile.liftHours : 0)) * 60 / profile.crewSize);
    return Number.isSafeInteger(minutes) ? minutes : null;
  }

  // All stored times are wall-clock times: "07:00" is kept as 07:00 UTC and always shown as 07:00,
  // whatever time zone the phone is in later. Read them with UTC methods only.
  function wallNow(now = new Date()) {
    return now.getTime() - now.getTimezoneOffset() * 60000;
  }

  // Wall-clock time of a real moment in a given time zone (used to convert data from older versions).
  const zoneFormats = new Map();
  function wallTime(moment, zone) {
    if (!zoneFormats.has(zone)) {
      zoneFormats.set(zone, new Intl.DateTimeFormat("en-US", {timeZone: zone, hourCycle: "h23",
        year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"}));
    }
    const parts = Object.fromEntries(zoneFormats.get(zone).formatToParts(new Date(moment))
      .map(part => [part.type, Number(part.value)]));
    const shown = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second);
    return moment + (shown - (moment - (((moment % 1000) + 1000) % 1000)));
  }

  // Test visits run on a simulated clock.
  function visitTime(visit, now = wallNow()) {
    return visit.test ? visit.start + visit.simulatedMinutes * 60000 : now;
  }

  function elapsedMinutes(start, end) {
    return Math.max(0, Math.floor((end - start) / 60000));
  }

  function totals(visit, time = visitTime(visit), runningStandby = 0) {
    const elapsed = elapsedMinutes(visit.start, visit.end ?? time);
    const worked = Math.max(0, elapsed - visit.pause - (visit.standbyMinutes ?? 0) - runningStandby);
    const limit = visit.base + visit.extras.reduce((sum, extra) => sum + extra.minutes, 0);
    return {worked, limit, remaining: limit - worked};
  }

  function messageFor(visit, closing = false) {
    const tasks = closing ? [...visit.orders, ...visit.extras] : visit.orders;
    const lines = tasks.map((order, index) => {
      const number = order.number ? " (" + order.number + ")" : "";
      return (index + 5) + ". " + titleFor(order.task) + number + " " +
        (closing ? order.final : order.initial) + "%";
    });
    const message = [closing ? "1. Check out" : "1. Check in", "2. T20",
      "3. Site: " + visit.site, "4. WEC: " + visit.wec, ...lines].join("\n");
    return visit.test ? "TEST MESSAGE\n" + message : message;
  }

  function duration(minutes) {
    const value = Math.abs(minutes);
    const hours = Math.floor(value / 60);
    const remainder = value % 60;
    return hours ? hours + " h" + (remainder ? " " + remainder + " min" : "") : remainder + " min";
  }

  function remainingLabel(remaining) {
    if (remaining === null || remaining === undefined) return "Review time allowance";
    return (remaining < 0 ? "Over allowance by " : "Time remaining: ") + duration(remaining);
  }

  // "4", "2.5" or "2,5" hours → minutes.
  function hoursToMinutes(value) {
    const normalized = clean(value).replace(",", ".");
    if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
    const minutes = Math.round(Number(normalized) * 60);
    return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
  }

  // Short codes of the maintenance kinds on a turbine, e.g. "M+G". The hoist is left out on purpose.
  const workCodeOrder = [[TASK.MASTER, "M"], [TASK.FOUR_YEAR, "4Y"], [TASK.GREASE, "G"], [TASK.WIND, "W"]];
  function workCodes(orders) {
    const types = new Set((orders ?? []).map(order => taskType(order.task)));
    return workCodeOrder.filter(([type]) => types.has(type)).map(([, code]) => code).join("+");
  }

  function siteFor(orders) {
    return (orders ?? []).find(order => order.site && !isPlaceholderSite(order.site))?.site || "";
  }

  function historyKey(entry) {
    return JSON.stringify([Boolean(entry.test), entry.type ?? "visit", entry.start, entry.wec,
      entry.type === "standby" ? entry.reason : ""]);
  }

  function csvCell(value) {
    const string = String(value ?? "");
    const safe = /^\s*[=+@-]/.test(string) && typeof value !== "number" ? "'" + string : string;
    return '"' + safe.replaceAll('"', '""') + '"';
  }

  function historyCsv(entries, testMode) {
    const rows = [["Team", "Site", "WEC", "Orders", "Check in", "Check out", "Base min",
      "Extra orders and minutes", "Pause min", "Worked min", "Limit min", "Remaining min"]];
    if (testMode) rows[0].push("Mode");
    rows[0].push("Activity", "Standby reason", "Standby duration min", "Standby deducted min");
    for (const entry of entries) {
      const start = new Date(entry.start).toISOString().slice(0, 16).replace("T", " ");
      const end = new Date(entry.end).toISOString().slice(0, 16).replace("T", " ");
      let row;
      let activity;
      if (entry.type === "standby") {
        row = ["T20", entry.site, entry.wec, "", start, end, "", "", "", "", "", ""];
        activity = ["Standby", standbyReasons[entry.reason], elapsedMinutes(entry.start, entry.end), ""];
      } else {
        const time = totals(entry);
        row = ["T20", entry.site, entry.wec, entry.orders.map(order =>
          titleFor(order.task) + " (" + order.number + ") " + order.final + "%").join(" | "),
        start, end, entry.base,
        entry.extras.map(extra => [extra.task, extra.number, extra.minutes + " min"].filter(Boolean).join(" ")).join(" | "),
        entry.pause, time.worked, time.limit, time.remaining];
        activity = ["Visit", "", "", entry.standbyMinutes ?? 0];
      }
      if (testMode) row.push("Test");
      rows.push([...row, ...activity]);
    }
    return "﻿" + rows.map(row => row.map(csvCell).join(";")).join("\r\n");
  }

  // Checks the times of a closed (or closing) visit. `others`: the rest of the history.
  // Returns an error message, or "" when the times are fine.
  function visitTimesError(visit, others, now = wallNow()) {
    if (!Number.isFinite(visit.start) || !Number.isFinite(visit.end)) return "Enter the check-in and check-out date and time.";
    if (visit.end <= visit.start) return "Check-out must be after check-in.";
    if (!visit.test && visit.end > now + 60000) return "Check-out cannot be in the future.";
    if (visit.end - visit.start > 24 * 3600000) return "A visit cannot be longer than 24 hours. Check the dates.";
    if (visit.pause + (visit.standbyMinutes ?? 0) > elapsedMinutes(visit.start, visit.end)) {
      return "Break and standby are longer than the visit. Check the times or untick the break.";
    }
    const clash = others.find(other => other.type !== "standby" && Boolean(other.test) === Boolean(visit.test) &&
      other.start < visit.end && visit.start < other.end);
    if (clash) return "These times overlap another visit (" + clash.site + " · " + clash.wec + ").";
    return "";
  }

  T20.core = {
    visitTimesError,
    TASK, PLAN_IMPORT_VERSION, BREAK_MINUTES, standbyReasons,
    clean, taskKind, taskType, titleFor, isPlaceholderSite, crewKey, crewMatcher,
    parseCrewSetup, crewSetupFromFragment, crewSetupFromInput,
    fillColor, planOrders, modelKey, estimate, wallNow, wallTime, visitTime, elapsedMinutes, totals, messageFor,
    duration, remainingLabel, hoursToMinutes, workCodes, siteFor, historyKey, historyCsv
  };
})(window.T20 = window.T20 || {});
