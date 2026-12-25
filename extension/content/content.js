// Adapted from Callofdutygamer1950/CommercialBlock (GPL-3.0), 2026-12-24.
// CommercialBlock content script: skipping, marking UI, progress-bar markers.
(() => {
  "use strict";

  const S = globalThis.CBSegments;
  const Diagnostics = globalThis.CBDiagnostics;
  const FROM_PAGE = "commercialblock-page";
  const FROM_CONTENT = "commercialblock-content";

  const DEFAULTS = globalThis.CB_DEFAULTS;
  let settings = { ...DEFAULTS };
  let myVotes = {};
  let localSegments = {};
  let lookup = 0;
  let clusterLog = null;

  const state = {
    videoId: null,
    info: null,
    time: NaN,
    duration: null,
    paused: true,
    allowSeeking: true,
    seekableEnd: null,
    community: [],
    communityPicked: [],
    communityStatus: "off", // loading | ok | off | error
    local: [],
    ranges: [],
    ignored: new Set(),
    failures: {},
    lastSkipAt: 0,
    pendingCheck: null,
    mark: null, // {phase: "started" | "review", start, end, error}
    lastMouse: 0,
    lastAdClick: 0,
    ad: { active: false }
  };

  function log(...args) {
    if (settings.debug) console.log("[CommercialBlock]", ...args);
  }

  // ---------- page bridge ----------

  function toPage(msg) {
    msg.source = FROM_CONTENT;
    msg.videoId = state.videoId;
    window.postMessage(msg, location.origin);
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!root || !settings.enabled || !chrome.runtime?.id || d?.source !== FROM_PAGE) return;
    if (d.type === "video" && d.videoId === null) return resetRecording();
    if (!matchesRecording(d.videoId)) return;
    if (d.type === "video") onVideo(d);
    else if (d.type === "time") onTime(d);
  });

  function matchesRecording(id) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{6,32}$/.test(id) || Object.hasOwn(Object.prototype, id)) return false;
    return location.pathname === "/watch/" + id || location.pathname === "/watch/" + id + "/";
  }

  function resetRecording() {
    ++lookup;
    clusterLog = null;
    restoreAd();
    Object.assign(state, {
      videoId: null, info: null, time: NaN, duration: null, paused: true,
      allowSeeking: false, seekableEnd: null, community: [], communityPicked: [], local: [],
      communityStatus: "off", ranges: [], ignored: new Set(), failures: {},
      pendingCheck: null, lastSkipAt: 0, mark: null
    });
    hideNotice();
    notice.replaceChildren();
    document.querySelectorAll(".ytu-ss-timeline > .cb-markers").forEach(box => box.remove());
    render();
  }

  function onVideo(d) {
    const changed = d.videoId !== state.videoId;
    if (changed && state.videoId) resetRecording();
    const wasLive = state.info?.isLive;
    const oldLength = state.info?.lengthSeconds;
    if (d.isLive === true && !wasLive && !changed) resetRecording();
    state.videoId = d.videoId;
    state.info = {
      title: typeof d.title === "string" ? d.title.slice(0, 200) : "",
      channelId: typeof d.channelId === "string" ? d.channelId.slice(0, 64) : "",
      lengthSeconds: Number.isFinite(d.lengthSeconds) && d.lengthSeconds > 0 ? d.lengthSeconds : null,
      isLive: d.isLive === true,
      placements: Array.isArray(d.placements) ? d.placements.slice(0, 500)
        .filter(p => p && !S.checkMark(p.start, p.end, null))
        .map(p => ({ start: p.start, end: p.end })) : [],
      startOnly: Array.isArray(d.startOnly) ? d.startOnly.slice(0, 500).filter(t => Number.isFinite(t) && t > 0) : [],
      counts: Diagnostics.readCounts(d.counts),
      fallback: d.fallback === true
    };
    log("player breaks", state.info.placements.length, "fallback", state.info.fallback);
    if (changed || wasLive !== state.info.isLive || oldLength !== state.info.lengthSeconds) loadCommunity();
    else rebuild();
  }

  function onTime(d) {
    if (d.videoId !== state.videoId || !Number.isFinite(d.time) || d.time < 0) return;
    const previous = duration();
    state.time = d.time;
    state.timeAt = Date.now();
    state.playbackRate = Number.isFinite(d.playbackRate) && d.playbackRate > 0 ? d.playbackRate : 1;
    state.duration = Number.isFinite(d.duration) && d.duration > 0 ? d.duration : state.info.lengthSeconds;
    state.paused = d.paused;
    state.allowSeeking = d.allowSeeking !== false;
    state.seekableEnd = Number.isFinite(d.seekableEnd) ? d.seekableEnd : null;
    if (previous !== duration()) rebuild();
    tick();
  }

  // ---------- data ----------

  function duration() {
    return state.duration || (state.info && state.info.lengthSeconds) || null;
  }

  async function loadCommunity(force) {
    const vid = state.videoId;
    const request = ++lookup;
    state.community = [];
    state.communityStatus = "off";
    if (!vid || !settings.enabled || !settings.useCommunity || state.info.isLive) {
      rebuild();
      return;
    }
    state.communityStatus = "loading";
    rebuild();
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: "getSegments", videoId: vid, duration: duration(), force: !!force });
    } catch (e) {
      log("lookup failed", e);
    }
    if (request !== lookup || vid !== state.videoId || !matchesRecording(vid)) return;
    state.community = res?.ok ? res.segments : [];
    state.communityStatus = res?.ok ? "ok" : "error";
    rebuild();
  }

  function rebuild() {
    const dur = duration();
    const saved = state.videoId ? localSegments[state.videoId] : null;
    state.local = (Array.isArray(saved) ? saved : [])
      .filter(s => !s.duration || !dur || Math.abs(s.duration - dur) <= 5)
      .map(s => ({ id: "local-" + s.start + "-" + s.end, start: s.start, end: s.end, local: true }));
    state.communityPicked = settings.useCommunity ? S.pickCommunity(state.community, dur) : [];
    state.ranges = resolveRanges();
    render();
    if (clusterLog) recordClusters(clusterLog);
  }

  function resolveRanges(decisions) {
    const yt = settings.useYouTube && state.info ? state.info.placements : [];
    const cluster = settings.clusterStarts === true && settings.useYouTube && state.info && !state.info.isLive;
    return S.buildSkipRanges(yt, [...state.communityPicked, ...state.local], duration(),
      cluster ? state.info.startOnly : [], cluster ? decisions : undefined);
  }

  function canDiagnose() {
    return settings.enabled && state.info && !state.info.isLive && matchesRecording(state.videoId);
  }

  function recordClusters(session) {
    if (!canDiagnose()) return;
    const decisions = [];
    // Run the same pure logic with explanations, without changing playback.
    resolveRanges(decisions);
    const { placements, startOnly, counts, fallback } = state.info;
    const dur = duration();
    const markers = document.querySelectorAll(".ytu-ss-timeline > .cb-markers > .cb-cluster");
    session.record({
      dvrBreaks: settings.useYouTube === true,
      clustering: settings.clusterStarts === true,
      markersOn: settings.showMarkers === true,
      fallback, duration: dur, counts,
      timed: placements, startOnly,
      uniqueStarts: new Set(startOnly.filter(t => t < dur)).size,
      decisions,
      clusters: state.ranges.filter(r => r.listedStart != null).length,
      timelineElements: document.querySelectorAll(".ytu-ss-timeline").length,
      purpleMarkers: markers.length,
      purpleWithSize: [...markers].filter(m => m.offsetWidth && m.offsetHeight).length
    }, state.time);
  }

  function bumpStats(delta) {
    chrome.storage.local.get("stats").then(({ stats }) => {
      const s = Object.assign({ skips: 0, secondsSaved: 0, adsSkipped: 0, submissions: 0, votes: 0 }, stats || {});
      for (const k of Object.keys(delta)) s[k] = (s[k] || 0) + delta[k];
      return chrome.storage.local.set({ stats: s });
    }).catch(() => {});
  }

  // ---------- skipping ----------

  function ignoreRange(range) {
    state.pendingCheck = null;
    for (const id of range.ids) state.ignored.add(id);
  }

  function tick() {
    const now = Date.now();

    if (state.info.isLive) return;
    if (settings.autoClickSkipAd) clickSkipAdButton(now);
    if (document.querySelector("#movie_player.ad-showing")) return;

    // Did the last skip actually work?
    const pc = state.pendingCheck;
    if (pc && now - pc.at > 2000) {
      state.pendingCheck = null;
      if (Number.isFinite(state.time) && state.time < pc.target - 3 && state.time >= pc.range.start - 1) {
        const n = (state.failures[pc.range.key] = (state.failures[pc.range.key] || 0) + 1);
        clusterLog?.event("seek_did_not_take", state.time);
        log("skip didn't take (attempt " + n + ")");
        if (n >= 2) {
          ignoreRange(pc.range);
          showNotice({ failed: true });
        }
      } else if (state.time >= pc.target - 3) {
        clusterLog?.event("past_skip_target", state.time);
        bumpStats({ skips: 1, secondsSaved: Math.max(0, pc.saved) });
      }
    }

    if (settings.enabled && !state.mark && !state.pendingCheck && !state.ad.active && state.paused === false && state.allowSeeking && now - state.lastSkipAt > 1500) {
      const r = S.findSkip(state.time, state.ranges, state.ignored);
      if (r) {
        const target = r.end + 0.05;
        const limit = state.seekableEnd ?? duration();
        if (limit == null || target > limit - 1) {
          // The break runs past what has been recorded so far; don't jump to
          // the live edge. Try again later.
          log("break ends past the recorded part; not skipping yet");
        } else {
          const saved = target - state.time;
          clusterLog?.event(r.listedStart != null && state.time < r.listedStart ? "cluster_skip" : "regular_skip", state.time);
          toPage({ type: "seek", time: target });
          state.lastSkipAt = now;
          state.pendingCheck = { at: now, target, range: r, saved };
          log("skipping", S.formatTime(state.time), "→", S.formatTime(target), r.sources);
          if (!state.failures[r.key]) showNotice({ range: r, from: state.time, saved });
        }
      }
    }

    render();
  }

  function clickSkipAdButton(now) {
    if (now - state.lastAdClick < 1000) return;
    const btn = document.querySelector("button.skip-ad-button");
    if (!btn || btn.disabled || btn.getAttribute("aria-disabled") === "true") return;
    const style = getComputedStyle(btn);
    if (style.visibility !== "visible" || style.opacity === "0") return;
    const r = btn.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    state.lastAdClick = now;
    btn.click();
    log("clicked YouTube TV's Skip ad button");
    bumpStats({ adsSkipped: 1 });
  }

  // ---------- on-demand ads ----------
  // On-demand (non-DVR) episodes play ads as separate short videos inside the
  // same player, which is flagged with the "ad-showing" class while the show
  // waits. Jumping the ad video to its end makes the player move on to the
  // next ad, then back to the show. If that ever stops working, fall back to
  // muting and playing the ads at 16x.
  const MAX_JUMPS_PER_BREAK = 15;

  function restoreAd() {
    const a = state.ad;
    if (a.fallback) {
      a.video.muted = a.prevMuted;
      try { a.video.playbackRate = a.prevRate || 1; } catch (_) { /* player removed */ }
    }
    state.ad = { active: false };
  }

  function adCheck() {
    if (!settings.enabled || !settings.skipOnDemandAds || !matchesRecording(state.videoId) || state.info.isLive) {
      if (state.ad.active) restoreAd();
      return;
    }
    const p = document.querySelector("#movie_player");
    const adShowing = !!(p && p.classList.contains("ad-showing"));
    const v = mainVideo();
    if (state.ad.active && state.ad.video !== v) restoreAd();
    const ad = state.ad;
    const now = Date.now();

    if (adShowing && v) {
      if (!ad.active) {
        state.ad = { active: true, video: v, count: 0, saved: 0, lastJumpAt: 0, fallback: false, prevMuted: v.muted, prevRate: v.playbackRate, startedAt: now };
        log("on-demand ad break started");
      }
      const a = state.ad;
      const d = v.duration;
      // Never jump a full episode if the ad flag outlives the separate clip.
      if (!Number.isFinite(d) || d <= 1 || d > S.MAX_LEN || v.currentTime >= d - 1) return;
      const r = a.recent || [];
      const last4 = r.slice(-4);
      const restarting = last4.length === 4 && last4.every((x) => x.d === last4[0].d) && last4[3].at - last4[0].at < 4000;
      if (!a.fallback && (a.count >= MAX_JUMPS_PER_BREAK || restarting)) {
        a.fallback = true;
        log("jumping isn't ending the ads; switching to mute + 16x");
      }
      if (a.fallback) {
        if (!v.muted) v.muted = true;
        if (v.playbackRate !== 16) {
          try { v.playbackRate = 16; } catch (_) { /* some players cap the rate */ }
        }
        return;
      }
      if (now - a.lastJumpAt < 700) return;
      a.saved += d - v.currentTime;
      a.count++;
      a.lastJumpAt = now;
      (a.recent = a.recent || []).push({ at: now, d: Math.round(d) });
      log("jumping on-demand ad to its end (" + Math.round(d) + "s ad)");
      try { v.currentTime = d - 0.05; } catch (_) { a.fallback = true; }
      return;
    }

    if (!adShowing && ad.active) {
      restoreAd();
      const seconds = ad.fallback ? (now - ad.startedAt) / 1000 * 15 / 16 : ad.saved;
      const n = ad.fallback ? 0 : ad.count;
      if (n > 0 || ad.fallback) {
        bumpStats({ adsSkipped: Math.max(1, n), secondsSaved: Math.max(0, seconds) });
        showNotice({ summary: true, message: ad.fallback
          ? "Fast-forwarded the ad break (muted, 16× speed)."
          : "Skipped " + n + " ad" + (n === 1 ? "" : "s") + " (" + S.formatTime(seconds) + ")." });
      }
      log("on-demand ad break over");
    }
  }

  // ---------- marking ----------

  // Playback time right now (time messages arrive every 250 ms).
  function timeNow() {
    if (!Number.isFinite(state.time)) return NaN;
    if (state.paused !== false) return state.time;
    return state.time + ((Date.now() - state.timeAt) / 1000) * (state.playbackRate || 1);
  }

  function startOrEndMark() {
    const t = timeNow();
    if (!settings.enabled || !matchesRecording(state.videoId) || state.info.isLive ||
        !Number.isFinite(t) || document.querySelector("#movie_player.ad-showing")) return;
    if (!state.mark) {
      state.mark = { phase: "started", start: Math.round(t * 10) / 10 };
    } else if (state.mark.phase === "started") {
      state.mark.end = Math.round(t * 10) / 10;
      state.mark.phase = "review";
      validateMark();
      hideNotice();
      const v = mainVideo();
      if (v && !v.paused) v.pause();
    }
    render();
  }

  function validateMark() {
    const m = state.mark;
    if (m) {
      m.saveError = "";
      m.error = S.checkMark(m.start, m.end, duration());
    }
  }

  function nudge(which, delta) {
    const m = state.mark;
    if (!m) return;
    m[which] = Math.max(0, Math.round((m[which] + delta) * 10) / 10);
    if (which === "start") m.startExact = false;
    validateMark();
    render();
  }

  function previewAt(t) {
    toPage({ type: "seek", time: Math.max(0, t) });
    const v = mainVideo();
    if (v && v.paused) v.play().catch(() => {});
  }

  function cancelMark() {
    state.mark = null;
    render();
  }

  async function submitMark(share) {
    const m = state.mark;
    const vid = state.videoId;
    if (!m || m.phase !== "review" || m.error || m.submitting || !matchesRecording(vid)) return;
    if (share && !settings.useCommunity) return;
    m.submitting = true;
    render();
    const data = { start: m.start, end: m.end, duration: duration(), channelId: state.info.channelId };
    try {
      if (share) {
        const res = await chrome.runtime.sendMessage({ type: "submit", videoId: vid, ...data });
        if (!res?.ok) throw new Error(res?.error);
        bumpStats({ submissions: 1 });
      } else {
        const saved = { ...data, title: state.info.title, savedAt: new Date().toISOString() };
        const { localSegments: fresh = {} } = await chrome.storage.local.get("localSegments");
        fresh[vid] = [...(fresh[vid] || []), saved];
        await chrome.storage.local.set({ localSegments: fresh });
      }
      if (m !== state.mark) return;
      state.mark = null;
      showNotice({ message: share ? "Shared this commercial break." : "Saved this break on this device." });
      if (share) loadCommunity(true);
      render();
    } catch (e) {
      if (m !== state.mark) return;
      m.submitting = false;
      m.saveError = share ? friendlyError(e.message) : "Could not save this break. Check Chrome storage.";
      render();
    }
  }

  function friendlyError(code) {
    if (!code) return "Something went wrong. Please try again.";
    if (/rate_limited/.test(code)) return "You've shared a lot recently. Please try again in a while.";
    if (/banned/.test(code)) return "Submissions from this browser are blocked.";
    if (/too_many/.test(code)) return "This recording already has a lot of marked breaks.";
    if (/invalid/.test(code)) return "The server didn't accept those times. Please double-check them.";
    return "Couldn't reach the CommercialBlock server. Please try again.";
  }

  async function vote(ids, value) {
    if (!settings.useCommunity || !matchesRecording(state.videoId)) return;
    const targets = ids.filter((id) => !String(id).startsWith("yt-") && !String(id).startsWith("local-"));
    for (const id of targets) {
      if (myVotes[id] === value) continue;
      try {
        const res = await chrome.runtime.sendMessage({ type: "vote", segmentId: id, value });
        if (res && res.ok) {
          myVotes[id] = value;
          bumpStats({ votes: 1 });
        } else {
          log("vote failed", res && res.error);
        }
      } catch (e) {
        log("vote failed", e);
      }
    }
    chrome.storage.local.set({ myVotes }).catch(() => {});
  }

  // ---------- UI ----------

  let root, bar, markBtn, markSub, cancelBtn, review, notice, noticeTimer;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function buildUI() {
    root = el("div", "cb-root");
    root.id = "commercialblock-root";

    bar = el("div", "cb-bar");
    markBtn = el("button", "cb-btn cb-mark");
    markBtn.type = "button";
    markBtn.title = "Mark a commercial break (shortcut: ;)";
    markBtn.addEventListener("click", (e) => { e.stopPropagation(); startOrEndMark(); });
    markSub = el("span", "cb-mark-sub");
    cancelBtn = el("button", "cb-btn cb-icon", "✕");
    cancelBtn.type = "button";
    cancelBtn.title = "Cancel marking (Esc)";
    cancelBtn.addEventListener("click", (e) => { e.stopPropagation(); cancelMark(); });
    bar.append(markBtn, markSub, cancelBtn);

    review = el("div", "cb-review");
    notice = el("div", "cb-notice");
    notice.addEventListener("mouseenter", () => clearTimeout(noticeTimer));
    notice.addEventListener("mouseleave", () => {
      if (notice.classList.contains("cb-visible")) scheduleNoticeHide(3000);
    });

    // Keep YouTube TV from treating clicks on our UI as player clicks.
    for (const n of [bar, review, notice]) {
      n.addEventListener("mousedown", (e) => e.stopPropagation());
      n.addEventListener("pointerdown", (e) => e.stopPropagation());
    }
    root.append(bar, review, notice);
  }

  function mainVideo() {
    return document.querySelector("#movie_player video, .html5-video-container video");
  }

  function playerRect() {
    const p = document.querySelector("#movie_player");
    let r = p && p.getBoundingClientRect();
    if (!r || r.width < 200 || r.height < 100) {
      const v = mainVideo();
      r = v && v.getBoundingClientRect();
    }
    return r && r.width >= 200 && r.height >= 100 ? r : null;
  }

  function ensureAttached() {
    const host = document.fullscreenElement || document.body;
    if (host && root.parentNode !== host) host.appendChild(root);
  }

  function render() {
    if (!root) return;
    if (!settings.enabled || !state.videoId || state.info.isLive) {
      root.remove();
      return;
    }
    ensureAttached();
    const rect = playerRect();
    if (!rect) {
      root.style.display = "none";
      return;
    }
    root.style.display = "block";
    root.style.left = rect.left + "px";
    root.style.top = rect.top + "px";
    root.style.width = rect.width + "px";
    root.style.height = rect.height + "px";

    const m = state.mark;
    const active = Date.now() - state.lastMouse < 3000;
    bar.classList.toggle("cb-visible", !!m || active);

    if (!m) {
      markBtn.textContent = "⏺ Mark commercial";
      markSub.textContent = "";
      cancelBtn.style.display = "none";
    } else if (m.phase === "started") {
      markBtn.textContent = "⏹ Commercial ends here";
      markSub.textContent = "started at " + S.formatTime(m.start);
      cancelBtn.style.display = "";
    } else {
      markBtn.textContent = "Reviewing…";
      markSub.textContent = "";
      cancelBtn.style.display = "";
    }
    markBtn.disabled = !!(m && m.phase === "review");

    renderReview();
    renderMarkers();
  }

  function renderReview() {
    const m = state.mark;
    if (!m || m.phase !== "review") {
      review.classList.remove("cb-visible");
      review.replaceChildren();
      review.dataset.key = "";
      return;
    }
    const key = [m.start, m.end, m.error, m.saveError, m.submitting, m.startExact, settings.useCommunity].join("|");
    if (review.dataset.key === key) return;
    review.dataset.key = key;

    const title = el("div", "cb-review-title", "Mark this commercial break");
    const row = (label, which) => {
      const r = el("div", "cb-row");
      const mk = (txt, delta) => {
        const b = el("button", "cb-btn cb-small cb-nudge", txt);
        b.title = "Move the " + which + " " + Math.abs(delta) + (Math.abs(delta) === 1 ? " second " : " seconds ") + (delta < 0 ? "earlier" : "later");
        b.addEventListener("click", () => nudge(which, delta));
        return b;
      };
      const watch = el("button", "cb-btn cb-small", "▶");
      watch.title = which === "start" ? "Play from just before the start" : "Play from just before the end";
      watch.addEventListener("click", () => previewAt(m[which] - 3));
      r.append(el("span", "cb-label", label), mk("−5", -5), mk("−1", -1),
        el("span", "cb-time", S.formatTime(m[which])), mk("+1", 1), mk("+5", 5), watch);
      return r;
    };
    const len = el("div", "cb-len", "Length: " + S.formatTime(Math.max(0, m.end - m.start)));
    const snap = S.snapSuggestion(m.start, m.end, m.startExact);
    let snapRow = null;
    if (snap) {
      snapRow = el("div", "cb-snap");
      const btn = el("button", "cb-btn cb-small", "Make it exactly " + S.formatTime(snap.target));
      btn.title = "Commercials run in 15-second blocks, so breaks are usually an exact length. This moves the " +
        (snap.start !== m.start ? "start" : "end") + " to " + S.formatTime(snap.start !== m.start ? snap.start : snap.end) + ".";
      btn.addEventListener("click", () => {
        m.start = snap.start;
        m.end = snap.end;
        validateMark();
        render();
      });
      snapRow.append(btn, el("span", "cb-snap-why", "Breaks are usually an exact length"));
    }
    const err = el("div", "cb-error", m.error || m.saveError || "");
    const actions = el("div", "cb-actions");
    function addAction(label, share) {
      const btn = el("button", share ? "cb-btn" : "cb-btn cb-primary", label);
      btn.disabled = !!(m.error || m.submitting);
      btn.addEventListener("click", event => { if (event.isTrusted) submitMark(share); });
      actions.append(btn);
    }
    addAction("Save locally", false);
    if (settings.useCommunity) addAction("Share with community", true);
    const cancel = el("button", "cb-btn", "Cancel");
    cancel.addEventListener("click", cancelMark);
    actions.append(cancel);
    const hint = el("div", "cb-hint", m.fromYouTube
      ? "The start is where YouTube TV's marker was, but commercials may have begun earlier. Press ▶ next to Start to check, and move it back if needed."
      : "Tip: press ▶ to make sure the show isn't cut off.");
    if (m.fromYouTube) hint.classList.add("cb-hint-warn");
    review.replaceChildren(...[title, row("Start", "start"), row("End", "end"), len, snapRow, err, actions, hint].filter(Boolean));
    if (m.submitting) review.querySelectorAll("button").forEach(b => { b.disabled = true; });
    review.classList.add("cb-visible");
  }

  function showNotice(opts) {
    if (!settings.showNotice && (opts.summary || (!opts.failed && !opts.message))) return;
    clearTimeout(noticeTimer);
    const parts = [];
    if (opts.failed) {
      parts.push(el("span", "cb-notice-text", "YouTube TV didn't allow skipping this commercial."));
    } else if (opts.message) {
      parts.push(el("span", "cb-notice-text", opts.message));
    } else {
      const r = opts.range;
      const src = r.listedStart != null && opts.from < r.listedStart ? "Clustered ads" :
        r.sources.map(source => ({ youtube: "YouTube TV", community: "community", local: "saved" })[source]).join(" + ");
      parts.push(el("span", "cb-notice-text", "Skipped commercial (" + S.formatTime(opts.saved) + ") · " + src));
      const undo = el("button", "cb-btn cb-small", "Undo");
      undo.addEventListener("click", () => {
        clusterLog?.event("undo", state.time);
        ignoreRange(r);
        toPage({ type: "seek", time: Math.max(0, opts.from - 0.5) });
        hideNotice();
      });
      parts.push(undo);
      if (r.sources.length === 1 && r.sources.includes("youtube")) {
        // YouTube TV's list often covers only the first minute of a longer
        // break. Let the viewer extend it to where the show really returns.
        const more = el("button", "cb-btn cb-small cb-primary", "Still ads?");
        more.title = "The commercials kept going. Click, then press ; (or the button at the top right) when the show comes back.";
        more.addEventListener("click", () => {
          // YouTube TV's marker can sit anywhere inside the real break, so the
          // start is only a first guess; the review panel asks to check it.
          state.mark = { phase: "started", start: Math.round(r.start * 10) / 10, fromYouTube: true };
          state.lastMouse = Date.now();
          notice.replaceChildren(el("span", "cb-notice-text", "OK. Press ; or click “Commercial ends here” when the show comes back."));
          scheduleNoticeHide(8000);
          render();
        });
        parts.push(more);
      }
      const communityIds = r.ids.filter((id) => !String(id).startsWith("yt-") && !String(id).startsWith("local-"));
      if (communityIds.length) {
        const up = el("button", "cb-btn cb-small", "👍");
        const down = el("button", "cb-btn cb-small", "👎");
        up.title = "This was a commercial";
        down.title = "This was NOT a commercial (or the times are wrong)";
        const cast = async (event, value) => {
          if (!event.isTrusted || !settings.useCommunity) return;
          up.disabled = down.disabled = true;
          if (value === -1) {
            ignoreRange(r);
            toPage({ type: "seek", time: Math.max(0, opts.from - 0.5) });
          }
          await vote(communityIds, value);
          const accepted = communityIds.every(id => myVotes[id] === value);
          (value === 1 ? up : down).textContent = accepted ? "Voted" : "Vote failed";
          scheduleNoticeHide(1800);
        };
        up.addEventListener("click", e => cast(e, 1));
        down.addEventListener("click", e => cast(e, -1));
        parts.push(up, down);
      }
      const close = el("button", "cb-btn cb-notice-close", "✕");
      close.type = "button";
      close.title = "Close skip notice";
      close.setAttribute("aria-label", close.title);
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        hideNotice();
      });
      parts.push(close);
    }
    notice.replaceChildren(...parts);
    notice.classList.add("cb-visible");
    const youtubeOnly = opts.range && !opts.range.sources.includes("community");
    scheduleNoticeHide(opts.failed ? 8000 : youtubeOnly ? 15000 : 6000);
  }

  function scheduleNoticeHide(ms) {
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(hideNotice, ms);
  }

  function hideNotice() {
    clearTimeout(noticeTimer);
    notice.classList.remove("cb-visible");
  }

  function renderMarkers() {
    const dur = duration();
    const timelines = document.querySelectorAll(".ytu-ss-timeline");
    const m = state.mark;
    const pending = m ? [m.start, m.phase === "review" ? m.end : state.time] : null;
    const key = [settings.showMarkers, settings.useYouTube, dur, state.ranges.map((r) => r.key + ":" + r.start + "-" + r.end).join(","), pending && pending.map((x) => Math.round(x)).join("-")].join("|");
    timelines.forEach((tl) => {
      let box = tl.querySelector(":scope > .cb-markers");
      if (!box) {
        box = el("div", "cb-markers");
        if (getComputedStyle(tl).position === "static") tl.style.position = "relative";
        tl.appendChild(box);
      }
      if (box.dataset.key === key) return;
      box.dataset.key = key;
      box.replaceChildren();
      if (!settings.showMarkers || !dur) return;
      const add = (start, end, cls) => {
        const s = el("div", "cb-marker " + cls);
        s.style.left = (Math.max(0, start) / dur) * 100 + "%";
        s.style.width = (Math.max(0.2, end - start) / dur) * 100 + "%";
        box.appendChild(s);
      };
      // Green: community breaks (full height). Yellow: YouTube TV's own breaks,
      // drawn as a thinner stripe on top so both stay visible when they overlap.
      for (const r of state.ranges) {
        if (r.listedStart != null) add(r.start, r.listedStart, "cb-cluster");
        if (r.sources.includes("community") || r.sources.includes("local")) add(r.start, r.end, "cb-community");
      }
      if (settings.useYouTube && state.info) {
        const overlapsGreen = (p) => state.ranges.some((r) => (r.sources.includes("community") || r.sources.includes("local")) && p.start < r.end && p.end > r.start);
        for (const p of state.info.placements) add(p.start, p.end, overlapsGreen(p) ? "cb-youtube cb-youtube-thin" : "cb-youtube");
      }
      if (pending && pending[1] > pending[0]) add(pending[0], pending[1], "cb-pending");
    });
  }

  // ---------- input ----------

  document.addEventListener("mousemove", (e) => {
    const r = root?.isConnected && root.style.display !== "none" ? root.getBoundingClientRect() : null;
    if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
      state.lastMouse = Date.now();
    }
  }, { passive: true });

  document.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.repeat || !settings.enabled || !state.videoId || state.info.isLive) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === ";" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      startOrEndMark();
    } else if (e.key === "Escape" && state.mark) {
      cancelMark();
    }
  }, true);

  document.addEventListener("fullscreenchange", () => render());
  window.addEventListener("resize", () => render(), { passive: true });

  // ---------- popup + settings ----------

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.type === "status") {
      sendResponse({
        logSize: clusterLog?.length || 0,
        logSummary: clusterLog?.summary || "",
        videoId: state.videoId,
        title: state.info?.title || "",
        youtubeList: state.info?.placements || [],
        startOnlyCount: state.info?.startOnly.length || 0,
        clusters: state.ranges.filter(r => r.listedStart != null)
          .map(({ start, listedStart, end }) => ({ start, listedStart, end })),
        communityBreaks: state.communityPicked.length,
        localBreaks: state.local.length,
        communityStatus: state.communityStatus,
        fallback: !!state.info?.fallback,
        isLive: !!state.info?.isLive,
        allowSeeking: state.allowSeeking
      });
    } else if (msg?.type === "clearClusterLog") {
      clusterLog = null;
      sendResponse({ cleared: true });
    } else if (msg?.type === "startClusterLog" || msg?.type === "downloadClusterLog") {
      if (!canDiagnose()) { sendResponse(null); return; }
      if (msg.type === "startClusterLog") clusterLog = Diagnostics.start();
      const session = clusterLog || Diagnostics.start();
      recordClusters(session);
      sendResponse(msg.type === "startClusterLog" ? { started: true } : {
        version: chrome.runtime.getManifest().version_name,
        ...session.report(state.time)
      });
    } else if (msg?.type === "refresh") {
      loadCommunity(true).then(() => sendResponse(true));
      return true;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !root) return;
    if (changes.settings) {
      const before = settings;
      settings = { ...DEFAULTS, ...changes.settings.newValue };
      if (before.enabled !== settings.enabled) {
        resetRecording();
        toPage({ type: settings.enabled ? "hello" : "stop" });
      }
      if (!settings.skipOnDemandAds && state.ad.active) restoreAd();
      if (before.useCommunity !== settings.useCommunity) {
        hideNotice();
        loadCommunity();
      }
      if (!settings.showNotice) hideNotice();
      rebuild();
    }
    if (changes.localSegments) {
      localSegments = changes.localSegments.newValue || {};
      rebuild();
    }
  });

  // ---------- start ----------

  chrome.storage.local.get(["settings", "myVotes", "localSegments"]).then((data) => {
    settings = { ...DEFAULTS, ...(data.settings || {}) };
    myVotes = data.myVotes || {};
    localSegments = data.localSegments || {};
  }).catch(() => {}).finally(() => {
    buildUI();
    if (settings.enabled) toPage({ type: "hello" });
    setInterval(render, 1000);
    setInterval(adCheck, 250);
  });
})();
