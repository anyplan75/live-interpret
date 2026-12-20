/**
 * 강연·회의, 대면, 전체 관리자, 통역 설정 페이지용 Firebase 웹 키 자리입니다.
 * 저장소와 GitHub Pages 정적 파일에는 키를 넣지 않습니다.
 * - 로컬 `npm run web`: scripts/serve-web.js 가 이 경로를 .env 값으로 바꿔 줍니다.
 * - GitHub Pages: Cloud Function `webEnv`(Blaze 필요) 또는 RTDB `platform/webApiKey` 공개 읽기.
 *   (웹 API 키는 클라이언트 식별자라 HTTP 리퍼러 제한과 함께 공개 읽기가 가능합니다. OpenAI 키와 다릅니다.)
 */
(function () {
  globalThis.LI_ENV = globalThis.LI_ENV || {};
  if (globalThis.LI_ENV.FIREBASE_API_KEY) return;

  function applyKey(key) {
    if (typeof key === "string" && key.trim()) {
      globalThis.LI_ENV.FIREBASE_API_KEY = key.trim();
      return true;
    }
    return false;
  }

  function getJson(url) {
    var xhr = new XMLHttpRequest();
    xhr.open("GET", url, false);
    xhr.send(null);
    if (xhr.status < 200 || xhr.status >= 300) return null;
    try {
      return JSON.parse(xhr.responseText || "null");
    } catch (err) {
      return null;
    }
  }

  var endpoints = [
    "https://us-central1-live-interpret-db65e.cloudfunctions.net/webEnv",
  ];
  for (var i = 0; i < endpoints.length; i += 1) {
    try {
      var data = getJson(endpoints[i]);
      if (data && applyKey(data.FIREBASE_API_KEY)) return;
    } catch (err) {
      /* 다음 주소 또는 RTDB 공개 칸으로 갑니다 */
    }
  }

  try {
    var fromDb = getJson(
      "https://live-interpret-db65e-default-rtdb.asia-southeast1.firebasedatabase.app/live-interpret/platform/webApiKey.json"
    );
    if (applyKey(fromDb)) return;
  } catch (err) {
    /* serve-web 주입을 기다립니다 */
  }
})();
