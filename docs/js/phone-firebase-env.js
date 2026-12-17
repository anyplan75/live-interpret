/**
 * 강연·회의, 대면, 전체 관리자 페이지용 Firebase 웹 키 자리입니다.
 * 저장소와 GitHub Pages 정적 파일에는 키를 넣지 않습니다.
 * - 로컬 `npm run web`: scripts/serve-web.js 가 이 경로를 .env 값으로 바꿔 줍니다.
 * - GitHub Pages: 아래 webEnv 함수에서 키를 받아 채웁니다(Functions에 FIREBASE_API_KEY 설정 필요).
 */
(function () {
  globalThis.LI_ENV = globalThis.LI_ENV || {};
  if (globalThis.LI_ENV.FIREBASE_API_KEY) return;

  var endpoints = [
    "https://us-central1-live-interpret-db65e.cloudfunctions.net/webEnv",
  ];
  for (var i = 0; i < endpoints.length; i += 1) {
    try {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", endpoints[i], false);
      xhr.send(null);
      if (xhr.status < 200 || xhr.status >= 300) continue;
      var data = JSON.parse(xhr.responseText || "{}");
      var key = data && data.FIREBASE_API_KEY;
      if (typeof key === "string" && key.trim()) {
        globalThis.LI_ENV.FIREBASE_API_KEY = key.trim();
        return;
      }
    } catch (err) {
      /* 다음 주소 또는 serve-web 주입을 기다립니다 */
    }
  }
})();
