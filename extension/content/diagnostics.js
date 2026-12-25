// CommercialBlock Chrome port, 2026-12-25. Only numeric timings, counts,
// fixed decision codes and the relevant switches belong in the downloadable log.
(() => {
  "use strict";

  function readCounts(raw) {
    const counts = {};
    // Page messages are untrusted. Never copy arbitrary player fields or keys.
    for (const key of ["total", "inspected", "missingConfig", "preRoll", "postRoll", "otherKind",
      "missingOffsets", "invalidStart", "openAtZero", "invalidEnd", "nonPositiveLength", "tooShort", "tooLong"]) {
      const n = raw?.[key];
      if (Number.isInteger(n) && n >= 0 && n <= 0xffffffff) counts[key] = n;
    }
    return counts;
  }

  function explain(d) {
    if (!d.dvrBreaks) return "DVR breaks are switched off.";
    if (!d.clustering) return "Cluster ad starts is switched off.";
    if (d.fallback) return "The player did not supply recording metadata.";
    if (!d.duration) return "Waiting for the recording length.";
    if (d.counts.total == null) return "The player did not supply a list of ad placements.";
    if (!d.counts.total) return "The player supplied an empty ad list.";
    if (!d.timed.length) return "No fully timed ad can provide a skip endpoint.";
    if (!d.startOnly.length) return "The player supplied no usable extra start times.";
    if (d.uniqueStarts < 2) return "Fewer than two distinct extra starts fall inside the recording.";
    if (!d.clusters) {
      if (d.decisions.length && d.decisions.every(x => x.result.endsWith("_overlap"))) {
        return "Saved or community marks overlap all timed breaks.";
      }
      if (d.decisions.some(x => x.stop === "irregular_gap")) {
        return "The gaps do not form a 15- or 30-second pattern.";
      }
      return "No break has two qualifying starts within the 90-second window.";
    }
    if (!d.markersOn) return "Clusters found. Turn on Breaks on the progress bar.";
    if (!d.timelineElements) return "Clusters found, but the player timeline was not found.";
    if (!d.purpleMarkers) return "Clusters found, but no purple markers were drawn.";
    if (!d.purpleWithSize) return "Purple markers are present but have no visible size.";
    return "Purple markers are on the timeline. Move the mouse over the player to see the controls.";
  }

  function second(position) {
    return Number.isFinite(position) ? Math.round(position) : null;
  }

  // Keep only the last few changes in the current tab. Don't store playback
  // ticks, URLs, recording IDs, titles, saved marks or wall-clock timestamps.
  function start() {
    const changes = [];
    const events = [];
    let previous;
    return {
      get length() { return changes.length; },
      get summary() { return changes.at(-1)?.summary; },
      record(snapshot, position) {
        const key = JSON.stringify(snapshot);
        if (key === previous) return;
        previous = key;
        changes.push({ atSecond: second(position), summary: explain(snapshot), ...snapshot });
        if (changes.length > 12) changes.shift();
      },
      event(action, position) {
        events.push({ action, atSecond: second(position) });
        if (events.length > 24) events.shift();
      },
      report(position) {
        return { units: "seconds", position: second(position), changes: changes.slice(), events: events.slice() };
      }
    };
  }

  const api = { readCounts, explain, start };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  globalThis.CBDiagnostics = api;
})();
