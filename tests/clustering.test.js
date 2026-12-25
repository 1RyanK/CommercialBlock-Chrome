const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../extension/content/segments.js");

const tail = Object.freeze({ start: 1260, end: 1290 });
const starts = Object.freeze([1200, 1230]);
const model = (times, yt = [tail], saved = [], dur = 7200) =>
  S.buildSkipRanges(yt, saved, dur, times);

test("two open starts plus a timed placement skip the whole break only when enabled", () => {
  const baseline = model();
  const clustered = model(starts);
  assert.equal(S.findSkip(1201, baseline), null);
  assert.equal(S.findSkip(1261, baseline).end, 1290);
  assert.equal(clustered.length, 1);
  assert.equal(S.findSkip(1199.9, clustered), null);
  assert.equal(S.findSkip(1200, clustered).end, 1290);
  assert.equal(clustered[0].listedStart, 1260);
  assert.equal(S.findSkip(1289.9, clustered), null);
  assert.deepEqual(model(), baseline);
});

test("unsorted, duplicate and slightly offset 15s and 30s cues still resolve to an observed start", () => {
  assert.equal(model([1245, 1215, 1245, 1260, 1300])[0].start, 1215);
  assert.equal(model([1230.5, 1215.25])[0].start, 1215.25);
  assert.equal(model([1215, 1231])[0].start, 1215);
  assert.equal(model([1230, 1245])[0].start, 1230);
});

test("single, repeated, malformed or irregular cues cannot create earlier skips", () => {
  for (const times of [[], [1230], [1230, 1230], [1230, 1260], [1200, 1220], [1200, 1231.1],
    [900, 930], [1200, 1230, 1234], [null, NaN, -1, Infinity, "1200", 1230]]) {
    assert.deepEqual(model(times), model());
  }
  assert.deepEqual(model([1200, 1230, 1260], []), []);
});

test("a chain cannot extend back over 90 seconds, exceed 15 minutes, or invent an end", () => {
  assert.equal(model([1140, 1170, 1200, 1230])[0].start, 1170);
  assert.equal(model(starts, [{ start: 1260, end: 2150 }])[0].start, 1260);
  assert.equal(model(starts, [tail], [], null)[0].start, 1260);
  assert.deepEqual(model(starts, [tail], [], 1280), model([], [tail], [], 1280));
  assert.deepEqual(model(starts, [{ start: 1260, end: NaN }]), []);
});

test("no bridging earlier breaks or extending local and community ranges", () => {
  for (const end of [1199, 1215, 1235]) {
    const yt = [{ start: 1170, end }, tail];
    assert.deepEqual(model(starts, yt), model([], yt));
  }
  for (const local of [true, false]) {
    const saved = [{ id: "saved", local, start: 1260, end: 1300 }];
    assert.deepEqual(model(starts, [], saved), model([], [], saved));
    assert.deepEqual(model(starts, [tail], saved), model([], [tail], saved));
    const earlier = [{ id: "earlier", local, start: 1170, end: 1210 }];
    assert.deepEqual(model(starts, [tail], earlier), model([], [tail], earlier));
  }
});

test("Undo survives clustering changes and leaves the next commercial break active", () => {
  const next = { start: 1590, end: 1620 };
  const clustered = model([...starts, 1530, 1560], [tail, next]);
  const ignored = new Set(clustered[0].ids);
  assert.equal(S.findSkip(1201, clustered, ignored), null);
  assert.equal(S.findSkip(1261, model(), ignored), null);
  assert.equal(S.findSkip(1216, model([1215, 1230]), ignored), null);
  assert.equal(S.findSkip(1530, clustered, ignored).end, 1620);
  assert.equal(S.findSkip(1201, clustered, new Set(model()[0].ids)), null);
});
