// Adapted from Callofdutygamer1950/CommercialBlock (GPL-3.0), 2026-12-24.
"use strict";

const KEYS = Object.keys(CB_DEFAULTS);
const $ = id => document.getElementById(id);
const fmt = CBSegments.formatTime;
const COMMUNITY_PERMISSION = { origins: chrome.runtime.getManifest().optional_host_permissions };
let current = { videoId: null, title: "" };
let sharing = false;

function preferences() {
  return Object.fromEntries(KEYS.map(key => [key, $(key).checked]));
}

function showMode(message) {
  const { enabled, useCommunity, useYouTube } = preferences();
  document.body.classList.toggle("off", !enabled);
  $("clusterStarts").disabled = !useYouTube;
  $("cluster-info").textContent = useYouTube
    ? "Skip earlier when ad starts are 15 or 30 seconds apart. This can skip part of a show."
    : "Turn on DVR breaks above to use clustering.";
  $("server").textContent = message || (!enabled ? "Paused" : useCommunity ? "Community access enabled" : "Local only");
  $("upload").hidden = !enabled || !useCommunity;
}

async function loadSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  const prefs = { ...CB_DEFAULTS, ...settings };
  if (prefs.useCommunity && !await chrome.permissions.contains(COMMUNITY_PERMISSION)) {
    prefs.useCommunity = false;
    await chrome.storage.local.set({ settings: prefs });
  }
  for (const key of KEYS) {
    $(key).checked = prefs[key];
    $(key).addEventListener("change", save);
  }
  showMode();
}

async function save(event) {
  const community = $("useCommunity");
  const changingAccess = event.target === community;
  let message = "";
  try {
    if (changingAccess && community.checked) {
      // A permission prompt must be requested directly from a user gesture.
      community.disabled = true;
      const granted = await chrome.permissions.request(COMMUNITY_PERMISSION);
      community.checked = granted;
      if (!granted) message = "Access declined. Saved breaks still work locally.";
    }
    const settings = preferences();
    await chrome.storage.local.set({ settings });
    if (changingAccess && !settings.useCommunity) await chrome.permissions.remove(COMMUNITY_PERMISSION);
    showMode(message);
    await loadCurrent();
  } catch (_) {
    if (changingAccess) {
      community.checked = false;
      await chrome.storage.local.set({ settings: preferences() }).catch(() => {});
    }
    showMode("Could not update settings. Reopen the popup to check.");
  } finally {
    community.disabled = false;
  }
}

async function loadStats() {
  const { stats: s = {} } = await chrome.storage.local.get("stats");
  $("st-skips").textContent = String((s.skips || 0) + (s.adsSkipped || 0));
  $("st-saved").textContent = fmt(s.secondsSaved || 0);
  $("st-subs").textContent = String(s.submissions || 0);
}

async function renderSaved() {
  const { localSegments } = await chrome.storage.local.get("localSegments");
  const all = localSegments || {};
  const ids = Object.keys(all).filter((id) => (all[id] || []).length);
  ids.sort((a, b) => (b === current.videoId) - (a === current.videoId));
  const list = $("saved-list");
  list.replaceChildren();
  let total = 0;
  for (const id of ids) {
    const items = all[id];
    const head = document.createElement("li");
    head.className = "rec";
    const named = items.find((s) => s.title);
    head.textContent = (id === current.videoId ? current.title || "This recording" : named ? named.title : "Recording " + id) +
      (id === current.videoId ? "  (open now)" : "");
    list.appendChild(head);
    items.forEach(s => {
      total++;
      const li = document.createElement("li");
      const t = document.createElement("span");
      t.className = "times";
      t.textContent = fmt(s.start) + " → " + fmt(s.end) + "  (" + fmt(s.end - s.start) + ")";
      const del = document.createElement("button");
      del.className = "del";
      del.type = "button";
      del.textContent = "✕";
      del.title = "Delete this saved break";
      del.addEventListener("click", async () => {
        const fresh = (await chrome.storage.local.get("localSegments")).localSegments || {};
        const index = (fresh[id] || []).findIndex(mark => mark.savedAt === s.savedAt && mark.start === s.start && mark.end === s.end);
        if (index >= 0) fresh[id].splice(index, 1);
        if (fresh[id] && !fresh[id].length) delete fresh[id];
        await chrome.storage.local.set({ localSegments: fresh });
        renderSaved();
      });
      li.append(t, del);
      list.appendChild(li);
    });
  }
  $("saved").hidden = total === 0 && !$("saved-msg").textContent;
  $("export").disabled = total === 0;
  $("upload").disabled = sharing || total === 0;
}

