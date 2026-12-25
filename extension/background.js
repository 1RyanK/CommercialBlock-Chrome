// Adapted from Callofdutygamer1950/CommercialBlock (GPL-3.0), 2026-12-24.
// Chrome MV3 worker. Community access needs both opt-in and host permission.
"use strict";

importScripts("settings.js", "config.js", "content/segments.js");

const SERVER = CB_CONFIG.SUPABASE_URL;
const HOST = SERVER + "/*";
const CACHE_MS = 5 * 60 * 1000;
const VIDEO_ID = /^[A-Za-z0-9_-]{6,32}$/;
const SEGMENT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Only disposable state lives in the worker. Chrome may stop it between events.
const cache = new Map();
const requests = new Set();
let idPromise;

async function getUserId() {
  if (!idPromise) {
    idPromise = (async () => {
      const { userId } = await chrome.storage.local.get("userId");
      if (userId) return userId;
      const id = (crypto.randomUUID() + crypto.randomUUID()).replaceAll("-", "");
      await chrome.storage.local.set({ userId: id });
      return id;
    })().finally(() => { idPromise = null; });
  }
  return idPromise;
}

async function lookupPrefix(videoId) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(videoId));
  return [...new Uint8Array(buf, 0, 2)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function allowed() {
  const { settings } = await chrome.storage.local.get("settings");
  const prefs = { ...CB_DEFAULTS, ...settings };
  return prefs.enabled === true && prefs.useCommunity === true &&
    await chrome.permissions.contains({ origins: [HOST] });
}

function disconnect() {
  for (const ctrl of requests) ctrl.abort();
  cache.clear();
}

chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (!origins?.includes(HOST)) return;
  disconnect();
  chrome.storage.local.get("settings").then(({ settings }) => {
    if (settings?.useCommunity) {
      return chrome.storage.local.set({ settings: { ...settings, useCommunity: false } });
    }
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return;
  const prefs = changes.settings.newValue;
  if (!prefs?.useCommunity || prefs.enabled === false) disconnect();
});

async function rpc(name, args) {
  const ctrl = new AbortController();
  requests.add(ctrl);
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    // Check again after asynchronous ID generation, including permission revocation.
    if (!await allowed()) throw new Error("disabled");
    const res = await fetch(SERVER + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: CB_CONFIG.SUPABASE_ANON_KEY },
      body: JSON.stringify(args),
      signal: ctrl.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      cache: "no-store"
    });
    const body = await res.json();
    if (!res.ok) {
      const code = body?.message;
      throw new Error(["rate_limited", "banned", "too_many_segments", "invalid_times"].includes(code) ? code : "server");
    }
    return body;
  } finally {
    clearTimeout(timer);
    requests.delete(ctrl);
  }
}

async function getSegments({ videoId, duration, force }) {
  const hit = cache.get(videoId);
  if (!force && hit && hit.duration === duration && Date.now() - hit.at < CACHE_MS) {
    return { ok: true, segments: hit.segments };
  }
  const rows = await rpc("get_segments", { hash_prefix: await lookupPrefix(videoId) });
  if (!Array.isArray(rows)) throw new Error("server");
  const segments = [];
  for (const row of rows.slice(0, 1000)) {
    if (row?.video_id !== videoId || typeof row.id !== "string" || !SEGMENT_ID.test(row.id)) continue;
    if (duration && row.video_duration != null && !(Math.abs(Number(row.video_duration) - duration) <= 5)) continue;
    const start = Number(row.start_time);
    const end = Number(row.end_time);
    const votes = Number(row.votes);
    if (row.start_time == null || row.end_time == null || start < 0 ||
        CBSegments.checkMark(start, end, duration) || !Number.isInteger(votes) || votes <= CBSegments.HIDE_SCORE) continue;
    segments.push({ id: row.id, start, end, votes });
  }
  if (cache.size >= 50) cache.delete(cache.keys().next().value);
  cache.set(videoId, { at: Date.now(), duration, segments });
  return { ok: true, segments };
}

async function submit(msg) {
  if (msg.start < 0 || CBSegments.checkMark(msg.start, msg.end, msg.duration)) {
    return { ok: false, error: "invalid_times" };
  }
  const id = await rpc("submit_segment", {
    p_user_id: await getUserId(),
    p_video_id: msg.videoId,
    p_start: Math.round(msg.start * 100) / 100,
    p_end: Math.round(msg.end * 100) / 100,
    p_duration: msg.duration ? Math.round(msg.duration * 100) / 100 : null,
    p_channel_id: typeof msg.channelId === "string" ? msg.channelId.slice(0, 64) : null
  });
  if (typeof id !== "string" || !SEGMENT_ID.test(id)) throw new Error("server");
  cache.delete(msg.videoId);
  return { ok: true, id };
}

async function vote(msg) {
  if (![1, -1, 0].includes(msg.value) || typeof msg.segmentId !== "string" || !SEGMENT_ID.test(msg.segmentId)) {
    return { ok: false, error: "invalid_vote" };
  }
  const score = await rpc("vote_segment", {
    p_user_id: await getUserId(),
    p_segment_id: msg.segmentId,
    p_value: msg.value
  });
  if (!Number.isInteger(score)) throw new Error("server");
  cache.clear();
  return { ok: true, score };
}

function validSender(msg, sender) {
  if (!msg || sender.id !== chrome.runtime.id || sender.tab?.incognito) return false;
  // The popup can explicitly share previously saved marks from other recordings.
  if (sender.url === chrome.runtime.getURL("popup/popup.html")) return msg.type === "submit";
  if (sender.frameId !== 0 || sender.origin !== "https://tv.youtube.com") return false;
  return ["getSegments", "vote", "submit"].includes(msg.type);
}

async function handle(msg, sender) {
  if (!validSender(msg, sender)) return { ok: false, error: "invalid_sender" };
  if (msg.type !== "vote" && (typeof msg.videoId !== "string" || !VIDEO_ID.test(msg.videoId) ||
      (msg.duration != null && !(Number.isFinite(msg.duration) && msg.duration > 0)))) {
    return { ok: false, error: "invalid_video" };
  }
  if (!await allowed()) return { ok: false, error: "disabled" };
  if (msg.type === "getSegments") return getSegments(msg);
  if (msg.type === "submit") return submit(msg);
  return vote(msg);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, error => {
    sendResponse({ ok: false, error: error.message || "server" });
  });
  return true; // Keep the response channel open across async Chrome APIs and fetch.
});
