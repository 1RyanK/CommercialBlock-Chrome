// Chrome port, 2026-12-24. Guard playback and reset state across navigation.
// CommercialBlock page bridge.
// Runs in the page's own JavaScript world so it can talk to YouTube TV's player
// (read the break list, read the playback time, seek). It has no extension
// privileges; it only exchanges small messages with content.js.
(() => {
  "use strict";

  const FROM_PAGE = "commercialblock-page";
  const FROM_CONTENT = "commercialblock-content";
  const TICK_MS = 250;

  let enabled = false;
  let player = null;
  let lastPlayerSearch = 0;
  let lastVideoKey = "";
  let currentId = null;
  let idSince = 0;

  function urlVideoId() {
    const m = location.pathname.match(/^\/watch\/([A-Za-z0-9_-]{6,32})\/?$/);
    return m ? m[1] : null;
  }

  function isPlayer(el) {
    return !!el && typeof el.getPlayerResponse === "function";
  }

  function findPlayer() {
    if (isPlayer(player) && player.isConnected) return player;
    player = null;
    const quick = document.querySelector("#movie_player, .html5-video-player");
    if (isPlayer(quick)) return (player = quick);
    // Full scan is expensive; do it at most every 2 seconds.
    const now = Date.now();
    if (now - lastPlayerSearch < 2000) return null;
    lastPlayerSearch = now;
    const all = document.getElementsByTagName("*");
    for (let i = 0; i < all.length; i++) {
      if (isPlayer(all[i])) return (player = all[i]);
    }
    return null;
  }

  function getVideo() {
    // The main recording lives inside YouTube's standard player. The page also
    // holds many small preview videos (ytu-tenx-video) that must be ignored.
    const main = document.querySelector("#movie_player video, .html5-video-container video");
    if (main) return main;
    const vids = [...document.querySelectorAll("video")].filter((v) => !v.closest("ytu-tenx-video"));
    if (vids.length <= 1) return vids[0] || null;
    let best = null;
    let bestArea = -1;
    vids.forEach((v) => {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    });
    return best;
  }

  function safe(fn, fallback) {
    try {
      const v = fn();
      return v === undefined ? fallback : v;
    } catch (_) {
      return fallback;
    }
  }

  function milliseconds(value) {
    if (typeof value === "number") return value;
    return typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  }

  function parsePlacements(resp) {
    const placements = [];
    const startOnly = [];
    const raw = Array.isArray(resp?.adPlacements) ? resp.adPlacements : null;
    const list = raw ? raw.slice(0, 500) : [];
    // Count discarded entries without passing through the player response.
    const counts = { total: raw ? raw.length : null, inspected: list.length };
    const reject = reason => { counts[reason] = (counts[reason] || 0) + 1; };
    for (const p of list) {
      const r = p && p.adPlacementRenderer;
      const c = r && r.config && r.config.adPlacementConfig;
      if (!c) { reject("missingConfig"); continue; }
      if (c.kind !== "AD_PLACEMENT_KIND_MILLISECONDS") {
        reject(c.kind === "AD_PLACEMENT_KIND_START" ? "preRoll" :
          c.kind === "AD_PLACEMENT_KIND_END" ? "postRoll" : "otherKind");
        continue;
      }
      if (!c.adTimeOffset) { reject("missingOffsets"); continue; }
      const s = milliseconds(c.adTimeOffset.offsetStartMilliseconds);
      if (!Number.isFinite(s) || s < 0) { reject("invalidStart"); continue; }
      const rawEnd = c.adTimeOffset.offsetEndMilliseconds;
      // Keep open starts separate. Malformed or reversed ranges aren't evidence.
      if (rawEnd == null || rawEnd === -1 || rawEnd === "-1") {
        if (s > 0) startOnly.push(s / 1000);
        else reject("openAtZero");
        continue;
      }
      const e = milliseconds(rawEnd);
      if (Number.isFinite(e) && e - s >= 4000 && e - s <= 900000) {
        placements.push({ start: s / 1000, end: e / 1000 });
      } else {
        reject(!Number.isFinite(e) ? "invalidEnd" : e <= s ? "nonPositiveLength" :
          e - s < 4000 ? "tooShort" : "tooLong");
      }
    }
    return { placements, startOnly, counts };
  }

  function currentTime(p, v) {
    const t = p && safe(() => p.getCurrentTime(), NaN);
    if (Number.isFinite(t)) return { time: t, clock: "player" };
    if (v && Number.isFinite(v.currentTime)) return { time: v.currentTime, clock: "video" };
    return { time: NaN, clock: "none" };
  }

  function post(msg) {
    msg.source = FROM_PAGE;
    window.postMessage(msg, location.origin);
  }

  function tick() {
    if (!enabled) return;
    const id = urlVideoId();
    if (id !== currentId) {
      currentId = id;
      idSince = Date.now();
      player = null;
      lastVideoKey = "";
      post({ type: "video", videoId: null });
    }
    if (!id) return;
    const p = findPlayer();
    const v = getVideo();
    const resp = p ? safe(() => p.getPlayerResponse(), null) : null;
    const details = resp?.videoDetails || {};

    // Never associate a previous recording's player with the new URL.
    if (details.videoId && details.videoId !== id) return;
    if (!details.videoId) {
      // Only fall back when player metadata is absent and the video has a finite length.
      if (!lastVideoKey && Date.now() - idSince > 5000 && v && Number.isFinite(v.duration) && v.duration > 0) {
        lastVideoKey = id + "|fallback";
        post({
          type: "video", videoId: id, lengthSeconds: v.duration, isLive: false,
          placements: [], fallback: true
        });
      }
    } else {
      const { placements, startOnly, counts } = parsePlacements(resp);
      const length = Number(details.lengthSeconds) || null;
      const isLive = details.isLive === true;
      const key = [id, length, isLive, JSON.stringify(placements), startOnly.join(","), JSON.stringify(counts)].join("|");
      if (key !== lastVideoKey) {
        lastVideoKey = key;
        post({
          type: "video",
          videoId: id,
          title: String(details.title || "").slice(0, 200),
          channelId: String(details.channelId || "").slice(0, 64),
          lengthSeconds: length,
          isLive,
          placements, startOnly, counts
        });
      }
    }

    if (lastVideoKey.startsWith(id + "|")) {
      const ct = currentTime(p, v);
      const dur = (p && safe(() => p.getDuration(), NaN)) || (v && v.duration);
      const prog = p && typeof p.getProgressState === "function" ? safe(() => p.getProgressState(), null) : null;
      post({
        type: "time",
        videoId: id,
        time: ct.time,
        clock: ct.clock,
        duration: Number.isFinite(dur) ? dur : null,
        allowSeeking: prog && prog.allowSeeking === false ? false : true,
        seekableEnd: prog && Number.isFinite(prog.seekableEnd) ? prog.seekableEnd : null,
        paused: v ? v.paused : null,
        playbackRate: v ? v.playbackRate : 1
      });
    }
  }

  function seek(target) {
    const p = findPlayer();
    if (p && typeof p.seekTo === "function") {
      try {
        p.seekTo(target, true);
        return "player";
      } catch (_) {
        /* fall through */
      }
    }
    const v = getVideo();
    if (v) {
      return safe(() => { v.currentTime = target; return "video"; }, "none");
    }
    return "none";
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.source !== FROM_CONTENT) return;
    if (d.type === "hello" || d.type === "stop") {
      enabled = d.type === "hello";
      lastVideoKey = "";
      currentId = null;
      tick();
    } else if (enabled && d.type === "seek" && currentId && d.videoId === currentId &&
               currentId === urlVideoId() && Number.isFinite(d.time) && d.time >= 0) {
      const p = findPlayer();
      const info = safe(() => p.getPlayerResponse().videoDetails, null);
      const progress = safe(() => p.getProgressState(), null);
      if ((info?.videoId && info.videoId !== currentId) || info?.isLive === true ||
          progress?.allowSeeking === false || (Number.isFinite(progress?.seekableEnd) && d.time > progress.seekableEnd) ||
          document.querySelector("#movie_player.ad-showing")) return;
      const method = seek(d.time);
      post({ type: "seeked", requested: d.time, method });
    }
  });

  setInterval(tick, TICK_MS);
})();
