"use strict";
// Stored data format and backup files. The format is the same as in the previous T20 app,
// so a backup exported there can be imported here (and the other way round).
(function (T20) {
  const {parseCrewSetup, standbyReasons, crewKey, historyKey} = T20.core;
  const STORAGE_KEY = "t20-service-v1";
  const BACKUP_APP = "t20-maintenance-tracker";
  const BACKUP_VERSION = 1;
  const MAX_BACKUP_BYTES = 12 * 1024 * 1024;
  // hourActive/testHourActive are legacy Hours timers from older versions; they are kept but not used.
  const activeKeys = ["active", "standby", "hourActive", "testActive", "testStandby", "testHourActive"];
  const hourTypes = new Set(["maintenance", "extra", "travel", "mobilization", "office", "break", "standby"]);
  const maintenanceTypes = ["main", "hoist", "grease", "four-year", "wind"];
  const dangerousKeys = new Set(["__proto__", "prototype", "constructor"]);
  const invalidMessage = "This is not a valid T20 backup. Choose a JSON file exported from T20.";

  // Times are stored as wall-clock values (core.wallNow) since this marker. Older data held real
  // moments shown in the phone's current time zone; it was all made in Germany/Denmark, so it is
  // converted with that time zone once.
  const CLOCK = "wall";
  const LEGACY_ZONE = "Europe/Berlin";

  function emptyState() {
    return {plan: [], manual: [], file: "", history: [], hourEntries: [], active: null, standby: null,
      testActive: null, testStandby: null, testMode: false, clock: CLOCK};
  }

  function toWall(value) {
    const shift = item => {
      if (!item || typeof item !== "object") return item;
      const next = {...item};
      for (const key of ["start", "end"]) {
        if (Number.isSafeInteger(next[key])) next[key] = T20.core.wallTime(next[key], LEGACY_ZONE);
      }
      return next;
    };
    const next = {...value, clock: CLOCK};
    for (const key of ["history", "hourEntries"]) if (Array.isArray(next[key])) next[key] = next[key].map(shift);
    for (const key of activeKeys) if (next[key]) next[key] = shift(next[key]);
    return next;
  }

  // Loose repair for data read from this browser: fills missing lists, never throws.
  function normalizeState(value) {
    const base = emptyState();
    if (!value || typeof value !== "object" || Array.isArray(value)) return base;
    const next = {...base, ...(value.clock === CLOCK ? value : toWall(value))};
    for (const key of ["plan", "manual", "history", "hourEntries"]) if (!Array.isArray(next[key])) next[key] = [];
    if (typeof next.file !== "string") next.file = "";
    next.testMode = Boolean(next.testMode);
    return next;
  }

  function invalid() {
    throw new Error(invalidMessage);
  }

  function record(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
    return value;
  }

  function list(value, read) {
    if (!Array.isArray(value)) invalid();
    return value.map(read);
  }

  function string(value, maximum = 32767) {
    if (typeof value !== "string" || value.length > maximum) invalid();
    return value;
  }

  function digits(value, allowEmpty = false) {
    const text = string(value);
    if (!/^\d+$/.test(text) && !(allowEmpty && !text)) invalid();
    return text;
  }

  function integer(value, maximum = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum) invalid();
    return value;
  }

  const timestamp = value => integer(value, 8640000000000000);

  function boolean(value) {
    if (typeof value !== "boolean") invalid();
    return value;
  }

  function mode(value, expected) {
    const test = value === undefined ? false : boolean(value);
    if (expected !== undefined && test !== expected) invalid();
    return test;
  }

  function order(value, inVisit = false, closed = false) {
    const data = record(value);
    const result = {number: digits(data.number), wec: digits(data.wec), task: string(data.task),
      model: string(data.model ?? ""), site: string(data.site ?? "")};
    if (!result.task) invalid();
    if (inVisit) result.initial = integer(data.initial, 100);
    if (closed) result.final = integer(data.final, 100);
    return result;
  }

  function extra(value, closed) {
    const data = record(value);
    const result = {task: string(data.task), number: digits(data.number ?? "", true), minutes: integer(data.minutes)};
    if (!result.task || !result.minutes) invalid();
    if (closed) result.final = integer(data.final, 100);
    return result;
  }

  function clock(data, closed, expectedMode) {
    const result = {start: timestamp(data.start), test: mode(data.test, expectedMode)};
    if (closed) {
      result.end = timestamp(data.end);
      if (result.end < result.start) invalid();
    } else if (data.end !== undefined) invalid();
    return result;
  }

  function simulated(result, data, closed, requireEnd) {
    if (!result.test) return result;
    result.simulatedMinutes = integer(data.simulatedMinutes);
    timestamp(result.start + result.simulatedMinutes * 60000);
    if (closed && requireEnd && result.end !== result.start + result.simulatedMinutes * 60000) invalid();
    return result;
  }

  function visit(value, closed, expectedMode) {
    const data = record(value);
    if (data.type !== undefined && data.type !== "visit") invalid();
    const result = {
      ...simulated(clock(data, closed, expectedMode), data, closed, true),
      site: string(data.site),
      wec: digits(data.wec),
      base: integer(data.base),
      pause: integer(data.pause),
      orders: list(data.orders, item => order(item, true, closed)),
      extras: list(data.extras, item => extra(item, closed))
    };
    if (!result.site || !result.orders.length ||
        result.orders.some(item => item.wec !== result.wec || (closed && item.final < item.initial))) invalid();
    integer(result.extras.reduce((total, item) => total + item.minutes, result.base));
    if (data.standbyMinutes !== undefined) result.standbyMinutes = integer(data.standbyMinutes);
    if (data.baseOverride !== undefined) result.baseOverride = boolean(data.baseOverride);
    return result;
  }

  function standby(value, closed, expectedMode) {
    const data = record(value);
    const reason = string(data.reason);
    if (data.type !== "standby" || !Object.hasOwn(standbyReasons, reason)) invalid();
    const result = {...clock(data, closed, expectedMode), type: "standby", reason,
      site: string(data.site ?? ""), wec: digits(data.wec ?? "", true)};
    if (Boolean(result.site) !== Boolean(result.wec)) invalid();
    // Standby inside a test visit runs on the visit's clock, so only free-standing test standby is checked.
    return simulated(result, data, closed, !result.wec);
  }

  function hour(value, closed, expectedMode) {
    const data = record(value);
    if (!hourTypes.has(data.type)) invalid();
    const result = {
      ...clock(data, closed, expectedMode),
      id: string(data.id),
      type: data.type,
      wec: digits(data.wec ?? "", true),
      order: digits(data.order ?? "", true),
      note: string(data.note ?? ""),
      claimedMinutes: data.claimedMinutes == null ? null : integer(data.claimedMinutes)
    };
    if (!result.id || (closed && result.end === result.start)) invalid();
    if (data.reason !== undefined) result.reason = string(data.reason);
    if (data.maintenanceType !== undefined) {
      if (!maintenanceTypes.includes(data.maintenanceType)) invalid();
      result.maintenanceType = data.maintenanceType;
    }
    if (data.turbineType !== undefined) {
      if (!/^E\d+$/.test(string(data.turbineType))) invalid();
      result.turbineType = data.turbineType;
    }
    if (data.turbineModel !== undefined) result.turbineModel = string(data.turbineModel, 100);
    if (data.customTurbine !== undefined) result.customTurbine = boolean(data.customTurbine);
    if (data.gridActivity !== undefined) {
      const gridActivity = string(data.gridActivity).trim();
      if (!/^[a-z0-9-]{1,80}$/.test(gridActivity)) invalid();
      result.gridActivity = gridActivity;
    }
    if (data.unpaidMinutes !== undefined) {
      if (data.unpaidMinutes !== 0 && data.unpaidMinutes !== 30) invalid();
      result.unpaidMinutes = data.unpaidMinutes;
    }
    if (data.simulatedMinutes !== undefined) result.simulatedMinutes = integer(data.simulatedMinutes);
    return result;
  }

  function profile(value) {
    const data = record(value);
    const result = parseCrewSetup(JSON.stringify([data.name, data.crewSize, data.liftHours, data.rates]));
    if (!result) invalid();
    return result;
  }

  function checkOpenWork(data, merging = false) {
    for (const [visitKey, standbyKey] of [["active", "standby"], ["testActive", "testStandby"]]) {
      const active = data[visitKey];
      const waiting = data[standbyKey];
      const attached = waiting?.wec && active && waiting.wec === active.wec &&
        waiting.site === active.site && waiting.start >= active.start;
      if (waiting && !attached && (active || waiting.wec)) {
        if (merging) throw new Error("This backup overlaps with work already running. Finish that work before importing.");
        invalid();
      }
    }
  }

  // Strict check of a full state; returns a clean copy.
  function snapshot(value) {
    const data = record(value);
    const result = {
      plan: list(data.plan ?? [], item => order(item)),
      manual: list(data.manual ?? [], item => order(item)),
      file: string(data.file ?? ""),
      history: list(data.history ?? [], item => record(item).type === "standby" ? standby(item, true) : visit(item, true)),
      hourEntries: list(data.hourEntries ?? [], item => hour(item, true)),
      testMode: mode(data.testMode)
    };
    if (data.clock !== undefined) {
      if (data.clock !== CLOCK) invalid();
      result.clock = CLOCK;
    }
    if (data.planOwner !== undefined) result.planOwner = string(data.planOwner);
    if (data.planImportVersion !== undefined) result.planImportVersion = integer(data.planImportVersion);
    if (data.crewProfile != null) result.crewProfile = profile(data.crewProfile);
    for (const key of activeKeys) {
      const current = data[key];
      const test = key.startsWith("test");
      const lower = key.toLowerCase();
      const read = lower.includes("standby") ? standby : lower.includes("hour") ? hour : visit;
      result[key] = current == null ? null : read(current, false, test);
    }
    checkOpenWork(result);
    return result;
  }

  function mergeUnique(current, incoming, key) {
    const unique = new Map(current.map(item => [key(item), item]));
    for (const item of incoming) if (!unique.has(key(item))) unique.set(key(item), item);
    return [...unique.values()];
  }

  function hourKey(entry) {
    return JSON.stringify([entry.test, entry.start, entry.end, entry.type, entry.wec, entry.order, entry.note,
      entry.claimedMinutes, entry.reason, entry.maintenanceType, entry.turbineModel || entry.turbineType,
      entry.unpaidMinutes ?? 0, entry.gridActivity]);
  }

  function mergeHours(existing, incoming) {
    const merged = mergeUnique([], mergeUnique(existing, incoming, item => item.id), hourKey);
    const ordered = merged.slice().sort((first, second) =>
      Number(first.test) - Number(second.test) || first.start - second.start);
    for (let index = 1; index < ordered.length; index++) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      if (previous.test === current.test && previous.end > current.start) {
        throw new Error("The backup and this phone have overlapping Hours entries. Resolve the overlap before importing.");
      }
    }
    return merged;
  }

  function activeConflict() {
    throw new Error("This backup has different work already running. Finish or resolve the active work before importing.");
  }

  // Adds records from a backup; nothing already on this device is removed or overwritten.
  function merge(current, incoming) {
    const existing = snapshot(current);
    const next = {
      ...current,
      crewProfile: existing.crewProfile ?? incoming.crewProfile,
      history: mergeUnique(existing.history, incoming.history, historyKey),
      manual: mergeUnique(existing.manual, incoming.manual, item => item.number),
      hourEntries: mergeHours(existing.hourEntries, incoming.hourEntries)
    };
    if (!next.crewProfile) delete next.crewProfile;
    const planMatches = incoming.crewProfile && next.crewProfile &&
      crewKey(incoming.planOwner) === crewKey(next.crewProfile.name);
    if (!existing.file && incoming.file && (!next.crewProfile || planMatches)) {
      Object.assign(next, {file: incoming.file, plan: incoming.plan, planOwner: incoming.planOwner,
        planImportVersion: incoming.planImportVersion});
    }
    for (const key of activeKeys) {
      const local = existing[key];
      const restored = incoming[key];
      const isHours = key.toLowerCase().includes("hour");
      const closedIn = (source, item) => isHours
        ? source.hourEntries.some(entry => entry.id === item.id)
        : source.history.some(entry => historyKey(entry) === historyKey(item));
      if (local && restored && JSON.stringify(local) !== JSON.stringify(restored)) activeConflict();
      if (local && closedIn(incoming, local)) activeConflict();
      if (!local && restored) next[key] = closedIn(existing, restored) ? null : restored;
    }
    checkOpenWork(next, true);
    return next;
  }

  function exportBackup(state) {
    return JSON.stringify({app: BACKUP_APP, version: BACKUP_VERSION, state: snapshot(state)});
  }

  function importBackup(state, text) {
    if (text.length > MAX_BACKUP_BYTES) throw new Error("Choose a T20 backup smaller than 12 MB.");
    let envelope;
    try {
      envelope = record(JSON.parse(text, (key, value) => {
        if (dangerousKeys.has(key)) invalid();
        return value;
      }));
    } catch {
      invalid();
    }
    if (envelope.app !== BACKUP_APP || envelope.version !== BACKUP_VERSION) invalid();
    const incoming = snapshot(envelope.state);
    return merge(state, incoming.clock === CLOCK ? incoming : toWall(incoming));
  }

  T20.data = {STORAGE_KEY, emptyState, normalizeState, snapshot, exportBackup, importBackup};
})(window.T20 = window.T20 || {});
