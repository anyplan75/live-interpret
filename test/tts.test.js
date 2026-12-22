const test = require("node:test");
const assert = require("node:assert/strict");
const tts = require("../docs/js/tts.js");

function fakeProvider() {
  const spoken = [];
  const pending = [];
  return {
    id: "fake",
    supported: true,
    spoken,
    unlocked: 0,
    cancels: 0,
    unlock() { this.unlocked += 1; return Promise.resolve(true); },
    speak(item) {
      spoken.push(item);
      return new Promise((resolve) => pending.push(resolve));
    },
    cancel() {
      this.cancels += 1;
      const next = pending.shift();
      if (next) next();
    },
    finish() {
      const next = pending.shift();
      if (next) next();
      return new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("queue reads finals in order and keeps only the newest waiting lines", async () => {
  const provider = fakeProvider();
  const queue = tts.createSpeechQueue({ provider, lang: "en", maxWaiting: 2 });
  assert.equal(queue.enqueue({ key: "a", text: "before enable", lang: "en" }), false);
  await queue.enable();
  assert.equal(provider.unlocked, 1);
  queue.enqueue({ key: "1", text: "one", lang: "en" });
  await tick();
  queue.enqueue({ key: "2", text: "two", lang: "en" });
  queue.enqueue({ key: "3", text: "three", lang: "en" });
  queue.enqueue({ key: "4", text: "four", lang: "en" });
  assert.equal(queue.enqueue({ key: "4", text: "four", lang: "en" }), false);
  assert.equal(queue.state().waiting, 2);
  await provider.finish();
  await provider.finish();
  await provider.finish();
  assert.deepEqual(provider.spoken.map((item) => item.text), ["one", "three", "four"]);
  assert.equal(provider.spoken[0].locale, "en-US");
});

test("language change and disable cancel speech and clear the queue", async () => {
  const provider = fakeProvider();
  const queue = tts.createSpeechQueue({ provider, lang: "ko" });
  await queue.enable();
  queue.enqueue({ key: "1", text: "하나", lang: "ko" });
  queue.enqueue({ key: "2", text: "둘", lang: "ko" });
  await tick();
  queue.setLang("id");
  assert.equal(provider.cancels, 1);
  assert.equal(queue.state().waiting, 0);
  assert.equal(queue.enqueue({ key: "3", text: "satu", lang: "ko" }), false);
  queue.enqueue({ key: "4", text: "dua", lang: "id" });
  await tick();
  assert.equal(provider.spoken.at(-1).locale, "id-ID");
  queue.disable();
  assert.equal(queue.isEnabled(), false);
  assert.equal(queue.state().waiting, 0);
});

test("pause holds the interrupted line and resume reads it again", async () => {
  const provider = fakeProvider();
  const queue = tts.createSpeechQueue({ provider, lang: "en" });
  await queue.enable();
  queue.enqueue({ key: "1", text: "hello", lang: "en" });
  await tick();
  queue.pause();
  queue.enqueue({ key: "2", text: "world", lang: "en" });
  await tick();
  assert.equal(provider.spoken.length, 1);
  queue.resume();
  await tick();
  assert.deepEqual(provider.spoken.map((item) => item.text), ["hello", "hello"]);
  await provider.finish();
  assert.equal(provider.spoken.at(-1).text, "world");
});

test("markSeen skips lines already on screen and rate is clamped", async () => {
  const provider = fakeProvider();
  const queue = tts.createSpeechQueue({ provider, lang: "en" });
  queue.markSeen([{ key: "old" }]);
  await queue.enable();
  assert.equal(queue.enqueue({ key: "old", text: "old", lang: "en" }), false);
  queue.setRate(9);
  assert.equal(queue.getRate(), 1.5);
  queue.setRate(1.2);
  queue.enqueue({ key: "new", text: "new", lang: "en" });
  await tick();
  assert.equal(provider.spoken[0].rate, 1.2);
});

test("voice picking prefers exact locale then same language", () => {
  const voices = [
    { lang: "en-GB", name: "gb" },
    { lang: "id-ID", name: "id" },
    { lang: "en-US", name: "us" },
  ];
  assert.equal(tts.pickVoice(voices, "en-US").name, "us");
  assert.equal(tts.pickVoice(voices, "en-AU").name, "gb");
  assert.equal(tts.pickVoice(voices, "ko-KR"), null);
  assert.equal(tts.localeFor("ko"), "ko-KR");
  assert.equal(tts.localeFor("id"), "id-ID");
});

test("browser provider waits for the utterance end and unlocks with a silent line", async () => {
  const said = [];
  class Utterance { constructor(text) { this.text = text; } }
  const synth = {
    speaking: false,
    speak(u) { said.push(u); if (u.text.trim()) setImmediate(() => u.onend && u.onend()); },
    cancel() {},
    resume() {},
    pause() {},
    getVoices() { return [{ lang: "en-US", name: "us" }]; },
  };
  const provider = tts.browserProvider({ speechSynthesis: synth, SpeechSynthesisUtterance: Utterance, navigator: { userAgent: "Android" } });
  assert.equal(provider.supported, true);
  await provider.unlock();
  assert.equal(said[0].volume, 0);
  await provider.speak({ text: "hello", lang: "en", rate: 0.9 });
  assert.equal(said[1].lang, "en-US");
  assert.equal(said[1].rate, 0.9);
  assert.equal(said[1].voice.name, "us");
});

test("other speech engines plug in by name", () => {
  tts.registerProvider("server-test", () => ({ id: "server-test", supported: true }));
  assert.equal(tts.createProvider("server-test").id, "server-test");
  assert.equal(tts.createProvider("missing", { speechSynthesis: null }).id, "browser");
  assert.throws(() => tts.registerProvider("Bad Name", () => ({})));
});
