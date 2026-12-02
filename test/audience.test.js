const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const catalog = require("../docs/js/catalog.js");
const vm = require("node:vm");

function loadAudience() {
  const code = fs.readFileSync(path.join(__dirname, "..", "docs/js/audience.js"), "utf8");
  const root = { LI: { catalog }, window: {}, document: { addEventListener() {} }, localStorage: {
    store: {},
    getItem(key) { return Object.prototype.hasOwnProperty.call(this.store, key) ? this.store[key] : null; },
    setItem(key, value) { this.store[key] = String(value); },
  }, Date, crypto: undefined, Math };
  root.window = root;
  root.document = { addEventListener() {}, visibilityState: "visible" };
  vm.runInNewContext(code, root);
  return root.LI.audience;
}

test("web audience cap stays separate from phone inputs", () => {
  assert.equal(catalog.MAX_PHONE_INPUTS, 8);
  assert.equal(catalog.MAX_WEB_AUDIENCE, 3000);
  const audience = loadAudience();
  assert.equal(audience.MAX_PHONE_INPUTS, 8);
  assert.equal(audience.MAX_WEB_AUDIENCE, 3000);
  const now = 1_000_000;
  const fresh = audience.countActive({
    v_aaaaaaaaaaaa: { at: now - 1000, lang: "en" },
    v_bbbbbbbbbbbb: { at: now - 2000, lang: "ko", hear: true },
    v_cccccccccccc: { at: now - 200000, lang: "ja" },
  }, now);
  assert.equal(fresh, 2);
});

test("listen and desk expose stable browser TTS and audience copy", () => {
  const listen = fs.readFileSync(path.join(__dirname, "..", "docs/listen.html"), "utf8");
  const desk = fs.readFileSync(path.join(__dirname, "..", "docs/desk/index.html"), "utf8");
  const viewer = fs.readFileSync(path.join(__dirname, "..", "docs/js/viewer.js"), "utf8");
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "firebase/live-interpret.rules.json"), "utf8"));
  const envExample = fs.readFileSync(path.join(__dirname, "..", ".env.example"), "utf8");
  assert.match(listen, /audience\.js/);
  assert.match(listen, /createLineSpeaker/);
  assert.match(listen, /MAX_WEB_AUDIENCE/);
  assert.match(viewer, /pickVoice|startKeepAlive|engine: "browser"/);
  assert.match(desk, /audienceCountLine/);
  assert.match(desk, /audience\.js/);
  assert.match(desk, /3,000|3000/);
  assert.match(desk, /휴대폰 입력/);
  assert.ok(rules["live-interpret"].churches.$churchId.live.audience);
  assert.match(rules["live-interpret"].churches.$churchId.live.audience.$viewerId[".write"], /viewerId/);
  assert.match(envExample, /OPENAI_TTS_MODEL=/);
  assert.match(envExample, /OPENAI_TTS_VOICE=/);
  assert.doesNotMatch(envExample, /sk-[A-Za-z0-9]/);
});
