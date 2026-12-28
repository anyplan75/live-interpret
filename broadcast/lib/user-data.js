const path = require("path");

// 표시 이름(Smart CAST)과 따로 둔다. 이 값을 바꾸면 기존 사용자의 로그인·설정 폴더를 잃는다.
const USER_DATA_NAME = "live-interpret";

function keepUserData(app) {
  app.setName(USER_DATA_NAME);
  // 시험용으로 폴더를 직접 고른 실행은 그 폴더를 존중한다.
  if (app.commandLine.hasSwitch("user-data-dir")) return;
  app.setPath("userData", path.join(app.getPath("appData"), USER_DATA_NAME));
}

module.exports = { USER_DATA_NAME, keepUserData };
