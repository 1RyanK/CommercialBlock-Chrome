const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../extension/content/segments.js");

test("Undo survives late community data and reordered player placements", () => {
  const original = { start: 100, end: 160 };
  const other = { start: 12, end: 30 };
  const [range] = S.buildSkipRanges([original], [], 1000);
  const ignored = new Set(range.ids);
  const refreshed = S.buildSkipRanges([other, original], [{ id: "shared", start: 101, end: 161 }], 1000);
  assert.equal(S.findSkip(110, refreshed, ignored), null);
  assert.equal(S.findSkip(13, refreshed, ignored).end, 30);
});

test("saved marks work independently and keep their source when merged", () => {
  const local = { id: "local-35-95", local: true, start: 35, end: 95 };
  const [range] = S.buildSkipRanges([{ start: 35, end: 65 }], [local], 200);
  assert.deepEqual(range.sources, ["youtube", "local"]);
  assert.equal(range.end, 95);
  assert.deepEqual(S.buildSkipRanges([], [local], 200)[0].sources, ["local"]);
  assert.ok(S.checkMark(-1, 60, 100));
});

test("invalid community entries and oversized chains never become automatic jumps", () => {
  const long = [{ id: "a", start: 5, end: 605 }, { id: "b", start: 605, end: 1205 }];
  assert.deepEqual(S.buildSkipRanges([], [...long, null, { start: 1400, end: NaN }], 2000), []);
});
