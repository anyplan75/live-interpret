/**
 * 화면에 보여주는 오류 문장.
 * 개발자용 영어 포장과 호출 스택은 빼고, 사람이 읽을 문장만 남긴다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.UserText = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function userText(value) {
    let text = "";
    if (value && typeof value === "object") text = value.message ? String(value.message) : String(value);
    else text = value == null ? "" : String(value);
    const pieces = [];
    text.replace(/\r/g, "\n").split("\n").forEach((raw) => {
      const line = raw.trim();
      if (!line || /^at\s+\S/.test(line)) return;
      pieces.push(line);
    });
    let body = pieces.join(" ").trim();
    for (let i = 0; i < 6 && body; i += 1) {
      const next = body
        .replace(/^Uncaught \(in promise\)\s+/i, "")
        .replace(/^Error:\s+/i, "")
        .replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i, "")
        .replace(/^Error occurred in handler for ['"][^'"]+['"]:\s*/i, "")
        .trim();
      if (next === body) break;
      body = next;
    }
    if (/Error invoking remote method|Error occurred in handler/i.test(body)) {
      const korean = body.match(/[가-힣].*/);
      body = korean ? korean[0].trim() : "";
    }
    if (!body) return "다시 시도해 주세요.";
    // Node EACCES/EPERM 문구에도 permission denied가 들어 Firebase 저장 실패와 헷갈리지 않게 먼저 가른다.
    if (/\b(EACCES|EPERM)\b/i.test(body) || (/permission denied/i.test(body) && /\b(chmod|open|mkdir|rename|unlink)\b/i.test(body))) {
      return "이 컴퓨터에 로그인 정보를 저장하지 못했습니다. 앱을 종료한 뒤 다시 실행해 주세요.";
    }
    // Identity Toolkit이 빈·잘못된 웹 API 키에 대해 주는 403 문구. RTDB 저장 권한과 다르다.
    if (/permission denied on the service/i.test(body) || (/API key not valid/i.test(body) && /api key/i.test(body))) {
      return "앱 설정에 웹 접속 키가 없습니다. 설치 파일을 다시 받아 설치해 주세요.";
    }
    if (/firebase\s+401|permission denied/i.test(body)) {
      return "저장할 권한이 없습니다. 다시 로그인한 뒤 한 번 더 시도해 주세요.";
    }
    return body;
  }

  return { userText };
});
