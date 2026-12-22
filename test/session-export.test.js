const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sessionExport = require("../broadcast/lib/session-export");

test("export bundles the source, each translation, and the summary from the session folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "li-export-"));
  fs.writeFileSync(path.join(dir, "ko.txt"), "안녕하세요\n오늘 말씀\n");
  fs.writeFileSync(path.join(dir, "en.txt"), "Hello\n");
  fs.writeFileSync(path.join(dir, "zh-CN.txt"), "你好\n");
  fs.writeFileSync(path.join(dir, "notes.txt"), "skip me");
  const texts = sessionExport.readSessionTexts(dir, "ko");
  assert.equal(texts.source.text, "안녕하세요\n오늘 말씀");
  assert.deepEqual(texts.translations.map((row) => row.lang), ["en", "zh-CN"]);
  const body = sessionExport.buildExport({ title: "기록", texts, summary: "- 요점" });
  assert.ok(body.indexOf("## 요약") < body.indexOf("## 원문"));
  assert.match(body, /## 번역 · .*\(en\)\n\nHello/);
  assert.doesNotMatch(body, /skip me/);
  const sourceOnly = sessionExport.buildExport({ title: "기록", texts, summary: "- 요점", include: { translations: false, summary: false } });
  assert.doesNotMatch(sourceOnly, /요약|번역/);
  assert.equal(sessionExport.exportFileName("2026-12-21_10-00"), "내보내기-2026-12-21_10-00.md");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("summary is asked once from main with the source text and needs the key", async () => {
  await assert.rejects(() => sessionExport.summarize({ apiKey: "", model: "m", text: "본문" }), /번역 키/);
  assert.equal(await sessionExport.summarize({ apiKey: "k", model: "m", text: "  " }), "");
  const calls = [];
  const summary = await sessionExport.summarize({
    apiKey: "k",
    model: "m",
    text: "오늘 말씀 본문",
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ choices: [{ message: { content: " - 요점\n결론 " } }] }) };
    },
  });
  assert.equal(summary, "- 요점\n결론");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, "m");
  assert.match(calls[0].body.messages[0].content, /오늘 말씀 본문/);
});
