const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const captions = require("../docs/js/live-captions.js");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

test("caption store keeps per-channel lines and finds the spoken original", () => {
  const store = captions.createCaptionStore({ lang: "en" });
  assert.equal(store.ingest({
    _timestamp: 1,
    ko: { text: "김목사: 안녕하세요", id: 7, isFinal: true, name: "김목사", lines: {
      p_phone123: { text: "김목사: 안녕하세요", id: 7, isFinal: true, name: "김목사", at: 10, src: "ko" },
    } },
  }), false);
  assert.equal(store.ingest({
    _timestamp: 2,
    en: { text: "김목사: Hello", id: 7, name: "김목사", lines: {
      p_phone123: { text: "김목사: Hello", id: 7, isFinal: true, name: "김목사", at: 10, src: "ko" },
      d0: { text: "Welcome", id: 3, isFinal: false, at: 5 },
    } },
  }), true);
  const lines = store.lines();
  assert.deepEqual(lines.map((line) => line.text), ["Welcome", "Hello"]);
  assert.equal(lines[1].original, "안녕하세요");
  assert.equal(lines[1].name, "김목사");
  assert.equal(lines[0].original, "");
  assert.equal(store.ingest({ _timestamp: 2 }), false);
});

test("late interim does not overwrite a final line and language change rebuilds", () => {
  const store = captions.createCaptionStore({ lang: "en" });
  store.ingest({ _timestamp: 1, en: { text: "Done.", id: 1, isFinal: true }, ja: { text: "完了", id: 1, isFinal: true } });
  store.ingest({ _timestamp: 2, en: { text: "Do", id: 1, isFinal: false } });
  assert.equal(store.lines()[0].text, "Done.");
  assert.equal(store.setLang("ja"), true);
  assert.equal(store.lines().length, 0);
  store.ingest({ _timestamp: 3, ja: { text: "次", id: 2, isFinal: true } });
  assert.equal(store.lines()[0].text, "次");
});

test("own lines match by phone channel first, then by name", () => {
  const me = { phoneId: "_phone123", name: "Ann" };
  assert.equal(captions.isOwnLine({ channel: "p_phone123", name: "Bob" }, me), true);
  assert.equal(captions.isOwnLine({ channel: "pOther", name: "Ann" }, me), false);
  assert.equal(captions.isOwnLine({ channel: "", name: "Ann" }, me), true);
  assert.equal(captions.isOwnLine({ channel: "", name: "Bob" }, { name: "Ann" }), false);
});

test("mobile pages use the shared modules and drop sign-in and guide copy", () => {
  const viewer = read("docs/viewer/index.html");
  const participant = read("docs/participant/index.html");
  const css = read("docs/css/mobile.css");
  for (const page of [viewer, participant]) {
    assert.match(page, /tts\.js/);
    assert.match(page, /live-captions\.js/);
    assert.match(page, /mobile-shell\.js/);
    assert.match(page, /holdWakeLock\(\)/);
    assert.match(page, /연결 복구 중\.\.\./);
    assert.doesNotMatch(page, /type="password"|signIn|signUp|회원가입|로그인|성도|교회|운영자/);
    assert.doesNotMatch(page, /api\.openai\.com/);
  }
  assert.match(viewer, /data-rate="0\.9"/);
  assert.match(viewer, /data-rate="1\.2"/);
  assert.match(viewer, /원문 함께 보기/);
  assert.match(viewer, /↓ 최신/);
  assert.match(participant, /id="spoken"/);
  assert.match(participant, /id="view"/);
  assert.match(participant, /tts\.pause\(\)/);
  assert.match(participant, /tts\.resume\(\)/);
  assert.match(participant, /isOwnLine/);
  assert.match(participant, /LI\.micLink\.open/);
  for (const color of ["#121212", "#1E1E1E", "#FFFFFF", "#00D26A", "#FF4D4F"]) assert.match(css, new RegExp(color));
  assert.match(css, /safe-area-inset-bottom/);
});

test("broadcast tags subtitle rows with the spoken language and the mobile store pairs them", () => {
  const { Pipeline } = require("../broadcast/lib/pipeline.js");
  const { createSubtitleBoard } = require("../broadcast/lib/subtitle-board.js");
  const decorate = (payload) => Pipeline.prototype.decoratePayload.call({ speaker: "", channelKey: "", sourceLang: "ko" }, payload);
  const tagged = decorate({ _timestamp: 1, ko: { text: "안녕", id: 4, isFinal: true }, en: { text: "Hi", id: 4, isFinal: true } });
  assert.equal(tagged.ko.src, "ko");
  assert.equal(tagged.en.src, "ko");
  const board = createSubtitleBoard();
  const out = board.merge(tagged);
  assert.equal(out.en.src, "ko");
  const named = board.merge({ en: { text: "Hello", id: 5, isFinal: true, name: "Kim", channelKey: "d1", src: "ko" } });
  assert.equal(named.en.lines.d1.src, "ko");
  assert.equal(board.merge({ en: { text: "x", id: 6, src: "<bad>" } }).en.lines.main.src, undefined);
  const store = captions.createCaptionStore({ lang: "en" });
  store.ingest(out);
  assert.equal(store.lines()[0].original, "안녕");
});
