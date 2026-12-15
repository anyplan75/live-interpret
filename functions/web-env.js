/**
 * GitHub Pages용 Firebase 웹 접속 키만 돌려 줍니다.
 * 저장소·Pages 정적 파일에는 키를 넣지 않습니다. Functions 환경 변수 FIREBASE_API_KEY 를 읽습니다.
 */
function corsHeaders(origin) {
  const allowed = [
    "https://anyplan75.github.io",
    "http://127.0.0.1:8080",
    "http://localhost:8080",
  ];
  const ok = allowed.some((base) => origin === base || (origin && origin.startsWith(`${base}/`)));
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0],
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "3600",
    Vary: "Origin",
  };
}

function handleWebEnvRequest(req, res, opts = {}) {
  const origin = req.get("Origin") || "";
  const headers = { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8" };
  if (req.method === "OPTIONS") {
    res.set(corsHeaders(origin));
    res.status(204).send("");
    return;
  }
  if (req.method !== "GET") {
    res.set(headers);
    res.status(405).json({ ok: false, error: "GET만 받습니다." });
    return;
  }
  const env = opts.env || process.env;
  const key = String(env.FIREBASE_API_KEY || "").trim();
  if (!key) {
    res.set(headers);
    res.status(503).json({ ok: false, error: "웹 접속 키가 아직 준비되지 않았습니다." });
    return;
  }
  res.set(headers);
  res.status(200).json({ ok: true, FIREBASE_API_KEY: key });
}

module.exports = {
  corsHeaders,
  handleWebEnvRequest,
};
