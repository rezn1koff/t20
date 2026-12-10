"use strict";
// Pure bonus calculation. Counts ONLY check-in/check-out visits: work = check-out − check-in − break − standby.
// Hours diary entries are deliberately ignored: they exist for the Grid time sheet, not for the bonus.
(function (T20) {
  const {estimate} = T20.core;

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
   * Groups visits on the same turbine that share an order (several days on one maintenance)
   * and compares their total work with the allowance.
   * entries: closed history (visits and standby) of the current mode
   * plan: known orders; profile: crew profile
   * active/activeEnd: running visit and its current time; runningStandby: minutes of a running standby
   * runningRange: {start, end} of a running standby on the active turbine
   */
  function groups(entries, plan, profile, active, activeEnd, runningStandby = 0, runningRange) {
    const visits = entries.filter(entry => entry.type !== "standby");
    const standbys = entries.filter(entry => entry.type === "standby");
    if (active) visits.push({...active, end: activeEnd, active: true});
    let list = [];

    for (const visit of visits) {
      const matches = list.filter(group => group.wec === visit.wec &&
        visit.orders.some(order => group.orders.has(order.number)));
      const group = {wec: visit.wec, site: visit.site, orders: new Map(visit.orders.map(order => [order.number, order])),
        visits: [visit], active: Boolean(visit.active)};
      for (const match of matches) {
        for (const [number, order] of match.orders) if (!group.orders.has(number)) group.orders.set(number, order);
        group.visits.push(...match.visits);
        group.active ||= match.active;
        group.site ||= match.site;
      }
      list = [...list.filter(item => !matches.includes(item)), group];
    }

    for (const group of list) {
      let workedMs = 0;
      let extras = 0;
      let last = 0;
      for (const visit of group.visits) {
        // Standby recorded in the log during this visit; older records only have the minutes on the visit.
        const recordedStandby = standbys.filter(row => row.wec === visit.wec && overlap(row, visit));
        const liveStandby = visit.active ? runningRange : null;
        const ranges = liveStandby ? [...recordedStandby, liveStandby] : recordedStandby;
        const savedFallback = recordedStandby.length ? 0 : visit.standbyMinutes ?? 0;
        const liveFallback = visit.active && !liveStandby ? runningStandby : 0;
        const standbyMs = covered(visit, ranges) + (savedFallback + liveFallback) * 60000;
        workedMs += Math.max(0, visit.end - visit.start - visit.pause * 60000 - standbyMs);
        extras += visit.extras.reduce((sum, extra) => sum + extra.minutes, 0);
        last = Math.max(last, visit.end);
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
    return list.sort((a, b) => Number(b.active) - Number(a.active) || b.last - a.last);
  }

  T20.bonus = {groups, overlap, covered};
})(window.T20 = window.T20 || {});
