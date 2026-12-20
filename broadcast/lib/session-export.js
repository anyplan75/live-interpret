/**
 * 방송이 끝난 뒤 기록 폴더의 언어별 텍스트를 한 파일로 묶습니다.
 * 요약은 이 PC가 이미 가진 번역 키로 main 프로세스에서만 만듭니다.
 */
const fs = require("fs");
const path = require("path");
const catalog = require("./catalog");

const SUMMARY_INPUT_MAX = 24000;

function readSessionTexts(dir, spoken) {
  const source = catalog.spokenLanguage(spoken || "ko");
  const result = { source: { lang: source, text: "" }, translations: [] };
  if (!dir || !fs.existsSync(dir)) return result;
  fs.readdirSync(dir)
    .filter((name) => /^[a-z]{2,3}(-[A-Za-z]{2,4})?\.txt$/.test(name))
    .sort()
    .forEach((name) => {
      const lang = name.replace(/\.txt$/, "");
      if (!catalog.langByCode[lang]) return;
      const text = fs.readFileSync(path.join(dir, name), "utf8").trim();
      if (!text) return;
      if (lang === source) result.source.text = text;
      else result.translations.push({ lang, text });
    });
  return result;
}

function languageTitle(code) {
  const lang = catalog.langByCode[code];
  return lang ? `${lang.name} (${code})` : code;
}

function buildExport({ title, texts, summary, include }) {
  const want = { source: true, translations: true, summary: true, ...(include || {}) };
  const parts = [`# ${String(title || "통역 기록").trim()}`];
  if (want.summary && summary) parts.push("## 요약", String(summary).trim());
  if (want.source && texts.source.text) {
    parts.push(`## 원문 · ${languageTitle(texts.source.lang)}`, texts.source.text);
  }
  if (want.translations) {
    texts.translations.forEach((row) => {
      parts.push(`## 번역 · ${languageTitle(row.lang)}`, row.text);
    });
  }
  return `${parts.join("\n\n")}\n`;
}

async function summarize({ apiKey, model, text, fetchImpl }) {
  const body = String(text || "").trim();
  if (!body) return "";
  if (!apiKey) throw new Error("이 컴퓨터에 번역 키가 없어 요약을 만들지 못했습니다.");
  const call = fetchImpl || fetch;
  const response = await call("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "user",
          content: [
            "아래는 실시간 통역 원문 기록입니다. 한국어로 요약해 주세요.",
            "- 핵심 내용 5~8줄, 각 줄은 '- '로 시작",
            "- 마지막 줄에 한 문장 결론",
            "- 기록에 없는 내용은 만들지 않음",
            "",
            body.slice(-SUMMARY_INPUT_MAX),
          ].join("\n"),
        },
      ],
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(60000),
  });
  const data = await response.json();
  if (!response.ok || data.error) {
    throw new Error((data.error && data.error.message) || `요약 요청 실패 (${response.status})`);
  }
  const content = data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : "";
  return String(content || "").trim();
}

function exportFileName(folderName) {
  const safe = String(folderName || "").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 60);
  return safe ? `내보내기-${safe}.md` : "내보내기.md";
}

module.exports = { readSessionTexts, buildExport, summarize, exportFileName };
