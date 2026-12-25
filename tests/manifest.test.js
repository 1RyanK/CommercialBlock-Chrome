const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ext = path.join(__dirname, "..", "extension");
const m = require("../extension/manifest.json");
const read = name => fs.readFileSync(path.join(ext, name), "utf8");

test("MV3 is scoped to YouTube TV, local storage and one optional origin", () => {
  assert.equal(m.manifest_version, 3);
  assert.equal(m.browser_specific_settings, undefined);
  assert.deepEqual(m.background, { service_worker: "background.js" });
  assert.equal(m.incognito, "not_allowed");
  assert.deepEqual(m.permissions, ["storage"]);
  assert.equal(m.host_permissions, undefined);
  const config = {};
  vm.runInNewContext(read("config.js"), config);
  assert.match(config.CB_CONFIG.SUPABASE_URL, /^https:\/\/[a-z]+\.supabase\.co$/);
  assert.deepEqual(m.optional_host_permissions, [config.CB_CONFIG.SUPABASE_URL + "/*"]);
  assert.equal(m.content_security_policy.extension_pages, "script-src 'self'; object-src 'none'; connect-src " + config.CB_CONFIG.SUPABASE_URL);
  assert.deepEqual(m.content_scripts.map(s => [s.world, s.run_at]), [
    ["MAIN", "document_start"], ["ISOLATED", "document_idle"]
  ]);
  for (const s of m.content_scripts) {
    assert.deepEqual(s.matches, ["https://tv.youtube.com/*"]);
    assert.ok(!s.all_frames);
  }
  assert.doesNotMatch(read("content/page-bridge.js"), /chrome\.|fetch\(/);
});

test("manifest paths, popup scripts, shared defaults and PNG dimensions agree", () => {
  const files = [m.background.service_worker, m.action.default_popup, "config.js"];
  for (const s of m.content_scripts) files.push(...s.js, ...(s.css || []));
  const html = read(m.action.default_popup);
  const defaults = {};
  vm.runInNewContext(read("settings.js"), defaults);
  assert.equal(defaults.CB_DEFAULTS.useCommunity, false);
  assert.equal(defaults.CB_DEFAULTS.clusterStarts, false);
  for (const key of Object.keys(defaults.CB_DEFAULTS)) assert.ok(html.includes('id="' + key + '"'), key);
  for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) files.push(path.join("popup", url));
  for (const file of new Set(files)) {
    assert.ok(fs.statSync(path.join(ext, file)).isFile(), file);
    if (!file.endsWith(".js")) continue;
    const code = read(file);
    new vm.Script(code, { filename: file });
    assert.doesNotMatch(code, /\bbrowser\.(storage|runtime|tabs)|\beval\(|\.innerHTML\s*=/);
    if (file !== m.background.service_worker) assert.doesNotMatch(code, /\bfetch\(/);
  }
  for (const icons of [m.icons, m.action.default_icon]) {
    for (const [size, icon] of Object.entries(icons)) {
      const bytes = fs.readFileSync(path.join(ext, icon));
      assert.equal(bytes.toString("ascii", 1, 4), "PNG");
      assert.equal(bytes.readUInt32BE(16), Number(size));
      assert.equal(bytes.readUInt32BE(20), Number(size));
    }
  }
});
