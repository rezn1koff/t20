"use strict";
// Pure bonus calculation: groups visits and Hours entries per turbine and order set,
// and compares the work time with the allowance.
(function (T20) {
  const {estimate, crewKey} = T20.core;
  const workTypes = new Set(["maintenance", "extra"]);
  const offSiteTypes = new Set(["travel", "mobilization", "office"]);

  function overlap(first, second) {
    return Math.max(0, Math.min(first.end, second.end) - Math.max(first.start, second.start));
  }

  // Milliseconds of `segment` covered by any of `ranges` (overlaps counted once).
  function covered(segment, ranges) {
    const clipped = ranges.map(range => [Math.max(segment.start, range.start), Math.min(segment.end, range.end)])
      .filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
    let total = 0;
    let previousEnd = segment.start;
    for (const [start, end] of clipped) {
      total += Math.max(0, end - Math.max(previousEnd, start));
      previousEnd = Math.max(previousEnd, end);
    }
    return total;
  }

  /**
   * entries: closed history (visits and standby) of the current mode
   * workHours: Hours entries of the current mode
   * plan: known orders; profile: crew profile
   * active/activeEnd: running visit and its current time; runningStandby: minutes of a running standby
   * runningRange: {start, end} of a running standby on the active turbine
   */
  function groups(entries, workHours, plan, profile, active, activeEnd, runningStandby = 0, runningRange) {
    const visits = entries.filter(entry => entry.type !== "standby");
    const standbys = entries.filter(entry => entry.type === "standby");
    if (active) visits.push({...active, end: activeEnd, active: true});
    const orderIndex = new Map([...plan, ...visits.flatMap(visit => visit.orders)]
      .map(order => [order.number, order]));
    let list = [];

    function groupFor(wec, orders, anchor) {
      const matches = list.filter(group => group.wec === wec &&
        (group === anchor || orders.some(order => group.orders.has(order.number))));
      const group = {
        wec, site: orders[0]?.site ?? "", orders: new Map(orders.map(order => [order.number, order])),
        visits: [], hours: [], active: false
      };
      for (const match of matches) {
        for (const [number, order] of match.orders) group.orders.set(number, order);
        group.visits.push(...match.visits);
        group.hours.push(...match.hours);
        group.active ||= match.active;
        group.site ||= match.site;
      }
      list = [...list.filter(item => !matches.includes(item)), group];
      return group;
    }

    for (const visit of visits) {
      const group = groupFor(visit.wec, visit.orders);
      group.visits.push(visit);
      group.active ||= Boolean(visit.active);
      group.site ||= visit.site;
    }

    const unassigned = [];
    for (const row of workHours.filter(item => item.type === "maintenance")) {
      const knownOrder = orderIndex.get(row.order);
      const validOrder = knownOrder && (!row.wec || knownOrder.wec === row.wec) ? knownOrder : null;
      const wec = row.wec || validOrder?.wec;
      const overlapping = list.filter(group => group.wec === wec &&
        group.visits.some(visit => overlap(row, visit)));
      if (validOrder) groupFor(wec, [validOrder], overlapping.length === 1 ? overlapping[0] : null).hours.push(row);
      else if (overlapping.length === 1) overlapping[0].hours.push(row);
      else unassigned.push(row);
    }
    for (const row of workHours.filter(item => item.type === "extra")) {
      const candidates = list.filter(group => group.wec === row.wec);
      const overlapping = candidates.filter(group => group.visits.some(visit => overlap(row, visit)));
      const matchingOrder = candidates.filter(group => row.order && group.visits.some(visit =>
        visit.extras.some(extra => extra.number === row.order)));
      const match = [overlapping, matchingOrder, candidates].find(found => found.length === 1)?.[0];
      if (match) match.hours.push(row);
      else unassigned.push(row);
    }

    const explicitBreaks = workHours.filter(row => row.type === "break");
    const manualStandby = workHours.filter(row => row.type === "standby");
    for (const group of list) {
      let workedMs = 0;
      let extras = 0;
      let last = 0;
      for (const visit of group.visits) {
        const otherTime = workHours.filter(row => offSiteTypes.has(row.type) ||
          (workTypes.has(row.type) && row.wec && row.wec !== visit.wec));
        const breakMs = Math.max(visit.pause * 60000, covered(visit, explicitBreaks));
        const recordedStandby = standbys.filter(row => row.wec === visit.wec && overlap(row, visit));
        const liveStandby = visit.active ? runningRange : null;
        const savedFallback = recordedStandby.length ? 0 : visit.standbyMinutes ?? 0;
        const liveFallback = visit.active && !liveStandby ? runningStandby : 0;
        const fallbackMs = (savedFallback + liveFallback) * 60000;
        const nonWorkRanges = [...manualStandby, ...otherTime, ...recordedStandby];
        if (liveStandby) nonWorkRanges.push(liveStandby);
        const nonWork = covered(visit, nonWorkRanges);
        workedMs += Math.max(0, visit.end - visit.start - breakMs - fallbackMs - nonWork);
        extras += visit.extras.reduce((sum, extra) => sum + extra.minutes, 0);
        last = Math.max(last, visit.end);
      }
      for (const row of group.hours) {
        workedMs += Math.max(0, row.end - row.start - covered(row,
          [...visits.filter(visit => visit.wec === group.wec), ...standbys]));
        last = Math.max(last, row.end);
        if (row.type !== "extra" || !row.claimedMinutes) continue;
        const alreadyClaimed = group.visits.some(visit => overlap(row, visit) &&
          visit.extras.some(extra => (row.order && extra.number === row.order) ||
            (row.note && crewKey(extra.task) === crewKey(row.note))));
        if (!alreadyClaimed) extras += row.claimedMinutes;
      }
      const orderList = [...group.orders.values()];
      const manualLimits = [...new Set(group.visits.filter(visit => visit.baseOverride).map(visit => visit.base))];
      const savedLimits = [...new Set(group.visits.map(visit => visit.base))];
      const sameOrderSet = group.visits.every(visit => visit.orders.length === orderList.length);
      let base = estimate(orderList, profile);
      if (manualLimits.length > 1) base = null;
      else if (manualLimits.length === 1) base = manualLimits[0];
      else if (sameOrderSet && savedLimits.length === 1) base = savedLimits[0];
      else if (sameOrderSet && savedLimits.length > 1) base = null;
      group.worked = Math.floor(workedMs / 60000);
      group.extras = extras;
      group.base = base;
      group.limit = base === null ? null : base + extras;
      group.remaining = group.limit === null ? null : group.limit - group.worked;
      group.last = last;
    }
    return {groups: list.sort((a, b) => Number(b.active) - Number(a.active) || b.last - a.last), unassigned};
  }

  T20.bonus = {groups, overlap, covered};
})(window.T20 = window.T20 || {});
