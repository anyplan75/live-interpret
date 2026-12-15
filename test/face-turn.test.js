const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { runFaceTurn, safeError, decodeWavBase64 } = require("../functions/face-turn");
const { handleWebEnvRequest } = require("../functions/web-env");

const root = path.join(__dirname, "..");

test("face page and speech-turn never call OpenAI or read platform key", () => {
  const face = fs.readFileSync(path.join(root, "docs/face/index.html"), "utf8");
  const speech = fs.readFileSync(path.join(root, "docs/js/speech-turn.js"), "utf8");
  assert.match(face, /LI\.speechTurn\.faceTurn/);
  assert.match(face, /faceTurnUrl/);
  assert.doesNotMatch(face, /platformKeyRel|ensureKey|platformKey|api\.openai\.com|transcribePcm|translateLine/);
  assert.match(speech, /faceTurn/);
  assert.doesNotMatch(speech, /api\.openai\.com/);
  assert.doesNotMatch(speech, /\bapiKey\b/);
  assert.match(fs.readFileSync(path.join(root, "functions/index.js"), "utf8"), /exports\.faceTurn/);
  assert.match(fs.readFileSync(path.join(root, "functions/index.js"), "utf8"), /exports\.webEnv/);
});

test("package excludes propresenter mock from asar", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.build.files.includes("!broadcast/lib/propresenter/mock.js"), true);
});

test("runFaceTurn transcribes and translates through mocked OpenAI", async () => {
  const wav = Buffer.alloc(64, 1);
  const wavBase64 = wav.toString("base64");
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), hasAuth: /Bearer sk-/.test(String(opts && opts.headers && opts.headers.Authorization)) });
    if (String(url).includes("/audio/transcriptions")) {
      return {
        ok: true,
        status: 200,
        async json() { return { text: "안녕하세요" }; },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { choices: [{ message: { content: "Hello" } }] };
      },
    };
  };
  const result = await runFaceTurn({
    wavBase64,
    sourceLang: "ko",
    targetLangs: ["en", "ko"],
    model: "gpt-4o-mini",
  }, { apiKey: "sk-testkeyxxxxxxxxxxxx", fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.heard, "안녕하세요");
  assert.equal(result.translations.en, "Hello");
  assert.equal(result.translations.ko, undefined);
  assert.equal(calls.length >= 2, true);
  assert.equal(calls.every((call) => call.hasAuth), true);
});

test("decodeWavBase64 rejects empty and huge payloads", () => {
  assert.equal(decodeWavBase64(""), null);
  assert.equal(decodeWavBase64("a".repeat(3_000_000)), null);
  assert.ok(decodeWavBase64(Buffer.from("hi").toString("base64")));
});

test("safeError redacts keys", () => {
  assert.equal(safeError("bad sk-abcdefghijklmnopqrst Bearer secret-token"), "bad [key] Bearer [key]");
});

test("webEnv returns key from env without logging it", () => {
  const headers = {};
  let statusCode = 0;
  let body = null;
  const res = {
    set(h) { Object.assign(headers, h); },
    status(code) { statusCode = code; return this; },
    json(payload) { body = payload; },
    send() {},
  };
  const req = { method: "GET", get() { return "https://anyplan75.github.io"; } };
  handleWebEnvRequest(req, res, { env: { FIREBASE_API_KEY: "web-key-from-fn" } });
  assert.equal(statusCode, 200);
  assert.equal(body.ok, true);
  assert.equal(body.FIREBASE_API_KEY, "web-key-from-fn");
  assert.match(headers["Access-Control-Allow-Origin"], /github\.io/);
});
