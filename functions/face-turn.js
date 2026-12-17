/**
 * 대면 통역 한 마디: 브라우저에 OpenAI 키를 주지 않고 서버에서 인식·번역합니다.
 */
const ROOT = "live-interpret";

function corsHeaders(origin) {
  const allowed = [
    "https://anyplan75.github.io",
    "http://127.0.0.1:8080",
    "http://localhost:8080",
  ];
  const ok = allowed.some((base) => origin === base || (origin && origin.startsWith(`${base}/`)));
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "3600",
    Vary: "Origin",
  };
}

function sendJson(res, status, body, origin) {
  const headers = { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8" };
  res.set(headers);
  res.status(status).json(body);
}

function safeError(message) {
  return String(message || "요청에 실패했습니다.")
    .replace(/sk-[A-Za-z0-9_\-]+/g, "[key]")
    .replace(/Bearer\s+\S+/gi, "Bearer [key]");
}

function isPlatformKey(value) {
  return typeof value === "string" && /^sk-[A-Za-z0-9_-]{10,}$/.test(value.trim());
}

function decodeWavBase64(text) {
  const raw = String(text || "").trim();
  if (!raw || raw.length > 2_500_000) return null;
  try {
    return Buffer.from(raw, "base64");
  } catch (_) {
    return null;
  }
}

function languageCode(code) {
  const value = String(code || "ko").trim();
  if (!value || value.length > 16) return "ko";
  return value;
}

/** 종료 예정 채팅 모델 이름을 공식 대체 이름으로 바꿉니다. */
function normalizeChatModel(id) {
  const value = String(id || "").trim();
  if (value === "gpt-6-luna") return value;
  return "gpt-6-luna";
}

function transcriptionLanguages(code) {
  const value = languageCode(code);
  if (value === "zh-CN" || value === "zh-TW" || value === "zh") return ["zh"];
  return [value];
}

async function assertCaller(admin, idToken) {
  if (!idToken) {
    const err = new Error("로그인이 필요합니다.");
    err.status = 401;
    throw err;
  }
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(String(idToken));
  } catch (_) {
    const err = new Error("로그인 토큰이 올바르지 않습니다.");
    err.status = 401;
    throw err;
  }
  const uid = decoded && decoded.uid;
  if (!uid) {
    const err = new Error("로그인이 필요합니다.");
    err.status = 401;
    throw err;
  }
  const db = admin.database();
  const adminUid = (await db.ref(`${ROOT}/admin/uid`).get()).val();
  if (adminUid && adminUid === uid) return { uid, role: "admin" };
  const account = (await db.ref(`${ROOT}/accounts/${uid}`).get()).val();
  if (account && typeof account === "object") return { uid, role: "account", account };
  const err = new Error("이 계정은 대면 통역을 쓸 수 없습니다.");
  err.status = 403;
  throw err;
}

async function readOpenAiKey(admin) {
  const value = (await admin.database().ref(`${ROOT}/platform/openaiKey`).get()).val();
  if (!isPlatformKey(value)) {
    const err = new Error("번역 키가 아직 없습니다. 관리 화면에서 키를 먼저 저장해 주세요.");
    err.status = 503;
    throw err;
  }
  return String(value).trim();
}

async function transcribeWav(wav, opts) {
  const fetchImpl = opts.fetchImpl || fetch;
  const languages = transcriptionLanguages(opts.language);
  const models = ["gpt-transcribe"];
  let last = null;
  for (const model of models) {
    const form = new FormData();
    form.append("file", new Blob([wav], { type: "audio/wav" }), "speech.wav");
    form.append("model", model);
    languages.forEach((language) => form.append("languages[]", language));
    const res = await fetchImpl("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${opts.apiKey}` },
      body: form,
    });
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }
    if (!res.ok) {
      last = new Error(safeError((data.error && data.error.message) || `음성 인식 ${res.status}`));
      if (res.status === 404 || /model/i.test(String(last.message))) continue;
      throw last;
    }
    return String(data.text || "").trim();
  }
  throw last || new Error("음성 인식에 실패했습니다.");
}

async function translateLine(text, opts) {
  const line = String(text || "").trim();
  const from = languageCode(opts.sourceLang);
  const to = languageCode(opts.targetLang);
  if (!line) return "";
  if (from === to) return line;
  const fetchImpl = opts.fetchImpl || fetch;
  const model = normalizeChatModel(opts.model);
  const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.15,
      reasoning_effort: "none",
      messages: [{
        role: "user",
        content: `너는 실시간 통역자다. 원문은 ${from}다. ${to}로만 자연스럽게 번역하라. 요약하거나 설명을 붙이지 마라. 번역문만 출력하라.\n\n${line}`,
      }],
    }),
  });
  let data = {};
  try {
    data = await res.json();
  } catch (_) {
    data = {};
  }
  if (!res.ok || data.error) {
    throw new Error(safeError((data.error && data.error.message) || `번역 요청 실패 (${res.status})`));
  }
  const content = data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : "";
  return String(content || "").trim();
}

async function runFaceTurn(body, opts) {
  const source = body || {};
  const wav = decodeWavBase64(source.wavBase64);
  if (!wav || wav.length < 44) {
    const err = new Error("음성 자료가 올바르지 않습니다.");
    err.status = 400;
    throw err;
  }
  const sourceLang = languageCode(source.sourceLang || source.transcriptionLanguage || "ko");
  const targets = Array.isArray(source.targetLangs)
    ? [...new Set(source.targetLangs.map(languageCode).filter((code) => code && code !== sourceLang))].slice(0, 8)
    : [];
  const apiKey = opts.apiKey;
  const heard = await transcribeWav(wav, {
    apiKey,
    language: source.transcriptionLanguage || sourceLang,
    fetchImpl: opts.fetchImpl,
  });
  const translations = {};
  if (heard) {
    for (const targetLang of targets) {
      translations[targetLang] = await translateLine(heard, {
        apiKey,
        sourceLang,
        targetLang,
        model: source.model,
        fetchImpl: opts.fetchImpl,
      });
    }
  }
  return { ok: true, heard, translations };
}

async function handleFaceTurnRequest(admin, req, res, opts = {}) {
  const origin = req.get("Origin") || "";
  if (req.method === "OPTIONS") {
    res.set(corsHeaders(origin));
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "POST만 받습니다." }, origin);
    return;
  }
  try {
    const authHeader = req.get("Authorization") || "";
    const idToken = authHeader.replace(/^Bearer\s+/i, "").trim();
    await assertCaller(admin, idToken);
    const apiKey = await readOpenAiKey(admin);
    let body = req.body;
    if (Buffer.isBuffer(req.rawBody) && req.rawBody.length) {
      try {
        body = JSON.parse(req.rawBody.toString("utf8"));
      } catch (_) {
        sendJson(res, 400, { ok: false, error: "JSON이 올바르지 않습니다." }, origin);
        return;
      }
    }
    if (!body || typeof body !== "object") {
      sendJson(res, 400, { ok: false, error: "본문이 없습니다." }, origin);
      return;
    }
    const result = await runFaceTurn(body, { apiKey, fetchImpl: opts.fetchImpl });
    sendJson(res, 200, result, origin);
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    sendJson(res, status, {
      ok: false,
      error: safeError(err && err.message ? err.message : "통역에 실패했습니다."),
    }, origin);
  }
}

module.exports = {
  corsHeaders,
  safeError,
  isPlatformKey,
  decodeWavBase64,
  runFaceTurn,
  handleFaceTurnRequest,
  assertCaller,
  readOpenAiKey,
};
