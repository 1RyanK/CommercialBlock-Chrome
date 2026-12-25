const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../extension/content/diagnostics.js");
const S = require("../extension/content/segments.js");

function inspect(starts, other = [], timed = [{ start: 1260, end: 1290 }]) {
  const decisions = [];
  const ranges = S.buildSkipRanges(timed, other, 7200, starts, decisions);
  assert.deepEqual(ranges, S.buildSkipRanges(timed, other, 7200, starts), "tracing cannot change playback");
  return {
    dvrBreaks: true, clustering: true, markersOn: true, duration: 7200,
    counts: { total: timed.length + starts.length }, timed, startOnly: starts,
    uniqueStarts: new Set(starts).size, decisions,
    clusters: ranges.filter(r => r.listedStart != null).length,
    timelineElements: 1, purpleMarkers: 0, purpleWithSize: 0
  };
}

test("player counts are numeric and allowlisted even for untrusted messages", () => {
  assert.deepEqual(D.readCounts({
    total: 7, inspected: 7, preRoll: 1, missingConfig: -1, invalidStart: { private: true },
    otherKind: "private", invalidEnd: 0.01, tooShort: Infinity, recordingId: 234567
  }), { total: 7, inspected: 7, preRoll: 1 });
  assert.deepEqual(D.readCounts(null), {});
});

test("distinguishes missing metadata, incomplete times, duplicates and irregular gaps", () => {
  const empty = inspect([], [], []);
  assert.match(D.explain(empty), /empty ad list/);
  assert.match(D.explain({ ...empty, counts: {} }), /did not supply a list/);
  assert.match(D.explain({ ...empty, fallback: true }), /metadata/);
  assert.match(D.explain(inspect([1200, 1230], [], [])), /endpoint/);
  assert.match(D.explain(inspect([])), /no usable extra/);
  assert.match(D.explain(inspect([1230, 1230])), /distinct/);
  const irregular = inspect([1200, 1224]);
  assert.match(D.explain(irregular), /pattern/);
  assert.deepEqual(irregular.decisions[0].gapsBackwards, [36]);
  assert.equal(irregular.decisions[0].stop, "irregular_gap");
  assert.equal(inspect([1120, 1140]).decisions[0].stop, "over_90_seconds");
});

test("overlap decisions omit local and community identifiers and times", () => {
  for (const local of [true, false]) {
    const result = inspect([1200, 1230], [{ local, id: "private", start: 1249, end: 1304 }]);
    assert.match(D.explain(result), /overlap/);
    assert.deepEqual(result.decisions, [{ result: local ? "saved_overlap" : "community_overlap" }]);
    assert.doesNotMatch(JSON.stringify(result), /private|1249|1304/);
  }
});

test("distinguishes a matched cluster from hidden markers and a missing timeline", () => {
  const d = inspect([1200, 1230]);
  assert.equal(d.decisions[0].earlierStart, 1200);
  assert.deepEqual(d.decisions[0].gapsBackwards, [30, 30]);
  assert.match(D.explain({ ...d, dvrBreaks: false }), /DVR breaks/);
  assert.match(D.explain({ ...d, clustering: false }), /switched off/);
  assert.match(D.explain({ ...d, markersOn: false }), /progress bar/);
  assert.match(D.explain({ ...d, timelineElements: 0 }), /not found/);
  assert.match(D.explain(d), /no purple/);
  assert.match(D.explain({ ...d, purpleMarkers: 1 }), /no visible size/);
  assert.match(D.explain({ ...d, purpleMarkers: 1, purpleWithSize: 1 }), /on the timeline/);
});

test("diagnostic history is bounded and deduplicates identical snapshots during playback", () => {
  const log = D.start();
  const d = inspect([]);
  log.record(d, NaN);
  log.record(d, 30);
  assert.equal(log.length, 1);
  assert.equal(log.report(30).changes[0].atSecond, null);
  for (let i = 0; i < 40; i++) {
    log.record(inspect([i + 12]), i);
    log.event("regular_skip", i);
  }
  const report = log.report(60.2);
  assert.equal(report.changes.length, 12);
  assert.equal(report.events.length, 24);
  assert.equal(report.changes[0].atSecond, 28);
  assert.equal(report.position, 60);
  assert.deepEqual(D.start().report(0).changes, []);
});
