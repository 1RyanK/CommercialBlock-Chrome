// A clean, temporary Chromium profile with the actual extension, no YouTube TV account.
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

async function run() {
  const extension = path.resolve(__dirname, "../extension");
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension]
  });
  try {
    context.setDefaultTimeout(10000);
    const errors = [];
    const unexpected = [];
    context.on("weberror", error => errors.push(error.error().message));
    const url = "https://tv.youtube.com/watch/dvrTest1234";
    const secondUrl = "https://tv.youtube.com/watch/dvrTest5678";
    await context.route(/^https?:/, route => {
      if ([url, secondUrl].includes(route.request().url())) {
        return route.fulfill({ path: path.join(__dirname, "fake-player.html"), contentType: "text/html" });
      }
      if (!route.request().url().endsWith("/favicon.ico")) unexpected.push(route.request().url());
      return route.abort();
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    assert.ok(id, "MV3 service worker registered");
    const page = await context.newPage();
    await page.goto(url);
    const message = type => worker.evaluate(async type => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return chrome.tabs.sendMessage(tab.id, { type });
    }, type);
    const status = () => message("status");
    const play = fields => page.evaluate(fields => Object.assign(window.fake, fields), fields);
    const count = () => page.evaluate(() => fake.seeks.length);
    await page.locator(".cb-marker.cb-youtube").waitFor();
    const info = await status();
    assert.equal(info.title, "Sample recording");
    assert.equal(info.youtubeList.length, 1);
    assert.equal(info.communityStatus, "off");
    assert.equal(info.logSize, 0);
    const snapshot = await message("downloadClusterLog");
    assert.equal(snapshot.changes.length, 1);
    assert.equal(snapshot.changes[0].counts.preRoll, 1);
    assert.equal(snapshot.changes[0].clustering, false);
    assert.equal((await status()).logSize, 0, "a snapshot does not start logging");
    assert.equal(await page.evaluate(() => typeof globalThis.CBSegments), "undefined", "isolated scripts stay out of MAIN");
    console.log("PASS manifest, isolated content script, page bridge, worker and messaging");

    await play({ t: 142 });
    await page.waitForTimeout(600);
    assert.equal(await count(), 0, "paused");
    await play({ playing: true, allowSeeking: false });
    await page.waitForTimeout(600);
    assert.equal(await count(), 0, "seeking disabled");
    await play({ allowSeeking: true, seekableEnd: 160 });
    await page.waitForTimeout(600);
    assert.equal(await count(), 0, "too near live edge");
    await play({ seekableEnd: 1865 });
    await page.waitForFunction(() => fake.t > 200.79 && fake.t < 201);
    const notice = page.locator(".cb-notice");
    const closeNotice = notice.getByRole("button", { name: "Close skip notice" });
    await closeNotice.click();
    await notice.waitFor({ state: "hidden", timeout: 1000 });
    await page.waitForTimeout(2400); // Allow the player to confirm the skip.
    assert.equal(await count(), 1, "closing the notice never seeks back");
    assert.ok(await page.evaluate(() => fake.playing && fake.t > 200.79 && fake.t < 201));

    // Replaying the same break should still skip it and offer Undo.
    await play({ t: 142, seeks: [] });
    await page.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(() => fake.seeks.length >= 2);
    await page.waitForTimeout(2400);
    assert.equal(await count(), 2, "Undo is sticky");
    assert.equal(await page.evaluate(() => fake.t), 141.5);
    console.log("PASS pause, seek limits, dismissing a skip notice, repeat skip and Undo");

    await play({ t: 450, playing: false });
    await page.waitForTimeout(600);
    await page.keyboard.press(";");
    await page.getByText("Commercial ends here", { exact: false }).waitFor();
    await play({ t: 510 });
    await page.waitForTimeout(600);
    await page.keyboard.press(";");
    assert.equal(await page.getByText("Share with community").count(), 0);
    await page.getByRole("button", { name: "Save locally" }).click();
    await page.locator(".cb-marker.cb-community").waitFor();
    assert.equal((await status()).localBreaks, 1);
    await page.mouse.move(0, 0);
    await play({ playing: true, t: 452 });
    await page.waitForFunction(() => fake.t > 510 && fake.t < 511);
    await closeNotice.waitFor();
    await notice.waitFor({ state: "hidden", timeout: 20000 });
    assert.equal((await status()).localBreaks, 1, "auto-hide keeps the saved break");
    await page.evaluate(() => { document.querySelector(".skip-ad-button").hidden = false; });
    await page.waitForFunction(() => fake.adClicks === 1);
    console.log("PASS local marking, saved skip, automatic notice dismissal and player Skip ad control");

    await message("startClusterLog");
    assert.equal((await status()).logSize, 1);
    await page.evaluate(next => history.pushState(null, "", next), secondUrl);
    await page.locator(".cb-marker").first().waitFor({ state: "detached" });
    assert.equal((await status()).videoId, null);
    assert.equal((await status()).logSize, 0, "changing recordings clears the log");
    await play({ id: "dvrTest5678", t: 142, blocked: true, seeks: [] });
    await page.getByText("didn't allow skipping", { exact: false }).waitFor();
    await page.waitForTimeout(800);
    assert.equal(await count(), 2, "bounded retry");
    assert.equal((await status()).localBreaks, 0);
    console.log("PASS recording changes, stale player protection and bounded retries");

    await play({ live: true, blocked: false, seeks: [], t: 142 });
    await page.locator(".cb-root").waitFor({ state: "detached" });
    assert.ok((await status()).isLive);
    await page.waitForTimeout(650);
    assert.equal(await count(), 0, "live playback left alone");
    await play({ live: false });
    await page.getByRole("button", { name: "Still ads?" }).click();
    await play({ playing: false, t: 322.3 });
    await page.waitForTimeout(600);
    await page.keyboard.press(";");
    await page.getByRole("button", { name: "Make it exactly 3:00" }).click();
    assert.equal(await page.locator(".cb-len").textContent(), "Length: 3:00");
    await page.keyboard.press("Escape");
    await page.locator(".cb-review").waitFor({ state: "hidden" });
    console.log("PASS live safety, partial breaks, time correction and cancel");

    const popup = await context.newPage();
    await popup.goto("chrome-extension://" + id + "/popup/popup.html");
    await popup.locator("#saved-list .times").waitFor();
    assert.ok(await popup.locator("#enabled").isChecked());
    assert.ok(!await popup.locator("#useCommunity").isChecked());
    assert.ok(await popup.locator("#upload").isHidden());
    const [download] = await Promise.all([popup.waitForEvent("download"), popup.locator("#export").click()]);
    const data = JSON.parse(require("node:fs").readFileSync(await download.path(), "utf8"));
    assert.equal(data.breaks[0].start, 450);
    assert.equal(data.breaks[0].end, 510);
    await popup.locator("button.del").click();
    await popup.locator("#saved-list .times").waitFor({ state: "detached" });

    // Exercise the actual setting and the page bridge with two incomplete cues.
    const toggle = popup.locator("#clusterStarts");
    assert.equal(await toggle.isChecked(), false);
    await page.bringToFront();
    await page.reload();
    await page.locator(".cb-marker.cb-youtube").waitFor();
    const timed = { offsetStartMilliseconds: "1260000", offsetEndMilliseconds: "1290000" };
    const earlier = [
      { offsetStartMilliseconds: 1230000, offsetEndMilliseconds: "-1" },
      timed,
      { offsetStartMilliseconds: "1200000" }
    ];
    const cluster = page.locator(".cb-marker.cb-cluster");
    await play({ playing: true, t: 1201, extraOffsets: earlier });
    await page.waitForTimeout(800);
    assert.equal((await status()).startOnlyCount, 2);
    assert.equal(await count(), 0, "default skips only timed ads");
    assert.equal(await cluster.count(), 0);
    await play({ playing: false });
    await page.waitForTimeout(500);
    await toggle.check();
    await cluster.waitFor();
    await popup.reload();
    await popup.locator("#clusterStarts:checked").waitFor();
    await page.bringToFront();
    await popup.locator("#cluster-list").filter({ hasText: "20:00–21:30 (listed at 21:00)" }).waitFor();
    assert.deepEqual((await status()).clusters, [{ start: 1200, listedStart: 1260, end: 1290 }]);
    // Keep the DVR tab active while using the popup as a separate test page.
    await popup.locator("summary").evaluate(el => el.click());
    const clickLog = async id => {
      await page.bringToFront();
      await popup.locator("#log-" + id + ":enabled").waitFor();
      await popup.locator("#log-" + id).evaluate(el => el.click());
    };
    await clickLog("start");
    await popup.locator("#log-clear").waitFor();
    assert.equal((await status()).logSize, 1);
    await popup.locator("#useYouTube").uncheck();
    await cluster.waitFor({ state: "detached" });
    await popup.locator("#clusterStarts:disabled").waitFor();
    await popup.locator("#useYouTube").check();
    await cluster.waitFor();
    // The timed portion stays identical when open starts disappear or arrive late.
    await play({ extraOffsets: [timed, { offsetStartMilliseconds: "private-field" },
      { offsetStartMilliseconds: "1150000", offsetEndMilliseconds: "1100000" }] });
    await cluster.waitFor({ state: "detached" });
    const missed = (await message("downloadClusterLog")).changes.at(-1);
    assert.match(missed.summary, /no usable extra/);
    assert.equal(missed.counts.invalidStart, 1);
    assert.equal(missed.counts.nonPositiveLength, 1);
    await play({ extraOffsets: earlier });
    await cluster.waitFor();
    assert.equal(await count(), 0, "paused playback is left alone");
    await play({ playing: true, seekableEnd: 1270 });
    await page.waitForTimeout(650);
    assert.equal(await count(), 0, "cluster end must be seekable");
    await play({ seekableEnd: 1865 });
    await page.waitForFunction(() => fake.t > 1290 && fake.t < 1291);
    await notice.getByText("Clustered ads", { exact: false }).waitFor();
    await notice.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(() => fake.t === 1200.5);
    const [diagnostics] = await Promise.all([popup.waitForEvent("download"), clickLog("download")]);
    assert.equal(diagnostics.suggestedFilename(), "commercialblock-diagnostics.json");
    const raw = require("node:fs").readFileSync(await diagnostics.path(), "utf8");
    assert.doesNotMatch(raw, /dvrTest|Sample recording|sample-channel|private-field|https?:|savedAt|userId|videoId/i);
    const report = JSON.parse(raw);
    assert.ok(report.changes.some(c => c.purpleMarkers === 1 && c.decisions.some(d => d.result === "clustered")));
    assert.ok(report.changes.some(c => c.counts.invalidStart === 1 && c.clusters === 0));
    assert.ok(report.events.some(e => e.action === "cluster_skip"));
    assert.equal(report.events.at(-1).action, "undo");
    await clickLog("clear");
    await popup.locator("#log-start").waitFor();
    assert.equal((await status()).logSize, 0);
    console.log("PASS private cluster log, rejected cues, marker counts, export, clear and navigation reset");
    await toggle.uncheck();
    await cluster.waitFor({ state: "detached" });
    await play({ t: 1261 });
    await page.waitForTimeout(2000);
    assert.equal(await count(), 2, "Undo covers the timed portion with clustering off");
    console.log("PASS optional clustering, timing updates, markers, seek limits and Undo");

    await popup.locator(".slider").click();
    await page.locator(".cb-marker").first().waitFor({ state: "detached" });
    await popup.close();
    await page.bringToFront();
    await page.reload();
    assert.equal(page.url(), secondUrl);
    await play({ t: 142, playing: true });
    await page.waitForTimeout(1000);
    assert.equal(await count(), 0);
    assert.equal((await status()).videoId, null);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log("PASS popup, JSON export, delete, pause and setting persistence");
  } finally {
    await context.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
