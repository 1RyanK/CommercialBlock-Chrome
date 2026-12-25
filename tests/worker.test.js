// Exercise the actual classic MV3 worker with isolated Chrome APIs and a fake RPC endpoint.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { webcrypto, createHash } = require("node:crypto");

const ext = path.join(__dirname, "..", "extension");
const manifest = require("../extension/manifest.json");
const host = manifest.optional_host_permissions[0];
const id = "test-extension";
const tab = { id, origin: "https://tv.youtube.com", tab: { incognito: false }, frameId: 0 };
const popup = { id, url: "chrome-extension://" + id + "/popup/popup.html" };
const videoId = "dvrTest1234";
const segmentId = "01234567-89ab-cdef-0123-456789abcdef";
const lookup = { type: "getSegments", videoId, duration: 600 };
const mark = { type: "submit", videoId, start: 100, end: 160, duration: 600, channelId: "channel" };
const vote = { type: "vote", segmentId, value: -1 };

function worker({ store = { settings: { useCommunity: true } }, granted = true, response } = {}) {
  let receive, remove, changed;
  const calls = [];
  const chrome = {
    storage: {
      local: {
        async get(key) { return { [key]: structuredClone(store[key]) }; },
        async set(data) { Object.assign(store, structuredClone(data)); }
      },
      onChanged: { addListener(fn) { changed = fn; } }
    },
    runtime: {
      id, getURL: file => "chrome-extension://" + id + "/" + file,
      onMessage: { addListener(fn) { receive = fn; } }
    },
    permissions: {
      async contains({ origins }) { return granted && origins.length === 1 && origins[0] === host; },
      onRemoved: { addListener(fn) { remove = fn; } }
    }
  };
  const context = vm.createContext({
    chrome, crypto: webcrypto, TextEncoder, AbortController, setTimeout, clearTimeout,
    importScripts: (...names) => names.forEach(run),
    async fetch(url, opts) {
      calls.push({ url, opts, body: JSON.parse(opts.body) });
      const body = response ? await response(url, opts) : url.endsWith("/submit_segment") ? segmentId :
        url.endsWith("/vote_segment") ? -1 : [];
      return { ok: true, json: async () => body };
    }
  });
  function run(file) {
    vm.runInContext(fs.readFileSync(path.join(ext, file), "utf8"), context, { filename: file });
  }
  run(manifest.background.service_worker);
  return {
    calls, store,
    send(message, sender = tab) {
      return new Promise((resolve, reject) => {
        const keepOpen = receive(message, sender, result => resolve(structuredClone(result)));
        if (keepOpen !== true) reject(new Error("No asynchronous response channel"));
      });
    },
    revoke() { granted = false; remove({ origins: [host] }); },
    disable() { store.settings.enabled = false; changed({ settings: { newValue: store.settings } }, "local"); }
  };
}

test("no calls or pseudonymous ID by default, while paused, or without permission", async () => {
  for (const options of [{ store: {} }, { store: { settings: { useCommunity: false } } },
    { store: { settings: { enabled: false, useCommunity: true } } }, { granted: false }]) {
    const w = worker(options);
    for (const message of [lookup, mark, vote]) assert.equal((await w.send(message)).error, "disabled");
    assert.equal(w.calls.length, 0);
    assert.equal(w.store.userId, undefined);
  }
});

test("reject other contexts, invalid recordings, out-of-bounds marks and bogus votes", async () => {
  const w = worker();
  for (const sender of [popup, { ...tab, id: "other" }, { ...tab, frameId: 1 },
    { ...tab, origin: "https://www.youtube.com" }, { ...tab, tab: { incognito: true } }]) {
    assert.equal((await w.send(lookup, sender)).error, "invalid_sender");
  }
  for (const msg of [null, { type: "serverStatus" }, { ...lookup, videoId: "invalid/path" },
    { ...mark, start: -1 }, { ...mark, end: 601.5 }, { ...mark, start: NaN },
    { ...mark, duration: -4 }, { ...vote, segmentId: "not-an-id" }, { ...vote, value: 3 }]) {
    assert.equal((await w.send(msg)).ok, false);
  }
  assert.equal(w.calls.length, 0);
});

test("lookup sends only the prefix and filters unrelated, hidden and invalid rows", async () => {
  const row = { id: segmentId, video_id: videoId, video_duration: 605, start_time: "10", end_time: "40", votes: 1 };
  const w = worker({ response: () => [null, row, { ...row, id: "invalid" }, { ...row, votes: -2 },
    { ...row, video_duration: 606 }, { ...row, video_id: "other123" }, { ...row, start_time: null },
    { ...row, end_time: 800 }, { ...row, start_time: "bad" }] });
  assert.deepEqual(await w.send(lookup), { ok: true, segments: [{ id: segmentId, start: 10, end: 40, votes: 1 }] });
  const { url, opts, body } = w.calls[0];
  assert.equal(url, host.slice(0, -1) + "rest/v1/rpc/get_segments");
  assert.deepEqual(body, { hash_prefix: createHash("sha256").update(videoId).digest("hex").slice(0, 4) });
  assert.equal(opts.method, "POST");
  assert.equal(opts.credentials, "omit");
  assert.equal(opts.redirect, "error");
  assert.equal(opts.referrerPolicy, "no-referrer");
  assert.equal(opts.headers.Authorization, undefined);
  assert.match(opts.headers.apikey, /^sb_publishable_/);
  assert.equal(w.store.userId, undefined);
  await w.send(lookup);
  assert.equal(w.calls.length, 1);
  await w.send({ ...lookup, duration: 700 });
  await w.send({ ...lookup, duration: 700, force: true });
  assert.equal(w.calls.length, 3);
  w.revoke();
  assert.equal((await w.send(lookup)).ok, false);
  assert.equal(w.store.settings.useCommunity, false);
});

test("submission, bulk sharing and voting preserve identity across worker restarts", async () => {
  const w = worker();
  await w.send(lookup);
  const result = await w.send({ ...mark, title: "never uploaded" });
  assert.deepEqual(result, { ok: true, id: segmentId });
  assert.match(w.store.userId, /^[a-f0-9]{64}$/);
  assert.deepEqual(w.calls[1].body, { p_user_id: w.store.userId, p_video_id: videoId,
    p_start: 100, p_end: 160, p_channel_id: "channel", p_duration: 600 });
  await w.send(lookup);
  assert.equal(w.calls.length, 3);
  const next = worker({ store: w.store });
  assert.equal((await next.send(mark, popup)).ok, true);
  assert.deepEqual(await next.send(vote), { ok: true, score: -1 });
  assert.deepEqual(next.calls[1].body, { p_segment_id: segmentId, p_value: -1, p_user_id: w.store.userId });
});

test("disabling cancels a running request and prevents subsequent fetches", async () => {
  let start;
  const pending = new Promise(resolve => { start = resolve; });
  const w = worker({ response: (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")));
    start();
  }) });
  const result = w.send(lookup);
  await pending;
  w.disable();
  assert.equal((await result).ok, false);
  assert.equal((await w.send(mark)).ok, false);
  assert.equal(w.calls.length, 1);
});

test("unexpected server payloads do not count as successful shares", async () => {
  const w = worker({ response: () => null });
  for (const msg of [lookup, mark, vote]) assert.equal((await w.send(msg)).ok, false);
});