async function exportSaved() {
  const { localSegments } = await chrome.storage.local.get("localSegments");
  const all = localSegments || {};
  const breaks = [];
  for (const id of Object.keys(all)) {
    for (const s of all[id] || []) {
      breaks.push({
        recordingId: id,
        recordingUrl: "https://tv.youtube.com/watch/" + id,
        title: s.title || (id === current.videoId ? current.title : ""),
        start: s.start,
        end: s.end,
        startTime: fmt(s.start),
        endTime: fmt(s.end),
        length: fmt(s.end - s.start),
        recordingLengthSeconds: s.duration || null,
        savedAt: s.savedAt || null
      });
    }
  }
  const data = { app: "CommercialBlock", version: 1, exportedAt: new Date().toISOString(), breaks };
  downloadJSON(data, "commercialblock-saved-breaks-" + new Date().toISOString().slice(0, 10) + ".json");
  $("saved-msg").textContent = "Downloaded " + breaks.length + " break" + (breaks.length === 1 ? "" : "s") + ".";
}

function downloadJSON(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function clusterLogAction(action) {
  const result = $("log-result");
  result.textContent = "";
  const report = await sendToTab(action);
  if (!report) {
    result.textContent = "Open a DVR recording and refresh the YouTube TV tab.";
    return;
  }
  if (action === "downloadClusterLog" && report.changes?.length) {
    downloadJSON(report, "commercialblock-diagnostics.json");
    result.textContent = $("logging").hidden ? report.changes.at(-1).summary : "Downloaded the log.";
  }
  await loadCurrent();
}

async function uploadSaved() {
  if (sharing || !$("useCommunity").checked || !$("enabled").checked) return;
  if (!confirm("Share all saved breaks with the original community server? This sends recording IDs, times, lengths, channel IDs and a random ID. Successful shares will be removed from this device.")) return;
  sharing = true;
  $("upload").disabled = true;
  $("saved-msg").textContent = "Sharing… Keep this popup open.";
  let shared = 0;
  let failed = 0;
  try {
    const { localSegments: batch = {} } = await chrome.storage.local.get("localSegments");
    for (const [videoId, marks] of Object.entries(batch)) {
      for (const mark of marks) {
        const result = await chrome.runtime.sendMessage({
          type: "submit", videoId, start: mark.start, end: mark.end,
          duration: mark.duration || null, channelId: mark.channelId || ""
        }).catch(() => null);
        if (!result?.ok) {
          failed++;
          continue;
        }
        // Re-read after each network call so newly saved breaks aren't discarded.
        const { localSegments = {}, stats = {} } = await chrome.storage.local.get(["localSegments", "stats"]);
        const list = localSegments[videoId] || [];
        const index = list.findIndex(s => s.savedAt === mark.savedAt && s.start === mark.start && s.end === mark.end);
        if (index >= 0) list.splice(index, 1);
        if (!list.length) delete localSegments[videoId];
        stats.submissions = (stats.submissions || 0) + 1;
        await chrome.storage.local.set({ localSegments, stats });
        shared++;
      }
    }
    $("saved-msg").textContent = "Shared " + shared + "." + (failed ? " " + failed + " still saved locally." : "");
    if (shared && current.videoId) await sendToTab("refresh");
  } catch (_) {
    $("saved-msg").textContent = "Sharing stopped. Review your saved breaks.";
  } finally {
    sharing = false;
    await Promise.all([loadStats(), renderSaved()]);
  }
}

async function sendToTab(type) {
  // Only the active tab ID is needed. No tabs permission or URL inspection.
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) return await chrome.tabs.sendMessage(tab.id, { type }, { frameId: 0 });
  } catch (_) {
    // A tab outside YouTube TV, or a tab opened before installation, has no listener.
  }
  return null;
}

