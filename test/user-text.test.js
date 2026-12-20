const test = require("node:test");
const assert = require("node:assert/strict");
const { userText } = require("../broadcast/lib/user-text");

test("filesystem EACCES is not shown as Firebase save permission", () => {
  const text = userText(new Error("EACCES: permission denied, chmod 'C:\\Users\\x\\AppData\\Roaming\\live-interpret'"));
  assert.match(text, /이 컴퓨터에 로그인 정보를 저장하지 못했습니다/);
  assert.doesNotMatch(text, /저장할 권한이 없습니다/);
});

test("Firebase permission denied keeps the save-permission wording", () => {
  const text = userText('Firebase 401: {"error": "Permission denied"}');
  assert.match(text, /저장할 권한이 없습니다/);
});

test("Identity Toolkit empty-key denial is not the save-permission wording", () => {
  const text = userText("Permission denied on the service.");
  assert.match(text, /웹 접속 키/);
  assert.doesNotMatch(text, /저장할 권한이 없습니다/);
});
