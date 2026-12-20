/**
 * 언어 목록, 예배 용어집, Firebase 경로 가드, 링크.
 * 브라우저 스크립트와 Node require 둘 다 동작합니다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.LI = root.LI || {};
  root.LI.catalog = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function loadLanguages() {
    let raw;
    if (typeof LI_LANGUAGES !== "undefined") raw = LI_LANGUAGES;
    else if (typeof globalThis !== "undefined" && globalThis.LI_LANGUAGES) raw = globalThis.LI_LANGUAGES;
    else {
      const fs = require("fs");
      const vm = require("vm");
      const path = require("path");
      const sandbox = {};
      vm.createContext(sandbox);
      vm.runInContext(
        fs.readFileSync(path.join(__dirname, "languages.js"), "utf8"),
        sandbox
      );
      raw = sandbox.LI_LANGUAGES;
    }
    return JSON.parse(JSON.stringify(raw));
  }

  const languages = loadLanguages();
  const langByCode = Object.fromEntries(languages.map((lang) => [lang.code, lang]));

  const subtitleFonts = [
    { id: "pretendard", label: "Pretendard", family: '"Pretendard", sans-serif', href: "https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/static/pretendard.css" },
    { id: "noto-sans-kr", label: "본고딕", family: '"Noto Sans KR", sans-serif', href: "https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@500;700&display=swap" },
    { id: "noto-serif-kr", label: "본명조", family: '"Noto Serif KR", serif', href: "https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@500;700&display=swap" },
    { id: "ibm-plex-sans-kr", label: "IBM Plex Sans KR", family: '"IBM Plex Sans KR", sans-serif', href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@500;600;700&display=swap" },
    { id: "noto-sans-tc", label: "Noto Sans TC", family: '"Noto Sans TC", sans-serif', href: "https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@500;700&display=swap" },
    { id: "noto-sans-sc", label: "Noto Sans SC", family: '"Noto Sans SC", sans-serif', href: "https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@500;700&display=swap" },
    { id: "noto-sans-jp", label: "Noto Sans JP", family: '"Noto Sans JP", sans-serif', href: "https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@500;700&display=swap" },
    { id: "inter", label: "Inter", family: '"Inter", sans-serif', href: "https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700&display=swap" },
    { id: "roboto", label: "Roboto", family: '"Roboto", sans-serif', href: "https://fonts.googleapis.com/css2?family=Roboto:wght@500;700&display=swap" },
    { id: "nanum-gothic", label: "나눔고딕", family: '"Nanum Gothic", sans-serif', href: "https://fonts.googleapis.com/css2?family=Nanum+Gothic:wght@400;700;800&display=swap" },
  ];
  const subtitleFontById = Object.fromEntries(subtitleFonts.map((face) => [face.id, face]));

  function subtitleFontId(value, langCode) {
    const id = String(value || "");
    if (subtitleFontById[id]) return id;
    const code = String(langCode || "");
    if (code === "ko") return "pretendard";
    if (code === "en") return "inter";
    if (code === "zh-TW" || code === "zh-Hant") return "noto-sans-tc";
    if (code === "zh-CN" || code === "zh-Hans") return "noto-sans-sc";
    if (code === "ja") return "noto-sans-jp";
    return "inter";
  }

  function subtitleFont(value, langCode) {
    return subtitleFontById[subtitleFontId(value, langCode)];
  }

  function readFirebaseApiKey() {
    try {
      const browser = typeof globalThis !== "undefined" && globalThis.LI_ENV
        ? globalThis.LI_ENV.FIREBASE_API_KEY
        : "";
      if (typeof browser === "string" && browser.trim()) return browser.trim();
    } catch (_) { /* 브라우저 설정이 없으면 환경 변수로 갑니다 */ }
    try {
      if (typeof process !== "undefined" && process.versions && process.versions.node) {
        require("../../broadcast/lib/load-env");
        const value = process.env.FIREBASE_API_KEY;
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    } catch (_) { /* 키 파일이 없으면 빈 값입니다 */ }
    return "";
  }

  const firebase = {
    apiKey: readFirebaseApiKey(),
    authDomain: "live-interpret-db65e.firebaseapp.com",
    databaseURL: "https://live-interpret-db65e-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "live-interpret-db65e",
    storageBucket: "live-interpret-db65e.firebasestorage.app",
    messagingSenderId: "638772209952",
    appId: "1:638772209952:web:d56749b35c04b395904f45",
    rootPath: "live-interpret",
  };
  const pagesBase = "https://anyplan75.github.io/live-interpret";
  // Cloud Functions(us-central1). 대면 통역은 브라우저에 OpenAI 키를 두지 않고 faceTurn 만 호출합니다.
  const functionsBase = "https://us-central1-live-interpret-db65e.cloudfunctions.net";
  const faceTurnUrl = `${functionsBase}/faceTurn`;
  const webEnvUrl = `${functionsBase}/webEnv`;
  // 휴대폰 입력(말하는 쪽)과 웹 자막 청중은 한도가 다릅니다. 웹 청중은 요금에 넣지 않습니다.
  const MAX_PHONE_INPUTS = 8;
  const MAX_WEB_AUDIENCE = 3000;

  // 말이 멈춘 뒤 교정으로 넘기는 침묵 기준(밀리초).
  // soft는 문장이 어느 정도 끝난 뒤, hard는 조사 꼬리처럼 애매해도 강제.
  // 말하는 도중 0.8초마다 잘라 보내던 강제 확정은 쓰지 않는다.
  // 대신 종결어미·문장 부호로 끊고, 말이 너무 길면 maxSpeechMs 에서 한 발화를 닫는다.
  const timing = {
    livePushMinInterval: 250,
    vadSilenceMs: 700,
    silenceFlushMs: 1800,
    silenceForceFlushMs: 4500,
    // 추임새(음·아)는 isNoise 로 걸러지고, 그 외 짧은 본문도 침묵 후 교정으로 넘깁니다.
    minFlushChars: 2,
    maxSpeechMs: 20000,
  };

  const defaultModel = "gpt-6-luna";
  const models = [
    { id: "gpt-6-luna", label: "gpt-6-luna (기본)" },
  ];
  /** 종료 예정인 옛 모델 이름을 새 이름으로 바꿉니다. */
  const legacyModels = {
    "gpt-4o-mini": "gpt-6-luna",
    "gpt-4o": "gpt-6-luna",
  };

  const BANNED_SEGMENTS = new Set(["cheil", "jifc"]);
  const platformKeyRel = "platform/openaiKey";
  const adminUidRel = "admin/uid";
  const accountsRel = "accounts";

  function targetLangCodes() {
    return languages.map((lang) => lang.code).filter((code) => code !== "ko");
  }

  function defaultSelectedTargets() {
    return languages
      .filter((lang) => lang.code !== "ko" && lang.defaultSelected)
      .map((lang) => lang.code);
  }

  function isRecordId(id) {
    if (typeof id !== "string") return false;
    if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(id)) return false;
    if (BANNED_SEGMENTS.has(id.toLowerCase())) return false;
    return true;
  }

  function isChurchId(id) {
    return isRecordId(id);
  }

  function isPreacherId(id) {
    return isRecordId(id);
  }

  function makeChurchId(name) {
    const slug = String(name || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[.#$[\]/]/g, "")
      .replace(/[^\p{L}\p{N}_-]/gu, "")
      .slice(0, 40);
    const rand = Math.random().toString(36).slice(2, 8);
    let id = `${slug || "church"}-${rand}`;
    if (!isChurchId(id)) id = `church-${rand}`;
    return id;
  }

  function makePreacherId(name) {
    const slug = String(name || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[.#$[\]/]/g, "")
      .replace(/[^\p{L}\p{N}_-]+/gu, "")
      .slice(0, 40);
    const rand = Math.random().toString(36).slice(2, 8);
    let id = `${slug || "preacher"}-${rand}`;
    if (!isPreacherId(id)) id = `preacher-${rand}`;
    return id;
  }

  function churchIdFromQuery(search) {
    const id = new URLSearchParams(search || "").get("church") || "";
    return isChurchId(id) ? id : "";
  }

  function assertFirebasePath(input) {
    const clean = String(input || "").replace(/^\/+|\/+$/g, "");
    if (!clean) throw new Error("빈 Firebase 경로");
    const parts = clean.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) {
      throw new Error("잘못된 Firebase 경로");
    }
    if (parts[0] !== firebase.rootPath) {
      throw new Error("live-interpret 이외의 Firebase 경로는 쓸 수 없습니다.");
    }
    if (parts.some((part) => BANNED_SEGMENTS.has(part.toLowerCase()))) {
      throw new Error("cheil 또는 jifc 경로는 쓸 수 없습니다.");
    }
    return clean;
  }

  function underRoot(rel) {
    let clean = String(rel || "").replace(/^\/+|\/+$/g, "");
    if (clean === firebase.rootPath || clean.startsWith(`${firebase.rootPath}/`)) {
      clean = clean.slice(firebase.rootPath.length).replace(/^\//, "");
    }
    if (!clean) throw new Error("빈 Firebase 경로");
    return assertFirebasePath(`${firebase.rootPath}/${clean}`);
  }

  function defaultGlossary(churchName) {
    const name = String(churchName || "이 교회").trim() || "이 교회";
    return [
      "[교회·예배 용어 — STT가 틀리기 쉬움. 아래처럼 교정]",
      `- ${name} (이 교회 이름. 비슷하게 들리면 이 이름으로 교정)`,
      "- 수요 기도회 (수여 기도회 X)",
      "- 항존직 (항종직 X), 권사회실 (건사회실·건사 회실 X)",
      "- 피택자, 입교, 세례, 봉헌, 교독, 축도, 아멘",
      "- 치유 (추위 X, 맥락이 병·회복일 때)",
      "- 이른비·늦은비 (이름비 X)",
      "- 열방 (열반 X, 선교·축도 맥락)",
      "- 여짜오되 (여짜오대 X)",
      "- 내일은 (미래는 X, 일정 안내 맥락)",
      "- 찬송/찬양 가사는 가능하면 널리 알려진 가사·운율에 맞게 복원",
      "- 성경 고유명사·구절 번호는 표준 표기 유지",
    ].join("\n");
  }

  function keywordsFromGlossary(glossary, churchName, extras) {
    const out = [];
    const push = (value) => {
      const text = String(value || "")
        .replace(/[<>\r\n]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!text || text.length > 40 || out.includes(text)) return;
      out.push(text);
    };
    (Array.isArray(extras) ? extras : []).forEach(push);
    push(churchName);
    String(glossary || "")
      .split("\n")
      .forEach((line) => {
        const match = line.match(/^-\s*([^(/（]+)/);
        if (match) push(match[1]);
      });
    ["아멘", "축도", "세례", "입교", "봉헌", "교독", "항존직", "수요 기도회"].forEach(push);
    return out.slice(0, 30);
  }

  function isGuidancePiece(text) {
    const folded = String(text || "").replace(/\s+/g, "");
    if (!folded) return false;
    if (folded.includes("한국교회예배") || folded.includes("교회예배입니다")) return true;
    if (folded.includes("받아씁")) return true;
    if (folded.includes("설교,기도,찬송") || folded.includes("설교기도찬송")) return true;
    if (/^교회이름은.+입니다[.]?$/.test(folded)) return true;
    if (folded.length < 80 && (folded.includes("설교자:") || folded.includes("말투:"))) return true;
    if (folded.includes("말끊는위치")) return true;
    if (folded.includes("정확도교정")) return true;
    if (folded.includes("자연스러움교정")) return true;
    if (folded.includes("뒤쉼") && folded.includes("회")) return true;
    return false;
  }

  function stripGuidance(text) {
    let raw = String(text || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    raw = raw.replace(/\s*(?:말 끊는 위치|정확도 교정|자연스러움 교정)[\s\S]*$/, "").trim();
    const parts = raw.split(/(?<=[.?!])\s+/);
    return parts.filter((part) => !isGuidancePiece(part)).join(" ").trim();
  }

  function isGuidanceEcho(text) {
    const raw = String(text || "").trim();
    if (!raw) return false;
    return stripGuidance(raw) === "";
  }

  function spokenLanguage(code) {
    const value = String(code || "").trim();
    return langByCode[value] ? value : "ko";
  }

  function transcriptionLanguage(code) {
    const spoken = spokenLanguage(code);
    if (spoken === "zh-CN" || spoken === "zh-TW") return "zh";
    return spoken;
  }

  // 브라우저 읽기(speechSynthesis)용 말투 코드. 없는 언어는 코드 그대로 씁니다.
  function speechLocale(code) {
    const spoken = spokenLanguage(code);
    const map = {
      ko: "ko-KR",
      en: "en-US",
      "zh-CN": "zh-CN",
      "zh-TW": "zh-TW",
      ja: "ja-JP",
      vi: "vi-VN",
      th: "th-TH",
      id: "id-ID",
      ne: "ne-NP",
      tl: "fil-PH",
      km: "km-KH",
      my: "my-MM",
      mn: "mn-MN",
      uz: "uz-UZ",
      bn: "bn-BD",
      ru: "ru-RU",
      si: "si-LK",
    };
    return map[spoken] || spoken;
  }

  function spokenSources(spoken) {
    const list = Array.isArray(spoken) ? spoken : [spoken];
    const seen = new Set();
    list.forEach((code) => seen.add(spokenLanguage(code)));
    if (!seen.size) seen.add("ko");
    return seen;
  }

  function translationTargets(targets, spoken) {
    const sources = spokenSources(spoken);
    const seen = new Set();
    const out = [];
    (Array.isArray(targets) ? targets : []).forEach((code) => {
      if (!code || code === "ko" || sources.has(code) || !langByCode[code] || seen.has(code)) return;
      seen.add(code);
      out.push(code);
    });
    return out;
  }

  function sttPrompt(churchName, extra, langCode) {
    const spoken = spokenLanguage(langCode);
    const meta = langByCode[spoken];
    const name = String(churchName || "교회")
      .replace(/[<>\r\n]/g, " ")
      .trim();
    const base = spoken === "ko"
      ? `한국 교회 예배입니다. 설교, 기도, 찬송, 광고를 한국어로 받아씁니다. 교회 이름은 ${name}입니다.`
      : `교회 예배입니다. 설교, 기도, 찬송, 광고를 ${meta.name}로 받아씁니다. 교회 이름은 ${name}입니다.`;
    const more = String(extra || "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(설교자:|용어:|찬송|찬양|성경:|설교 제목:|주보의 설교자:)/.test(line))
      .join("\n");
    const text = more ? `${base}\n${more}` : base;
    return text.length <= 1024 ? text : text.slice(0, 1024);
  }

  function isModelId(id) {
    return models.some((model) => model.id === id);
  }

  function normalizeModel(id) {
    const mapped = legacyModels[id] || id;
    return isModelId(mapped) ? mapped : defaultModel;
  }

  function clipLine(value, max) {
    const text = String(value || "").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
    if (text.length <= max) return text;
    return text.slice(0, max);
  }

  /** 말투·교정·용어 한 줄: [적용|무시] 원문 → 변환 */
  function parseSpeechLine(line) {
    const raw = String(line || "").replace(/\r/g, "").trim();
    if (!raw) return null;
    let action = "apply";
    let body = raw;
    const tagged = body.match(/^\[(적용|무시|apply|ignore)\]\s*/i);
    if (tagged) {
      action = /무시|ignore/i.test(tagged[1]) ? "ignore" : "apply";
      body = body.slice(tagged[0].length).trim();
    }
    const parts = body.split(/\s*(?:→|->)\s*/).map((part) => part.trim());
    const from = parts[0] || "";
    if (!from) return null;
    const to = parts.length > 1 ? parts.slice(1).filter(Boolean).join(" → ").trim() : "";
    return { action, from, to };
  }

  function formatSpeechLine(row) {
    if (!row || !row.from) return "";
    const tag = row.action === "ignore" ? "[무시]" : "[적용]";
    return row.to ? `${tag} ${row.from} → ${row.to}` : `${tag} ${row.from}`;
  }

  function parseSpeechLines(text) {
    return String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => parseSpeechLine(line))
      .filter(Boolean);
  }

  function speechLineKey(row) {
    return String(row && row.from || "")
      .replace(/["'“”‘’]/g, "")
      .replace(/\s+/g, "")
      .toLowerCase();
  }

  function mergeSpeechLines(current, extra, maxLines, maxChars) {
    const rows = new Map();
    [...parseSpeechLines(current), ...parseSpeechLines(extra)].forEach((row) => {
      const key = speechLineKey(row);
      if (!key) return;
      rows.delete(key);
      rows.set(key, row);
    });
    let lines = [...rows.values()].map(formatSpeechLine).filter(Boolean);
    if (Number.isFinite(maxLines) && maxLines > 0) lines = lines.slice(-maxLines);
    while (Number.isFinite(maxChars) && maxChars > 0 && lines.join("\n").length > maxChars && lines.length > 1) {
      lines = lines.slice(1);
    }
    return lines.join("\n");
  }

  /** 인식·번역 프롬프트에 넣을 적용 줄만. 형식은 "원문 → 변환". */
  function promptSpeechText(text) {
    return parseSpeechLines(text)
      .filter((row) => row.action !== "ignore")
      .map((row) => (row.to ? `${row.from} → ${row.to}` : row.from))
      .join("\n");
  }

  // 진행자료에서 뽑은 고유명·용어를 교정 용어집 줄로 만듭니다.
  function materialGlossaryText(bulletin) {
    const row = bulletin && typeof bulletin === "object" ? bulletin : null;
    if (!row) return "";
    const lines = [];
    const push = (value) => {
      const text = String(value || "").replace(/[<>\r\n]/g, " ").replace(/\s+/g, " ").trim();
      if (!text || text.length > 80) return;
      const bullet = text.startsWith("-") ? text : `- ${text}`;
      if (lines.includes(bullet)) return;
      lines.push(bullet);
    };
    [].concat(row.properNouns || []).forEach(push);
    [].concat(row.terms || []).forEach(push);
    if (!lines.length) return "";
    const kind = String(row.materialKind || "진행자료").trim() || "진행자료";
    return [`[진행자료(${kind}) 고유명·용어 — STT·교정에 우선 반영]`, ...lines].join("\n").slice(0, 2400);
  }

  // 교회 용어집과 진행자료 고유명을 한 교정 용어집으로 합칩니다.
  function mergeSessionGlossary(churchGlossary, bulletin, churchName) {
    const base = String(churchGlossary || "").trim()
      || defaultGlossary(churchName);
    const material = materialGlossaryText(bulletin);
    return [base, material].filter(Boolean).join("\n\n").slice(0, 12000);
  }

  function sessionContextText(parts) {
    const bulletin = parts && parts.bulletin ? parts.bulletin : null;
    const preacher = parts && parts.preacher ? parts.preacher : null;
    const lines = [];
    if (preacher && preacher.name) lines.push(`설교자: ${clipLine(preacher.name, 80)}`);
    const traits = promptSpeechText(preacher && preacher.traits);
    const corrections = promptSpeechText(preacher && preacher.corrections);
    const terms = promptSpeechText(preacher && preacher.terms);
    if (traits) lines.push(`말투: ${clipLine(traits, 400)}`);
    if (corrections) lines.push(`교정: ${clipLine(corrections, 500)}`);
    if (terms) lines.push(`용어: ${clipLine(terms, 500)}`);
    if (preacher && preacher.pausePoints) lines.push(`말 끊는 위치(문장이 이어짐): ${clipLine(preacher.pausePoints, 300)}`);
    if (preacher && preacher.accuracy) lines.push(`정확도 교정: ${clipLine(preacher.accuracy, 450)}`);
    if (preacher && preacher.naturalness) lines.push(`자연스러움 교정: ${clipLine(preacher.naturalness, 450)}`);
    if (bulletin) {
      const hymns = [].concat(bulletin.hymnNumbers || []).map((item) => clipLine(item, 40)).filter(Boolean);
      const songs = [].concat(bulletin.songTitles || []).map((item) => clipLine(item, 80)).filter(Boolean);
      const nouns = [].concat(bulletin.properNouns || []).map((item) => clipLine(item, 80)).filter(Boolean);
      const materialTerms = [].concat(bulletin.terms || []).map((item) => clipLine(item, 80)).filter(Boolean);
      if (bulletin.materialKind) lines.push(`진행자료 종류: ${clipLine(bulletin.materialKind, 40)}`);
      if (hymns.length) lines.push(`찬송 번호: ${hymns.join(", ")}`);
      if (songs.length) lines.push(`찬양·찬송 제목: ${songs.join(", ")}`);
      if (bulletin.scripture) lines.push(`성경: ${clipLine(bulletin.scripture, 300)}`);
      if (bulletin.sermonTitle) lines.push(`설교 제목: ${clipLine(bulletin.sermonTitle, 200)}`);
      if (bulletin.preacherName) lines.push(`주보의 설교자: ${clipLine(bulletin.preacherName, 80)}`);
      if (nouns.length) lines.push(`고유명: ${nouns.join(", ")}`);
      if (materialTerms.length) lines.push(`자료 용어: ${materialTerms.join(", ")}`);
      if (bulletin.extractedText) lines.push(`주보 본문: ${clipLine(bulletin.extractedText, 800)}`);
    }
    return lines.join("\n").slice(0, 3600);
  }

  function contextKeywords(bulletin, preacher) {
    const words = [];
    if (bulletin) {
      [].concat(bulletin.songTitles || []).forEach((item) => words.push(item));
      [].concat(bulletin.hymnNumbers || []).forEach((item) => words.push(item));
      [].concat(bulletin.properNouns || []).forEach((item) => words.push(item));
      [].concat(bulletin.terms || []).forEach((item) => words.push(item));
      if (bulletin.sermonTitle) words.push(bulletin.sermonTitle);
      if (bulletin.preacherName) words.push(bulletin.preacherName);
      if (bulletin.scripture) words.push(bulletin.scripture);
    }
    if (preacher && preacher.name) words.push(preacher.name);
    if (preacher && preacher.terms) String(preacher.terms).split("\n").forEach((line) => words.push(line));
    if (preacher && preacher.accuracy) {
      String(preacher.accuracy).split("\n").forEach((line) => {
        const parts = line.split(/\s*(?:→|->)\s*/);
        const right = parts.length === 2 ? parts[1].replace(/\([^)]*\)\s*$/, "").replace(/["'“”]/g, "").trim() : "";
        if (right && right.length <= 20 && /[가-힣]/.test(right)) words.push(right);
      });
    }
    return words;
  }

  function sanitizeStyle(input) {
    const src = input && typeof input === "object" ? input : {};
    const layouts = new Set(["bottom", "top", "left", "right"]);
    const aligns = new Set(["left", "center", "right"]);
    const color = (value, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? String(value) : fallback);
    const num = (value, fallback, min, max) => {
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) return fallback;
      return Math.min(max, Math.max(min, parsed));
    };
    const fonts = {};
    languages.forEach((lang) => {
      const row = src.fonts && src.fonts[lang.code] ? src.fonts[lang.code] : {};
      fonts[lang.code] = {
        fontSize: num(row.fontSize, lang.defaultSize, 8, 240),
        letterSpacing: num(row.letterSpacing, lang.defaultSpacing, -20, 80),
        font: subtitleFontId(row.font, lang.code),
      };
    });
    return {
      global: {
        layout: layouts.has(src.layout) ? src.layout : "bottom",
        align: aligns.has(src.align) ? src.align : "center",
        color: color(src.color, "#ffffff"),
        bgColor: color(src.bgColor, "#000000"),
        bgOpacity: num(src.bgOpacity, 0.7, 0, 1),
      },
      fonts,
    };
  }

  function styleFromSettings(settings) {
    const global = (settings && settings.global) || {};
    const fonts = {};
    languages.forEach((lang) => {
      const row = (settings && settings[lang.code]) || {};
      fonts[lang.code] = {
        fontSize: row.fontSize,
        letterSpacing: row.letterSpacing,
        font: row.font,
      };
    });
    return sanitizeStyle({
      layout: global.layout,
      align: global.align,
      color: global.color,
      bgColor: global.bgColor,
      bgOpacity: global.bgOpacity,
      fonts,
    });
  }

  function applyStyleToSettings(existing, style) {
    const clean = sanitizeStyle(style);
    const next = existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...existing }
      : defaultLiveSettings();
    next._timestamp = Date.now();
    next.global = { ...(next.global || {}), ...clean.global };
    Object.entries(clean.fonts).forEach(([code, font]) => {
      next[code] = { ...(next[code] || {}), ...font };
    });
    return next;
  }

  function defaultLiveSettings() {
    const active = ["ko", ...defaultSelectedTargets()];
    const settings = {
      _timestamp: Date.now(),
      activeTargets: active,
      global: {
        layout: "bottom",
        align: "center",
        color: "#ffffff",
        bgColor: "#000000",
        bgOpacity: 0.7,
      },
    };
    languages.forEach((lang) => {
      settings[lang.code] = {
        show: active.includes(lang.code),
        fontSize: lang.defaultSize,
        letterSpacing: lang.defaultSpacing,
        font: subtitleFontId(undefined, lang.code),
      };
    });
    return settings;
  }

  function buildLinks(base, churchId, codes) {
    const root = String(base || pagesBase).replace(/\/$/, "");
    const id = encodeURIComponent(churchId);
    const list = Array.isArray(codes) && codes.length ? codes : ["ko", ...defaultSelectedTargets()];
    return list.filter((code) => langByCode[code]).map((code) => {
      const meta = langByCode[code];
      const lang = encodeURIComponent(code);
      return {
        code,
        name: meta.name,
        nameEn: meta.nameEn,
        flag: meta.flag,
        listen: `${root}/listen.html?church=${id}&lang=${lang}`,
        overlay: `${root}/overlay.html?church=${id}&lang=${lang}`,
      };
    });
  }

  function homeLink(base, churchId) {
    const root = String(base || pagesBase).replace(/\/$/, "");
    return `${root}/index.html?church=${encodeURIComponent(churchId)}`;
  }

  function adminLink(base, churchId) {
    const root = String(base || pagesBase).replace(/\/$/, "");
    return `${root}/admin.html?church=${encodeURIComponent(churchId)}`;
  }

  function churchIsActive(value) {
    if (value === false) return false;
    if (value == null || value === true) return true;
    if (typeof value !== "object") return true;
    if (!Object.prototype.hasOwnProperty.call(value, "active")) return true;
    return value.active !== false;
  }

  function isPlatformKey(value) {
    return typeof value === "string" && /^sk-[A-Za-z0-9_-]{10,}$/.test(value.trim());
  }

  function redactSecrets(text) {
    return String(text == null ? "" : text).replace(/sk-[A-Za-z0-9_-]{4,}/g, "[redacted]");
  }

  function canClaimAdmin(existingUid) {
    return existingUid == null || existingUid === "";
  }

  function isCurrentAdmin(existingUid, uid) {
    return typeof existingUid === "string" && !!existingUid && existingUid === uid;
  }

  function validAdminEmail(email) {
    return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  }

  function validAdminPassword(password) {
    return typeof password === "string" && password.length >= 6 && password.length <= 200;
  }

  function authErrorMessage(err) {
    const code = err && err.code ? String(err.code) : "";
    const message = err && err.message ? String(err.message) : String(err || "");
    const text = redactSecrets(`${code} ${message}`);
    if (/unauthorized-domain/i.test(text)) {
      return "이 주소는 Firebase 로그인 허용 도메인에 없습니다. Authentication → Settings → Authorized domains 에 anyplan75.github.io 를 추가해 주세요.";
    }
    if (/configuration-not-found|CONFIGURATION_NOT_FOUND/i.test(text)) {
      return "Firebase 이메일 로그인이 아직 꺼져 있습니다. 콘솔에서 Authentication 을 켜 주세요.";
    }
    if (/operation-not-allowed/i.test(text)) {
      return "이메일 로그인이 꺼져 있습니다. 콘솔에서 이메일/비밀번호를 켜 주세요.";
    }
    if (/email-already-in-use/i.test(text)) {
      return "이미 등록된 이메일입니다. 로그인하세요.";
    }
    if (/weak-password|WEAK_PASSWORD|PASSWORD_DOES_NOT_MEET/i.test(text)) {
      return "비밀번호는 6자 이상이어야 합니다.";
    }
    if (/invalid-credential|wrong-password|user-not-found|INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_LOGIN/i.test(text)) {
      return "이메일 또는 비밀번호가 올바르지 않습니다.";
    }
    if (/network-request-failed|Failed to fetch|NetworkError/i.test(text)) {
      return "네트워크에 연결하지 못했습니다.";
    }
    return redactSecrets(message || code || "로그인에 실패했습니다.");
  }

  return {
    languages,
    langByCode,
    spokenLanguage,
    transcriptionLanguage,
    speechLocale,
    translationTargets,
    subtitleFonts,
    subtitleFontId,
    subtitleFont,
    firebase,
    pagesBase,
    functionsBase,
    faceTurnUrl,
    webEnvUrl,
    MAX_PHONE_INPUTS,
    MAX_WEB_AUDIENCE,
    timing,
    defaultModel,
    models,
    targetLangCodes,
    defaultSelectedTargets,
    isChurchId,
    makeChurchId,
    churchIdFromQuery,
    assertFirebasePath,
    underRoot,
    defaultGlossary,
    keywordsFromGlossary,
    materialGlossaryText,
    mergeSessionGlossary,
    sttPrompt,
    isGuidanceEcho,
    stripGuidance,
    defaultLiveSettings,
    buildLinks,
    homeLink,
    adminLink,
    platformKeyRel,
    adminUidRel,
    accountsRel,
    isPreacherId,
    makePreacherId,
    isModelId,
    normalizeModel,
    parseSpeechLine,
    formatSpeechLine,
    parseSpeechLines,
    mergeSpeechLines,
    promptSpeechText,
    sessionContextText,
    contextKeywords,
    sanitizeStyle,
    styleFromSettings,
    applyStyleToSettings,
    churchIsActive,
    isPlatformKey,
    redactSecrets,
    canClaimAdmin,
    isCurrentAdmin,
    validAdminEmail,
    validAdminPassword,
    authErrorMessage,
  };
});