async function loadCurrent() {
  const enabled = $("enabled").checked;
  const st = enabled ? await sendToTab("status") : null;
  const ready = !!st?.videoId && !st.isLive;
  const logging = ready && st.logSize > 0;
  if (current.videoId !== (ready ? st.videoId : null)) $("log-result").textContent = "";
  $("logging").hidden = !logging;
  $("log-start").hidden = logging;
  $("log-start").disabled = !ready;
  $("log-download").disabled = !ready;
  $("log-clear").hidden = !logging;
  $("log-status").textContent = !ready ? "Play a DVR recording to collect a log." :
    logging ? "Logging · " + st.logSummary : "";
  $("now-empty").hidden = ready;
  $("now-info").hidden = !ready;
  if (!ready) {
    current = { videoId: null, title: "" };
    $("now-empty").textContent = !enabled ? "CommercialBlock is paused."
      : st?.isLive ? "Live broadcast. Open a DVR recording to skip breaks."
      : st ? "Waiting for a recording to load…"
      : "Open or reload a recording on tv.youtube.com to see its breaks.";
    return;
  }
  current = { videoId: st.videoId, title: st.title || "" };
  $("now-title").textContent = current.title || "This recording";
  const yt = st.youtubeList || [];
  $("yt-count").textContent = String(yt.length);
  $("local-count").textContent = String(st.localBreaks);
  $("cm-count").textContent = String(st.communityBreaks);
  $("yt-list").textContent = yt.map(p => fmt(p.start) + "–" + fmt(p.end)).join(", ");
  const clusters = st.clusters || [];
  const list = $("cluster-list");
  list.classList.toggle("matched", clusters.length > 0);
  list.textContent = "";
  if ($("clusterStarts").checked && $("useYouTube").checked && !st.fallback) {
    if (clusters.length) {
      list.textContent = "Earlier starts · " + clusters.map(c =>
        fmt(c.start) + "–" + fmt(c.end) + " (listed at " + fmt(c.listedStart) + ")").join(", ");
    } else {
      list.textContent = st.startOnlyCount ? "No matching clusters." : "No extra ad starts reported.";
    }
  }
  const notes = [];
  if (st.communityStatus === "error") notes.push("Community lookup failed. Local breaks still work.");
  if (st.communityStatus === "loading") notes.push("Loading community breaks…");
  if (st.fallback) notes.push("Player metadata unavailable.");
  if (!st.allowSeeking) notes.push("The player currently disallows seeking.");
  $("now-note").textContent = notes.join(" ");
}

$("export").addEventListener("click", exportSaved);
$("upload").addEventListener("click", uploadSaved);
$("log-start").addEventListener("click", () => clusterLogAction("startClusterLog"));
$("log-clear").addEventListener("click", () => clusterLogAction("clearClusterLog"));
$("log-download").addEventListener("click", () => clusterLogAction("downloadClusterLog"));
async function init() {
  await loadSettings();
  await Promise.all([loadCurrent(), loadStats()]);
  await renderSaved();
  setInterval(loadCurrent, 1500);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.stats) loadStats();
    if (changes.localSegments) renderSaved();
    if (changes.settings && !$("useCommunity").disabled) {
      const prefs = { ...CB_DEFAULTS, ...changes.settings.newValue };
      for (const key of KEYS) $(key).checked = prefs[key];
      showMode();
    }
  });
}

init().catch(() => showMode("Could not load extension settings. Try reloading CommercialBlock."));
