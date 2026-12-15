const test = require("node:test");
const assert = require("node:assert/strict");
const speechTurn = require("../docs/js/speech-turn");

test("faceTurn posts wav to proxy with id token and no api key field", async () => {
  const pcm = new Int16Array(240);
  let seen = null;
  const result = await speechTurn.faceTurn(pcm, {
    idToken: "token-abc",
    endpoint: "https://example.test/faceTurn",
    sourceLang: "ko",
    targetLangs: ["en"],
    model: "gpt-4o-mini",
    sampleRate: 24000,
    fetchImpl: async (url, opts) => {
      seen = { url, opts };
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, heard: "안녕", translations: { en: "Hi" } };
        },
      };
    },
  });
  assert.equal(result.heard, "안녕");
  assert.equal(result.translations.en, "Hi");
  assert.equal(seen.url, "https://example.test/faceTurn");
  assert.equal(seen.opts.headers.Authorization, "Bearer token-abc");
  const body = JSON.parse(seen.opts.body);
  assert.equal(typeof body.wavBase64, "string");
  assert.equal(body.wavBase64.length > 0, true);
  assert.equal(body.sourceLang, "ko");
  assert.deepEqual(body.targetLangs, ["en"]);
  assert.equal(Object.prototype.hasOwnProperty.call(body, "apiKey"), false);
});

test("faceTurn requires login token and endpoint", async () => {
  await assert.rejects(() => speechTurn.faceTurn(new Int16Array(0), { endpoint: "https://x" }), /로그인/);
  await assert.rejects(() => speechTurn.faceTurn(new Int16Array(0), { idToken: "t" }), /서버 주소/);
});
